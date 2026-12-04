import React from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import CompanyAvatar from './CompanyAvatar.jsx'
import { EmptySearchEmblem, FitTargetEmblem, IntelEmblem, PatrolEmblem, ResumeChipBadge } from './Emblems.jsx'
import { readableDate } from './shared.js'
import { useI18n } from './i18n.jsx'

const list = value => (Array.isArray(value) ? value : [])

function truncateChipLabel(text, max = 20) {
  const clean = String(text || '').replace(/\s+/gu, ' ').trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, max - 1)}…`
}

function formatCareerLevelLabel(careerLevel, t) {
  const raw = String(careerLevel || '').trim().toLowerCase()
  if (!raw) return ''
  if (raw === 'campus') return t('sources.careerLevelCampus')
  if (raw === 'senior') return t('sources.careerLevelSenior')
  if (raw === 'ic') return t('sources.careerLevelIc')
  return careerLevel
}

function LockGlyph() {
  return (
    <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <rect x="2.2" y="5.4" width="7.6" height="5.2" rx="1.3" stroke="currentColor" strokeWidth="1.2" />
      <path d="M4 5.4V3.8a2 2 0 1 1 4 0v1.6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  )
}

function Sparkline7d({ series, ariaLabel }) {
  if (!Array.isArray(series) || series.length < 2) return null
  const maxVal = Math.max(1, ...series)
  const w = 48
  const h = 16
  const padY = 2
  const innerH = h - padY * 2
  const step = w / Math.max(1, series.length - 1)
  const pts = series.map((v, i) => {
    const x = +(i * step).toFixed(1)
    const y = +(h - padY - (Math.max(0, v) / maxVal) * innerH).toFixed(1)
    return `${x},${y}`
  })
  const areaPts = `0,${h} ${pts.join(' ')} ${w},${h}`
  return (
    <svg className="ca-ins-sparkline" width="48" height="16" viewBox="0 0 48 16" aria-label={ariaLabel} role="img">
      <polygon points={areaPts} className="ca-ins-sparkline-area" />
      <polyline points={pts.join(' ')} fill="none" className="ca-ins-sparkline-line" />
    </svg>
  )
}

function buildGapStudyPrompt({ skill, count, goal, locale }) {
  if (locale === 'en') {
    return [
      `${count || 'Several'} target roles highlight "${skill}"${goal ? ` (goal: ${goal})` : ''}, which isn't clearly evidenced on my resume yet.`,
      'First check my current situation in 1 short line:',
      '1) If I am currently employed: help design a practical 1–2 week deliverable I can own at work;',
      '2) If I already did similar work: help verify the facts so we can log it;',
      '3) If I am between roles: suggest a compact verifiable project or portfolio angle rather than assuming I am employed.',
    ].join('\n')
  }
  return [
    `目标岗位里有 ${count || '多个'} 个提到「${skill}」${goal ? `（方向：${goal}）` : ''}，目前我的简历里还没有这块证明。`,
    '请先用 1 句话确认我现在的处境：',
    '1）如果我正在职：帮我设计一个 1～2 周内就能在日常工作中顺手落地并产出的切入点；',
    '2）如果我其实做过类似的事：帮我核实并记成工作记录；',
    '3）如果我目前待业空窗：帮我设计一个轻量可验证的练习或作品思路，不要默认我在职。',
  ].join('\n')
}

function buildResumeWeavePrompt({ title, detail, locale }) {
  if (locale === 'en') {
    return `Please weave my approved, shareable work experience related to "${title}" into my default master resume concisely without fabricating facts.${detail ? ` Context: ${detail}` : ''}`
  }
  return `请结合我已确认且允许使用的工作成果中与「${title}」相关的真实经历，帮我自然补进默认简历里，严格基于已有事实不编造。${detail ? `参考信息：${detail}` : ''}`
}

function buildCompanyAnomalyPrompt({ company, kind, openNow, openedPostSeed7d, stale14dCount, closed28d, fitCount, goal, locale }) {
  if (locale === 'en') {
    if (kind === 'churning') {
      return `Notice on ${company}: ${openedPostSeed7d || openNow} recent openings and ${closed28d ?? 0} closed in 28d (fit: ${fitCount})${goal ? ` for ${goal}` : ''}. Help check these listings and distinguish real headcount expansion from churn/backfill before I invest time.`
    }
    if (kind === 'surge_no_fit') {
      return `Notice on ${company}: ${openedPostSeed7d} newly added roles in 7d (${openNow} open total), yet 0 currently match my target${goal ? ` (${goal})` : ''}. Help inspect why these new openings don't align—is the company hiring a different track/level, or should I adjust my search scope or resume framing?`
    }
    return `Notice on ${company}: ${openNow} open roles (${stale14dCount} unchanged 14d+, ${openedPostSeed7d} new in 7d, fit: ${fitCount})${goal ? ` for ${goal}` : ''}. Help check whether these are fresh openings or aged/mismatched listings.`
  }
  if (kind === 'churning') {
    return `看到「${company}」最近新开与关闭都比较多（当前在招 ${openNow} 岗、近 28 天关闭 ${closed28d ?? 0} 岗、对口适合 ${fitCount} 岗）${goal ? `，我的目标是 ${goal}` : ''}。帮我对照看看这是业务扩招还是频繁换人补缺，值不值得重点跟进。`
  }
  if (kind === 'surge_no_fit') {
    return `看到「${company}」近 7 天新开了 ${openedPostSeed7d} 个岗位（当前共在招 ${openNow} 岗），但目前没有匹配我目标的岗位${goal ? `（我的目标：${goal}）` : ''}。帮我排查一下是新开岗位方向/职级不对口，还是我的搜索词或简历表达可以调整。`
  }
  return `看到「${company}」当前在招 ${openNow} 岗（近 7 天新开 ${openedPostSeed7d} 岗，两周未更新 ${stale14dCount} 岗，对口适合 ${fitCount} 岗）${goal ? `，我的目标是 ${goal}` : ''}。帮我排查一下这里面哪些是真正在招的新岗、哪些可能是久未更新的旧岗。`
}

function buildCityExpandPrompt({ city, count, goal, locale }) {
  if (locale === 'en') {
    return `"${city}" is outside my target cities (${goal || 'current goal'}), yet has ${count} matching roles. Help me weigh whether adding "${city}" to my target scope is worth the relocation/commute tradeoff.`
  }
  return `「${city}」目前不在我的求职目标城市里（当前目标：${goal || '未填写'}），但有 ${count} 个对口岗位。帮我分析一下值不值得把「${city}」加入目标范围。`
}

function buildRecalibratePrompt({
  goal,
  targetCities,
  careerLevel,
  evaluatedCount = 0,
  targetOpen,
  allOpen,
  targetFit,
  allFit,
  levelGapCount,
  offTargetCity,
  locale,
}) {
  const extraCities = list(targetCities).filter(Boolean)
  const cityNote = extraCities.length > 0
    ? (locale === 'en' ? `, extra target cities: ${extraCities.join(', ')}` : `，额外目标城市：${extraCities.join(' / ')}`)
    : ''
  const scopeParts = [
    goal ? (locale === 'en' ? `current goal: ${goal}${cityNote}` : `当前目标：${goal}${cityNote}`) : (extraCities.length > 0 ? `${locale === 'en' ? 'target cities: ' : '目标城市：'}${extraCities.join(' / ')}` : ''),
    careerLevel ? (locale === 'en' ? `level: ${careerLevel}` : `期望职级：${careerLevel}`) : '',
  ].filter(Boolean)
  const scopeClause = scopeParts.length > 0 ? `（${scopeParts.join(locale === 'en' ? '; ' : '，')}）` : ''
  if (locale === 'en') {
    const scopeClauseEn = scopeParts.length > 0 ? ` (${scopeParts.join('; ')})` : ''
    const signalLine = evaluatedCount > 0
      ? `Current signals: ${targetFit} ready roles in matching scope (${targetOpen} open) vs ${allFit} across all tracked roles (${allOpen} open)${levelGapCount > 0 ? `; ${levelGapCount} roles flagged for years or level gaps` : ''}${offTargetCity ? `; ${offTargetCity} also has outside-goal roles` : ''}.`
      : `Current signals: ${targetOpen} open roles in matching scope (${allOpen} open total), not yet re-screened under this goal${offTargetCity ? `; ${offTargetCity} also has outside-goal roles` : ''}.`
    return [
      `Help me review my job direction and seniority target${scopeClauseEn}.`,
      signalLine,
      'Walk me through whether to adjust target seniority, adjacent tracks, or city scope.',
    ].join('\n')
  }
  const signalLine = evaluatedCount > 0
    ? `目前信号：对口范围内可投 ${targetFit} 岗（在招 ${targetOpen} 岗），全部岗位里可投 ${allFit} 岗（在招 ${allOpen} 岗）${levelGapCount > 0 ? `；有 ${levelGapCount} 个对口岗卡在年限或条件` : ''}${offTargetCity ? `；另外「${offTargetCity}」也有一批目标外机会` : ''}。`
    : `目前信号：对口范围内在招 ${targetOpen} 岗（全部在招 ${allOpen} 岗），尚未按当前目标重筛${offTargetCity ? `；另外「${offTargetCity}」也有一批目标外机会` : ''}。`
  return [
    `请帮我一起评估一下目前的求职方向与职级定位${scopeClause}。`,
    signalLine,
    '帮我判断是该微调职级期望、拓宽相邻岗位方向，还是调整城市范围。',
  ].join('\n')
}

function buildTailorResumePrompt({ topLines, goal, locale }) {
  const cited = list(topLines).map(l => l.text).filter(Boolean).slice(0, 2)
  const jdCites = list(topLines)
    .flatMap(l => list(l.sampleJobs))
    .map(j => `${j.company || ''} ${j.title || ''}`.trim())
    .filter(Boolean)
    .slice(0, 3)
  if (locale === 'en') {
    return [
      `Please inspect my main resume against target JDs${goal ? ` (${goal})` : ''} and propose concise edits without fabricating facts.`,
      cited.length ? `Top resonating resume points: ${cited.join(' | ')}` : '',
      jdCites.length ? `Matching target roles citing these: ${jdCites.join(' · ')}` : '',
      'Help sharpen measurable outcomes aligned with the JD requirements above.',
    ].filter(Boolean).join('\n')
  }
  return [
    `请对照目标岗位 JD${goal ? `（${goal}）` : ''}帮我检查主简历并给出可落地的修改建议，严格基于已有事实不编造。`,
    cited.length ? `目前最受目标岗位认可的经历：${cited.join(' ｜ ')}` : '',
    jdCites.length ? `引用到这些经历的代表岗位：${jdCites.join(' · ')}` : '',
    '请结合这些岗位 JD 的具体要求，帮我进一步突出可量化的业务或技术成果。',
  ].filter(Boolean).join('\n')
}

function getCompanySignal(comp, hasEvaluated, day1SeedOnly) {
  const openedPostSeed7d = comp.openedPostSeed7d ?? 0
  const opened28d = comp.opened28d ?? 0
  const closed28d = comp.closed28d ?? null
  const stale14dCount = comp.stale14dCount ?? 0
  const openNow = comp.openNow ?? 0
  const fitCount = comp.fitCount ?? 0
  const trend = comp.trend || ''

  const hasExplicitNonSeedTrend = trend === 'stale' || trend === 'churning' || trend === 'expanding' || trend === 'active' || trend === 'up' || trend === 'steady'
  const isDay1 = !hasExplicitNonSeedTrend && Boolean(
    comp.isDay1SeedOnly
    || day1SeedOnly
    || trend === 'seed'
    || (!hasEvaluated && openedPostSeed7d === 0 && opened28d === 0 && stale14dCount === 0 && closed28d == null),
  )
  const isChurning = closed28d != null && (
    trend === 'churning'
    || (closed28d >= 3 && closed28d / Math.max(1, opened28d || openNow) >= 0.5)
  )
  const isStale = !isDay1 && (
    trend === 'stale'
    || (openedPostSeed7d === 0 && openNow >= 3 && stale14dCount / Math.max(1, openNow) >= 0.5)
  )
  const isSurgeNoFit = !isDay1 && openedPostSeed7d >= 3 && fitCount === 0
  const isActive = !isDay1 && !isChurning && !isStale && (
    trend === 'expanding' || trend === 'active' || trend === 'up' || openedPostSeed7d >= 2
  )

  let tagKey = 'insights.companySteadyTag'
  let tagTone = 'is-steady'
  if (isDay1) {
    tagKey = 'insights.companySeedTag'
    tagTone = 'is-seed'
  } else if (isChurning) {
    tagKey = 'insights.companyChurningTag'
    tagTone = 'is-warn'
  } else if (isStale) {
    tagKey = 'insights.companyStaleTag'
    tagTone = 'is-stale'
  } else if (isActive) {
    tagKey = 'insights.companyActiveTag'
    tagTone = 'is-active'
  }

  const isAnomalous = isChurning || isStale || isSurgeNoFit
  const anomalyKind = isChurning ? 'churning' : (isStale ? 'stale' : (isSurgeNoFit ? 'surge_no_fit' : ''))

  return { isDay1, isChurning, isStale, isSurgeNoFit, isAnomalous, anomalyKind, tagKey, tagTone }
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
  const rootRef = React.useRef(null)
  const [scope, setScope] = React.useState('target') // 'target' | 'all'
  const [companySort, setCompanySort] = React.useState('fit') // 'fit' | 'fresh'
  const [companyExpanded, setCompanyExpanded] = React.useState(false)
  const [cityExpanded, setCityExpanded] = React.useState(false)
  const [skillExpanded, setSkillExpanded] = React.useState(false)
  const [addingCityId, setAddingCityId] = React.useState('')
  const [refreshing, setRefreshing] = React.useState(false)
  const [isNarrowContainer, setIsNarrowContainer] = React.useState(false)

  React.useEffect(() => {
    const el = rootRef.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(entries => {
      const width = entries?.[0]?.contentRect?.width
      if (typeof width === 'number' && width > 0) {
        setIsNarrowContainer(width <= 480)
      }
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const radar = state?.marketRadar ?? null
  const config = state?.config ?? {}
  const stats = radar?.[scope] ?? radar?.target ?? null
  const targetStats = radar?.target ?? null
  const allStats = radar?.all ?? null
  const v3 = stats?.v3 ?? null
  const sendToModelAllowed = config?.sendToModel === true

  const shareableEvidence = React.useMemo(
    () => list(state?.evidence).filter(e => e && e.status === 'approved' && e.shareable === true),
    [state?.evidence],
  )

  const evidenceSourceById = React.useMemo(() => {
    const map = new Map()
    for (const item of shareableEvidence) {
      if (item?.id && item?.sourceId) map.set(item.id, item.sourceId)
    }
    return map
  }, [shareableEvidence])

  const basisResumeObj = React.useMemo(() => {
    const basisId = radar?.basisResume?.id
    if (!basisId) return null
    const found = list(state?.resumes).find(r => r?.id === basisId)
    return found || { id: basisId, title: radar.basisResume.title || '' }
  }, [radar?.basisResume?.id, radar?.basisResume?.title, state?.resumes])

  const basisResumeSourceIds = React.useMemo(() => {
    if (!basisResumeObj) return []
    return [...new Set([
      ...list(basisResumeObj.evidenceIds).map(eid => evidenceSourceById.get(eid)),
      ...list(basisResumeObj.provenance?.sourceIds),
      basisResumeObj.sourceId,
    ].filter(Boolean))]
  }, [basisResumeObj, evidenceSourceById])

  const running = refreshing || busy === 'run' || Boolean(radar?.running)
  const totalActiveCount = allStats?.activeCount ?? stats?.activeCount ?? 0
  const hasAnyJobs = totalActiveCount > 0 || (v3?.companyFit?.items?.length ?? v3?.companyPulse?.items?.length ?? 0) > 0

  const refreshInsights = async () => {
    if (running || busy) return
    setRefreshing(true)
    try {
      if (config.mode === 'search' && list(config.boards).length > 0) {
        await act?.('run', { scope: 'boards' }, t('insights.toastUpdated'))
      } else {
        await act?.reload?.()
        act?.notify?.(t('insights.toastUpdated'))
      }
    } finally {
      setRefreshing(false)
    }
  }

  const jumpToTermJobs = (term, explicitIds = null) => {
    const ids = Array.isArray(explicitIds) && explicitIds.length > 0 ? explicitIds : []
    if (ids.length > 0) onExploreJobs?.({ label: term, ids })
    else onExploreJobs?.({ query: term })
  }

  const dispatchInsightsChat = ({ prompt, jobIds = [], includeResume = false, sourceIds = [] }) => {
    if (!sendToModelAllowed) {
      onSources?.('model')
      return
    }
    const allowedSources = new Set([
      ...shareableEvidence.map(e => e.sourceId),
      ...basisResumeSourceIds,
    ].filter(Boolean))
    const cleanSourceIds = [...new Set(list(sourceIds).filter(sid => sid && allowedSources.has(sid)))]
    const idSet = new Set(list(jobIds).filter(Boolean))
    const matchedJobs = idSet.size > 0
      ? list(state?.opportunities).filter(j => j?.id && idSet.has(j.id)).slice(0, 5)
      : []
    if (typeof onStartSession === 'function') {
      onStartSession({
        prompt,
        ...(includeResume && basisResumeObj ? { resume: basisResumeObj } : {}),
        ...(matchedJobs.length > 0 ? { jobs: matchedJobs } : {}),
        ...(cleanSourceIds.length > 0 ? { sourceIds: cleanSourceIds } : {}),
      })
    } else if (includeResume && typeof onResumeWithPrompt === 'function') {
      onResumeWithPrompt(cleanSourceIds.length ? { text: prompt, sourceIds: cleanSourceIds } : prompt)
    }
  }

  const renderChatBtn = ({ label, className = '', variant = 'ghost', onTrigger, disabled = false }) => {
    const lockedLabel = t('insights.modelSendLocked')
    const classes = [
      className,
      'ca-ins-chat-trigger',
      !sendToModelAllowed ? 'is-locked' : '',
    ].filter(Boolean).join(' ')
    if (variant === 'primary' || variant === 'outline') {
      return (
        <Button
          variant={sendToModelAllowed ? variant : 'outline'}
          size="sm"
          className={classes}
          disabled={disabled}
          data-locked={sendToModelAllowed ? undefined : 'true'}
          aria-label={sendToModelAllowed ? label : `${label}（${lockedLabel}）`}
          onClick={onTrigger}
        >
          {sendToModelAllowed ? label : (
            <span className="ca-ins-lock-inline">
              <LockGlyph />
              <span>{label}</span>
              <span className="ca-ins-lock-note">{lockedLabel}</span>
            </span>
          )}
        </Button>
      )
    }
    return (
      <button
        type="button"
        className={classes}
        disabled={disabled}
        data-locked={sendToModelAllowed ? undefined : 'true'}
        aria-label={sendToModelAllowed ? label : `${label}（${lockedLabel}）`}
        onClick={onTrigger}
      >
        {sendToModelAllowed ? label : (
          <span className="ca-ins-lock-inline">
            <LockGlyph />
            <span>{label}</span>
            <span className="ca-ins-lock-note">{lockedLabel}</span>
          </span>
        )}
      </button>
    )
  }

  if (radar?.loading && !stats) {
    return (
      <div ref={rootRef} className="ca-insights-screen" data-surface="insights">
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
      <div ref={rootRef} className="ca-insights-screen" data-surface="insights">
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

  const rawPulse = v3?.pulse ?? {}
  const rawFunnel = v3?.funnel ?? {}
  const rawBlockers = v3?.blockerBreakdown ?? {}
  const pulseOpenCount = rawPulse.openCount ?? rawFunnel.openCount ?? meta.totalOpenCount ?? stats?.activeCount ?? 0
  const pulseEvaluatedCount = rawPulse.evaluatedCount ?? meta.evaluatedCount ?? rawFunnel.evaluatedCount ?? 0
  const pulseUnscreenedCount = rawPulse.unscreenedCount ?? Math.max(0, pulseOpenCount - pulseEvaluatedCount)
  const pulseTopCount = rawPulse.topCount ?? rawFunnel.topCount ?? 0
  const pulseGoodCount = rawPulse.goodCount ?? rawFunnel.goodCount ?? 0
  const pulseFitCount = rawPulse.fitCount ?? rawFunnel.fitCount ?? (pulseTopCount + pulseGoodCount)
  const pulseMissingCount = rawPulse.missingProofCount ?? rawBlockers.missingProofCount ?? 0
  const pulseLevelCount = rawPulse.levelGapCount ?? rawBlockers.levelGapCount ?? 0
  const pulseNearFitCount = pulseMissingCount + pulseLevelCount
  const postSeed7dSeries = list(rawPulse.postSeed7dSeries)
    .map(pt => (typeof pt === 'number' ? pt : Number(pt?.added ?? pt?.count ?? pt?.value ?? 0)))
    .filter(n => Number.isFinite(n))
  const isDay1SeedOnly = Boolean(rawPulse.isDay1SeedOnly)
  const hasPulseOpened = rawPulse.openedPostSeed7d != null || rawPulse.postSeedNew7d != null || rawPulse.newPostSeed7d != null
  const postSeedNew7d = hasPulseOpened
    ? Number(rawPulse.openedPostSeed7d ?? rawPulse.postSeedNew7d ?? rawPulse.newPostSeed7d ?? 0)
    : (rawPulse.new7d ?? rawFunnel.newFit7dCount ?? 0)
  const postSeedNew7dIds = list(
    rawPulse.openedPostSeed7dIds ?? rawPulse.postSeedNew7dIds ?? rawPulse.newPostSeed7dIds ?? (hasPulseOpened ? [] : rawFunnel.newFit7dIds),
  )
  const stale14dCount = rawPulse.stale14dCount ?? 0
  const stale14dIds = list(rawPulse.stale14dIds)
  const pulseFitIds = list(rawPulse.fitIds ?? rawFunnel.fitIds)
  const hasReadyBreakdown = rawPulse.readyCount !== undefined
    && (rawPulse.readyCount > 0 || (meta.evaluatedD2 ?? 0) > 0)
  const displayReadyCount = hasReadyBreakdown ? rawPulse.readyCount : pulseFitCount
  const displayReadyTopCount = rawPulse.readyTopCount ?? pulseTopCount
  const displayReadyGoodCount = rawPulse.readyGoodCount ?? pulseGoodCount
  const displayReadyIds = hasReadyBreakdown ? list(rawPulse.readyIds) : pulseFitIds
  const missingProofIds = list(rawPulse.missingProofIds ?? rawBlockers.missingProofIds)
  const levelGapIds = list(rawPulse.levelGapIds ?? rawBlockers.levelGapIds)
  const nearFitIds = [...new Set([...missingProofIds, ...levelGapIds])]
  const levelGapRatio = rawPulse.levelGapRatio ?? (
    pulseEvaluatedCount > 0
      ? pulseLevelCount / Math.max(1, rawBlockers.totalD2 || pulseEvaluatedCount)
      : 0
  )

  const companyFit = v3?.companyFit ?? {
    items: list(v3?.companyPulse?.items).map(c => ({
      company: c.company,
      sampleUrl: c.sampleUrl || '',
      openNow: c.openNow ?? 0,
      evaluatedCount: 0,
      topCount: 0,
      goodCount: c.fitOpened28d ?? 0,
      fitCount: c.fitOpened28d ?? 0,
      openedPostSeed7d: 0,
      opened28d: c.opened28d ?? 0,
      closed28d: c.closed28d ?? null,
      stale14dCount: c.stale14dCount ?? 0,
      trend: c.trend || 'steady',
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
    items: list(stats?.topSkills).slice(0, 12).map(s => ({
      id: s.id,
      label: s.label,
      count: s.count,
      pct: s.pct,
      coverage: s.coverage || 'gap',
      evidenceTitle: s.matchedEvidence?.[0]?.title || '',
      deltaPct: s.deltaPct ?? null,
      trend: s.trend || 'steady',
      highSeniorPull: Boolean(s.highSeniorPull),
      inMissingProof: Boolean(s.inMissingProof),
      jobIds: list(s.jobIds),
    })),
    maxCount: Math.max(1, ...list(stats?.topSkills).slice(0, 12).map(s => s.count ?? 0)),
  }

  const totalCompaniesCount = rawPulse.totalCompanies ?? companyFit.totalCompanies ?? stats?.companyCount ?? 0
  const hasShareableEvidence = v3?.hasShareableEvidence !== undefined
    ? Boolean(v3.hasShareableEvidence)
    : shareableEvidence.length > 0
  const showWorkOnlyLegend = Boolean(v3?.hasShareableEvidence) || skillBars.items.some(s => s.coverage === 'in_work_only')

  const companiesByFit = [...companyFit.items].sort((a, b) => (
    companyFit.hasEvaluated
      ? ((b.fitCount ?? 0) - (a.fitCount ?? 0))
        || ((b.topCount ?? 0) - (a.topCount ?? 0))
        || ((b.openNow ?? 0) - (a.openNow ?? 0))
        || String(a.company || '').localeCompare(String(b.company || ''))
      : ((b.openNow ?? 0) - (a.openNow ?? 0))
        || ((b.openedPostSeed7d ?? 0) - (a.openedPostSeed7d ?? 0))
        || String(a.company || '').localeCompare(String(b.company || ''))
  ))
  const companiesByFresh = [...companyFit.items].sort((a, b) => (
    ((b.openedPostSeed7d ?? 0) - (a.openedPostSeed7d ?? 0))
    || ((b.opened28d ?? 0) - (a.opened28d ?? 0))
    || ((b.fitCount ?? 0) - (a.fitCount ?? 0))
    || ((b.openNow ?? 0) - (a.openNow ?? 0))
    || String(a.company || '').localeCompare(String(b.company || ''))
  ))
  const hasFreshCompanySignal = companyFit.items.some(c => (c.openedPostSeed7d ?? 0) > 0 || (c.opened28d ?? 0) > 0)
  const companySortOrderDiffers = companiesByFit.length > 1
    && companiesByFit.some((c, idx) => c.company !== companiesByFresh[idx]?.company)
  const showCompanySort = hasFreshCompanySignal && companySortOrderDiffers
  const sortedCompanies = (showCompanySort && companySort === 'fresh') ? companiesByFresh : companiesByFit

  const visibleCompanies = companyExpanded ? sortedCompanies : sortedCompanies.slice(0, 6)
  const hiddenCompanyCount = Math.max(0, sortedCompanies.length - 6)
  const visibleCities = cityExpanded ? cityFit.items : cityFit.items.slice(0, 6)
  const hiddenCityCount = Math.max(0, cityFit.items.length - 6)

  const baseSkillLimit = isNarrowContainer ? 6 : 8
  const visibleSkills = skillExpanded ? skillBars.items : skillBars.items.slice(0, baseSkillLimit)
  const hiddenSkillCount = Math.max(0, skillBars.items.length - baseSkillLimit)

  const gapSkills = skillBars.items.filter(s => s.coverage === 'gap')
  const top3GapIds = new Set(gapSkills.slice(0, 3).map(s => s.id))
  const isShareableWorkSkill = s => s.coverage === 'in_work_only' && v3?.hasShareableEvidence !== false && s.shareable !== false
  const actionableOrdered = [
    ...skillBars.items.filter(isShareableWorkSkill),
    ...skillBars.items.filter(s => s.coverage === 'gap' && (s.trend === 'rising' || s.highSeniorPull === true || s.inMissingProof === true)),
    ...skillBars.items.filter(s => s.coverage === 'gap' && top3GapIds.has(s.id)),
  ]
  const actionableSkillIds = new Set()
  for (const s of actionableOrdered) {
    if (actionableSkillIds.size >= 4) break
    actionableSkillIds.add(s.id)
  }

  const nextAction = v3?.nextAction ?? { kind: 'need_eval' }
  const canRefresh = list(config.boards).length > 0 || (stats?.jdCount ?? 0) > 0 || totalActiveCount > 0

  const rh = v3?.resumeHighlights
  const showResumeHighlights = Boolean(
    rh
    && rh.hasResume
    && !rh.resumeTooShort
    && (list(rh.topLines).length > 0 || list(rh.unusedLines).length > 0)
    && ((pulseEvaluatedCount >= 5 && (rh.staleEvalCount ?? 0) === 0) || (rh.matchedEvalCount ?? 0) >= 5),
  )
  const maxResumeLineHits = Math.max(1, ...list(rh?.topLines).map(l => l?.jobCount ?? 0))

  const careerLevelLabel = formatCareerLevelLabel(config.careerLevel, t)
  const targetOpenCount = targetStats?.activeCount ?? 0
  const allOpenCount = allStats?.activeCount ?? 0
  const targetFitForRecal = targetStats?.v3?.pulse?.readyCount ?? targetStats?.v3?.pulse?.fitCount ?? targetStats?.v3?.funnel?.fitCount ?? displayReadyCount
  const allFitForRecal = allStats?.v3?.pulse?.readyCount ?? allStats?.v3?.pulse?.fitCount ?? allStats?.v3?.funnel?.fitCount ?? targetFitForRecal
  const scopeDiverges = (allOpenCount - targetOpenCount >= 10) || (allFitForRecal - targetFitForRecal >= 5)
  const showRecalibrateTrigger = Boolean(
    (levelGapRatio >= 0.15 && pulseEvaluatedCount >= 3)
    || scopeDiverges
    || cityFit.offTargetHighlight,
  )

  const handleAddTargetCity = async city => {
    if (!city?.addToken || addingCityId) return
    const configPatch = city.expandPatch && typeof city.expandPatch === 'object'
      ? city.expandPatch
      : { targetCityAdd: city.addToken }
    setAddingCityId(city.id)
    try {
      await act('configure', { config: configPatch }, t('insights.cityAddedToast', { city: city.label }))
    } finally {
      setAddingCityId('')
    }
  }

  const handleRemoveTargetCity = async city => {
    const token = city?.addToken || city?.label || ''
    if (!token || addingCityId) return
    setAddingCityId(city.id)
    try {
      await act('configure', { config: { targetCityRemove: token } }, t('insights.cityRemovedToast', { city: city.label }))
    } finally {
      setAddingCityId('')
    }
  }

  const renderNextActionCard = () => {
    if (nextAction.kind === 'ready_to_apply') return null
    if (pulseEvaluatedCount === 0 && nextAction.kind === 'need_eval') return null

    if (nextAction.kind === 'need_boards') {
      return (
        <section className="ca-ins-dock-footer" aria-label={t('insights.nextActionAria')}>
          <div className="ca-ins-dock-footer-copy">
            <span className="ca-ins-dock-footer-kicker">{t('insights.nextActionLabel')}</span>
            <h3>{t('insights.emptyTitle')}</h3>
            <p>{t('insights.emptyDesc')}</p>
          </div>
          <div className="ca-ins-dock-footer-actions">
            <Button variant="primary" size="sm" onClick={() => onOpenJobs?.()}>
              {t('insights.emptyGoJobs')}
            </Button>
          </div>
        </section>
      )
    }

    if (nextAction.kind === 'need_resume') {
      return (
        <section className="ca-ins-dock-footer" aria-label={t('insights.nextActionAria')}>
          <div className="ca-ins-dock-footer-copy">
            <span className="ca-ins-dock-footer-kicker">{t('insights.nextActionLabel')}</span>
            <h3>{nextAction.resumeTooShort ? t('insights.nextResumeShortTitle') : t('insights.nextNoResumeTitle')}</h3>
            <p>{nextAction.resumeTooShort ? t('insights.nextResumeShortDesc') : t('insights.nextNoResumeDesc')}</p>
          </div>
          <div className="ca-ins-dock-footer-actions">
            <Button variant="primary" size="sm" onClick={() => onOpenResume?.()}>
              {nextAction.resumeTooShort ? t('insights.editResumeBtn') : t('insights.goImportResumeBtn')}
            </Button>
          </div>
        </section>
      )
    }

    if (nextAction.kind === 'work_gem') {
      const leadEvidence = list(stats?.coverageSummary?.hiddenGemSkills)?.[0]?.matchedEvidence?.[0]
      const weaveWorkGem = () => {
        const leadSourceId = leadEvidence?.id ? evidenceSourceById.get(leadEvidence.id) : ''
        const fallbackSourceIds = shareableEvidence
          .filter(e => e?.title && (e.title === nextAction.evidenceTitle || String(e.text || '').includes(nextAction.skillLabel || '')))
          .map(e => e.sourceId)
          .filter(Boolean)
        const sourceIds = leadSourceId ? [leadSourceId] : fallbackSourceIds
        dispatchInsightsChat({
          prompt: buildResumeWeavePrompt({
            title: nextAction.evidenceTitle || nextAction.skillLabel,
            detail: nextAction.skillLabel,
            locale,
          }),
          jobIds: list(nextAction.jobIds),
          includeResume: true,
          sourceIds,
        })
      }
      return (
        <section className="ca-ins-dock-footer is-warm" aria-label={t('insights.nextActionAria')}>
          <div className="ca-ins-dock-footer-copy">
            <span className="ca-ins-dock-footer-kicker">{t('insights.nextActionLabel')}</span>
            <h3>{t('insights.nextWorkGemTitle', { evidence: nextAction.evidenceTitle || nextAction.skillLabel })}</h3>
            <p>{t('insights.nextWorkGemDesc', { count: nextAction.jobCount, skill: nextAction.skillLabel })}</p>
          </div>
          <div className="ca-ins-dock-footer-actions">
            {renderChatBtn({
              label: t('insights.weaveIntoResume'),
              variant: 'primary',
              onTrigger: weaveWorkGem,
            })}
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
        <section className="ca-ins-dock-footer is-warm" aria-label={t('insights.nextActionAria')}>
          <div className="ca-ins-dock-footer-copy">
            <span className="ca-ins-dock-footer-kicker">{t('insights.nextActionLabel')}</span>
            <h3>{t('insights.nextMissingTitle', { count: nextAction.jobCount, quote: nextAction.quoteText })}</h3>
            <p>{t('insights.nextMissingDesc', { companies: nextAction.companyCount })}</p>
          </div>
          <div className="ca-ins-dock-footer-actions">
            {renderChatBtn({
              label: t('insights.fillGapBtn'),
              variant: 'primary',
              onTrigger: () => dispatchInsightsChat({
                prompt: buildGapStudyPrompt({
                  skill: nextAction.quoteText,
                  count: nextAction.jobCount,
                  goal: config.goal,
                  locale,
                }),
                jobIds: list(nextAction.jobIds),
                includeResume: true,
              }),
            })}
            <Button variant="outline" size="sm" onClick={() => jumpToTermJobs(truncateChipLabel(nextAction.quoteText), nextAction.jobIds)}>
              {t('insights.viewMatchedJobs', { count: nextAction.jobCount })}
            </Button>
          </div>
        </section>
      )
    }

    if (nextAction.kind === 'thin_proof_focus') {
      return (
        <section className="ca-ins-dock-footer is-warm" aria-label={t('insights.nextActionAria')}>
          <div className="ca-ins-dock-footer-copy">
            <span className="ca-ins-dock-footer-kicker">{t('insights.nextActionLabel')}</span>
            <h3>{t('insights.nextThinProofTitle', { count: nextAction.jobCount })}</h3>
            <p>{t('insights.nextThinProofDesc')}</p>
          </div>
          <div className="ca-ins-dock-footer-actions">
            <Button variant="primary" size="sm" onClick={() => jumpToTermJobs(t('insights.pulseMissingShort', { count: nextAction.jobCount }), nextAction.jobIds)}>
              {t('insights.viewMatchedJobs', { count: nextAction.jobCount })}
            </Button>
          </div>
        </section>
      )
    }

    if (nextAction.kind === 'level_gap_focus') {
      return (
        <section className="ca-ins-dock-footer" aria-label={t('insights.nextActionAria')}>
          <div className="ca-ins-dock-footer-copy">
            <span className="ca-ins-dock-footer-kicker">{t('insights.nextActionLabel')}</span>
            <h3>{t('insights.nextLevelGapTitle', { count: nextAction.jobCount })}</h3>
            <p>{t('insights.nextLevelGapDesc')}</p>
          </div>
          <div className="ca-ins-dock-footer-actions">
            {renderChatBtn({
              label: t('insights.recalibrateBtn'),
              variant: 'primary',
              onTrigger: () => dispatchInsightsChat({
                prompt: buildRecalibratePrompt({
                  goal: config.goal,
                  targetCities: config.targetCities,
                  careerLevel: careerLevelLabel,
                  evaluatedCount: pulseEvaluatedCount,
                  targetOpen: targetOpenCount,
                  allOpen: allOpenCount,
                  targetFit: targetFitForRecal,
                  allFit: allFitForRecal,
                  levelGapCount: pulseLevelCount || nextAction.jobCount || 0,
                  offTargetCity: cityFit.offTargetHighlight?.label || '',
                  locale,
                }),
                jobIds: list(nextAction.jobIds),
                includeResume: true,
              }),
            })}
            <Button variant="outline" size="sm" onClick={() => jumpToTermJobs(t('insights.pulseLevelShort', { count: nextAction.jobCount }), nextAction.jobIds)}>
              {t('insights.viewMatchedJobs', { count: nextAction.jobCount })}
            </Button>
          </div>
        </section>
      )
    }

    if (nextAction.kind === 'new_fit_roles') {
      return (
        <section className="ca-ins-dock-footer" aria-label={t('insights.nextActionAria')}>
          <div className="ca-ins-dock-footer-copy">
            <span className="ca-ins-dock-footer-kicker">{t('insights.nextActionLabel')}</span>
            <h3>{t('insights.nextNewFitTitle', { count: nextAction.jobCount })}</h3>
            <p>{list(nextAction.companies).join(' · ') || t('insights.nextNewFitDesc', { companies: String(nextAction.companyCount || 1) })}</p>
          </div>
          <div className="ca-ins-dock-footer-actions">
            <Button variant="primary" size="sm" onClick={() => jumpToTermJobs(t('insights.nextNewFitShort'), nextAction.jobIds)}>
              {t('insights.viewMatchedJobs', { count: nextAction.jobCount })}
            </Button>
          </div>
        </section>
      )
    }

    return (
      <section className="ca-ins-dock-footer" aria-label={t('insights.nextActionAria')}>
        <div className="ca-ins-dock-footer-copy">
          <span className="ca-ins-dock-footer-kicker">{t('insights.nextActionLabel')}</span>
          <h3>{nextAction.staleOnly ? t('insights.nextStaleEvalTitle') : t('insights.nextNeedEvalTitle')}</h3>
          <p>{nextAction.staleOnly ? t('insights.nextStaleEvalDesc') : t('insights.nextNeedEvalDesc')}</p>
        </div>
        <div className="ca-ins-dock-footer-actions">
          <Button variant="primary" size="sm" onClick={() => onOpenJobs?.()}>
            {t('insights.goEvaluateJobsBtn')}
          </Button>
        </div>
      </section>
    )
  }

  const nearMissingPct = pulseNearFitCount > 0 ? Math.round((pulseMissingCount / pulseNearFitCount) * 100) : 0
  const nearLevelPct = pulseNearFitCount > 0 ? Math.max(0, 100 - nearMissingPct) : 0
  const showSparkline = pulseEvaluatedCount > 0 && postSeed7dSeries.length >= 2 && !isDay1SeedOnly

  return (
    <div ref={rootRef} className="ca-insights-screen" data-surface="insights">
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
              {t('insights.scopeTarget')} <b>{targetOpenCount}</b>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'all'}
              className={`ca-lens-pill${scope === 'all' ? ' is-active' : ''}`}
              onClick={() => setScope('all')}
            >
              {t('insights.scopeAll')} <b>{allOpenCount}</b>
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
            variant="outline"
            size="sm"
            className="ca-nowrap-btn"
            disabled={running || Boolean(busy) || !canRefresh}
            onClick={() => void refreshInsights()}
          >
            {running ? t('insights.refreshingData') : t('insights.refreshData')}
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

      {/* Band 1: Recessed Mineral Overview Dock + Single Next Move */}
      <section className="ca-ins-pulse-band" aria-label={t('insights.pulseAria')}>
        <div className="ca-ins-dock">
          {pulseEvaluatedCount === 0 ? (
            <div className="ca-ins-day1-banner">
              <button type="button" className="ca-ins-day1-left" onClick={() => onOpenJobs?.()}>
                <div className="ca-ins-dock-cell-head">
                  <PatrolEmblem size={22} active />
                  <span className="ca-ins-pulse-label">
                    {scope === 'target' ? t('insights.pulseTileTarget') : t('insights.pulseTileAll')}
                  </span>
                </div>
                <strong className="ca-ins-pulse-num">{pulseOpenCount.toLocaleString()}</strong>
                {(stats?.verifiedCount !== undefined || stats?.candidateCount !== undefined) && scope === 'target' && (
                  <span className="ca-ins-pulse-sub">
                    {t('insights.pulseRoleFitBreakdown', { verified: stats?.verifiedCount ?? 0, candidate: stats?.candidateCount ?? 0 })}
                  </span>
                )}
                <span className="ca-ins-pulse-sub">
                  {postSeedNew7d > 0 && !isDay1SeedOnly
                    ? t('insights.pulseDay1PostSeed', { count: postSeedNew7d, companies: totalCompaniesCount })
                    : t('insights.pulseDay1Tag', { companies: totalCompaniesCount })}
                </span>
              </button>
              <div className="ca-ins-day1-right">
                <div className="ca-ins-day1-status">
                  <strong>{t('insights.pulseUnevaluatedTitle')}</strong>
                  <span>{t('insights.pulseUnevaluatedDesc')}</span>
                </div>
                <Button variant="primary" size="sm" className="ca-nowrap-btn" onClick={() => onOpenJobs?.()}>
                  {t('insights.pulseScreenFirstBtn')}
                </Button>
              </div>
            </div>
          ) : (
            <div className="ca-ins-dock-metrics">
              <div className="ca-ins-dock-cell">
                <button type="button" className="ca-ins-dock-cell-hit" onClick={() => onOpenJobs?.()}>
                  <div className="ca-ins-dock-cell-head">
                    <PatrolEmblem size={24} active />
                    <span className="ca-ins-pulse-label">
                      {scope === 'target' ? t('insights.pulseTileTarget') : t('insights.pulseTileAll')}
                    </span>
                    {showSparkline && (
                      <Sparkline7d series={postSeed7dSeries} ariaLabel={t('insights.pulseSparklineAria')} />
                    )}
                  </div>
                  <strong className="ca-ins-pulse-num">{pulseOpenCount.toLocaleString()}</strong>
                </button>
                <div className="ca-ins-pulse-meta-row">
                  {(stats?.verifiedCount !== undefined || stats?.candidateCount !== undefined) && scope === 'target' && (
                    <span className="ca-ins-pulse-sub">
                      {t('insights.pulseRoleFitBreakdown', { verified: stats?.verifiedCount ?? 0, candidate: stats?.candidateCount ?? 0 })}
                    </span>
                  )}
                  {postSeedNew7d > 0 && !isDay1SeedOnly && (
                    <button
                      type="button"
                      className="ca-ins-pulse-pill"
                      onClick={() => (
                        postSeedNew7dIds.length > 0
                          ? jumpToTermJobs(t('insights.nextNewFitShort'), postSeedNew7dIds)
                          : onOpenJobs?.()
                      )}
                    >
                      {t('insights.pulseNew7dPill', { count: postSeedNew7d })}
                    </button>
                  )}
                  {stale14dCount > 0 && (
                    stale14dIds.length > 0 ? (
                      <button
                        type="button"
                        className="ca-ins-pulse-muted-btn"
                        onClick={() => jumpToTermJobs(t('insights.pulseStale14d', { count: stale14dCount }), stale14dIds)}
                      >
                        {t('insights.pulseStale14d', { count: stale14dCount })}
                      </button>
                    ) : (
                      <span className="ca-ins-pulse-sub">{t('insights.pulseStale14d', { count: stale14dCount })}</span>
                    )
                  )}
                  {pulseUnscreenedCount > 0 && (
                    <span className="ca-ins-pulse-sub">{t('insights.pulseUnscreenedNote', { count: pulseUnscreenedCount })}</span>
                  )}
                  {isDay1SeedOnly && postSeedNew7d === 0 && stale14dCount === 0 && pulseUnscreenedCount === 0 && (
                    <span className="ca-ins-pulse-sub">{t('insights.pulseDay1Tag', { companies: totalCompaniesCount })}</span>
                  )}
                </div>
              </div>

              <button
                type="button"
                className="ca-ins-dock-cell is-featured"
                disabled={displayReadyIds.length === 0}
                onClick={() => {
                  if (displayReadyIds.length > 0) jumpToTermJobs(t('insights.pulseReadyTitle'), displayReadyIds)
                }}
              >
                <div className="ca-ins-dock-cell-head">
                  <FitTargetEmblem size={24} />
                  <span className="ca-ins-pulse-label">{t('insights.pulseReadyTitle')}</span>
                </div>
                <strong className="ca-ins-pulse-num is-ready">{displayReadyCount.toLocaleString()}</strong>
                <span className="ca-ins-pulse-sub">
                  {t('insights.pulseReadySub', { top: displayReadyTopCount, good: displayReadyGoodCount })}
                </span>
              </button>

              <button
                type="button"
                className="ca-ins-dock-cell"
                disabled={nearFitIds.length === 0}
                onClick={() => {
                  if (nearFitIds.length > 0) jumpToTermJobs(t('insights.pulseNearFitTitle'), nearFitIds)
                }}
              >
                <div className="ca-ins-dock-cell-head">
                  <IntelEmblem size={24} active />
                  <span className="ca-ins-pulse-label">{t('insights.pulseNearFitTitle')}</span>
                </div>
                <strong className="ca-ins-pulse-num">{pulseNearFitCount.toLocaleString()}</strong>
                <span className="ca-ins-near-bar" aria-hidden="true">
                  {pulseMissingCount > 0 && (
                    <span className="ca-ins-near-seg is-missing" style={{ width: `${Math.max(8, nearMissingPct)}%` }} />
                  )}
                  {pulseLevelCount > 0 && (
                    <span className="ca-ins-near-seg is-level" style={{ width: `${Math.max(8, nearLevelPct)}%` }} />
                  )}
                </span>
                <span className="ca-ins-pulse-sub">
                  {t('insights.pulseMissingShort', { count: pulseMissingCount })} · {t('insights.pulseLevelShort', { count: pulseLevelCount })}
                </span>
              </button>
            </div>
          )}

          {renderNextActionCard()}
        </div>
      </section>

      {/* Band 2: Skill Demand × My Proof */}
      {skillBars.items.length > 0 && (
        <section className="ca-ins-card" aria-label={t('insights.skillsChartTitle')}>
          <div className="ca-ins-chart-head">
            <h4>{t('insights.skillsChartTitle')}</h4>
            <div className="ca-ins-chart-legend">
              <span className="ca-ins-legend-item">
                <i className="ca-ins-legend-dot is-skill-covered" />
                {t('insights.skillStateCovered')}
              </span>
              {showWorkOnlyLegend && (
                <span className="ca-ins-legend-item">
                  <i className="ca-ins-legend-dot is-skill-work" />
                  {t('insights.skillStateWorkOnly')}
                </span>
              )}
              <span className="ca-ins-legend-item">
                <i className="ca-ins-legend-dot is-skill-gap" />
                {t('insights.skillStateGap')}
              </span>
            </div>
          </div>

          <div className="ca-ins-skill-grid">
            {visibleSkills.map(skill => {
              const barPct = Math.max(4, Math.min(100, Number(skill.pct) || Math.round((skill.count / Math.max(1, skillBars.maxCount)) * 100)))
              const hasDelta = skill.deltaPct !== null && skill.deltaPct !== undefined && Number(skill.deltaPct) !== 0
              const deltaVal = hasDelta ? Number(skill.deltaPct) : 0
              const isActionable = actionableSkillIds.has(skill.id)
              const showWeaveCta = isActionable && isShareableWorkSkill(skill)
              const showBuildCta = isActionable && skill.coverage === 'gap'
              const toneClass = skill.coverage === 'covered'
                ? 'is-skill-covered'
                : skill.coverage === 'in_work_only'
                  ? 'is-skill-work'
                  : 'is-skill-gap-hollow'
              const skillSourceIds = shareableEvidence
                .filter(e => e?.title && (e.title === skill.evidenceTitle || String(e.text || '').includes(skill.label || '')))
                .map(e => e.sourceId)
                .filter(Boolean)

              return (
                <div key={skill.id} className="ca-ins-skill-row">
                  <div className="ca-ins-skill-head">
                    <div className="ca-ins-skill-title-group">
                      <button
                        type="button"
                        className="ca-ins-skill-name-btn"
                        onClick={() => jumpToTermJobs(skill.label, skill.jobIds)}
                      >
                        {skill.label}
                      </button>
                      {skill.highSeniorPull === true && (
                        <span className="ca-ins-skill-senior-badge">{t('insights.skillSeniorPullBadge')}</span>
                      )}
                      {hasDelta && (
                        <span className={`ca-ins-skill-delta ${deltaVal > 0 ? 'is-up' : 'is-down'}`}>
                          {deltaVal > 0
                            ? t('insights.skillDeltaUp', { pct: deltaVal })
                            : t('insights.skillDeltaDown', { pct: deltaVal })}
                        </span>
                      )}
                    </div>
                    <div className="ca-ins-skill-right">
                      <span className="ca-ins-skill-count">
                        {t('insights.skillCountMeta', { pct: skill.pct ?? barPct, count: skill.count })}
                      </span>
                      {showWeaveCta && renderChatBtn({
                        label: t('insights.skillWeaveBtn'),
                        className: 'ca-ins-skill-cta is-work',
                        onTrigger: () => dispatchInsightsChat({
                          prompt: buildResumeWeavePrompt({
                            title: skill.evidenceTitle || skill.label,
                            detail: skill.label,
                            locale,
                          }),
                          jobIds: list(skill.jobIds),
                          includeResume: true,
                          sourceIds: skillSourceIds,
                        }),
                      })}
                      {showBuildCta && renderChatBtn({
                        label: t('insights.skillBuildBtn'),
                        className: 'ca-ins-skill-cta',
                        onTrigger: () => dispatchInsightsChat({
                          prompt: buildGapStudyPrompt({
                            skill: skill.label,
                            count: skill.count,
                            goal: config.goal,
                            locale,
                          }),
                          jobIds: list(skill.jobIds),
                          includeResume: true,
                        }),
                      })}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="ca-ins-bar-track is-slim ca-ins-bar-track-btn"
                    aria-label={skill.label}
                    onClick={() => jumpToTermJobs(skill.label, skill.jobIds)}
                  >
                    <span className={`ca-ins-bar-seg ${toneClass}`} style={{ width: `${barPct}%` }} />
                  </button>
                </div>
              )
            })}
          </div>
          {hiddenSkillCount > 0 && (
            <button
              type="button"
              className="ca-text-button ca-ins-company-more-btn"
              onClick={() => setSkillExpanded(cur => !cur)}
            >
              {skillExpanded ? t('insights.skillsShowLess') : t('insights.skillsShowMore', { count: skillBars.items.length })}
            </button>
          )}
        </section>
      )}

      {/* Band 3: Company Stability + City Opportunities */}
      <section className="ca-ins-charts-grid" aria-label={t('insights.mainGridAria')}>
        <section className="ca-ins-card" aria-label={t('insights.companyChartTitle')}>
          <div className="ca-ins-chart-head">
            <h4>{t('insights.companyChartTitle')}</h4>
            {showCompanySort && (
              <div className="ca-ins-sort-pills" role="tablist" aria-label={t('insights.companySortAria')}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={companySort === 'fresh'}
                  className={`ca-ins-sort-pill${companySort === 'fresh' ? ' is-active' : ''}`}
                  onClick={() => setCompanySort('fresh')}
                >
                  {t('insights.companySortFresh')}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={companySort === 'fit'}
                  className={`ca-ins-sort-pill${companySort === 'fit' ? ' is-active' : ''}`}
                  onClick={() => setCompanySort('fit')}
                >
                  {t('insights.companySortFit')}
                </button>
              </div>
            )}
          </div>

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

          {sortedCompanies.length === 0 ? (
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
                  const sig = getCompanySignal(comp, companyFit.hasEvaluated, isDay1SeedOnly)
                  const openCompanyJobs = () => (
                    comp.fitJobIds?.length > 0
                      ? onExploreJobs?.({ label: `${comp.company} · ${t('insights.pulseReadyTitle')}`, ids: comp.fitJobIds })
                      : onExploreJobs?.({ company: { key: comp.company, company: comp.company, label: comp.company } })
                  )

                  return (
                    <div key={comp.company} className={`ca-ins-company-row${comp.lowSample ? ' is-low-sample' : ''}`}>
                      <button type="button" className="ca-ins-company-row-hit" onClick={openCompanyJobs}>
                        <div className="ca-ins-company-row-top">
                          <span className="ca-ins-company-identity">
                            <CompanyAvatar company={comp.company} url={comp.sampleUrl || ''} size={18} />
                            <span className="ca-ins-company-name">{comp.company}</span>
                          </span>
                          <span className="ca-ins-company-badges">
                            <span className={`ca-ins-company-status ${sig.tagTone}`}>
                              {sig.isDay1 ? t(sig.tagKey, { count: comp.openNow }) : t(sig.tagKey)}
                            </span>
                            <strong className="ca-ins-company-count">
                              {companyFit.hasEvaluated
                                ? t('insights.companyFitMeta', { fit: comp.fitCount })
                                : t('insights.companyOpenMeta', { count: comp.openNow })}
                            </strong>
                          </span>
                        </div>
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
                      </button>
                      {sig.isAnomalous && (
                        <div className="ca-ins-company-row-foot">
                          {renderChatBtn({
                            label: sig.isChurning
                              ? t('insights.companyCheckChurnBtn')
                              : (sig.anomalyKind === 'surge_no_fit'
                                ? t('insights.companyCheckSurgeBtn')
                                : t('insights.companyCheckStaleBtn')),
                            className: 'ca-ins-company-cta',
                            onTrigger: () => dispatchInsightsChat({
                              prompt: buildCompanyAnomalyPrompt({
                                company: comp.company,
                                kind: sig.anomalyKind,
                                openNow: comp.openNow ?? 0,
                                openedPostSeed7d: comp.openedPostSeed7d ?? 0,
                                stale14dCount: comp.stale14dCount ?? 0,
                                closed28d: comp.closed28d ?? null,
                                fitCount: comp.fitCount ?? 0,
                                goal: config.goal,
                                locale,
                              }),
                              jobIds: list(comp.allJobIds).length > 0 ? list(comp.allJobIds) : list(comp.fitJobIds),
                            }),
                          })}
                        </div>
                      )}
                    </div>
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
                  count: cityFit.offTargetHighlight.marginalAddCount ?? 0,
                })}
              </span>
              <div className="ca-ins-city-callout-actions">
                <Button
                  variant="outline"
                  size="sm"
                  className="ca-nowrap-btn"
                  disabled={Boolean(busy) || addingCityId === cityFit.offTargetHighlight.id}
                  onClick={() => void handleAddTargetCity(cityFit.offTargetHighlight)}
                >
                  {t('insights.cityAddGoalBtn')}
                </Button>
                {renderChatBtn({
                  label: t('insights.cityChatExpandBtn'),
                  className: 'ca-ins-city-chat-btn',
                  onTrigger: () => dispatchInsightsChat({
                    prompt: buildCityExpandPrompt({
                      city: cityFit.offTargetHighlight.label,
                      count: cityFit.offTargetHighlight.marginalAddCount ?? 0,
                      goal: config.goal,
                      locale,
                    }),
                    jobIds: list(cityFit.offTargetHighlight.marginalAddIds).length > 0
                      ? list(cityFit.offTargetHighlight.marginalAddIds)
                      : list(cityFit.offTargetHighlight.fitJobIds),
                  }),
                })}
              </div>
            </div>
          )}

          {cityFit.items.length === 0 ? (
            <p className="ca-meta">{t('insights.companyPulseEmpty')}</p>
          ) : (
            <>
              <div className="ca-ins-bar-list">
                {visibleCities.map(city => {
                  const val = city.isTarget
                    ? (cityFit.hasEvaluated ? city.fitCount : city.openNow)
                    : (city.marginalAddCount ?? 0)
                  const pct = Math.max(val > 0 ? 4 : 0, (val / Math.max(1, cityFit.maxBarValue)) * 100)
                  const jumpIds = city.isTarget
                    ? (city.fitJobIds?.length > 0 ? city.fitJobIds : city.allJobIds)
                    : (city.marginalAddIds?.length > 0 ? city.marginalAddIds : city.fitJobIds)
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
                          {city.addedViaTargetCities && (
                            <span className="ca-ins-added-city-tag">{t('insights.cityAddedTag')}</span>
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
                            {city.isTarget
                              ? (cityFit.hasEvaluated
                                ? t('insights.companyFitMeta', { fit: city.fitCount })
                                : t('insights.companyOpenMeta', { count: city.openNow }))
                              : t('insights.cityMarginalAdd', { count: city.marginalAddCount ?? 0 })}
                          </strong>
                        </span>
                      </button>
                      {!city.isTarget && city.addToken && (city.marginalAddCount ?? 0) > 0 && (!cityFit.offTargetHighlight || cityFit.offTargetHighlight.id !== city.id) && (
                        <button
                          type="button"
                          className="ca-text-button ca-nowrap-btn"
                          disabled={Boolean(busy) || addingCityId === city.id}
                          onClick={() => void handleAddTargetCity(city)}
                        >
                          {t('insights.cityAddGoalBtn')}
                        </button>
                      )}
                      {city.addedViaTargetCities && (
                        <button
                          type="button"
                          className="ca-text-button ca-nowrap-btn"
                          disabled={Boolean(busy) || addingCityId === city.id}
                          onClick={() => void handleRemoveTargetCity(city)}
                        >
                          {t('insights.cityRemoveGoalBtn')}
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
              {cityFit.hasCityFilter && ((cityFit.nationwideCount ?? 0) > 0 || (cityFit.unspecifiedCount ?? 0) > 0) && (
                <div className="ca-ins-city-bucket-notes">
                  {(cityFit.nationwideCount ?? 0) > 0 && (
                    <button
                      type="button"
                      className="ca-text-button"
                      onClick={() => jumpToTermJobs(t('insights.cityNationwideNote', { count: cityFit.nationwideCount }), list(cityFit.nationwideIds))}
                    >
                      {t('insights.cityNationwideNote', { count: cityFit.nationwideCount })}
                    </button>
                  )}
                  {(cityFit.unspecifiedCount ?? 0) > 0 && (
                    <button
                      type="button"
                      className="ca-text-button"
                      onClick={() => jumpToTermJobs(t('insights.cityUnspecifiedNote', { count: cityFit.unspecifiedCount }), list(cityFit.unspecifiedIds))}
                    >
                      {t('insights.cityUnspecifiedNote', { count: cityFit.unspecifiedCount })}
                    </button>
                  )}
                </div>
              )}
            </>
          )}

          {showRecalibrateTrigger && (
            <div className="ca-ins-recalibrate-strip">
              {renderChatBtn({
                label: t('insights.recalibrateBtn'),
                className: 'ca-ins-recalibrate-btn',
                onTrigger: () => dispatchInsightsChat({
                  prompt: buildRecalibratePrompt({
                    goal: config.goal,
                    targetCities: config.targetCities,
                    careerLevel: careerLevelLabel,
                    evaluatedCount: pulseEvaluatedCount,
                    targetOpen: targetOpenCount,
                    allOpen: allOpenCount,
                    targetFit: targetFitForRecal,
                    allFit: allFitForRecal,
                    levelGapCount: pulseLevelCount,
                    offTargetCity: cityFit.offTargetHighlight?.label || '',
                    locale,
                  }),
                  jobIds: levelGapIds.length > 0 ? levelGapIds : displayReadyIds,
                  includeResume: true,
                }),
              })}
            </div>
          )}
        </section>
      </section>

      {/* Band 4: Resume Hit-Weight */}
      {showResumeHighlights && (
        <section className="ca-ins-card ca-ins-resume-card" aria-label={t('insights.resumeHighlightsAria')}>
          <div className="ca-ins-chart-head">
            <h4>{t('insights.resumeHighlightsTitle')}</h4>
            {renderChatBtn({
              label: t('insights.tailorResumeToJdBtn'),
              variant: 'outline',
              onTrigger: () => dispatchInsightsChat({
                prompt: buildTailorResumePrompt({
                  topLines: rh.topLines,
                  unusedLines: rh.unusedLines,
                  goal: config.goal,
                  locale,
                }),
                jobIds: missingProofIds.length > 0 ? missingProofIds : pulseFitIds,
                includeResume: true,
                sourceIds: basisResumeSourceIds,
              }),
            })}
          </div>

          {list(rh.topLines).length > 0 && (
            <div className="ca-ins-resume-lines">
              {list(rh.topLines).map(line => {
                const hitPct = Math.max(8, Math.round(((line.jobCount ?? 0) / maxResumeLineHits) * 100))
                const sampleJobs = list(line.sampleJobs)
                return (
                  <button
                    key={line.id}
                    type="button"
                    className="ca-ins-resume-line"
                    onClick={() => jumpToTermJobs(truncateChipLabel(line.text), line.jobIds)}
                  >
                    <div className="ca-ins-resume-line-head">
                      <span className="ca-ins-resume-line-text">{line.text}</span>
                      <strong className="ca-ins-resume-line-hits">
                        {t('insights.resumeLineHits', { count: line.jobCount })}
                      </strong>
                    </div>
                    <span className="ca-ins-bar-track is-slim" aria-hidden="true">
                      <span className="ca-ins-bar-seg is-skill-covered" style={{ width: `${hitPct}%` }} />
                    </span>
                    {sampleJobs.length > 0 && (
                      <div className="ca-ins-resume-evidence">
                        {sampleJobs.slice(0, 2).map(sj => (
                          <span key={sj.id} className="ca-ins-resume-ev-chip">
                            {sj.company ? `${sj.company} · ` : ''}{sj.jdQuote || sj.title}
                          </span>
                        ))}
                      </div>
                    )}
                  </button>
                )
              })}
            </div>
          )}

          {list(rh.unusedLines).length > 0 && (
            <div className="ca-ins-unused-lines">
              <span className="ca-ins-unused-head">{t('insights.unusedResumeHead')}</span>
              <div className="ca-ins-unused-list">
                {list(rh.unusedLines).map(line => (
                  <span key={line.id} className="ca-ins-unused-item">{line.text}</span>
                ))}
                {(rh.unusedCount ?? 0) > list(rh.unusedLines).length && (
                  <span className="ca-ins-unused-extra">
                    {t('insights.unusedResumeExtra', { count: rh.unusedCount - list(rh.unusedLines).length })}
                  </span>
                )}
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  )
}
