import { isShareableEvidence, isShareableReflection } from './host-provenance.mjs'
export { sanitizeListedSalary } from './opportunities.mjs'

const MAX_JD_EXCERPT = 1200
const VALID_INSIGHTS_FOCUS = new Set(['overview', 'skill', 'company', 'city', 'gaps', 'recalibrate'])

function matchesInsightsTopic(text, topicLower) {
  if (!topicLower) return true
  return String(text || '').toLowerCase().includes(topicLower)
}

export function isItemSourceAuthorized(item, sources, canIngest = null, core = null, isEvidenceGranted = null) {
  if (!item) return false
  if (typeof isEvidenceGranted === 'function' && core) {
    return isEvidenceGranted(core, item)
  }
  if (!item.sourceId) return true
  if (typeof canIngest === 'function' && core) {
    return canIngest({ ...core, mode: 'observe' }, item.sourceId, item.projectId)
  }
  if (!Array.isArray(sources)) return true
  if (item.sourceId === 'manual') {
    const manualSource = sources.find(s => s?.id === 'manual')
    if (!manualSource || manualSource.revokedAt) return false
    if (!Array.isArray(manualSource.projects)) return true
  }
  return sources.some(s => s && !s.revokedAt && s.id === item.sourceId
    && Array.isArray(s.projects) && (s.projects.includes('*') || s.projects.includes(item.projectId)))
}

export function formatInsightsToolPayload(rawData, { scope = 'target', focus = 'overview', topic = '', locale = 'zh' } = {}) {
  const normScope = scope === 'all' ? 'all' : 'target'
  const normFocus = VALID_INSIGHTS_FOCUS.has(focus) ? focus : 'overview'
  const cleanTopic = String(topic || '').trim().slice(0, 80)
  const topicLower = cleanTopic.toLowerCase()
  const rawSources = Array.isArray(rawData?.sources) ? rawData.sources : null

  const rawEv = Array.isArray(rawData?.shareableEvidence)
    ? rawData.shareableEvidence
    : (Array.isArray(rawData?.evidence) ? rawData.evidence : [])
  const safeEvidence = rawEv.filter(e => isShareableEvidence(e) && (!rawSources || isItemSourceAuthorized(e, rawSources)))
  const safeEvIds = new Set(safeEvidence.map(e => e.id).filter(Boolean))
  const safeEvTitles = new Set(safeEvidence.map(e => String(e.title || '').trim()).filter(Boolean))
  const rawRefl = Array.isArray(rawData?.shareableReflections)
    ? rawData.shareableReflections
    : (Array.isArray(rawData?.reflections) ? rawData.reflections : [])
  const safeReflections = rawRefl.filter(r => isShareableReflection(r, safeEvIds) && (!rawSources || isItemSourceAuthorized(r, rawSources)))

  // If caller already passed a pre-shaped payload, strip any unsafe evidence/reflections and return.
  if (rawData && typeof rawData === 'object' && rawData.marketPulse && rawData.goalContext && !rawData.v3 && !rawData.targetAnalysis && !rawData.allAnalysis) {
    return {
      ...rawData,
      scope: rawData.scope || normScope,
      focus: rawData.focus || normFocus,
      ...(cleanTopic ? { topic: cleanTopic } : {}),
      shareableEvidence: safeEvidence.slice(-12).map(ev => ({ id: ev.id, title: ev.title || '', impact: ev.impact || ev.summary || '' })),
      shareableReflections: safeReflections.slice(-8).map(r => ({ id: r.id, title: r.title || '', summary: r.summary || r.text || '' })),
    }
  }

  const targetAnalysis = rawData?.targetAnalysis ?? (normScope === 'target' ? (rawData?.analysis ?? rawData) : null)
  const allAnalysis = rawData?.allAnalysis ?? (normScope === 'all' ? (rawData?.analysis ?? rawData) : null)
  const primary = normScope === 'all' ? (allAnalysis || targetAnalysis || {}) : (targetAnalysis || allAnalysis || {})
  const v3 = primary?.v3 || {}
  const pulse = v3.pulse || {}
  const funnel = v3.funnel || {}
  const blocker = v3.blockerBreakdown || {}
  const meta = v3.meta || {}
  const config = rawData?.config || {}
  const basisResume = rawData?.basisResume || null

  const topSkillById = new Map((Array.isArray(primary?.topSkills) ? primary.topSkills : []).map(s => [s.id, s]))
  const shapeSkill = s => {
    const rawSkill = topSkillById.get(s.id)
    const matchedEv = (Array.isArray(s.matchedEvidence) ? s.matchedEvidence : rawSkill?.matchedEvidence || [])
      .filter(isShareableEvidence)
    const candidateTitle = String(s.evidenceTitle || matchedEv[0]?.title || '').trim()
    const hasShareableMatch = matchedEv.length > 0 || (candidateTitle && safeEvTitles.has(candidateTitle))
    const coverage = s.coverage === 'in_work_only' && !hasShareableMatch ? 'gap' : (s.coverage || 'gap')
    const evidenceTitle = coverage === 'in_work_only' ? candidateTitle : ''
    return {
      id: s.id,
      label: s.label,
      count: Number(s.count ?? 0),
      pct: Number(s.pct ?? 0),
      coverage,
      ...(evidenceTitle ? { evidenceTitle } : {}),
      deltaPct: s.deltaPct ?? rawSkill?.deltaPct ?? null,
      trend: s.trend || rawSkill?.trend || 'steady',
      seniorPct: s.seniorPct ?? rawSkill?.seniorPct ?? null,
      highSeniorPull: Boolean(s.highSeniorPull),
      ...(s.missingProofJobCount != null ? { missingProofJobCount: s.missingProofJobCount } : {}),
      sampleJobIds: (Array.isArray(s.jobIds) ? s.jobIds : (rawSkill?.jobIds || [])).slice(0, 6),
    }
  }

  const rawSkills = (Array.isArray(v3.skillBars?.items) && v3.skillBars.items.length > 0)
    ? v3.skillBars.items
    : (Array.isArray(primary?.topSkills) ? primary.topSkills : [])
  const shapedSkills = rawSkills.map(shapeSkill)
  const filteredSkills = topicLower
    ? shapedSkills.filter(s => matchesInsightsTopic(s.label, topicLower) || matchesInsightsTopic(s.id, topicLower))
    : shapedSkills

  const pulseByCompany = new Map(
    (Array.isArray(v3.companyPulse?.items) ? v3.companyPulse.items : [])
      .map(c => [String(c.company || '').trim().toLowerCase(), c]),
  )
  const rawCompanies = Array.isArray(v3.companyFit?.items) ? v3.companyFit.items : []
  const shapedCompanies = rawCompanies.map(c => {
    const p = pulseByCompany.get(String(c.company || '').trim().toLowerCase()) || {}
    return {
      company: c.company,
      ...(c.sourceId ? { sourceId: c.sourceId } : {}),
      openNow: Number(c.openNow ?? p.openNow ?? 0),
      opened28d: c.opened28d ?? p.opened28d ?? null,
      closed28d: c.closed28d !== undefined ? c.closed28d : (p.closed28d ?? null),
      ...(c.openedPostSeed7d !== undefined ? { openedPostSeed7d: c.openedPostSeed7d } : {}),
      ...(c.stale14dCount !== undefined ? { stale14dCount: c.stale14dCount } : {}),
      ...(c.stale14dRatio !== undefined ? { stale14dRatio: c.stale14dRatio } : {}),
      ...(c.medianOpenAgeDays !== undefined ? { medianOpenAgeDays: c.medianOpenAgeDays } : {}),
      ...(c.isDay1SeedOnly !== undefined ? { isDay1SeedOnly: c.isDay1SeedOnly } : {}),
      trend: c.trend || p.trend || 'steady',
      fitCount: Number(c.fitCount ?? 0),
      topCount: Number(c.topCount ?? 0),
      new7d: Number(c.new7d ?? 0),
      sampleJobIds: (Array.isArray(c.fitJobIds) && c.fitJobIds.length > 0 ? c.fitJobIds : (c.allJobIds || [])).slice(0, 6),
    }
  })
  const filteredCompanies = topicLower
    ? shapedCompanies.filter(c => matchesInsightsTopic(c.company, topicLower))
    : shapedCompanies

  const rawCities = Array.isArray(v3.cityFit?.items) ? v3.cityFit.items : []
  const shapedCities = rawCities.map(c => ({
    id: c.id,
    label: c.label,
    isTarget: Boolean(c.isTarget),
    openNow: Number(c.openNow ?? 0),
    fitCount: Number(c.fitCount ?? 0),
    verifiedCount: Number(c.verifiedCount ?? 0),
    candidateCount: Number(c.candidateCount ?? 0),
    marginalAddCount: Number(c.marginalAddCount ?? 0),
    topCount: Number(c.topCount ?? 0),
    sampleJobIds: (Array.isArray(c.fitJobIds) && c.fitJobIds.length > 0 ? c.fitJobIds : (c.allJobIds || [])).slice(0, 6),
  }))
  const filteredCities = topicLower
    ? shapedCities.filter(c => matchesInsightsTopic(c.label, topicLower) || matchesInsightsTopic(c.id, topicLower))
    : shapedCities

  const rawNextAction = v3.nextAction || null
  const safeNextAction = rawNextAction?.kind === 'work_gem' && !safeEvTitles.has(String(rawNextAction.evidenceTitle || '').trim())
    ? { ...rawNextAction, evidenceTitle: '' }
    : rawNextAction

  const evaluatedCount = Number(pulse.evaluatedCount ?? funnel.evaluatedCount ?? meta.evaluatedCount ?? 0)
  const activeCount = Number(primary?.activeCount ?? pulse.openCount ?? funnel.openCount ?? 0)
  const payload = {
    scope: normScope,
    focus: normFocus,
    ...(cleanTopic ? { topic: cleanTopic } : {}),
    locale: String(locale || 'zh').startsWith('en') ? 'en' : 'zh',
    goalContext: {
      goal: String(config.goal || ''),
      searchTerms: Array.isArray(config.searchTerms) ? config.searchTerms.slice(0, 12) : [],
      careerLevel: String(config.careerLevel || 'auto'),
      hiringScope: String(config.hiringScope || 'both'),
      hasGoal: Boolean(primary?.hasGoal),
      fallbackToAll: Boolean(primary?.fallbackToAll),
      verifiedCount: Number(primary?.verifiedCount ?? 0),
      candidateCount: Number(primary?.candidateCount ?? 0),
      basisResume: basisResume ? { id: basisResume.id, title: basisResume.title } : null,
    },
    marketPulse: {
      activeCount,
      totalActiveCount: Number(primary?.totalActiveCount ?? 0),
      jdCount: Number(primary?.jdCount ?? meta.jdCount ?? 0),
      titleOnlyCount: Number(primary?.titleOnlyCount ?? meta.titleOnlyCount ?? 0),
      companyCount: Number(primary?.companyCount ?? meta.jdCompanyCount ?? 0),
      seniorCount: Number(primary?.seniorCount ?? 0),
      seniorSharePct: Number(primary?.seniorSharePct ?? 0),
      evaluatedCount,
      unscreenedCount: Number(pulse.unscreenedCount ?? Math.max(0, activeCount - evaluatedCount)),
      topCount: Number(pulse.topCount ?? funnel.topCount ?? 0),
      goodCount: Number(pulse.goodCount ?? funnel.goodCount ?? 0),
      fitCount: Number(pulse.fitCount ?? funnel.fitCount ?? 0),
      readyCount: Number(pulse.readyCount ?? blocker.readyCount ?? 0),
      missingProofCount: Number(pulse.missingProofCount ?? blocker.missingProofCount ?? 0),
      levelGapCount: Number(pulse.levelGapCount ?? blocker.levelGapCount ?? 0),
      velocity: {
        new7d: Number(primary?.velocity?.new7d ?? 0),
        new14d: Number(primary?.velocity?.new14d ?? 0),
        closed7d: Number(primary?.velocity?.closed7d ?? 0),
        openedPostSeed7d: pulse.openedPostSeed7d ?? null,
        newFit7dCount: pulse.newFit7dCount ?? funnel.newFit7dCount ?? 0,
        stale14dCount: pulse.stale14dCount ?? null,
        staleRatio: pulse.staleRatio ?? null,
        isDay1SeedOnly: Boolean(pulse.isDay1SeedOnly),
        trendReady: Boolean(primary?.trendReady),
        baselineDateKey: primary?.baselineDateKey || null,
      },
      nextAction: safeNextAction,
    },
  }

  const resumeGapSummary = {
    coverageSummary: {
      topCount: Number(primary?.coverageSummary?.topCount ?? 0),
      coveredCount: Number(primary?.coverageSummary?.coveredCount ?? 0),
      inWorkOnlyCount: shapedSkills.filter(s => s.coverage === 'in_work_only').length,
      gapCount: shapedSkills.filter(s => s.coverage === 'gap').length,
      readinessPct: Number(primary?.coverageSummary?.readinessPct ?? 0),
      hasResume: Boolean(primary?.coverageSummary?.hasResume ?? meta.hasResume),
      activeEvidenceCount: safeEvidence.length,
    },
    inWorkOnlySkills: shapedSkills.filter(s => s.coverage === 'in_work_only').slice(0, 6),
    gapSkills: shapedSkills.filter(s => s.coverage === 'gap').slice(0, 8),
    recurringMissingProofs: (Array.isArray(blocker.recurringMissingProofs) ? blocker.recurringMissingProofs : [])
      .slice(0, 5)
      .map(p => ({ key: p.key, text: p.text, jobCount: p.jobCount, companyCount: p.companyCount, jobIds: (p.jobIds || []).slice(0, 5) })),
    missingProofIds: (Array.isArray(blocker.missingProofIds) ? blocker.missingProofIds : []).slice(0, 12),
    levelGapIds: (Array.isArray(blocker.levelGapIds) ? blocker.levelGapIds : []).slice(0, 12),
    topLines: (Array.isArray(v3.resumeHighlights?.topLines) ? v3.resumeHighlights.topLines : [])
      .slice(0, 3)
      .map(l => ({ id: l.id, text: l.text, jobCount: l.jobCount })),
    unusedLines: (Array.isArray(v3.resumeHighlights?.unusedLines) ? v3.resumeHighlights.unusedLines : [])
      .slice(0, 3)
      .map(l => ({ id: l.id, text: l.text })),
  }

  const compactShareableEv = safeEvidence
    .filter(ev => !topicLower || matchesInsightsTopic(`${ev.title || ''} ${ev.impact || ev.summary || ''}`, topicLower))
    .slice(-12)
    .map(ev => ({ id: ev.id, title: ev.title || '', impact: ev.impact || ev.summary || '' }))

  const compactScopeSummary = a => (a ? {
    activeCount: Number(a.activeCount ?? 0),
    jdCount: Number(a.jdCount ?? 0),
    fitCount: Number(a.v3?.pulse?.fitCount ?? a.v3?.funnel?.fitCount ?? 0),
    topCount: Number(a.v3?.pulse?.topCount ?? a.v3?.funnel?.topCount ?? 0),
    seniorSharePct: Number(a.seniorSharePct ?? 0),
    levelGapCount: Number(a.v3?.blockerBreakdown?.levelGapCount ?? 0),
    roleClusters: (Array.isArray(a.roleClusters) ? a.roleClusters : []).slice(0, 6).map(rc => ({
      id: rc.id, label: rc.label, count: rc.count, pct: rc.pct, sampleJobIds: (rc.jobIds || []).slice(0, 4),
    })),
    offTargetHighlight: a.v3?.cityFit?.offTargetHighlight || null,
  } : null)

  if (normFocus === 'skill') {
    payload.skillFocus = filteredSkills.slice(0, 12)
    payload.recurringMissingProofs = resumeGapSummary.recurringMissingProofs
    payload.shareableEvidence = compactShareableEv
  } else if (normFocus === 'company') {
    payload.companyFocus = filteredCompanies.slice(0, 12)
  } else if (normFocus === 'city') {
    payload.cityFocus = {
      hasCityFilter: Boolean(v3.cityFit?.hasCityFilter),
      offTargetHighlight: v3.cityFit?.offTargetHighlight || null,
      items: filteredCities.slice(0, 10),
    }
  } else if (normFocus === 'gaps') {
    payload.resumeGapSummary = resumeGapSummary
    payload.shareableEvidence = compactShareableEv
    payload.shareableReflections = safeReflections.slice(-8).map(r => ({
      id: r.id, title: r.title || '', summary: r.summary || r.text || '',
    }))
  } else if (normFocus === 'recalibrate') {
    payload.recalibration = {
      target: compactScopeSummary(targetAnalysis),
      all: compactScopeSummary(allAnalysis),
      offTargetHighlight: (allAnalysis || primary)?.v3?.cityFit?.offTargetHighlight || null,
      levelGapCount: Number(blocker.levelGapCount ?? 0),
      seniorSharePct: Number(primary?.seniorSharePct ?? 0),
      careerLevel: String(config.careerLevel || 'auto'),
      cityFocus: filteredCities.slice(0, 8),
    }
  } else {
    payload.skillFocus = filteredSkills.slice(0, 8)
    payload.companyFocus = filteredCompanies.slice(0, 8)
    payload.cityFocus = {
      hasCityFilter: Boolean(v3.cityFit?.hasCityFilter),
      offTargetHighlight: v3.cityFit?.offTargetHighlight || null,
      items: filteredCities.slice(0, 6),
    }
    payload.resumeGapSummary = resumeGapSummary
    payload.targetVsAll = {
      target: compactScopeSummary(targetAnalysis),
      all: compactScopeSummary(allAnalysis),
    }
    payload.shareableEvidence = compactShareableEv.slice(-8)
  }

  return payload
}

export async function readMarketInsightsFromHost({
  core,
  control,
  buildMarketSnapshotContext,
  analyzeMarketCorpus,
  isEvidenceGranted = null,
  scope = 'target',
  focus = 'overview',
  locale = 'zh',
} = {}) {
  const loc = String(locale || '').toLowerCase().startsWith('en') ? 'en' : 'zh'
  const normScope = scope === 'all' ? 'all' : 'target'
  const normFocus = VALID_INSIGHTS_FOCUS.has(focus) ? focus : 'overview'
  const { activeBoards, resumeText, basisResume, visibleJobs } = await buildMarketSnapshotContext(core, loc)
  const rawSources = Array.isArray(core?.sources) ? core.sources : null
  const shareableEvidence = (core?.evidence ?? []).filter(
    e => isShareableEvidence(e) && isItemSourceAuthorized(e, rawSources, null, core, isEvidenceGranted),
  )
  const shareableEvIds = new Set(shareableEvidence.map(e => e.id).filter(Boolean))
  const shareableReflections = (core?.reflections ?? []).filter(
    r => isShareableReflection(r, shareableEvIds) && isItemSourceAuthorized(r, rawSources, null, core, isEvidenceGranted),
  )
  const runCorpus = targetScope => analyzeMarketCorpus({
    opportunities: visibleJobs,
    allRawOpportunities: control?.opportunities ?? [],
    activeBoardIds: activeBoards,
    watchResults: control?.watch?.results ?? [],
    resumeText,
    evidence: shareableEvidence,
    intent: control?.intent ?? control?.config?.intent ?? null,
    goal: control?.config?.goal ?? '',
    searchTerms: control?.config?.searchTerms ?? [],
    targetCities: control?.config?.targetCities ?? [],
    history: control?.marketHistory ?? [],
    scope: targetScope,
    locale: loc,
    basisResume,
  })
  const needBoth = normFocus === 'overview' || normFocus === 'recalibrate'
  const targetAnalysis = (normScope === 'target' || needBoth) ? runCorpus('target') : null
  const allAnalysis = (normScope === 'all' || needBoth) ? runCorpus('all') : null
  return {
    targetAnalysis,
    allAnalysis,
    basisResume,
    shareableEvidence,
    shareableReflections,
    config: control?.config ?? {},
  }
}

function makeOutput(projector = null) {
  return {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
    ...(typeof projector === 'function' ? { presentationMeta: projector } : {}),
  }
}

function formatLineNumberedMarkdown(text, maxLines = 180) {
  const lines = String(text || '').split(/\r?\n/u)
  const limited = lines.slice(0, maxLines)
  const numbered = limited.map((line, idx) => `L${idx + 1}: ${line}`).join('\n')
  return lines.length > maxLines
    ? `${numbered}\n... (${lines.length - maxLines} more lines)`
    : numbered
}

/**
 * Registers the scoped, privacy-gated native DSH workbench tools on `ctx.tools`.
 */
export function registerWorkbenchDshTools({
  ctx,
  optionalService,
  getControl,
  isSendToModelAllowed,
  getGateEpoch,
  store,
  inspector,
  proposeProgress,
  readMarketInsights = null,
  isEvidenceGranted = null,
  getLocale = () => 'zh',
}) {
  const toolsSvc = optionalService?.('tools')
  if (typeof toolsSvc?.register !== 'function') return () => {}

  const currentLocale = () => String(getLocale?.() || 'zh')
  const assertModelAllowed = () => {
    const allowed = typeof isSendToModelAllowed === 'function'
      ? isSendToModelAllowed()
      : getControl?.()?.config?.sendToModel === true
    if (!allowed) {
      throw new Error(
        currentLocale().startsWith('en')
          ? 'Niuma Broker privacy gate is OFF (sendToModel=false). Refused to read jobs/resumes/evidence for the model; enable model sending in Niuma Broker -> Sources or compare locally in the sidebar.'
          : '牛马经纪人「模型发送开关」当前为关闭（sendToModel=false），已严格拒绝向模型读取岗位/简历/证据内容；可在牛马经纪人「来源与授权」开启，或直接在右侧栏做纯本地对照。',
      )
    }
  }
  const captureGate = () => {
    assertModelAllowed()
    return typeof getGateEpoch === 'function' ? Number(getGateEpoch() || 0) : 0
  }
  const assertGateUnchanged = startEpoch => {
    assertModelAllowed()
    if (typeof getGateEpoch === 'function' && Number(getGateEpoch() || 0) !== startEpoch) {
      throw new Error(
        currentLocale().startsWith('en')
          ? 'Niuma Broker privacy gate changed while reading context; aborted in-flight tool call.'
          : '读取上下文期间模型发送状态发生变更，已中止本次工具执行。',
      )
    }
  }

  const listFocusJobsTool = {
    name: 'career_broker_list_focus_jobs',
    description: 'Read-only ranked list of pinned, active-progress, and open Niuma Broker job postings (metadata only, up to 12). Use when the user asks which roles they are tracking or wants to pick roles to compare.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional keyword filter across company, title, or location' },
        limit: { type: 'integer', description: 'Max roles to return (1-12, default 8)' },
      },
    },
    output: makeOutput(),
    isConcurrencySafe: () => true,
    execute: async (args = {}) => {
      const gateEpoch = captureGate()
      const limit = Math.min(12, Math.max(1, Number(args?.limit) || 8))
      const uiCtx = inspector.getUiContext?.() || {}
      const locale = currentLocale()
      await inspector.prepareMatchContext?.(locale)
      const { jobs } = await inspector.buildPickerData(args?.query || '', locale)
      assertGateUnchanged(gateEpoch)
      const picked = jobs.slice(0, limit).map(j => ({
        id: j.id,
        company: j.company,
        title: j.title,
        location: j.location,
        stage: j.stageLabel,
        pinned: j.pinned,
        closed: j.closed,
        ...(j.comp?.jd ? { salaryHint: j.comp.jd, ...(j.salarySource ? { salarySource: j.salarySource } : {}) } : {}),
      }))
      const activeJob = uiCtx.jobId ? picked.find(j => j.id === uiCtx.jobId) || jobs.find(j => j.id === uiCtx.jobId) || null : null
      return JSON.stringify({
        count: picked.length,
        sidebarContext: {
          activeTab: uiCtx.tab || 'jobs',
          activeResumeId: uiCtx.resumeId || '',
          activeJobId: uiCtx.jobId || '',
          activeJobTitle: activeJob ? `${activeJob.company ? `${activeJob.company} · ` : ''}${activeJob.title}` : '',
        },
        jobs: picked,
      })
    },
  }

  const compareJobsTool = {
    name: 'career_broker_compare_jobs',
    description: 'Push a curated 1..5 job comparison + verdict into Niuma Broker Right Sidebar workbench so the user visually inspects structured diffs and exact JD quotes. Call this whenever comparing/ranking specific jobs, and keep your chat reply concise (<= 200 chars of decisive judgment + trade-offs).',
    parameters: {
      type: 'object',
      properties: {
        jobIds: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 5,
          description: 'Exact 1..5 job IDs to compare side-by-side.',
        },
        criteria: { type: 'string', description: 'Crisp decision criteria (<= 20 Chinese chars / 40 chars, e.g. "技术方向 · 研发深度 · 值班成本")' },
        verdict: { type: 'string', description: 'Concise 1-2 sentence conclusion (<= 80 Chinese chars / 160 chars) across compared jobs' },
        watchouts: {
          type: 'array',
          items: { type: 'string' },
          description: 'Up to 3 concise missing items or diligence watchouts (<= 30 Chinese chars / 60 chars each)',
        },
        rows: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              jobId: { type: 'string' },
              fit: { type: 'string', description: 'Short tier/verdict label <= 12 chars (no 0-100 pseudo-scores)' },
              highlight: { type: 'string', description: 'Single concise match/upside (<= 40 Chinese chars / 80 chars)' },
              gap: { type: 'string', description: 'Single concise trade-off/gap (<= 40 Chinese chars / 80 chars)' },
              quote: { type: 'string', description: 'Short verbatim JD phrase <= 30 Chinese chars / 60 chars' },
            },
            required: ['jobId'],
          },
        },
      },
      required: ['jobIds'],
    },
    output: makeOutput((args, value) => {
      const clip = (v, n) => String(v || '').trim().slice(0, n)
      const criteria = clip(args?.criteria, 140)
      const verdict = clip(args?.verdict, 320)
      const watchouts = Array.isArray(args?.watchouts)
        ? args.watchouts.map(w => clip(w, 140)).filter(Boolean).slice(0, 4)
        : []
      const extraMeta = {
        ...(criteria ? { criteria } : {}),
        ...(verdict ? { verdict } : {}),
        ...(watchouts.length > 0 ? { watchouts } : {}),
      }
      try {
        const parsed = JSON.parse(String(value || '{}'))
        return {
          niumaWorkbench: true,
          intent: 'jobs',
          version: parsed.version,
          jobIds: parsed.jobIds,
          count: Array.isArray(parsed.jobIds) ? parsed.jobIds.length : 0,
          ...extraMeta,
        }
      } catch {
        return {
          niumaWorkbench: true,
          intent: 'jobs',
          jobIds: Array.isArray(args?.jobIds) ? args.jobIds : [],
          ...extraMeta,
        }
      }
    }),
    presentCall: args => {
      const n = Array.isArray(args?.jobIds) ? args.jobIds.length : 0
      return {
        card: 'generic',
        kind: 'edit',
        title: currentLocale().startsWith('en') ? `Compare jobs in sidebar (${n})` : `更新右侧岗位对照 (${n} 岗)`,
      }
    },
    execute: async (args = {}) => {
      const gateEpoch = captureGate()
      const locale = currentLocale()
      await inspector.prepareMatchContext?.(locale)
      const res = inspector.setJobsComparison({
        jobIds: args?.jobIds,
        criteria: args?.criteria,
        verdict: args?.verdict,
        watchouts: args?.watchouts,
        rows: args?.rows,
        locale,
      })
      const snap = inspector.buildJobsSnapshot(locale, res.jobIds)
      assertGateUnchanged(gateEpoch)
      return JSON.stringify({
        version: res.version,
        jobIds: res.jobIds,
        summary: snap.items.map(item => ({
          id: item.id,
          company: item.company,
          title: item.title,
          location: item.location,
          stage: item.stageLabel,
          salaryHint: item.salaryHint,
          ...(item.salarySource ? { salarySource: item.salarySource } : {}),
          comp: {
            jd: item.comp?.jd || '',
            mine: item.comp?.mine || '',
            status: item.comp?.status || '',
            ...(item.comp?.mineCash ? { mineAnnualCash: item.comp.mineCash } : {}),
            ...(item.comp?.jdCash ? { jdAnnualCash: item.comp.jdCash } : {}),
          },
          notes: (item.noteSlots || []).reduce((acc, s) => {
            if (s.slot !== 'comp' && s.text) acc[s.slot] = s.text
            return acc
          }, {}),
          askable: item.askable || [],
          missingFlags: item.missingFlags,
          topQuotes: item.quotes.slice(0, 3).map(q => q.text),
        })),
        instruction: '右侧对照工作台已同步刷新，请先在左侧对话仅用 <=200 字给出结论与取舍。若某岗位 askable 非空且该缺失项会改变结论，可在回复末尾顺带自然问 1 句（用户回答或说还没谈/不知道后，调用 career_broker_note_job_fact 记下）；同一对话已问过的问题勿重复，也切勿列清单或问卷式追问。',
      })
    },
  }

  const noteJobFactTool = {
    name: 'career_broker_note_job_fact',
    description: 'Record 1..3 user-stated facts (comp, place, schedule, team, level, concern) into a Niuma Broker job note. ONLY record what the user actually said in this conversation; copy a verbatim snippet into `said` (<=80 chars). NEVER invent market estimates or numbers absent from `said`. Prefix rumors with "听说：" / "Heard:". If user says they have not talked comp or do not know, record status="unknown". Never overwrites manual notes (surfaces as inline suggestion instead).',
    parameters: {
      type: 'object',
      properties: {
        jobId: { type: 'string', description: 'Exact existing job opportunity ID' },
        facts: {
          type: 'array',
          minItems: 1,
          maxItems: 3,
          items: {
            type: 'object',
            properties: {
              slot: {
                type: 'string',
                enum: ['comp', 'place', 'schedule', 'team', 'level', 'concern'],
                description: 'Note slot key',
              },
              text: { type: 'string', description: 'Concise user-grounded note text (<= 60 chars)' },
              said: { type: 'string', description: 'Verbatim quote fragment from the user message grounding any numbers (<= 80 chars)' },
              status: { type: 'string', enum: ['unknown'], description: 'Set to "unknown" when user says not yet discussed or unknown' },
              parsed: {
                type: 'object',
                description: 'Optional comp structure (ONLY numbers explicitly stated in `said`, never pre-multiplied guesses)',
                properties: {
                  currency: { type: 'string', description: 'CNY, USD, HKD, SGD, EUR, or GBP' },
                  monthlyMin: { type: 'number' },
                  monthlyMax: { type: 'number' },
                  months: { type: 'number' },
                  annualMin: { type: 'number' },
                  annualMax: { type: 'number' },
                },
              },
            },
            required: ['slot', 'text', 'said'],
          },
        },
      },
      required: ['jobId', 'facts'],
    },
    output: makeOutput((args, value) => {
      try {
        const parsed = JSON.parse(String(value || '{}'))
        return {
          niumaWorkbench: true,
          intent: 'jobs',
          action: 'job-note',
          version: parsed.version,
          jobId: parsed.jobId,
          jobLabel: parsed.jobLabel || '',
          summaryText: parsed.summaryText || '',
          txId: parsed.txId || '',
          logId: parsed.latestLogId || '',
          count: Array.isArray(parsed.applied) ? parsed.applied.length : 0,
          pendingCount: Array.isArray(parsed.pendingConfirmations) ? parsed.pendingConfirmations.length : 0,
        }
      } catch {
        return { niumaWorkbench: true, intent: 'jobs', action: 'job-note', jobId: args?.jobId || '' }
      }
    }),
    presentCall: () => ({
      card: 'generic',
      kind: 'edit',
      title: currentLocale().startsWith('en') ? 'Save job note from chat' : '记录岗位备注',
    }),
    execute: async (args = {}, exec = {}) => {
      const gateEpoch = captureGate()
      if (typeof inspector.noteJobFacts !== 'function') {
        throw new Error('Job notes recording is unavailable in this host session.')
      }
      let userTexts = null
      const sessionId = String(exec?.agent?.id || '').trim()
      if (sessionId && typeof ctx?.sessionQuery?.readSession === 'function') {
        try {
          const snap = await ctx.sessionQuery.readSession(sessionId)
          const events = Array.isArray(snap?.events) ? snap.events : []
          userTexts = events
            .filter(ev => ev?.type === 'user/message' && (!ev.data?.source?.kind || ev.data.source.kind === 'user'))
            .map(ev => {
              const content = ev.data?.content
              return Array.isArray(content)
                ? content.filter(p => p?.type === 'text' && typeof p.text === 'string').map(p => p.text).join('\n')
                : ''
            })
            .filter(Boolean)
        } catch {
          userTexts = []
        }
      }
      assertGateUnchanged(gateEpoch)
      const res = await inspector.noteJobFacts({ jobId: args?.jobId, facts: args?.facts, userTexts }, currentLocale())
      assertGateUnchanged(gateEpoch)
      if (
        res.applied.length === 0
        && res.pendingConfirmations.length === 0
        && Array.isArray(res.rejected)
        && res.rejected.some(r => r.reason === 'unverified_said')
      ) {
        throw new Error(
          currentLocale().startsWith('en')
            ? 'Refused unverified quote in `said`: facts must come from an actual user message in this conversation.'
            : '拒绝记录未经对话核实的备注：`said` 必须摘自本会话中用户的真实发言。',
        )
      }
      return JSON.stringify(res)
    },
  }

  const readJdSpanTool = {
    name: 'career_broker_read_jd_span',
    description: 'Read a bounded excerpt (<= 1200 chars) of ONE explicit job JD for deep verification. Never dumps receipt notes or private evidence.',
    parameters: {
      type: 'object',
      properties: {
        jobId: { type: 'string', description: 'Target job ID' },
        query: { type: 'string', description: 'Optional keyword to center the JD excerpt around' },
        offset: { type: 'integer', description: 'Optional character offset (used when query is omitted)' },
      },
      required: ['jobId'],
    },
    output: makeOutput(),
    isConcurrencySafe: () => true,
    execute: async (args = {}) => {
      assertModelAllowed()
      const id = String(args?.jobId || '').trim()
      const job = (getControl()?.opportunities ?? []).find(j => j.id === id)
      if (!job) throw new Error(`找不到指定岗位：${id}`)
      const jd = String(job.jd || '').trim()
      if (!jd) return JSON.stringify({ jobId: id, company: job.company, title: job.title, excerpt: '', empty: true })
      const q = String(args?.query || '').trim()
      let start = Math.max(0, Math.min(jd.length, Number(args?.offset) || 0))
      if (q) {
        const hit = jd.toLowerCase().indexOf(q.toLowerCase())
        if (hit >= 0) start = Math.max(0, hit - 180)
      }
      const excerpt = jd.slice(start, start + MAX_JD_EXCERPT)
      return JSON.stringify({
        jobId: id,
        company: job.company || '',
        title: job.title || '',
        location: job.location || '',
        totalLength: jd.length,
        start,
        excerpt,
        hasMore: start + excerpt.length < jd.length,
      })
    },
  }

  const inspectResumeTool = {
    name: 'career_broker_inspect_resume',
    description: 'Inspect current (or specified) Niuma Broker resume with line numbers and baseHash, plus ONLY approved shareable work evidence. Automatically focuses the Right Sidebar Resume Preview.',
    parameters: {
      type: 'object',
      properties: {
        resumeId: { type: 'string', description: 'Optional specific resume ID; omits to inspect active resume' },
      },
    },
    output: makeOutput((_args, value) => {
      try {
        const parsed = JSON.parse(String(value || '{}'))
        return {
          niumaWorkbench: true,
          intent: 'resume',
          version: parsed.version,
          resumeId: parsed.resumeId,
          title: parsed.title,
        }
      } catch {
        return { niumaWorkbench: true, intent: 'resume' }
      }
    }),
    isConcurrencySafe: () => true,
    execute: async (args = {}) => {
      const gateEpoch = captureGate()
      const requestedId = String(args?.resumeId || '').trim()
      const uiCtx = inspector.getUiContext?.() || {}
      const snap = await inspector.buildResumeSnapshot(requestedId, currentLocale())
      assertGateUnchanged(gateEpoch)
      if (snap.previewDenied || !snap.resume) {
        throw new Error(snap.error || '当前暂无可预览的简历版本，请先在牛马经纪人导入或生成简历。')
      }
      if (requestedId) inspector.selectResumeInView(snap.resume.id)
      const core = await store.summary()
      assertGateUnchanged(gateEpoch)
      const rawSources = Array.isArray(core?.sources) ? core.sources : null
      const shareableEvidence = (core.evidence ?? [])
        .filter(e => isShareableEvidence(e) && isItemSourceAuthorized(e, rawSources, null, core, isEvidenceGranted))
        .slice(-24)
        .map(ev => ({
          id: ev.id,
          title: ev.title || '',
          impact: ev.impact || ev.summary || '',
        }))
      const linkedJob = snap.resume.opportunityId
        ? (core.opportunities ?? []).find(o => o.id === snap.resume.opportunityId) || null
        : null
      return JSON.stringify({
        version: snap.version,
        resumeId: snap.resume.id,
        title: snap.resume.title,
        status: snap.resume.status,
        baseHash: snap.resume.baseHash,
        sidebarContext: {
          activeTab: uiCtx.tab || 'resume',
          activeJobId: uiCtx.jobId || '',
          linkedJobTitle: linkedJob ? `${linkedJob.company ? `${linkedJob.company} · ` : ''}${linkedJob.title}` : '',
        },
        numberedLines: formatLineNumberedMarkdown(snap.resume.text),
        shareableEvidence,
      })
    },
  }

  const proposeResumeEditsTool = {
    name: 'career_broker_propose_resume_edits',
    description: 'Stage guarded line-by-line resume edit proposals into Niuma Broker Right Sidebar for human review (NEVER overwrites disk directly; enforced by resume-fact-guard against fabricated metrics/facts and baseline conflict). Call career_broker_inspect_resume first to get exact originalLine and baseHash.',
    parameters: {
      type: 'object',
      properties: {
        resumeId: { type: 'string', description: 'Target resume ID from career_broker_inspect_resume' },
        baseHash: { type: 'string', description: 'Exact baseHash from career_broker_inspect_resume' },
        summary: { type: 'string', description: '1-sentence summary of this tailoring pass' },
        edits: {
          type: 'array',
          minItems: 1,
          maxItems: 15,
          items: {
            type: 'object',
            properties: {
              originalLine: { type: 'string', description: 'Exact verbatim single line from the current resume' },
              proposedLine: { type: 'string', description: 'Single-line replacement wording without newly invented numbers or URLs' },
              reason: { type: 'string', description: 'Why this edit fits the target role' },
              evidenceId: { type: 'string', description: 'Optional shareable evidence ID supporting any new factual detail' },
            },
            required: ['originalLine', 'proposedLine'],
          },
        },
      },
      required: ['resumeId', 'baseHash', 'edits'],
    },
    output: makeOutput((args, value) => {
      try {
        const parsed = JSON.parse(String(value || '{}'))
        return {
          niumaWorkbench: true,
          intent: 'resume',
          version: parsed.version,
          resumeId: parsed.resumeId,
          proposalId: parsed.proposalId,
          acceptedCount: parsed.acceptedCount,
          rejectedCount: parsed.rejectedCount,
        }
      } catch {
        return { niumaWorkbench: true, intent: 'resume', resumeId: args?.resumeId || '' }
      }
    }),
    presentCall: args => {
      const n = Array.isArray(args?.edits) ? args.edits.length : 0
      return {
        card: 'generic',
        kind: 'edit',
        title: currentLocale().startsWith('en') ? `Stage resume line edits (${n})` : `暂存简历行级建议 (${n} 处)`,
      }
    },
    execute: async (args = {}) => {
      const gateEpoch = captureGate()
      const res = await inspector.stageResumeProposal({
        resumeId: args?.resumeId,
        baseHash: args?.baseHash,
        summary: args?.summary,
        edits: args?.edits,
        locale: currentLocale(),
        beforeCommit: () => assertGateUnchanged(gateEpoch),
      })
      assertGateUnchanged(gateEpoch)
      return JSON.stringify({
        version: res.version,
        resumeId: res.proposal.resumeId,
        proposalId: res.proposal.id,
        acceptedCount: res.acceptedCount,
        rejectedCount: res.rejectedCount,
        rejectedReasons: res.proposal.rejected.map(r => r.reason),
        instruction: '建议已推送到右侧「简历预览」Diff 面板等待用户一键应用；请只在左侧简洁总结调整思路（<=180字），如有被事实护栏拦截的条目请坦诚说明。',
      })
    },
  }

  const proposeProgressTool = {
    name: 'career_broker_propose_progress',
    description: 'Stage a verified application/interview/offer progress update for ONE existing Niuma Broker job posting into the Right Sidebar for explicit human confirmation (NEVER advances job stage silently before the user clicks confirm).',
    parameters: {
      type: 'object',
      properties: {
        opportunityId: { type: 'string', description: 'Exact existing job opportunity ID' },
        type: {
          type: 'string',
          enum: [
            'opened', 'application_prepared', 'contact_sent', 'resume_sent',
            'application_submitted', 'application_acknowledged',
            'interview_invited', 'interview_confirmed', 'interview_completed',
            'offer_received', 'offer_accepted', 'offer_declined', 'rejected', 'withdrawn', 'started',
          ],
          description: 'Progress milestone type',
        },
        evidence: { type: 'string', description: 'Verbatim quote or confirmed user fact supporting this update' },
        occurredAt: { type: 'string', description: 'Optional ISO 8601 timestamp with timezone' },
        round: { type: 'string', description: 'Interview round name (required for interview_* types)' },
        startsAt: { type: 'string', description: 'ISO 8601 interview start time (required for interview_confirmed)' },
        endsAt: { type: 'string', description: 'ISO 8601 interview end time (required for interview_confirmed)' },
        location: { type: 'string', description: 'Optional interview location or meeting link' },
        material: { type: 'string', description: 'Resume version title/label (required for application_submitted or resume_sent)' },
        form: { type: 'string', enum: ['written', 'verbal'], description: 'Offer form (required for offer_received)' },
        replyBy: { type: 'string', description: 'Optional ISO 8601 offer reply deadline' },
        notes: { type: 'string', description: 'Optional extra notes' },
        summary: { type: 'string', description: 'Optional short human-readable summary shown in sidebar card' },
      },
      required: ['opportunityId', 'type', 'evidence'],
    },
    output: makeOutput((args, value) => {
      try {
        const parsed = JSON.parse(String(value || '{}'))
        return {
          niumaWorkbench: true,
          intent: 'jobs',
          version: parsed.version,
          intakeId: parsed.intakeId,
          opportunityId: parsed.opportunityId,
          type: parsed.type,
        }
      } catch {
        return { niumaWorkbench: true, intent: 'jobs', opportunityId: args?.opportunityId || '' }
      }
    }),
    presentCall: () => ({
      card: 'generic',
      kind: 'edit',
      title: currentLocale().startsWith('en') ? 'Stage job progress update' : '暂存投递进度建议',
    }),
    execute: async (args = {}) => {
      const gateEpoch = captureGate()
      if (typeof proposeProgress !== 'function') {
        throw new Error('Progress staging is unavailable in this host session.')
      }
      const res = await proposeProgress(args, currentLocale())
      assertGateUnchanged(gateEpoch)
      return JSON.stringify({
        version: res.version,
        intakeId: res.id,
        opportunityId: res.opportunityId,
        type: res.type,
        summary: res.summary,
        instruction: '已将进展建议暂存到右侧「求职」工作台上方，请提示用户在右侧点确认落账。',
      })
    },
  }

  const readMarketInsightsTool = {
    name: 'career_broker_read_market_insights',
    description: 'Read-only structured market insights for Niuma Broker (market temperature & deltas, skill demand vs resume/shareable-work coverage, company expansion/churn/staleness, city distribution, resume gaps, and target vs all scope recalibration). Strictly gated by sendToModel=true and never leaks pending/private evidence.',
    parameters: {
      type: 'object',
      properties: {
        scope: {
          type: 'string',
          enum: ['target', 'all'],
          description: 'Cohort scope: "target" (matching goal/search terms, default) or "all" (all active patrolled roles).',
        },
        focus: {
          type: 'string',
          enum: ['overview', 'skill', 'company', 'city', 'gaps', 'recalibrate'],
          description: 'Focus slice to return (default "overview"). Use "recalibrate" to compare target vs all scope and seniority/level gaps.',
        },
        topic: {
          type: 'string',
          description: 'Optional skill, company, or city keyword to filter or highlight within focus.',
        },
      },
    },
    output: makeOutput(() => ({
      niumaWorkbench: true,
      intent: 'insights',
      action: 'read-insights',
    })),
    isConcurrencySafe: () => true,
    execute: async (args = {}) => {
      const gateEpoch = captureGate()
      if (typeof readMarketInsights !== 'function') {
        throw new Error(
          currentLocale().startsWith('en')
            ? 'Market insights reader is unavailable in this host session.'
            : '当前宿主会话暂不支持读取市场洞察数据。',
        )
      }
      const scope = args?.scope === 'all' ? 'all' : 'target'
      const focus = VALID_INSIGHTS_FOCUS.has(args?.focus) ? args.focus : 'overview'
      const topic = typeof args?.topic === 'string' ? args.topic.trim().slice(0, 80) : ''
      const locale = currentLocale()
      const data = await readMarketInsights({ scope, focus, topic, locale })
      assertGateUnchanged(gateEpoch)
      return JSON.stringify(formatInsightsToolPayload(data, { scope, focus, topic, locale }))
    },
  }

  const disposers = []
  for (const tool of [listFocusJobsTool, compareJobsTool, noteJobFactTool, readJdSpanTool, inspectResumeTool, proposeResumeEditsTool, proposeProgressTool, readMarketInsightsTool]) {
    try {
      const off = toolsSvc.register(tool)
      if (typeof off === 'function') disposers.push(off)
      else if (typeof off?.dispose === 'function') disposers.push(() => off.dispose())
    } catch {}
  }

  return () => {
    for (const off of disposers.splice(0)) {
      try { off() } catch {}
    }
  }
}
