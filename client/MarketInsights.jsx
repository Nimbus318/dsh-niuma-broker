import React from 'react'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import { AiTraceCard, useTrackedOperation } from './AiActivity.jsx'
import CompanyAvatar from './CompanyAvatar.jsx'
import { DeepSeekMark, EmptySearchEmblem, FitTargetEmblem, IntelEmblem, JourneyBadgeEmblem, PatrolEmblem, ResumeChipBadge } from './Emblems.jsx'
import { readableDate } from './shared.js'
import { useI18n } from './i18n.jsx'
import { appendCityToGoal } from '../src/jobs-deck.mjs'
import { readProfileSession, subscribeProfileChange, writeProfileSession } from './profile-storage.js'

const list = value => (Array.isArray(value) ? value : [])

function heatTone(heat) {
  if (heat === 'surging') return 'warning'
  if (heat === 'baseline') return 'neutral'
  return 'info'
}

function heatLabel(heat, t) {
  if (heat === 'surging') return t('insights.heatSurging')
  if (heat === 'baseline') return t('insights.heatBaseline')
  return t('insights.heatHot')
}

function buildStudyPrompt({ topic, why, howInCurrentJob, goal, locale }) {
  if (locale === 'en') {
    return [
      `I want to build practical depth in "${topic}" while working in my current role.`,
      goal ? `Target direction: ${goal}.` : '',
      why ? `Why employers ask for it: ${why}` : '',
      howInCurrentJob ? `Suggested angle at work: ${howInCurrentJob}` : '',
      'Help me break down what matters most in practice and design a realistic 1-2 week deliverable I can own.',
    ].filter(Boolean).join('\n')
  }
  return [
    `我想结合目前在做的日常工作，顺手把「${topic}」这块经历补扎实。`,
    goal ? `我关注的方向：${goal}。` : '',
    why ? `岗位看重的原因：${why}` : '',
    howInCurrentJob ? `可切入的日常做法：${howInCurrentJob}` : '',
    '请帮我拆解这块最看重什么真实经验，并设计一个 1～2 周内就能在工作中顺手落地的小目标。',
  ].filter(Boolean).join('\n')
}

function buildResumeWeavePrompt({ title, detail, locale }) {
  if (locale === 'en') {
    return `Please weave my approved work experience related to "${title}" into my default master resume concisely without fabricating facts.${detail ? ` Context: ${detail}` : ''}`
  }
  return `请结合我已确认的工作成果中与「${title}」相关的真实经历，帮我自然补进默认简历里，严格基于已有事实不编造。${detail ? `参考信息：${detail}` : ''}`
}

function buildRecordFactPrompt({ skill, goal, locale }) {
  if (locale === 'en') {
    return `Several matching roles highlight "${skill}"${goal ? ` (${goal})` : ''}. Briefly ask me what I actually did and what verifiable result I achieved, so we can save it as a private work note only visible to me.`
  }
  return `有几个很对口的岗位都重点提到了「${skill}」。请用两三句话帮我确认我到底做过什么、有没有可核实的结果和出处，再记成一条仅自己可见的工作事实。`
}

export default function MarketInsights({
  state,
  act,
  busy,
  onExploreJobs,
  onOpenJobs,
  onOpenResume,
  onResumeWithPrompt,
  onStartSession,
  onSources,
}) {
  const { t, locale } = useI18n()
  const [scope, setScope] = React.useState('target') // 'target' | 'all'
  const [strategyTab, setStrategyTab] = React.useState('align') // 'align' | 'trends' | 'tiers'
  const [companyExpanded, setCompanyExpanded] = React.useState(false)
  const [cityExpanded, setCityExpanded] = React.useState(false)
  const [addingCityId, setAddingCityId] = React.useState('')
  const [strategyCollapsed, setStrategyCollapsedState] = React.useState(() => readProfileSession('insightBriefCollapsed') !== '0')
  React.useEffect(() => subscribeProfileChange(() => {
    setStrategyCollapsedState(readProfileSession('insightBriefCollapsed') !== '0')
  }), [])
  const setStrategyCollapsed = React.useCallback(next => {
    setStrategyCollapsedState(cur => {
      const val = typeof next === 'function' ? next(cur) : Boolean(next)
      writeProfileSession('insightBriefCollapsed', val ? '1' : '0')
      return val
    })
  }, [])

  const radar = state?.marketRadar ?? null
  const config = state?.config ?? {}
  const stats = radar?.[scope] ?? radar?.target ?? null
  const targetStats = radar?.target ?? null
  const allStats = radar?.all ?? null
  const v3 = stats?.v3 ?? null
  const reportEntry = radar?.reports?.[scope] ?? null
  const report = reportEntry?.report ?? null

  const evidenceSourceById = React.useMemo(() => {
    const map = new Map()
    for (const item of list(state?.evidence)) {
      if (item?.id && item?.sourceId) map.set(item.id, item.sourceId)
    }
    return map
  }, [state?.evidence])

  const insightOp = useTrackedOperation(act, {
    scopeKey: `market-insight:${scope}`,
    nonBlocking: true,
    serverOps: state?.activeOperations,
  })

  const fallbackRunningActivity = React.useMemo(() => {
    if (!radar?.running) return null
    const serverMatch = list(state?.activeOperations).find(op => op?.kind === 'market-insight')
    if (serverMatch) return serverMatch
    return {
      kind: 'market-insight',
      phase: 'trends',
      detail: t('insights.generatingTraceTitle'),
      startedAt: Date.now(),
    }
  }, [radar?.running, state?.activeOperations, t])

  const liveActivity = (insightOp.activity && insightOp.activity.phase !== 'ready')
    ? insightOp.activity
    : fallbackRunningActivity

  const running = insightOp.running || Boolean(radar?.running)
  const totalActiveCount = allStats?.activeCount ?? stats?.activeCount ?? 0
  const hasAnyJobs = totalActiveCount > 0 || (v3?.companyFit?.items?.length ?? v3?.companyPulse?.items?.length ?? 0) > 0

  const runInsight = async () => {
    if (running) return
    setStrategyCollapsed(false)
    await insightOp.run(
      'market-insight',
      { scope, force: true },
      {
        kind: 'market-insight',
        label: scope === 'target' ? t('insights.scopeTarget') : t('insights.scopeAll'),
        toast: t('insights.toastUpdated'),
      },
    )
  }

  const jumpToTermJobs = (term, explicitIds = null) => {
    const ids = Array.isArray(explicitIds) && explicitIds.length > 0 ? explicitIds : []
    if (ids.length > 0) onExploreJobs?.({ label: term, ids })
    else onExploreJobs?.({ query: term })
  }

  const hasReportBody = Boolean(
    report && (
      list(report.hotTrends).length > 0
      || list(report.requirementProfile?.baseline).length > 0
      || list(report.requirementProfile?.differentiators).length > 0
      || Boolean(report.personalAlignment?.verdict)
      || list(report.personalAlignment?.strengths).length > 0
      || list(report.personalAlignment?.hiddenGems).length > 0
      || list(report.personalAlignment?.gaps).length > 0
    ),
  )

  if (radar?.loading && !stats) {
    return (
      <div className="ca-insights-screen" data-surface="insights">
        <div className="ca-dsh-page-head">
          <div className="ca-insights-head-left">
            <h2>{t('insights.title')}</h2>
          </div>
        </div>
        <div className="ca-loading-shell" role="status" aria-label={t('insights.loadingRadar')}>
          <div className="ca-loading-caption">{t('insights.loadingRadar')}</div>
          <div className="ca-skeleton-card is-tall">
            <div className="ca-skeleton-bar is-title" />
            <div className="ca-skeleton-bar is-wide" />
            <div className="ca-skeleton-bar is-mid" />
          </div>
        </div>
      </div>
    )
  }

  if (!hasAnyJobs) {
    return (
      <div className="ca-insights-screen" data-surface="insights">
        <div className="ca-dsh-page-head">
          <div className="ca-insights-head-left">
            <h2>{t('insights.title')}</h2>
          </div>
        </div>
        <div className="ca-insights-empty">
          <div className="ca-jobs-empty-art" aria-hidden="true">
            <EmptySearchEmblem size={56} emptyCatalog />
          </div>
          <h3>{t('insights.emptyTitle')}</h3>
          <p>{t('insights.emptyDesc')}</p>
          <div className="ca-inline">
            <Button variant="primary" size="sm" onClick={() => onOpenJobs?.()}>
              {t('insights.emptyGoJobs')}
            </Button>
            <Button variant="outline" size="sm" onClick={() => onSources?.('')}>
              {t('insights.emptyCheckWatch')}
            </Button>
          </div>
        </div>
      </div>
    )
  }

  const meta = v3?.meta ?? {
    evaluatedCount: 0,
    evaluatedD2: 0,
    totalOpenCount: stats?.activeCount ?? 0,
    jdCount: stats?.jdCount ?? 0,
    hasResume: Boolean(stats?.coverageSummary?.hasResume),
    resumeTooShort: false,
    pendingEvidenceCount: 0,
  }
  const funnel = v3?.funnel ?? {
    openCount: stats?.activeCount ?? meta.totalOpenCount ?? 0,
    evaluatedCount: meta.evaluatedCount ?? 0,
    topCount: 0,
    goodCount: 0,
    fitCount: 0,
    inProgressCount: 0,
    newFit7dCount: 0,
    evaluatedIds: [],
    fitIds: [],
    inProgressIds: [],
    newFit7dIds: [],
  }
  const companyFit = v3?.companyFit ?? {
    items: list(v3?.companyPulse?.items).map(c => ({
      company: c.company,
      sampleUrl: c.sampleUrl || '',
      openNow: c.openNow ?? 0,
      evaluatedCount: 0,
      topCount: 0,
      goodCount: c.fitOpened28d ?? 0,
      fitCount: c.fitOpened28d ?? 0,
      lowSample: false,
      fitJobIds: [],
      allJobIds: [],
    })),
    totalCompanies: v3?.companyPulse?.totalCompanies ?? 0,
    hasEvaluated: false,
    maxBarValue: Math.max(1, ...list(v3?.companyPulse?.items).map(c => c.openNow ?? 0)),
  }
  const cityFit = v3?.cityFit ?? {
    items: [],
    totalCities: 0,
    hasCityFilter: false,
    hasEvaluated: false,
    maxBarValue: 1,
    offTargetHighlight: null,
  }
  const skillBars = v3?.skillBars ?? {
    items: list(stats?.topSkills).slice(0, 8).map(s => ({
      id: s.id,
      label: s.label,
      count: s.count,
      pct: s.pct,
      coverage: s.coverage || 'gap',
      evidenceTitle: s.matchedEvidence?.[0]?.title || '',
      jobIds: list(s.jobIds),
    })),
    maxCount: Math.max(1, ...list(stats?.topSkills).slice(0, 8).map(s => s.count ?? 0)),
  }
  const visibleCompanies = companyExpanded ? companyFit.items : companyFit.items.slice(0, 6)
  const hiddenCompanyCount = Math.max(0, companyFit.items.length - 6)
  const visibleCities = cityExpanded ? cityFit.items : cityFit.items.slice(0, 6)
  const hiddenCityCount = Math.max(0, cityFit.items.length - 6)
  const nextAction = v3?.nextAction ?? { kind: 'need_eval' }
  const canGenerateAi = (stats?.jdCount ?? 0) > 0

  const handleAddTargetCity = async city => {
    if (!city?.addToken || addingCityId) return
    const nextGoal = appendCityToGoal(config.goal, city.addToken)
    if (nextGoal === String(config.goal || '').trim()) return
    setAddingCityId(city.id)
    try {
      await act('configure', { config: { goal: nextGoal } }, t('insights.cityAddedToast', { city: city.label }))
    } finally {
      setAddingCityId('')
    }
  }

  const renderNextActionCard = () => {
    if (nextAction.kind === 'work_gem') {
      const leadEvidence = list(stats?.coverageSummary?.hiddenGemSkills)?.[0]?.matchedEvidence?.[0]
      const weaveWorkGem = () => {
        const leadSourceId = leadEvidence?.sourceId || (leadEvidence?.id ? evidenceSourceById.get(leadEvidence.id) : '')
        const sourceIds = leadSourceId ? [leadSourceId] : []
        const prompt = buildResumeWeavePrompt({
          title: nextAction.evidenceTitle || nextAction.skillLabel,
          detail: nextAction.skillLabel,
          locale,
        })
        onResumeWithPrompt?.(sourceIds.length ? { text: prompt, sourceIds } : prompt)
      }
      return (
        <section className="ca-ins-v3-focus is-warm" aria-label={t('insights.nextActionAria')}>
          <div className="ca-ins-v3-focus-copy">
            <span className="ca-ins-v3-focus-kicker">{t('insights.nextActionLabel')}</span>
            <h3>{t('insights.nextWorkGemTitle', { evidence: nextAction.evidenceTitle })}</h3>
            <p>{t('insights.nextWorkGemDesc', { count: nextAction.jobCount, skill: nextAction.skillLabel })}</p>
          </div>
          <div className="ca-ins-v3-focus-actions">
            <Button variant="primary" size="sm" onClick={weaveWorkGem}>
              {t('insights.weaveIntoResume')}
            </Button>
            {list(nextAction.jobIds).length > 0 && (
              <Button variant="outline" size="sm" onClick={() => jumpToTermJobs(nextAction.skillLabel, nextAction.jobIds)}>
                {t('insights.viewMatchedJobs', { count: list(nextAction.jobIds).length })}
              </Button>
            )}
          </div>
        </section>
      )
    }

    if (nextAction.kind === 'missing_proof') {
      return (
        <section className="ca-ins-v3-focus is-warm" aria-label={t('insights.nextActionAria')}>
          <div className="ca-ins-v3-focus-copy">
            <span className="ca-ins-v3-focus-kicker">{t('insights.nextActionLabel')}</span>
            <h3>{t('insights.nextMissingTitle', { count: nextAction.jobCount, quote: nextAction.quoteText })}</h3>
            <p>{t('insights.nextMissingDesc', { companies: nextAction.companyCount })}</p>
          </div>
          <div className="ca-ins-v3-focus-actions">
            {typeof onStartSession === 'function' && (
              <Button
                variant="primary"
                size="sm"
                onClick={() => onStartSession(buildRecordFactPrompt({ skill: nextAction.quoteText, goal: config.goal, locale }))}
              >
                {t('insights.recordFactBtn')}
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => jumpToTermJobs(nextAction.quoteText, nextAction.jobIds)}>
              {t('insights.viewMatchedJobs', { count: nextAction.jobCount })}
            </Button>
          </div>
        </section>
      )
    }

    if (nextAction.kind === 'new_fit_roles') {
      return (
        <section className="ca-ins-v3-focus" aria-label={t('insights.nextActionAria')}>
          <div className="ca-ins-v3-focus-copy">
            <span className="ca-ins-v3-focus-kicker">{t('insights.nextActionLabel')}</span>
            <h3>{t('insights.nextNewFitTitle', { count: nextAction.jobCount })}</h3>
            <p>{list(nextAction.companies).join(' · ') || t('insights.nextNewFitDesc', { companies: String(nextAction.companyCount || 1) })}</p>
          </div>
          <div className="ca-ins-v3-focus-actions">
            <Button variant="primary" size="sm" onClick={() => jumpToTermJobs(t('insights.nextNewFitShort'), nextAction.jobIds)}>
              {t('insights.viewMatchedJobs', { count: nextAction.jobCount })}
            </Button>
          </div>
        </section>
      )
    }

    if (nextAction.kind === 'need_resume') {
      return (
        <section className="ca-ins-v3-focus" aria-label={t('insights.nextActionAria')}>
          <div className="ca-ins-v3-focus-copy">
            <span className="ca-ins-v3-focus-kicker">{t('insights.nextActionLabel')}</span>
            <h3>{nextAction.resumeTooShort ? t('insights.nextResumeShortTitle') : t('insights.nextNoResumeTitle')}</h3>
            <p>{nextAction.resumeTooShort ? t('insights.nextResumeShortDesc') : t('insights.nextNoResumeDesc')}</p>
          </div>
          <div className="ca-ins-v3-focus-actions">
            <Button variant="primary" size="sm" onClick={() => onOpenResume?.()}>
              {nextAction.resumeTooShort ? t('insights.editResumeBtn') : t('insights.goImportResumeBtn')}
            </Button>
          </div>
        </section>
      )
    }

    if (nextAction.kind === 'ready_to_apply') {
      return null
    }

    if (nextAction.kind === 'level_gap_focus') {
      return (
        <section className="ca-ins-v3-focus" aria-label={t('insights.nextActionAria')}>
          <div className="ca-ins-v3-focus-copy">
            <span className="ca-ins-v3-focus-kicker">{t('insights.nextActionLabel')}</span>
            <h3>{t('insights.nextLevelGapTitle', { count: nextAction.jobCount })}</h3>
            <p>{t('insights.nextLevelGapDesc')}</p>
          </div>
          <div className="ca-ins-v3-focus-actions">
            <Button variant="primary" size="sm" onClick={() => jumpToTermJobs(t('insights.bucketLevel'), nextAction.jobIds)}>
              {t('insights.viewMatchedJobs', { count: nextAction.jobCount })}
            </Button>
          </div>
        </section>
      )
    }

    if (nextAction.kind === 'thin_proof_focus') {
      return (
        <section className="ca-ins-v3-focus is-warm" aria-label={t('insights.nextActionAria')}>
          <div className="ca-ins-v3-focus-copy">
            <span className="ca-ins-v3-focus-kicker">{t('insights.nextActionLabel')}</span>
            <h3>{t('insights.nextThinProofTitle', { count: nextAction.jobCount })}</h3>
            <p>{t('insights.nextThinProofDesc')}</p>
          </div>
          <div className="ca-ins-v3-focus-actions">
            <Button variant="primary" size="sm" onClick={() => jumpToTermJobs(t('insights.bucketMissing'), nextAction.jobIds)}>
              {t('insights.viewMatchedJobs', { count: nextAction.jobCount })}
            </Button>
          </div>
        </section>
      )
    }

    if (nextAction.kind === 'need_boards') {
      return (
        <section className="ca-ins-v3-focus" aria-label={t('insights.nextActionAria')}>
          <div className="ca-ins-v3-focus-copy">
            <span className="ca-ins-v3-focus-kicker">{t('insights.nextActionLabel')}</span>
            <h3>{t('insights.emptyTitle')}</h3>
            <p>{t('insights.emptyDesc')}</p>
          </div>
          <div className="ca-ins-v3-focus-actions">
            <Button variant="primary" size="sm" onClick={() => onOpenJobs?.()}>
              {t('insights.emptyGoJobs')}
            </Button>
          </div>
        </section>
      )
    }

    return (
      <section className="ca-ins-v3-focus" aria-label={t('insights.nextActionAria')}>
        <div className="ca-ins-v3-focus-copy">
          <span className="ca-ins-v3-focus-kicker">{t('insights.nextActionLabel')}</span>
          <h3>{nextAction.staleOnly ? t('insights.nextStaleEvalTitle') : t('insights.nextNeedEvalTitle')}</h3>
          <p>{nextAction.staleOnly ? t('insights.nextStaleEvalDesc') : t('insights.nextNeedEvalDesc')}</p>
        </div>
        <div className="ca-ins-v3-focus-actions">
          <Button variant="primary" size="sm" onClick={() => onOpenJobs?.()}>
            {t('insights.goEvaluateJobsBtn')}
          </Button>
        </div>
      </section>
    )
  }

  return (
    <div className="ca-insights-screen" data-surface="insights">
      <div className="ca-dsh-page-head">
        <div className="ca-insights-head-left">
          <h2>{t('insights.title')}</h2>
          <div className="ca-lens-pills" role="tablist" aria-label={t('insights.scopeAria')}>
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'target'}
              className={`ca-lens-pill${scope === 'target' ? ' is-active' : ''}`}
              onClick={() => setScope('target')}
            >
              {t('insights.scopeTarget')} <b>{targetStats?.fallbackToAll ? (targetStats?.qualifyingCount ?? 0) : (targetStats?.activeCount ?? 0)}</b>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'all'}
              className={`ca-lens-pill${scope === 'all' ? ' is-active' : ''}`}
              onClick={() => setScope('all')}
            >
              {t('insights.scopeAll')} <b>{allStats?.activeCount ?? 0}</b>
            </button>
          </div>
          <span className="ca-tip-anchor ca-ins-help-anchor">
            <button
              type="button"
              className="ca-ins-help-trigger"
              aria-label={t('insights.scopeHelpAria')}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <circle cx="8" cy="8" r="6.35" stroke="currentColor" strokeWidth="1.35" />
                <path d="M6.35 6.1a1.72 1.72 0 0 1 3.3.66c0 1.02-1.15 1.32-1.45 1.88-.12.2-.15.4-.15.62" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
                <circle cx="8" cy="11.45" r="0.8" fill="currentColor" />
              </svg>
            </button>
            <span className="ca-tip-pop is-left ca-ins-help-pop" role="tooltip">
              <strong>{t('insights.scopeHelpTitle')}</strong>
              <span>{t('insights.scopeHelpBody')}</span>
            </span>
          </span>
        </div>
        <div className="ca-inline">
          <span className="ca-tip-anchor ca-ins-basis-anchor">
            <button
              type="button"
              className={`ca-sb-inline-chip ca-ins-basis-chip${radar?.basisResume?.title ? '' : ' is-empty'}`}
              data-kind="niuma-resume"
              aria-label={radar?.basisResume?.title
                ? t('insights.basisResumeJumpTitle', { title: radar.basisResume.title })
                : t('insights.noBasisResumeShort')}
              onClick={() => onOpenResume?.(radar?.basisResume?.id || undefined)}
            >
              <ResumeChipBadge size={14} />
              <span className="ca-sb-inline-chip-text">
                {radar?.basisResume?.title || t('insights.noBasisResumeShort')}
              </span>
            </button>
            <span className="ca-tip-pop is-right ca-ins-basis-pop" role="tooltip">
              <strong>
                {radar?.basisResume?.title
                  ? t('insights.basisResumeJumpTitle', { title: radar.basisResume.title })
                  : t('insights.noBasisResumeShort')}
              </strong>
              {meta.lastEvaluatedAt && (
                <span>{t('insights.updatedAt', { time: readableDate(meta.lastEvaluatedAt, config.timezone, locale) })}</span>
              )}
            </span>
          </span>
          <Button
            variant={hasReportBody ? 'outline' : 'primary'}
            size="sm"
            className="ca-nowrap-btn"
            disabled={running || Boolean(busy) || !canGenerateAi}
            onClick={() => void runInsight()}
          >
            {running
              ? t('insights.generating')
              : (hasReportBody ? t('insights.refreshReport') : t('insights.generateReport'))}
          </Button>
        </div>
      </div>

      {(meta.resumeTooShort || meta.pendingEvidenceCount > 0) && (
        <div className="ca-ins-v3-status-strip" role="status">
          <div className="ca-inline">
            {meta.resumeTooShort && (
              <button type="button" className="ca-text-button" onClick={() => onOpenResume?.(radar?.basisResume?.id || undefined)}>
                {t('insights.resumeTooShortLink')}
              </button>
            )}
            {meta.pendingEvidenceCount > 0 && (
              <button type="button" className="ca-text-button" onClick={() => onOpenResume?.()}>
                {t('insights.pendingWorkNotesLink', { count: meta.pendingEvidenceCount })}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Top Market Overview Dock with Bespoke Emblems */}
      <section className="ca-ins-funnel" aria-label={t('insights.funnelAria')}>
        <div className="ca-ins-funnel-steps">
          <button
            type="button"
            className="ca-ins-funnel-step"
            onClick={() => onOpenJobs?.()}
          >
            <span className="ca-ins-funnel-emblem">
              <PatrolEmblem size={30} active={funnel.openCount > 0} />
            </span>
            <span className="ca-ins-funnel-copy">
              <span className="ca-ins-funnel-label">{(scope === 'target' && !stats?.fallbackToAll) ? t('insights.funnelTargetOpen') : t('insights.funnelOpen')}</span>
              <strong className="ca-ins-funnel-val">{funnel.openCount.toLocaleString()}</strong>
              <span className="ca-ins-funnel-sub">
                {companyFit.totalCompanies > 0 ? t('insights.funnelOpenSub', { count: companyFit.totalCompanies }) : '\u00A0'}
              </span>
            </span>
          </button>
          <span className="ca-ins-funnel-arrow" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
              <path d="M2 10h13m-3.2-3.2L15.4 10l-3.6 3.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          <button
            type="button"
            className="ca-ins-funnel-step"
            onClick={() => (
              funnel.evaluatedIds.length > 0
                ? jumpToTermJobs(t('insights.funnelEvaluated'), funnel.evaluatedIds)
                : onOpenJobs?.()
            )}
          >
            <span className="ca-ins-funnel-emblem">
              <IntelEmblem size={30} active={funnel.evaluatedCount > 0} />
            </span>
            <span className="ca-ins-funnel-copy">
              <span className="ca-ins-funnel-label">{t('insights.funnelEvaluated')}</span>
              <strong className="ca-ins-funnel-val">{funnel.evaluatedCount.toLocaleString()}</strong>
              <span className="ca-ins-funnel-sub">
                {funnel.openCount > 0
                  ? (funnel.evaluatedCount >= funnel.openCount
                    ? t('insights.funnelEvalSubAll')
                    : t('insights.funnelEvalSubPct', { pct: Math.round((funnel.evaluatedCount / funnel.openCount) * 100) }))
                  : '\u00A0'}
              </span>
            </span>
          </button>
          <span className="ca-ins-funnel-arrow" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
              <path d="M2 10h13m-3.2-3.2L15.4 10l-3.6 3.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          <button
            type="button"
            className="ca-ins-funnel-step is-highlight"
            onClick={() => (
              funnel.fitIds.length > 0
                ? jumpToTermJobs(t('insights.funnelFit'), funnel.fitIds)
                : onOpenJobs?.()
            )}
          >
            <span className="ca-ins-funnel-emblem">
              <FitTargetEmblem size={30} />
            </span>
            <span className="ca-ins-funnel-copy">
              <span className="ca-ins-funnel-label">{t('insights.funnelFit')}</span>
              <strong className="ca-ins-funnel-val">{funnel.fitCount.toLocaleString()}</strong>
              <span className="ca-ins-funnel-sub">
                {funnel.fitCount > 0
                  ? t('insights.funnelFitSub', { top: funnel.topCount, good: funnel.goodCount })
                  : '\u00A0'}
              </span>
            </span>
          </button>
          <span className="ca-ins-funnel-arrow" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
              <path d="M2 10h13m-3.2-3.2L15.4 10l-3.6 3.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          <button
            type="button"
            className={`ca-ins-funnel-step${funnel.inProgressCount > 0 ? ' is-progress' : ''}`}
            onClick={() => (
              funnel.inProgressIds.length > 0
                ? jumpToTermJobs(t('insights.funnelProgress'), funnel.inProgressIds)
                : onOpenJobs?.()
            )}
          >
            <span className="ca-ins-funnel-emblem">
              <JourneyBadgeEmblem size={30} active={funnel.inProgressCount > 0} />
            </span>
            <span className="ca-ins-funnel-copy">
              <span className="ca-ins-funnel-label">{t('insights.funnelProgress')}</span>
              <strong className="ca-ins-funnel-val">{funnel.inProgressCount.toLocaleString()}</strong>
              <span className="ca-ins-funnel-sub">
                {funnel.inProgressCount > 0 ? t('insights.funnelProgressSub') : t('insights.funnelProgressSubEmpty')}
              </span>
            </span>
          </button>
        </div>
        {(funnel.newFit7dCount > 0 || funnel.evaluatedCount === 0) && (
          <div className="ca-ins-funnel-aside">
            {funnel.newFit7dCount > 0 && (
              <button
                type="button"
                className="ca-ins-fresh-pill"
                onClick={() => jumpToTermJobs(t('insights.nextNewFitShort'), funnel.newFit7dIds)}
              >
                {t('insights.funnelNewFit7d', { count: funnel.newFit7dCount })}
              </button>
            )}
            {funnel.evaluatedCount === 0 && (
              <Button variant="outline" size="sm" onClick={() => onOpenJobs?.()}>
                {t('insights.funnelEvalMore')}
              </Button>
            )}
          </div>
        )}
      </section>

      {liveActivity && (
        <AiTraceCard
          activity={liveActivity}
          title={liveActivity.phase === 'error' ? t('insights.generateFailed') : t('insights.generatingTraceTitle')}
          onDismiss={insightOp.dismiss}
        />
      )}

      {/* Collapsible AI Summary (prominent near top below funnel) */}
      {hasReportBody && (
        <section className={`ca-ins-card ca-ins-strategy-card${strategyCollapsed ? ' is-collapsed' : ''}`} aria-label={t('insights.aiSectionAria')}>
          {strategyCollapsed ? (
            <button
              type="button"
              className="ca-ins-strategy-collapsed-bar"
              aria-expanded="false"
              onClick={() => setStrategyCollapsed(false)}
            >
              <span className="ca-ins-strategy-collapsed-left">
                <span className="ca-inline-mark">
                  <DeepSeekMark size={13} />
                  <strong>{t('insights.reportBadge')}</strong>
                </span>
                <span className="ca-meta">
                  {t('insights.collapsedSummary', {
                    trends: list(report.hotTrends).length,
                    gaps: list(report.personalAlignment?.gaps).length,
                  })}
                </span>
              </span>
              <span className="ca-ins-collapse-trigger">
                <span>{t('insights.expandBrief')}</span>
                <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                  <path d="M3 4.5 6 7.5l3-3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
            </button>
          ) : <>
            <div className="ca-ins-card-head is-wrap">
              <nav className="ca-ins-subtabs" role="tablist" aria-label={t('insights.strategyTabsAria')}>
                {[
                  ['align', t('insights.tabPersonalStrategy')],
                  ['trends', t('insights.tabHotTrends')],
                  ['tiers', t('insights.tabReqTiers')],
                ].map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={strategyTab === id}
                    className={`ca-ins-subtab${strategyTab === id ? ' is-active' : ''}`}
                    onClick={() => setStrategyTab(id)}
                  >
                    {label}
                  </button>
                ))}
              </nav>
              <div className="ca-inline">
                <span className="ca-meta">
                  {[
                    reportEntry?.sample?.jdCount ? t('insights.reportSampleMeta', { count: reportEntry.sample.jdCount }) : '',
                    reportEntry?.model || '',
                  ].filter(Boolean).join(' · ')}
                </span>
                <button
                  type="button"
                  className="ca-ins-collapse-trigger"
                  aria-expanded="true"
                  onClick={() => setStrategyCollapsed(true)}
                >
                  <span>{t('common.collapse')}</span>
                  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                    <path d="M3 7.5 6 4.5l3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              </div>
            </div>

            {strategyTab === 'align' && (
              <div className="ca-ins-strategy-body">
                {report.headline && <p className="ca-ins-ai-headline">{report.headline}</p>}
                {report.personalAlignment?.verdict && (
                  <p className="ca-insights-verdict">{report.personalAlignment.verdict}</p>
                )}
                <div className="ca-ins-strategy-cols">
                  <div className="ca-insights-col">
                    {list(report.personalAlignment?.hiddenGems).length > 0 && (
                      <div className="ca-insights-subblock is-gem">
                        <span className="ca-insights-subblock-label">{t('insights.aiHiddenGemsLabel')}</span>
                        {report.personalAlignment.hiddenGems.map((gem, idx) => (
                          <div key={`${gem.point}-${idx}`} className="ca-insights-align-item">
                            <div className="ca-insights-align-head">
                              <strong>{gem.point}</strong>
                              <button
                                type="button"
                                className="ca-text-button"
                                onClick={() => {
                                  const prompt = buildResumeWeavePrompt({
                                    title: gem.evidenceTitle || gem.point,
                                    detail: gem.detail,
                                    locale,
                                  })
                                  const reportSources = Array.isArray(reportEntry?.provenance?.sourceIds) ? reportEntry.provenance.sourceIds.filter(Boolean) : []
                                  onResumeWithPrompt?.(reportSources.length ? { text: prompt, sourceIds: reportSources } : prompt)
                                }}
                              >
                                {t('insights.weaveIntoResume')}
                              </button>
                            </div>
                            <p>{gem.detail}</p>
                          </div>
                        ))}
                      </div>
                    )}

                    {list(report.personalAlignment?.strengths).length > 0 && (
                      <div className="ca-insights-subblock">
                        <span className="ca-insights-subblock-label">{t('insights.strengthsLabel')}</span>
                        {report.personalAlignment.strengths.map((item, idx) => (
                          <div key={`${item.point}-${idx}`} className="ca-insights-align-item">
                            <strong>{item.point}</strong>
                            <p>{item.detail}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {list(report.personalAlignment?.gaps).length > 0 && (
                    <div className="ca-insights-col">
                      <div className="ca-insights-subblock">
                        <span className="ca-insights-subblock-label">{t('insights.gapsLabel')}</span>
                        {report.personalAlignment.gaps.map((gap, idx) => (
                          <div key={`${gap.skill}-${idx}`} className="ca-insights-align-item">
                            <div className="ca-insights-align-head">
                              <div className="ca-inline">
                                <strong>{gap.skill}</strong>
                                <Tag tone={gap.priority === 'high' ? 'warning' : 'neutral'}>
                                  {gap.priority === 'high' ? t('insights.priorityHigh') : t('insights.priorityMed')}
                                </Tag>
                              </div>
                              {typeof onStartSession === 'function' && (
                                <button
                                  type="button"
                                  className="ca-text-button"
                                  onClick={() => onStartSession(buildStudyPrompt({
                                    topic: gap.skill,
                                    why: gap.why,
                                    howInCurrentJob: gap.howInCurrentJob,
                                    goal: config.goal,
                                    locale,
                                  }))}
                                >
                                  {t('insights.studyInDsh')}
                                </button>
                              )}
                            </div>
                            {gap.why && <p>{gap.why}</p>}
                            {gap.howInCurrentJob && (
                              <p className="ca-insights-how-work">
                                <b>{t('insights.inCurrentJobPrefix')}</b>{gap.howInCurrentJob}
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {strategyTab === 'trends' && (
              <div className="ca-ins-trends-grid">
                {list(report.hotTrends).map((trend, idx) => (
                  <article key={`${trend.title}-${idx}`} className="ca-insights-trend-card">
                    <div className="ca-insights-trend-card-head">
                      <strong>{trend.title}</strong>
                      <Tag tone={heatTone(trend.heat)}>{heatLabel(trend.heat, t)}</Tag>
                    </div>
                    <p>{trend.signal}</p>
                    {list(trend.skills).length > 0 && (
                      <div className="ca-insights-chip-row">
                        {trend.skills.map(skill => (
                          <button key={skill} type="button" className="ca-insights-skill-chip" onClick={() => jumpToTermJobs(skill)}>
                            {skill}<span aria-hidden="true">→</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </article>
                ))}
              </div>
            )}

            {strategyTab === 'tiers' && (
              <div className="ca-ins-tiers-grid">
                {[
                  ['baseline', t('insights.tierBaseline'), ''],
                  ['differentiators', t('insights.tierDiff'), 'is-strong'],
                  ['emerging', t('insights.tierEmerging'), 'is-emerging'],
                ].map(([key, label, tone]) => (
                  <div key={key} className="ca-ins-tier-col">
                    <span className="ca-insights-req-label">{label}</span>
                    <div className="ca-insights-chip-row">
                      {list(report.requirementProfile?.[key]).map(item => (
                        <button key={item} type="button" className={`ca-insights-tier-pill ${tone}`} onClick={() => jumpToTermJobs(item)}>
                          {item}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>}
        </section>
      )}

      {/* Top Focused Recommendation */}
      {renderNextActionCard()}

      {/* Main 2-Column Truthful Charts: Companies + Cities */}
      <section className="ca-ins-charts-grid" aria-label={t('insights.mainGridAria')}>
        {/* Chart A: Best-Fit Companies */}
        <section className="ca-ins-card" aria-label={t('insights.companyChartTitle')}>
          <div className="ca-ins-chart-head">
            <h4>{t('insights.companyChartTitle')}</h4>
            {companyFit.hasEvaluated && (
              <div className="ca-ins-chart-legend" aria-hidden="true">
                <span className="ca-ins-legend-item">
                  <i className="ca-ins-legend-dot is-top" />
                  {t('insights.companyLegendTop')}
                </span>
                <span className="ca-ins-legend-item">
                  <i className="ca-ins-legend-dot is-good" />
                  {t('insights.companyLegendGood')}
                </span>
              </div>
            )}
          </div>

          {!companyFit.hasEvaluated && companyFit.items.length > 0 && (
            <p className="ca-meta">{t('insights.companyColdHint')}</p>
          )}

          {companyFit.items.length === 0 ? (
            <p className="ca-meta">{t('insights.companyPulseEmpty')}</p>
          ) : (
            <>
              <div className="ca-ins-bar-list">
                {visibleCompanies.map(comp => {
                  const totalVal = companyFit.hasEvaluated ? comp.fitCount : comp.openNow
                  const maxVal = Math.max(1, companyFit.maxBarValue)
                  const topPct = companyFit.hasEvaluated ? (comp.topCount / maxVal) * 100 : 0
                  const goodPct = companyFit.hasEvaluated ? (comp.goodCount / maxVal) * 100 : 0
                  const openPct = !companyFit.hasEvaluated ? (totalVal / maxVal) * 100 : 0
                  return (
                    <button
                      key={comp.company}
                      type="button"
                      className={`ca-ins-bar-row${comp.lowSample ? ' is-low-sample' : ''}`}
                      onClick={() => (
                        comp.fitJobIds.length > 0
                          ? onExploreJobs?.({ label: `${comp.company} · ${t('insights.funnelFit')}`, ids: comp.fitJobIds })
                          : onExploreJobs?.({ company: { key: comp.company, company: comp.company, label: comp.company } })
                      )}
                    >
                      <span className="ca-ins-bar-label">
                        <CompanyAvatar company={comp.company} url={comp.sampleUrl || ''} size={18} />
                        <span className="ca-ins-bar-name" title={comp.company}>{comp.company}</span>
                      </span>
                      <span className="ca-ins-bar-track" aria-hidden="true">
                        {companyFit.hasEvaluated ? (
                          <>
                            {comp.topCount > 0 && (
                              <span
                                className="ca-ins-bar-seg is-top"
                                style={{ width: `${Math.max(3, topPct)}%` }}
                              />
                            )}
                            {comp.goodCount > 0 && (
                              <span
                                className="ca-ins-bar-seg is-good"
                                style={{ width: `${Math.max(3, goodPct)}%` }}
                              />
                            )}
                          </>
                        ) : (
                          comp.openNow > 0 && (
                            <span
                              className="ca-ins-bar-seg is-neutral"
                              style={{ width: `${Math.max(4, openPct)}%` }}
                            />
                          )
                        )}
                      </span>
                      <span className="ca-ins-bar-meta">
                        {companyFit.hasEvaluated ? (
                          <>
                            <strong>{t('insights.companyFitMeta', { fit: comp.fitCount })}</strong>
                            <span className="ca-ins-bar-sub">
                              {t(comp.lowSample ? 'insights.companyLowSampleMeta' : 'insights.companyReviewedMeta', {
                                reviewed: comp.evaluatedCount,
                              })}
                            </span>
                          </>
                        ) : (
                          <strong>{t('insights.companyOpenMeta', { count: comp.openNow })}</strong>
                        )}
                      </span>
                    </button>
                  )
                })}
              </div>
              {hiddenCompanyCount > 0 && (
                <button
                  type="button"
                  className="ca-text-button ca-ins-company-more-btn"
                  onClick={() => setCompanyExpanded(cur => !cur)}
                >
                  {companyExpanded ? t('insights.companyShowLess') : t('insights.companyShowMore', { count: hiddenCompanyCount })}
                </button>
              )}
            </>
          )}
        </section>

        {/* Chart B: City Opportunity Map + Off-Target Discovery */}
        <section className="ca-ins-card" aria-label={t('insights.cityChartTitle')}>
          <div className="ca-ins-chart-head">
            <h4>{t('insights.cityChartTitle')}</h4>
            {cityFit.hasCityFilter && (
              <div className="ca-ins-chart-legend" aria-hidden="true">
                <span className="ca-ins-legend-item">
                  <i className="ca-ins-legend-dot is-city-target" />
                  {t('insights.cityLegendTarget')}
                </span>
                <span className="ca-ins-legend-item">
                  <i className="ca-ins-legend-dot is-city-offtarget" />
                  {t('insights.cityLegendOther')}
                </span>
              </div>
            )}
          </div>

          {cityFit.offTargetHighlight && (
            <div className="ca-ins-city-callout">
              <span className="ca-ins-city-callout-text">
                {t(cityFit.hasEvaluated ? 'insights.cityOffTargetBanner' : 'insights.cityOffTargetBannerCold', {
                  city: cityFit.offTargetHighlight.label,
                  count: cityFit.hasEvaluated ? cityFit.offTargetHighlight.fitCount : cityFit.offTargetHighlight.openNow,
                })}
              </span>
              <Button
                variant="outline"
                size="sm"
                className="ca-nowrap-btn"
                disabled={Boolean(busy) || addingCityId === cityFit.offTargetHighlight.id}
                onClick={() => void handleAddTargetCity(cityFit.offTargetHighlight)}
              >
                {t('insights.cityAddGoalBtn')}
              </Button>
            </div>
          )}

          {cityFit.items.length === 0 ? (
            <p className="ca-meta">{t('insights.companyPulseEmpty')}</p>
          ) : (
            <>
              <div className="ca-ins-bar-list">
                {visibleCities.map(city => {
                  const val = cityFit.hasEvaluated ? city.fitCount : city.openNow
                  const pct = Math.max(val > 0 ? 4 : 0, (val / Math.max(1, cityFit.maxBarValue)) * 100)
                  const jumpIds = city.fitJobIds?.length > 0 ? city.fitJobIds : city.allJobIds
                  return (
                    <div key={city.id} className="ca-ins-city-row">
                      <button
                        type="button"
                        className={`ca-ins-bar-row${city.isTarget ? '' : ' is-off-target'}`}
                        onClick={() => jumpToTermJobs(city.label, jumpIds)}
                      >
                        <span className="ca-ins-bar-label">
                          <span className="ca-ins-bar-name">{city.label}</span>
                          {!city.isTarget && (
                            <span className="ca-ins-offtarget-tag">{t('insights.cityOffTargetTag')}</span>
                          )}
                        </span>
                        <span className="ca-ins-bar-track" aria-hidden="true">
                          {val > 0 && (
                            <span
                              className={`ca-ins-bar-seg${city.isTarget ? ' is-city-target' : ' is-city-offtarget'}`}
                              style={{ width: `${pct}%` }}
                            />
                          )}
                        </span>
                        <span className="ca-ins-bar-meta">
                          <strong>
                            {cityFit.hasEvaluated
                              ? t('insights.companyFitMeta', { fit: city.fitCount })
                              : t('insights.companyOpenMeta', { count: city.openNow })}
                          </strong>
                        </span>
                      </button>
                      {!city.isTarget && city.addToken && (!cityFit.offTargetHighlight || cityFit.offTargetHighlight.id !== city.id) && (
                        <button
                          type="button"
                          className="ca-text-button ca-nowrap-btn"
                          disabled={Boolean(busy) || addingCityId === city.id}
                          onClick={() => void handleAddTargetCity(city)}
                        >
                          {t('insights.cityAddGoalBtn')}
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
              {hiddenCityCount > 0 && (
                <button
                  type="button"
                  className="ca-text-button ca-ins-company-more-btn"
                  onClick={() => setCityExpanded(cur => !cur)}
                >
                  {cityExpanded ? t('insights.cityShowLess') : t('insights.cityShowMore')}
                </button>
              )}
            </>
          )}
        </section>
      </section>

      {/* Chart C: Most Requested Skills & Resume Coverage */}
      {skillBars.items.length > 0 && (
        <section className="ca-ins-card" aria-label={t('insights.skillsChartTitle')}>
          <div className="ca-ins-chart-head">
            <h4>{t('insights.skillsChartTitle')}</h4>
            <div className="ca-ins-chart-legend">
              <span className="ca-ins-legend-item">
                <i className="ca-ins-legend-dot is-skill-covered" />
                {t('insights.skillStateCovered')}
              </span>
              <span className="ca-ins-legend-item">
                <i className="ca-ins-legend-dot is-skill-work" />
                {t('insights.skillStateWorkOnly')}
              </span>
              <span className="ca-ins-legend-item">
                <i className="ca-ins-legend-dot is-skill-gap" />
                {t('insights.skillStateGap')}
              </span>
            </div>
          </div>

          <div className="ca-ins-skill-grid">
            {skillBars.items.map(skill => {
              const pct = Math.max(4, Math.round((skill.count / Math.max(1, skillBars.maxCount)) * 100))
              const toneClass = skill.coverage === 'covered'
                ? 'is-skill-covered'
                : skill.coverage === 'in_work_only'
                  ? 'is-skill-work'
                  : 'is-skill-gap'
              return (
                <div key={skill.id} className="ca-ins-skill-row">
                  <div className="ca-ins-skill-head">
                    <button
                      type="button"
                      className="ca-ins-skill-name-btn"
                      onClick={() => jumpToTermJobs(skill.label, skill.jobIds)}
                    >
                      {skill.label}
                    </button>
                    <div className="ca-ins-skill-right">
                      <span className="ca-ins-skill-count">{t('insights.skillCountMeta', { count: skill.count })}</span>
                      {skill.coverage === 'in_work_only' && (
                        <button
                          type="button"
                          className="ca-ins-skill-cta is-work"
                          onClick={() => {
                            const prompt = buildResumeWeavePrompt({
                              title: skill.evidenceTitle || skill.label,
                              detail: skill.label,
                              locale,
                            })
                            onResumeWithPrompt?.(prompt)
                          }}
                        >
                          {t('insights.skillWeaveBtn')}
                        </button>
                      )}
                      {skill.coverage === 'gap' && typeof onStartSession === 'function' && (
                        <button
                          type="button"
                          className="ca-ins-skill-cta"
                          onClick={() => onStartSession(buildRecordFactPrompt({ skill: skill.label, goal: config.goal, locale }))}
                        >
                          {t('insights.skillLogBtn')}
                        </button>
                      )}
                      {skill.coverage === 'covered' && (
                        <span className="ca-ins-skill-covered-tag">{t('insights.skillStateCovered')}</span>
                      )}
                    </div>
                  </div>
                  <div className="ca-ins-bar-track is-slim" aria-hidden="true">
                    <span className={`ca-ins-bar-seg ${toneClass}`} style={{ width: `${pct}%` }} />
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      )}
    </div>
  )
}
