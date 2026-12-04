import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../src/host.mjs'
import { createFetchHarness } from './_fetch-harness.mjs'
import {
  INSIGHTS_METHOD_VERSION,
  analyzeMarketCorpus,
  appendCityToGoal,
  extractDynamicJdTerms,
  extractJobMarketFeatures,
  normalizeMarketInsightReport,
  recordMarketHistorySnapshot,
  resolvePrimaryCity,
  selectRepresentativeJds,
  shouldAutoRefreshMarketInsight,
} from '../src/market-insights.mjs'

test('extractJobMarketFeatures merges canonical aliases and avoids short-token false positives', () => {
  const infraJob = {
    id: 'j-1',
    title: 'Senior AI Infra Engineer (Agent Sandbox)',
    location: '上海 / Remote',
    jd: 'Build K8s multi-tenant GPU scheduling and MicroVM sandbox runtimes in Golang and Rust. Experience with vLLM, KV-Cache, and OpenTelemetry preferred.',
    verifiedAt: '2026-11-22T02:00:00.000Z',
  }
  const feats = extractJobMarketFeatures(infraJob)
  assert.equal(feats.hasJd, true)
  assert.equal(feats.isSenior, true)
  assert.ok(feats.skillIds.has('kubernetes'))
  assert.ok(feats.skillIds.has('sandbox_microvm'))
  assert.ok(feats.skillIds.has('golang'))
  assert.ok(feats.skillIds.has('rust'))
  assert.ok(feats.skillIds.has('vllm_sglang'))
  assert.ok(feats.skillIds.has('inference_opt'))
  assert.ok(feats.skillIds.has('observability'))
  assert.ok(feats.locations.has('shanghai'))
  assert.ok(feats.locations.has('remote'))

  const benignJob = {
    id: 'j-2',
    title: 'Operations Coordinator',
    location: '北京',
    jd: 'Manage cargo logistics, category planning, algorithmically simple spreadsheets, and ongoing good vendor communication.',
    verifiedAt: '2026-11-22T02:00:00.000Z',
  }
  const benignFeats = extractJobMarketFeatures(benignJob)
  assert.equal(benignFeats.skillIds.has('golang'), false, 'must not match Go inside cargo/category/good/ongoing')
  assert.equal(benignFeats.skillIds.has('agent'), false)
  assert.equal(benignFeats.isSenior, false)
})

test('analyzeMarketCorpus computes 3-way coverage (covered / in_work_only / gap) and real trend deltas', () => {
  const nowMs = Date.parse('2026-11-22T10:00:00.000Z')
  const jobs = [
    {
      id: 'o1', company: '字节跳动', sourceId: 'feishu:bytedance', title: '资深 AI Infra 工程师', location: '上海',
      jd: '负责 Kubernetes 集群调度、vLLM 推理加速与 KV-Cache 优化，熟练掌握 Go 与 Python，具备 MicroVM 沙箱经验优先。',
      firstSeenAt: '2026-11-21T08:00:00.000Z', match: { score: 82, tier: 'top' }, matches: ['AI Infra'],
    },
    {
      id: 'o2', company: '小红书', sourceId: 'xiaohongshu:social', title: 'Agent 平台架构师', location: '上海',
      jd: '搭建多租户 Agent 编排平台与 MCP 工具调用体系，熟悉 Kubernetes、Go 与 Firecracker 弹性沙箱。',
      firstSeenAt: '2026-11-20T08:00:00.000Z', match: { score: 78, tier: 'top' }, matches: ['Agent'],
    },
    {
      id: 'o3', company: '字节跳动', sourceId: 'feishu:bytedance', title: '大模型推理引擎专家', location: '北京',
      jd: '深入优化 SGLang / vLLM 与 Prefill Decode 分离架构，熟悉 CUDA 算子与 Kubernetes 部署。',
      firstSeenAt: '2026-11-19T08:00:00.000Z', match: { score: 74, tier: 'good' }, matches: ['推理'],
    },
    {
      id: 'o4', company: '美团', sourceId: 'meituan:social', title: 'AI 算力调度工程师', location: '北京',
      jd: '负责千卡 GPU 算力调度、Kubernetes Volcano 调度器与 Go 后端服务，熟悉 MCP 与 Agent 平台。',
      firstSeenAt: '2026-11-18T08:00:00.000Z', match: { score: 66, tier: 'good' }, matches: ['算力调度'],
    },
  ]

  const priorHistory = [
    {
      methodVersion: INSIGHTS_METHOD_VERSION,
      dateKey: '2026-11-15',
      at: '2026-11-15T10:00:00.000Z',
      scope: 'target',
      activeCount: 4,
      jdCount: 4,
      new7d: 2,
      topSkills: [
        { id: 'kubernetes', count: 3, pct: 75 },
        { id: 'sandbox_microvm', count: 1, pct: 25 },
      ],
    },
  ]

  const result = analyzeMarketCorpus({
    opportunities: jobs,
    allRawOpportunities: jobs,
    resumeText: '8年基础架构经验，精通 Kubernetes 云原生集群与 Go 高并发分布式系统架构。',
    evidence: [
      {
        id: 'ev-1',
        status: 'approved',
        shareable: true,
        title: '落地基于 Firecracker MicroVM 的弹性代码沙箱',
        text: '独立设计并上线了 Firecracker 弹性沙箱与 MCP 工具调用隔离层，冷启动降至 120ms。',
        occurredAt: '2026-11-21T06:00:00.000Z',
      },
    ],
    goal: '上海 AI Infra 与 Agent 平台资深工程师',
    searchTerms: ['AI Infra', 'Agent'],
    history: priorHistory,
    scope: 'target',
    locale: 'zh',
    nowMs,
  })

  assert.equal(result.activeCount, 4)
  assert.equal(result.jdCount, 4)
  assert.equal(result.trendReady, true)

  const byId = new Map(result.topSkills.map(s => [s.id, s]))
  assert.equal(byId.get('kubernetes')?.coverage, 'covered')
  assert.equal(byId.get('golang')?.coverage, 'covered')
  assert.equal(byId.get('sandbox_microvm')?.coverage, 'in_work_only')
  assert.equal(byId.get('sandbox_microvm')?.matchedEvidence[0]?.id, 'ev-1')
  assert.equal(byId.get('sandbox_microvm')?.deltaPct, 25) // 50% - 25%
  assert.equal(byId.get('sandbox_microvm')?.trend, 'rising')
  assert.equal(byId.get('vllm_sglang')?.coverage, 'gap')
  assert.ok(result.coverageSummary.hiddenGemSkills.some(s => s.id === 'sandbox_microvm'))
  assert.equal(result.radarAxes.length, 5)
  assert.ok(byId.get('kubernetes')?.companyCount >= 3)
  assert.ok(byId.get('kubernetes')?.companyPct >= 75)
  assert.ok(result.companyTrackMatrix.companies.length >= 2)
  assert.ok(result.companyTrackMatrix.tracks.length >= 2)
  assert.ok(result.activitySeries.length >= 1)
  assert.equal(result.seniorCount + result.regularCount, result.activeCount)

  // Recording history snapshots deduplicates same-day updates and retains per-scope history
  const h1 = recordMarketHistorySnapshot(priorHistory, result, '2026-11-22T09:00:00.000Z')
  const h2 = recordMarketHistorySnapshot(h1, result, '2026-11-22T15:00:00.000Z')
  assert.equal(h2.length, 2)
  assert.equal(h2.at(-1).dateKey, '2026-11-22')
})

test('analyzeMarketCorpus aligns skill numerator with jdCount denominator so title-only jobs cannot inflate percentages', () => {
  const fullJd = 'Build Kubernetes multi-tenant cluster control plane and Go microservices with high reliability.'
  const mixedJobs = [
    { id: 'f1', company: 'Alpha', title: 'AI Infra Engineer', jd: fullJd },
    { id: 'f2', company: 'Beta', title: 'Platform Engineer', jd: fullJd },
    { id: 't1', company: 'Gamma', title: 'Go / Kubernetes Engineer', jd: '' },
    { id: 't2', company: 'Delta', title: 'Golang Systems Engineer', jd: 'Short note' },
    { id: 't3', company: 'Epsilon', title: 'Go Platform Engineer', jd: '' },
  ]
  const out = analyzeMarketCorpus({ opportunities: mixedJobs, scope: 'all', locale: 'en' })
  assert.equal(out.activeCount, 5)
  assert.equal(out.jdCount, 2)
  assert.equal(out.titleOnlyCount, 3)
  assert.equal(out.jdCompanyCount, 2)
  const goSkill = out.topSkills.find(s => s.id === 'golang')
  assert.ok(goSkill)
  assert.equal(goSkill.count, 2, 'title-only jobs must NOT be counted in skill numerator when full JDs exist')
  assert.equal(goSkill.companyCount, 2)
  assert.equal(goSkill.pct, 100)
})

test('shouldAutoRefreshMarketInsight respects consent, weekly cadence, significant shifts, and cooldowns', () => {
  const now = Date.parse('2026-11-22T12:00:00.000Z')
  const analysis = { activeCount: 50, jdCount: 45, fingerprint: 'fp-new' }

  assert.equal(shouldAutoRefreshMarketInsight({ analysis, sendToModel: false, mode: 'search', nowMs: now }).should, false)
  assert.equal(shouldAutoRefreshMarketInsight({ analysis, sendToModel: true, mode: 'off', nowMs: now }).should, false)
  assert.equal(shouldAutoRefreshMarketInsight({ analysis, sendToModel: true, mode: 'observe', nowMs: now }).should, false)
  assert.equal(shouldAutoRefreshMarketInsight({ analysis, sendToModel: true, mode: 'search', boardsOn: false, nowMs: now }).should, false)
  assert.equal(shouldAutoRefreshMarketInsight({ analysis: { activeCount: 2, jdCount: 2 }, sendToModel: true, mode: 'search', nowMs: now }).should, false)
  assert.deepEqual(
    shouldAutoRefreshMarketInsight({ analysis: { activeCount: 7, jdCount: 7, companyCount: 5 }, sendToModel: true, mode: 'search', nowMs: now }),
    { should: false, reason: 'insufficient_jds' },
  )
  assert.deepEqual(
    shouldAutoRefreshMarketInsight({ analysis: { activeCount: 12, jdCount: 12, companyCount: 2 }, sendToModel: true, mode: 'search', nowMs: now }),
    { should: false, reason: 'insufficient_companies' },
  )
  assert.equal(shouldAutoRefreshMarketInsight({ analysis, sendToModel: true, mode: 'search', nowMs: now }).reason, 'initial')

  // Fresh report (2 hours ago, same fingerprint, small delta) -> skip
  const fresh = { generatedAt: '2026-11-22T10:00:00.000Z', fingerprint: 'fp-new', sample: { activeCount: 48 } }
  assert.equal(shouldAutoRefreshMarketInsight({ existingReport: fresh, analysis, sendToModel: true, mode: 'search', nowMs: now }).should, false)

  // Significant market jump (+12 jobs) after 7 hours -> refresh
  const shifted = { generatedAt: '2026-11-22T05:00:00.000Z', fingerprint: 'fp-new', sample: { activeCount: 38 } }
  assert.equal(shouldAutoRefreshMarketInsight({ existingReport: shifted, analysis, sendToModel: true, mode: 'search', nowMs: now }).reason, 'significant_market_shift')

  // Profile fingerprint changed after 13 hours -> refresh
  const profileOld = { generatedAt: '2026-11-21T22:00:00.000Z', fingerprint: 'fp-old', sample: { activeCount: 50 } }
  assert.equal(shouldAutoRefreshMarketInsight({ existingReport: profileOld, analysis, sendToModel: true, mode: 'search', nowMs: now }).reason, 'profile_updated')

  // 8 days old -> weekly cadence refresh
  const weekOld = { generatedAt: '2026-11-14T10:00:00.000Z', fingerprint: 'fp-new', sample: { activeCount: 50 } }
  assert.equal(shouldAutoRefreshMarketInsight({ existingReport: weekOld, analysis, sendToModel: true, mode: 'search', nowMs: now }).reason, 'weekly_cadence')
})

test('normalizeMarketInsightReport safely handles partial or noisy model payloads', () => {
  const report = normalizeMarketInsightReport({
    headline: 'Agent 沙箱与推理降本成为 AI Infra 招聘核心增量',
    hotTrends: [{ title: '弹性沙箱', heat: 'surging', signal: '多家头部公司密集招 MicroVM 沙箱工程师。', skills: ['Sandbox', 'K8s'] }],
    requirementProfile: { baseline: ['Kubernetes', 'Go'], differentiators: ['KV-Cache'], emerging: ['MCP'] },
    personalAlignment: {
      verdict: '云原生底座扎实，补齐推理引擎经验即可冲击专家岗。',
      hiddenGems: [{ point: '工作已做沙箱隔离', detail: '建议将冷启动优化数据写入主干简历。', evidenceTitle: '弹性沙箱' }],
      gaps: [{ skill: 'vLLM', priority: 'high', why: '高频核心需求', howInCurrentJob: '用开源小集群做一次吞吐压测' }],
    },
  }, 'zh')

  assert.equal(report.hotTrends.length, 1)
  assert.equal(report.hotTrends[0].heat, 'surging')
  assert.equal(report.personalAlignment.hiddenGems.length, 1)
  assert.equal(report.personalAlignment.gaps[0].priority, 'high')
  assert.equal(Object.hasOwn(report, 'actionPlan'), false)
})

test('host exposes live marketRadar, generates market-insight report, and purges provenance on forget(erase)', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'career-market-insights-'))
  const harness = createFetchHarness()
  let dispose
  const ctx = {
    profileContext: { dir },
    connection: harness.connection,
    sessionQuery: {
      listSessions: async () => [],
      readSession: async () => ({ session: { id: 's1' }, events: [] }),
    },
    llm: {
      listProviders: () => [{ id: 'mock', models: [{ id: 'fast', name: 'Fast' }] }],
      async *stream() {
        const payload = {
          headline: 'AI Infra 市场向 Agent 沙箱与推理优化集中',
          marketSummary: '样本中 Kubernetes 与 Go 为底座，MicroVM 与 vLLM 为显著加分项。',
          hotTrends: [
            { title: 'Agent 安全沙箱', heat: 'surging', signal: '头部团队普遍要求容器/微虚机隔离。', skills: ['Sandbox', 'K8s'] },
          ],
          requirementProfile: { baseline: ['Kubernetes', 'Go'], differentiators: ['vLLM'], emerging: ['MCP'] },
          personalAlignment: {
            verdict: '基础架构功底扎实，日常工作中的沙箱经历值得立刻补进简历。',
            strengths: [{ point: 'K8s 与 Go 底座扎实', detail: '命中绝大多数核心岗的基础门槛。' }],
            hiddenGems: [{ point: 'Firecracker 沙箱实践', detail: '日常已落地但尚未写入简历。', evidenceTitle: '上线弹性沙箱' }],
            gaps: [{ skill: 'vLLM 推理优化', priority: 'high', why: '高频拉分要求', howInCurrentJob: '在内部工具链接入本地 vLLM 并做吞吐基准测试' }],
          },
        }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: JSON.stringify(payload) } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
    get: () => undefined,
    on() {},
    emit() {},
    provide() {},
    effect(fn) { dispose = fn() },
  }

  await apply(ctx)
  t.after(async () => {
    await dispose()
    await rm(dir, { recursive: true, force: true })
  })

  const req = (url, body) => harness.call(body ? 'POST' : 'GET', url, body)
  const act = body => req('/api/career-agent/action', body)
  const getState = async () => (await req('/api/career-agent/state')).data

  await act({
    action: 'configure',
    config: {
      mode: 'search',
      model: 'mock:fast',
      sendToModel: true,
      goal: 'AI Infra 与 Agent 平台资深工程师',
      searchTerms: ['AI Infra', 'Agent'],
      sources: [{ id: 'manual', projects: ['*'] }],
    },
  })

  const imported = await act({
    action: 'resume-import',
    title: '主干简历',
    text: '# 林予安\n资深基础设施工程师，精通 Kubernetes 与 Go 分布式系统架构。',
  })
  await act({ action: 'resume-review', id: imported.data.result.id, decision: 'approve' })

  const ingested = await act({
    action: 'ingest',
    event: {
      id: 'ev-work-sandbox',
      sourceId: 'manual',
      projectId: 'personal',
      kind: 'manual',
      occurredAt: '2026-11-21T08:00:00.000Z',
      evidence: [
        {
          title: '上线弹性沙箱',
          text: '独立上线了基于 Firecracker MicroVM 的弹性代码沙箱，冷启动耗时 120ms。',
          role: '核心负责人',
          impact: '冷启动耗时 120ms',
        },
      ],
    },
  })
  const evId = ingested.data.result.evidence[0].id
  await act({ action: 'review', id: evId, decision: 'approve', shareable: true })

  for (const job of [
    { company: '字节跳动', title: '资深 AI Infra 工程师', location: '上海', jd: '负责 Kubernetes、Go、vLLM 推理与 MicroVM 沙箱平台建设。' },
    { company: '小红书', title: 'Agent 平台工程师', location: '上海', jd: '负责 Agent 编排、MCP 工具调用、Kubernetes 与 Firecracker 安全沙箱。' },
    { company: '美团', title: '大模型推理引擎专家', location: '北京', jd: '负责 vLLM / SGLang 推理优化、KV-Cache 与 Go 网关研发。' },
    { company: '腾讯', title: '云原生算力调度工程师', location: '深圳', jd: '负责 GPU 算力调度、Kubernetes、Docker 与多租户配额治理。' },
  ]) {
    await act({ action: 'job-add', job })
  }

  const before = await getState()
  assert.ok(before.marketRadar)
  assert.equal(before.marketRadar.target.activeCount, 4)
  assert.ok(before.marketRadar.target.coverageSummary.hiddenGemSkills.some(s => s.id === 'sandbox_microvm'))

  const gen = await act({ action: 'market-insight', scope: 'target', force: true })
  assert.equal(gen.status, 200)
  assert.equal(gen.data.result.report.headline, 'AI Infra 市场向 Agent 沙箱与推理优化集中')

  const after = await getState()
  assert.ok(after.marketRadar.reports.target?.report?.headline)
  assert.ok(after.marketRadar.target.history.length >= 1)

  // Erasing the manual source removes the cached market insight whose provenance depended on it
  const forgot = await act({ action: 'forget', source: 'manual', erase: true })
  assert.equal(forgot.status, 200)
  const afterForget = await getState()
  assert.equal(afterForget.marketRadar.reports.target, null)
})

test('radarAxes dynamically adapts to non-engineering professions (Product, Design, Growth, Data)', () => {
  const pmJobs = [
    {
      id: 'pm-1', company: '小红书', sourceId: 'xiaohongshu:social', title: '资深商业化产品经理', location: '上海',
      jd: '负责商业化产品规划与定价策略，熟悉 SQL 数据分析与 A/B 测试，推进跨部门协作与用户增长转化漏斗优化。',
      firstSeenAt: '2026-11-21T08:00:00.000Z',
    },
    {
      id: 'pm-2', company: '字节跳动', sourceId: 'bytedance', title: '高级交互设计师 (Design System)', location: '北京',
      jd: '精通 Figma 交互设计与设计系统搭建，开展用户调研与竞品分析，推动产品体验升级与品牌视觉规范落地。',
      firstSeenAt: '2026-11-21T08:00:00.000Z',
    },
    {
      id: 'pm-3', company: '美团', sourceId: 'meituan:social', title: '用户增长运营专家', location: '上海',
      jd: '主导用户增长、留存与私域运营，搭建经营分析 BI 看板与 A/B 实验体系，具备内容运营与 GTM 品牌营销经验。',
      firstSeenAt: '2026-11-21T08:00:00.000Z',
    },
    {
      id: 'pm-4', company: '腾讯', sourceId: 'tencent:social', title: 'B端 SaaS 产品负责人', location: '深圳',
      jd: '负责企业级 SaaS 产品路线图与商业闭环，协同大客户拓展与售前解决方案团队推进 OKR 里程碑交付。',
      firstSeenAt: '2026-11-21T08:00:00.000Z',
    },
  ]

  const result = analyzeMarketCorpus({
    opportunities: pmJobs,
    allRawOpportunities: pmJobs,
    resumeText: '6 年商业化产品经理经验，擅长 PRD 规划、SQL 数据分析与 A/B 测试、用户调研及跨部门协作。',
    scope: 'all',
    locale: 'zh',
  })

  const axisIds = new Set(result.radarAxes.map(a => a.id))
  assert.ok(axisIds.has('product_strategy'), 'PM cohort should include product_strategy domain')
  assert.ok(axisIds.has('data_bi') || axisIds.has('growth_ops') || axisIds.has('design_ux'), 'PM cohort should include non-engineering domains')
  assert.equal(axisIds.has('infra_sys'), false, 'PM cohort must NOT hardcode infra_sys')
  assert.equal(axisIds.has('ai_model'), false, 'PM cohort must NOT hardcode ai_model')
  assert.ok(result.roleClusters.some(c => c.id === 'product_solutions'))
  assert.ok(result.roleClusters.some(c => c.id === 'design_creative'))
  assert.ok(result.roleClusters.some(c => c.id === 'growth_marketing'))
})

test('rule engine avoids generic solutions/sibling-language false positives and feeds preferences/debriefs to AI', async () => {
  const { buildMarketInsightInput } = await import('../src/market-insights.mjs')
  const jobs = [
    {
      id: 's1', company: '字节跳动', sourceId: 'feishu:bytedance', title: '资深 AI Infra 工程师', location: '上海',
      jd: '负责大模型平台核心技术方案设计与高可用解决方案落地；熟练掌握 Go / Python / Java / C++ 至少一种语言，具备 vLLM 与 MCP 经验优先。',
      firstSeenAt: '2026-11-21T08:00:00.000Z',
    },
    {
      id: 's2', company: '小红书', sourceId: 'xhs', title: 'Agent 平台工程师', location: '上海',
      jd: '负责技术方案设计，熟练使用 Python / Go / Java，具备 MCP 工具调用与 vLLM 推理服务经验。',
      firstSeenAt: '2026-11-21T08:00:00.000Z',
    },
  ]

  const res = analyzeMarketCorpus({
    opportunities: jobs,
    allRawOpportunities: jobs,
    resumeText: '8年基础架构经验，精通 Go 与 Python 分布式系统开发。',
    scope: 'all',
    locale: 'zh',
  })

  // Generic "技术方案设计 / 解决方案" in SWE JDs must NOT match Pre-Sales Solutions Architect!
  assert.equal(res.topSkills.some(s => s.id === 'solutions_presales'), false)
  // Candidate already covers 2 mainstream languages (Go + Python), so domain gaps (MCP / vLLM) must rank ahead of sibling Java/C++!
  assert.ok(res.coverageSummary.topGapSkills.length >= 2)
  assert.notEqual(res.coverageSummary.topGapSkills[0].id, 'java')
  assert.notEqual(res.coverageSummary.topGapSkills[0].id, 'cpp')

  const input = buildMarketInsightInput({
    analysis: res,
    opportunities: jobs,
    receipts: [{ opportunityId: 's1', type: 'application_submitted' }],
    jobFeedback: { s2: { status: 'dismissed', reason: 'not_fit' } },
    interviewNotes: [{ opportunityId: 's1', round: '一面', questions: ['KV-Cache 显存如何治理？'], feedback: ['架构扎实'] }],
  })
  assert.equal(input.jobPreferences.focusedRoles.length, 1)
  assert.equal(input.jobPreferences.dismissedRoles.length, 1)
  assert.equal(input.recentInterviewFeedback.length, 1)
  assert.equal(input.recentInterviewFeedback[0].questions[0], 'KV-Cache 显存如何治理？')
})

test('privacy: market-insight (board patrol & manual) and suggest-directions exclude private/pending evidence, and forget(erase) purges discoveryDirections across restart', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'career-privacy-rc010-'))
  const privateTitle = 'SYNTH-PRIVATE-ONLY-TITLE'
  const privateBody = 'Synthetic private library topic mentioning Kubernetes and Firecracker.'
  const pendingTitle = 'SYNTH-PENDING-WORK-TITLE'
  const pendingBody = 'Synthetic unreviewed topic mentioning vLLM and Go.'
  const shareableTitle = 'SYNTH-SHAREABLE-WIN-TITLE'
  const shareableBody = 'Synthetic shareable topic mentioning Rust distributed runtime.'

  const origFetch = globalThis.fetch
  globalThis.fetch = async url => {
    const m = String(url).match(/boards-api\.greenhouse\.io\/v1\/boards\/(acme-synth-[a-c])\/jobs/)
    if (!m) {
      throw new Error(`Unexpected fetch: ${url}`)
    }
    const slug = m[1]
    const baseId = 5000 + (slug.charCodeAt(slug.length - 1) - 97) * 100
    return Response.json({
      jobs: Array.from({ length: 3 }, (_, i) => ({
        id: baseId + i,
        title: `Staff Go Infra Engineer ${slug} ${i}`,
        location: { name: 'Remote' },
        absolute_url: `https://job-boards.greenhouse.io/${slug}/jobs/${baseId + i}`,
        updated_at: new Date().toISOString(),
        content: '<p>Build resilient distributed control planes in Go, Rust, Kubernetes, Firecracker, and vLLM.</p>',
      })),
    })
  }
  t.after(() => { globalThis.fetch = origFetch })

  const egress = []
  const harness = createFetchHarness()
  let dispose
  const ctx = {
    profileContext: { dir },
    connection: harness.connection,
    sessionQuery: {
      listSessions: async () => [],
      readTitleSnapshots: async () => [],
      readSession: async () => { throw new Error('no session') },
    },
    llm: {
      listProviders: () => [{ id: 'mock', name: 'Mock' }],
      listModels: async () => [{ id: 'fast', name: 'Fast' }],
      resolveModelInfo: async () => ({ provider: 'mock', id: 'fast', name: 'Fast' }),
      prepareCall: async () => ({
        stream: async function* (request) {
          const raw = JSON.stringify(request)
          const kind = raw.includes('recentWorkEvidence')
            ? 'market'
            : String(request.system || '').includes('目标公司探索方向')
              ? 'company-directions'
              : 'other'
          egress.push({
            kind,
            hasPrivateTitle: raw.includes(privateTitle),
            hasPrivateBody: raw.includes(privateBody),
            hasPendingTitle: raw.includes(pendingTitle),
            hasPendingBody: raw.includes(pendingBody),
            hasShareableTitle: raw.includes(shareableTitle),
            hasShareableBody: raw.includes(shareableBody),
          })
          const text = kind === 'market'
            ? JSON.stringify({ headline: 'synth market', hotTrends: [{ title: 'go infra', heat: 'surging', signal: 'K8s' }], personalAlignment: { verdict: 'ok' } })
            : kind === 'company-directions'
              ? JSON.stringify({ directions: [{ label: 'Infra', query: 'Infra Engineer', basis: privateTitle }], keywords: ['gpu'] })
              : JSON.stringify({ items: [] })
          yield { type: 'text-delta', text }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }),
    },
    get: () => undefined,
    on() {},
    emit() {},
    provide() {},
    effect(fn) { dispose = fn() },
  }

  await apply(ctx)
  t.after(async () => {
    await dispose?.()
    await rm(dir, { recursive: true, force: true })
  })

  const req = (url, body, method = 'POST') => harness.call(method, url, body)
  const act = body => req('/api/career-agent/action', body)

  await act({ action: 'configure', config: { mode: 'off', sendToModel: false, watchSessions: false, autoJobIntel: false, model: 'mock:fast', tabModel: 'mock:fast', locale: 'zh' } })
  const imp = await act({ action: 'resume-import', title: 'Synthetic Master', text: '# Synth Dev\n\n## Experience\n- Built Go services.' })
  await act({ action: 'resume-review', id: imp.data.result.id, decision: 'approve' })

  const ing = await act({
    action: 'ingest',
    event: {
      id: 'synth-privacy-ev',
      sourceId: 'manual',
      projectId: 'personal',
      kind: 'manual',
      occurredAt: new Date().toISOString(),
      evidence: [
        { title: privateTitle, text: privateBody },
        { title: pendingTitle, text: pendingBody },
        { title: shareableTitle, text: shareableBody },
      ],
    },
  })
  const [privEv, , shareEv] = ing.data.result.evidence
  await act({ action: 'review', id: privEv.id, decision: 'approve', shareable: false })
  await act({ action: 'review', id: shareEv.id, decision: 'approve', shareable: true })

  // 1. Active suggest-directions with sendToModel=false still runs with selected model,
  //    never sends private/pending evidence, and caches the mock response containing privateTitle.
  const dirRes = await req('/api/career-agent/suggest-directions', { force: false, goal: 'AI Infra', explicitInteractive: true })
  assert.equal(dirRes.status, 200)
  const dirCall = egress.find(e => e.kind === 'company-directions')
  assert.ok(dirCall, 'explicit interactive suggest-directions must call selected model')
  assert.equal(dirCall.hasPrivateTitle, false, 'suggest-directions must exclude private evidence title')
  assert.equal(dirCall.hasPendingTitle, false, 'suggest-directions must exclude pending evidence title')
  assert.equal(dirCall.hasShareableTitle, true, 'suggest-directions may include approved shareable evidence')

  // 2. Enable board patrol only (mode='search', watchSessions=false, autoJobIntel=false) and trigger "立即拉取" (run scope:'boards')
  await act({
    action: 'configure',
    config: {
      mode: 'search',
      sendToModel: true,
      watchSessions: false,
      autoJobIntel: false,
      boards: [
        { provider: 'greenhouse', slug: 'acme-synth-a', company: 'Acme QA A' },
        { provider: 'greenhouse', slug: 'acme-synth-b', company: 'Acme QA B' },
        { provider: 'greenhouse', slug: 'acme-synth-c', company: 'Acme QA C' },
      ],
    },
  })
  const runRes = await act({ action: 'run', scope: 'boards' })
  assert.equal(runRes.status, 200)
  for (let i = 0; i < 40 && !egress.some(e => e.kind === 'market'); i += 1) {
    await new Promise(r => setTimeout(r, 25))
  }
  const boardMarketCall = egress.find(e => e.kind === 'market')
  assert.ok(boardMarketCall, 'board patrol triggered market insight')
  assert.equal(boardMarketCall.hasPrivateTitle, false, 'market insight must exclude private title')
  assert.equal(boardMarketCall.hasPrivateBody, false, 'market insight must exclude private body')
  assert.equal(boardMarketCall.hasPendingTitle, false, 'market insight must exclude pending title')
  assert.equal(boardMarketCall.hasPendingBody, false, 'market insight must exclude pending body')
  assert.equal(boardMarketCall.hasShareableTitle, true, 'market insight may include approved shareable evidence')

  // 3. Erase 'manual' source -> discoveryDirections and marketInsights must be purged both immediately and after cold restart!
  const forgot = await act({ action: 'forget', source: 'manual', erase: true })
  assert.equal(forgot.status, 200)
  const afterErase = (await req('/api/career-agent/state', null, 'GET')).data
  assert.equal(afterErase.evidence.length, 0)
  assert.equal(afterErase.discoveryDirections, null)
  assert.equal(JSON.stringify(afterErase.discoveryDirections ?? {}).includes(privateTitle), false)
  assert.equal(afterErase.marketRadar.reports.target, null)

  await dispose?.()
  await apply(ctx)
  const afterRestart = (await req('/api/career-agent/state', null, 'GET')).data
  assert.equal(afterRestart.evidence.length, 0)
  assert.equal(afterRestart.discoveryDirections, null)
  assert.equal(JSON.stringify(afterRestart.discoveryDirections ?? {}).includes(privateTitle), false)
  assert.equal(afterRestart.marketRadar.reports.target, null)
})

test('privacy: auto market insight never sends unapproved autosaved draft (still analyzes JDs), and only runs when board patrol is enabled', async t => {
  const { buildAutoIntelTogglePatch, buildBoardsTogglePatch } = await import('../src/automation-toggles.mjs')
  const draftMarker = 'SYNTH-UNAPPROVED-AUTOSAVE-3041'
  const origFetch = globalThis.fetch
  globalThis.fetch = async url => {
    const m = String(url).match(/boards-api\.greenhouse\.io\/v1\/boards\/(acme-draft-[a-c])\/jobs/)
    if (!m) {
      throw new Error(`Unexpected fetch: ${url}`)
    }
    const slug = m[1]
    const baseId = 9100 + (slug.charCodeAt(slug.length - 1) - 97) * 100
    return Response.json({
      jobs: Array.from({ length: 3 }, (_, i) => ({
        id: baseId + i,
        title: `Platform Infra Engineer ${slug} ${i}`,
        location: { name: 'Remote' },
        absolute_url: `https://job-boards.greenhouse.io/${slug}/jobs/${baseId + i}`,
        updated_at: new Date().toISOString(),
        content: '<p>Platform infrastructure, Kubernetes scheduling, observability, distributed systems, and cloud reliability.</p>',
      })),
    })
  }
  t.after(() => { globalThis.fetch = origFetch })

  const runScenario = async ({ enableBoard }) => {
    const dir = await mkdtemp(join(tmpdir(), `career-patrol-gate-${enableBoard ? 'board' : 'autojd'}-`))
    const captured = []
    const harness = createFetchHarness()
    let dispose
    const ctx = {
      profileContext: { dir },
      connection: harness.connection,
      sessionQuery: {
        listSessions: async () => [],
        readTitleSnapshots: async () => [],
        readSession: async () => { throw new Error('no session') },
      },
      llm: {
        listProviders: () => [{ id: 'mock', name: 'Mock' }],
        listModels: async () => [{ id: 'audit', name: 'Audit' }],
        resolveModelInfo: async () => ({ provider: 'mock', id: 'audit', name: 'Audit' }),
        prepareCall: async () => ({
          stream: async function* (request) {
            const raw = JSON.stringify(request)
            const input = JSON.parse(request.messages[0].content[0].text)
            const kind = raw.includes('recentWorkEvidence') ? 'market' : 'other'
            captured.push({
              kind,
              hasDraftMarker: raw.includes(draftMarker),
              candidateResume: kind === 'market' ? input.candidateResume : undefined,
              jdCount: kind === 'market' ? input.stats?.jdCount : undefined,
            })
            const text = kind === 'market'
              ? JSON.stringify({ headline: 'synth market', hotTrends: [{ title: 'infra', heat: 'surging', signal: 'K8s' }], personalAlignment: { verdict: 'jd-only ok' } })
              : JSON.stringify({ items: [] })
            yield { type: 'text-delta', text }
            yield { type: 'finish', reason: { kind: 'stop' } }
          },
        }),
      },
      get: () => undefined,
      on() {},
      emit() {},
      provide() {},
      effect(fn) { dispose = fn() },
    }
    await apply(ctx)
    t.after(async () => {
      await dispose?.()
      await rm(dir, { recursive: true, force: true })
    })
    const req = (url, body, method = 'POST') => harness.call(method, url, body)
    const act = body => req('/api/career-agent/action', body)
    const getState = async () => (await req('/api/career-agent/state', null, 'GET')).data

    await act({ action: 'configure', config: { mode: 'off', sendToModel: false, watchSessions: false, autoJobIntel: false, model: 'mock:audit', tabModel: 'mock:audit', locale: 'zh' } })
    const imp = await act({ action: 'resume-import', title: 'Draft Only', text: '# Draft Candidate\n\n## Experience\n- Initial' })
    const rev = await act({ action: 'resume-revise', id: imp.data.result.id, autoSaved: true, text: `# Draft Candidate\n\n## Experience\n- ${draftMarker}` })
    assert.equal(rev.data.result.status, 'pending')
    assert.equal(rev.data.result.autoSaved, true)

    await act({
      action: 'configure',
      config: {
        boards: [
          { provider: 'greenhouse', slug: 'acme-draft-a', company: 'Acme Draft A' },
          { provider: 'greenhouse', slug: 'acme-draft-b', company: 'Acme Draft B' },
          { provider: 'greenhouse', slug: 'acme-draft-c', company: 'Acme Draft C' },
        ],
      },
    })
    const st0 = await getState()
    const togglePatch = enableBoard
      ? { ...buildBoardsTogglePatch(st0, true), sendToModel: true }
      : buildAutoIntelTogglePatch(st0, true)
    await act({ action: 'configure', config: togglePatch })

    const pulled = await act({ action: 'run', scope: 'boards' })
    assert.equal(pulled.status, 200)
    if (enableBoard) {
      for (let i = 0; i < 60 && !captured.some(c => c.kind === 'market'); i += 1) {
        await new Promise(r => setTimeout(r, 20))
      }
    } else {
      await new Promise(r => setTimeout(r, 150))
    }
    return { pulled: pulled.data.result, captured, act, getState }
  }

  // Case 1: Board patrol ON, no approved master resume -> auto market insight runs on JDs with empty candidateResume (no draft leak!)
  const case1 = await runScenario({ enableBoard: true })
  assert.equal(case1.pulled.insightStatus, 'updating')
  const autoMarket = case1.captured.find(c => c.kind === 'market')
  assert.ok(autoMarket, 'auto market insight should still analyze JDs when board patrol is enabled without an approved resume')
  assert.equal(autoMarket.hasDraftMarker, false, 'autosaved pending draft must never leak into market insight')
  assert.equal(autoMarket.candidateResume, '', 'candidateResume must be empty when no approved master resume exists')
  assert.equal(autoMarket.jdCount, 9)

  // Case 2: Board patrol OFF, only autoJobIntel ON -> clicking "立即拉取" must NOT start auto market insight; manual generation still works!
  const case2 = await runScenario({ enableBoard: false })
  assert.equal(case2.pulled.insightStatus, 'disabled')
  assert.equal(case2.captured.some(c => c.kind === 'market'), false, 'auto market insight must NOT trigger when board patrol is off (autoJobIntel only)')
  assert.equal(case2.captured.length, 0, 'no background model calls should fire when board patrol is off')

  // Active/manual report generation still works even when board patrol is off (and still never leaks pending draft)
  const manual = await case2.act({ action: 'market-insight', scope: 'target', force: true })
  assert.equal(manual.status, 200)
  const manualMarket = case2.captured.find(c => c.kind === 'market')
  assert.ok(manualMarket, 'manual market-insight generation must still work when board patrol is off')
  assert.equal(manualMarket.hasDraftMarker, false, 'manual market insight must also exclude unapproved draft')
  assert.equal(manualMarket.candidateResume, '')
})

test('extractJobMarketFeatures refreshes cached skills on equal-length JD updates with same id and verifiedAt', () => {
  const first = extractJobMarketFeatures({
    id: 'same-job-1',
    title: 'Backend Engineer',
    location: '上海',
    jd: 'Responsible for distributed backend services written in Python and SQL.',
    verifiedAt: null,
  })
  assert.equal(first.skillIds.has('python'), true)
  assert.equal(first.skillIds.has('golang'), false)

  const updated = extractJobMarketFeatures({
    id: 'same-job-1',
    title: 'Backend Engineer',
    location: '上海',
    jd: 'Responsible for distributed backend services written in Golang and SQL.',
    verifiedAt: null,
  })
  assert.equal(updated.skillIds.has('golang'), true)
  assert.equal(updated.skillIds.has('python'), false)
})

test('strict full-JD accounting excludes title-only and jdPreview roles, aligns jdCompanyCount threshold, and ignores v1 snapshots', () => {
  const titleAndPreviewJobs = [
    ...Array.from({ length: 5 }, (_, i) => ({
      id: `t-${i}`,
      company: `TitleCo${i % 3}`,
      title: 'Kubernetes AI Infra Engineer',
      location: '上海',
      jd: '',
    })),
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `p-${i}`,
      company: `PreviewCo${i % 2}`,
      title: 'Kubernetes Platform Engineer',
      location: '北京',
      jdPreview: true,
      jd: '负责大规模 Kubernetes 调度、大模型推理加速、GPU 虚拟化与分布式系统稳定性建设，参与核心引擎开发。',
    })),
  ]

  const emptyJdStats = analyzeMarketCorpus({
    opportunities: titleAndPreviewJobs,
    scope: 'all',
    locale: 'zh',
  })
  assert.equal(emptyJdStats.jdCount, 0)
  assert.equal(emptyJdStats.jdCompanyCount, 0)
  assert.equal(emptyJdStats.topSkills.length, 0, 'title-only and jdPreview roles must never fabricate skill % rows')
  assert.equal(selectRepresentativeJds(titleAndPreviewJobs).length, 0)
  assert.deepEqual(
    shouldAutoRefreshMarketInsight({ analysis: emptyJdStats, sendToModel: true, mode: 'search', boardsOn: true }),
    { should: false, reason: 'insufficient_jds' },
  )

  // 10 full JDs from only 2 companies + 3 title-only roles from 3 other companies -> companyCount=5, jdCompanyCount=2 (<3)
  const fullJdTwoCos = Array.from({ length: 10 }, (_, i) => ({
    id: `full-${i}`,
    company: i % 2 === 0 ? 'FullCoA' : 'FullCoB',
    title: 'AI Infra Engineer',
    location: '上海',
    jd: '负责 Kubernetes 与 Go 微服务治理、大模型推理服务编排、性能调优及稳定性建设，要求三年以上分布式系统研发经验。',
  }))
  const threeTitleCos = Array.from({ length: 3 }, (_, i) => ({
    id: `tc-${i}`,
    company: `EmptyCo${i}`,
    title: 'Kubernetes Engineer',
    location: '杭州',
    jd: '',
  }))
  const legacyV1Snapshot = {
    // Missing methodVersion: INSIGHTS_METHOD_VERSION
    dateKey: '2026-11-20',
    at: '2026-11-20T00:00:00Z',
    scope: 'all',
    activeCount: 13,
    topSkills: [{ id: 'kubernetes', count: 13, pct: 100 }],
  }
  const mixedStats = analyzeMarketCorpus({
    opportunities: [...fullJdTwoCos, ...threeTitleCos],
    history: [legacyV1Snapshot],
    scope: 'all',
    locale: 'zh',
    nowMs: Date.parse('2026-12-03T00:00:00Z'),
  })
  assert.equal(mixedStats.jdCount, 10)
  assert.equal(mixedStats.jdCompanyCount, 2)
  assert.equal(mixedStats.companyCount, 5)
  assert.equal(mixedStats.trendReady, false, 'legacy v1 snapshots without methodVersion=2 must be skipped')
  assert.equal(mixedStats.topSkills[0]?.deltaPct, null)
  assert.deepEqual(
    shouldAutoRefreshMarketInsight({ analysis: mixedStats, sendToModel: true, mode: 'search', boardsOn: true }),
    { should: false, reason: 'insufficient_companies' },
  )

  const recorded = recordMarketHistorySnapshot([], mixedStats, '2026-12-01T00:00:00Z')
  assert.equal(recorded[0].methodVersion, INSIGHTS_METHOD_VERSION)
})

test('host rejects manual market-insight synthesis when active pool only contains title-only postings (jdCount === 0)', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'career-insights-nojd-'))
  const harness = createFetchHarness()
  let dispose
  let llmCalled = 0
  await apply({
    profileContext: { dir },
    connection: harness.connection,
    sessionQuery: { listSessions: async () => [], readSession: async () => ({ events: [] }) },
    llm: {
      listProviders: () => [{ id: 'mock', models: [{ id: 'fast', name: 'Fast' }] }],
      async *stream() {
        llmCalled += 1
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
    get: () => undefined,
    on() {},
    emit() {},
    provide() {},
    effect(fn) { dispose = fn() },
  })
  t.after(async () => {
    await dispose()
    await rm(dir, { recursive: true, force: true })
  })

  await harness.call('POST', '/api/career-agent/action', {
    action: 'configure',
    config: { mode: 'search', model: 'mock:fast', sendToModel: true },
  })
  for (let i = 0; i < 4; i++) {
    await harness.call('POST', '/api/career-agent/action', {
      action: 'job-add',
      job: { company: `Co${i}`, title: `Kubernetes Platform Engineer ${i}`, jd: '' },
    })
  }
  const res = await harness.call('POST', '/api/career-agent/action', { action: 'market-insight', scope: 'all', force: true })
  assert.equal(res.status, 400)
  assert.equal(llmCalled, 0, 'model must not be called with sampleJds=0')
})

test('host market-insight generation preserves zone=rubric_v2 and populates blockerSummary.totalD2 + resumeHighlights', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'career-insights-zone-'))
  const harness = createFetchHarness()
  const captured = []
  let dispose
  await apply({
    profileContext: { dir },
    connection: harness.connection,
    sessionQuery: { listSessions: async () => [], readSession: async () => ({ events: [] }) },
    llm: {
      listProviders: () => [{ id: 'mock', name: 'Mock' }],
      listModels: async () => [{ id: 'audit', name: 'Audit' }],
      resolveModelInfo: async () => ({ provider: 'mock', id: 'audit', name: 'Audit' }),
      prepareCall: async () => ({
        stream: async function* (request) {
          const textPrompt = String(request?.messages?.[0]?.content?.[0]?.text || '')
          const systemStr = String(request?.system || '')
          if (systemStr.includes('D') && systemStr.includes('E') && systemStr.includes('L')) {
            const matches = [...textPrompt.matchAll(/"id"\s*:\s*"([^"]+)"/g)].map(m => m[1])
            yield {
              type: 'text-delta',
              text: JSON.stringify({
                items: matches.map(id => ({
                  id,
                  D: 3,
                  E: 2,
                  L: 3,
                  jdIds: ['J1_1'],
                  resumeIds: ['R1'],
                  uncertain: false,
                  reason: '核心经历直接对口岗位要求。',
                  caution: '',
                  employmentType: 'direct_hire',
                  employmentQuote: 'Direct Hire',
                })),
              }),
            }
          } else {
            const payload = JSON.parse(textPrompt)
            captured.push(payload)
            yield {
              type: 'text-delta',
              text: JSON.stringify({
                headline: '周报生成成功',
                hotTrends: [{ title: '平台工程', heat: 'surging', signal: 'Kubernetes' }],
                personalAlignment: { verdict: 'ok' },
              }),
            }
          }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }),
    },
    get: () => undefined,
    on() {},
    emit() {},
    provide() {},
    effect(fn) { dispose = fn() },
  })
  t.after(async () => {
    await dispose()
    await rm(dir, { recursive: true, force: true })
  })

  const act = body => harness.call('POST', '/api/career-agent/action', body)
  await act({ action: 'configure', config: { mode: 'search', model: 'mock:audit', sendToModel: true, locale: 'zh' } })
  const imp = await act({
    action: 'resume-import',
    title: '主简历',
    text: '主导分布式训练与 Kubernetes 多集群调度平台重构，支撑日均千万级任务稳定运行。',
  })
  await act({ action: 'resume-review', id: imp.data.result.id, decision: 'approve' })
  await act({
    action: 'job-add',
    job: {
      company: 'AcmeCloud',
      title: '高级平台研发工程师',
      jd: '负责 Kubernetes 多集群调度与高可用平台建设，要求具备三年以上大型分布式系统实战经验。',
    },
  })
  await act({ action: 'triage-jobs', force: true, maxItems: 5 })
  const insightRes = await act({ action: 'market-insight', scope: 'all', force: true })
  assert.equal(insightRes.status, 200)
  for (let i = 0; i < 40 && captured.length === 0; i += 1) {
    await new Promise(r => setTimeout(r, 25))
  }
  assert.ok(captured.length >= 1, 'market-insight must invoke LLM')
  assert.equal(captured[0]?.stats?.blockerSummary?.totalD2, 1)
  assert.equal(captured[0]?.stats?.blockerSummary?.readyCount, 1)
  assert.ok((captured[0]?.stats?.resumeHighlights?.length ?? 0) >= 1)
})

test('H5 privacy: pending and shareable=false evidence never enters in_work_only or work_gem nextAction', () => {
  const fullJd = '负责大规模 Kubernetes 调度、MicroVM 沙箱隔离与分布式系统稳定性建设。'
  const jobs = [
    { id: 'h5-1', company: 'CoA', title: 'Infra', jd: fullJd },
    { id: 'h5-2', company: 'CoB', title: 'Infra', jd: fullJd },
  ]
  const res = analyzeMarketCorpus({
    opportunities: jobs,
    scope: 'all',
    locale: 'zh',
    resumeText: '8年桌面客户端与 C++/Metal 音频渲染引擎研发经验，聚焦低延迟多媒体处理。',
    evidence: [
      { id: 'ev-pend', status: 'pending', shareable: true, title: 'Firecracker MicroVM 沙箱', text: '落地 MicroVM 弹性沙箱' },
      { id: 'ev-priv', status: 'approved', shareable: false, title: 'Kubernetes 多集群调度', text: '主导 Kubernetes 控制面重构' },
    ],
  })
  const byId = new Map(res.topSkills.map(s => [s.id, s]))
  assert.equal(byId.get('sandbox_microvm')?.coverage, 'gap', 'pending evidence must not surface as in_work_only')
  assert.equal(byId.get('kubernetes')?.coverage, 'gap', 'private evidence must not surface as in_work_only')
  assert.equal(res.coverageSummary.hiddenGemSkills.length, 0)
  assert.equal(res.v3.meta.pendingEvidenceCount, 1)
  assert.notEqual(res.v3.nextAction.kind, 'work_gem')
})

test('computeInsightsV3 computes non-tech blockerBreakdown, complete vs sampled companyPulse, and snapshot-matched resumeHighlights', async () => {
  const { createHash } = await import('node:crypto')
  const { RESUME_SNAPSHOT_MAX_CHARS, segmentTextForRubric } = await import('../src/triage-rubric.mjs')

  const nowMs = Date.parse('2026-12-03T12:00:00.000Z')
  const resumeText = [
    '# 林小满 · 资深产品运营',
    '主导电商会员体系与积分商城从 0 到 1 改版，上线 3 个月核心复购用户次月留存提升 12 个百分点。',
    '搭建大型跨部门季度大促联合复盘机制，沉淀 4 套标准化用户分层经营看板并推广至 3 个业务线。',
    '曾负责团队内部周报排版模板整理与日常例会纪要同步工作。',
    'www.linkedin.com/in/linxiaoman-ops',
    'github.com/linxiaoman',
    '- 微信：linxiaoman_2026',
    'Email: linxiaoman@example.com | https://portfolio.example.com | +86-13800138000',
  ].join('\n')
  const segs = segmentTextForRubric(resumeText.slice(0, RESUME_SNAPSHOT_MAX_CHARS), 'R')
  const snapshotHash = createHash('sha256').update(segs.numberedText).digest('hex').slice(0, 12)
  const segR2 = segs.byId.get('R2')?.text || ''
  assert.ok(segR2.includes('会员体系'))

  const opsJd = '负责社区内容与会员留存增长策略制定，具备 3 年以上用户增长或商业化产品经验。'
  const opps = [
    // Complete board company (Greenhouse): 3 open (1 ready, 2 missingProof) + 1 closed in 28d
    {
      id: 'v3-1', company: 'AcmeOps', sourceId: 'greenhouse:acme', title: '资深用户增长运营',
      firstSeenAt: '2026-11-28T00:00:00Z', jd: opsJd,
      match: {
        zone: 'rubric_v2', tier: 'top', evaluatedAt: '2026-12-01T10:00:00Z',
        rubric: {
          D: 3, E: 3, L: 3, resumeId: 'res-main', snapshotHash,
          jdEvidence: [{ id: 'J1', text: '负责社区内容与会员留存增长策略制定' }],
          resumeEvidence: [{ id: 'R2', text: segR2 }],
        },
      },
    },
    {
      id: 'v3-2', company: 'AcmeOps', sourceId: 'greenhouse:acme', title: '商业化策略运营',
      firstSeenAt: '2026-11-27T00:00:00Z', jd: opsJd,
      match: {
        zone: 'rubric_v2', tier: 'stretch', evaluatedAt: '2026-12-01T10:00:00Z',
        rubric: {
          D: 2, E: 1, L: 2, resumeId: 'res-main', snapshotHash,
          jdEvidence: [{ id: 'J1', text: '具备从 0 到 1 独立操盘千万级月活社区增长闭环经验' }],
          resumeEvidence: [],
        },
      },
    },
    {
      id: 'v3-closed', company: 'AcmeOps', sourceId: 'greenhouse:acme', title: '老岗位已下架',
      firstSeenAt: '2026-11-10T00:00:00Z', closedAt: '2026-11-29T00:00:00Z', jd: opsJd,
    },
    // Domestic sampled company (feishu without complete: true): closed28d must be null
    {
      id: 'v3-3', company: 'ByteOps', sourceId: 'feishu:bytedance', title: '内容生态运营专家',
      firstSeenAt: '2026-12-01T00:00:00Z', jd: opsJd,
      match: {
        zone: 'rubric_v2', tier: 'stretch', evaluatedAt: '2026-12-02T08:00:00Z',
        rubric: {
          D: 3, E: 0, L: 2, resumeId: 'res-main', snapshotHash,
          jdEvidence: [{ id: 'J1', text: '从 0 到 1 独立操盘千万级月活社区增长闭环经验' }],
          resumeEvidence: [],
        },
      },
    },
    // Level gap job (E=2, L=1) + Ready job citing R2 + Stale snapshot job (must NOT count in resumeHighlights)
    ...Array.from({ length: 4 }, (_, idx) => ({
      id: `v3-r-${idx}`, company: 'BetaOps', sourceId: 'greenhouse:beta', title: '高级运营经理',
      firstSeenAt: '2026-11-29T00:00:00Z', jd: opsJd,
      match: {
        zone: 'rubric_v2', tier: 'good', evaluatedAt: '2026-12-02T09:00:00Z',
        rubric: {
          D: 3, E: 2, L: 2, resumeId: 'res-main', snapshotHash,
          jdEvidence: [{ id: 'J1', text: opsJd }],
          resumeEvidence: [{ id: 'R2', text: segR2 }],
        },
      },
    })),
    {
      id: 'v3-gap-l', company: 'BetaOps', sourceId: 'greenhouse:beta', title: '运营总监',
      firstSeenAt: '2026-11-20T00:00:00Z', jd: opsJd,
      match: {
        zone: 'rubric_v2', tier: 'stretch', evaluatedAt: '2026-12-02T09:00:00Z',
        rubric: {
          D: 2, E: 2, L: 1, resumeId: 'res-main', snapshotHash,
          jdEvidence: [{ id: 'J1', text: '8年以上管理经验' }],
          resumeEvidence: [{ id: 'R3', text: segs.byId.get('R3')?.text || '' }],
        },
      },
    },
    {
      id: 'v3-stale', company: 'BetaOps', sourceId: 'greenhouse:beta', title: '陈旧评估岗',
      firstSeenAt: '2026-11-18T00:00:00Z', jd: opsJd,
      match: {
        zone: 'rubric_v2', tier: 'good', evaluatedAt: '2026-11-19T00:00:00Z',
        rubric: {
          D: 2, E: 3, L: 2, resumeId: 'res-old', snapshotHash: 'oldhash000000',
          jdEvidence: [{ id: 'J1', text: opsJd }],
          resumeEvidence: [{ id: 'R4', text: segs.byId.get('R4')?.text || '' }],
        },
      },
    },
  ]

  const res = analyzeMarketCorpus({
    opportunities: opps.filter(o => !o.closedAt),
    allRawOpportunities: opps,
    watchResults: [
      { sourceId: 'greenhouse:acme', status: 'ok' },
      { sourceId: 'greenhouse:beta', status: 'ok' },
      { sourceId: 'feishu:bytedance', status: 'ok' }, // sampled CN provider
    ],
    resumeText,
    basisResume: { id: 'res-main', title: '产品运营简历' },
    evidence: [],
    scope: 'all',
    locale: 'zh',
    nowMs,
  })

  const v3 = res.v3
  assert.equal(v3.meta.evaluatedD2, 9)
  assert.equal(v3.blockerBreakdown.totalD2, 8)
  assert.equal(v3.blockerBreakdown.sufficient, true)
  assert.equal(v3.blockerBreakdown.readyCount, 5)
  assert.equal(v3.blockerBreakdown.readyIds.includes('v3-stale'), false, 'stale snapshot job must not enter readyIds')
  assert.equal(v3.blockerBreakdown.missingProofCount, 2)
  assert.equal(v3.blockerBreakdown.levelGapCount, 1)
  assert.equal(v3.blockerBreakdown.staleResumeEvalCount, 1)
  assert.equal(v3.blockerBreakdown.recurringMissingProofs[0]?.jobCount, 2)
  assert.equal(v3.blockerBreakdown.recurringMissingProofs[0]?.companyCount, 2)

  // Company pulse: AcmeOps closed28d=1 (complete), ByteOps closed28d=null (sampled)
  const acme = v3.companyPulse.items.find(c => c.company === 'AcmeOps')
  const byte = v3.companyPulse.items.find(c => c.company === 'ByteOps')
  assert.equal(acme?.closed28d, 1)
  assert.equal(acme?.fitOpened28d, 1)
  assert.equal(byte?.closed28d, null)
  assert.equal(byte?.openNow, 1)

  // Resume highlights ignore stale snapshot (R4 must NOT be credited) & expose actual unusedLines
  assert.equal(v3.resumeHighlights.topLines[0]?.id, 'R2')
  assert.equal(v3.resumeHighlights.topLines[0]?.jobCount, 5)
  assert.equal(v3.resumeHighlights.topLines.some(l => l.id === 'R4'), false)
  assert.equal(v3.resumeHighlights.unusedCount, 1)
  assert.equal(v3.resumeHighlights.unusedLines?.length, 1)
  assert.ok(v3.resumeHighlights.unusedLines?.[0]?.text.includes('例会纪要'))
  assert.equal(v3.resumeHighlights.staleEvalCount, 1)
  // Boards subscribed < 28 days ago stay 'steady' instead of showing fake 'up' trend
  assert.equal(acme?.trend, 'steady')

  // Next action picks missing_proof across 2 jobs & 2 companies when totalD2 >= 8
  assert.equal(v3.nextAction.kind, 'missing_proof')
  assert.equal(v3.nextAction.jobCount, 2)
})

test('V3 gate regressions: baseline scrape suppression, small-sample guard, L=unknown/target rubric_v2, empty board filter', async () => {
  const { createHash } = await import('node:crypto')
  const { RESUME_SNAPSHOT_MAX_CHARS, segmentTextForRubric } = await import('../src/triage-rubric.mjs')
  const nowMs = Date.parse('2026-12-03T12:00:00.000Z')
  const resumeText = '# Test Candidate\nLed distributed infrastructure and platform reliability initiatives across three product lines.'
  const segs = segmentTextForRubric(resumeText.slice(0, RESUME_SNAPSHOT_MAX_CHARS), 'R')
  const snapshotHash = createHash('sha256').update(segs.numberedText).digest('hex').slice(0, 12)
  const fullJd = 'Own production infrastructure, Kubernetes cluster scheduling, and reliability governance across services.'

  // 1. Newly subscribed board dumping 20 stock roles at identical firstSeenAt -> opened28d=0, no fake new_fit_roles
  const bulkJobs = Array.from({ length: 20 }, (_, i) => ({
    id: `bulk-${i}`,
    company: 'FreshCo',
    sourceId: 'feishu:fresh',
    title: `Infra Engineer ${i}`,
    url: `https://jobs.fresh.example/${i}`,
    firstSeenAt: '2026-12-02T10:00:00Z',
    jd: fullJd,
    match: {
      zone: 'rubric_v2', tier: 'top', evaluatedAt: '2026-12-02T11:00:00Z',
      rubric: { D: 3, E: 2, L: 2, resumeId: 'r1', snapshotHash, jdEvidence: [{ id: 'J1', text: 'Own production infrastructure' }], resumeEvidence: [] },
    },
  }))
  const bulkRes = analyzeMarketCorpus({
    opportunities: bulkJobs,
    allRawOpportunities: bulkJobs,
    activeBoardIds: new Set(['feishu:fresh']),
    resumeText,
    basisResume: { id: 'r1', title: 'Main' },
    scope: 'target',
    nowMs,
  })
  const freshPulse = bulkRes.v3.companyPulse.items.find(c => c.company === 'FreshCo')
  assert.equal(freshPulse?.openNow, 20)
  assert.equal(freshPulse?.opened28d, 0, 'initial board stock dump must not count as opened28d')
  assert.equal(freshPulse?.sampleUrl, 'https://jobs.fresh.example/0')
  assert.notEqual(bulkRes.v3.nextAction.kind, 'new_fit_roles')

  // 2. Small sample (totalD2 < 8) with 2-job missing quote falls through to need_eval, not missing_proof;
  //    single-occurrence quote excluded from recurringMissingProofs; empty activeBoardIds hides old board jobs
  const smallJobs = [
    {
      id: 'sm-1', company: 'CoOne', sourceId: 'greenhouse:one', title: 'Role A', firstSeenAt: '2026-11-01T00:00:00Z', jd: fullJd,
      match: { zone: 'rubric_v2', tier: 'stretch', rubric: { D: 3, E: 1, L: 2, resumeId: 'r1', snapshotHash, jdEvidence: [{ id: 'J1', text: '跨区域供应链调度与履约系统搭建' }], resumeEvidence: [] } },
    },
    {
      id: 'sm-2', company: 'CoTwo', sourceId: 'greenhouse:two', title: 'Role B', firstSeenAt: '2026-11-01T00:00:00Z', jd: fullJd,
      match: { zone: 'rubric_v2', tier: 'stretch', rubric: { D: 2, E: 1, L: 2, resumeId: 'r1', snapshotHash, jdEvidence: [{ id: 'J1', text: '跨区域供应链调度与履约系统搭建' }, { id: 'J2', text: '一次性独有要求不会被当成反复在看' }], resumeEvidence: [] } },
    },
  ]
  const smallRes = analyzeMarketCorpus({
    opportunities: smallJobs,
    allRawOpportunities: [...smallJobs, { id: 'old-board', company: 'UnsubCo', sourceId: 'greenhouse:unsub', title: 'Old Role', jd: fullJd }],
    activeBoardIds: new Set(['greenhouse:one', 'greenhouse:two']),
    resumeText,
    basisResume: { id: 'r1', title: 'Main' },
    scope: 'all',
    nowMs,
  })
  assert.equal(smallRes.v3.nextAction.kind, 'need_eval', 'small sample (<8) must not emit statistical missing_proof')
  assert.equal(smallRes.v3.blockerBreakdown.recurringMissingProofs.length, 1, 'single-occurrence quote filtered out')
  assert.equal(smallRes.v3.companyPulse.items.some(c => c.company === 'UnsubCo'), false, 'unsubscribed board excluded')

  // Unsubscribing ALL boards (empty activeBoardIds Set) still excludes historical board jobs
  const unsubAllRes = analyzeMarketCorpus({
    opportunities: [{ id: 'man-1', provider: 'manual', sourceId: 'manual', company: 'ManualCo', title: 'Custom Role', jd: fullJd }],
    allRawOpportunities: [...smallJobs, { id: 'man-1', provider: 'manual', sourceId: 'manual', company: 'ManualCo', title: 'Custom Role', jd: fullJd }],
    activeBoardIds: new Set(),
    resumeText,
    basisResume: { id: 'r1', title: 'Main' },
    scope: 'all',
    nowMs,
  })
  assert.deepEqual(unsubAllRes.v3.companyPulse.items.map(c => c.company), ['ManualCo'])

  // 3. Target scope keeps D>=2 stretch jobs (E=1 or L='unknown'), classifies L='unknown' under levelGapIds, and picks level_gap_focus
  const targetJobs = [
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `t-good-${i}`, company: 'TargetCo', sourceId: 'greenhouse:t', title: 'Ready Role', jd: fullJd,
      match: { zone: 'rubric_v2', tier: 'good', rubric: { D: 3, E: 2, L: 'unknown', resumeId: 'r1', snapshotHash, jdEvidence: [{ id: 'J1', text: 'Senior license required' }], resumeEvidence: [] } },
    })),
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `t-gap-${i}`, company: 'GapCo', sourceId: 'greenhouse:g', title: 'Gap Role', jd: fullJd,
      match: { zone: 'rubric_v2', tier: 'stretch', rubric: { D: 2, E: 2, L: 1, resumeId: 'r1', snapshotHash, jdEvidence: [{ id: 'J1', text: '8+ years experience' }], resumeEvidence: [] } },
    })),
    {
      id: 't-thin', company: 'ThinCo', sourceId: 'greenhouse:thin', title: 'Thin Role', jd: fullJd,
      match: { zone: 'rubric_v2', tier: 'stretch', rubric: { D: 3, E: 1, L: 2, resumeId: 'r1', snapshotHash, jdEvidence: [{ id: 'J1', text: 'Multi-region edge routing' }], resumeEvidence: [] } },
    },
  ]
  const targetRes = analyzeMarketCorpus({
    opportunities: targetJobs,
    allRawOpportunities: targetJobs,
    activeBoardIds: new Set(['greenhouse:t', 'greenhouse:g', 'greenhouse:thin']),
    goal: 'Platform Engineer',
    resumeText,
    basisResume: { id: 'r1', title: 'Main' },
    scope: 'target',
    nowMs,
  })
  assert.equal(targetRes.v3.blockerBreakdown.missingProofCount, 1, 'target scope must include D>=2 E=1 stretch job')
  assert.equal(targetRes.v3.blockerBreakdown.readyCount, 0, 'L=unknown must NOT be counted as ready_to_apply')
  assert.equal(targetRes.v3.blockerBreakdown.levelGapCount, 8, 'L=unknown and L=1 counted in levelGapCount')
  assert.equal(targetRes.v3.nextAction.kind, 'level_gap_focus')

  // 4. Short (<40 char) resume switched to another branch still flags stale resumeId & excludes readyIds
  const shortText = '6年分布式平台研发经验。'
  const shortSegs = segmentTextForRubric(shortText, 'R')
  const shortHash = createHash('sha256').update(shortSegs.numberedText).digest('hex').slice(0, 12)
  const shortRes = analyzeMarketCorpus({
    opportunities: [{
      id: 'sh-1', company: 'ShortCo', sourceId: 'greenhouse:s', title: 'Platform Engineer', jd: fullJd,
      match: { zone: 'rubric_v2', tier: 'good', rubric: { D: 3, E: 2, L: 2, resumeId: 'r-old-branch', snapshotHash: shortHash, jdEvidence: [{ id: 'J1', text: 'Own production infrastructure' }], resumeEvidence: [] } },
    }],
    allRawOpportunities: [],
    activeBoardIds: new Set(['greenhouse:s']),
    resumeText: shortText,
    basisResume: { id: 'r-new-branch', title: 'New Short Branch' },
    scope: 'all',
    nowMs,
  })
  assert.equal(shortRes.v3.blockerBreakdown.readyCount, 0)
  assert.equal(shortRes.v3.blockerBreakdown.staleResumeEvalCount, 1)
})

test('v3 countable charts compute funnel, companyFit, normalized cityFit off-target discovery, skillBars, and clean resume highlights', async () => {
  const { createHash } = await import('node:crypto')
  const { segmentTextForRubric } = await import('../src/triage-rubric.mjs')
  const nowMs = Date.parse('2026-12-04T00:00:00.000Z')
  const resumeText = [
    '# 个人经历',
    '- 负责公司内部大规模 Kubernetes 与 Go 调度平台建设，稳定运行三年以上，支持千卡训练任务。',
    '- GPA 3.9/4.0 荣誉毕业。\n## 核心技能\n- Go、Kubernetes',
  ].join('\n')
  const segs = segmentTextForRubric(resumeText, 'R')
  const snapshotHash = createHash('sha256').update(segs.numberedText).digest('hex').slice(0, 12)
  const jdInfra = 'Responsible for Golang distributed infrastructure, Kubernetes scheduling, and Python automation services at production scale.'

  const jobs = [
    // ByteCo: 3 fit (2 top + 1 good), 1 skip => 4 evaluated out of 5 open, Beijing & 北京市 merged
    { id: 'c1', company: 'ByteCo', sourceId: 'feishu:b', title: 'Infra', location: '北京', jd: jdInfra, firstSeenAt: '2026-12-01T00:00:00Z', match: { zone: 'rubric_v2', tier: 'top', rubric: { D: 2, E: 2, L: 2, resumeId: 'r1', snapshotHash, jdEvidence: [], resumeEvidence: [{ id: 'R2' }] } } },
    { id: 'c2', company: 'ByteCo', sourceId: 'feishu:b', title: 'Infra 2', location: '北京市', jd: jdInfra, firstSeenAt: '2026-11-20T00:00:00Z', match: { zone: 'rubric_v2', tier: 'top', rubric: { D: 2, E: 2, L: 2, resumeId: 'r1', snapshotHash, jdEvidence: [], resumeEvidence: [{ id: 'R2' }] } } },
    { id: 'c3', company: 'ByteCo', sourceId: 'feishu:b', title: 'Infra 3', location: '杭州', jd: jdInfra, firstSeenAt: '2026-11-20T00:00:00Z', stage: 'interview_confirmed', receipts: [{ id: 'rc1' }], match: { zone: 'rubric_v2', tier: 'good', rubric: { D: 2, E: 2, L: 2, resumeId: 'r1', snapshotHash, jdEvidence: [], resumeEvidence: [] } } },
    { id: 'c4', company: 'ByteCo', sourceId: 'feishu:b', title: 'Skip 1', location: '上海', jd: jdInfra, firstSeenAt: '2026-11-20T00:00:00Z', match: { zone: 'rubric_v2', tier: 'skip', rubric: { D: 1, E: 1, L: 1, resumeId: 'r1', snapshotHash, jdEvidence: [], resumeEvidence: [] } } },
    { id: 'c5', company: 'ByteCo', sourceId: 'feishu:b', title: 'Open Unevaluated', location: '上海市', jd: jdInfra, firstSeenAt: '2026-11-20T00:00:00Z' },
    // MiniCo: 3 fit in 杭州市 / 杭州 -> triggers off-target highlight!
    { id: 'm1', company: 'MiniCo', sourceId: 'feishu:m', title: 'Agent Infra', location: '杭州市', jd: jdInfra, firstSeenAt: '2026-12-02T00:00:00Z', match: { zone: 'rubric_v2', tier: 'top', rubric: { D: 2, E: 2, L: 2, resumeId: 'r1', snapshotHash, jdEvidence: [], resumeEvidence: [] } } },
    { id: 'm2', company: 'MiniCo', sourceId: 'feishu:m', title: 'Scheduler', location: '杭州', jd: jdInfra, firstSeenAt: '2026-11-21T00:00:00Z', match: { zone: 'rubric_v2', tier: 'good', rubric: { D: 2, E: 2, L: 2, resumeId: 'r1', snapshotHash, jdEvidence: [], resumeEvidence: [] } } },
  ]

  const res = analyzeMarketCorpus({
    opportunities: jobs,
    allRawOpportunities: jobs,
    activeBoardIds: new Set(['feishu:b', 'feishu:m']),
    receipts: [{ opportunityId: 'c3' }],
    resumeText,
    basisResume: { id: 'r1', title: 'Main' },
    evidence: [{ id: 'ev1', status: 'approved', shareable: true, title: 'Python Tooling', text: 'Built Python automation CLI' }],
    goal: '上海 / 北京 AI 基础设施工程师',
    scope: 'all',
    locale: 'zh',
    nowMs,
  })

  // 1. Funnel counts
  assert.equal(res.v3.funnel.openCount, 7)
  assert.equal(res.v3.funnel.evaluatedCount, 6)
  assert.equal(res.v3.funnel.topCount, 3)
  assert.equal(res.v3.funnel.goodCount, 2)
  assert.equal(res.v3.funnel.fitCount, 5)
  assert.equal(res.v3.funnel.inProgressCount, 1)
  assert.equal(res.v3.funnel.newFit7dCount, 2)

  // 2. CompanyFit counts & lowSample flag (<15 reviewed)
  assert.equal(res.v3.companyFit.hasEvaluated, true)
  assert.equal(res.v3.companyFit.items[0].company, 'ByteCo')
  assert.equal(res.v3.companyFit.items[0].fitCount, 3)
  assert.equal(res.v3.companyFit.items[0].evaluatedCount, 4)
  assert.equal(res.v3.companyFit.items[0].lowSample, true)

  // 3. CityFit merges 北京+北京市 and 杭州+杭州市, surfaces 杭州 as off-target highlight
  const beijing = res.v3.cityFit.items.find(c => c.id === 'beijing')
  const hangzhou = res.v3.cityFit.items.find(c => c.id === 'hangzhou')
  assert.equal(beijing.fitCount, 2)
  assert.equal(beijing.openNow, 2)
  assert.equal(beijing.isTarget, true)
  assert.equal(hangzhou.fitCount, 3)
  assert.equal(hangzhou.openNow, 3)
  assert.equal(hangzhou.isTarget, false)
  assert.equal(res.v3.cityFit.offTargetHighlight?.id, 'hangzhou')
  assert.equal(res.v3.cityFit.offTargetHighlight?.fitCount, 3)

  // 4. SkillBars 3-state coverage (Go/K8s covered vs Python in_work_only)
  const k8sBar = res.v3.skillBars.items.find(s => s.id === 'kubernetes')
  const pyBar = res.v3.skillBars.items.find(s => s.id === 'python')
  assert.equal(k8sBar?.coverage, 'covered')
  assert.equal(pyBar?.coverage, 'in_work_only')
  assert.equal(pyBar?.evidenceTitle, 'Python Tooling')

  // 5. No leaked markdown headings in topLines or unusedLines
  for (const row of [...res.v3.resumeHighlights.topLines, ...res.v3.resumeHighlights.unusedLines]) {
    assert.equal(row.text.includes('## 核心技能'), false, `should strip embedded heading from "${row.text}"`)
  }

  // 6. appendCityToGoal dedupes bilingual aliases safely and resolvePrimaryCity prefers city over hybrid/remote
  assert.equal(appendCityToGoal('上海 / 北京 AI Infra', '杭州'), '上海 / 北京 AI Infra · 杭州')
  assert.equal(appendCityToGoal('上海 / 北京 AI Infra · 杭州', '杭州市'), '上海 / 北京 AI Infra · 杭州')
  assert.equal(appendCityToGoal('Shanghai / Beijing AI Infra', '上海'), 'Shanghai / Beijing AI Infra')
  assert.equal(appendCityToGoal('AI Infra · 远程', 'Remote'), 'AI Infra · 远程')
  assert.equal(appendCityToGoal('', '杭州'), '杭州')
  assert.equal(resolvePrimaryCity('Hybrid, Shanghai')?.id, 'shanghai')
  assert.equal(resolvePrimaryCity('远程 北京')?.id, 'beijing')
  assert.equal(resolvePrimaryCity('Remote')?.id, 'remote')
})

test('dynamic JD extraction makes skillBars industry-agnostic for Finance, Legal & Supply Chain roles', () => {
  const nonTechJobs = [
    {
      id: 'fin-1',
      company: 'FinGroup',
      title: '高级财务经理',
      jd: `岗位职责：\n负责集团季度结账。\n任职要求：\n1、持有 CPA 或 ACCA 证书，熟悉 IFRS 准则与合并报表；\n2、熟练使用 SAP、ERP 进行成本核算与税务筹划。`,
    },
    {
      id: 'fin-2',
      company: 'MedCo',
      title: '财务分析与报告专家',
      jd: `任职资格：\n1、具备 CPA 资质，精通 IFRS 国际会计准则及合并报表编制；\n2、熟练使用 SAP 及税务筹划流程。`,
    },
    {
      id: 'fin-3',
      company: 'AutoParts',
      title: '供应链与财务合规专员',
      jd: `岗位要求：\n1、熟悉 SAP 系统、IATF16949 质量体系与 S&OP 产销协同；\n2、具备合并报表、合同审核与知识产权管理经验优先。`,
    },
    {
      id: 'leg-1',
      company: 'AutoParts',
      title: '法务经理',
      jd: `任职要求：\n1、负责日常合同审核与知识产权管理及风险排查；\n2、熟悉制造行业 IATF16949 及 S&OP 流程规范。`,
    },
    {
      id: 'title-only-fin',
      company: 'OtherCo',
      title: 'CFO / 财务总监 (CPA / IFRS)',
      jd: '',
    },
  ]

  const res = analyzeMarketCorpus({
    opportunities: nonTechJobs,
    resumeText: '8年跨国企业财务经验，持有 CPA 证书，长期主导季度合并报表与 IFRS 披露。',
    evidence: [
      {
        id: 'ev-sap',
        title: '主导集团 SAP 财税一体化上线与税务筹划',
        text: '独立推进 SAP 总账配置并优化跨区税务筹划机制。',
        status: 'approved',
        shareable: true,
      },
      {
        id: 'ev-priv',
        title: '合同审核与知识产权内部纠纷处理（私有）',
        text: '仅个人可见的敏感合同审核记录。',
        status: 'approved',
        shareable: false,
      },
    ],
    scope: 'all',
    locale: 'zh',
  })

  assert.equal(res.v3.skillBars.items.length, 8)
  const byLabel = new Map(res.topSkills.map(s => [s.label, s]))
  assert.equal(byLabel.get('CPA')?.coverage, 'covered')
  assert.equal(byLabel.get('CPA')?.count, 2, 'title-only job must NOT inflate dynamic skill counts')
  assert.equal(byLabel.get('IFRS')?.coverage, 'covered')
  assert.equal(byLabel.get('合并报表')?.coverage, 'covered')
  assert.equal(byLabel.get('合并报表')?.count, 3)
  assert.equal(byLabel.get('SAP')?.coverage, 'in_work_only')
  assert.equal(byLabel.get('税务筹划')?.coverage, 'in_work_only')
  assert.equal(byLabel.get('合同审核')?.coverage, 'gap', 'private shareable:false evidence must NEVER leak into in_work_only')
  assert.equal(byLabel.has('知识产权管理'), true)
  assert.equal(byLabel.has('IATF16949'), true)
  assert.equal(byLabel.has('S&OP'), true)
  for (const item of res.v3.skillBars.items) {
    assert.doesNotMatch(item.label, /Kubernetes|Python|Golang|PyTorch|vLLM/i)
  }
})

test('dynamic JD audit fixes: isolates duties/boilerplate, preserves credentials, guards ReDoS, avoids Quant false-positives, and tracks full evidence provenance', async t => {
  // 1. Company boilerplate (GDPR/PIPL inside 公司介绍) & duty bullets must NOT pollute requirement skill bars
  const mixedDomainJobs = [
    {
      id: 'adm-1',
      company: 'MedTech',
      title: '行政后勤专员',
      jd: `岗位职责：\n1. 负责门店日常排班与库存盘点；\n2. 负责业务台账整理。\n任职要求：\n大专及以上学历，沟通顺畅，熟练使用日常办公软件。\n公司介绍：\n公司高度重视合规，已建立完善的 PIPL 与 GDPR 法务保障体系。`,
    },
    {
      id: 'adm-2',
      company: 'LogiCo',
      title: '会务专员',
      jd: `岗位职责：\n1. 负责门店日常排班与库存盘点；\n2. 协调会议室预定。\n任职资格：\n熟悉会议安排及供应商对接。\n公司简介：\n公司已全面落实 GDPR 与 PIPL 数据合规标准。`,
    },
  ]
  const adminRes = analyzeMarketCorpus({ opportunities: mixedDomainJobs, scope: 'all', locale: 'zh' })
  const adminLabels = adminRes.topSkills.map(s => s.label)
  assert.equal(adminLabels.includes('GDPR'), false, 'footer GDPR boilerplate must not leak')
  assert.equal(adminLabels.includes('PIPL'), false, 'footer PIPL boilerplate must not leak')
  assert.equal(adminLabels.includes('门店日常排班'), false, 'duty-only line must not leak')
  assert.equal(adminLabels.includes('库存盘点'), false, 'duty-only line must not leak')

  // 2. Nurse license preserved, Quant Finance not misclassified as FP8 quantization or "使用"
  const nurseAndQuant = [
    { id: 'n1', company: 'HospA', title: '主管护师', jd: '岗位职责：\n负责临床护理工作。\n任职要求：\n1、持有护士执业资格证书；\n2、具备急诊分诊、重症监护与院感防控经验。' },
    { id: 'n2', company: 'HospB', title: '内科护士', jd: '岗位职责：\n协助科室诊疗服务。\n任职资格：\n1、持有护士执业资格证书；\n2、熟悉院感防控与临床护理常规流程。' },
  ]
  const nurseRes = analyzeMarketCorpus({ opportunities: nurseAndQuant, scope: 'all', locale: 'zh' })
  assert.equal(nurseRes.topSkills.some(s => s.label === '护士执业资格'), true)
  assert.equal(nurseRes.topSkills.some(s => s.label === '护士'), false, 'must keep full credential rather than bare 护士')

  const quantJobs = [
    { id: 'q1', company: 'FundA', title: '量化研究员', jd: '岗位职责：\n参与多因子研究。\n任职要求：\n1、擅长因子模型、回测框架与量化研究；\n2、熟练使用 Python 与数据建模。' },
    { id: 'q2', company: 'FundB', title: '策略研究', jd: '岗位职责：\n搭建交易策略。\n任职要求：\n1、熟悉使用回测框架、因子模型与量化研究；\n2、熟练使用 Python。' },
  ]
  const quantRes = analyzeMarketCorpus({ opportunities: quantJobs, scope: 'all', locale: 'zh' })
  assert.equal(quantRes.topSkills.some(s => s.id === 'quantization'), false, '量化研究 must NOT match 模型量化 (FP8/INT4)')
  assert.equal(quantRes.topSkills.some(s => s.label === '量化研究'), true)
  assert.equal(quantRes.topSkills.some(s => s.label === '使用'), false)

  // 3. English JDs avoid sentence-initial verb leaks (Own, Advise, Responsible, Proficient, Familiar) & extract domain phrases
  const enJobs = [
    {
      id: 'en-proc-1',
      company: 'GlobalCo',
      title: 'Strategic Sourcing Manager',
      jd: 'Requirements:\n- Own end-to-end vendor negotiations across regional suppliers.\n- Proficient in strategic sourcing and proficient in Excel forecasting.',
    },
    {
      id: 'en-proc-2',
      company: 'TechInc',
      title: 'Privacy Counsel',
      jd: 'Qualifications:\n- Advise product teams on regulatory risks across markets.\n- Responsible for privacy reviews.\n- Experience with regulatory filings and using NetSuite daily.',
    },
  ]
  const enRes = analyzeMarketCorpus({ opportunities: enJobs, scope: 'all', locale: 'en' })
  const enLabels = enRes.topSkills.map(s => s.label)
  for (const noisy of ['Own', 'Advise', 'Responsible', 'Proficient', 'Familiar']) {
    assert.equal(enLabels.includes(noisy), false, `sentence verb/cue "${noisy}" must not become a skill`)
  }
  assert.equal(enLabels.includes('strategic sourcing'), true)
  assert.equal(enLabels.includes('regulatory filings'), true)
  assert.equal(enLabels.includes('Excel'), true)
  assert.equal(enLabels.includes('NetSuite'), true)

  // 4. fallbackToAll preserves honest qualifyingCount (e.g. 1/10) & linear-time Chinese suffix trim
  const fallbackPool = Array.from({ length: 10 }, (_, idx) => ({
    id: `fb-${idx}`,
    company: `Co${idx}`,
    title: idx === 0 ? 'Matched Role' : 'Unrelated Role',
    jd: 'Full job description with concrete requirements in Go and distributed workflows.',
    match: {
      zone: 'rubric_v2',
      tier: idx === 0 ? 'good' : 'skip',
      rubric: { version: 'rubric-v2', D: idx === 0 ? 2 : 0, E: 2, L: 2, incomplete: false },
    },
  }))
  const fbRes = analyzeMarketCorpus({ opportunities: fallbackPool, goal: 'Go Engineer', scope: 'target', locale: 'zh' })
  assert.equal(fbRes.fallbackToAll, true)
  assert.equal(fbRes.qualifyingCount, 1)
  assert.equal(fbRes.activeCount, 10)

  const t0 = Date.now()
  extractDynamicJdTerms(`任职要求：\n1、精通${'标准'.repeat(300)}；\n2、熟悉 CPA。`)
  assert.ok(Date.now() - t0 < 80, 'edge trimming must stay bounded/linear')

  // 5. Provenance regression: >40 approved shareable notes matched via dynamic JD term still get invalidated on revocation
  const dir = await mkdtemp(join(tmpdir(), 'career-prov-60-'))
  const harness = createFetchHarness()
  let dispose
  await apply({
    profileContext: { dir },
    connection: harness.connection,
    sessionQuery: { listSessions: async () => [], readSession: async () => ({ events: [] }) },
    llm: {
      listProviders: () => [{ id: 'mock', name: 'Mock' }],
      listModels: async () => [{ id: 'audit', name: 'Audit' }],
      resolveModelInfo: async () => ({ provider: 'mock', id: 'audit', name: 'Audit' }),
      prepareCall: async () => ({
        stream: async function* () {
          yield {
            type: 'text-delta',
            text: JSON.stringify({
              headline: 'CPA demand stays high across finance teams.',
              hotTrends: [{ title: 'CPA compliance', heat: 'hot', signal: '8 roles require CPA.', skills: ['CPA'] }],
              requirementProfile: { baseline: ['CPA'], differentiators: ['IFRS'], emerging: [] },
              personalAlignment: {
                verdict: 'Strong match.',
                strengths: [],
                hiddenGems: [{ point: 'CPA audit ownership', detail: 'Matches market asks.', evidenceTitle: '主导集团 CPA 合规内审与年报披露' }],
                gaps: [],
              },
            }),
          }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }),
    },
    get: () => undefined,
    on() {},
    emit() {},
    provide() {},
    effect(fn) { dispose = fn() },
  })
  t.after(async () => {
    await dispose()
    await rm(dir, { recursive: true, force: true })
  })
  await harness.call('POST', '/api/career-agent/action', {
    action: 'configure',
    config: { mode: 'search', model: 'mock:audit', sendToModel: true, goal: 'Senior Finance Manager' },
  })
  const ingestedEvIds = []
  for (let i = 0; i < 60; i += 1) {
    const ing = await harness.call('POST', '/api/career-agent/action', {
      action: 'ingest',
      event: {
        id: `ev-dyn-${i}`,
        sourceId: 'manual',
        projectId: 'personal',
        kind: 'manual',
        occurredAt: `2026-11-${String(1 + (i % 20)).padStart(2, '0')}T08:00:00.000Z`,
        evidence: [
          {
            title: i === 41 ? '主导集团 CPA 合规内审与年报披露' : `Routine quarterly update ${i}`,
            text: i === 41 ? '持有 CPA 证书并完成跨公司财务审计。' : `Completed milestone #${i} safely.`,
          },
        ],
      },
    })
    const eid = ing.data.result.evidence[0].id
    await harness.call('POST', '/api/career-agent/action', {
      action: 'review',
      id: eid,
      decision: 'approve',
      shareable: true,
    })
    ingestedEvIds.push(eid)
  }
  for (let idx = 0; idx < 8; idx += 1) {
    await harness.call('POST', '/api/career-agent/action', {
      action: 'job-add',
      job: {
        company: `Corp${idx % 3}`,
        title: `Finance Lead ${idx}`,
        jd: 'Requirements:\n1. CPA certification required along with IFRS statutory reporting.',
        url: `https://boards.greenhouse.io/corp${idx % 3}/jobs/${9000 + idx}`,
      },
    })
  }
  const genRes = await harness.call('POST', '/api/career-agent/action', { action: 'market-insight', scope: 'all', force: true })
  assert.equal(genRes.status, 200)
  const beforeRevoke = await harness.call('GET', '/api/career-agent/state')
  assert.ok(beforeRevoke.data.marketRadar?.reports?.all?.report, 'report should save cleanly')
  const revokeRes = await harness.call('POST', '/api/career-agent/action', {
    action: 'review',
    id: ingestedEvIds[41],
    decision: 'approve',
    shareable: false,
  })
  assert.equal(revokeRes.status, 200)
  const afterRevoke = await harness.call('GET', '/api/career-agent/state')
  assert.equal(afterRevoke.data.marketRadar?.reports?.all, null, 'revoking dynamic-skill-matched note #41 must invalidate saved report')

  // Round 2 Codex audit edge cases:
  // a) Unlinked note #41 outside recentWorkEvidence? Actually 41 notes without CPA match: newest note 41 is in prompt -> still revoked!
  const ing41 = await harness.call('POST', '/api/career-agent/action', {
    action: 'ingest',
    event: {
      id: 'ev-dyn-unlinked-last',
      sourceId: 'manual',
      projectId: 'personal',
      kind: 'manual',
      occurredAt: '2026-11-28T08:00:00.000Z',
      evidence: [{ title: 'Unlinked newest win 41', text: 'Closed quarterly governance audit safely.' }],
    },
  })
  const eid41 = ing41.data.result.evidence[0].id
  await harness.call('POST', '/api/career-agent/action', { action: 'review', id: eid41, decision: 'approve', shareable: true })
  await harness.call('POST', '/api/career-agent/action', { action: 'market-insight', scope: 'all', force: true })
  await harness.call('POST', '/api/career-agent/action', { action: 'review', id: eid41, decision: 'approve', shareable: false })
  assert.equal((await harness.call('GET', '/api/career-agent/state')).data.marketRadar?.reports?.all, null)

  // b) Empty goal reports qualifyingCount=0
  const noGoalRes = analyzeMarketCorpus({ opportunities: fallbackPool, goal: '', searchTerms: [], scope: 'target', locale: 'zh' })
  assert.equal(noGoalRes.hasGoal, false)
  assert.equal(noGoalRes.fallbackToAll, true)
  assert.equal(noGoalRes.qualifyingCount, 0)

  // c) Bracketed 【公司介绍】 & duty-only sections with 熟悉 GDPR never leak; About Us -> Minimum Qualifications works
  const bracketedAndMinQual = [
    {
      id: 'bk-1',
      company: 'MedCo',
      title: '行政专员',
      jd: '岗位职责：\n1. 熟悉 GDPR 与 PIPL 归档流程。\n【公司介绍】\n公司已全面落实 GDPR 和 PIPL。',
    },
    {
      id: 'gh-1',
      company: 'FinCo',
      title: 'Accounting Lead',
      jd: 'About Us\nWe build global financial infrastructure.\nMinimum Qualifications\n- CPA certification required and strong IFRS reporting experience.',
    },
    {
      id: 'en-cue-1',
      company: 'OpsCo',
      title: 'Controller',
      jd: 'Minimum Qualifications\n- Proficient in Xero.\n- Experience with Workday.\n- Familiar with Primavera.',
    },
  ]
  const bkTerms = extractDynamicJdTerms(bracketedAndMinQual[0].jd)
  assert.equal(bkTerms.has('gdpr'), false)
  assert.equal(bkTerms.has('pipl'), false)
  const ghTerms = extractDynamicJdTerms(bracketedAndMinQual[1].jd)
  assert.equal(ghTerms.has('cpa'), true)
  assert.equal(ghTerms.has('ifrs'), true)
  const enCueTerms = extractDynamicJdTerms(bracketedAndMinQual[2].jd)
  assert.equal(enCueTerms.has('xero'), true)
  assert.equal(enCueTerms.has('workday'), true)
  assert.equal(enCueTerms.has('primavera'), true)

  const bkRes = analyzeMarketCorpus({
    opportunities: [
      ...bracketedAndMinQual,
      {
        id: 'bk-2',
        company: 'MedCo2',
        title: '后勤主管',
        jd: '岗位职责：\n1. 熟悉 GDPR 与 PIPL。\n【公司介绍】\n已全面落实 GDPR 和 PIPL。',
      },
      {
        id: 'gh-2',
        company: 'FinCo2',
        title: 'Senior Accountant',
        jd: 'About Us\nScale fintech.\nMinimum Qualifications\n- CPA preferred, IFRS knowledge, Proficient in Xero, Experience with Workday, Familiar with Primavera.',
      },
    ],
    scope: 'all',
    locale: 'en',
  })
  const bkLabels = bkRes.topSkills.map(s => s.label)
  assert.equal(bkLabels.includes('GDPR'), false)
  assert.equal(bkLabels.includes('PIPL'), false)
  assert.equal(bkLabels.includes('CPA'), true)
  assert.equal(bkLabels.includes('IFRS'), true)
  assert.equal(bkLabels.includes('Xero'), true)
  assert.equal(bkLabels.includes('Workday'), true)
  assert.equal(bkLabels.includes('Primavera'), true)
})
