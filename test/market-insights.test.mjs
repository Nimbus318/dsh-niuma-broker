import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../src/host.mjs'
import { ProfileStore, readProfileDiskState } from '../src/profile-store.mjs'
import { segmentTextForRubric } from '../src/triage-rubric.mjs'
import { createFetchHarness } from './_fetch-harness.mjs'
import {
  INSIGHTS_METHOD_VERSION,
  analyzeMarketCorpus,
  computeInsightsDefinitionKey,
  extractDynamicJdTerms,
  extractJobMarketFeatures,
  extractPersonalSkillCoverage,
  normalizeMarketInsightReport,
  recordMarketHistorySnapshot,
  resolvePrimaryCity,
  selectRepresentativeJds,
  shouldAutoRefreshMarketInsight,
} from '../src/market-insights.mjs'
import { enrichMarketOpportunities, mergeBoards } from '../src/host-watch.mjs'
import { probeDomesticOpportunityStatuses } from '../src/opportunities.mjs'
import { normalizeJobLocation } from '../src/location-normalize.mjs'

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
      definitionKey: computeInsightsDefinitionKey({
        scope: 'target',
        goal: '上海 / 北京 AI Infra 与 Agent 平台资深工程师',
        searchTerms: ['AI Infra', 'Agent'],
      }),
      dateKey: '2026-11-15',
      at: '2026-11-15T10:00:00.000Z',
      scope: 'target',
      activeCount: 8,
      jdCount: 8,
      new7d: 2,
      topSkills: [
        { id: 'kubernetes', count: 6, pct: 75 },
        { id: 'sandbox_microvm', count: 2, pct: 25 },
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
    goal: '上海 / 北京 AI Infra 与 Agent 平台资深工程师',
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
  assert.equal(byId.get('vllm_sglang')?.deltaPct, null, 'missing baseline skill must stay null instead of 0% hallucination')
  assert.equal(byId.get('vllm_sglang')?.trend, 'steady')
  assert.ok(result.coverageSummary.hiddenGemSkills.some(s => s.id === 'sandbox_microvm'))
  assert.equal(result.radarAxes, undefined)
  assert.ok(result.v3.skillBars.items.length >= 3)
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
  assert.equal(before.marketRadar.target.activeCount, 2)
  assert.equal(before.marketRadar.target.fallbackToAll, false)
  assert.equal(before.marketRadar.all.activeCount, 4)
  assert.ok(before.marketRadar.target.coverageSummary.hiddenGemSkills.some(s => s.id === 'sandbox_microvm'))

  const gen = await act({ action: 'market-insight', scope: 'target', force: true })
  assert.equal(gen.status, 200)
  assert.equal(gen.data.result.report.headline, 'AI Infra 市场向 Agent 沙箱与推理优化集中')

  // Manual market-insight MUST refuse when sendToModel=false without calling LLM
  await act({ action: 'configure', config: { sendToModel: false } })
  const blockedManual = await act({ action: 'market-insight', scope: 'target', force: true })
  assert.equal(blockedManual.status, 400)
  assert.match(String(blockedManual.data?.error || ''), /send|发送/)
  await act({ action: 'configure', config: { sendToModel: true } })

  const after = await getState()
  assert.ok(after.marketRadar.reports.target?.report?.headline)
  assert.ok(after.marketRadar.target.history.length >= 1)

  // Erasing the manual source removes the cached market insight whose provenance depended on it
  const forgot = await act({ action: 'forget', source: 'manual', erase: true })
  assert.equal(forgot.status, 200)
  const afterForget = await getState()
  assert.equal(afterForget.marketRadar.reports.target, null)
})

test('v3 skill taxonomy and roleClusters dynamically adapt to non-engineering professions (Product, Design, Growth, Data)', () => {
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

  assert.equal(result.radarAxes, undefined)
  const skillCategories = new Set(result.topSkills.map(s => s.category).filter(Boolean))
  assert.ok(skillCategories.has('product_strategy'), 'PM cohort should include product_strategy domain')
  assert.ok(skillCategories.has('data_bi') || skillCategories.has('growth_ops') || skillCategories.has('design_ux'), 'PM cohort should include non-engineering domains')
  assert.equal(skillCategories.has('infra_sys'), false, 'PM cohort must NOT hardcode infra_sys')
  assert.equal(skillCategories.has('ai_model'), false, 'PM cohort must NOT hardcode ai_model')
  assert.ok(result.v3.skillBars.items.length >= 3, 'v3.skillBars should populate non-engineering skills')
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

  // 6. resolvePrimaryCity normalizes HK subregions & remote cleanly
  assert.equal(resolvePrimaryCity('Hybrid, Shanghai')?.id, 'shanghai')
  assert.equal(resolvePrimaryCity('远程 北京')?.id, 'beijing')
  assert.equal(resolvePrimaryCity('Remote')?.id, 'remote')
  assert.equal(resolvePrimaryCity('新界', 'zh')?.id, 'hongkong')
  assert.equal(resolvePrimaryCity('新界', 'zh')?.label, '香港')
  assert.equal(resolvePrimaryCity('九龙', 'zh')?.label, '香港')
  assert.equal(resolvePrimaryCity('New Territories', 'en')?.label, 'Hong Kong')
  assert.equal(resolvePrimaryCity('重庆市九龙坡区', 'zh')?.id, 'chongqing')
  assert.notEqual(resolvePrimaryCity('九龙坡区', 'zh')?.id, 'hongkong')
  assert.notEqual(resolvePrimaryCity('南昌市九龙湖', 'zh')?.id, 'hongkong')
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

  // 4. Honest small-sample counts (no fallbackToAll swap) & linear-time Chinese suffix trim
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
  assert.equal(fbRes.fallbackToAll, false)
  assert.equal(fbRes.qualifyingCount, 1)
  assert.equal(fbRes.activeCount, 1)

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

  // b) Empty goal reports qualifyingCount=0 without fallbackToAll swap
  const noGoalRes = analyzeMarketCorpus({ opportunities: fallbackPool, goal: '', searchTerms: [], scope: 'target', locale: 'zh' })
  assert.equal(noGoalRes.hasGoal, false)
  assert.equal(noGoalRes.fallbackToAll, false)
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

test('insights truthfulness: version=2, 40-skill history with dyn:* deltas, jdCount>=8 guard, and watch cohort parity', async t => {
  const { RUBRIC_PROTOCOL_VERSION, buildPatrolSearchProfile } = await import('../src/job-triage.mjs')
  assert.equal(INSIGHTS_METHOD_VERSION, 2)

  // 1. Snapshot persists top 40 canonical + dyn:* skills and computes deltas for both when baseline.jdCount >= 8
  const nowMs = Date.parse('2026-12-04T12:00:00.000Z')
  const finJobs = Array.from({ length: 10 }, (_, idx) => ({
    id: `fin-hist-${idx}`,
    company: `FinCo${idx % 4}`,
    sourceId: `greenhouse:fin${idx % 4}`,
    title: idx < 4 ? 'Senior Finance Controller' : 'Finance Manager',
    jd: '任职要求：\n1、持有 CPA 与 ACCA 证书，熟悉 IFRS 准则、并购尽职调查与合并报表；\n2、熟练使用 SAP、ERP 进行全面预算与税务筹划。',
    firstSeenAt: '2026-11-10T00:00:00.000Z',
  }))
  const day1 = analyzeMarketCorpus({ opportunities: finJobs, scope: 'all', locale: 'zh', nowMs: Date.parse('2026-11-25T12:00:00.000Z') })
  const snap = recordMarketHistorySnapshot([], day1, '2026-11-25T12:00:00.000Z')
  assert.ok(snap[0].topSkills.some(s => s.id === 'dyn:cpa'))
  assert.ok(snap[0].topSkills.some(s => s.id === 'dyn:并购尽职调查'))

  // Create >= 15 distinct skills in a synthetic analysis to verify 40-skill snapshot limit (vs old 12)
  const syntheticSkills = Array.from({ length: 45 }, (_, i) => ({
    id: i < 20 ? `canon_${i}` : `dyn:term_${i}`,
    count: 45 - i,
    pct: Math.max(1, 90 - i),
  }))
  const snap40 = recordMarketHistorySnapshot([], {
    scope: 'target',
    activeCount: 50,
    jdCount: 50,
    snapshotSkills: syntheticSkills,
    topSkills: syntheticSkills.slice(0, 18),
  }, '2026-11-25T12:00:00.000Z')
  assert.equal(snap40[0].topSkills.length, 40)
  assert.equal(snap40[0].topSkills[39].id, 'dyn:term_39')

  // Delta computed strictly when baselineSkillPct.has(id) && baseline.jdCount >= 8 && definitionKey matches
  const validHistory = [{
    methodVersion: INSIGHTS_METHOD_VERSION,
    definitionKey: computeInsightsDefinitionKey({ scope: 'all' }),
    dateKey: '2026-11-25',
    at: '2026-11-25T12:00:00.000Z',
    scope: 'all',
    activeCount: 10,
    jdCount: 8,
    topSkills: [
      { id: 'dyn:cpa', count: 6, pct: 75 },
      { id: 'finance_audit', count: 4, pct: 50 },
    ],
  }]
  const day2 = analyzeMarketCorpus({ opportunities: finJobs, history: validHistory, scope: 'all', locale: 'zh', nowMs })
  assert.equal(day2.trendReady, true)
  const cpaSkill = day2.topSkills.find(s => s.id === 'dyn:cpa')
  const finSkill = day2.topSkills.find(s => s.id === 'finance_audit')
  const sapSkill = day2.topSkills.find(s => s.id === 'dyn:sap')
  assert.equal(cpaSkill?.deltaPct, 25) // 100 - 75
  assert.equal(cpaSkill?.trend, 'rising')
  assert.equal(finSkill?.deltaPct, 50) // 100 - 50
  assert.equal(sapSkill?.deltaPct, null, 'missing dyn:* baseline entry must remain null')
  assert.equal(sapSkill?.trend, 'steady')

  // Small baseline (jdCount < 8) must keep trendReady=false and all deltaPct=null
  const smallHistory = [{ ...validHistory[0], jdCount: 7 }]
  const day2Small = analyzeMarketCorpus({ opportunities: finJobs, history: smallHistory, scope: 'all', locale: 'zh', nowMs })
  assert.equal(day2Small.trendReady, false)
  assert.equal(day2Small.topSkills.every(s => s.deltaPct === null && s.trend === 'steady'), true)

  // 2. Cohort enrichment parity: raw cached rubric match missing .zone + uncached job enriched identically to host.mjs
  const profile = buildPatrolSearchProfile({
    resumeText: '8年基础架构经验，熟悉 Kubernetes 与 Go 分布式系统。',
    goal: 'AI Infra 资深工程师',
    searchTerms: ['AI Infra', 'Kubernetes'],
  })
  const rawCachedJob = {
    id: 'raw-rubric-1',
    company: 'ByteCo',
    title: 'Senior AI Infra Engineer',
    jd: 'Responsible for Kubernetes multi-tenant cluster scheduling and Go control planes.',
  }
  const uncachedJob = {
    id: 'raw-heur-2',
    company: 'MiniCo',
    title: 'AI Infra Platform Engineer',
    jd: 'Build Kubernetes GPU scheduling and Go services for AI Infra teams.',
  }
  const cachedMatches = {
    'raw-rubric-1': {
      mode: 'llm',
      protocolVersion: RUBRIC_PROTOCOL_VERSION,
      tier: 'top',
      score: 88,
      fingerprint: profile.fingerprint,
      rubric: {
        D: 3,
        E: 2,
        L: 3,
        incomplete: false,
        jdEvidence: [{ id: 'J1', text: 'Responsible for Kubernetes multi-tenant cluster scheduling and Go control planes.' }],
        resumeEvidence: [{ id: 'R1', text: '8年基础架构经验，熟悉 Kubernetes 与 Go 分布式系统。' }],
      },
    },
  }
  const enriched = enrichMarketOpportunities({
    opportunities: [rawCachedJob, uncachedJob],
    cachedMatches,
    searchTerms: ['AI Infra', 'Kubernetes'],
    patrolProfile: profile,
    locale: 'zh',
  })
  assert.equal(enriched[0].match.zone, 'rubric_v2')
  assert.equal(enriched[1].match.zone, 'pending_local')
  const targetRes = analyzeMarketCorpus({
    opportunities: enriched,
    goal: 'AI Infra 资深工程师',
    searchTerms: ['AI Infra', 'Kubernetes'],
    scope: 'target',
    locale: 'zh',
  })
  assert.equal(targetRes.activeCount, 2)
  assert.equal(targetRes.v3.pulse.evaluatedCount, 1)

  // 3. End-to-end host-watch patrol snapshot parity with foreground marketRadar.target
  const { readFile } = await import('node:fs/promises')
  const dir = await mkdtemp(join(tmpdir(), 'career-watch-parity-'))
  const origFetch = globalThis.fetch
  globalThis.fetch = async url => {
    if (String(url).includes('boards-api.greenhouse.io/v1/boards/parity-co/jobs')) {
      return Response.json({
        jobs: [
          {
            id: 7001,
            title: 'AI Infra Platform Engineer',
            location: { name: 'Shanghai' },
            absolute_url: 'https://job-boards.greenhouse.io/parity-co/jobs/7001',
            updated_at: new Date().toISOString(),
            content: '<p>Build Kubernetes GPU scheduling, Go control plane, and vLLM inference serving.</p>',
          },
          {
            id: 7002,
            title: 'Staff Agent Infra Engineer',
            location: { name: 'Beijing' },
            absolute_url: 'https://job-boards.greenhouse.io/parity-co/jobs/7002',
            updated_at: new Date().toISOString(),
            content: '<p>Design Agent runtime, MicroVM sandboxes, Kubernetes operators, and Go services.</p>',
          },
          {
            id: 7003,
            title: 'Office Admin Assistant',
            location: { name: 'Beijing' },
            absolute_url: 'https://job-boards.greenhouse.io/parity-co/jobs/7003',
            updated_at: new Date().toISOString(),
            content: '<p>Coordinate daily office supplies and reception schedules.</p>',
          },
        ],
      })
    }
    throw new Error(`Unexpected fetch: ${url}`)
  }
  t.after(() => { globalThis.fetch = origFetch })

  const harness = createFetchHarness()
  let dispose
  await apply({
    profileContext: { dir },
    connection: harness.connection,
    sessionQuery: { listSessions: async () => [], readSession: async () => ({ events: [] }) },
    llm: null,
    get: () => undefined,
    on() {},
    emit() {},
    provide() {},
    effect(fn) { dispose = fn() },
  })
  t.after(async () => {
    await dispose?.()
    await rm(dir, { recursive: true, force: true })
  })

  await harness.call('POST', '/api/career-agent/action', {
    action: 'configure',
    config: {
      mode: 'search',
      sendToModel: false,
      goal: '上海 / 北京 AI Infra 工程师',
      searchTerms: ['AI Infra', 'Kubernetes'],
      boards: [{ provider: 'greenhouse', slug: 'parity-co', company: 'ParityCo' }],
    },
  })
  const imp = await harness.call('POST', '/api/career-agent/action', {
    action: 'resume-import',
    title: 'Master',
    text: '8年 Kubernetes 云原生集群调度与 Go 分布式系统研发经验。',
  })
  await harness.call('POST', '/api/career-agent/action', { action: 'resume-review', id: imp.data.result.id, decision: 'approve' })
  const runRes = await harness.call('POST', '/api/career-agent/action', { action: 'run', scope: 'boards' })
  assert.equal(runRes.status, 200)

  const stateRes = (await harness.call('GET', '/api/career-agent/state')).data
  const rawCtrl = await readProfileDiskState(join(dir, 'career-broker'))
  const targetSnap = (rawCtrl.marketHistory ?? []).find(h => (h.scope || 'target') === 'target')
  assert.ok(targetSnap, 'background board patrol must write target marketHistory snapshot')
  assert.equal(targetSnap.activeCount, stateRes.marketRadar.target.activeCount)
  assert.equal(targetSnap.jdCount, stateRes.marketRadar.target.jdCount)
  assert.equal(targetSnap.new7d, 0, 'initial board seed must not count toward velocity.new7d')
  assert.equal(stateRes.marketRadar.target.v3.pulse.isDay1SeedOnly, true)
})

test('initialSeed tagging in mergeBoards, post-seed velocity exclusion, company freshness/trends, and v3.pulse', () => {
  const control = {
    config: { searchTerms: ['AI Infra'] },
    opportunities: [
      { id: 'feishu:old:1', sourceId: 'feishu:old', company: 'OldCo', title: 'AI Infra', firstSeenAt: '2026-11-01T00:00:00Z' },
    ],
    receipts: [],
    jobFeedback: {},
    jobNotes: {},
    jobMatches: {},
  }
  // Initial ok import on feishu:new -> tagged initialSeed: true; existing feishu:old -> NOT initialSeed
  mergeBoards(control, {
    results: [
      { sourceId: 'feishu:new', status: 'ok', complete: false },
      { sourceId: 'feishu:old', status: 'ok', complete: false },
    ],
    opportunities: [
      { id: 'feishu:new:1', sourceId: 'feishu:new', company: 'NewCo', title: 'AI Infra Seed', jd: 'Kubernetes Go', firstSeenAt: '2026-12-01T00:00:00Z', verifiedAt: '2026-12-01T00:00:00Z' },
      { id: 'feishu:old:2', sourceId: 'feishu:old', company: 'OldCo', title: 'AI Infra Post', jd: 'Kubernetes Go', firstSeenAt: '2026-12-01T00:00:00Z', verifiedAt: '2026-12-01T00:00:00Z' },
    ],
  })
  const byId = new Map(control.opportunities.map(o => [o.id, o]))
  assert.equal(byId.get('feishu:new:1')?.initialSeed, true)
  assert.equal(byId.get('feishu:old:2')?.initialSeed, undefined)

  // Re-scan on feishu:new preserves initialSeed on feishu:new:1 and does not tag newly added feishu:new:2
  mergeBoards(control, {
    results: [{ sourceId: 'feishu:new', status: 'ok', complete: false }],
    opportunities: [
      { id: 'feishu:new:1', sourceId: 'feishu:new', company: 'NewCo', title: 'AI Infra Seed', jd: 'Kubernetes Go', firstSeenAt: '2026-12-01T00:00:00Z', verifiedAt: '2026-12-02T00:00:00Z' },
      { id: 'feishu:new:2', sourceId: 'feishu:new', company: 'NewCo', title: 'AI Infra Fresh', jd: 'Kubernetes Go', firstSeenAt: '2026-12-02T00:00:00Z', verifiedAt: '2026-12-02T00:00:00Z' },
    ],
  })
  const byId2 = new Map(control.opportunities.map(o => [o.id, o]))
  assert.equal(byId2.get('feishu:new:1')?.initialSeed, true)
  assert.equal(byId2.get('feishu:new:2')?.initialSeed, undefined)

  // Verify company freshness, 5 trend states, v3.pulse, and hasShareableEvidence
  const nowMs = Date.parse('2026-12-04T12:00:00.000Z')
  const fullJd = 'Build Kubernetes multi-tenant clusters, Go services, and vLLM inference engines at scale.'
  const opps = [
    // SeedCo: Day-1 initialSeed only (recent, 0 stale, 0 post-seed) -> trend: 'seed', isDay1SeedOnly: true
    { id: 'seed-1', company: 'SeedCo', sourceId: 'feishu:seed', title: 'AI Infra', jd: fullJd, initialSeed: true, firstSeenAt: '2026-12-02T00:00:00Z', verifiedAt: '2026-12-02T00:00:00Z' },
    { id: 'seed-2', company: 'SeedCo', sourceId: 'feishu:seed', title: 'AI Infra 2', jd: fullJd, initialSeed: true, firstSeenAt: '2026-12-02T00:00:00Z', verifiedAt: '2026-12-02T00:00:00Z', match: { zone: 'rubric_v2', tier: 'top', rubric: { D: 3, E: 2, L: 2 } } },
    // ExpandCo: 1 baseline + 2 post-seed 7d roles -> trend: 'expanding', closed28d: null (feishu)
    { id: 'exp-0', company: 'ExpandCo', sourceId: 'feishu:exp', title: 'AI Infra Old', jd: fullJd, initialSeed: true, firstSeenAt: '2026-11-15T00:00:00Z', verifiedAt: '2026-12-03T00:00:00Z' },
    { id: 'exp-1', company: 'ExpandCo', sourceId: 'feishu:exp', title: 'AI Infra New 1', jd: fullJd, firstSeenAt: '2026-12-02T00:00:00Z', verifiedAt: '2026-12-03T00:00:00Z', match: { zone: 'rubric_v2', tier: 'top', rubric: { D: 3, E: 2, L: 2 } } },
    { id: 'exp-2', company: 'ExpandCo', sourceId: 'feishu:exp', title: 'AI Infra New 2', jd: fullJd, firstSeenAt: '2026-12-03T00:00:00Z', verifiedAt: '2026-12-03T00:00:00Z' },
    // StaleCo: 2 roles unverified >= 14d, 0 post-seed -> trend: 'stale', stale14dRatio: 1
    { id: 'stale-1', company: 'StaleCo', sourceId: 'feishu:stale', title: 'AI Infra Zombie 1', jd: fullJd, initialSeed: true, firstSeenAt: '2026-11-10T00:00:00Z', verifiedAt: '2026-11-15T00:00:00Z' },
    { id: 'stale-2', company: 'StaleCo', sourceId: 'feishu:stale', title: 'AI Infra Zombie 2', jd: fullJd, initialSeed: true, firstSeenAt: '2026-11-12T00:00:00Z', verifiedAt: '2026-11-18T00:00:00Z' },
    // ChurnCo (complete greenhouse): 1 baseline + 2 opened28d + 2 closed28d -> trend: 'churning', closed28d: 2
    { id: 'ch-0', company: 'ChurnCo', sourceId: 'greenhouse:churn', title: 'Infra Base', jd: fullJd, initialSeed: true, firstSeenAt: '2026-11-01T00:00:00Z', verifiedAt: '2026-12-03T00:00:00Z' },
    { id: 'ch-1', company: 'ChurnCo', sourceId: 'greenhouse:churn', title: 'Infra Open 1', jd: fullJd, firstSeenAt: '2026-11-20T00:00:00Z', verifiedAt: '2026-12-03T00:00:00Z' },
    { id: 'ch-2', company: 'ChurnCo', sourceId: 'greenhouse:churn', title: 'Infra Open 2', jd: fullJd, firstSeenAt: '2026-11-22T00:00:00Z', verifiedAt: '2026-12-03T00:00:00Z' },
    { id: 'ch-c1', company: 'ChurnCo', sourceId: 'greenhouse:churn', title: 'Infra Closed 1', jd: fullJd, firstSeenAt: '2026-11-12T00:00:00Z', closedAt: '2026-11-28T00:00:00Z' },
    { id: 'ch-c2', company: 'ChurnCo', sourceId: 'greenhouse:churn', title: 'Infra Closed 2', jd: fullJd, firstSeenAt: '2026-11-14T00:00:00Z', closedAt: '2026-12-01T00:00:00Z' },
  ]

  const res = analyzeMarketCorpus({
    opportunities: opps.filter(o => !o.closedAt),
    allRawOpportunities: opps,
    watchResults: [
      { sourceId: 'feishu:seed', status: 'ok' },
      { sourceId: 'feishu:exp', status: 'ok' },
      { sourceId: 'feishu:stale', status: 'ok' },
      { sourceId: 'greenhouse:churn', status: 'ok' },
    ],
    evidence: [{ id: 'ev-p', status: 'pending', shareable: true, title: 'Pending', text: 'Kubernetes' }],
    scope: 'all',
    locale: 'zh',
    nowMs,
  })

  // Initial seed roles (seed-1, seed-2) excluded from post-seed velocity
  assert.equal(res.velocity.new7d, 2) // only exp-1, exp-2
  assert.equal(res.v3.pulse.openedPostSeed7d, 2)
  assert.equal(res.v3.pulse.newFit7dCount, 1) // only exp-1 (seed-2 is initialSeed!)
  assert.deepEqual(res.v3.pulse.newFit7dIds, ['exp-1'])
  assert.deepEqual(res.v3.funnel.newFit7dIds, ['exp-1'])
  assert.equal(res.v3.pulse.stale14dCount, 2)
  assert.equal(res.v3.pulse.unscreenedCount, 8)
  assert.equal(res.v3.pulse.postSeed7dSeries.length, 7)
  assert.equal(res.v3.hasShareableEvidence, false)

  const compByName = new Map(res.v3.companyFit.items.map(c => [c.company, c]))
  assert.equal(compByName.get('SeedCo')?.isDay1SeedOnly, true)
  assert.equal(compByName.get('SeedCo')?.trend, 'seed')
  assert.equal(compByName.get('SeedCo')?.openedPostSeed7d, 0)
  assert.equal(compByName.get('SeedCo')?.closed28d, null)

  assert.equal(compByName.get('ExpandCo')?.trend, 'expanding')
  assert.equal(compByName.get('ExpandCo')?.openedPostSeed7d, 2)
  assert.equal(compByName.get('ExpandCo')?.closed28d, null)

  assert.equal(compByName.get('StaleCo')?.trend, 'stale')
  assert.equal(compByName.get('StaleCo')?.stale14dCount, 2)
  assert.equal(compByName.get('StaleCo')?.stale14dRatio, 1)
  assert.ok(compByName.get('StaleCo')?.medianOpenAgeDays >= 22)

  assert.equal(compByName.get('ChurnCo')?.trend, 'churning')
  assert.equal(compByName.get('ChurnCo')?.closed28d, 2)
})

test('recurringMissingProofs clusters by skill/dyn, highSeniorPull enforces strict 5-part guard, and nextAction follows updated cascade', async () => {
  const { createHash } = await import('node:crypto')
  const { RESUME_SNAPSHOT_MAX_CHARS, segmentTextForRubric } = await import('../src/triage-rubric.mjs')
  const nowMs = Date.parse('2026-12-04T12:00:00.000Z')
  const resumeText = '# 候选人\n8年后端架构与 Go 分布式系统研发经验，主导大规模 Kubernetes 集群稳定性治理。'
  const segs = segmentTextForRubric(resumeText.slice(0, RESUME_SNAPSHOT_MAX_CHARS), 'R')
  const snapshotHash = createHash('sha256').update(segs.numberedText).digest('hex').slice(0, 12)

  // 8 jobs, 4 senior, 4 regular -> seniorSharePct = 50%.
  // rdma_nccl appears in 4 jobs (4/4 senior -> seniorPct=100%, lift=+50pp >= 12) -> highSeniorPull=true!
  // kubernetes appears in 8 jobs (4/8 senior -> seniorPct=50%, lift=0pp < 12) -> highSeniorPull=false!
  // post_train appears in 3 jobs (< 4 count) -> highSeniorPull=false!
  const makeJob = (id, company, isSenior, extraJd, rubric) => ({
    id,
    company,
    sourceId: `feishu:${company.toLowerCase()}`,
    title: isSenior ? '资深 AI Infra 专家' : 'AI Infra 工程师',
    location: '北京 / 上海',
    jd: `负责大规模 Kubernetes 多租户集群调度与 Go 高并发微服务治理，${extraJd}`,
    firstSeenAt: '2026-11-10T00:00:00Z',
    verifiedAt: '2026-12-03T00:00:00Z',
    match: { zone: 'rubric_v2', tier: rubric.E >= 2 ? 'top' : 'stretch', rubric: { ...rubric, resumeId: 'r1', snapshotHash } },
  })

  const jobs = [
    makeJob('j1', 'Baidu', true, '熟悉 NCCL 与 RDMA 高速互联及集合通信。', {
      D: 3, E: 1, L: 2, jdEvidence: [{ id: 'J1', text: '熟悉 NCCL、RDMA 高速互联及多机多卡集合通信调优' }], resumeEvidence: [],
    }),
    makeJob('j2', 'MiniMax', true, '具备 InfiniBand / RoCE / NCCL 分布式通信优化经验。', {
      D: 3, E: 1, L: 2, jdEvidence: [{ id: 'J1', text: '具备 InfiniBand / RoCE / NCCL 分布式通信优化经验' }], resumeEvidence: [],
    }),
    makeJob('j3', 'Alibaba', true, '深入优化 RDMA 网络协议栈与 RLHF 后训练框架。', {
      D: 3, E: 0, L: 2, jdEvidence: [{ id: 'J1', text: '精通 RLHF / GRPO 强化学习后训练架构' }], resumeEvidence: [],
    }),
    makeJob('j4', 'Zhipu', true, '负责 RDMA 集合通信与 Post-Training PPO / DPO 训练平台。', {
      D: 3, E: 1, L: 2, jdEvidence: [{ id: 'J1', text: '具备大模型 Post-Training / PPO / DPO 优化经验' }], resumeEvidence: [],
    }),
    makeJob('j5', 'Tencent', false, '熟悉后训练 SFT 基础工程。', {
      D: 3, E: 3, L: 3, jdEvidence: [{ id: 'J1', text: 'Kubernetes 调度' }], resumeEvidence: [{ id: 'R2' }],
    }),
    makeJob('j6', 'ByteDance', false, '负责在线服务研发。', {
      D: 3, E: 3, L: 3, jdEvidence: [{ id: 'J1', text: 'Go 服务' }], resumeEvidence: [{ id: 'R2' }],
    }),
    makeJob('j7', 'Meituan', false, '负责容器平台建设。', {
      D: 3, E: 2, L: 2, jdEvidence: [{ id: 'J1', text: 'Go 服务' }], resumeEvidence: [{ id: 'R2' }],
    }),
    makeJob('j8', 'Kuaishou', false, '负责微服务治理。', {
      D: 3, E: 2, L: 2, jdEvidence: [{ id: 'J1', text: 'Go 服务' }], resumeEvidence: [{ id: 'R2' }],
    }),
  ]

  const res = analyzeMarketCorpus({
    opportunities: jobs,
    allRawOpportunities: jobs,
    resumeText,
    basisResume: { id: 'r1', title: '主简历' },
    scope: 'all',
    locale: 'zh',
    nowMs,
  })

  // Paraphrased NCCL/RDMA and RLHF/Post-Training quotes cluster into recurringMissingProofs!
  const keys = new Set(res.v3.blockerBreakdown.recurringMissingProofs.map(q => q.key))
  assert.ok(keys.has('skill:rdma_nccl'), 'paraphrased NCCL/RDMA quotes must cluster together')
  assert.ok(keys.has('skill:post_train'), 'paraphrased RLHF/Post-Training quotes must cluster together')

  // Multi-city counting: 北京 / 上海 counts toward BOTH beijing and shanghai
  const beijing = res.v3.cityFit.items.find(c => c.id === 'beijing')
  const shanghai = res.v3.cityFit.items.find(c => c.id === 'shanghai')
  assert.equal(beijing?.openNow, 8)
  assert.equal(shanghai?.openNow, 8)

  // Strict highSeniorPull + missingProofJobCount on v3.skillBars.items
  const barById = new Map(res.v3.skillBars.items.map(b => [b.id, b]))
  assert.equal(barById.get('rdma_nccl')?.highSeniorPull, true)
  assert.equal(barById.get('rdma_nccl')?.seniorPct, 100)
  assert.equal(barById.get('rdma_nccl')?.missingProofJobCount, 2)
  assert.equal(barById.get('kubernetes')?.highSeniorPull, false)
  assert.equal(barById.get('post_train')?.highSeniorPull, false, 'count < 4 must block highSeniorPull')
  assert.equal(barById.get('post_train')?.missingProofJobCount, 2)

  // Even though readyCount === 4 (> 0), missing_proof takes precedence over ready_to_apply!
  assert.equal(res.v3.blockerBreakdown.readyCount, 4)
  assert.equal(res.v3.nextAction.kind, 'missing_proof')

  // Verify cascade: need_resume beats unevaluated/newFit; need_eval beats newFit when evaluatedCount===0; ready_to_apply is never null
  const noResume = analyzeMarketCorpus({ opportunities: jobs, resumeText: '', scope: 'all', nowMs })
  assert.equal(noResume.v3.nextAction.kind, 'need_resume')

  const unevaluated = jobs.map(j => ({ ...j, match: undefined, firstSeenAt: '2026-12-03T00:00:00Z' }))
  const needEvalRes = analyzeMarketCorpus({ opportunities: unevaluated, resumeText, scope: 'all', nowMs })
  assert.equal(needEvalRes.v3.nextAction.kind, 'need_eval')

  const allReady = jobs.slice(4).map(j => ({ ...j }))
  const readyRes = analyzeMarketCorpus({
    opportunities: allReady,
    resumeText,
    basisResume: { id: 'r1', title: 'Main' },
    scope: 'all',
    nowMs,
  })
  assert.equal(readyRes.v3.nextAction.kind, 'ready_to_apply')
  assert.equal(readyRes.v3.nextAction.readyCount, 4)
})

test('all-industry guardrails: 风控/合规 outside engineering, 并购尽职调查 intact, HR filler blocked, cross-company >=2 gate', () => {
  const nonTechCorpus = [
    {
      id: 'nt-1', company: 'BankA', title: '高级风控与合规经理',
      jd: '任职要求：\n1、3年以上金融风控与合规审查经验，熟悉反洗钱及内控管理；\n2、具备并购尽职调查与法律意见撰写能力；\n3、沟通协调能力强，责任心强，熟练使用办公软件。',
    },
    {
      id: 'nt-2', company: 'FundB', title: '法务与并购合规专家',
      jd: '任职要求：\n1、精通并购尽职调查、公司治理与合规管理；\n2、沟通协调及跨团队协作能力佳，10辆运维或日常办公均能胜任。',
    },
    {
      id: 'nt-3', company: 'LogiC', title: '供应链计划经理 (S&OP / APS)',
      jd: '任职要求：\n1、3年以上物流运营经验，精通 S&OP、APS、MRP 与产销协同；\n2、熟练使用 SAP 与 ERP 进行库存管理与履约优化；\n3、沟通协调与人际交往能力强。',
    },
    {
      id: 'nt-4', company: 'LogiD', title: '高级供应链运营专家',
      jd: '任职要求：\n1、熟悉 S&OP、APS、SAP 及仓储物流管理；\n2、具备并购尽职调查、风控与合规配合经验；\n3、沟通协调能力强，责任心强。',
    },
    {
      id: 'nt-5', company: 'PharmE', title: '临床试验项目经理 CPM',
      jd: '任职要求：\n1、熟悉 GCP、EDC、CTMS 临床试验全流程管理；\n2、熟练使用 SAP，具备较强的沟通协调能力。',
    },
    {
      id: 'nt-6', company: 'PharmE', title: '临床监查与药政注册专员',
      jd: '任职要求：\n1、熟悉 GCP、NMPA 注册申报及临床试验管理；\n2、熟练使用 PharmOnlyTool123 进行单公司内部录入（仅 PharmE 独有）。',
    },
  ]

  const res = analyzeMarketCorpus({ opportunities: nonTechCorpus, scope: 'all', locale: 'zh' })
  const labels = res.topSkills.map(s => s.label)
  const skillCategories = new Set(res.topSkills.map(s => s.category).filter(Boolean))

  assert.equal(skillCategories.has('engineering'), false, '风控/合规 must NOT classify non-tech jobs into engineering domain')
  assert.ok(skillCategories.has('finance_legal'), '风控/合规/法务 must map to finance_legal domain')
  assert.ok(labels.includes('并购尽职调查'), '并购尽职调查 must NOT lose leading 并')
  assert.equal(labels.includes('购尽职调查'), false)
  assert.equal(labels.includes('沟通协调'), false)
  assert.equal(labels.includes('办公'), false)
  assert.equal(labels.includes('责任心强'), false)
  assert.equal(labels.some(l => l.includes('年以上')), false)
  assert.equal(labels.includes('PharmOnlyTool123'), false, 'jdCount>=6 cross-company >=2 gate must drop single-company dynamic term')
  assert.ok(labels.includes('S&OP') || labels.includes('SAP') || labels.includes('GCP'))

  const clusterIds = new Set(res.roleClusters.map(c => c.id))
  assert.ok(clusterIds.has('supply_chain'), 'supply_chain role cluster must match S&OP/供应链 roles')
  assert.ok(clusterIds.has('medical_pharma'), 'medical_pharma role cluster must match 临床试验 CPM roles')
})

test('readyIds >100 stay uncapped (137 === 137) and targetCities updates cities without changing patrol fingerprint', async () => {
  const { buildPatrolSearchProfile } = await import('../src/job-triage.mjs')
  const { createHash } = await import('node:crypto')
  const { segmentTextForRubric } = await import('../src/triage-rubric.mjs')

  const resumeText = '- 主导多集群 Kubernetes GPU 调度器设计与落地，提升 2400+ 张卡利用率至 69%，支撑在线推理服务'
  const snapshotHash = createHash('sha256')
    .update(segmentTextForRubric(resumeText, 'R').numberedText)
    .digest('hex')
    .slice(0, 12)
  const jdText = '负责分布式推理与 GPU 集群 Kubernetes 调度系统研发，要求 3 年以上大规模集群稳定性工程经验。'
  const jobs137 = Array.from({ length: 137 }, (_, idx) => ({
    id: `ready-${idx + 1}`,
    company: idx % 2 === 0 ? 'AcornAI' : 'BirchCloud',
    title: 'AI Infra 资深工程师',
    location: idx % 3 === 0 ? '上海' : (idx % 3 === 1 ? '北京' : '杭州'),
    jd: jdText,
    firstSeenAt: '2026-11-01T00:00:00Z',
    verifiedAt: '2026-12-03T00:00:00Z',
    match: {
      zone: 'rubric_v2',
      tier: idx < 70 ? 'top' : 'good',
      evaluatedAt: '2026-12-03T06:00:00Z',
      rubric: { D: 3, E: 2, L: 2, incomplete: false, snapshotHash, resumeId: 'res-1', jdEvidence: [], resumeEvidence: [] },
    },
  }))

  const baseProfile = buildPatrolSearchProfile({
    resumeText,
    goal: '上海 / 北京的 AI 基础设施资深工程师',
    searchTerms: ['AI Infra'],
    targetCities: [],
  })
  const expandedProfile = buildPatrolSearchProfile({
    resumeText,
    goal: '上海 / 北京的 AI 基础设施资深工程师',
    searchTerms: ['AI Infra'],
    targetCities: ['杭州'],
  })
  assert.equal(expandedProfile.fingerprint, baseProfile.fingerprint, 'Adding targetCities must NOT invalidate patrol fingerprint or wipe cached LLM verdicts')
  assert.ok(expandedProfile.targetCities.includes('hangzhou') || expandedProfile.targetCities.includes('杭州'))

  const res = analyzeMarketCorpus({
    opportunities: jobs137,
    resumeText,
    goal: '上海 / 北京的 AI 基础设施资深工程师',
    searchTerms: ['AI Infra'],
    targetCities: ['杭州'],
    scope: 'target',
    locale: 'zh',
    nowMs: Date.parse('2026-12-04T00:00:00Z'),
    basisResume: { id: 'res-1', title: '基础简历' },
  })
  assert.equal(res.v3.pulse.readyCount, 137)
  assert.equal(res.v3.pulse.readyTopCount, 70)
  assert.equal(res.v3.pulse.readyGoodCount, 67)
  assert.equal(res.v3.pulse.readyIds.length, 137, 'readyIds must NOT be truncated at 100')
  assert.equal(res.v3.nextAction.kind, 'ready_to_apply')
  assert.equal(res.v3.nextAction.readyCount, 137)
  assert.equal(res.v3.nextAction.jobIds.length, 137)
  assert.equal(res.v3.skillBars.items.find(s => s.id === 'kubernetes')?.jobIds.length, 137, 'skillBars jobIds must NOT be truncated at 100')

  const hzCity = res.v3.cityFit.items.find(c => c.id === 'hangzhou')
  assert.equal(hzCity?.isTarget, true)
  assert.equal(hzCity?.addedViaTargetCities, true)
})

test('Round 1 review regressions:九龙坡/九龙湖 separation, New Territories HK parity, outsideTargetCountry recovery, and atomic targetCityAdd/Remove', async () => {
  const { buildPatrolSearchProfile, resolveCachedJobMatch } = await import('../src/job-triage.mjs')
  const { applyTargetCitiesConfigPatch } = await import('../src/jobs-deck.mjs')

  const jlCorpus = [
    { id: 'cq-1', company: 'ChongCo', title: 'Rust 工程师', location: '重庆市九龙坡区', jd: 'Rust 后端研发，熟悉 Kubernetes。' },
    { id: 'hk-1', company: 'HarborAI', title: 'ML Infra', location: 'New Territories', jd: 'Distributed training on Kubernetes.' },
  ]
  const jlInsights = analyzeMarketCorpus({
    opportunities: jlCorpus,
    goal: '香港 ML Infra',
    searchTerms: ['Kubernetes'],
    scope: 'all',
    locale: 'zh',
  })
  const hkCity = jlInsights.v3.cityFit.items.find(c => c.id === 'hongkong')
  const cqCity = jlInsights.v3.cityFit.items.find(c => c.id === 'chongqing')
  assert.equal(hkCity?.openNow, 1, '重庆市九龙坡区 must NOT be counted as Hong Kong')
  assert.equal(cqCity?.openNow, 1)

  const hkProfile = buildPatrolSearchProfile({
    resumeText: '- 5 年 Kubernetes 分布式系统研发经验',
    goal: 'ML Infra',
    searchTerms: ['Kubernetes'],
    targetCities: ['香港'],
  })
  const cqMatch = resolveCachedJobMatch(null, jlCorpus[0], hkProfile, 'zh')
  assert.doesNotMatch(cqMatch.match?.reason || '', /香港/, '重庆市九龙坡区 must not match HK target')
  const ntMatch = resolveCachedJobMatch(null, jlCorpus[1], hkProfile, 'zh')
  assert.match((ntMatch.match?.factSignals || []).map(f => f.detail).join(' '), /香港/, 'New Territories must match HK target in job-triage')

  // Round 2 boundary: English HK aliases in goal ("Shanghai / Kowloon ML Infra") & hyphenated location ("Kowloon-East, China")
  const kowloonGoalInsights = analyzeMarketCorpus({
    opportunities: [{ id: 'hk-2', company: 'HarborAI', title: 'ML Infra', location: 'Hong Kong', jd: 'Distributed training on Kubernetes.' }],
    goal: 'Shanghai / Kowloon ML Infra',
    searchTerms: ['Kubernetes'],
    scope: 'target',
    locale: 'zh',
  })
  assert.equal(kowloonGoalInsights.v3.cityFit.items.find(c => c.id === 'hongkong')?.isTarget, true)
  const kowloonEastCached = resolveCachedJobMatch(null, {
    id: 'hk-east', company: 'HarborAI', title: 'ML Infra', location: 'Kowloon-East, China', jd: 'Kubernetes distributed systems.',
  }, buildPatrolSearchProfile({
    resumeText: '- 5 年 Kubernetes 研发经验',
    goal: '美国 / 上海 ML Infra',
    searchTerms: ['Kubernetes'],
    targetCities: ['香港'],
  }), 'zh')
  assert.doesNotMatch(kowloonEastCached.match?.caution || '', /目标国家以外/, 'Hyphenated Kowloon-East must match target HK')

  // Cached outsideTargetCountry stretch downgrade restores to top once Hangzhou is added via targetCities
  const hzJob = {
    id: 'hz-restore-1',
    company: 'CloudHz',
    title: 'AI Infra 资深工程师',
    location: '杭州',
    jd: '负责多集群 Kubernetes GPU 调度系统研发。',
  }
  const usShProfile = buildPatrolSearchProfile({
    resumeText: '- 5 年 Kubernetes GPU 调度系统研发',
    goal: '美国 / 上海 AI Infra 资深工程师',
    searchTerms: ['AI Infra'],
    targetCities: [],
  })
  const usShHzProfile = buildPatrolSearchProfile({
    resumeText: '- 5 年 Kubernetes GPU 调度系统研发',
    goal: '美国 / 上海 AI Infra 资深工程师',
    searchTerms: ['AI Infra'],
    targetCities: ['杭州'],
  })
  const staleCached = {
    opportunityId: 'hz-restore-1',
    mode: 'llm',
    protocolVersion: 'rubric_v2',
    tier: 'stretch',
    reason: '官网所列地点在目标国家以外',
    caution: '官网所列地点在目标国家以外',
    fingerprint: usShProfile.fingerprint,
    rubric: { version: 'rubric_v2', D: 3, E: 3, L: 2, incomplete: false, jdEvidence: [], resumeEvidence: [] },
  }
  const beforeRestore = resolveCachedJobMatch(staleCached, hzJob, usShProfile, 'zh')
  assert.equal(beforeRestore.match.tier, 'stretch')
  const afterRestore = resolveCachedJobMatch(staleCached, hzJob, usShHzProfile, 'zh')
  assert.equal(afterRestore.match.tier, 'top', 'Adding Hangzhou must lift outsideTargetCountry downgrade')
  assert.doesNotMatch(afterRestore.match.caution || '', /目标国家以外/)
  assert.doesNotMatch(afterRestore.match.reason || '', /目标国家以外/)

  // Atomic targetCityAdd/targetCityRemove against serialized server state preserves concurrent additions
  let serverCities = []
  serverCities = applyTargetCitiesConfigPatch(serverCities, { targetCityAdd: '杭州' })
  serverCities = applyTargetCitiesConfigPatch(serverCities, { targetCityAdd: '深圳' })
  assert.deepEqual(serverCities, ['杭州', '深圳'])
  serverCities = applyTargetCitiesConfigPatch(serverCities, { targetCityRemove: '杭州' })
  assert.deepEqual(serverCities, ['深圳'])
})

test('unusedLines excludes education, GPA, scholarships, and award segments', async () => {
  const { createHash } = await import('node:crypto')
  const { segmentTextForRubric } = await import('../src/triage-rubric.mjs')
  const resumeText = [
    '# 林予安',
    '## 工作经历',
    '- 主导千卡级 GPU 调度系统设计与混部治理，提升集群利用率至 69%。',
    '- 负责日常周报汇总与团队行政排班协调工作。',
    '## 教育背景',
    '- 清华大学 计算机科学与技术 本科 (2016.09 - 2020.06)',
    '- GPA 3.74 / 4.0（前 12%），一等奖学金，ACM-ICPC 区域赛银牌。',
  ].join('\n')
  const segs = segmentTextForRubric(resumeText, 'R')
  const snapshotHash = createHash('sha256').update(segs.numberedText).digest('hex').slice(0, 12)
  const citedSeg = segs.segments.find(s => s.text.includes('千卡级 GPU'))
  const jobs = Array.from({ length: 6 }, (_, i) => ({
    id: `eduj-${i + 1}`,
    company: `Co${i + 1}`,
    title: 'AI Infra 工程师',
    location: '上海',
    jd: '负责千卡级 GPU 调度与 Kubernetes 基础设施建设。',
    match: {
      zone: 'rubric_v2',
      tier: 'top',
      evaluatedAt: '2026-12-04T00:00:00Z',
      rubric: {
        D: 3, E: 3, L: 2, incomplete: false, snapshotHash, resumeId: 'r-edu',
        jdEvidence: [], resumeEvidence: citedSeg ? [{ id: citedSeg.id, text: citedSeg.text }] : [],
      },
    },
  }))
  const res = analyzeMarketCorpus({
    opportunities: jobs,
    resumeText,
    goal: '上海 AI Infra',
    searchTerms: ['GPU调度'],
    scope: 'all',
    locale: 'zh',
    basisResume: { id: 'r-edu', title: '基础简历' },
  })
  const unusedTexts = res.v3.resumeHighlights.unusedLines.map(l => l.text)
  assert.equal(unusedTexts.some(t => /GPA|奖学金|ACM|清华|本科/.test(t)), false, `Education/GPA/award must NOT appear in unusedLines: ${unusedTexts.join(' | ')}`)
  assert.equal(unusedTexts.some(t => t.includes('日常周报')), true, 'Uncited work bullet still appears in unusedLines')
})

test('scope target filters Band 1 metrics by targetCities while keeping off-target cities in Band 3 cityFit', async () => {
  const { createHash } = await import('node:crypto')
  const { segmentTextForRubric } = await import('../src/triage-rubric.mjs')
  const resumeText = '- 主导大规模 Kubernetes GPU 调度器研发，提升在线推理与异构算力调度效率。'
  const snapshotHash = createHash('sha256')
    .update(segmentTextForRubric(resumeText, 'R').numberedText)
    .digest('hex')
    .slice(0, 12)
  const jdText = '负责分布式推理框架、Kubernetes GPU 集群调度与 Go 服务研发，3 年以上基础设施经验。'
  const makeEvaluatedJob = (id, location, tier = 'top') => ({
    id,
    company: `Co-${id}`,
    title: 'AI Infra 资深工程师',
    location,
    jd: jdText,
    firstSeenAt: '2026-11-20T00:00:00Z',
    verifiedAt: '2026-12-03T00:00:00Z',
    match: {
      zone: 'rubric_v2',
      tier,
      evaluatedAt: '2026-12-03T06:00:00Z',
      rubric: { D: 3, E: 2, L: 2, incomplete: false, snapshotHash, resumeId: 'r-city', jdEvidence: [], resumeEvidence: [] },
    },
  })

  const corpus = [
    ...Array.from({ length: 4 }, (_, i) => makeEvaluatedJob(`sh-${i}`, '上海', 'top')),
    makeEvaluatedJob('bj-hz-1', '北京 / 杭州', 'good'),
    ...Array.from({ length: 3 }, (_, i) => makeEvaluatedJob(`hz-only-${i}`, '杭州', 'top')),
    makeEvaluatedJob('sz-only-1', '深圳', 'good'),
  ]

  const before = analyzeMarketCorpus({
    opportunities: corpus,
    resumeText,
    goal: '上海 / 北京 AI 基础设施资深工程师',
    searchTerms: ['AI Infra'],
    targetCities: [],
    scope: 'target',
    locale: 'zh',
    nowMs: Date.parse('2026-12-04T00:00:00Z'),
    basisResume: { id: 'r-city', title: '基础简历' },
  })
  assert.equal(before.activeCount, 5, 'Before adding 杭州: only 上海 + 北京/杭州 count inside target scope')
  assert.equal(before.v3.blockerBreakdown.readyCount, 5)
  const hzBefore = before.v3.cityFit.items.find(c => c.id === 'hangzhou')
  assert.equal(hzBefore?.fitCount, 4, 'Band 3 still discovers all 4 杭州 fit jobs (3 hz-only + 1 bj-hz)')
  assert.equal(hzBefore?.isTarget, false)
  assert.equal(before.v3.cityFit.offTargetHighlight?.id, 'hangzhou')

  const after = analyzeMarketCorpus({
    opportunities: corpus,
    resumeText,
    goal: '上海 / 北京 AI 基础设施资深工程师',
    searchTerms: ['AI Infra'],
    targetCities: ['杭州'],
    scope: 'target',
    locale: 'zh',
    nowMs: Date.parse('2026-12-04T00:00:00Z'),
    basisResume: { id: 'r-city', title: '基础简历' },
  })
  assert.equal(after.activeCount, 8, 'Adding 杭州 unlocks the 3 杭州-only roles into target scope (5 -> 8)')
  assert.equal(after.v3.blockerBreakdown.readyCount, 8)
  const hzAfter = after.v3.cityFit.items.find(c => c.id === 'hangzhou')
  assert.equal(hzAfter?.fitCount, 4)
  assert.equal(hzAfter?.isTarget, true)
  assert.equal(hzAfter?.addedViaTargetCities, true)
})

test('OR-language clause (Python/C++/Rust 等至少一种) never emits false C++ missing_proof or red quadrant gap when Go/Python are proved', async () => {
  const resumeText = [
    '- 主导高并发 Go / Golang 微服务与 Kubernetes 调度平台研发，支持多租户隔离与云原生可观测性。',
    '- 使用 Python 开发自动化评测与数据处理链路，保障大规模线上稳定性。',
  ].join('\n')
  const snapshotHash = createHash('sha256')
    .update(segmentTextForRubric(resumeText, 'R').numberedText)
    .digest('hex')
    .slice(0, 12)
  const orClause = '1. 计算机、人工智能相关专业硕士及以上学历，精通 Python/C++/Rust 等至少一种编程语言，具备扎实的系统架构设计能力。'
  const jdBody = [
    orClause,
    '2. 熟悉 Kubernetes 容器编排、分布式系统与高并发架构优化。',
    '3. 具备多智能体评测体系建设经验者优先。',
  ].join('\n')
  const jobs = ['AlphaCo', 'BetaCo', 'GammaCo', 'DeltaCo'].flatMap((company, ci) =>
    [0, 1].map(idx => ({
      id: `or-lang-${ci}-${idx}`,
      company,
      title: 'AI Infra 资深研发工程师',
      location: '上海',
      jd: jdBody,
      firstSeenAt: `2026-12-0${ci + 1}T02:00:00Z`,
      verifiedAt: '2026-12-04T00:00:00Z',
      match: {
        zone: 'rubric_v2',
        tier: 'good',
        evaluatedAt: '2026-12-04T06:00:00Z',
        rubric: {
          D: 3,
          E: 1,
          L: 2,
          incomplete: false,
          snapshotHash,
          resumeId: 'r-or',
          jdEvidence: [{ id: 'J1', text: orClause }],
          resumeEvidence: [],
        },
      },
    })),
  )

  const res = analyzeMarketCorpus({
    opportunities: jobs,
    resumeText,
    goal: 'AI Infra 资深工程师',
    searchTerms: ['AI Infra'],
    targetCities: ['上海'],
    scope: 'target',
    locale: 'zh',
    nowMs: Date.parse('2026-12-04T12:00:00Z'),
    basisResume: { id: 'r-or', title: '基础简历' },
  })

  assert.equal(
    res.v3.blockerBreakdown.recurringMissingProofs.some(q => q.skillId === 'cpp' || q.skillId === 'rust' || q.text.includes('Python/C++/Rust')),
    false,
    'Satisfied Python/C++/Rust OR clause must never surface as top recurring missing proof',
  )
  assert.notEqual(res.v3.nextAction.quoteKey, 'skill:cpp')
  const cppQuadrant = res.v3.skillQuadrant.items.find(s => s.id === 'cpp')
  if (cppQuadrant) {
    assert.equal(cppQuadrant.coverage, 'covered')
    assert.equal(cppQuadrant.isOrGroup, true)
  }
  assert.ok(Array.isArray(res.v3.trendSeries) && res.v3.trendSeries.length >= 2)
  assert.ok(res.companyTrackMatrix.cells.flat().some(c => typeof c.new7d === 'number'))
})

test('normalizeSearchIntent and ProfileStore strip redundant leading cities from existing v2 profiles', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'niuma-stale-goal-'))
  try {
    const store = new ProfileStore({ dir, defaultConfig: { goal: '', searchTerms: [], targetCities: [] } })
    await store.init()
    await store.transact(view => {
      view.config.goal = '上海 / 北京 / 远程的 AI 基础设施与 Agent 平台资深工程师'
      view.intent = {
        version: 1,
        roleSummary: '上海 / 北京 / 远程的 AI 基础设施与 Agent 平台资深工程师',
        searchTerms: ['AI Infra', 'Agent'],
        includeCities: ['上海', '北京', '杭州'],
        excludeCities: [],
        remotePolicy: 'allowed',
        workModes: ['remote'],
        targetSeniority: null,
        migrationPendingReview: false,
        migrationNotes: [],
      }
    })
    const snap = await store.snapshot({ withJds: false })
    assert.equal(snap.intent.roleSummary, 'AI 基础设施与 Agent 平台资深工程师')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('analyzeMarketCorpus derives companyTrackMatrix from real job titles and AI hotTrends across any industry', () => {
  const bioJobs = [
    {
      id: 'b1', company: 'Novamed', sourceId: 'board:novamed', title: '资深临床监查员 CRA', location: '上海',
      jd: '负责肿瘤三期临床试验中心监查、熟悉 ICH-GCP 法规与 EDC 系统，协调研究者会议。',
      firstSeenAt: '2026-11-21T08:00:00.000Z',
    },
    {
      id: 'b2', company: 'MedCore', sourceId: 'board:medcore', title: '高级临床监查员 CRA（上海）', location: '上海',
      jd: '负责多中心 III 期肿瘤试验监查与受试者入组管理，熟练使用 EDC 与 CTMS，严格执行 GCP。',
      firstSeenAt: '2026-11-21T09:00:00.000Z',
    },
    {
      id: 'b3', company: 'Novamed', sourceId: 'board:novamed', title: '药物警戒专员', location: '北京',
      jd: '负责 SAE 不良事件个例报告审核、E2B 递交与定期安全性更新报告撰写，熟悉 Ich-GCP 与 MedDRA 编码。',
      firstSeenAt: '2026-11-20T08:00:00.000Z',
    },
    {
      id: 'b4', company: 'MedCore', sourceId: 'board:medcore', title: '资深药物警戒经理', location: '北京',
      jd: '主导上市前临床试验安全信号检测与 MedDRA 医学编码复核，撰写 RMP 风险管理计划。',
      firstSeenAt: '2026-11-19T08:00:00.000Z',
    },
    {
      id: 'b5', company: 'Novamed', sourceId: 'board:novamed', title: '注册申报高级经理', location: '上海',
      jd: '负责 IND/NDA 药品注册资料撰写与 CDE 沟通审评，熟悉药政法规与 eCTD 递交。',
      firstSeenAt: '2026-11-18T08:00:00.000Z',
    },
    {
      id: 'b6', company: 'MedCore', sourceId: 'board:medcore', title: '药品注册申报主管', location: '北京',
      jd: '负责创新药 IND 注册申报及发补答复，熟练掌握 eCTD 与国际多中心申报标准。',
      firstSeenAt: '2026-11-17T08:00:00.000Z',
    },
  ]

  // 1. Without AI report: derives statistical title tracks directly from Bio/Pharma titles
  const statRes = analyzeMarketCorpus({
    opportunities: bioJobs,
    allRawOpportunities: bioJobs,
    resumeText: '5年肿瘤 III 期临床监查经验，熟练使用 EDC 系统与 ICH-GCP 标准。',
    scope: 'all',
    locale: 'zh',
    nowMs: Date.parse('2026-11-22T10:00:00.000Z'),
  })
  assert.equal(statRes.companyTrackMatrix.source, 'title_cluster')
  const trackLabels = statRes.companyTrackMatrix.tracks.map(t => t.label)
  assert.ok(trackLabels.some(l => l.includes('药物警戒') || l.includes('临床监查') || l.includes('注册申报')), `Expected domain-derived tracks, got ${JSON.stringify(trackLabels)}`)
  assert.equal(trackLabels.some(l => /Agent|K8s|Kubernetes|后端|推理/i.test(l)), false, 'Non-tech tracks must never inherit tech buzzwords')

  // 2. With AI report: Heatmap tracks switch to AI-discovered hotTrends counted against real corpus + aiRole tags quadrant
  const aiRes = analyzeMarketCorpus({
    opportunities: bioJobs,
    allRawOpportunities: bioJobs,
    resumeText: '5年肿瘤 III 期临床监查经验，熟练使用 EDC 系统与 ICH-GCP 标准。',
    scope: 'all',
    locale: 'zh',
    nowMs: Date.parse('2026-11-22T10:00:00.000Z'),
    aiReport: {
      hotTrends: [
        { title: '肿瘤临床监查', heat: 'surging', signal: '多中心 III 期项目密集推进', skills: ['EDC', 'CTMS', 'GCP'] },
        { title: '药物安全警戒', heat: 'hot', signal: 'MedDRA 医学编码成关键分工', skills: ['MedDRA', 'E2B', 'SAE'] },
        { title: 'IND/NDA 药政申报', heat: 'hot', signal: 'eCTD 国际申报提速', skills: ['eCTD', 'IND', 'NDA'] },
      ],
      requirementProfile: {
        baseline: ['ICH-GCP', 'EDC'],
        differentiators: ['MedDRA'],
        emerging: ['eCTD'],
      },
      personalAlignment: { gaps: [] },
    },
  })
  assert.equal(aiRes.companyTrackMatrix.source, 'ai')
  assert.deepEqual(
    aiRes.companyTrackMatrix.tracks.map(t => t.label),
    ['肿瘤临床监查', '药物安全警戒', 'IND/NDA 药政申报'],
  )
  assert.ok(aiRes.companyTrackMatrix.maxCell >= 1)
  // Verify Grok #1: b3 (药物警戒专员 mentioning GCP) must belong strictly to 药物安全警戒, NEVER pollute 肿瘤临床监查
  const tumorColIdx = aiRes.companyTrackMatrix.tracks.findIndex(t => t.label === '肿瘤临床监查')
  const tumorJobsAll = aiRes.companyTrackMatrix.cells.flatMap(row => row[tumorColIdx]?.jobIds || [])
  assert.equal(tumorJobsAll.includes('b3'), false, 'b3 (药物警戒专员) must not be misassigned to 肿瘤临床监查 via single GCP keyword')

  const ectdBubble = aiRes.v3.skillQuadrant.items.find(s => String(s.label).toLowerCase().includes('ectd'))
  assert.equal(ectdBubble?.aiRole, 'emerging')
  assert.ok((ectdBubble?.count ?? 0) >= 2, 'AI seed capability counts real matching JDs strictly')
})

test('Round 1 review fixes: mandatory lang gap, Remote Sensing intact, real-estate non-tech matrix, wrapped report & grant isolation', async () => {
  const { unwrapMarketReport } = await import('../src/market-insights.mjs')
  const { normalizeSearchIntent, applyIntentPatch } = await import('../src/search-intent.mjs')
  const { createCareerHost } = await import('../src/host.mjs')
  const { ProfileStore } = await import('../src/profile-store.mjs')

  // 1. Mandatory 3y Rust must stay gap (not OR-satisfied) when candidate knows Go + Python
  const mandatoryRustJobs = Array.from({ length: 8 }, (_, i) => ({
    id: `rust-${i}`,
    company: i % 2 === 0 ? 'SystemsCo' : 'CoreCo',
    title: 'Senior Systems Engineer',
    location: 'Shanghai',
    jd: 'Requirements: 3+ years of production Rust systems programming and Distributed Systems architecture.',
    firstSeenAt: '2026-11-20T08:00:00.000Z',
    verifiedAt: '2026-11-21T08:00:00.000Z',
    match: { zone: 'rubric_v2', tier: 'stretch', rubric: { D: 3, E: 1, L: 2, jdEvidence: [{ id: 'J1', text: '3+ years of production Rust' }] } },
  }))
  const mandRes = analyzeMarketCorpus({
    opportunities: mandatoryRustJobs,
    allRawOpportunities: mandatoryRustJobs,
    resumeText: '6 years Go and Python distributed systems backend engineering.',
    scope: 'all',
    locale: 'en',
  })
  const rustQ = mandRes.v3.skillQuadrant.items.find(s => s.id === 'rust')
  assert.equal(rustQ?.coverage, 'gap', 'Mandatory Rust requirement must remain gap when no OR clause exists')
  assert.equal(rustQ?.isOrGroup, false)
  assert.equal(rustQ?.missingProofJobCount, 8, 'Mandatory Rust requirement must preserve all 8 missingProof jobs even with Go+Python resume')

  // 1b. Mixed 4 mandatory Rust + 4 Python/Rust OR with Python-only resume must stay gap with missingProofJobCount=4
  const mixedRustJobs = [
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `mix-mand-${i}`,
      company: i % 2 === 0 ? 'SysA' : 'SysB',
      title: 'Systems Engineer',
      location: 'Shanghai',
      jd: 'Requirements: 3+ years of production Rust systems engineering.',
      firstSeenAt: '2026-11-20T08:00:00.000Z',
      match: { zone: 'rubric_v2', tier: 'stretch', rubric: { D: 3, E: 1, L: 2, jdEvidence: [{ id: 'J1', text: '3+ years of production Rust systems engineering' }] } },
    })),
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `mix-or-${i}`,
      company: i % 2 === 0 ? 'SysA' : 'SysB',
      title: 'Platform Engineer',
      location: 'Shanghai',
      jd: '要求：精通 Python / Rust 至少一种编程语言。',
      firstSeenAt: '2026-11-20T08:00:00.000Z',
      match: { zone: 'rubric_v2', tier: 'stretch', rubric: { D: 3, E: 1, L: 2, jdEvidence: [{ id: 'J1', text: '精通 Python / Rust 至少一种编程语言' }] } },
    })),
  ]
  const mixRes = analyzeMarketCorpus({
    opportunities: mixedRustJobs,
    allRawOpportunities: mixedRustJobs,
    resumeText: '5 years Python backend systems.',
    scope: 'all',
    locale: 'en',
  })
  const mixRustQ = mixRes.v3.skillQuadrant.items.find(s => s.id === 'rust')
  assert.equal(mixRustQ?.coverage, 'gap', 'Mixed mandatory+OR Rust cohort must stay gap when mandatory jobs exist')
  assert.equal(mixRustQ?.missingProofJobCount, 4, 'Only the 4 mandatory Rust jobs count toward missingProofJobCount')

  // 2. "精通 Python/Rust 至少一种编程语言" must never leak dyn:一种编程语言 as top missing_proof
  const orPyRustJobs = Array.from({ length: 8 }, (_, i) => ({
    id: `orpr-${i}`,
    company: i % 2 === 0 ? 'CloudA' : 'CloudB',
    title: 'Senior Platform Engineer',
    location: '北京',
    jd: '要求：精通 Python/Rust 至少一种编程语言，具备 Kubernetes 分布式系统架构设计经验。',
    firstSeenAt: '2026-11-20T08:00:00.000Z',
    verifiedAt: '2026-11-21T08:00:00.000Z',
    match: { zone: 'rubric_v2', tier: 'stretch', rubric: { D: 3, E: 1, L: 2, jdEvidence: [{ id: 'J1', text: '精通 Python/Rust 至少一种编程语言' }] } },
  }))
  const orRes = analyzeMarketCorpus({
    opportunities: orPyRustJobs,
    allRawOpportunities: orPyRustJobs,
    resumeText: '5 年 Python 服务端研发经验。',
    scope: 'all',
    locale: 'zh',
  })
  assert.equal(orRes.v3.blockerBreakdown.recurringMissingProofs.some(q => q.text.includes('一种编程语言')), false, 'Generic phrase 一种编程语言 must not become top gap')

  // 3. Real Estate Agent & Market Research Analyst (4 jobs) must NOT invent software tracks
  const reJobs = [
    { id: 're1', company: 'PropCo', title: 'Real Estate Agent', jd: 'Residential property leasing and client advisory across districts.', location: 'HK' },
    { id: 're2', company: 'HomesCo', title: 'Real Estate Agent', jd: 'Commercial real estate brokerage and lease negotiation.', location: 'HK' },
    { id: 're3', company: 'PropCo', title: 'Market Research Analyst', jd: 'Property valuation research reports and quarterly yield analysis.', location: 'HK' },
    { id: 're4', company: 'HomesCo', title: 'Market Research Analyst', jd: 'Macro housing demand research and cap-rate modeling.', location: 'HK' },
  ]
  const reRes = analyzeMarketCorpus({ opportunities: reJobs, allRawOpportunities: reJobs, scope: 'all', locale: 'en' })
  assert.equal(reRes.companyTrackMatrix.source, 'title_cluster', 'Real-estate 4-job corpus must derive dynamic title tracks instead of fallback software buckets')
  const reLabels = reRes.companyTrackMatrix.tracks.map(t => t.label)
  assert.ok(reLabels.includes('Real Estate Agent') && reLabels.includes('Market Research'), `Expected Real Estate Agent & Market Research tracks, got ${JSON.stringify(reLabels)}`)
  assert.equal(reRes.companyTrackMatrix.tracks.some(t => /Agent & AI|LLM Algorithms|Full-Stack/i.test(t.label)), false, 'Non-tech roles must never be labeled as AI/LLM/Full-Stack software tracks')

  // 4. "Remote Sensing Scientist" with HK + remotePolicy unset keeps "Remote Sensing Scientist" intact
  const normRS = normalizeSearchIntent({
    roleSummary: 'Remote Sensing Scientist',
    includeCities: ['香港'],
    remotePolicy: 'unset',
  })
  assert.equal(normRS.roleSummary, 'Remote Sensing Scientist')
  const patchedRS = applyIntentPatch(null, { goal: 'Remote Sensing Scientist', targetCities: ['香港'] })
  assert.equal(patchedRS.roleSummary, 'Remote Sensing Scientist')

  // 5. unwrapMarketReport unwraps saved { generatedAt, report } cleanly AND host honors narrowed grants
  const unwrapped = unwrapMarketReport({ generatedAt: '2026-12-04T10:00:00Z', report: { headline: 'Wrapped headline', hotTrends: [] } })
  assert.equal(unwrapped?.headline, 'Wrapped headline')
  assert.equal(unwrapped?.generatedAt, '2026-12-04T10:00:00Z')

  const { mkdir, mkdtemp, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'niuma-grant-unwrap-'))
  const brokerDir = join(dir, 'career-broker')
  await mkdir(brokerDir, { recursive: true })
  await writeFile(join(brokerDir, 'career.json'), JSON.stringify({
    schemaVersion: 1,
    mode: 'observe',
    sources: [{ id: 'dsh:sessions', label: 'Sessions', projects: ['workspace:ws-a', 'workspace:ws-b'], authorizedAt: '2026-12-01T00:00:00Z' }],
    preferences: { goal: 'AI Systems' },
    events: [],
    evidence: [{
      id: 'ev-ws-a',
      sourceId: 'dsh:sessions',
      projectId: 'ws-a-sess',
      title: 'SecretWS_A_Rust_Engine',
      text: 'Built production Rust engine.',
      status: 'approved',
      shareable: true,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    }],
    reflections: [],
    suggestions: [],
    resumes: [],
  }))
  const harness = createFetchHarness()
  let dispose
  try {
    await apply({
      profileContext: { dir },
      connection: harness.connection,
      sessionQuery: {
        listSessions: async () => [],
        readTitleSnapshots: async () => [],
        readSession: async () => { throw new Error('no session') },
      },
      get: key => (key === 'workspaceRegistry'
        ? {
            get: id => (id === 'ws-a' || id === 'ws-b' ? { id, name: id, sessionIds: [`${id}-sess`] } : null),
            listWorkspaces: () => [{ id: 'ws-a', name: 'WS-A' }, { id: 'ws-b', name: 'WS-B' }],
          }
        : undefined),
      on() {},
      emit() {},
      provide() {},
      effect(fn) { dispose = fn() },
    })
    const jobRes = await harness.call('POST', '/api/career-agent/action', {
      action: 'job-add',
      job: {
        company: 'Acme',
        title: 'Systems Engineer',
        location: 'Shanghai',
        jd: 'Requirements: 3+ years Rust systems engineering and distributed storage.',
      },
    })
    assert.equal(jobRes.status, 200, jobRes.raw)
    // Narrow grant from [workspace:ws-a, workspace:ws-b] -> [workspace:ws-b]
    const cfgRes = await harness.call('POST', '/api/career-agent/action', {
      action: 'session-scope',
      projects: ['workspace:ws-b'],
    })
    assert.equal(cfgRes.status, 200, cfgRes.raw)
    const stateRes = await harness.call('GET', '/api/career-agent/state')
    assert.equal(stateRes.status, 200)
    const stateAfterNarrow = stateRes.json
    const rustItem = stateAfterNarrow.marketRadar?.all?.v3?.skillQuadrant?.items?.find(s => s.id === 'rust')
    assert.notEqual(rustItem?.coverage, 'in_work_only', 'Narrowed workspace grant must exclude ws-a evidence from skillQuadrant')
    const leakedEv = stateAfterNarrow.evidence.find(e => e.title === 'SecretWS_A_Rust_Engine')
    assert.equal(leakedEv?.granted, false, 'Public evidence payload marks narrowed workspace note granted=false for client gating')
  } finally {
    await dispose?.()
    await rm(dir, { recursive: true, force: true })
  }
})

test('real-world regressions: strip city/dept noise from matrix, skip metadata in resumeHighlights, prioritize mandatory C++ quotes, and support single-skill AI hits', () => {
  const resumeText = [
    '- 主导千卡级 GPU 算力调度治理与多租户隔离研发，保障在线推理集群稳定。',
    '- 使用 Go 与 Python 构建分布式推理网关与自动化评测平台。',
  ].join('\n')
  const segs = segmentTextForRubric(resumeText, 'R')
  const snapshotHash = createHash('sha256').update(segs.numberedText).digest('hex').slice(0, 12)
  const r1Id = segs.segments[0]?.id || 'R1'

  const noisyCohort = [
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `bd-${i}`,
      company: '字节跳动',
      title: i < 2 ? '基础技术-Seed Model-Infra' : 'AI 推理平台资深工程师',
      location: '北京',
      jd: '1. 熟悉至少一门编程语言，包括但不限于 Go/Rust/C/C++/Python 等。\n2. 负责大规模 GPU 集群调度与多租户隔离系统研发。',
      firstSeenAt: '2026-11-24T08:00:00.000Z',
      match: {
        zone: 'rubric_v2', tier: 'top',
        rubric: {
          D: 3, E: 2, L: 3, snapshotHash, resumeId: 'r-real',
          jdEvidence: [
            { id: 'J1', text: '- 毕业要求：2027 届。' },
            { id: 'J2', text: '- 负责大规模 GPU 集群调度与多租户隔离系统研发。' },
          ],
          resumeEvidence: [{ id: r1Id, text: segs.segments[0]?.text || '' }],
        },
      },
    })),
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `tx-${i}`,
      company: '腾讯',
      title: i < 2 ? 'TEG-云原生研发工程师-杭州' : 'TEG-后台研发工程师-北京',
      location: i < 2 ? '杭州' : '北京',
      jd: '要求：必须精通 C++ 高性能网络编程，负责分布式微服务容器调度核心模块架构设计与线上高可用建设。',
      firstSeenAt: '2026-11-26T08:00:00.000Z',
      match: { zone: 'rubric_v2', tier: 'good', rubric: { D: 3, E: 1, L: 2, snapshotHash, resumeId: 'r-real', jdEvidence: [{ id: 'J1', text: '必须精通 C++ 高性能网络编程' }], resumeEvidence: [] } },
    })),
    ...Array.from({ length: 3 }, (_, i) => ({
      id: `mx-${i}`,
      company: 'MiniMax',
      title: '大模型推理引擎研发工程师',
      location: '上海',
      jd: '负责 vLLM / SGLang 推理引擎与 KV-Cache 调度优化。',
      firstSeenAt: '2026-11-28T08:00:00.000Z',
    })),
    ...Array.from({ length: 3 }, (_, i) => ({
      id: `mihoyo-${i}`,
      company: '米哈游',
      title: '游戏基础设施平台研发工程师',
      location: '上海',
      jd: '负责大规模容器集群与微服务治理平台建设，要求 Go 或 Rust。',
      firstSeenAt: '2026-11-29T08:00:00.000Z',
    })),
  ]

  // 1. Without AI report: must never emit 杭州/北京 city tracks or all-zero company rows
  const plainRes = analyzeMarketCorpus({
    opportunities: noisyCohort,
    allRawOpportunities: noisyCohort,
    resumeText,
    scope: 'all',
    locale: 'zh',
    nowMs: Date.parse('2026-12-05T10:00:00.000Z'),
    basisResume: { id: 'r-real', title: '基础简历' },
  })
  const plainTracks = plainRes.companyTrackMatrix.tracks.map(t => t.label)
  assert.equal(plainTracks.some(l => l.includes('杭州') || l.includes('北京') || l.includes('Seed Model')), false, `City/single-company dept must never pollute matrix: ${JSON.stringify(plainTracks)}`)
  for (let r = 0; r < plainRes.companyTrackMatrix.companies.length; r += 1) {
    const rowSum = plainRes.companyTrackMatrix.cells[r].reduce((s, c) => s + c.count, 0)
    assert.ok(rowSum > 0, `Matrix row ${plainRes.companyTrackMatrix.companies[r].company} must not be all zeros`)
  }
  assert.ok(plainRes.v3.trendSeries.some(pt => pt.dateKey === '2026-12-05' && pt.openCount === noisyCohort.length))

  // 2. Resume highlights skip '毕业要求：2027 届', strip leading '- ', and match GPU/调度 quote
  const topHighlight = plainRes.v3.resumeHighlights.topLines[0]
  assert.ok(topHighlight?.sampleJobs?.[0]?.jdQuote, 'Resume highlight should include matched JD quote')
  assert.equal(topHighlight.sampleJobs[0].jdQuote.includes('2027'), false, 'Must skip graduation-year metadata')
  assert.equal(topHighlight.sampleJobs[0].jdQuote.startsWith('- '), false, 'Must strip leading markdown hyphen')
  assert.equal(topHighlight.sampleJobs[0].jdQuote.includes('GPU'), true, 'Should select semantically overlapping GPU quote')

  // 3. C++ mixed OR+mandatory quotes: non-OR mandatory quote comes before Go/Rust/C/C++/Python OR quote
  const cppQ = plainRes.v3.skillQuadrant.items.find(s => s.id === 'cpp')
  assert.ok(cppQ)
  assert.equal(cppQ.orSatisfiedCount, 4)
  assert.equal(cppQ.sampleQuotes[0]?.quote.includes('必须精通 C++'), true, `Mandatory C++ quote should precede OR quote, got ${JSON.stringify(cppQ.sampleQuotes)}`)

  // 4. Single-skill-hit AI hotTrends should populate companyTrackMatrix cleanly when each JD matches 1 listed skill
  const aiRes = analyzeMarketCorpus({
    opportunities: noisyCohort,
    allRawOpportunities: noisyCohort,
    resumeText,
    scope: 'all',
    locale: 'zh',
    nowMs: Date.parse('2026-12-05T10:00:00.000Z'),
    basisResume: { id: 'r-real', title: '基础简历' },
    aiReport: {
      hotTrends: [
        { title: '算力调度与容器集群', heat: 'surging', signal: '调度与多租户隔离需求稳定', skills: ['GPU 集群调度', '容器调度', '微服务治理'] },
        { title: 'LLM 推理引擎加速', heat: 'hot', signal: 'vLLM/SGLang 与 KV-Cache 突出', skills: ['vLLM', 'SGLang', 'KV-Cache'] },
      ],
      requirementProfile: { baseline: ['Go'], differentiators: ['KV-Cache'], emerging: [] },
      personalAlignment: { gaps: [] },
    },
  })
  assert.equal(aiRes.companyTrackMatrix.source, 'ai', 'Single-skill-hit AI trends should cleanly drive heatmap')
  assert.equal(aiRes.companyTrackMatrix.companies.length >= 3, true)
})

test('AI trend matching normalizes CJK/ASCII spaces, matches Agent/Sandbox titles, and avoids Volcano Engine game_dev false positives', () => {
  const jobs = [
    { id: 'bd-1', company: '字节跳动', title: '编排调度高级研发工程师（ML Infra方向）-基础技术', location: '北京', jd: '负责千卡集群资源编排调度与异构算力利用率优化。', firstSeenAt: '2026-12-01T08:00:00.000Z' },
    { id: 'bd-2', company: '字节跳动', title: '大模型训练平台工程师-火山方舟', location: '北京', jd: '负责大模型训练平台架构与GPU集群调度稳定性建设。', firstSeenAt: '2026-12-01T08:00:00.000Z' },
    { id: 'bd-3', company: '字节跳动', title: '产品技术架构师-火山引擎', location: '北京', jd: '负责火山引擎公有云平台架构规划与企业客户落地。', firstSeenAt: '2026-12-01T08:00:00.000Z' },
    { id: 'bd-4', company: '字节跳动', title: 'Agent平台工程师-安全与风控', location: '北京', jd: '负责企业级Agent运行平台权限管控、容器隔离与稳定性建设。', firstSeenAt: '2026-12-01T08:00:00.000Z' },
    { id: 'bd-5', company: '字节跳动', title: 'AI系统架构师（Env Sandbox方向）', location: '北京', jd: '负责云端沙箱环境架构、MicroVM隔离与安全逃逸防护。', firstSeenAt: '2026-12-01T08:00:00.000Z' },
    { id: 'mx-1', company: 'MiniMax', title: '大模型推理引擎研发专家', location: '上海', jd: '负责vLLM推理框架、KV-Cache调度与Prefill/Decode分离性能优化。', firstSeenAt: '2026-12-01T08:00:00.000Z' },
    { id: 'mx-2', company: 'MiniMax', title: 'Agent沙箱内核安全工程师', location: '上海', jd: '负责Agent运行环境安全隔离、seccomp过滤与逃逸防护。', firstSeenAt: '2026-12-01T08:00:00.000Z' },
    { id: 'mt-1', company: '美团', title: 'Agent沙箱专家', location: '北京', jd: '负责Agent Sandbox生命周期管理、网络隔离与稳定性建设。', firstSeenAt: '2026-12-01T08:00:00.000Z' },
  ]
  const res = analyzeMarketCorpus({
    opportunities: jobs,
    allRawOpportunities: jobs,
    scope: 'all',
    locale: 'zh',
    nowMs: Date.parse('2026-12-05T10:00:00.000Z'),
    aiReport: {
      hotTrends: [
        { title: '异构算力与精细化调度', heat: 'hot', signal: '算力调度与AI基础设施78岗；强调硬件拓扑与资源效率。', skills: ['拓扑感知调度', '训推混部', '运筹优化'] },
        { title: '推理服务性能与成本协同', heat: 'hot', signal: '推理引擎与模型服务72岗；关注批处理与资源效率。', skills: ['推理调度', 'KV-Cache', 'Prefill/Decode分离'] },
        { title: 'Agent运行环境与安全隔离', heat: 'hot', signal: '美团招聘Agent沙箱专家；MiniMax强调内核隔离及逃逸防护。', skills: ['Agent Sandbox', 'MicroVM', 'seccomp'] },
      ],
    },
  })
  assert.equal(res.roleClusters.some(rc => rc.id === 'game_dev'), false, '火山引擎 / 推理引擎 must never match game_dev')
  assert.equal(res.companyTrackMatrix.source, 'ai')
  const t0 = res.companyTrackMatrix.tracks.find(t => t.label === '异构算力与精细化调度')
  const t1 = res.companyTrackMatrix.tracks.find(t => t.label === '推理服务性能与成本协同')
  const t2 = res.companyTrackMatrix.tracks.find(t => t.label === 'Agent运行环境与安全隔离')
  assert.equal(t0?.count >= 2, true, `Expected space-free 算力调度与AI基础设施 signal to match ML Infra & training platform jobs, got ${t0?.count}`)
  assert.equal(t1?.count >= 1, true, `Expected inference track to match, got ${t1?.count}`)
  assert.equal(t2?.count >= 4, true, `Expected Agent/Sandbox track to match Agent平台 + Env Sandbox + Agent沙箱 roles, got ${t2?.count}`)

  // History snapshots recorded without basisResume still match by intentKey when viewing with a resume
  const intentKey = res.intentKey
  const withHistory = analyzeMarketCorpus({
    opportunities: jobs,
    allRawOpportunities: jobs,
    scope: 'all',
    locale: 'zh',
    nowMs: Date.parse('2026-12-05T10:00:00.000Z'),
    basisResume: { id: 'resume-new-version', title: '基础简历' },
    history: [
      { methodVersion: 2, scope: 'all', dateKey: '2026-12-03', at: '2026-12-03T10:00:00.000Z', activeCount: 7, jdCount: 7, intentKey, definitionKey: 'other-resume-def', topSkills: [{ id: 'agent', pct: 30 }] },
      { methodVersion: 2, scope: 'all', dateKey: '2026-12-04', at: '2026-12-04T10:00:00.000Z', activeCount: 8, jdCount: 8, intentKey, definitionKey: 'other-resume-def', topSkills: [{ id: 'agent', pct: 35 }] },
    ],
  })
  assert.equal(withHistory.v3.trendMeta.openSnapshotCount >= 3, true, `Expected openSnapshotCount>=3 via intentKey parity, got ${withHistory.v3.trendMeta.openSnapshotCount}`)
})

test('domestic detail closure prober refreshes live jobs, verifies closures with canary guards, prevents keyword-miss false positives, and strips org suffixes from locations', async () => {
  // 1. Location normalization drops legacy "<city> · <BG/dept>" and province prefixes while keeping real cities
  assert.deepEqual([...normalizeJobLocation('济南市 · ACG').cityIds], ['city:济南'])
  assert.deepEqual([...normalizeJobLocation('深圳 · CSIG').cityIds], ['shenzhen'])
  assert.deepEqual([...normalizeJobLocation('杭州市 · 网易智企').cityIds], ['hangzhou'])
  assert.deepEqual([...normalizeJobLocation('上海 · 程序&技术类').cityIds], ['shanghai'])
  assert.deepEqual([...normalizeJobLocation('北京市，上海市 · 研发').cityIds], ['beijing', 'shanghai'])
  assert.deepEqual([...normalizeJobLocation('浙江·杭州市 内蒙古·乌兰察布市').cityIds], ['hangzhou', 'city:乌兰察布'])
  assert.deepEqual([...normalizeJobLocation('北京 · 上海').cityIds], ['beijing', 'shanghai'])

  // 2. Detail closure prober across Feishu, Tencent (canary-guarded E1005), Baidu, miHoYo, and failing Moka
  const jsonRes = (body, status = 200, extraHeaders = {}) => new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...extraHeaders },
  })
  const mockFetch = async url => {
    const u = String(url)
    if (u.includes('jobs.bytedance.com/api/v1/csrf/token')) return jsonRes({ code: 0, data: { token: 'tok-1' } })
    if (u.includes('/api/v1/job/posts/1001')) return jsonRes({ code: 0, data: { job_post_detail: { id: '1001' } } })
    if (u.includes('/api/v1/job/posts/1002')) return jsonRes({ code: 0, data: { job_post_detail: null } })
    if (u.includes('ByPostId?postId=2000')) return jsonRes({ Code: 200, Data: { PostId: '2000' } })
    if (u.includes('ByPostId?postId=2001')) return jsonRes({ Code: 500, Data: 'E1005' }, 500)
    if (u.includes('getPostDetail?postId=3001')) return jsonRes({ status: 'fail', message: '该职位已失效，请到职位列表页重新选择。' })
    if (u.includes('ats-portal/v1/job/info')) return jsonRes({ code: 1080001052, data: null, message: '当前职位不存在' })
    return new Response('err', { status: 503 })
  }
  const staleIso = '2026-11-10T00:00:00.000Z'
  const freshIso = '2026-12-05T08:00:00.000Z'
  const existing = [
    { id: 'feishu:bytedance:1001', sourceId: 'feishu:bytedance', provider: 'feishu', externalId: '1001', company: '字节跳动', title: 'AI Infra', verifiedAt: staleIso, firstSeenAt: staleIso },
    { id: 'feishu:bytedance:1002', sourceId: 'feishu:bytedance', provider: 'feishu', externalId: '1002', company: '字节跳动', title: 'Closed Role', verifiedAt: staleIso, firstSeenAt: staleIso },
    { id: 'feishu:bytedance:1003', sourceId: 'feishu:bytedance', provider: 'feishu', externalId: '1003', company: '字节跳动', title: 'Transient Error Role', verifiedAt: staleIso, firstSeenAt: staleIso },
    { id: 'tencent:social:2001', sourceId: 'tencent:social', provider: 'tencent', externalId: '2001', company: '腾讯', title: 'Hunyuan Sandbox', verifiedAt: staleIso, firstSeenAt: staleIso },
    { id: 'baidu:social:3001', sourceId: 'baidu:social', provider: 'baidu', externalId: '3001', company: '百度', title: 'AI Infra Baidu', verifiedAt: staleIso, firstSeenAt: staleIso },
    { id: 'mihoyo:social:4001', sourceId: 'mihoyo:social', provider: 'mihoyo', externalId: '4001', company: '米哈游', title: 'GPU SRE', verifiedAt: staleIso, firstSeenAt: staleIso },
    { id: 'moka:deepseek-experienced:5001', sourceId: 'moka:deepseek-experienced', provider: 'moka', externalId: '5001', company: 'DeepSeek', title: 'Agent Runtime', verifiedAt: staleIso, firstSeenAt: staleIso },
  ]
  const incoming = [
    { id: 'feishu:bytedance:9999', sourceId: 'feishu:bytedance', provider: 'feishu', externalId: '9999', company: '字节跳动', title: 'Fresh', verifiedAt: freshIso, firstSeenAt: freshIso },
    { id: 'tencent:social:2000', sourceId: 'tencent:social', provider: 'tencent', externalId: '2000', company: '腾讯', title: 'Fresh Tencent', verifiedAt: freshIso, firstSeenAt: freshIso },
    { id: 'baidu:social:3000', sourceId: 'baidu:social', provider: 'baidu', externalId: '3000', company: '百度', title: 'Fresh Baidu', verifiedAt: freshIso, firstSeenAt: freshIso },
    { id: 'mihoyo:social:4000', sourceId: 'mihoyo:social', provider: 'mihoyo', externalId: '4000', company: '米哈游', title: 'Fresh miHoYo', verifiedAt: freshIso, firstSeenAt: freshIso },
  ]
  const results = [
    { sourceId: 'feishu:bytedance', status: 'ok', count: 10 },
    { sourceId: 'tencent:social', status: 'ok', count: 10 },
    { sourceId: 'baidu:social', status: 'ok', count: 10 },
    { sourceId: 'mihoyo:social', status: 'ok', count: 10 },
    { sourceId: 'moka:deepseek-experienced', status: 'ok', complete: false, count: 0 },
  ]
  const outcomes = await probeDomesticOpportunityStatuses(existing, {
    incoming,
    results,
    fetchImpl: mockFetch,
    nowMs: Date.parse('2026-12-05T10:00:00.000Z'),
  })
  assert.equal(outcomes['feishu:bytedance:1001'], 'open')
  assert.equal(outcomes['feishu:bytedance:1002'], 'closed')
  assert.equal(outcomes['feishu:bytedance:1003'], undefined, 'HTTP 503 must stay unknown, never false-closed')
  assert.equal(outcomes['tencent:social:2001'], 'closed', 'Tencent E1005 with healthy open canary verifies closure')
  assert.equal(outcomes['baidu:social:3001'], 'closed')
  assert.equal(outcomes['mihoyo:social:4001'], 'closed')
  assert.equal(outcomes['moka:deepseek-experienced:5001'], undefined, 'Empty/unsupported Moka board must never be probed or closed')

  // Tencent outage canary guard: if fresh Tencent canary ALSO fails 500, NEVER mark 2001 closed
  const outageOutcomes = await probeDomesticOpportunityStatuses([existing[3]], {
    incoming: [incoming[1]],
    results: [results[1]],
    fetchImpl: async () => jsonRes({ Code: 500, Data: 'E1005' }, 500),
    nowMs: Date.parse('2026-12-05T10:00:00.000Z'),
  })
  assert.equal(outageOutcomes['tencent:social:2001'], undefined, 'Failed canary must block Tencent closure claims')

  // 3. mergeBoards applies verified open/closed cleanly and never blindly expires probeable or count=0 boards
  const control = {
    config: { boards: [], searchTerms: [] },
    opportunities: structuredClone(existing),
    receipts: [],
    jobFeedback: {},
    jobMatches: {},
  }
  mergeBoards(control, { opportunities: incoming, results, closureProbes: outcomes })
  const byId = new Map(control.opportunities.map(o => [o.id, o]))
  assert.equal(byId.get('feishu:bytedance:1001').closedAt, undefined, 'Probed open job stays open')
  assert.notEqual(byId.get('feishu:bytedance:1001').verifiedAt, staleIso, 'Probed open job refreshes verifiedAt')
  assert.equal(byId.get('feishu:bytedance:1002').closureVerified, true, 'Probed closed job marks closureVerified')
  assert.ok(byId.get('feishu:bytedance:1002').closedAt)
  assert.equal(byId.get('feishu:bytedance:1003').closedAt, undefined, 'Probeable job with transient error must NOT blindly expire on 14d TTL')
  assert.equal(byId.get('moka:deepseek-experienced:5001').closedAt, undefined, 'Moka board returning count=0 must NOT expire existing jobs')

  // 4. Market insights surfaces ONLY closureVerified closures for domestic boards (ignoring old unverified closedAt)
  const rawPool = [
    ...incoming.map(j => ({ ...j, jd: '负责大模型推理与GPU算力调度系统研发，熟悉Kubernetes和Go。' })),
    { ...byId.get('feishu:bytedance:1002'), jd: '负责GPU算力调度系统研发。', closedAt: '2026-12-05T08:00:00.000Z', closureVerified: true },
    { id: 'feishu:bytedance:old-unverified', sourceId: 'feishu:bytedance', provider: 'feishu', company: '字节跳动', title: 'Old Unverified', jd: '旧岗位', firstSeenAt: '2026-11-21T08:00:00.000Z', closedAt: '2026-12-01T08:00:00.000Z' },
  ]
  const insights = analyzeMarketCorpus({
    opportunities: rawPool.filter(j => !j.closedAt),
    allRawOpportunities: rawPool,
    watchResults: results,
    scope: 'all',
    locale: 'zh',
    nowMs: Date.parse('2026-12-05T10:00:00.000Z'),
  })
  assert.equal(insights.v3.trendMeta.canShowClosed, true)
  const todayPt = insights.v3.trendSeries.find(p => p.dateKey === '2026-12-05')
  const unverifiedPt = insights.v3.trendSeries.find(p => p.dateKey === '2026-12-01')
  assert.equal(todayPt?.closedCount, 1, 'Verified domestic closure shows up in trendSeries')
  assert.equal(unverifiedPt, undefined, 'Old unverified domestic closedAt must not pollute trendSeries')
})

test('companyTrackMatrix sorts both tracks and companies descending so hottest cell sits top-left', () => {
  const mk = (id, company, title, jd) => ({
    id, company, sourceId: `board:${company}`, title, jd, location: '北京',
    firstSeenAt: '2026-12-01T08:00:00.000Z',
  })
  const jobs = [
    // Company A has 1 sandbox, 2 inference, 5 k8s-gpu (total 8)
    mk('a1', '字节跳动', 'Agent 沙箱工程师', 'Firecracker 沙箱隔离'),
    mk('a2', '字节跳动', '推理引擎工程师', 'vLLM KV-Cache 推理加速'),
    mk('a3', '字节跳动', '推理架构师', 'SGLang Prefill Decode 推理调度'),
    mk('a4', '字节跳动', 'GPU 集群调度专家', 'Kubernetes Volcano GPU 算力调度'),
    mk('a5', '字节跳动', 'K8s 算力平台专家', 'Kubernetes GPU 训推混部'),
    mk('a6', '字节跳动', 'GPU 资源池架构师', 'Kubernetes GPU 资源池调度'),
    mk('a7', '字节跳动', 'AI 基础设施调度专家', 'Volcano Kubernetes GPU 调度'),
    mk('a8', '字节跳动', '异构算力调度工程师', 'Kubernetes GPU 算力集群调度'),
    // Company B has 0 sandbox, 1 inference, 3 k8s-gpu (total 4)
    mk('b1', '百度', '推理性能优化', 'vLLM KV-Cache 推理优化'),
    mk('b2', '百度', 'GPU 集群调度', 'Kubernetes GPU 算力调度'),
    mk('b3', '百度', 'K8s GPU 资源池', 'Kubernetes Volcano GPU 调度'),
    mk('b4', '百度', '算力平台工程师', 'Kubernetes GPU 训推混部'),
    // Company C has 1 sandbox, 0 inference, 0 k8s-gpu (total 1)
    mk('c1', '美团', 'Agent 沙箱平台', 'Firecracker 沙箱隔离'),
  ]
  const res = analyzeMarketCorpus({
    opportunities: jobs,
    allRawOpportunities: jobs,
    scope: 'all',
    locale: 'zh',
    nowMs: Date.parse('2026-12-05T10:00:00.000Z'),
    aiReport: {
      hotTrends: [
        // Intentionally put smallest track first and largest track LAST
        { title: 'Agent 执行沙箱', heat: 'surging', skills: ['Firecracker', '沙箱'] },
        { title: '推理调度与 KV-Cache', heat: 'hot', skills: ['vLLM', 'SGLang', 'KV-Cache'] },
        { title: 'K8s 源码级 GPU 调度', heat: 'hot', skills: ['Kubernetes', 'Volcano', 'GPU'] },
      ],
    },
  })
  const m = res.companyTrackMatrix
  assert.equal(m.source, 'ai')
  assert.deepEqual(
    m.tracks.map(t => t.label),
    ['K8s 源码级 GPU 调度', '推理调度与 KV-Cache', 'Agent 执行沙箱'],
    'Heatmap columns must be sorted descending by total volume so hottest track is leftmost',
  )
  assert.deepEqual(
    m.companies.map(c => c.company),
    ['字节跳动', '百度', '美团'],
    'Heatmap rows must be sorted descending by matrix volume',
  )
  assert.equal(m.cells[0][0].count, m.maxCell, 'Hottest cell must anchor at top-left [0][0]')
})

test('extractPersonalSkillCoverage and dynamic/AI skill scoring strip explicit negations while keeping normal without/no prose', () => {
  const cov = extractPersonalSkillCoverage({
    resumeText: [
      'Never used Python. Migrated billing to Go without downtime using Kubernetes.',
      'Without prior experience in React, I built the service in Go.',
      'Delivered streaming pipelines with no data loss in PyTorch.',
      '在没有 Python 经验的情况下使用 Rust 完成迁移。没有事故，使用 Go 重构。',
    ].join(' '),
    evidence: [
      {
        id: 'ev-neg',
        status: 'approved',
        shareable: true,
        title: '推理服务重构',
        text: '未用过 TypeScript，在没有历史包袱的情况下用 PyTorch 改造。',
      },
    ],
  })
  assert.equal(cov.resumeSkills.has('python'), false)
  assert.equal(cov.resumeSkills.has('typescript_react'), false)
  assert.equal(cov.resumeSkills.has('golang'), true)
  assert.equal(cov.resumeSkills.has('kubernetes'), true)
  assert.equal(cov.resumeSkills.has('pytorch'), true)
  assert.equal(cov.resumeSkills.has('rust'), true)
  assert.equal(cov.evidenceSkillMap.has('typescript_react'), false)
  assert.equal(cov.evidenceSkillMap.has('pytorch'), true)

  const corpus = analyzeMarketCorpus({
    opportunities: [
      { id: 'fin-1', company: 'FinA', title: 'Senior Finance Controller', jd: 'Requirements: proficient in CPA and familiar with SAP ERP.' },
      { id: 'fin-2', company: 'FinB', title: 'Finance Systems Lead', jd: 'Requirements: proficient in CPA, familiar with SAP. Scope covers vendor audit.' },
      { id: 'fin-3', company: 'FinC', title: 'Accounting Director', jd: 'Requirements: CPA certification, experience with SAP. Scope covers vendor audit.' },
    ],
    resumeText: 'Without prior experience in CPA or Vendor Audit.',
    evidence: [
      { id: 'ev-sap', status: 'approved', shareable: true, title: 'ERP Migration', text: '从未使用 SAP，主导内部审计对账自动化。' },
    ],
    scope: 'all',
    locale: 'en',
    aiReport: {
      hotTrends: [{ title: 'Governance', skills: ['Vendor Audit'] }],
    },
  })
  const cpa = corpus.topSkills.find(s => s.id === 'dyn:cpa')
  const sap = corpus.topSkills.find(s => s.id === 'dyn:sap')
  const va = corpus.topSkills.find(s => s.id === 'ai:vendor audit')
  assert.equal(cpa?.coverage, 'gap')
  assert.equal(sap?.coverage, 'gap')
  assert.equal(va?.coverage, 'gap')
})
