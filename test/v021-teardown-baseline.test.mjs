import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createFetchHarness } from './_fetch-harness.mjs'
import { apply } from '../src/host.mjs'
import { buildPatrolSearchProfile, resolveCachedJobMatch } from '../src/job-triage.mjs'
import {
  INSIGHTS_METHOD_VERSION,
  analyzeMarketCorpus,
  extractJobMarketFeatures,
  shouldAutoRefreshMarketInsight,
} from '../src/market-insights.mjs'
import { ProfileStore, readProfileDiskState } from '../src/profile-store.mjs'
import { migrateLegacyGoalToIntent } from '../src/search-intent.mjs'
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
  // WAVE 2 CONTRACT: baseFeats.locations.has('remote') must become false and only hangzhou remains.
  assert.equal(baseFeats.locations.has('hangzhou'), true)
  assert.equal(baseFeats.locations.has('remote'), true, 'Baseline bug reproduces: Distributed in title leaks remote')

  // Reproduce 49 -> 51 vs expected 4 -> 51 when 45 Hangzhou-only Distributed jobs exist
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
  // WAVE 2 CONTRACT: beforeHz.activeCount === 4 && afterHz.activeCount === 51 (currently reproduces 49 -> 51!)
  assert.equal(beforeHz.activeCount, 49, 'Baseline bug reproduces: 45 Hangzhou-only jobs leaked via Distributed title')
  assert.equal(afterHz.activeCount, 51)
  assert.equal(afterHz.v3.cityFit.items.find(c => c.id === 'hangzhou')?.fitCount, 47)

  // 1b. Concatenated orgUnit location leak ("上海 · 北京业务群" currently hits both shanghai & beijing)
  const orgUnitLeak = extractJobMarketFeatures({
    id: 'org-leak-1',
    title: '平台开发工程师',
    location: '上海 · 北京业务群',
    jd: jdText,
  })
  // WAVE 2 CONTRACT: structured ingestion separates orgUnit from location so only shanghai matches.
  assert.equal(orgUnitLeak.locations.has('shanghai'), true)
  assert.equal(orgUnitLeak.locations.has('beijing'), true, 'Baseline bug reproduces: orgUnit string pollutes location')

  // 2. Small-sample fallbackToAll swaps 1 Shanghai match -> 16 readyIds including 15 Hangzhou jobs!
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
  // WAVE 2 CONTRACT: fallbackToAll removed; activeCount === 1, readyCount === 1, readyIds === ['fb-sh-1']
  assert.equal(fbRes.qualifyingCount, 1)
  assert.equal(fbRes.fallbackToAll, true, 'Baseline bug reproduces: fallbackToAll swaps target cohort')
  assert.equal(fbRes.v3.blockerBreakdown.readyCount, 16)

  // Suppress unused warning on profile import until Wave 2/3 extends triage baseline assertions cleanly
  assert.ok(resolveCachedJobMatch(null, hzDistributedJob, profile, 'zh'))
})

test('Wave 0 baseline: negated goal extraction, trend cohort collision, and stale city report fingerprint', () => {
  // 3. Negated free-text goal "不考虑北京" currently extracts beijing as targetCity!
  const negProfile = buildPatrolSearchProfile({
    resumeText: '- 5 年 Kubernetes 调度研发经验',
    goal: '想找 Kubernetes GPU 调度工程师，不考虑北京',
    searchTerms: ['Kubernetes'],
    targetCities: [],
  })
  // WAVE 1/2 CONTRACT: structured SearchIntent must not treat negated "不考虑北京" as positive includeCity!
  assert.equal(negProfile.targetCities.includes('北京'), true, 'Baseline bug reproduces: negated prose parsed as positive target city')

  // 4. Upgrading/changing city filter collides with legacy methodVersion=2 baseline to fabricate skill surge!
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
  // WAVE 3 CONTRACT: incompatible filter definitions must reset trend baseline (deltaPct === null, trendReady === false)
  assert.equal(trNow.topSkills.find(s => s.id === 'kubernetes')?.deltaPct, 50, 'Baseline bug reproduces: filter change misreported as +50pt market surge')

  // 5. Switching targetCities preserves identical fingerprint & tricks patrol refresh into returning fresh!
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
  // WAVE 3 CONTRACT: changing targetCities must produce distinct report fingerprints and reject fresh cache reuse
  assert.equal(shReportAnalysis.fingerprint, hzReportAnalysis.fingerprint, 'Baseline bug reproduces: distinct city cohorts share identical fingerprint')
  const staleCheck = shouldAutoRefreshMarketInsight({
    analysis: hzReportAnalysis,
    existingReport: { generatedAt: '2026-11-24T10:00:00.000Z', fingerprint: shReportAnalysis.fingerprint },
    mode: 'search',
    boardsOn: true,
    sendToModel: true,
    nowMs,
  })
  assert.equal(staleCheck.should, false)
  assert.equal(staleCheck.reason, 'fresh')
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
