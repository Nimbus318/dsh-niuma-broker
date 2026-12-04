import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createFetchHarness } from './_fetch-harness.mjs'
import { apply } from '../src/host.mjs'
import {
  buildPatrolSearchProfile,
  jobContentFingerprint,
  legacyJobContentFingerprint,
  rankOpportunitiesBm25f,
  resolveCachedJobMatch,
  scoreOpportunityHeuristic,
} from '../src/job-triage.mjs'
import { classifyLocationFit, queryJobs } from '../src/job-query.mjs'
import {
  INSIGHTS_METHOD_VERSION,
  analyzeMarketCorpus,
  extractJobMarketFeatures,
  shouldAutoRefreshMarketInsight,
} from '../src/market-insights.mjs'
import { ProfileStore, readProfileDiskState } from '../src/profile-store.mjs'
import { applyIntentPatch, migrateLegacyGoalToIntent } from '../src/search-intent.mjs'
import { segmentTextForRubric } from '../src/triage-rubric.mjs'

function makeTestCtx(dir, harness) {
  const disposers = []
  const ctx = {
    profileContext: { dir },
    connection: harness.connection,
    sessionQuery: {
      listSessions: async () => [],
      readTitleSnapshots: async () => [],
      readSession: async () => ({ events: [] }),
    },
    llm: {
      listProviders: () => [],
      listModels: async () => [],
    },
    tools: {
      register: () => () => {},
    },
    emit() {},
    on: () => () => {},
    provide() {},
    get: key => (key === 'tools' ? ctx.tools : null),
    effect(fn) {
      const stop = fn?.()
      if (typeof stop === 'function') disposers.push(stop)
      else if (stop && typeof stop.then === 'function') disposers.push(() => stop.then(d => typeof d === 'function' && d()))
    },
  }
  return {
    ctx,
    dispose: async () => {
      for (const stop of disposers.reverse()) await stop?.()
    },
  }
}

test('Wave 0 baseline: Distributed title leakage, orgUnit location leak, and small-sample fallbackToAll cohort swap', () => {
  const resumeText = '- 主导大规模 Kubernetes GPU 调度系统与 Go 分布式控制面开发。'
  const snapshotHash = createHash('sha256')
    .update(segmentTextForRubric(resumeText, 'R').numberedText)
    .digest('hex')
    .slice(0, 12)
  const jdText = '负责分布式系统基础设施与 Kubernetes 调度开发，要求 3 年以上相关经验。'
  const profile = buildPatrolSearchProfile({
    resumeText,
    goal: '上海 / 北京 / 远程 AI Infra 资深工程师',
    searchTerms: ['Kubernetes'],
    targetCities: [],
  })

  // 1a. Current broken title leakage: "Staff Distributed Systems Engineer" in Hangzhou hits remote!
  const hzDistributedJob = {
    id: 'hz-dist-1',
    company: 'HangCo',
    title: 'Staff Distributed Systems Engineer',
    location: '杭州',
    jd: jdText,
    match: {
      zone: 'rubric_v2',
      tier: 'top',
      rubric: { D: 3, E: 2, L: 2, incomplete: false, snapshotHash, resumeId: 'r-base', jdEvidence: [], resumeEvidence: [] },
    },
  }
  const baseFeats = extractJobMarketFeatures(hzDistributedJob)
  assert.equal(baseFeats.locations.has('hangzhou'), true)
  assert.equal(baseFeats.locations.has('remote'), false, 'Wave 2: Distributed in title must NEVER leak remote')

  // Reproduce fixed 4 -> 51 progression when 45 Hangzhou-only Distributed jobs exist
  const mixedWithDistributed = [
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `sh-base-${i}`,
      company: 'ShCo',
      title: 'AI Infra 工程师',
      location: '上海',
      jd: jdText,
      match: { zone: 'rubric_v2', tier: 'top', rubric: { D: 3, E: 2, L: 2, incomplete: false, snapshotHash, resumeId: 'r-base', jdEvidence: [], resumeEvidence: [] } },
    })),
    ...Array.from({ length: 45 }, (_, i) => ({
      ...hzDistributedJob,
      id: `hz-dist-${i}`,
    })),
    ...Array.from({ length: 2 }, (_, i) => ({
      ...hzDistributedJob,
      id: `hz-pure-${i}`,
      title: 'Kubernetes 平台工程师',
    })),
  ]
  const beforeHz = analyzeMarketCorpus({
    opportunities: mixedWithDistributed,
    resumeText,
    goal: '上海 / 北京 / 远程 AI Infra 资深工程师',
    searchTerms: ['Kubernetes'],
    targetCities: [],
    scope: 'target',
    basisResume: { id: 'r-base', title: 'Base' },
  })
  const afterHz = analyzeMarketCorpus({
    opportunities: mixedWithDistributed,
    resumeText,
    goal: '上海 / 北京 / 远程 AI Infra 资深工程师',
    searchTerms: ['Kubernetes'],
    targetCities: ['杭州'],
    scope: 'target',
    basisResume: { id: 'r-base', title: 'Base' },
  })
  assert.equal(beforeHz.activeCount, 4, 'Wave 2: only 4 Shanghai jobs are in target before adding Hangzhou')
  assert.equal(afterHz.activeCount, 51)
  assert.equal(afterHz.v3.cityFit.items.find(c => c.id === 'hangzhou')?.fitCount, 47)
  assert.equal(beforeHz.v3.cityFit.items.find(c => c.id === 'hangzhou')?.marginalAddCount, 47)

  // 1b. Separated orgUnit metadata ("北京业务群") never leaks into job locations
  const orgUnitLeak = extractJobMarketFeatures({
    id: 'org-leak-1',
    title: '平台开发工程师',
    location: '上海',
    rawLocation: '上海',
    orgUnit: '北京业务群',
    jd: jdText,
  })
  assert.equal(orgUnitLeak.locations.has('shanghai'), true)
  assert.equal(orgUnitLeak.locations.has('beijing'), false, 'Wave 2: orgUnit stays separate from location')

  // 2. Small-sample target cohort stays strictly 1 / 1 (never swaps in 15 off-target Hangzhou jobs!)
  const fallbackJobs = [
    {
      id: 'fb-sh-1',
      company: 'ShCo',
      title: 'AI Infra',
      location: '上海',
      jd: jdText,
      match: { zone: 'rubric_v2', tier: 'top', rubric: { D: 3, E: 3, L: 2, incomplete: false, snapshotHash, resumeId: 'r-base', jdEvidence: [], resumeEvidence: [] } },
    },
    ...Array.from({ length: 15 }, (_, i) => ({
      id: `fb-hz-${i}`,
      company: 'HzCo',
      title: 'AI Infra',
      location: '杭州',
      jd: jdText,
      match: { zone: 'rubric_v2', tier: 'top', rubric: { D: 3, E: 3, L: 2, incomplete: false, snapshotHash, resumeId: 'r-base', jdEvidence: [], resumeEvidence: [] } },
    })),
    ...Array.from({ length: 20 }, (_, i) => ({
      id: `fb-skip-${i}`,
      company: 'AcctCo',
      title: 'Accountant',
      location: '北京',
      jd: jdText,
      match: { zone: 'rubric_v2', tier: 'skip', rubric: { D: 0, E: 3, L: 2, incomplete: false, snapshotHash, resumeId: 'r-base', jdEvidence: [], resumeEvidence: [] } },
    })),
  ]
  const fbRes = analyzeMarketCorpus({
    opportunities: fallbackJobs,
    resumeText,
    goal: '上海 AI Infra',
    scope: 'target',
    basisResume: { id: 'r-base', title: 'Base' },
  })
  assert.equal(fbRes.qualifyingCount, 1)
  assert.equal(fbRes.fallbackToAll, false, 'Wave 2: fallbackToAll removed')
  assert.equal(fbRes.activeCount, 1)
  assert.equal(fbRes.v3.blockerBreakdown.readyCount, 1)
  assert.deepEqual(fbRes.v3.blockerBreakdown.readyIds, ['fb-sh-1'])

  // Suppress unused warning on profile import until Wave 2/3 extends triage baseline assertions cleanly
  assert.ok(resolveCachedJobMatch(null, hzDistributedJob, profile, 'zh'))
})

test('Wave 0 baseline: negated goal extraction, trend cohort collision, and stale city report fingerprint', () => {
  // 3. Negated free-text goal "不考虑北京" must NEVER become positive targetCity!
  const negProfile = buildPatrolSearchProfile({
    resumeText: '- 5 年 Kubernetes 调度研发经验',
    goal: '想找 Kubernetes GPU 调度工程师，不考虑北京',
    searchTerms: ['Kubernetes'],
    targetCities: [],
  })
  assert.equal(negProfile.targetCities.includes('北京'), false, 'Wave 2: negated prose must not become positive target city')

  // 4. Upgrading/changing city filter must NOT collide with legacy methodVersion=2 baseline
  const jdK8s = '负责 Kubernetes 多集群 GPU 算力调度，要求 3 年以上云原生经验。'
  const jdSql = '负责 PostgreSQL 与 SQL 数据仓库及 BI 报表研发，要求 3 年以上经验。'
  const cohortMix = [
    ...Array.from({ length: 8 }, (_, i) => ({
      id: `tr-sh-${i}`,
      company: `Sh${i}`,
      title: 'K8s 工程师',
      location: '上海',
      jd: jdK8s,
      match: { zone: 'rubric_v2', tier: 'top', rubric: { D: 3, E: 2, L: 2, incomplete: false } },
    })),
    ...Array.from({ length: 8 }, (_, i) => ({
      id: `tr-hz-${i}`,
      company: `Hz${i}`,
      title: '数据工程师',
      location: '杭州',
      jd: jdSql,
      match: { zone: 'rubric_v2', tier: 'top', rubric: { D: 3, E: 2, L: 2, incomplete: false } },
    })),
  ]
  const legacyBaseline = [{
    methodVersion: INSIGHTS_METHOD_VERSION,
    dateKey: '2026-11-20',
    at: '2026-11-20T10:00:00.000Z',
    scope: 'target',
    activeCount: 16,
    jdCount: 16,
    new7d: 0,
    topSkills: [{ id: 'kubernetes', count: 8, pct: 50 }],
  }]
  const trNow = analyzeMarketCorpus({
    opportunities: cohortMix,
    goal: '上海工程师',
    scope: 'target',
    history: legacyBaseline,
    nowMs: Date.parse('2026-11-25T10:00:00.000Z'),
  })
  assert.equal(trNow.trendReady, false, 'Wave 3: incompatible baseline must reset trendReady')
  assert.equal(trNow.topSkills.find(s => s.id === 'kubernetes')?.deltaPct, null, 'Wave 3: incompatible filter baseline must not fabricate delta')

  // 5. Switching targetCities produces distinct fingerprint & intentKey and invalidates fresh cache
  const shJobs = Array.from({ length: 8 }, (_, i) => ({
    id: `fp-sh-${i}`, company: `ShCo${i % 3}`, title: 'K8s Engineer', location: '上海', jd: jdK8s,
    match: { zone: 'rubric_v2', tier: 'top', rubric: { D: 3, E: 2, L: 2, incomplete: false } },
  }))
  const hzJobs = Array.from({ length: 8 }, (_, i) => ({
    id: `fp-hz-${i}`, company: `HzCo${i % 3}`, title: 'SQL Engineer', location: '杭州', jd: jdSql,
    match: { zone: 'rubric_v2', tier: 'top', rubric: { D: 3, E: 2, L: 2, incomplete: false } },
  }))
  const all16 = [...shJobs, ...hzJobs]
  const nowMs = Date.parse('2026-11-25T10:00:00.000Z')
  const shReportAnalysis = analyzeMarketCorpus({ opportunities: all16, goal: '工程师', targetCities: ['上海'], scope: 'target', nowMs })
  const hzReportAnalysis = analyzeMarketCorpus({ opportunities: all16, goal: '工程师', targetCities: ['杭州'], scope: 'target', nowMs })
  assert.notEqual(shReportAnalysis.fingerprint, hzReportAnalysis.fingerprint, 'Wave 3: distinct city cohorts must produce distinct fingerprints')
  assert.notEqual(shReportAnalysis.intentKey, hzReportAnalysis.intentKey)
  const staleCheck = shouldAutoRefreshMarketInsight({
    analysis: hzReportAnalysis,
    existingReport: {
      generatedAt: '2026-11-24T10:00:00.000Z',
      fingerprint: shReportAnalysis.fingerprint,
      intentKey: shReportAnalysis.intentKey,
    },
    mode: 'search',
    boardsOn: true,
    sendToModel: true,
    nowMs,
  })
  assert.equal(staleCheck.should, true)
  assert.equal(staleCheck.reason, 'intent_changed')
})

test('Wave 0 baseline: two host instances interleaving partial configure patches clobber persisted settings', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'niuma-wave0-dual-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  const hA = createFetchHarness()
  const hB = createFetchHarness()
  const hostA = makeTestCtx(dir, hA)
  const hostB = makeTestCtx(dir, hB)
  await apply(hostA.ctx)
  await apply(hostB.ctx)
  t.after(async () => {
    await hostB.dispose()
    await hostA.dispose()
  })

  const r1 = await hA.call('POST', '/api/career-agent/action', {
    action: 'configure',
    config: { locale: 'en' },
  })
  assert.equal(r1.status, 200)

  const r2 = await hB.call('POST', '/api/career-agent/action', {
    action: 'configure',
    config: { intervalMinutes: 70 },
  })
  assert.equal(r2.status, 200)

  const disk = await readProfileDiskState(join(dir, 'career-broker'))
  assert.equal(disk.config.intervalMinutes, 70)
  assert.equal(disk.config.locale, 'en', 'Wave 1 fixed: hostB preserves hostA persisted locale=en across concurrent configure writes')
})

test('Wave 1: legacy migration, sealed placeholders, idempotent crash recovery, SearchIntent, 409 conflict, and atomic erase forget', async t => {
  // 1. SearchIntent safe migration: unambiguous positive vs negated prose + careerLevel separation
  const positiveIntent = migrateLegacyGoalToIntent({
    goal: '上海 / 北京 / 远程的 AI 基础设施与 Agent 平台资深工程师',
    searchTerms: ['AI Infra', 'Kubernetes'],
    targetCities: ['杭州'],
  })
  assert.deepEqual(positiveIntent.includeCities, ['上海', '北京', '杭州'])
  assert.equal(positiveIntent.remotePolicy, 'allowed')
  assert.equal(positiveIntent.targetSeniority, null)
  assert.equal(positiveIntent.migrationPendingReview, false)

  const negatedIntent = migrateLegacyGoalToIntent({
    goal: '想找 Kubernetes GPU 调度工程师，不考虑北京',
    searchTerms: ['Kubernetes'],
    targetCities: [],
  })
  assert.deepEqual(negatedIntent.includeCities, [], 'Negated city in prose must NOT become positive includeCity')
  assert.equal(negatedIntent.migrationPendingReview, true)
  assert.equal(negatedIntent.migrationNotes[0]?.kind, 'negated_city')
  assert.equal(negatedIntent.migrationNotes[0]?.city, '北京')

  const travelMixedIntent = migrateLegacyGoalToIntent({
    goal: '北京出差，想留上海',
    searchTerms: [],
    targetCities: [],
  })
  assert.deepEqual(travelMixedIntent.includeCities, ['上海'])
  assert.equal(travelMixedIntent.migrationPendingReview, true)
  assert.equal(travelMixedIntent.migrationNotes[0]?.city, '北京')

  // 2. Legacy career.json + watchdog.json migration -> sealed 999 placeholders, idempotent restart, & recovery error on corrupt state
  const dir = await mkdtemp(join(tmpdir(), 'niuma-wave1-mig-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const brokerDir = join(dir, 'career-broker')
  await mkdir(brokerDir, { recursive: true })
  const nowIso = '2026-11-20T08:00:00.000Z'
  await writeFile(join(brokerDir, 'career.json'), JSON.stringify({
    schemaVersion: 1,
    mode: 'search',
    sources: [{ id: 'github', projects: ['repo-1'], authorizedAt: nowIso }],
    preferences: { timezone: 'Asia/Shanghai', notificationHour: 20, notificationEndHour: 23, notificationsEnabled: false, allowReflections: false },
    events: [],
    evidence: [{
      id: 'ev-mig-1', sourceId: 'github', projectId: 'repo-1', status: 'approved', shareable: true,
      title: 'GPU Scheduler', text: 'Built gang scheduler for multi-node training.', occurredAt: nowIso, reviewedAt: nowIso,
    }],
    reflections: [],
    resumes: [],
    suggestions: [],
    workBricks: [],
    exclusions: [],
  }))
  await writeFile(join(brokerDir, 'watchdog.json'), JSON.stringify({
    version: 1,
    config: {
      goal: '上海 / 北京 / 远程的 AI Infra 资深工程师',
      searchTerms: ['GPU'],
      targetCities: ['杭州'],
      careerLevel: 'ic',
      sendToModel: true,
      model: 'mock:fast',
    },
    cursors: {},
    opportunities: [{
      id: 'manual:mig-1',
      provider: 'manual',
      sourceId: 'manual',
      company: 'MigCo',
      title: 'AI Infra 架构师',
      location: '上海',
      jd: '负责千卡集群调度研发与 Kubernetes 平台建设。',
      firstSeenAt: nowIso,
      verifiedAt: nowIso,
    }],
    jobMatches: { 'manual:mig-1': { opportunityId: 'manual:mig-1', mode: 'llm', tier: 'top' } },
    intels: [{ opportunityId: 'manual:mig-1', sourceIds: ['github'], evidenceIds: ['ev-mig-1'], summary: 'cached' }],
    marketInsights: { target: { generatedAt: nowIso, provenance: { sourceIds: ['github'], evidenceIds: ['ev-mig-1'] }, report: {} } },
    receipts: [{ id: 'r-mig-1', opportunityId: 'manual:mig-1', type: 'opened', source: 'manual', occurredAt: nowIso }],
    drafts: [],
    jobNotes: {},
    watch: { lastRun: nowIso, lastBoardRun: nowIso, nextRun: null, sessionNextRun: null, pendingSessionIds: [], lastError: null, results: [] },
  }))

  const h1 = createFetchHarness()
  const host1 = makeTestCtx(dir, h1)
  await apply(host1.ctx)

  // Verify sealed refusal placeholders on legacy paths
  const careerSeal = JSON.parse(await readFile(join(brokerDir, 'career.json'), 'utf8'))
  const watchdogSeal = JSON.parse(await readFile(join(brokerDir, 'watchdog.json'), 'utf8'))
  assert.equal(careerSeal.schemaVersion, 999)
  assert.equal(watchdogSeal.version, 999)

  // Verify hydrated state, SearchIntent, externalized JD blob, and revision
  const st1Res = await h1.call('GET', '/api/career-agent/state')
  assert.equal(st1Res.status, 200, st1Res.raw)
  const st1 = st1Res.json
  assert.deepEqual(st1.intent.includeCities, ['上海', '北京', '杭州'])
  assert.equal(st1.intent.remotePolicy, 'allowed')
  assert.equal(st1.intent.targetSeniority, null)
  assert.equal(st1.config.careerLevel, 'ic')
  assert.equal(st1.opportunities[0].jd, '负责千卡集群调度研发与 Kubernetes 平台建设。')
  assert.equal(st1.receipts?.length ?? (await readProfileDiskState(brokerDir)).receipts.length, 1)

  // Removing 北京 persists across restart and never resurrects from legacyGoalText
  await h1.call('POST', '/api/career-agent/action', {
    action: 'configure',
    config: { targetCityRemove: '北京' },
  })
  const revAfterRemove = (await h1.call('GET', '/api/career-agent/state')).json.revision
  // Stale expectedRevision rejected with 409 CONFLICT without overwriting state
  const staleConflict = await h1.call('POST', '/api/career-agent/action', {
    action: 'configure',
    expectedRevision: revAfterRemove - 1,
    config: { intervalMinutes: 120 },
  })
  assert.equal(staleConflict.status, 409)
  assert.equal(staleConflict.json.code, 'REVISION_CONFLICT')

  await host1.dispose()

  // Simulate mid-seal crash interruption cleanly (reset migration.json stage='committed' and restart)
  const migState = JSON.parse(await readFile(join(brokerDir, 'migration.json'), 'utf8'))
  await writeFile(join(brokerDir, 'migration.json'), JSON.stringify({ ...migState, stage: 'committed' }))

  const h2 = createFetchHarness()
  const host2 = makeTestCtx(dir, h2)
  await apply(host2.ctx)
  const st2 = (await h2.call('GET', '/api/career-agent/state')).json
  assert.deepEqual(st2.intent.includeCities, ['上海', '杭州'], 'Removed 北京 must stay removed across restart')
  assert.equal(JSON.parse(await readFile(join(brokerDir, 'migration.json'), 'utf8')).stage, 'sealed')

  // Atomic forget(erase=true) sweeps career evidence + evals + backups + unreachable blobs in one commit
  const forgetRes = await h2.call('POST', '/api/career-agent/action', {
    action: 'forget',
    source: 'github',
    erase: true,
  })
  assert.equal(forgetRes.status, 200)
  const postForget = await readProfileDiskState(brokerDir)
  assert.equal(postForget.career.evidence.length, 0)
  assert.deepEqual(postForget.jobMatches, {})
  assert.equal(postForget.intels.length, 0)
  assert.deepEqual(postForget.marketInsights, {})
  const blobFiles = await readdir(join(brokerDir, 'blobs'))
  assert.equal(blobFiles.some(f => f.startsWith('evals-')), false, 'Erased evals blob must be GC cleaned')
  await host2.dispose()

  // Corrupt state.json throws loud recovery error instead of resetting to empty
  const dirCorrupt = await mkdtemp(join(tmpdir(), 'niuma-wave1-corrupt-'))
  t.after(() => rm(dirCorrupt, { recursive: true, force: true }))
  await mkdir(join(dirCorrupt, 'career-broker'), { recursive: true })
  await writeFile(join(dirCorrupt, 'career-broker', 'state.json'), '{not-valid-json')
  const corruptStore = new ProfileStore({ dir: join(dirCorrupt, 'career-broker'), defaultConfig: {} })
  await assert.rejects(() => corruptStore.init(), /Corrupted profile state\.json/)
})

test('Round 1 Gate regressions: monotonic city expansion, remotePolicy matrix, title isolation, Xinjie HK fallback, and backup scrub/seals', async t => {
  const resumeText = '- 主导大规模 Kubernetes GPU 调度与 Distributed Infra 研发，熟悉 Go / Rust。'
  const jdText = '负责分布式 Kubernetes 与 GPU 调度基础设施研发。'

  // 1. Codex #1 & Grok #1: Exclude-only never mislabels non-excluded cities as off-target,
  //    and remote overlap reports net marginalAddCount (+2, never gross 47).
  const excludeOnlyPool = [
    ...Array.from({ length: 47 }, (_, i) => ({ id: `hz-${i}`, company: 'Co', title: 'Kubernetes Infra', location: '杭州', jd: jdText })),
    ...Array.from({ length: 40 }, (_, i) => ({ id: `sh-${i}`, company: 'Co', title: 'Kubernetes Infra', location: '上海', jd: jdText })),
    { id: 'bj-0', company: 'Co', title: 'Kubernetes Infra', location: '北京', jd: jdText },
  ]
  const excludeOnlyQuery = queryJobs(excludeOnlyPool, {
    intent: { roleSummary: 'Infra', searchTerms: ['Kubernetes'], excludeCities: ['北京'] },
    resumeText,
  })
  assert.equal(excludeOnlyQuery.targetIds.length, 87)
  const hzEx = excludeOnlyQuery.cityBreakdown.find(c => c.id === 'hangzhou')
  assert.equal(hzEx?.isTarget, true, 'Non-excluded 杭州 is already in scope when includeCities is empty')
  assert.equal(hzEx?.addToken, '', 'No expansion addToken offered when already in scope')

  const overlapPool = [
    ...Array.from({ length: 4 }, (_, i) => ({ id: `o-sh-${i}`, company: 'Co', title: 'Kubernetes Infra', location: '上海', jd: jdText })),
    ...Array.from({ length: 45 }, (_, i) => ({ id: `o-hzr-${i}`, company: 'Co', title: 'Kubernetes Infra', location: '杭州 / 远程', jd: jdText })),
    ...Array.from({ length: 2 }, (_, i) => ({ id: `o-hzo-${i}`, company: 'Co', title: 'Kubernetes Infra', location: '杭州', jd: jdText })),
  ]
  const overlapInsightsCold = analyzeMarketCorpus({
    opportunities: overlapPool,
    resumeText,
    goal: '上海 / 远程的 AI 基础设施与 Agent 平台资深工程师',
    searchTerms: ['Kubernetes'],
    scope: 'target',
  })
  assert.equal(overlapInsightsCold.activeCount, 49)
  assert.equal(overlapInsightsCold.v3.cityFit.offTargetHighlight?.marginalAddCount, 2, 'Cold highlight surfaces net marginal +2, never gross 47')
  const evaluatedOverlapPool = overlapPool.map(j => ({
    ...j,
    match: { zone: 'rubric_v2', tier: 'good', mode: 'llm', rubric: { version: 'rubric_v2', D: 3, E: 2, L: 3, incomplete: false } },
  }))
  const overlapInsights = analyzeMarketCorpus({
    opportunities: evaluatedOverlapPool,
    resumeText,
    goal: '上海 / 远程的 AI 基础设施与 Agent 平台资深工程师',
    searchTerms: ['Kubernetes'],
    scope: 'target',
  })
  assert.equal(overlapInsights.activeCount, 49)
  assert.equal(overlapInsights.v3.cityFit.offTargetHighlight?.id, undefined, 'Evaluated marginalAddCount=2 < 3 suppresses banner even when gross=47')
  const hzOverlap = overlapInsights.v3.cityFit.items.find(c => c.id === 'hangzhou')
  assert.equal(hzOverlap?.fitCount, 47)
  assert.equal(hzOverlap?.marginalAddCount, 2, 'Off-target marginal gain is strictly +2, not gross 47')

  // 2. Codex #5: remotePolicy works cleanly with empty and populated includeCities
  const remoteMatrixJobs = [
    { id: 'rm-onsite', title: 'Infra', location: '杭州', jd: jdText },
    { id: 'rm-remote', title: 'Infra', location: '全国远程', jd: jdText },
    { id: 'rm-hzrem', title: 'Infra', location: '杭州远程', jd: jdText },
  ]
  const countMatched = (intent) => remoteMatrixJobs.filter(j => classifyLocationFit(j, { intent }).status === 'matched').length
  assert.equal(countMatched({ remotePolicy: 'excluded', includeCities: [] }), 1, 'remotePolicy=excluded with empty includeCities keeps on-site 杭州')
  assert.equal(countMatched({ remotePolicy: 'allowed', includeCities: [] }), 3, 'remotePolicy=allowed with empty includeCities keeps on-site + remote')
  assert.equal(countMatched({ remotePolicy: 'only', includeCities: [] }), 2, 'remotePolicy=only matches only remote jobs')
  assert.equal(countMatched({ remotePolicy: 'excluded', includeCities: ['杭州'] }), 1, 'remotePolicy=excluded with 杭州 excludes 杭州远程')

  // 3. Grok #2: migrateLegacyGoalToIntent strips unambiguous cities from roleSummary & removes legacyGoalText
  const strippedIntent = migrateLegacyGoalToIntent({
    goal: '上海 / 北京 / 远程的 AI 基础设施与 Agent 平台资深工程师',
    searchTerms: ['AI Infra'],
  })
  assert.equal(strippedIntent.roleSummary, 'AI 基础设施与 Agent 平台资深工程师')
  assert.deepEqual(strippedIntent.includeCities, ['上海', '北京'])
  assert.equal(strippedIntent.remotePolicy, 'allowed')
  assert.equal('legacyGoalText' in strippedIntent, false)
  const patchedSpaceSlash = applyIntentPatch(strippedIntent, { goal: '上海 / 杭州 AI 架构师' })
  assert.equal(patchedSpaceSlash.roleSummary, 'AI 架构师')

  // 4. Grok #3: Title never triggers targetCity heuristic/BM25F hit, and 新界 in resume normalizes to 香港
  const spoofTitleJob = { id: 'spoof-1', company: 'Co', title: '北京业务线 Kubernetes 平台工程师', location: '杭州', jd: jdText }
  const bjProfile = buildPatrolSearchProfile({
    resumeText: '负责新界科学园云平台架构设计\n- 5 年 Kubernetes 调度器开发经验',
    goal: 'Kubernetes 工程师',
    searchTerms: ['Kubernetes'],
    targetCities: [],
  })
  assert.deepEqual(bjProfile.targetCities, ['香港'], '新界科学园 in resume normalizes to canonical 香港, never 新界')

  const strictBjProfile = buildPatrolSearchProfile({
    resumeText,
    goal: 'Kubernetes 工程师',
    searchTerms: ['Kubernetes'],
    targetCities: ['北京'],
  })
  const hScore = scoreOpportunityHeuristic(spoofTitleJob, strictBjProfile, 'zh')
  const locRow = hScore.breakdown.find(b => b.key === 'location')
  assert.equal(String(locRow?.detail || '').includes('命中目标城市'), false, 'Title city must never count as location match')
  assert.equal((locRow?.delta ?? 0) < 0, true, 'Listed Hangzhou outside Beijing target must penalize location score')
  const bm = rankOpportunitiesBm25f([spoofTitleJob], strictBjProfile)
  assert.equal(bm[0]?.cityHit || '', '')

  // 5. Codex #2, #3, #4: Migration preserves pre-v0.2.1 jobMatches hashes, empty dir seals legacy writers,
  //    and resume-delete scrubs legacy backup career.json
  const dirFresh = await mkdtemp(join(tmpdir(), 'niuma-fresh-seal-'))
  t.after(() => rm(dirFresh, { recursive: true, force: true }))
  const freshBroker = join(dirFresh, 'career-broker')
  const freshStore = new ProfileStore({ dir: freshBroker, defaultConfig: {} })
  await freshStore.init()
  const freshCareerSeal = JSON.parse(await readFile(join(freshBroker, 'career.json'), 'utf8'))
  const freshWatchSeal = JSON.parse(await readFile(join(freshBroker, 'watchdog.json'), 'utf8'))
  assert.equal(freshCareerSeal.schemaVersion, 999, 'Empty dir init seals career.json immediately')
  assert.equal(freshWatchSeal.version, 999, 'Empty dir init seals watchdog.json immediately')

  const dirUpgrade = await mkdtemp(join(tmpdir(), 'niuma-upgrade-rekey-'))
  t.after(() => rm(dirUpgrade, { recursive: true, force: true }))
  const upBroker = join(dirUpgrade, 'career-broker')
  await mkdir(upBroker, { recursive: true })
  const secretResumeText = '# Secret Candidate\nSECRET_MARKER_RESUME_BODY_DELETE_ME\n- Kubernetes 调度架构经验'
  await writeFile(join(upBroker, 'career.json'), JSON.stringify({
    schemaVersion: 1,
    mode: 'search',
    sources: [],
    preferences: { goal: 'Kubernetes' },
    events: [],
    evidence: [],
    reflections: [],
    suggestions: [],
    resumes: [
      { id: 'r-del', title: 'Archived Secret', status: 'approved', archivedAt: '2026-12-01T00:00:00Z', kind: 'imported', text: secretResumeText, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' },
    ],
  }))
  const upJob = { id: 'up-j1', company: 'Acme', title: 'K8s Engineer', location: '上海 · 技术研发部', jd: jdText, fetchedAt: '2026-12-01T00:00:00Z', sourceId: 'greenhouse:acme' }
  const oldFp = legacyJobContentFingerprint(upJob)
  const newFp = jobContentFingerprint(upJob)
  assert.notEqual(oldFp, newFp)
  await writeFile(join(upBroker, 'watchdog.json'), JSON.stringify({
    version: 1,
    config: { goal: 'Kubernetes', searchTerms: ['Kubernetes'], targetCities: ['上海'] },
    opportunities: [upJob],
    jobMatches: {
      'up-j1': { tier: 'good', mode: 'llm', reason: 'Strong K8s match', jobFingerprint: oldFp, rubric: { version: 'rubric_v2', D: 3, E: 2, L: 3, incomplete: false } },
    },
  }))

  const hUp = createFetchHarness()
  const hostUp = makeTestCtx(dirUpgrade, hUp)
  await apply(hostUp.ctx)
  const upDisk = await readProfileDiskState(upBroker)
  assert.equal(upDisk.jobMatches['up-j1'].jobFingerprint, newFp, 'Upgrade migration rekeys pre-v0.2.1 jobFingerprint onto new fingerprint')
  const delRes = await hUp.call('POST', '/api/career-agent/action', { action: 'resume-delete', id: 'r-del' })
  assert.equal(delRes.status, 200, delRes.raw)
  const backupDirs = await readdir(join(upBroker, 'backups'))
  for (const sub of backupDirs) {
    let rawBk = ''
    try { rawBk = await readFile(join(upBroker, 'backups', sub, 'career.json'), 'utf8') } catch {}
    assert.equal(rawBk.includes('SECRET_MARKER_RESUME_BODY_DELETE_ME'), false, 'Permanent delete scrubs archived resume from migration backups')
  }
  await hostUp.dispose()
})

test('Round 2 Gate regressions: concurrent resume delete, read-only backup retry on restart, manifest-less backup TTL, and remotePolicy=only city expansion', async t => {
  const jdText = '负责分布式 Kubernetes 与 GPU 调度基础设施研发。'
  const resumeText = '- 主导大规模 Kubernetes GPU 调度器研发。'

  // 1. remotePolicy=only keeps 'only' when adding Hangzhou (never switches to 'allowed' or pulls onsite Shanghai / Beijing remote)
  const remoteOnlyPool = [
    { id: 'ro-sh-onsite', company: 'Co', title: 'Kubernetes Infra', location: '上海', jd: jdText },
    { id: 'ro-sh-rem', company: 'Co', title: 'Kubernetes Infra', location: '上海远程', jd: jdText },
    { id: 'ro-bj-rem', company: 'Co', title: 'Kubernetes Infra', location: '北京远程', jd: jdText },
    { id: 'ro-hz-onsite', company: 'Co', title: 'Kubernetes Infra', location: '杭州', jd: jdText },
    { id: 'ro-hz-rem', company: 'Co', title: 'Kubernetes Infra', location: '杭州远程', jd: jdText },
  ]
  const qRemoteOnly = queryJobs(remoteOnlyPool, {
    intent: { roleSummary: 'Infra', searchTerms: ['Kubernetes'], includeCities: ['上海'], remotePolicy: 'only' },
    resumeText,
  })
  assert.deepEqual(qRemoteOnly.targetIds, ['ro-sh-rem'])
  const hzRemoteOnly = qRemoteOnly.cityBreakdown.find(c => c.id === 'hangzhou')
  assert.equal(hzRemoteOnly?.marginalAddCount, 1, 'Only ro-hz-rem enters when remotePolicy=only stays preserved')
  assert.deepEqual(hzRemoteOnly?.marginalAddIds, ['ro-hz-rem'])
  assert.equal(hzRemoteOnly?.expandPatch?.intent?.remotePolicy, undefined, 'Must NOT override remotePolicy=only to allowed')

  // 2. Concurrent permanent delete of 2 archived resumes + EACCES durable retry + 14-day backup TTL pruning
  const dirConc = await mkdtemp(join(tmpdir(), 'niuma-conc-bk-'))
  t.after(async () => {
    await chmod(join(dirConc, 'career-broker', 'backups'), 0o700).catch(() => {})
    await rm(dirConc, { recursive: true, force: true })
  })
  const concBroker = join(dirConc, 'career-broker')
  await mkdir(concBroker, { recursive: true })
  await writeFile(join(concBroker, 'career.json'), JSON.stringify({
    schemaVersion: 1,
    mode: 'search',
    sources: [{ id: 'github', label: 'GitHub', authorizedAt: '2026-12-01T00:00:00Z' }],
    preferences: { goal: 'Kubernetes' },
    events: [],
    evidence: [{ id: 'ev-src', sourceId: 'github', title: 'K8s work', text: 'Kubernetes cluster work', status: 'approved', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' }],
    reflections: [],
    suggestions: [],
    resumes: [
      { id: 'rc-1', title: 'Archived 1', status: 'approved', archivedAt: '2026-12-01T00:00:00Z', kind: 'imported', text: 'CONC_SECRET_ONE\n- Kubernetes', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' },
      { id: 'rc-2', title: 'Archived 2', status: 'approved', archivedAt: '2026-12-01T00:00:00Z', kind: 'imported', text: 'CONC_SECRET_TWO\n- Kubernetes', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' },
      { id: 'rc-3', title: 'Archived 3', status: 'approved', archivedAt: '2026-12-01T00:00:00Z', kind: 'imported', text: 'RETRY_SECRET_THREE\n- Kubernetes', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' },
    ],
  }))
  await writeFile(join(concBroker, 'watchdog.json'), JSON.stringify({
    version: 1,
    config: { goal: 'Kubernetes', searchTerms: ['Kubernetes'], targetCities: ['上海'] },
    opportunities: [],
  }))

  const hConc = createFetchHarness()
  const hostConc = makeTestCtx(dirConc, hConc)
  await apply(hostConc.ctx)

  const [d1, d2] = await Promise.all([
    hConc.call('POST', '/api/career-agent/action', { action: 'resume-delete', id: 'rc-1' }),
    hConc.call('POST', '/api/career-agent/action', { action: 'resume-delete', id: 'rc-2' }),
  ])
  assert.equal(d1.status, 200, d1.raw)
  assert.equal(d2.status, 200, d2.raw)

  const bkSubs = await readdir(join(concBroker, 'backups'))
  for (const sub of bkSubs) {
    const raw = await readFile(join(concBroker, 'backups', sub, 'career.json'), 'utf8')
    assert.equal(raw.includes('CONC_SECRET_ONE'), false, 'Concurrent delete 1 scrubbed cleanly')
    assert.equal(raw.includes('CONC_SECRET_TWO'), false, 'Concurrent delete 2 scrubbed cleanly')
    assert.equal(raw.includes('RETRY_SECRET_THREE'), true)
  }

  // Make backups dir read-only so rc-3 scrub AND forget(erase:true) fail instead of returning false 200
  if (process.getuid?.() !== 0) {
    const backupsDir = join(concBroker, 'backups')
    const subDir = join(backupsDir, bkSubs[0])
    await chmod(subDir, 0o555)
    await chmod(backupsDir, 0o555)
    t.after(async () => {
      await chmod(backupsDir, 0o700).catch(() => {})
      await chmod(subDir, 0o700).catch(() => {})
    })
    const failDel = await hConc.call('POST', '/api/career-agent/action', { action: 'resume-delete', id: 'rc-3' })
    assert.notEqual(failDel.status, 200, 'Read-only backup scrub must reject rather than returning false HTTP 200')
    const failErase = await hConc.call('POST', '/api/career-agent/action', { action: 'forget', source: 'github', erase: true })
    assert.notEqual(failErase.status, 200, 'Read-only backup erase must reject rather than returning false erased:true')
    await hostConc.dispose()

    // Restore permissions and restart: durable pending flags finish both rc-3 scrub and full backups erase!
    await chmod(backupsDir, 0o700)
    await chmod(subDir, 0o700)
    const hRetry = createFetchHarness()
    const hostRetry = makeTestCtx(dirConc, hRetry)
    await apply(hostRetry.ctx)
    let remainingBackups = []
    try { remainingBackups = await readdir(backupsDir) } catch {}
    assert.equal(remainingBackups.length, 0, 'Restart after restoring permissions completes pending backup erase')
    await hostRetry.dispose()
  } else {
    await hostConc.dispose()
  }

  // Manifest-less interrupted backup older than 7 days is pruned on init()
  const dirTtl = await mkdtemp(join(tmpdir(), 'niuma-ttl-nomani-'))
  t.after(() => rm(dirTtl, { recursive: true, force: true }))
  const ttlBroker = join(dirTtl, 'career-broker')
  const ttlStore = new ProfileStore({ dir: ttlBroker, defaultConfig: {} })
  await ttlStore.init()
  const interruptedDir = join(ttlBroker, 'backups', 'legacy-interrupted')
  await mkdir(interruptedDir, { recursive: true })
  await writeFile(join(interruptedDir, 'career.json'), '{"resumes":[]}')
  const oldDate = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000)
  await utimes(interruptedDir, oldDate, oldDate)
  const ttlStore2 = new ProfileStore({ dir: ttlBroker, defaultConfig: {} })
  await ttlStore2.init()
  const afterTtl = await readdir(join(ttlBroker, 'backups'))
  assert.equal(afterTtl.includes('legacy-interrupted'), false, '14-day-old manifest-less backup must be pruned by TTL')
  await assert.rejects(
    () => ttlStore2.transact(() => {}, { withCatalog: true, withJds: false }),
    /requires withJds=true when withCatalog=true/,
  )
})

test('Copilot Pre-Submit P1-1: cold & warm inspector preserves rubric_v2 tier & reason when resume and evidence exist', async t => {
  const dirInsp = await mkdtemp(join(tmpdir(), 'niuma-insp-parity-'))
  t.after(() => rm(dirInsp, { recursive: true, force: true }))
  const inspBroker = join(dirInsp, 'career-broker')
  await mkdir(inspBroker, { recursive: true })
  const resumeText = '# Test Candidate\n- 主导大规模 GPU 与 Kubernetes 集群拓扑调度架构优化。'
  const evItem = {
    id: 'ev-insp-1',
    sourceId: 'manual',
    title: 'GPU 集群拓扑调度',
    text: '负责分布式 GPU 训练调度平台建设',
    status: 'approved',
    shareable: true,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  }
  const inspJob = {
    id: 'j-insp-1',
    company: 'AcmeCloud',
    title: 'Kubernetes 调度研发工程师',
    location: '上海',
    jd: '负责云原生 Kubernetes 平台与 GPU 拓扑感知调度架构研发。',
    fetchedAt: '2026-12-01T00:00:00Z',
    sourceId: 'greenhouse:acme',
  }
  const expectedProfile = buildPatrolSearchProfile({
    resumeText,
    goal: 'Kubernetes 调度架构',
    searchTerms: ['Kubernetes'],
    targetCities: ['上海'],
    evidence: [evItem],
  })
  await writeFile(join(inspBroker, 'career.json'), JSON.stringify({
    schemaVersion: 1,
    mode: 'search',
    sources: [{ id: 'manual', label: 'Manual', authorizedAt: '2026-12-01T00:00:00Z' }],
    preferences: { goal: 'Kubernetes 调度架构' },
    events: [],
    evidence: [evItem],
    reflections: [],
    suggestions: [],
    resumes: [
      { id: 'r-insp', title: 'Base Approved', status: 'approved', kind: 'imported', text: resumeText, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' },
    ],
  }))
  await writeFile(join(inspBroker, 'watchdog.json'), JSON.stringify({
    version: 1,
    config: {
      goal: 'Kubernetes 调度架构',
      searchTerms: ['Kubernetes'],
      targetCities: ['上海'],
      boards: [{ provider: 'greenhouse', slug: 'acme', company: 'AcmeCloud' }],
    },
    opportunities: [inspJob],
    jobMatches: {
      'j-insp-1': {
        tier: 'top',
        mode: 'llm',
        protocolVersion: 'rubric-v2',
        evalBasis: 'patrol',
        reason: 'RUBRIC_TOP_PARITY_REASON',
        fingerprint: expectedProfile.fingerprint,
        jobFingerprint: jobContentFingerprint(inspJob),
        rubric: {
          D: 3,
          E: 3,
          L: 3,
          incomplete: false,
          jdEvidence: [{ id: 'J1_1', text: '负责云原生 Kubernetes 平台与 GPU 拓扑感知调度架构研发' }],
          resumeEvidence: [{ id: 'R1', text: '主导大规模 GPU 与 Kubernetes 集群拓扑调度架构优化' }],
        },
      },
    },
  }))

  const hInsp = createFetchHarness()
  const hostInsp = makeTestCtx(dirInsp, hInsp)
  await apply(hostInsp.ctx)

  // Cold check BEFORE calling /state: inspector picker & snapshot must NOT discard rubric_v2 match for pending_local!
  const coldPicker = await hInsp.call('GET', '/api/career-agent/inspector?view=picker')
  assert.equal(coldPicker.status, 200, coldPicker.raw)
  const coldPickerRow = coldPicker.json.jobs?.find(j => j.id === 'j-insp-1')
  assert.equal(coldPickerRow?.matchTier, 'top', 'Cold inspector picker retains stored rubric_v2 tier=top with resume+evidence present')

  const coldSnap = await hInsp.call('GET', '/api/career-agent/inspector?view=snapshot&both=1')
  assert.equal(coldSnap.status, 200, coldSnap.raw)
  const coldRow = coldSnap.json.jobs?.items?.find(j => j.id === 'j-insp-1')
  assert.equal(coldRow?.matchTier, 'top', 'Cold inspector compare snapshot retains stored rubric_v2 tier=top with resume+evidence present')
  assert.equal(coldRow?.matchReason, 'RUBRIC_TOP_PARITY_REASON')

  // Parity against Jobs view (/state)
  const stateRes = await hInsp.call('GET', '/api/career-agent/state')
  assert.equal(stateRes.status, 200)
  const stateOpp = stateRes.json.opportunities.find(j => j.id === 'j-insp-1')
  assert.equal(stateOpp?.match?.tier, coldRow?.matchTier)
  assert.equal(stateOpp?.match?.reason, coldRow?.matchReason)
  assert.equal(stateOpp?.match?.zone, 'rubric_v2')
  await hostInsp.dispose()
})
