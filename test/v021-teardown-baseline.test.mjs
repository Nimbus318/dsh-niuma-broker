import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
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

  const disk = JSON.parse(await readFile(join(dir, 'career-broker', 'watchdog.json'), 'utf8'))
  // WAVE 1 CONTRACT: disk state must preserve BOTH locale === 'en' AND intervalMinutes === 70!
  assert.equal(disk.config.intervalMinutes, 70)
  assert.equal(disk.config.locale, 'auto', 'Baseline bug reproduces: hostB clobbered hostA persisted locale=en back to auto')
})
