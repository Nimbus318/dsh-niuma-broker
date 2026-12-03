import React from 'react'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import { AiTraceCard, useTrackedOperation } from './AiActivity.jsx'
import CompanyAvatar from './CompanyAvatar.jsx'
import { DeepSeekMark, EmptySearchEmblem } from './Emblems.jsx'
import { readableDate } from './shared.js'
import { useI18n } from './i18n.jsx'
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
  const hasAnyJobs = totalActiveCount > 0 || (v3?.companyPulse?.items?.length ?? 0) > 0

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
  const blocker = v3?.blockerBreakdown ?? {
    totalD2: 0, sufficient: false, readyCount: 0, missingProofCount: 0, levelGapCount: 0,
    readyIds: [], missingProofIds: [], levelGapIds: [], staleResumeEvalCount: 0, recurringMissingProofs: [],
  }
  const pulse = v3?.companyPulse ?? { items: [], totalCompanies: 0 }
  const highlights = v3?.resumeHighlights ?? { hasResume: false, topLines: [], unusedCount: 0, unusedLines: [], staleEvalCount: 0 }
  const unusedLines = list(highlights.unusedLines)
  const hasResumeCard = highlights.hasResume && (highlights.topLines.length > 0 || unusedLines.length > 0 || highlights.unusedCount > 0)
  const visibleCompanies = companyExpanded ? pulse.items : pulse.items.slice(0, 5)
  const hiddenCompanyCount = Math.max(0, pulse.items.length - 5)
  const nextAction = v3?.nextAction ?? { kind: 'need_eval' }
  const displayRecurringQuotes = blocker.recurringMissingProofs.filter(
    q => !(nextAction.kind === 'missing_proof' && nextAction.quoteKey && q.key === nextAction.quoteKey),
  )
  const canGenerateAi = (stats?.jdCount ?? 0) > 0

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
      return (
        <section className="ca-ins-v3-focus" aria-label={t('insights.nextActionAria')}>
          <div className="ca-ins-v3-focus-copy">
            <span className="ca-ins-v3-focus-kicker">{t('insights.nextActionLabel')}</span>
            <h3>{t('insights.nextReadyTitle', { count: nextAction.readyCount })}</h3>
          </div>
          <div className="ca-ins-v3-focus-actions">
            <Button variant="primary" size="sm" onClick={() => jumpToTermJobs(t('insights.bucketReady'), nextAction.jobIds)}>
              {t('insights.viewMatchedJobs', { count: nextAction.readyCount })}
            </Button>
          </div>
        </section>
      )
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

  const totalD2 = blocker.totalD2 || 0
  const readyPct = totalD2 > 0 ? (blocker.readyCount / totalD2) * 100 : 0
  const missingPct = totalD2 > 0 ? (blocker.missingProofCount / totalD2) * 100 : 0
  const levelPct = totalD2 > 0 ? Math.max(0, 100 - readyPct - missingPct) : 0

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
              {t('insights.scopeTarget')} <b>{targetStats?.activeCount ?? 0}</b>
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
        </div>
        <div className="ca-inline">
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

      {/* 1-Line Plain Status Strip */}
      <div className="ca-ins-v3-status-strip" role="status">
        <span>
          {[
            radar?.basisResume?.title ? t('insights.basisResume', { title: radar.basisResume.title }) : t('insights.noBasisResumeShort'),
            meta.evaluatedCount > 0 ? t('insights.evaluatedCountLine', { count: meta.evaluatedCount }) : t('insights.openCountLine', { count: meta.totalOpenCount }),
            meta.lastEvaluatedAt ? t('insights.updatedAt', { time: readableDate(meta.lastEvaluatedAt, config.timezone, locale) }) : '',
          ].filter(Boolean).join(' · ')}
        </span>
        {(meta.resumeTooShort || meta.pendingEvidenceCount > 0) && (
          <div className="ca-inline">
            {meta.resumeTooShort && (
              <button type="button" className="ca-text-button" onClick={() => onOpenResume?.()}>
                {t('insights.resumeTooShortLink')}
              </button>
            )}
            {meta.pendingEvidenceCount > 0 && (
              <button type="button" className="ca-text-button" onClick={() => onOpenResume?.()}>
                {t('insights.pendingWorkNotesLink', { count: meta.pendingEvidenceCount })}
              </button>
            )}
          </div>
        )}
      </div>

      {liveActivity && (
        <AiTraceCard
          activity={liveActivity}
          title={liveActivity.phase === 'error' ? t('insights.generateFailed') : t('insights.generatingTraceTitle')}
          onDismiss={insightOp.dismiss}
        />
      )}

      {/* Top Focused Recommendation */}
      {renderNextActionCard()}

      {/* Main 2-Column Plain-Language Insights */}
      <section className={`ca-ins-v3-grid${hasResumeCard ? '' : ' is-single-left'}`} aria-label={t('insights.mainGridAria')}>
        {/* Left Column: Why relevant roles are stuck + Strongest Resume Lines */}
        <div className="ca-ins-v3-col-main">
          <div className="ca-ins-card">
            <div className="ca-ins-card-head is-wrap">
              <h4>
                {totalD2 > 0
                  ? t('insights.blockerTitleWithCount', { count: totalD2 })
                  : t('insights.blockerTitleEmpty')}
              </h4>
            </div>

            {totalD2 === 0 ? (
              <div className="ca-ins-v3-cold-note">
                <p>
                  {blocker.staleResumeEvalCount > 0
                    ? t('insights.staleResumeEvalNote', { count: blocker.staleResumeEvalCount })
                    : t('insights.blockerColdNote')}
                </p>
                <Button variant="outline" size="sm" onClick={() => onOpenJobs?.()}>
                  {t('insights.goEvaluateJobsBtn')}
                </Button>
              </div>
            ) : (
              <>
                <div className="ca-ins-split-bar" role="presentation">
                  {blocker.readyCount > 0 && (
                    <button
                      type="button"
                      className="ca-ins-split-seg is-ready"
                      style={{ width: `${readyPct}%` }}
                      title={t('insights.bucketReadyCount', { count: blocker.readyCount })}
                      onClick={() => jumpToTermJobs(t('insights.bucketReady'), blocker.readyIds)}
                    />
                  )}
                  {blocker.missingProofCount > 0 && (
                    <button
                      type="button"
                      className="ca-ins-split-seg is-missing"
                      style={{ width: `${missingPct}%` }}
                      title={t('insights.bucketMissingCount', { count: blocker.missingProofCount })}
                      onClick={() => jumpToTermJobs(t('insights.bucketMissing'), blocker.missingProofIds)}
                    />
                  )}
                  {blocker.levelGapCount > 0 && (
                    <button
                      type="button"
                      className="ca-ins-split-seg is-gap"
                      style={{ width: `${levelPct}%` }}
                      title={t('insights.bucketLevelCount', { count: blocker.levelGapCount })}
                      onClick={() => jumpToTermJobs(t('insights.bucketLevel'), blocker.levelGapIds)}
                    />
                  )}
                </div>

                <div className="ca-ins-split-legend">
                  <button type="button" className="ca-ins-legend-btn" onClick={() => blocker.readyCount > 0 && jumpToTermJobs(t('insights.bucketReady'), blocker.readyIds)}>
                    <i className="ca-ins-swatch is-ready" />
                    <span>{t('insights.bucketReadyCount', { count: blocker.readyCount })}</span>
                  </button>
                  <button type="button" className="ca-ins-legend-btn" onClick={() => blocker.missingProofCount > 0 && jumpToTermJobs(t('insights.bucketMissing'), blocker.missingProofIds)}>
                    <i className="ca-ins-swatch is-missing" />
                    <span>{t('insights.bucketMissingCount', { count: blocker.missingProofCount })}</span>
                  </button>
                  <button type="button" className="ca-ins-legend-btn" onClick={() => blocker.levelGapCount > 0 && jumpToTermJobs(t('insights.bucketLevel'), blocker.levelGapIds)}>
                    <i className="ca-ins-swatch is-level" />
                    <span>{t('insights.bucketLevelCount', { count: blocker.levelGapCount })}</span>
                  </button>
                </div>

                {!blocker.sufficient && (
                  <p className="ca-meta">{t('insights.smallEvalNote', { count: totalD2 })}</p>
                )}

                {displayRecurringQuotes.length > 0 && (
                  <div className="ca-ins-quote-section">
                    <span className="ca-ins-v3-subhead">{t('insights.recurringMissingHead')}</span>
                    <div className="ca-ins-quote-list">
                      {displayRecurringQuotes.map(item => (
                        <div key={item.key} className="ca-ins-quote-row">
                          <button
                            type="button"
                            className="ca-ins-quote-main"
                            onClick={() => jumpToTermJobs(item.text, item.jobIds)}
                          >
                            <span className="ca-ins-quote-text">{item.text}</span>
                            <span className="ca-ins-quote-meta">
                              {t('insights.quoteCountMeta', { jobs: item.jobCount, companies: item.companyCount })}
                            </span>
                          </button>
                          {typeof onStartSession === 'function' && (
                            <button
                              type="button"
                              className="ca-text-button ca-nowrap-btn"
                              onClick={() => onStartSession(buildRecordFactPrompt({ skill: item.text, goal: config.goal, locale }))}
                            >
                              {t('insights.logFactShort')}
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {blocker.staleResumeEvalCount > 0 && (
                  <p className="ca-meta">{t('insights.staleResumeEvalNote', { count: blocker.staleResumeEvalCount })}</p>
                )}
              </>
            )}
          </div>

          {hasResumeCard && (
            <section className="ca-ins-card" aria-label={t('insights.resumeHighlightsAria')}>
              <div className="ca-ins-card-head is-wrap">
                <h4>{t('insights.resumeHighlightsTitle')}</h4>
              </div>
              {highlights.topLines.length > 0 && (
                <div className="ca-ins-resume-lines">
                  {highlights.topLines.map(line => (
                    <button
                      key={line.id}
                      type="button"
                      className="ca-ins-resume-line"
                      onClick={() => jumpToTermJobs(line.text.slice(0, 24), line.jobIds)}
                    >
                      <span className="ca-ins-resume-quote">“{line.text}”</span>
                      <span className="ca-ins-resume-hits">{t('insights.resumeLineHits', { count: line.jobCount })}</span>
                    </button>
                  ))}
                </div>
              )}
              {(unusedLines.length > 0 || highlights.unusedCount > 0) && (
                <div className="ca-ins-quote-section">
                  <div className="ca-ins-resume-unused-head">
                    <span className="ca-ins-v3-subhead">{t('insights.unusedResumeHead')}</span>
                    <button type="button" className="ca-text-button" onClick={() => onOpenResume?.()}>
                      {t('insights.goCheckResumeBtn')}
                    </button>
                  </div>
                  {unusedLines.length > 0 && (
                    <div className="ca-ins-resume-lines">
                      {unusedLines.map(line => (
                        <button
                          key={line.id}
                          type="button"
                          className="ca-ins-resume-line is-unused"
                          onClick={() => onOpenResume?.()}
                        >
                          <span className="ca-ins-resume-quote">“{line.text}”</span>
                          <span className="ca-ins-resume-hits">{t('insights.resumeLineZeroHits')}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {highlights.unusedCount > unusedLines.length && (
                    <span className="ca-meta">{t('insights.unusedResumeExtra', { count: highlights.unusedCount - unusedLines.length })}</span>
                  )}
                </div>
              )}
            </section>
          )}
        </div>

        {/* Right: Target Companies Recent 4-Week Hiring Pulse */}
        <div className="ca-ins-card">
          <div className="ca-ins-card-head is-wrap">
            <h4>{t('insights.companyPulseTitle')}</h4>
          </div>

          {pulse.items.length === 0 ? (
            <p className="ca-meta">{t('insights.companyPulseEmpty')}</p>
          ) : (
            <>
              <div className="ca-ins-company-list">
                {visibleCompanies.map(comp => (
                  <button
                    key={comp.company}
                    type="button"
                    className="ca-ins-company-row"
                    onClick={() => onExploreJobs?.({
                      company: { key: comp.company, company: comp.company, label: comp.company },
                    })}
                  >
                    <span className="ca-ins-company-left">
                      <CompanyAvatar company={comp.company} url={comp.sampleUrl || ''} size={20} />
                      <span className="ca-ins-company-name">{comp.company}</span>
                    </span>
                    <span className="ca-ins-company-metrics">
                      <span>
                        {comp.opened28d > 0
                          ? t('insights.companyOpened28d', { count: comp.opened28d })
                          : t('insights.companyOpenNow', { count: comp.openNow })}
                      </span>
                      {comp.fitOpened28d > 0 && (
                        <span className="ca-ins-fit-pill">{t('insights.companyFitCount', { count: comp.fitOpened28d })}</span>
                      )}
                      {comp.closed28d !== null && comp.closed28d > 0 && (
                        <span className="ca-meta">{t('insights.companyClosed28d', { count: comp.closed28d })}</span>
                      )}
                      {comp.trend !== 'steady' && (
                        <span className={`ca-ins-trend-label is-${comp.trend}`}>
                          {comp.trend === 'up' ? t('insights.companyTrendUp') : t('insights.companyTrendDown')}
                        </span>
                      )}
                    </span>
                  </button>
                ))}
              </div>
              {hiddenCompanyCount > 0 && (
                <button
                  type="button"
                  className="ca-text-button ca-ins-company-more-btn"
                  onClick={() => setCompanyExpanded(cur => !cur)}
                >
                  {companyExpanded ? t('common.collapse') : t('insights.companyShowMore', { count: hiddenCompanyCount })}
                </button>
              )}
            </>
          )}
        </div>
      </section>

      {/* Collapsible AI Weekly Summary */}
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
    </div>
  )
}
