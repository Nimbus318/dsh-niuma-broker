import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply } from '../src/host.mjs'
import { mutateProfileDiskState, readProfileDiskState } from '../src/profile-store.mjs'
import { sortOpportunitiesForView } from '../src/host-triage.mjs'
import { buildPatrolSearchProfile, resolveCachedJobMatch, triageBatchWithLlm } from '../src/job-triage.mjs'
import { RUBRIC_PROTOCOL_VERSION } from '../src/triage-rubric.mjs'
import {
  SPOTLIGHT_BATCH_SIZE,
  exposureBucketOf,
  isSpotlightEligibleJob,
  localDayKey,
  recordBatchSkipExposure,
  selectSpotlightBatch,
} from '../src/jobs-deck.mjs'
import { createFetchHarness } from './_fetch-harness.mjs'

function makeRubricJob(id, overrides = {}) {
  return {
    id,
    company: overrides.company ?? `Co-${id}`,
    title: overrides.title ?? `AI Infra ${id}`,
    location: overrides.location ?? '',
    stage: overrides.stage ?? 'discovered',
    feedback: overrides.feedback ?? null,
    closedAt: overrides.closedAt ?? '',
    match: {
      zone: 'rubric_v2',
      mode: 'llm',
      protocolVersion: RUBRIC_PROTOCOL_VERSION,
      tier: 'top',
      uncertain: false,
      rubric: { D: 3, E: 3, L: null, incomplete: false },
      ...(overrides.match || {}),
    },
  }
}

test('isSpotlightEligibleJob excludes legacy_v1, skip, pending_local, missing_jd, pinned, dismissed, closed, and progressed roles', () => {
  assert.equal(isSpotlightEligibleJob(makeRubricJob('ok-top')), true)
  assert.equal(isSpotlightEligibleJob(makeRubricJob('ok-good', { match: { tier: 'good' } })), true)
  assert.equal(isSpotlightEligibleJob(makeRubricJob('ok-stretch', { match: { tier: 'stretch' } })), true)

  assert.equal(isSpotlightEligibleJob(makeRubricJob('skip-tier', { match: { tier: 'skip' } })), false)
  assert.equal(isSpotlightEligibleJob(makeRubricJob('legacy', { match: { zone: 'legacy_v1', tier: 'top' } })), false)
  assert.equal(isSpotlightEligibleJob(makeRubricJob('pending', { match: { zone: 'pending_local', tier: 'top' } })), false)
  assert.equal(isSpotlightEligibleJob(makeRubricJob('missing', { match: { zone: 'missing_jd', tier: 'good' } })), false)
  assert.equal(isSpotlightEligibleJob(makeRubricJob('pinned', { feedback: { status: 'pinned' } })), false)
  assert.equal(isSpotlightEligibleJob(makeRubricJob('dismissed', { feedback: { status: 'dismissed' } })), false)
  assert.equal(isSpotlightEligibleJob(makeRubricJob('closed', { closedAt: '2026-11-28T00:00:00Z' })), false)
  assert.equal(isSpotlightEligibleJob(makeRubricJob('applied', { stage: 'submitted' })), false)
})

test('selectSpotlightBatch enforces 6-card cap, max 2/company, role dedup, soft-demotion buckets, and avoids immediate repeats', () => {
  const pool = [
    makeRubricJob('a1', { company: 'DeepSeek', title: '推理引擎' }),
    makeRubricJob('a2', { company: 'DeepSeek', title: '推理引擎' }), // duplicate title at DeepSeek
    makeRubricJob('a3', { company: 'DeepSeek', title: '分布式训练' }),
    makeRubricJob('a4', { company: 'DeepSeek', title: 'Kernel 优化' }), // 3rd unique title at DeepSeek (> cap 2)
    makeRubricJob('u1', { company: 'MiniMax', title: 'GPU 调度', match: { uncertain: true, tier: 'good' } }),
    makeRubricJob('b1', { company: 'Moonshot', title: '推理平台' }),
    makeRubricJob('c1', { company: 'ByteDance', title: 'AI Infra' }),
    makeRubricJob('d1', { company: 'Zhipu', title: '集群架构' }),
    makeRubricJob('e1', { company: 'Alibaba', title: 'AI 平台' }),
  ]

  const batch1 = selectSpotlightBatch(pool, {}, { batchSize: SPOTLIGHT_BATCH_SIZE })
  assert.equal(batch1.items.length, 6)
  assert.deepEqual(
    batch1.items.map(j => j.id),
    ['a1', 'a3', 'b1', 'c1', 'd1', 'e1'], // a2 deduped, a4 capped (company=2), u1 held behind confirmed roles
  )

  // Soft-demote batch1 skipped cards (day 1..2 -> warm bucket 1, day 3 -> tail bucket 2)
  const expDay1 = recordBatchSkipExposure({}, batch1.items.map(j => j.id), '2026-11-28')
  assert.equal(expDay1.a1.count, 1)
  // Same-day repeat never double counts
  const expSameDay = recordBatchSkipExposure(expDay1, ['a1'], '2026-11-28')
  assert.equal(expSameDay.a1.count, 1)
  // Increment a1 to >=3 -> demoted to tail bucket 2
  const expDay2 = recordBatchSkipExposure(expSameDay, ['a1'], '2026-11-29')
  const expDay3 = recordBatchSkipExposure(expDay2, ['a1'], '2026-11-30')
  assert.equal(exposureBucketOf('u1', expDay3), 0)
  assert.equal(exposureBucketOf('a3', expDay3), 1)
  assert.equal(exposureBucketOf('a1', expDay3), 2)

  // Next batch picks unseen (u1, a4) first, then warm (a3, b1, c1, e1), leaving >=3 demoted a1 last
  const batch2 = selectSpotlightBatch(pool, expDay3, { excludeIds: new Set(['d1']) })
  assert.equal(batch2.items.length, 6)
  assert.ok(batch2.items.some(j => j.id === 'u1'))
  assert.ok(batch2.items.some(j => j.id === 'a4'))
  assert.equal(batch2.items.some(j => j.id === 'a1'), false)
  assert.match(localDayKey(new Date('2026-11-29T08:00:00')), /^\d{4}-\d{2}-\d{2}$/)

  // Same company + same title in different cities must NOT be deduped, and localDayKey respects timezone + invalid dates
  const crossCity = selectSpotlightBatch([
    makeRubricJob('bj', { company: 'ByteDance', title: '推理引擎研发', location: '北京' }),
    makeRubricJob('sh', { company: 'ByteDance', title: '推理引擎研发', location: '上海' }),
  ])
  assert.deepEqual(crossCity.items.map(j => j.id), ['bj', 'sh'])
  assert.equal(localDayKey(new Date('2026-11-29T02:00:00Z'), 'America/Los_Angeles'), '2026-11-28')
  assert.equal(localDayKey(new Date('2026-11-29T02:00:00Z'), 'Asia/Shanghai'), '2026-11-29')
  assert.equal(localDayKey(new Date('invalid-date')), '')
  assert.deepEqual(recordBatchSkipExposure({ x: { count: 1, lastDay: '2026-11-28' } }, ['y'], ''), { x: { count: 1, lastDay: '2026-11-28' } })
})

test('dismiss feedback keeps profile.fingerprint stable, applies live hiddenCompany cap, caps uncertain out of Top, and purges only legacy_v1', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'career-jobs-deck-host-'))
  let dispose
  t.after(async () => {
    try {
      if (typeof dispose === 'function') await dispose()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  // 1. Fingerprint stability when dismiss feedback is added, plus live hiddenCompany cap on cached match
  const pClean = buildPatrolSearchProfile({
    resumeText: '6 年 Kubernetes 与 GPU 推理系统研发经验。',
    goal: 'AI Infra 研发工程师',
    searchTerms: ['AI Infra', 'Kubernetes'],
    feedback: {},
  })
  const pDismissed = buildPatrolSearchProfile({
    resumeText: '6 年 Kubernetes 与 GPU 推理系统研发经验。',
    goal: 'AI Infra 研发工程师',
    searchTerms: ['AI Infra', 'Kubernetes'],
    feedback: {
      'job-hide': { status: 'dismissed', reason: 'company', company: 'HideCo', title: 'Infra', location: '上海' },
    },
  })
  assert.equal(pDismissed.fingerprint, pClean.fingerprint)

  const cachedSameCo = {
    opportunityId: 'job-co-2',
    mode: 'llm',
    protocolVersion: RUBRIC_PROTOCOL_VERSION,
    tier: 'top',
    reason: '架构经验匹配',
    caution: '',
    uncertain: true,
    uncertaintyCode: 'model_uncertain',
    rubric: { version: RUBRIC_PROTOCOL_VERSION, D: 3, E: 3, L: 'unknown', incomplete: false, jdEvidence: [{ id: 'J1', text: '负责 GPU 推理集群建设' }], resumeEvidence: [{ id: 'R1', text: '6 年 Kubernetes 与 GPU 推理系统研发经验' }] },
    fingerprint: pClean.fingerprint,
  }
  const siblingOpp = { id: 'job-co-2', company: 'HideCo', title: 'GPU 推理平台', location: '上海', jd: '负责 GPU 推理集群建设。' }
  const resBeforeHide = resolveCachedJobMatch(cachedSameCo, siblingOpp, pClean, 'zh')
  assert.equal(resBeforeHide.match.tier, 'good', 'uncertain rubric_v2 cache should drop out of top to good')
  const resAfterHide = resolveCachedJobMatch(cachedSameCo, siblingOpp, pDismissed, 'zh')
  assert.equal(resAfterHide.match.tier, 'stretch', 'hiddenCompany dismiss caps cached sibling job live')
  assert.match(resAfterHide.match.caution, /暂不看该公司/)

  // 1b. Evaluating a sibling job WHILE company is dismissed must not permanently bake stretch/hiddenCompany caution into cache
  const mockLlm = {
    listProviders: () => [{ id: 'mock' }],
    resolveModelInfo: async () => ({ context: { contextWindow: 64_000 }, defaultMaxTokens: 4096 }),
    prepareCall: async () => ({
      model: { provider: 'mock', id: 'fast' },
      async *stream() {
        yield {
          type: 'text-delta',
          text: JSON.stringify({
            items: [{
              id: 'job-co-2',
              D: 3,
              E: 3,
              L: null,
              jdIds: ['J1_1'],
              resumeIds: ['R1'],
              uncertain: false,
              reason: '分布式 GPU 推理经验高度契合',
              caution: '',
            }],
          }),
        }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    }),
  }
  const hiddenEvalList = await triageBatchWithLlm({
    llm: mockLlm,
    config: { model: 'mock:fast', sendToModel: true },
    jobs: [siblingOpp],
    profile: pDismissed,
    resumeText: '6 年 Kubernetes 与 GPU 推理系统研发经验。',
    locale: 'zh',
  })
  const storedSibling = hiddenEvalList.find(m => m.opportunityId === siblingOpp.id)
  assert.equal(storedSibling.tier, 'top')
  assert.equal(storedSibling.caution, '')
  assert.equal(resolveCachedJobMatch(storedSibling, siblingOpp, pDismissed, 'zh').match.tier, 'stretch')
  assert.equal(resolveCachedJobMatch(storedSibling, siblingOpp, pClean, 'zh').match.tier, 'top', 'clearing company dismiss must immediately restore stored top tier')

  // 1c. Pre-fix legacyDismissFingerprint & legacyDismissFingerprint1200 keep upgraded caches valid
  assert.ok(pDismissed.legacyDismissFingerprint)
  const legacyFpCached = { ...storedSibling, fingerprint: pDismissed.legacyDismissFingerprint }
  assert.equal(resolveCachedJobMatch(legacyFpCached, siblingOpp, pDismissed, 'zh').zone, 'rubric_v2')

  const longResume = `${'6 年 Kubernetes 与 GPU 推理系统研发经验。'.repeat(55)}`
  const longDismissProfile = buildPatrolSearchProfile({
    resumeText: longResume,
    goal: 'AI Infra 研发工程师',
    searchTerms: ['AI Infra', 'Kubernetes'],
    feedback: { 'job-hide': { status: 'dismissed', reason: 'company', company: 'HideCo', title: 'Infra', location: '上海' } },
  })
  assert.ok(longDismissProfile.legacyDismissFingerprint1200)
  const legacy1200Cached = {
    opportunityId: siblingOpp.id,
    mode: 'llm',
    tier: 'top',
    score: 90,
    roleQuote: '负责 GPU 推理集群建设',
    reason: '旧 1200 指纹保留',
    fingerprint: longDismissProfile.legacyDismissFingerprint1200,
  }
  assert.equal(resolveCachedJobMatch(legacy1200Cached, siblingOpp, longDismissProfile, 'zh').zone, 'legacy_v1')

  // 1d. Pre-fix baked hiddenCompany caution restores rubric tier to top once company dismissal is cleared
  const preFixBakedHidden = {
    ...storedSibling,
    tier: 'stretch',
    caution: '你曾标记暂不看该公司',
  }
  const restoredBaked = resolveCachedJobMatch(preFixBakedHidden, siblingOpp, pClean, 'zh')
  assert.equal(restoredBaked.match.tier, 'top')
  assert.equal(restoredBaked.match.caution, '')

  // 1e. Explicit avoidHint exclusion still caps to skip even when company is hidden and later restored
  const avoidGoalClean = buildPatrolSearchProfile({
    resumeText: '6 年 Kubernetes 与 GPU 推理系统研发经验。',
    goal: 'AI Infra 研发工程师，排除 SRE',
    searchTerms: ['AI Infra', 'Kubernetes'],
    feedback: {},
  })
  const avoidGoalHidden = buildPatrolSearchProfile({
    resumeText: '6 年 Kubernetes 与 GPU 推理系统研发经验。',
    goal: 'AI Infra 研发工程师，排除 SRE',
    searchTerms: ['AI Infra', 'Kubernetes'],
    feedback: { 'job-hide': { status: 'dismissed', reason: 'company', company: 'HideCo', title: 'Infra', location: '上海' } },
  })
  const sreSibling = { id: 'job-sre-1', company: 'HideCo', title: 'GPU SRE Engineer', location: '上海', jd: '负责 GPU 推理集群稳定性 SRE。' }
  const sreEvalList = await triageBatchWithLlm({
    llm: {
      ...mockLlm,
      prepareCall: async () => ({
        model: { provider: 'mock', id: 'fast' },
        async *stream() {
          yield {
            type: 'text-delta',
            text: JSON.stringify({
              items: [{
                id: 'job-sre-1',
                D: 3,
                E: 3,
                L: null,
                jdIds: ['J1_1'],
                resumeIds: ['R1'],
                uncertain: false,
                reason: '系统架构经验匹配',
                caution: '',
              }],
            }),
          }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }),
    },
    config: { model: 'mock:fast', sendToModel: true },
    jobs: [sreSibling],
    profile: avoidGoalHidden,
    resumeText: '6 年 Kubernetes 与 GPU 推理系统研发经验。',
    locale: 'zh',
  })
  const storedSre = sreEvalList.find(m => m.opportunityId === sreSibling.id)
  assert.equal(storedSre.tier, 'skip')
  const restoredSre = resolveCachedJobMatch(storedSre, sreSibling, avoidGoalClean, 'zh')
  assert.equal(restoredSre.match.tier, 'skip')
  assert.equal(isSpotlightEligibleJob({ ...sreSibling, match: { ...restoredSre.match, zone: restoredSre.zone } }), false)

  // 2. Host sort order: rubric_v2 good beats legacy_v1 top
  const sorted = sortOpportunitiesForView({
    mappedJobs: [
      { id: 'leg-top', stage: 'discovered', receiptCount: 0, match: { zone: 'legacy_v1', tier: 'top', score: 95 } },
      { id: 'v2-good', stage: 'discovered', receiptCount: 0, match: { zone: 'rubric_v2', tier: 'good', rubric: { D: 2, E: 3, L: null } } },
    ],
    patrolProfile: pClean,
    feedbackMap: {},
    isTrackedJob: () => false,
    isOpenListing: () => true,
    stageRank: () => 1,
  })
  assert.deepEqual(sorted.map(j => j.id), ['v2-good', 'leg-top'])

  // 3. Host integration: purge-legacy-matches deletes only legacy_v1 and keeps rubric_v2 intact
  const harness = createFetchHarness()
  const action = async payload => {
    const r = await harness.call('POST', '/api/career-agent/action', payload)
    assert.equal(r.status, 200)
    return r.json.result
  }
  const hostCtx = () => ({
    profileContext: { dir },
    connection: harness.connection,
    llm: { listProviders: () => [{ id: 'mock', name: 'Mock' }], prepareCall: async () => { throw new Error('unused') } },
    sessionQuery: { listSessions: async () => [], readTitleSnapshots: async () => [] },
    get() {},
    on() {},
    emit() {},
    provide() {},
    effect(fn) { dispose = fn() },
  })
  await apply(hostCtx())

  await action({ action: 'configure', config: { mode: 'off', sendToModel: false, goal: 'AI Infra', searchTerms: ['AI Infra'] } })
  const rAdd = await action({
    action: 'resume-import',
    title: 'Master',
    text: '# Candidate\n\n6 年 Kubernetes 与大规模 GPU 推理系统研发经验。',
  })
  await action({ action: 'resume-review', id: rAdd.id, decision: 'approve' })
  const jV2 = {
    id: 'oneoff:v2-1',
    provider: 'greenhouse',
    sourceId: 'greenhouse:acme',
    company: 'DeepSeek',
    title: '推理研发',
    location: '北京',
    jd: '负责 GPU 推理引擎与系统研发。',
    oneOff: true,
    verifiedAt: '2026-11-28T00:00:00Z',
  }
  const jLeg = {
    id: 'oneoff:leg-1',
    provider: 'greenhouse',
    sourceId: 'greenhouse:acme',
    company: 'OldCo',
    title: '后端平台',
    location: '上海',
    jd: '负责服务后端架构研发。',
    oneOff: true,
    verifiedAt: '2026-11-28T00:00:00Z',
  }

  const st0Res = await harness.call('GET', '/api/career-agent/state?locale=zh')
  assert.equal(st0Res.status, 200)
  const st0 = st0Res.json
  const fp = st0.triageSummary.fingerprint
  await dispose()
  dispose = null
  await mutateProfileDiskState(join(dir, 'career-broker'), ctrl => {
    ctrl.opportunities.push(jV2, jLeg)
    ctrl.jobMatches = {
      [jV2.id]: {
        opportunityId: jV2.id,
        mode: 'llm',
        protocolVersion: RUBRIC_PROTOCOL_VERSION,
        tier: 'top',
        reason: '高度契合',
        caution: '',
        rubric: {
          version: RUBRIC_PROTOCOL_VERSION,
          D: 3,
          E: 2,
          L: null,
          incomplete: false,
          jdEvidence: [{ id: 'J1', text: jV2.jd }],
          resumeEvidence: [{ id: 'R1', text: '# Candidate' }],
        },
        fingerprint: fp,
      },
      [jLeg.id]: {
        opportunityId: jLeg.id,
        mode: 'llm',
        tier: 'top',
        score: 91,
        roleQuote: '负责服务后端架构研发',
        reason: '旧版高分',
        fingerprint: fp,
      },
    }
  })
  await apply(hostCtx())

  const stBefore = (await harness.call('GET', '/api/career-agent/state?locale=zh')).json
  assert.equal(stBefore.triageSummary.rubricV2Count, 1)
  assert.equal(stBefore.triageSummary.legacyCount, 1)

  const purgeRes = await action({ action: 'purge-legacy-matches' })
  assert.equal(purgeRes.purgedCount, 1)

  const stAfter = (await harness.call('GET', '/api/career-agent/state?locale=zh')).json
  assert.equal(stAfter.triageSummary.rubricV2Count, 1)
  assert.equal(stAfter.triageSummary.legacyCount, 0)
  assert.equal(stAfter.opportunities.find(o => o.id === jV2.id).match.zone, 'rubric_v2')
  assert.equal(stAfter.opportunities.find(o => o.id === jLeg.id).match.zone, 'pending_local')

  // 4. job-feedback pinned -> dismissed -> clear works end-to-end without deadlock and never invalidates rubric_v2 or legacyDismissFingerprint cache
  const legPinnedOpp = {
    id: 'oneoff:leg-pinned',
    provider: 'greenhouse',
    sourceId: 'greenhouse:acme',
    company: 'PinnedOldCo',
    title: '平台开发',
    location: '上海',
    jd: '负责分布式服务端平台架构研发。',
    oneOff: true,
    verifiedAt: '2026-11-28T00:00:00Z',
  }
  await action({ action: 'job-feedback', id: jV2.id, status: 'pinned' })
  await dispose()
  dispose = null
  const preDismissFp = buildPatrolSearchProfile({
    resumeText: '# Candidate\n\n6 年 Kubernetes 与大规模 GPU 推理系统研发经验。',
    goal: 'AI Infra',
    searchTerms: ['AI Infra'],
    feedback: {
      'old-dismissed': { status: 'dismissed', reason: 'company', company: 'SkipCo', title: 'QA', location: '北京' },
    },
  }).legacyDismissFingerprint
  await mutateProfileDiskState(join(dir, 'career-broker'), ctrlMig => {
    ctrlMig.opportunities.push(legPinnedOpp)
    ctrlMig.jobFeedback = {
      ...ctrlMig.jobFeedback,
      'old-dismissed': { status: 'dismissed', reason: 'company', company: 'SkipCo', title: 'QA', location: '北京' },
      [legPinnedOpp.id]: { status: 'pinned', company: legPinnedOpp.company, title: legPinnedOpp.title, location: legPinnedOpp.location },
    }
    ctrlMig.jobMatches[jV2.id].fingerprint = preDismissFp
    ctrlMig.jobMatches[legPinnedOpp.id] = {
      opportunityId: legPinnedOpp.id,
      mode: 'llm',
      tier: 'top',
      score: 90,
      roleQuote: '负责分布式服务端平台架构研发',
      reason: '已收藏旧版评分应保留',
      fingerprint: preDismissFp,
    }
  })
  await apply(hostCtx())

  // Boot sees upgraded legacyDismissFingerprint as valid rubric_v2 AND legacyCount ignores pinned role
  const stUpgraded = (await harness.call('GET', '/api/career-agent/state?locale=zh')).json
  assert.equal(stUpgraded.opportunities.find(o => o.id === jV2.id).match.zone, 'rubric_v2')
  assert.equal(stUpgraded.triageSummary.legacyCount, 0)

  // Adding another feedback migrates legacyDismissFingerprint in-place AND purge skips pinned & prior-goal legacy entries
  await dispose()
  dispose = null
  await mutateProfileDiskState(join(dir, 'career-broker'), ctrlMig => {
    ctrlMig.opportunities.push({
      id: 'oneoff:prior-goal-leg',
      provider: 'greenhouse',
      sourceId: 'greenhouse:acme',
      company: 'PriorGoalCo',
      title: '架构师',
      location: '北京',
      jd: '负责服务端架构。',
      oneOff: true,
      verifiedAt: '2026-11-28T00:00:00Z',
    })
    ctrlMig.jobMatches['oneoff:prior-goal-leg'] = {
      opportunityId: 'oneoff:prior-goal-leg',
      mode: 'llm',
      tier: 'top',
      score: 88,
      roleQuote: '负责服务端架构',
      reason: '旧目标评分不应被当前目标清理删除',
      fingerprint: 'stale-other-goal-fp',
    }
  })
  await apply(hostCtx())

  await action({ action: 'job-feedback', id: jLeg.id, status: 'dismissed', reason: 'other' })
  const stPostDismiss = (await harness.call('GET', '/api/career-agent/state?locale=zh')).json
  assert.equal(stPostDismiss.opportunities.find(o => o.id === jV2.id).match.zone, 'rubric_v2')
  const purgeEmpty = await action({ action: 'purge-legacy-matches' })
  assert.equal(purgeEmpty.purgedCount, 0, 'purge must ignore pinned and prior-goal legacy entries excluded from triageSummary.legacyCount')
  const ctrlAfterPurge = await readProfileDiskState(join(dir, 'career-broker'))
  assert.ok(ctrlAfterPurge.jobMatches[legPinnedOpp.id], 'pinned legacy match stays preserved')
  assert.ok(ctrlAfterPurge.jobMatches['oneoff:prior-goal-leg'], 'prior-goal legacy match stays preserved')

  await action({ action: 'job-feedback', id: jV2.id, status: 'clear' })
  const stCleared = (await harness.call('GET', '/api/career-agent/state?locale=zh')).json
  assert.equal(stCleared.opportunities.find(o => o.id === jV2.id).feedback, null)
  assert.equal(stCleared.opportunities.find(o => o.id === jV2.id).match.zone, 'rubric_v2')
})

test('selectSpotlightBatch relaxes company cap before repeating cards from previous batch in single-company pools', () => {
  const singleCoPool = Array.from({ length: 12 }, (_, idx) =>
    makeRubricJob(`sc-${idx + 1}`, {
      company: 'SoloCorp',
      title: `AI Infra Role ${idx + 1}`,
      firstSeenAt: `2026-11-${String(10 + idx).padStart(2, '0')}T00:00:00Z`,
    }),
  )
  const b1 = selectSpotlightBatch(singleCoPool, {}, { batchSize: 6 })
  assert.equal(b1.items.length, 6)
  const b1Ids = new Set(b1.items.map(j => j.id))
  const b2 = selectSpotlightBatch(singleCoPool, {}, { excludeIds: b1Ids, batchSize: 6 })
  assert.equal(b2.items.length, 6)
  const overlap = b2.items.filter(j => b1Ids.has(j.id))
  assert.equal(overlap.length, 0, 'all 6 second-batch cards must be distinct from batch 1 when pool has 12 single-company roles')
})

test('selectSpotlightBatch excludes demoted roles and stops backfilling excluded previous-batch roles', () => {
  const pool = [
    makeRubricJob('fresh-1', { company: 'Alpha', title: 'Infra 1' }),
    makeRubricJob('prev-1', { company: 'Beta', title: 'Infra 2' }),
    makeRubricJob('demoted-1', { company: 'Gamma', title: 'Infra 3' }),
  ]
  const exposures = {
    'demoted-1': { count: 3, lastDay: '2026-12-01' },
  }
  const batch = selectSpotlightBatch(pool, exposures, { excludeIds: new Set(['prev-1']) })
  assert.deepEqual(batch.items.map(j => j.id), ['fresh-1'])
  assert.equal(batch.demotedCount, 1)
  assert.equal(batch.totalEligibleCount, 2)

  const exhausted = selectSpotlightBatch(pool, exposures, { excludeIds: new Set(['fresh-1', 'prev-1']) })
  assert.deepEqual(exhausted.items, [])
})
