import React from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import CompanyAvatar from './CompanyAvatar.jsx'
import { EmptySearchEmblem, FitTargetEmblem, IntelEmblem, PatrolEmblem, ResumeChipBadge } from './Emblems.jsx'
import { readableDate } from './shared.js'
import { useI18n } from './i18n.jsx'
import {
  buildCityExpandPrompt,
  buildCompanyAnomalyPrompt,
  buildGapStudyPrompt,
  buildRecalibratePrompt,
  buildResumeWeavePrompt,
  buildTailorResumePrompt,
} from './insights-prompts.js'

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

let cachedChartModulePromise = null
function loadMarketChartsChunk() {
  if (typeof __dshAsyncRequire === 'function') {
    if (!cachedChartModulePromise) {
      cachedChartModulePromise = __dshAsyncRequire('./client.market-charts.js').catch(err => {
        cachedChartModulePromise = null
        throw err
      })
    }
    return cachedChartModulePromise
  }
  if (typeof globalThis !== 'undefined' && typeof globalThis.__NIUMA_LOAD_MARKET_CHARTS__ === 'function') {
    return globalThis.__NIUMA_LOAD_MARKET_CHARTS__()
  }
  return Promise.resolve(null)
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
  const isEn = locale === 'en'
  const rootRef = React.useRef(null)
  const [scope, setScope] = React.useState('target') // 'target' | 'all'
  const [companySort, setCompanySort] = React.useState('fit') // 'fit' | 'fresh'
  const [companyView, setCompanyView] = React.useState('heatmap') // 'heatmap' | 'list'
  const [companyExpanded, setCompanyExpanded] = React.useState(false)
  const [cityExpanded, setCityExpanded] = React.useState(false)
  const [showSkillTable, setShowSkillTable] = React.useState(false)
  const [selectedSkillId, setSelectedSkillId] = React.useState('')
  const [addingCityId, setAddingCityId] = React.useState('')
  const [refreshing, setRefreshing] = React.useState(false)
  const [aiExpanded, setAiExpanded] = React.useState(false)
  const [containerWidth, setContainerWidth] = React.useState(960)
  const [chartMod, setChartMod] = React.useState(null)
  const [chartLoadError, setChartLoadError] = React.useState(false)

  React.useEffect(() => {
    const el = rootRef.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(entries => {
      const width = entries?.[0]?.contentRect?.width
      if (typeof width === 'number' && width > 0) {
        setContainerWidth(width)
      }
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  React.useEffect(() => {
    let cancelled = false
    void loadMarketChartsChunk().then(mod => {
      if (cancelled) return
      if (mod) {
        setChartMod(mod)
        setChartLoadError(false)
      } else {
        setChartLoadError(true)
      }
    }).catch(() => {
      if (!cancelled) setChartLoadError(true)
    })
    return () => { cancelled = true }
  }, [])

  const isCompactViewport = containerWidth <= 680
  const isNarrowContainer = containerWidth <= 480

  const radar = state?.marketRadar ?? null
  const config = state?.config ?? {}
  const displayGoal = String(state?.intent?.roleSummary || config.goal || '').trim()
  const stats = radar?.[scope] ?? radar?.target ?? null
  const targetStats = radar?.target ?? null
  const allStats = radar?.all ?? null
  const rawReport = radar?.reports?.[scope] ?? null
  const activeReport = rawReport && typeof rawReport === 'object'
    ? (rawReport.report && typeof rawReport.report === 'object'
      ? { ...rawReport.report, generatedAt: rawReport.generatedAt || rawReport.report.generatedAt || null }
      : rawReport)
    : null
  const v3 = stats?.v3 ?? null
  const sendToModelAllowed = config?.sendToModel === true
  const aiSynthBusy = busy === 'market-insight'

  const shareableEvidence = React.useMemo(
    () => list(state?.evidence).filter(e => e && e.status === 'approved' && e.shareable === true && e.granted !== false),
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

  const runAiBrief = async () => {
    if (!sendToModelAllowed) {
      onSources?.('model')
      return
    }
    if (busy || aiSynthBusy) return
    await act?.('market-insight', { scope, force: true })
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
          <Button variant="outline" size="sm" onClick={() => void refreshInsights()} disabled={running || Boolean(busy) || !list(config.boards).length}>
            {running ? t('insights.refreshingData') : t('insights.refreshData')}
          </Button>
        </div>

        <section className="ca-ins-empty-shell" aria-label={t('insights.emptyTitle')}>
          <EmptySearchEmblem size={44} />
          <h3>{t('insights.emptyTitle')}</h3>
          <p>{t('insights.emptyDesc')}</p>
          <div className="ca-ins-empty-actions">
            <Button variant="primary" size="sm" onClick={() => onOpenJobs?.()}>
              {t('insights.emptyGoJobs')}
            </Button>
            <Button variant="outline" size="sm" onClick={() => onSources?.('watch')}>
              {t('insights.emptyCheckWatch')}
            </Button>
          </div>
        </section>
      </div>
    )
  }

  const meta = v3?.meta ?? {
    evaluatedCount: 0,
    evaluatedD2: 0,
    totalOpenCount: stats?.activeCount ?? 0,
    jdCount: stats?.jdCount ?? 0,
    titleOnlyCount: stats?.titleOnlyCount ?? 0,
    jdCompanyCount: stats?.jdCompanyCount ?? 0,
    lastEvaluatedAt: null,
    hasResume: Boolean(stats?.coverageSummary?.hasResume),
    resumeTooShort: false,
    pendingEvidenceCount: 0,
  }
  const rawPulse = v3?.pulse ?? {}
  const rawFunnel = v3?.funnel ?? {}
  const rawBlockers = v3?.blockerBreakdown ?? {}

  const pulseOpenCount = rawPulse.openCount ?? rawFunnel.openCount ?? stats?.activeCount ?? 0
  const pulseEvaluatedCount = rawPulse.evaluatedCount ?? rawFunnel.evaluatedCount ?? meta.evaluatedCount ?? 0
  const pulseUnscreenedCount = rawPulse.unscreenedCount ?? Math.max(0, pulseOpenCount - pulseEvaluatedCount)
  const pulseReadyCount = rawPulse.readyCount ?? rawBlockers.readyCount ?? rawFunnel.fitCount ?? 0
  const pulseReadyTopCount = rawPulse.readyTopCount ?? rawFunnel.topCount ?? 0
  const pulseReadyGoodCount = rawPulse.readyGoodCount ?? rawFunnel.goodCount ?? 0
  const pulseMissingCount = rawPulse.missingProofCount ?? rawBlockers.missingProofCount ?? 0
  const pulseLevelCount = rawPulse.levelGapCount ?? rawBlockers.levelGapCount ?? 0
  const pulseNearFitCount = pulseMissingCount + pulseLevelCount

  const pulseReadyIds = list(rawPulse.readyIds)
  const pulseFitIds = list(rawPulse.fitIds).length > 0 ? list(rawPulse.fitIds) : list(rawFunnel.fitIds)
  const displayReadyCount = pulseReadyIds.length > 0 || rawPulse.readyCount !== undefined ? pulseReadyCount : 0
  const displayReadyTopCount = pulseReadyIds.length > 0 || rawPulse.readyCount !== undefined ? pulseReadyTopCount : 0
  const displayReadyGoodCount = pulseReadyIds.length > 0 || rawPulse.readyCount !== undefined ? pulseReadyGoodCount : 0
  const displayReadyIds = pulseReadyIds
  const pulseMissingIds = list(rawPulse.missingProofIds).length > 0 ? list(rawPulse.missingProofIds) : list(rawBlockers.missingProofIds)
  const pulseLevelIds = list(rawPulse.levelGapIds).length > 0 ? list(rawPulse.levelGapIds) : list(rawBlockers.levelGapIds)
  const nearFitIds = [...new Set([...pulseMissingIds, ...pulseLevelIds])]

  const openedPostSeed7d = rawPulse.openedPostSeed7d ?? 0
  const openedPostSeed7dIds = list(rawPulse.openedPostSeed7dIds)
  const postSeedNew7d = rawPulse.openedPostSeed7d !== undefined
    ? openedPostSeed7d
    : (stats?.velocity?.new7d ?? 0)
  const stale14dCount = rawPulse.stale14dCount ?? 0
  const stale14dIds = list(rawPulse.stale14dIds)
  const isDay1SeedOnly = Boolean(rawPulse.isDay1SeedOnly)
  const postSeed7dSeries = list(rawPulse.postSeed7dSeries).map(d => d?.count ?? 0)

  const totalD2 = rawBlockers.totalD2 ?? (displayReadyCount + pulseNearFitCount)
  const levelGapRatio = totalD2 > 0 ? (pulseLevelCount / totalD2) : 0
  const openScreenedPct = pulseOpenCount > 0 ? Math.min(100, Math.round((pulseEvaluatedCount / pulseOpenCount) * 100)) : 0
  const openPendingPct = Math.max(0, 100 - openScreenedPct)
  const readySplitTotal = Math.max(1, displayReadyTopCount + displayReadyGoodCount)
  const readyTopPct = displayReadyCount > 0 ? Math.min(100, Math.round((displayReadyTopCount / readySplitTotal) * 100)) : 0
  const readyGoodPct = displayReadyCount > 0 ? Math.max(0, 100 - readyTopPct) : 0

  const companyFit = v3?.companyFit ?? {
    items: [],
    totalCompanies: stats?.companyCount ?? 0,
    hasEvaluated: false,
    maxBarValue: 1,
  }
  const cityFit = v3?.cityFit ?? {
    items: [],
    totalCities: 0,
    hasCityFilter: false,
    hasEvaluated: false,
    maxBarValue: 1,
    offTargetHighlight: null,
  }
  const skillQuadrant = v3?.skillQuadrant ?? {
    sufficient: (meta.jdCount ?? 0) >= 8,
    items: list(v3?.skillBars?.items ?? stats?.topSkills).slice(0, 12).map(s => ({
      id: s.id,
      label: s.label,
      shortLabel: String(s.label || '').split('/')[0].trim() || s.label,
      count: s.count,
      pct: s.pct,
      coverage: s.coverage || 'gap',
      evidenceTitle: s.evidenceTitle || s.matchedEvidence?.[0]?.title || '',
      seniorPct: s.seniorPct ?? 0,
      companyCount: s.companyCount ?? 1,
      highSeniorPull: Boolean(s.highSeniorPull),
      isOrGroup: false,
      sampleQuotes: [],
      jobIds: list(s.jobIds),
    })),
  }
  const trendSeries = list(v3?.trendSeries)
  const trendMeta = v3?.trendMeta ?? {
    observedDays: trendSeries.length,
    hasTrend: trendSeries.length >= 3,
    canShowClosed: false,
    postSeedNew7d,
    topCluster: list(stats?.roleClusters)[0] || null,
  }

  const matrixSource = stats?.companyTrackMatrix || null
  const matrixRawCompanies = list(matrixSource?.companies)
  const matrixRawTracks = list(matrixSource?.tracks)
  const maxMatrixRows = isCompactViewport ? 4 : 7
  const maxMatrixCols = isCompactViewport ? 3 : 6
  const heatmapCompanies = matrixRawCompanies.slice(0, maxMatrixRows)
  const heatmapTracks = matrixRawTracks.slice(0, maxMatrixCols)
  const heatmapCells = []
  let heatmapMax = 0
  for (let r = 0; r < heatmapCompanies.length; r += 1) {
    const rowCells = list(matrixSource?.cells?.[r])
    for (let c = 0; c < heatmapTracks.length; c += 1) {
      const cell = rowCells[c] || { count: 0, new7d: 0, jobIds: [] }
      if ((cell.count || 0) > heatmapMax) heatmapMax = cell.count
      heatmapCells.push({
        rowIdx: r,
        colIdx: c,
        company: heatmapCompanies[r].company,
        track: heatmapTracks[c].label,
        count: cell.count || 0,
        new7d: cell.new7d || 0,
        jobIds: list(cell.jobIds),
      })
    }
  }
  const hasHeatmapMatrix = heatmapCompanies.length >= 2 && heatmapTracks.length >= 2 && heatmapMax > 0

  const totalCompaniesCount = rawPulse.totalCompanies ?? companyFit.totalCompanies ?? stats?.companyCount ?? 0
  const hasShareableEvidence = v3?.hasShareableEvidence !== undefined
    ? Boolean(v3.hasShareableEvidence)
    : shareableEvidence.length > 0

  const quadrantById = new Map(skillQuadrant.items.map(s => [s.id, s]))
  const selectedSkill = (selectedSkillId && quadrantById.get(selectedSkillId))
    || skillQuadrant.items.find(s => s.coverage === 'in_work_only')
    || skillQuadrant.items.find(s => s.coverage === 'gap')
    || skillQuadrant.items[0]
    || null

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
  const maxCompanyScale = Math.max(1, ...sortedCompanies.map(c => (companyFit.hasEvaluated ? (c.fitCount ?? 0) : (c.openNow ?? 0))))
  const maxCityScale = Math.max(1, ...cityFit.items.map(c => (
    c.isTarget
      ? (cityFit.hasEvaluated ? (c.fitCount ?? 0) : (c.openNow ?? 0))
      : (c.marginalAddCount ?? 0)
  )))

  const targetCohortIds = scope === 'target'
    ? [...new Set([...list(stats?.verifiedIds), ...list(stats?.candidateIds)])]
    : []
  const openTargetCohort = () => {
    if (scope === 'target' && targetCohortIds.length > 0) {
      jumpToTermJobs(t('insights.pulseTileTarget'), targetCohortIds)
    } else {
      onOpenJobs?.()
    }
  }

  const baseSkillLimit = isNarrowContainer ? 6 : 8
  const visibleSkillRows = showSkillTable ? skillQuadrant.items : skillQuadrant.items.slice(0, baseSkillLimit)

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
    if (!city?.addToken || !act || addingCityId) return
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
    if (!token || !act || addingCityId) return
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
          jobIds: list(nextAction.jobIds).slice(0, 2),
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
      if (nextAction.quoteText) {
        return (
          <section className="ca-ins-dock-footer is-warm" aria-label={t('insights.nextActionAria')}>
            <div className="ca-ins-dock-footer-copy">
              <span className="ca-ins-dock-footer-kicker">{t('insights.nextActionLabel')}</span>
              <h3>{t('insights.nextMissingTitle', { count: nextAction.jobCount, quote: nextAction.quoteText })}</h3>
              <p>{t('insights.nextMissingDesc', { companies: nextAction.companyCount || 1 })}</p>
            </div>
            <div className="ca-ins-dock-footer-actions">
              {renderChatBtn({
                label: t('insights.fillGapBtn'),
                variant: 'primary',
                onTrigger: () => dispatchInsightsChat({
                  prompt: buildGapStudyPrompt({
                    skill: nextAction.quoteText,
                    count: nextAction.jobCount,
                    goal: displayGoal,
                    locale,
                  }),
                  jobIds: list(nextAction.jobIds).slice(0, 2),
                  includeResume: true,
                }),
              })}
              {list(nextAction.jobIds).length > 0 && (
                <Button variant="outline" size="sm" onClick={() => jumpToTermJobs(truncateChipLabel(nextAction.quoteText), nextAction.jobIds)}>
                  {t('insights.viewMatchedJobs', { count: list(nextAction.jobIds).length })}
                </Button>
              )}
            </div>
          </section>
        )
      }
      return (
        <section className="ca-ins-dock-footer" aria-label={t('insights.nextActionAria')}>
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
                  goal: displayGoal,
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

      {/* Band 1: Overview Dock + AI Market Brief */}
      <section className="ca-ins-pulse-band" aria-label={t('insights.pulseAria')}>
        <div className="ca-ins-dock">
          {pulseEvaluatedCount === 0 ? (
            <div className="ca-ins-day1-banner">
              <button type="button" className="ca-ins-day1-left" onClick={openTargetCohort}>
                <div className="ca-ins-dock-cell-head">
                  <PatrolEmblem size={18} active />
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
              <div
                className="ca-ins-dock-cell"
                role="button"
                tabIndex={0}
                onClick={openTargetCohort}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    openTargetCohort()
                  }
                }}
                title={(stats?.verifiedCount !== undefined || stats?.candidateCount !== undefined) && scope === 'target'
                  ? t('insights.pulseRoleFitBreakdown', { verified: stats?.verifiedCount ?? 0, candidate: stats?.candidateCount ?? 0 })
                  : undefined}
              >
                <div className="ca-ins-dock-cell-head">
                  <button
                    type="button"
                    className="ca-ins-dock-cell-hit"
                    onClick={e => {
                      e?.stopPropagation?.()
                      openTargetCohort()
                    }}
                  >
                    <PatrolEmblem size={16} active />
                    <span className="ca-ins-pulse-label">
                      {scope === 'target' ? t('insights.pulseTileTarget') : t('insights.pulseTileAll')}
                    </span>
                  </button>
                  {showSparkline && (
                    <Sparkline7d series={postSeed7dSeries} ariaLabel={t('insights.pulseSparklineAria')} />
                  )}
                </div>
                <div className="ca-ins-pulse-num-row">
                  <strong className="ca-ins-pulse-num">{pulseOpenCount.toLocaleString()}</strong>
                  {openedPostSeed7d > 0 && (
                    <button
                      type="button"
                      className="ca-ins-pulse-pill"
                      onClick={e => {
                        e?.stopPropagation?.()
                        if (openedPostSeed7dIds.length > 0) jumpToTermJobs(t('insights.pulseNew7dPill', { count: openedPostSeed7d }), openedPostSeed7dIds)
                        else openTargetCohort()
                      }}
                    >
                      {t('insights.pulseNew7dPill', { count: openedPostSeed7d })}
                    </button>
                  )}
                </div>
                <span className="ca-ins-near-bar" aria-hidden="true">
                  {openScreenedPct > 0 && (
                    <span className="ca-ins-near-seg is-screened" style={{ width: `${Math.max(8, openScreenedPct)}%` }} />
                  )}
                  {openPendingPct > 0 && (
                    <span className="ca-ins-near-seg is-level" style={{ width: `${Math.max(8, openPendingPct)}%` }} />
                  )}
                </span>
                <div className="ca-ins-pulse-meta-row">
                  {pulseUnscreenedCount > 0 ? (
                    <span className="ca-ins-pulse-sub">
                      {t('insights.pulseScreenedMeta', { screened: pulseEvaluatedCount, pending: pulseUnscreenedCount })}
                    </span>
                  ) : stale14dCount > 0 ? (
                    <button
                      type="button"
                      className="ca-ins-pulse-muted-btn"
                      onClick={e => {
                        e?.stopPropagation?.()
                        if (stale14dIds.length > 0) jumpToTermJobs(t('insights.pulseStale14d', { count: stale14dCount }), stale14dIds)
                        else openTargetCohort()
                      }}
                    >
                      {t('insights.pulseStale14d', { count: stale14dCount })}
                    </button>
                  ) : (
                    <span className="ca-ins-pulse-sub">{t('insights.pulseDay1Tag', { companies: totalCompaniesCount })}</span>
                  )}
                  {pulseUnscreenedCount > 0 && stale14dCount > 0 && (
                    <button
                      type="button"
                      className="ca-ins-pulse-muted-btn"
                      onClick={e => {
                        e?.stopPropagation?.()
                        if (stale14dIds.length > 0) jumpToTermJobs(t('insights.pulseStale14d', { count: stale14dCount }), stale14dIds)
                        else openTargetCohort()
                      }}
                    >
                      {t('insights.pulseStale14d', { count: stale14dCount })}
                    </button>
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
                  <FitTargetEmblem size={16} />
                  <span className="ca-ins-pulse-label">{t('insights.pulseReadyTitle')}</span>
                </div>
                <strong className="ca-ins-pulse-num is-ready">{displayReadyCount.toLocaleString()}</strong>
                <span className="ca-ins-near-bar" aria-hidden="true">
                  {readyTopPct > 0 && (
                    <span className="ca-ins-near-seg is-ready-top" style={{ width: `${Math.max(8, readyTopPct)}%` }} />
                  )}
                  {readyGoodPct > 0 && (
                    <span className="ca-ins-near-seg is-ready-good" style={{ width: `${Math.max(8, readyGoodPct)}%` }} />
                  )}
                </span>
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
                  <IntelEmblem size={16} active />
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

          {/* Editorial Receipt Brief — Printed Dossier Ledger + Silky Unroll Drawer */}
          {(() => {
            const reportTrends = list(activeReport?.hotTrends).slice(0, 3)
            const reportGaps = list(activeReport?.personalAlignment?.gaps).slice(0, 2)
            const hasAiDetails = Boolean(activeReport && (activeReport.marketSummary || reportTrends.length > 0 || reportGaps.length > 0))
            const hasBothZones = reportTrends.length > 0 && reportGaps.length > 0
            const stampText = activeReport?.generatedAt ? readableDate(activeReport.generatedAt, config.timezone, locale) : ''
            return (
              <div className={`ca-ins-ai-brief${activeReport ? ' is-ready' : ''}${aiExpanded && hasAiDetails ? ' is-expanded' : ''}`}>
                <div className="ca-ins-ai-brief-head">
                  <div className="ca-ins-ai-brief-title">
                    <span className={`ca-ins-source-badge ${activeReport ? 'is-ai' : 'is-rule'}`}>
                      {activeReport ? t('insights.aiBriefBadge') : t('insights.ruleFallbackBadge')}
                    </span>
                    {pulseOpenCount > 0 && (
                      <span className="ca-ins-ai-time">· {isEn ? `${pulseOpenCount} roles / ${totalCompaniesCount} cos` : `${pulseOpenCount} 岗 / ${totalCompaniesCount} 家`}</span>
                    )}
                    {stampText && <span className="ca-ins-ai-time">· {stampText}</span>}
                  </div>
                  <div className="ca-ins-ai-brief-actions">
                    {hasAiDetails && (
                      <button
                        type="button"
                        className={`ca-ins-ai-toggle${aiExpanded ? ' is-open' : ''}`}
                        aria-expanded={aiExpanded}
                        onClick={() => setAiExpanded(v => !v)}
                      >
                        <span>{aiExpanded ? (isEn ? 'Fold slip' : '收起要点') : (isEn ? 'Unfold slip' : '展开要点')}</span>
                        <svg className="ca-ins-ai-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                          <path d="M2.5 4.25L6 7.75L9.5 4.25" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </button>
                    )}
                    {renderChatBtn({
                      label: aiSynthBusy ? (isEn ? 'Synthesizing…' : '研判中…') : (activeReport ? t('insights.aiRefreshBtn') : t('insights.aiGenerateBtn')),
                      variant: 'outline',
                      disabled: Boolean(busy) || aiSynthBusy,
                      onTrigger: () => void runAiBrief(),
                    })}
                  </div>
                </div>
                {activeReport ? (
                  <div className="ca-ins-ai-brief-body">
                    <div
                      className={`ca-ins-ai-lead${hasAiDetails ? ' is-clickable' : ''}`}
                      onClick={hasAiDetails ? () => setAiExpanded(v => !v) : undefined}
                    >
                      <strong className="ca-ins-ai-headline">{activeReport.headline}</strong>
                      {activeReport.personalAlignment?.verdict && <p className="is-verdict">{activeReport.personalAlignment.verdict}</p>}
                    </div>
                    {hasAiDetails && (
                      <div className={`ca-ins-ai-drawer${aiExpanded ? ' is-open' : ''}`} aria-hidden={!aiExpanded}>
                        <div className="ca-ins-ai-drawer-inner">
                          {activeReport.marketSummary && (
                            <div className="ca-ins-ai-quote" data-ai-stagger="1">
                              <span className="ca-ins-ai-kicker">{isEn ? 'PULSE' : '市场观察'}</span>
                              <p>{activeReport.marketSummary}</p>
                            </div>
                          )}
                          {(reportTrends.length > 0 || reportGaps.length > 0) && (
                            <div className={`ca-ins-ai-columns${hasBothZones ? '' : ' is-single'}`}>
                              {reportTrends.length > 0 && (
                                <div className="ca-ins-ai-col" data-ai-stagger="2">
                                  <div className="ca-ins-rcpt-sec">
                                    <span className="ca-ins-ai-kicker">{isEn ? 'TRACKS' : '市场风向'}</span>
                                    <span className="ca-ins-ai-idx">0{reportTrends.length}</span>
                                  </div>
                                  <div className="ca-ins-ai-stack">
                                    {reportTrends.map((tr, i) => (
                                      <div key={i} className="ca-ins-ai-trend-item">
                                        <span className="ca-ins-ai-idx">0{i + 1}</span>
                                        <div className="ca-ins-rcpt-main">
                                          <div className="ca-ins-ai-item-head">
                                            <strong>{tr.title}</strong>
                                          </div>
                                          <p>{tr.signal}</p>
                                          {list(tr.skills).length > 0 && (
                                            <div className="ca-ins-ai-chips">
                                              {list(tr.skills).slice(0, 3).map(sk => (
                                                <button
                                                  key={sk}
                                                  type="button"
                                                  tabIndex={aiExpanded ? 0 : -1}
                                                  className="ca-ins-ai-skill-chip"
                                                  onClick={() => jumpToTermJobs(sk)}
                                                >
                                                  {sk}
                                                </button>
                                              ))}
                                            </div>
                                          )}
                                        </div>
                                        <span className={`ca-ins-ai-heat is-${tr.heat === 'surging' ? 'surging' : 'hot'}`}>
                                          {tr.heat === 'surging' ? (isEn ? 'SURGE' : '起量') : (isEn ? 'ACTIVE' : '热门')}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              )}
                              {reportGaps.length > 0 && (
                                <div className="ca-ins-ai-col" data-ai-stagger="3">
                                  <div className="ca-ins-rcpt-sec">
                                    <span className="ca-ins-ai-kicker is-gap">{isEn ? 'GAPS' : '优先突破'}</span>
                                    <span className="ca-ins-ai-idx">0{reportGaps.length}</span>
                                  </div>
                                  <div className="ca-ins-ai-stack">
                                    {reportGaps.map((g, i) => (
                                      <div key={`g-${i}`} className="ca-ins-ai-gap-item">
                                        <span className="ca-ins-ai-idx">A{i + 1}</span>
                                        <div className="ca-ins-rcpt-main">
                                          <div className="ca-ins-ai-item-head">
                                            <strong>{g.skill}</strong>
                                          </div>
                                          <p>{g.why || g.howInCurrentJob}</p>
                                          {g.why && g.howInCurrentJob && (
                                            <span className="ca-ins-ai-action-tip">↳ {g.howInCurrentJob}</span>
                                          )}
                                        </div>
                                        <span className={`ca-ins-ai-heat ${g.priority === 'high' ? 'is-high' : 'is-med'}`}>
                                          {g.priority === 'high' ? (isEn ? 'HIGH' : '高优') : (isEn ? 'NEXT' : '建议')}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              )}
                            </div>
                          )}
                          <div className="ca-ins-rcpt-foot" data-ai-stagger="3">
                            <span>{scope === 'target' ? (isEn ? 'SCOPE · TARGET' : '口径 · 对口岗位') : (isEn ? 'SCOPE · ALL' : '口径 · 全部在招')}</span>
                            <span>{pulseOpenCount > 0 ? `${pulseOpenCount} / ${totalCompaniesCount}` : ''}{stampText ? ` · ${stampText}` : ''}</span>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="ca-ins-ai-empty">{t('insights.aiVerdictEmpty')}</p>
                )}
              </div>
            )
          })()}

          {renderNextActionCard()}
        </div>
      </section>

      {/* Band 2: Asymmetric Bento Primary Row (5fr Velocity : 7fr Skill Quadrant) */}
      <section className={`ca-ins-bento-primary${skillQuadrant.items.length === 0 ? ' is-single' : ''}`} aria-label={t('insights.trendChartTitle')}>
        <section className="ca-ins-card ca-ins-trend-card" aria-label={t('insights.trendChartTitle')}>
          <div className="ca-ins-chart-head">
            <div className="ca-inline">
              <h4>{t('insights.trendChartTitle')}</h4>
              {(trendMeta?.openSnapshotCount ?? 0) < 2 && pulseOpenCount > 0 && (
                <span className="ca-ins-subtle-badge" title={t('insights.trendOpenCurrentTip')}>
                  {t('insights.trendOpenCurrentBadge', { count: pulseOpenCount.toLocaleString() })}
                </span>
              )}
            </div>
            {trendMeta?.topCluster && (
              <button
                type="button"
                className="ca-ins-trend-pill"
                onClick={() => jumpToTermJobs(trendMeta.topCluster.label, list(trendMeta.topCluster.jobIds))}
              >
                {t('insights.trendTopTrack', { track: trendMeta.topCluster.label, count: trendMeta.topCluster.count })}
              </button>
            )}
          </div>
          {trendSeries.length >= 2 && !chartLoadError ? (
            chartMod?.MarketTrendChart ? (
              <chartMod.MarketTrendChart
                series={trendSeries}
                canShowClosed={Boolean(trendMeta?.canShowClosed)}
                hasClosedBars={Boolean(trendMeta?.hasClosedBars)}
                openSnapshotCount={trendMeta?.openSnapshotCount}
                openNow={pulseOpenCount}
                compact={isCompactViewport}
                isEn={isEn}
                onSelectDay={() => {
                  if (openedPostSeed7dIds.length > 0) jumpToTermJobs(t('insights.pulseNew7dPill', { count: openedPostSeed7d }), openedPostSeed7dIds)
                  else openTargetCohort()
                }}
              />
            ) : (
              <div className="ca-ins-chart-placeholder">{t('insights.chartsLoading')}</div>
            )
          ) : (
            <p className="ca-ins-trend-seed-note">
              {t('insights.trendSeedOnly', { count: pulseOpenCount })}
            </p>
          )}
          {trendSeries.length >= 2 && (() => {
            const peakDay = trendSeries.reduce((best, cur) => (
              (!cur.isSeedDay && (cur.newCount || 0) > (best?.newCount || 0)) ? cur : best
            ), null)
            return (
              <div className="ca-ins-trend-summary">
                <div className="ca-ins-trend-stat">
                  <span>{isEn ? '7d New' : '近 7 天新开'}</span>
                  <strong>+{openedPostSeed7d}</strong>
                </div>
                <div className="ca-ins-trend-stat">
                  <span>{isEn ? 'Peak Day' : '单日峰值'}</span>
                  <strong>{peakDay ? `${peakDay.label} (+${peakDay.newCount})` : '—'}</strong>
                </div>
                <div className="ca-ins-trend-stat">
                  <span>{isEn ? 'Window' : '观测跨度'}</span>
                  <strong>{isEn ? `${trendSeries.length}d` : `${trendSeries.length} 天`}</strong>
                </div>
              </div>
            )
          })()}
        </section>

        {skillQuadrant.items.length > 0 && (
          <section className="ca-ins-card ca-ins-quadrant-card" aria-label={t('insights.quadrantChartTitle')}>
            <div className="ca-ins-chart-head">
              <div className="ca-inline">
                <h4>{t('insights.quadrantChartTitle')}</h4>
                {!skillQuadrant.sufficient && (
                  <span className="ca-ins-subtle-badge">{t('insights.quadrantCountSub')}</span>
                )}
              </div>
              <div className="ca-ins-sort-pills is-quadrant" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={!showSkillTable}
                  className={`ca-ins-sort-pill${!showSkillTable ? ' is-active' : ''}`}
                  onClick={() => setShowSkillTable(false)}
                >
                  {t('insights.quadrantViewMap')}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={showSkillTable}
                  className={`ca-ins-sort-pill${showSkillTable ? ' is-active' : ''}`}
                  onClick={() => setShowSkillTable(true)}
                >
                  {t('insights.quadrantViewList')}
                </button>
              </div>
            </div>

            {showSkillTable || chartLoadError ? (
              <div className="ca-ins-skill-compact-grid">
                {visibleSkillRows.map(skill => (
                  <button
                    key={skill.id}
                    type="button"
                    className={`ca-ins-skill-compact-row${selectedSkill?.id === skill.id ? ' is-selected' : ''}`}
                    onClick={() => {
                      setSelectedSkillId(skill.id)
                      jumpToTermJobs(skill.label, skill.jobIds)
                    }}
                  >
                    <span className="ca-ins-compact-name">
                      <i className={`ca-ins-legend-dot ${skill.coverage === 'covered' ? 'is-skill-covered' : skill.coverage === 'in_work_only' ? 'is-skill-work' : 'is-skill-gap'}`} />
                      <span>{skill.label}</span>
                    </span>
                    <span className="ca-ins-skill-count">
                      {skillQuadrant.sufficient
                        ? t('insights.skillCountMeta', { pct: skill.pct, count: skill.count })
                        : `${skill.count} ${isEn ? 'JDs' : '岗'}`}
                    </span>
                  </button>
                ))}
              </div>
            ) : chartMod?.SkillQuadrantChart ? (
              <chartMod.SkillQuadrantChart
                items={skillQuadrant.items}
                sufficient={Boolean(skillQuadrant.sufficient)}
                hasResume={Boolean(meta.hasResume)}
                compact={isCompactViewport}
                isEn={isEn}
                selectedSkillId={selectedSkill?.id || ''}
                onSelectSkill={item => setSelectedSkillId(item.id)}
              />
            ) : (
              <div className="ca-ins-chart-placeholder">{t('insights.chartsLoading')}</div>
            )}

            {selectedSkill && (
              <div className="ca-ins-skill-detail">
                <div className="ca-ins-skill-detail-head">
                  <div className="ca-ins-skill-title-group">
                    <strong>{selectedSkill.label}</strong>
                    <span className="ca-ins-skill-count">
                      {t('insights.skillCountMeta', { pct: selectedSkill.pct ?? 0, count: selectedSkill.count })} · {selectedSkill.companyCount}{isEn ? ' cos' : '家'}
                    </span>
                    {selectedSkill.highSeniorPull && (
                      <span className="ca-ins-skill-senior-badge">{t('insights.skillSeniorPullBadge')}</span>
                    )}
                    {selectedSkill.aiRole && (
                      <span className="ca-ins-subtle-badge">
                        {selectedSkill.aiRole === 'emerging'
                          ? (isEn ? 'AI: Rising Demand' : 'AI：正在起量')
                          : selectedSkill.aiRole === 'differentiator'
                            ? (isEn ? 'AI: Key Differentiator' : 'AI：拉开差距的能力')
                            : (isEn ? 'AI: Baseline' : 'AI：基础要求')}
                      </span>
                    )}
                    {selectedSkill.isOrGroup ? (
                      <span className="ca-ins-subtle-badge">{t('insights.quadrantOrNote')}</span>
                    ) : (selectedSkill.orSatisfiedCount ?? 0) > 0 && (
                      <span
                        className="ca-ins-subtle-badge"
                        title={t('insights.quadrantOrPartialTip', { orCount: selectedSkill.orSatisfiedCount })}
                      >
                        {t('insights.quadrantOrPartialNote', { orCount: selectedSkill.orSatisfiedCount })}
                      </span>
                    )}
                  </div>
                  <div className="ca-ins-skill-detail-actions">
                    {selectedSkill.coverage === 'in_work_only' && hasShareableEvidence && renderChatBtn({
                      label: t('insights.skillWeaveBtn'),
                      className: 'ca-ins-skill-cta is-work',
                      onTrigger: () => dispatchInsightsChat({
                        prompt: buildResumeWeavePrompt({
                          title: selectedSkill.evidenceTitle || selectedSkill.label,
                          detail: selectedSkill.label,
                          locale,
                        }),
                        jobIds: list(selectedSkill.jobIds).slice(0, 2),
                        includeResume: true,
                        sourceIds: shareableEvidence
                          .filter(e => e?.title && (e.title === selectedSkill.evidenceTitle || String(e.text || '').includes(selectedSkill.label || '')))
                          .map(e => e.sourceId)
                          .filter(Boolean),
                      }),
                    })}
                    {selectedSkill.coverage === 'gap' && !selectedSkill.isOrGroup && renderChatBtn({
                      label: t('insights.skillBuildBtn'),
                      className: 'ca-ins-skill-cta',
                      onTrigger: () => dispatchInsightsChat({
                        prompt: buildGapStudyPrompt({
                          skill: selectedSkill.label,
                          count: selectedSkill.missingProofJobCount > 0 ? selectedSkill.missingProofJobCount : selectedSkill.count,
                          goal: displayGoal,
                          locale,
                        }),
                        jobIds: list(selectedSkill.jobIds).slice(0, 2),
                        includeResume: true,
                      }),
                    })}
                    <Button variant="outline" size="sm" onClick={() => jumpToTermJobs(selectedSkill.label, selectedSkill.jobIds)}>
                      {t('insights.viewMatchedJobs', { count: selectedSkill.count })}
                    </Button>
                  </div>
                </div>
                {list(selectedSkill.sampleQuotes).length > 0 && (
                  <div className="ca-ins-skill-quotes">
                    {list(selectedSkill.sampleQuotes).slice(0, 1).map((q, idx) => (
                      <button
                        key={`${q.jobId}-${idx}`}
                        type="button"
                        className="ca-ins-quote-chip"
                        onClick={() => jumpToTermJobs(q.company || selectedSkill.shortLabel, [q.jobId].filter(Boolean))}
                      >
                        <b>{q.company}</b> · {q.quote}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        )}
      </section>

      {/* Band 3: Asymmetric Secondary Bento Row (7fr Company Heatmap : 5fr Cities) */}
      <section className="ca-ins-charts-grid" aria-label={t('insights.mainGridAria')}>
        <section className="ca-ins-card" aria-label={t('insights.companyChartTitle')}>
          <div className="ca-ins-chart-head">
            <div className="ca-inline">
              <h4>{t('insights.companyChartTitle')}</h4>
              {companyView === 'heatmap' && hasHeatmapMatrix && matrixSource?.source === 'ai' && (
                <span className="ca-ins-subtle-badge">{isEn ? 'AI Topics' : 'AI 归纳方向'}</span>
              )}
            </div>
            <div className="ca-inline">
              {hasHeatmapMatrix && (
                <div className="ca-ins-sort-pills" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={companyView === 'heatmap'}
                    className={`ca-ins-sort-pill${companyView === 'heatmap' ? ' is-active' : ''}`}
                    onClick={() => setCompanyView('heatmap')}
                  >
                    {t('insights.companyViewHeatmap')}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={companyView === 'list'}
                    className={`ca-ins-sort-pill${companyView === 'list' ? ' is-active' : ''}`}
                    onClick={() => setCompanyView('list')}
                  >
                    {t('insights.companyViewList')}
                  </button>
                </div>
              )}
            </div>
          </div>

          {sortedCompanies.length === 0 ? (
            <p className="ca-meta">{t('insights.companyPulseEmpty')}</p>
          ) : companyView === 'heatmap' && hasHeatmapMatrix && !chartLoadError && chartMod?.CompanyTrackHeatmapChart ? (
            <chartMod.CompanyTrackHeatmapChart
              companies={heatmapCompanies}
              tracks={heatmapTracks}
              cells={heatmapCells}
              maxCount={heatmapMax}
              compact={isCompactViewport}
              isEn={isEn}
              onSelectCell={cell => jumpToTermJobs(`${cell.company} · ${cell.track}`, cell.jobIds)}
            />
          ) : (
            <>
              {(companyFit.hasEvaluated || showCompanySort) && (
                <div className="ca-ins-company-subbar">
                  {companyFit.hasEvaluated ? (
                    <div className="ca-ins-chart-legend" aria-hidden="true">
                      <span className="ca-ins-legend-item">
                        <i className="ca-ins-legend-dot is-company-top" />
                        {t('insights.companyLegendTop')}
                      </span>
                      <span className="ca-ins-legend-item">
                        <i className="ca-ins-legend-dot is-company-good" />
                        {t('insights.companyLegendGood')}
                      </span>
                    </div>
                  ) : <span />}
                  {showCompanySort && (
                    <button
                      type="button"
                      className="ca-text-button ca-ins-sort-link"
                      onClick={() => setCompanySort(cur => (cur === 'fresh' ? 'fit' : 'fresh'))}
                    >
                      {t('insights.companySortToggle', {
                        mode: companySort === 'fresh' ? t('insights.companySortFit') : t('insights.companySortFresh'),
                      })}
                    </button>
                  )}
                </div>
              )}
              <div className="ca-ins-compact-list">
                {visibleCompanies.map(comp => {
                  const sig = getCompanySignal(comp, companyFit.hasEvaluated, isDay1SeedOnly)
                  const compVal = companyFit.hasEvaluated ? (comp.fitCount ?? 0) : (comp.openNow ?? 0)
                  const topPct = companyFit.hasEvaluated
                    ? Math.round(((comp.topCount ?? 0) / maxCompanyScale) * 100)
                    : Math.round((compVal / maxCompanyScale) * 100)
                  const goodPct = companyFit.hasEvaluated
                    ? Math.max(0, Math.round((((comp.topCount ?? 0) + (comp.goodCount ?? 0)) / maxCompanyScale) * 100) - topPct)
                    : 0
                  const openCompanyJobs = () => (
                    comp.fitJobIds?.length > 0
                      ? onExploreJobs?.({ label: `${comp.company} · ${t('insights.pulseReadyTitle')}`, ids: comp.fitJobIds })
                      : onExploreJobs?.({ company: { key: comp.company, company: comp.company, label: comp.company } })
                  )
                  return (
                    <div key={comp.company} className="ca-ins-company-row">
                      <button type="button" className="ca-ins-list-row is-company" onClick={openCompanyJobs}>
                        <span className="ca-ins-bar-label">
                          <CompanyAvatar company={comp.company} url={comp.sampleUrl} size={18} />
                          <span className="ca-ins-bar-name">{comp.company}</span>
                        </span>
                        <span className="ca-ins-bar-track" aria-hidden="true">
                          {topPct > 0 && (
                            <span className="ca-ins-bar-fill is-top" style={{ width: `${Math.max(4, topPct)}%` }} />
                          )}
                          {goodPct > 0 && (
                            <span className="ca-ins-bar-fill is-good" style={{ width: `${Math.max(3, goodPct)}%` }} />
                          )}
                        </span>
                        <span className="ca-ins-bar-meta">
                          <span className={`ca-ins-trend-tag ${sig.tagTone}`}>
                            {sig.isDay1 ? t(sig.tagKey, { count: comp.openNow }) : t(sig.tagKey)}
                          </span>
                          <strong>
                            {companyFit.hasEvaluated
                              ? t('insights.companyFitMeta', { fit: comp.fitCount })
                              : t('insights.companyOpenMeta', { count: comp.openNow })}
                          </strong>
                        </span>
                      </button>
                      {sig.isAnomalous && (
                        <div className="ca-ins-row-action">
                          {renderChatBtn({
                            label: sig.anomalyKind === 'churning'
                              ? t('insights.companyCheckChurnBtn')
                              : sig.anomalyKind === 'surge_no_fit'
                                ? t('insights.companyCheckSurgeBtn')
                                : t('insights.companyCheckStaleBtn'),
                            className: 'ca-ins-company-cta',
                            onTrigger: () => dispatchInsightsChat({
                              prompt: buildCompanyAnomalyPrompt({
                                company: comp.company,
                                kind: sig.anomalyKind,
                                openNow: comp.openNow,
                                openedPostSeed7d: comp.openedPostSeed7d ?? 0,
                                stale14dCount: comp.stale14dCount ?? 0,
                                closed28d: comp.closed28d ?? null,
                                fitCount: comp.fitCount ?? 0,
                                goal: displayGoal,
                                locale,
                              }),
                              jobIds: list(comp.allJobIds).slice(0, 3),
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
                      openTargetCount: targetOpenCount,
                      goal: displayGoal,
                      locale,
                    }),
                    jobIds: [],
                  }),
                })}
              </div>
            </div>
          )}

          {cityFit.items.length === 0 ? (
            <p className="ca-meta">{t('insights.companyPulseEmpty')}</p>
          ) : (
            <>
              <div className="ca-ins-compact-list">
                {visibleCities.map(city => {
                  const jumpIds = city.isTarget
                    ? (city.fitJobIds?.length > 0 ? city.fitJobIds : city.allJobIds)
                    : (city.marginalAddIds?.length > 0 ? city.marginalAddIds : city.fitJobIds)
                  const cityVal = city.isTarget
                    ? (cityFit.hasEvaluated ? (city.fitCount ?? 0) : (city.openNow ?? 0))
                    : (city.marginalAddCount ?? 0)
                  const barPct = cityVal > 0 ? Math.max(4, Math.round((cityVal / maxCityScale) * 100)) : 0
                  return (
                    <div key={city.id} className="ca-ins-city-row">
                      <button
                        type="button"
                        className={`ca-ins-list-row is-city${city.isTarget ? '' : ' is-off-target'}`}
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
                          {barPct > 0 && (
                            <span
                              className={`ca-ins-bar-fill ${city.isTarget ? 'is-city-target' : 'is-city-offtarget'}`}
                              style={{ width: `${barPct}%` }}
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

              {(hiddenCityCount > 0 || (cityFit.nationwideCount ?? 0) > 0 || (cityFit.unspecifiedCount ?? 0) > 0 || showRecalibrateTrigger) && (
                <div className="ca-ins-city-footer">
                  <div className="ca-ins-city-notes">
                    {hiddenCityCount > 0 && (
                      <button
                        type="button"
                        className="ca-text-button"
                        onClick={() => setCityExpanded(cur => !cur)}
                      >
                        {cityExpanded ? t('insights.cityShowLess') : t('insights.cityShowMore')}
                      </button>
                    )}
                    {(cityFit.nationwideCount ?? 0) > 0 && (
                      <button
                        type="button"
                        className="ca-text-button"
                        onClick={() => jumpToTermJobs(t('insights.cityNationwideNote', { count: cityFit.nationwideCount }), cityFit.nationwideIds)}
                      >
                        {t('insights.cityNationwideNote', { count: cityFit.nationwideCount })}
                      </button>
                    )}
                    {(cityFit.unspecifiedCount ?? 0) > 0 && (
                      <button
                        type="button"
                        className="ca-text-button"
                        onClick={() => jumpToTermJobs(t('insights.cityUnspecifiedNote', { count: cityFit.unspecifiedCount }), cityFit.unspecifiedIds)}
                      >
                        {t('insights.cityUnspecifiedNote', { count: cityFit.unspecifiedCount })}
                      </button>
                    )}
                  </div>
                  {showRecalibrateTrigger && renderChatBtn({
                    label: t('insights.recalibrateBtn'),
                    className: 'ca-ins-recalibrate-btn',
                    onTrigger: () => dispatchInsightsChat({
                      prompt: buildRecalibratePrompt({
                        goal: displayGoal,
                        targetCities: config.targetCities,
                        careerLevel: careerLevelLabel,
                        evaluatedCount: pulseEvaluatedCount,
                        targetOpen: targetOpenCount,
                        allOpen: allOpenCount,
                        targetFit: targetFitForRecal,
                        allFit: allFitForRecal,
                        levelGapCount: pulseLevelCount || 0,
                        offTargetCity: cityFit.offTargetHighlight?.label || '',
                        locale,
                      }),
                      includeResume: true,
                    }),
                  })}
                </div>
              )}
            </>
          )}
        </section>
      </section>

      {/* Band 4: Resume Highlights */}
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
                  goal: displayGoal,
                  locale,
                }),
                jobIds: (pulseMissingIds.length > 0 ? pulseMissingIds : pulseFitIds).slice(0, 2),
                includeResume: true,
                sourceIds: basisResumeSourceIds,
              }),
            })}
          </div>

          {list(rh.topLines).length > 0 && (
            <div className="ca-ins-resume-lines">
              {list(rh.topLines).map(line => {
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
