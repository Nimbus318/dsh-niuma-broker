import { JOB_CATEGORIES, selectJobCategoryView } from '../src/job-categories.mjs'
import { normalizePublishedAt, publicationDateText, publicationGroupKey, sortByPublicationDay } from '../src/job-publication.mjs'
import JobsCategoryFilter from './JobsCategoryFilter.jsx'
import React from 'react'
import { countOpenJobsBySource, DEFAULT_TRIAGE_BATCH_LIMIT, matchesJobFilter, reconcileJobSources, resolveDefaultHiringScope, selectActiveJobOpportunities, selectFilteredTriageJobs, selectGoalLocationJobs, TRIAGE_PROGRESS_CELLS } from '../src/job-view-scope.mjs'
import { SAVED_STAGE_SET, exposureBucketOf, isSpotlightEligibleJob, localDayKey, recordBatchSkipExposure, selectSpotlightBatch } from '../src/jobs-deck.mjs'
import { stripCityTokensFromRoleGoal } from '../src/search-intent.mjs'
import { buildBoardsTogglePatch, formatBoardScanToast } from '../src/automation-toggles.mjs'
import { Button, SegmentedControl, StateDot, Switch, Tag, TextShimmer, useDismissOnOutsidePointer } from '@deepseek-ai/dsh-client-ui-primitives'
import { buildCuaCollectPrompt } from '../src/cua-prompt.mjs'
import { CollectJobsPanel, PendingImportsDrawer } from './PendingImportsDrawer.jsx'
import { JobCard } from './JobCard.jsx'
import JobsSpotlightDeck, { LegacyPurgeControl } from './JobsSpotlightDeck.jsx'
import { TriageReceiptBanner } from './TriageRubricPanel.jsx'
import FollowUps from './FollowUps.jsx'
import GoalEditorPanel from './GoalEditorPanel.jsx'
import RecordingQueue from './RecordingQueue.jsx'
import BoardSubscribeSheet from './BoardSubscribeSheet.jsx'
import CompanyAvatar from './CompanyAvatar.jsx'
import JobDetailSheet from './JobDetailSheet.jsx'
import LifecycleStateMachine, { PIPELINE_BUCKETS } from './LifecycleMachine.jsx'
import { DeepSeekMark, EmptySearchEmblem, PatrolEmblem } from './Emblems.jsx'
import { Icon, Section } from './ResumeLibrary.jsx'
import { boardForSourceId, contextualBoardChannelLabel, hiringScopeLabel, isCnBoard, list } from './shared.js'
import { getActiveLocale, useI18n } from './i18n.jsx'
import { triggerWorkbenchJobsSend } from './dsh-native-bridge.jsx'
import { readProfileLocal, writeProfileLocal } from './profile-storage.js'
import { usePersistedDraft } from './draft-hooks.jsx'
import { useRiseList } from './Motion.jsx'
import { handleRadioGroupKeyDown } from './radio-group.js'

function renderDateHeading({ kind, day, ageDays }, locale, t) {
  const date = day && new Date(day).toLocaleDateString(locale === 'en' ? 'en-US' : 'zh-CN', {
    month: 'short', day: 'numeric', timeZone: 'UTC',
  })
  const label = kind === 'day' ? date : t(`jobs.sortGroup.${kind}`)
  const caption = kind === 'day' ? t('jobs.publishedDaysAgo', { days: ageDays }) : date
  return (
    <h2 className="ca-job-list-date-heading" data-kind={kind}>
      <span>{label}</span>
      {caption && <span>{caption}</span>}
    </h2>
  )
}

function AddJob({ act, busy, onDone }) {
  const { t } = useI18n()
  const [job, setJob, clearJob] = usePersistedDraft('add-job', { company: '', title: '', location: '', listedSalary: '', url: '', jd: '' })
  const change = (key) => (event) => setJob(cur => ({ ...cur, [key]: event.target.value }))
  return <form className="ca-form ca-formbox" data-surface="add-job" onSubmit={async event => {
    event.preventDefault()
    if (await act('job-add', { job }, t('jobs.addJobToast'))) {
      clearJob()
      onDone()
    }
  }}>
    <div className="ca-fields">
      <label>{t('common.company')}<input required maxLength="160" value={job.company} onChange={change('company')} placeholder={t('jobs.companyPlaceholder')} /></label>
      <label>{t('common.role')}<input required maxLength="300" value={job.title} onChange={change('title')} placeholder={t('jobs.rolePlaceholder')} /></label>
    </div>
    <div className="ca-fields">
      <label>{t('common.location')}<input value={job.location} onChange={change('location')} placeholder={t('jobs.locationPlaceholder')} /></label>
      <label>{t('jobs.listedSalaryLabel')}<input maxLength="80" value={job.listedSalary || ''} onChange={change('listedSalary')} placeholder={t('jobs.listedSalaryPlaceholder')} /></label>
    </div>
    <label>{t('common.link')}<input type="url" pattern="https://.*" value={job.url} onChange={change('url')} placeholder="https://..." /></label>
    <label>JD<textarea rows="3" value={job.jd} onChange={change('jd')} placeholder={t('jobs.jdPlaceholder')} /></label>
    <div className="ca-form-actions">
      <Button variant="ghost" size="sm" onClick={onDone}>{t('common.cancel')}</Button>
      <Button type="submit" variant="primary" size="sm" disabled={!!busy}>{t('common.save')}</Button>
    </div>
  </form>
}

function formatIntervalLabel(minutes, t) {
  const m = Number(minutes)
  if (!Number.isFinite(m) || m <= 0) return t('composer.everyNHours', { count: 6 })
  if (m % 1440 === 0) return t('composer.everyNDays', { count: m / 1440 })
  if (m % 60 === 0) return t('composer.everyNHours', { count: m / 60 })
  return t('composer.everyNMinutes', { count: m })
}

const PATROL_CADENCE_OPTIONS = [60, 120, 360, 720, 1440, 4320, 10080]

function PatrolCadencePicker({ value, options, disabled, labelFor, ariaLabel, onSelect }) {
  const [open, setOpen] = React.useState(false)
  const wrapRef = React.useRef(null)
  const triggerRef = React.useRef(null)
  const optionRefs = React.useRef([])
  useDismissOnOutsidePointer(wrapRef, open, setOpen)

  const focusOptionAt = idx => {
    if (!options.length) return
    const clamped = ((idx % options.length) + options.length) % options.length
    optionRefs.current[clamped]?.focus?.()
  }

  const closeAndRestoreFocus = () => {
    setOpen(false)
    triggerRef.current?.focus?.()
  }

  React.useEffect(() => {
    if (!open || typeof requestAnimationFrame !== 'function') return undefined
    const selectedIdx = Math.max(0, options.indexOf(value))
    const raf = requestAnimationFrame(() => optionRefs.current[selectedIdx]?.focus?.())
    return () => cancelAnimationFrame(raf)
  }, [open, value, options])

  const handleMenuKeyDown = (event, idx) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      closeAndRestoreFocus()
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      focusOptionAt(idx + 1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      focusOptionAt(idx - 1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      focusOptionAt(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      focusOptionAt(options.length - 1)
    }
  }

  return (
    <span className="ca-watch-freq-wrap" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className="ca-watch-freq-trigger"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open ? 'true' : 'false'}
        aria-disabled={disabled ? 'true' : 'false'}
        onClick={() => {
          if (disabled) return
          setOpen(cur => !cur)
        }}
        onKeyDown={event => {
          if (disabled) return
          if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !open) {
            event.preventDefault()
            setOpen(true)
          } else if (event.key === 'Escape' && open) {
            event.preventDefault()
            closeAndRestoreFocus()
          }
        }}
      >
        <span>{labelFor(value)}</span>
        <svg className="ca-watch-freq-caret" width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path d="M3 4.5 6 7.5l3-3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div className="ca-watch-freq-menu" role="listbox" aria-label={ariaLabel}>
          {options.map((minutes, idx) => {
            const active = minutes === value
            return (
              <button
                key={minutes}
                ref={el => { optionRefs.current[idx] = el }}
                type="button"
                role="option"
                tabIndex={active ? 0 : -1}
                aria-selected={active ? 'true' : 'false'}
                className={`ca-watch-freq-option${active ? ' is-selected' : ''}`}
                onKeyDown={event => handleMenuKeyDown(event, idx)}
                onClick={() => {
                  closeAndRestoreFocus()
                  onSelect?.(minutes)
                }}
              >
                <span className="ca-watch-freq-check" aria-hidden="true">{active ? '✓' : ''}</span>
                <span>{labelFor(minutes)}</span>
              </button>
            )
          })}
        </div>
      )}
    </span>
  )
}

function shortClock(iso, zone, locale = 'zh') {
  if (!iso) return ''
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return ''
  const now = new Date()
  const bcp47 = locale === 'en' ? 'en-US' : 'zh-CN'
  try {
    const fmtDay = new Intl.DateTimeFormat(bcp47, { month: 'numeric', day: 'numeric', timeZone: zone })
    const fmtTime = new Intl.DateTimeFormat(bcp47, { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: zone })
    return fmtDay.format(date) === fmtDay.format(now)
      ? fmtTime.format(date)
      : `${fmtDay.format(date)} ${fmtTime.format(date)}`
  } catch {
    return date.toLocaleTimeString(bcp47, { hour: '2-digit', minute: '2-digit', hour12: false })
  }
}

function WatchTransparencyBar({ state, busy, act, compact = false, activeCompanyKey = '', activeCompanyLabel = '', activeKeyword = '', matchedCountBySource, onToggleCompany, onToggleKeyword, onManageBoards, onEditGoal, onSources }) {
  const { t, locale } = useI18n()
  const [expanded, setExpanded] = React.useState(false)
  const [filtersOpen, setFiltersOpen] = React.useState(false)
  const [pulling, setPulling] = React.useState(false)
  const { config, watch, mode, personalSync } = state
  const rawBoards = list(config.boards)
  const terms = list(config.searchTerms)
  const scanning = pulling || Boolean(watch?.running)
  const isSearch = mode === 'search'
  const results = list(watch?.results)
  const resultMap = new Map(results.map(r => [String(r.sourceId || '').toLowerCase(), r]))
  const marketRegion = state.marketProfile?.region || 'cn'
  const hasWorkSources = list(config.sources).some(s => s.id === 'dsh-session' && !s.revokedAt && s.projects?.length > 0)
    || list(state.recordings?.sources).some(s => s.enabled && s.available)
  const sessionsOn = mode !== 'off' && config.watchSessions !== false && hasWorkSources
  const { liveCountBySource, activeReceiptSources } = React.useMemo(() => {
    const counts = new Map()
    const receiptSources = new Set()
    for (const item of list(state.opportunities)) {
      const sid = String(item.sourceId || '').toLowerCase()
      if (!sid) continue
      if (item.receiptCount > 0) receiptSources.add(sid)
      if (!item.closedAt && item.feedback?.status !== 'dismissed') {
        counts.set(sid, (counts.get(sid) || 0) + 1)
      }
    }
    return { liveCountBySource: counts, activeReceiptSources: receiptSources }
  }, [state.opportunities])
  const boards = React.useMemo(() => {
    const score = b => {
      const id = `${String(b.provider || '').toLowerCase()}:${String(b.slug || '').toLowerCase()}`
      const r = resultMap.get(id)
      const liveCount = liveCountBySource.get(id) ?? 0
      const cn = isCnBoard(b)
      let s = 0
      if (marketRegion === 'cn' && cn) s += 100
      else if (marketRegion === 'global' && !cn) s += 100
      if (activeReceiptSources.has(id)) s += 30
      if (r?.status === 'ok' || liveCount > 0) s += 10 + Math.min(20, Math.floor(liveCount / 5))
      else if (r?.status === 'error') s -= 15
      return s
    }
    return rawBoards.slice().sort((a, b) => score(b) - score(a))
  }, [rawBoards, results, marketRegion, state.opportunities, liveCountBySource])
  const errorCount = boards.filter(b => resultMap.get(`${String(b.provider || '').toLowerCase()}:${String(b.slug || '').toLowerCase()}`)?.status === 'error').length

  const autoWatching = isSearch && boards.length > 0
  const statusTitle = scanning
    ? t('jobs.watchScanning', { count: boards.length })
    : boards.length === 0 ? t('jobs.watchUnsubscribed')
    : autoWatching ? t('jobs.watchActive')
    : t('jobs.watchPaused')

  const lastBoardIso = watch?.lastBoardRun !== undefined ? watch.lastBoardRun : watch?.lastRun
  const lastTime = shortClock(lastBoardIso, config.timezone, locale)
  const currentInterval = Number(config.intervalMinutes) || 360
  const cadenceOptions = PATROL_CADENCE_OPTIONS.includes(currentInterval)
    ? PATROL_CADENCE_OPTIONS
    : [currentInterval, ...PATROL_CADENCE_OPTIONS].sort((a, b) => a - b)

  const toggleAutoWatch = nextOn => {
    const nextConfig = buildBoardsTogglePatch(state, nextOn)
    void act('configure', { config: nextConfig }, nextOn ? t('jobs.watchToastOn') : t('jobs.watchToastOff'))
  }

  const previewBoards = boards.slice(0, 5)
  const extraBoards = Math.max(0, boards.length - previewBoards.length)
  const userScope = resolveDefaultHiringScope(config)
  const showDetails = !compact || filtersOpen
  const handleHeadClick = event => {
    if (!compact || boards.length === 0) return
    if (event?.target?.closest?.('button, input, label, a, [role="listbox"], .ca-watch-freq-wrap')) return
    setFiltersOpen(v => !v)
  }

  return <section className={`ca-watch-card${compact && !showDetails ? ' is-compact' : ''}`} data-surface="watch-status" data-status={scanning ? 'scanning' : autoWatching ? 'active' : 'paused'} aria-label={t('jobs.watchAria')}>
    <div className={`ca-watch-head${compact && boards.length > 0 ? ' is-collapsible' : ''}`} onClick={handleHeadClick}>
      <div className="ca-watch-head-left">
        <PatrolEmblem size={compact ? 22 : 28} active={autoWatching} scanning={scanning} />
        <div className={`ca-watch-toggle${compact && boards.length > 0 ? '' : ' is-static'}`}>
          <span className="ca-watch-title-row">
            <span className="ca-watch-status">{statusTitle}</span>
            {errorCount > 0 && <span className="ca-watch-err-pill">{t('jobs.watchErrCount', { count: errorCount })}</span>}
          </span>
          {(autoWatching || lastTime || (compact && !showDetails)) && (
            <span className="ca-watch-time-row">
              {autoWatching && (
                <PatrolCadencePicker
                  value={currentInterval}
                  options={cadenceOptions}
                  disabled={!!busy}
                  ariaLabel={t('jobs.watchFreqSelectAria')}
                  labelFor={m => formatIntervalLabel(m, t)}
                  onSelect={minutes => {
                    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080 || minutes === currentInterval) return
                    void act(
                      'configure',
                      { config: { intervalMinutes: minutes } },
                      t('jobs.watchFreqToast', { cadence: formatIntervalLabel(minutes, t) }),
                    )
                  }}
                />
              )}
              {lastTime && (
                <span className="ca-watch-time">
                  {autoWatching ? `· ${t('jobs.watchLast', { time: lastTime })}` : t('jobs.watchLast', { time: lastTime })}
                </span>
              )}
              {compact && !showDetails && boards.length > 0 && (
                <button
                  type="button"
                  className={`ca-watch-summary-btn${activeCompanyLabel ? ' has-active-company' : ''}`}
                  onClick={() => setFiltersOpen(true)}
                >
                  <span className="ca-watch-summary-base">
                    {t('jobs.watchingCount', { count: boards.length })}{terms.length > 0 ? ` · ${t('jobs.profileKeywords')} ${terms.length}` : ''}
                  </span>
                  {activeCompanyLabel && (
                    <span className="ca-watch-summary-filter"> · {activeCompanyLabel}</span>
                  )}
                </button>
              )}
            </span>
          )}
        </div>
      </div>

      <div className="ca-watch-actions">
        {boards.length === 0 ? (
          <Button variant="outline" size="sm" onClick={() => onManageBoards('curated')}>{t('jobs.subscribeCompanies')}</Button>
        ) : <>
          <Button variant="outline" size="sm" className="ca-watch-scan-btn" disabled={scanning}
            onClick={async () => {
              setPulling(true)
              try {
                await act.background('run', { scope: 'boards' }, result => formatBoardScanToast(result, t))
              } finally {
                setPulling(false)
              }
            }}>
            {scanning ? <><StateDot state="ongoing" size={10} /> {t('jobs.scanningNow')}</> : <><Icon name="refresh" size={13} /> {t('jobs.scanNow')}</>}
          </Button>
          <Switch label={t('jobs.autoWatchLabel')} checked={autoWatching} disabled={!!busy} onChange={toggleAutoWatch} />
          {compact && (
            <button
              type="button"
              className="ca-watch-fold-btn"
              aria-expanded={showDetails}
              aria-label={showDetails ? t('jobs.watchCollapseFilters') : t('jobs.watchExpandFilters')}
              title={showDetails ? t('jobs.watchCollapseFilters') : t('jobs.watchExpandFilters')}
              onClick={event => {
                event?.stopPropagation?.()
                setFiltersOpen(v => !v)
              }}
            >
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M4.5 6.2 8 9.8l3.5-3.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          )}
        </>}
      </div>
    </div>

    {showDetails && <div className="ca-watch-strip">
      <div className="ca-watch-prop-row">
        <button type="button" className="ca-watch-kicker is-link" onClick={() => onManageBoards('curated')}>{t('jobs.watchingCount', { count: boards.length })}</button>
        {boards.length > 0 ? <div className="ca-watch-wrap-list">
          {(expanded ? boards : previewBoards).map(b => {
            const id = `${String(b.provider || '').toLowerCase()}:${String(b.slug || '').toLowerCase()}`
            const r = resultMap.get(id)
            const liveCount = liveCountBySource.get(id) ?? 0
            const isErr = r?.status === 'error'
            const matchedCount = matchedCountBySource.get(id) ?? 0
            const preset = boardForSourceId(id)
            const company = (locale === 'en' && b.company === preset?.company && preset?.companyEn) || b.company || b.slug
            const channelBadge = contextualBoardChannelLabel(preset, t, { userScope, boards })
            const filterLabel = [company, channelBadge].filter(Boolean).join(' · ')
            const selected = activeCompanyKey === id
            return <button key={id} type="button"
              className={`ca-watch-source is-clickable${isErr ? ' is-error' : ''}${selected ? ' is-selected' : ''}`}
              aria-pressed={selected}
              title={[r?.error || r?.warning, ['google:google', 'amazon:amazon'].includes(id) && r?.coverage?.startsWith('partial-') && t('boards.partialCoverage'), t('jobs.filterCompanyTitle', { company: filterLabel })].filter(Boolean).join(' · ')}
              onClick={() => onToggleCompany?.(id, filterLabel)}>
              {isErr
                ? <i className="ca-watch-source-err" aria-hidden="true" />
                : <CompanyAvatar company={company} domain={b.domain} slug={b.slug} size={14} />}
              <span>{company}</span>
              {channelBadge && <em className="ca-watch-channel-tag">{channelBadge}</em>}
              {!isErr && (r?.status === 'ok' || liveCount > 0) && <small>{matchedCount === liveCount ? liveCount : t('boards.currentAndSourceCount', { matched: matchedCount, count: liveCount })}</small>}
              {isErr && <small>{t('jobs.boardErrShort')}</small>}
            </button>
          })}
          {extraBoards > 0 && (
            <button type="button" className="ca-watch-more is-btn" onClick={() => setExpanded(v => !v)}>
              {expanded ? t('common.collapse') : t('jobs.moreCompanies', { count: extraBoards })}
            </button>
          )}
        </div> : <span className="ca-meta">{t('jobs.watchUnsubscribed')}</span>}
      </div>

      {(terms.length > 0 || list(state.patrolProfile?.avoidHints).length > 0 || boards.length > 0) && (
        <div className="ca-watch-prop-row is-bottom">
          <button type="button" className="ca-watch-kicker is-link" onClick={() => (onEditGoal ? onEditGoal() : onManageBoards('curated'))}>{t('jobs.profileKeywords')}</button>
          <div className="ca-watch-term-inline">
            {terms.map(term => {
              const selected = activeKeyword.toLowerCase() === String(term || '').toLowerCase()
              return (
                <button key={term} type="button"
                  className={`ca-watch-term-pill is-clickable${selected ? ' is-selected' : ''}`}
                  aria-pressed={selected}
                  title={t('jobs.filterKeywordTitle', { keyword: term })}
                  onClick={() => onToggleKeyword?.(term)}>
                  {term}
                </button>
              )
            })}
            {terms.length === 0 && (
              <button type="button" className="ca-watch-term-pill is-clickable is-add-cta"
                onClick={() => (onEditGoal ? onEditGoal() : onManageBoards('curated'))}>
                + {t('jobs.addProfileKeywordsCta')}
              </button>
            )}
            {list(state.patrolProfile?.avoidHints).slice(0, 2).map(a => (
              <span key={`avoid-${a}`} className="ca-tip-anchor is-row-anchored">
                <button type="button" className="ca-watch-term-pill is-avoid is-clickable"
                  onClick={() => onEditGoal?.()}>
                  − {a}
                </button>
                <span className="ca-tip-pop is-row-full" role="tooltip">
                  <strong>{t('jobs.avoidTermsTitle')}</strong>
                  <span>{t('jobs.avoidTermsDesc')}</span>
                </span>
              </span>
            ))}
          </div>
        </div>
      )}

      {watch?.lastError && (
        <p className="ca-watch-warn" role="status">
          {watch.lastError}
        </p>
      )}
    </div>}
  </section>
}

const GOAL_GUIDE_DISMISSED_KEY = 'goalGuideDismissed'
const TRIAGE_RECEIPT_DISMISSED_KEY = 'triageReceiptDismissedAt'
const JOBS_VIEW_MODE_KEY = 'jobsViewMode'
const JOBS_HIDE_PINNED_KEY = 'jobsHidePinned'
const SPOTLIGHT_BATCH_KEY = 'jobsSpotlightBatch.v2'
const SPOTLIGHT_EXPOSURE_KEY = 'jobsSpotlightExposures'

function readJsonLocal(key, fallback) {
  try {
    const raw = readProfileLocal(key)
    if (!raw) return fallback
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : fallback
  } catch {
    return fallback
  }
}

export default function Jobs({ state, act, busy, focusedJob, inSidebar = false, navDrawer = null, compareBanner = null, onClearFocus, onOpenJob, onResume, onTailorJob, onResumeWithPrompt, onSources, onStartSession, onOpenResumeTab, pendingJobFilter, onConsumeJobFilter }) {
  const { t, locale } = useI18n()
  const { config } = state
  const [manual, setManual] = React.useState(false)
  const [pendingDrawerOpen, setPendingDrawerOpen] = React.useState(false)
  const [collectOpen, setCollectOpen] = React.useState(false)
  const addJobToChat = React.useCallback(job => {
    if (!job?.id) return
    if (!triggerWorkbenchJobsSend([job], { prompt: '' })) {
      onStartSession?.({ job })
    }
  }, [onStartSession])
  const pendingOpportunities = list(state.pendingOpportunities)
  const cuaCap = state.capabilities?.cua ?? null
  const prevPendingCountRef = React.useRef(pendingOpportunities.length)
  React.useEffect(() => {
    if (navDrawer?.drawer === 'pending-imports') {
      setPendingDrawerOpen(true)
      setCollectOpen(false)
      setManual(false)
    }
  }, [navDrawer?.seq, navDrawer?.drawer])
  React.useEffect(() => {
    if (pendingOpportunities.length > prevPendingCountRef.current) {
      setPendingDrawerOpen(true)
    } else if (pendingOpportunities.length === 0) {
      setPendingDrawerOpen(false)
    }
    prevPendingCountRef.current = pendingOpportunities.length
  }, [pendingOpportunities.length])
  const launchCuaCollect = React.useCallback((opts = {}) => {
    if (!onStartSession) return
    const prompt = buildCuaCollectPrompt({
      locale,
      goal: config.goal || '',
      searchTerms: list(config.searchTerms),
      hiringScope: config.hiringScope || '',
      careerLevel: config.careerLevel || '',
      ...opts,
    })
    const ok = onStartSession(prompt)
    setCollectOpen(false)
    if (ok) {
      act.notify?.(opts.mode === 'current-page' ? t('jobs.collectCurrentToast') : t('jobs.collectViaDshToast'))
    }
  }, [onStartSession, locale, config.goal, config.searchTerms, config.hiringScope, config.careerLevel, act, t])
  const toggleCollectPanel = React.useCallback(() => {
    setCollectOpen(v => {
      const next = !v
      if (next) setManual(false)
      return next
    })
  }, [])
  const [boardsTab, setBoardsTab] = React.useState('')
  const [viewOverride, setViewOverride] = React.useState(() => readProfileLocal(JOBS_VIEW_MODE_KEY) || '')
  const [autoDefaultMode, setAutoDefaultMode] = React.useState('')
  const [showDismissed, setShowDismissed] = React.useState(false)
  const [hidePinned, setHidePinned] = React.useState(() => readProfileLocal(JOBS_HIDE_PINNED_KEY) === '1')
  const [stageFilter, setStageFilter] = React.useState('all')
  const [companyFilter, setCompanyFilter] = React.useState(null) // { key, label } | null
  const [keywordFilter, setKeywordFilter] = React.useState('')
  const [aiFilter, setAiFilter] = React.useState(null) // { label, ids, reasons } | null
  const [query, setQuery] = React.useState('')
  const [sortByNewest, setSortByNewest] = React.useState(false)
  const [categorySelection, setCategorySelection] = React.useState([])
  const [showUnknownCategories, setShowUnknownCategories] = React.useState(false)
  const [purgingLegacy, setPurgingLegacy] = React.useState(false)
  const [spotlightBatchIds, setSpotlightBatchIds] = React.useState(() => {
    const raw = readJsonLocal(SPOTLIGHT_BATCH_KEY, [])
    return Array.isArray(raw) ? raw.filter(v => typeof v === 'string' && v) : []
  })
  const [exposureMap, setExposureMap] = React.useState(() => readJsonLocal(SPOTLIGHT_EXPOSURE_KEY, {}))
  const [spotlightExhausted, setSpotlightExhausted] = React.useState(false)
  const [extraVisible, setExtraVisible] = React.useState(0)
  const [triaging, setTriaging] = React.useState(false)
  const [lastRunReceipt, setLastRunReceipt] = React.useState(null)
  const [dismissedReceiptAt, setDismissedReceiptAt] = React.useState(() => readProfileLocal(TRIAGE_RECEIPT_DISMISSED_KEY) || '')
  const [goalEditing, setGoalEditing] = React.useState(false)
  const [goalGuideDismissed, setGoalGuideDismissed] = React.useState(() => readProfileLocal(GOAL_GUIDE_DISMISSED_KEY) === '1')
  const profileKeyRef = React.useRef(state.profileKey)
  React.useEffect(() => {
    profileKeyRef.current = state.profileKey
    setGoalGuideDismissed(readProfileLocal(GOAL_GUIDE_DISMISSED_KEY) === '1')
    setDismissedReceiptAt(readProfileLocal(TRIAGE_RECEIPT_DISMISSED_KEY) || '')
    setViewOverride(readProfileLocal(JOBS_VIEW_MODE_KEY) || '')
    setAutoDefaultMode('')
    setSortByNewest(false)
    setCategorySelection([])
    setShowUnknownCategories(false)
    setShowDismissed(false)
    setHidePinned(readProfileLocal(JOBS_HIDE_PINNED_KEY) === '1')
    setCollectOpen(false)
    setExtraVisible(0)
    setLastRunReceipt(null)
    setPurgingLegacy(false)
    setGoalEditing(false)
    setTriaging(false)
    const savedBatch = readJsonLocal(SPOTLIGHT_BATCH_KEY, [])
    setSpotlightBatchIds(Array.isArray(savedBatch) ? savedBatch.filter(v => typeof v === 'string' && v) : [])
    setExposureMap(readJsonLocal(SPOTLIGHT_EXPOSURE_KEY, {}))
    setSpotlightExhausted(false)
  }, [state.profileKey])
  const listRef = React.useRef(null)
  const topRef = React.useRef(null)
  const opportunities = list(state.opportunities)
  // Match discovery against saved city intent, but retain the full pool for saved and dismissed history.
  const goalLocation = React.useMemo(
    () => selectGoalLocationJobs(opportunities, { intent: state.intent, config, locale }),
    [opportunities, state.intent, config, locale],
  )
  const goalMatchedOpportunities = goalLocation.jobs
  const goalMatchedIds = React.useMemo(
    () => new Set(goalMatchedOpportunities.map(item => item.id)),
    [goalMatchedOpportunities],
  )
  const pendingIntakes = React.useMemo(
    () => list(state.intakes).filter(item => item && item.status === 'pending'),
    [state.intakes],
  )
  const notices = list(state.notifications)
  const boards = list(config.boards)
  const userScope = resolveDefaultHiringScope(config)
  const trackTag = hiringScopeLabel(userScope, t)
  const goalTerms = list(state.intent?.searchTerms).length > 0 ? list(state.intent.searchTerms) : list(config.searchTerms)
  const extraTargetCities = state.intent && typeof state.intent === 'object'
    ? [
        ...list(state.intent.includeCities),
        ...(state.intent.remotePolicy === 'only'
          ? [t('jobs.goalRemoteOnly')]
          : state.intent.remotePolicy === 'allowed'
            ? [t('jobs.goalRemoteAllowed')]
            : []),
      ]
    : list(config.targetCities)
  const excludedTargetCities = [
    ...list(state.intent?.excludeCities),
    ...(state.intent?.remotePolicy === 'excluded' ? [t('jobs.goalRemoteExcluded')] : []),
  ]
  const hasGoal = Boolean((state.intent?.roleSummary || config.goal || '').trim() || goalTerms.length > 0 || extraTargetCities.length > 0 || excludedTargetCities.length > 0 || config.hiringScope)
  const showGoalEditor = goalEditing || (!hasGoal && !goalGuideDismissed)
  const triage = state.triageSummary ?? null
  const focusedJobId = typeof focusedJob === 'string' ? focusedJob : focusedJob?.id ?? null
  const focusedJobSection = typeof focusedJob === 'object' ? (focusedJob?.section ?? '') : ''
  const activeJob = opportunities.find(item => item.id === focusedJobId) ?? null

  const spotlightPoolInfo = React.useMemo(
    () => selectSpotlightBatch(goalMatchedOpportunities, exposureMap),
    [goalMatchedOpportunities, exposureMap],
  )
  const hasSpotlightCandidates = spotlightPoolInfo.totalEligibleCount > 0
  React.useEffect(() => {
    if (opportunities.length > 0 && !autoDefaultMode) {
      setAutoDefaultMode(hasSpotlightCandidates ? 'spotlight' : 'all')
    }
  }, [opportunities.length, autoDefaultMode, hasSpotlightCandidates])
  const viewMode = (viewOverride === 'spotlight' || viewOverride === 'all' || viewOverride === 'pinned')
    ? viewOverride
    : (autoDefaultMode || (hasSpotlightCandidates ? 'spotlight' : 'all'))

  const selectViewMode = React.useCallback((next, { persist = true } = {}) => {
    setViewOverride(next)
    setSortByNewest(false)
    setExtraVisible(0)
    setCategorySelection([])
    setShowUnknownCategories(false)
    if (next !== 'all') setShowDismissed(false)
    setStageFilter('all')
    setCompanyFilter(null)
    setKeywordFilter('')
    setAiFilter(null)
    setQuery('')
    if (persist) writeProfileLocal(JOBS_VIEW_MODE_KEY, next)
  }, [])

  const oppById = React.useMemo(
    () => new Map(opportunities.map(item => [item.id, item])),
    [opportunities],
  )
  const resolvedSpotlightBatch = React.useMemo(
    () => spotlightBatchIds
      .map(id => oppById.get(id))
      .filter(item => item && goalMatchedIds.has(item.id) && !item.closedAt && item.match?.zone === 'rubric_v2' && item.match?.tier !== 'skip'),
    [spotlightBatchIds, oppById, goalMatchedIds],
  )
  const displayedSpotlightItems = spotlightExhausted
    ? []
    : (resolvedSpotlightBatch.length > 0 ? resolvedSpotlightBatch : spotlightPoolInfo.items)
  const displayedIdSet = React.useMemo(
    () => new Set(displayedSpotlightItems.map(item => item.id)),
    [displayedSpotlightItems],
  )
  const hasAlternativeSpotlight = React.useMemo(
    () => goalMatchedOpportunities.some(item => (
      isSpotlightEligibleJob(item)
      && exposureBucketOf(item.id, exposureMap) < 2
      && !displayedIdSet.has(item.id)
    )),
    [goalMatchedOpportunities, exposureMap, displayedIdSet],
  )

  React.useEffect(() => {
    if (spotlightExhausted && spotlightPoolInfo.unseenCount > 0) {
      setSpotlightExhausted(false)
    }
  }, [spotlightExhausted, spotlightPoolInfo.unseenCount])

  React.useEffect(() => {
    if (opportunities.length === 0 || spotlightExhausted) return
    if (resolvedSpotlightBatch.length === 0 && spotlightPoolInfo.items.length > 0) {
      const nextIds = spotlightPoolInfo.items.map(i => i.id)
      setSpotlightBatchIds(nextIds)
      writeProfileLocal(SPOTLIGHT_BATCH_KEY, JSON.stringify(nextIds))
    }
  }, [opportunities.length, resolvedSpotlightBatch.length, spotlightPoolInfo.items, spotlightExhausted])

  const openGoalEditor = React.useCallback(() => {
    setGoalEditing(true)
    window.requestAnimationFrame(() => topRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }))
  }, [])

  const dismissGoalGuide = React.useCallback(() => {
    setGoalGuideDismissed(true)
    setGoalEditing(false)
    writeProfileLocal(GOAL_GUIDE_DISMISSED_KEY, '1')
  }, [])

  const dismissTriageReceipt = React.useCallback(key => {
    if (!key) return
    setDismissedReceiptAt(key)
    writeProfileLocal(TRIAGE_RECEIPT_DISMISSED_KEY, key)
  }, [])

  const setHidePinnedPref = React.useCallback(next => {
    const val = Boolean(next)
    setHidePinned(val)
    writeProfileLocal(JOBS_HIDE_PINNED_KEY, val ? '1' : '')
  }, [])
  const toggleHidePinned = React.useCallback(() => {
    setHidePinned(cur => {
      const next = !cur
      writeProfileLocal(JOBS_HIDE_PINNED_KEY, next ? '1' : '')
      return next
    })
  }, [])

  React.useEffect(() => {
    setExtraVisible(0)
  }, [viewMode, showDismissed, hidePinned, stageFilter, companyFilter?.key, keywordFilter, aiFilter?.label, query])

  React.useEffect(() => {
    if (!pendingJobFilter) return
    selectViewMode('all', { persist: false })
    setShowDismissed(false)
    setStageFilter('all')
    setKeywordFilter('')
    if (Array.isArray(pendingJobFilter.ids)) {
      setCompanyFilter(null)
      setQuery('')
      setAiFilter({
        label: pendingJobFilter.label || t('composer.aiFilterLabel'),
        ids: pendingJobFilter.ids,
        reasons: pendingJobFilter.reasons || {},
      })
    } else if (pendingJobFilter.company) {
      setAiFilter(null)
      setQuery('')
      setCompanyFilter(pendingJobFilter.company)
    } else if (pendingJobFilter.query) {
      setCompanyFilter(null)
      setAiFilter(null)
      setQuery(pendingJobFilter.query)
    }
    onConsumeJobFilter?.()
  }, [pendingJobFilter, onConsumeJobFilter, selectViewMode, t])

  const channelFilter = React.useCallback(sourceIds => {
    const label = sourceIds.map(id => {
      const board = boardForSourceId(id)
      if (!board) return id
      const name = (getActiveLocale() === 'en' && board.companyEn) || board.company
      return [name, contextualBoardChannelLabel(board, t, { userScope, boards })].filter(Boolean).join(' · ')
    }).join(' / ')
    return { key: sourceIds.join(','), sourceIds, label }
  }, [t, userScope, boards])
  React.useEffect(() => {
    setCompanyFilter(current => {
      if (!current?.sourceIds) return current
      const ids = reconcileJobSources(current.sourceIds, boards)
      if (ids.join(',') === current.key) return current
      return ids.length ? channelFilter(ids) : null
    })
  }, [config.boards, channelFilter])

  const openBoards = (tab = 'curated') => setBoardsTab(tab || 'curated')
  const clearRefineFilters = React.useCallback(() => {
    setSortByNewest(false)
    setExtraVisible(0)
    setCategorySelection([])
    setShowUnknownCategories(false)
    setStageFilter('all')
    setCompanyFilter(null)
    setKeywordFilter('')
    setAiFilter(null)
    setQuery('')
  }, [])
  const resetToAllActive = React.useCallback(() => {
    setShowDismissed(false)
    clearRefineFilters()
  }, [clearRefineFilters])
  const toggleCompanyFilter = (key, label) => {
    if (viewMode !== 'all' || showDismissed) {
      selectViewMode('all', { persist: false })
      setShowDismissed(false)
      clearRefineFilters()
      setCompanyFilter({ key, label, sourceIds: [key] })
      return
    }
    setCompanyFilter(cur => (cur?.key === key ? null : { key, label, sourceIds: [key] }))
  }
  const toggleKeywordFilter = keyword => {
    const clean = String(keyword || '').trim()
    if (!clean) return
    if (viewMode !== 'all' || showDismissed) {
      selectViewMode('all', { persist: false })
      setShowDismissed(false)
      clearRefineFilters()
      setKeywordFilter(clean)
      return
    }
    setKeywordFilter(cur => (cur.toLowerCase() === clean.toLowerCase() ? '' : clean))
  }

  const aiOrderMap = React.useMemo(
    () => (aiFilter ? new Map(aiFilter.ids.map((id, idx) => [id, idx])) : null),
    [aiFilter],
  )
  const activeOpportunities = React.useMemo(
    // Market Insights passes explicit IDs; include those roles before the ID filter narrows the list.
    () => selectActiveJobOpportunities(opportunities, { goalMatchedIds, aiOrderMap }),
    [opportunities, goalMatchedIds, aiOrderMap],
  )
  const pinnedOpportunities = React.useMemo(
    () => opportunities.filter(item => item.feedback?.status === 'pinned'),
    [opportunities],
  )
  const dismissedOpportunities = React.useMemo(
    () => opportunities.filter(item => item.feedback?.status === 'dismissed'),
    [opportunities],
  )
  // One unified list for status filtering and recommendation ordering; counts ALWAYS match filtered list.
  const inDismissedMode = viewMode === 'all' && showDismissed
  const excludePinnedInAll = viewMode === 'all' && !inDismissedMode && hidePinned && pinnedOpportunities.length > 0
  const scopeBase = viewMode === 'pinned'
    ? pinnedOpportunities
    : inDismissedMode
      ? dismissedOpportunities
      : excludePinnedInAll
        ? activeOpportunities.filter(item => item.feedback?.status !== 'pinned')
        : activeOpportunities
  const commonPool = React.useMemo(() => {
    const base = scopeBase
    const kwNeedle = keywordFilter.trim().toLowerCase()
    const kwAscii = /^[a-z0-9.+#/-]+$/i.test(kwNeedle)
    const kwRe = kwNeedle && kwAscii && kwNeedle.length <= 4
      ? new RegExp(`(?:^|[^a-z0-9])${kwNeedle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^a-z0-9])`, 'i')
      : null
    return base.filter(item => {
      if (aiOrderMap && !aiOrderMap.has(item.id)) return false
      if (kwNeedle) {
        const breakdownText = [...list(item.match?.breakdown), ...list(item.match?.factSignals)].map(r => r?.detail || '').join(' ')
        const kwHay = `${item.company || ''} ${item.title || ''} ${item.location || ''} ${item.jd || ''} ${item.match?.reason || ''} ${breakdownText}`.toLowerCase()
        if (kwRe ? !kwRe.test(kwHay) : !kwHay.includes(kwNeedle)) return false
      }
      if (query.trim()) {
        const needle = query.trim().toLowerCase()
        const hay = `${item.company || ''} ${item.title || ''} ${item.location || ''} ${item.match?.reason || ''}`.toLowerCase()
        if (!hay.includes(needle)) return false
      }
      return true
    })
  }, [scopeBase, keywordFilter, aiOrderMap, query])
  const scopedPool = React.useMemo(() => commonPool.filter(item => matchesJobFilter(item, companyFilter)), [commonPool, companyFilter])

  const bucketCounts = React.useMemo(() => Object.fromEntries(
    PIPELINE_BUCKETS.map(bucket => [
      bucket.id,
      selectJobCategoryView(scopedPool, categorySelection, { showUnknown: showUnknownCategories }).triageJobs
        .filter(item => bucket.stages.has(item.stage ?? item.status ?? 'discovered')).length,
    ]),
  ), [scopedPool, categorySelection, showUnknownCategories])

  const beforeCompanyFilter = React.useMemo(() => {
    const rows = (viewMode !== 'all' || inDismissedMode || stageFilter === 'all')
      ? commonPool.slice()
      : commonPool.filter(item => {
        const bucket = PIPELINE_BUCKETS.find(b => b.id === stageFilter)
        return Boolean(bucket?.stages.has(item.stage ?? item.status ?? 'discovered'))
      })
    if (aiOrderMap) {
      rows.sort((a, b) => (aiOrderMap.get(a.id) ?? 9999) - (aiOrderMap.get(b.id) ?? 9999))
    }
    return rows
  }, [commonPool, viewMode, inDismissedMode, stageFilter, aiOrderMap])

  const beforeCategoryFilter = React.useMemo(() => companyFilter
    ? beforeCompanyFilter.filter(item => matchesJobFilter(item, companyFilter))
    : beforeCompanyFilter, [beforeCompanyFilter, companyFilter])
  const categoryView = React.useMemo(
    () => selectJobCategoryView(beforeCategoryFilter, categorySelection, { showUnknown: showUnknownCategories }),
    [beforeCategoryFilter, categorySelection, showUnknownCategories],
  )
  const filtered = viewMode === 'spotlight' ? beforeCategoryFilter : categoryView.triageJobs
  const matchedCountBySource = React.useMemo(() => countOpenJobsBySource(
    viewMode === 'spotlight' ? beforeCompanyFilter : companyFilter
      ? selectJobCategoryView(beforeCompanyFilter, categorySelection, { showUnknown: showUnknownCategories }).triageJobs
      : categoryView.triageJobs,
  ), [beforeCompanyFilter, viewMode, companyFilter, categorySelection, showUnknownCategories, categoryView])
  const changeCategories = next => {
    setCategorySelection(next)
    setShowUnknownCategories(false)
    setExtraVisible(0)
  }

  const activeStageBucket = (viewMode === 'all' && !inDismissedMode) ? PIPELINE_BUCKETS.find(b => b.id === stageFilter) : null
  const externalFilterCount = (companyFilter ? 1 : 0) + (keywordFilter ? 1 : 0) + (aiFilter ? 1 : 0)
  const isNarrowed = (viewMode !== 'spotlight' && categoryView.narrowed) || viewMode === 'pinned' || (viewMode === 'all' && (
    inDismissedMode
    || excludePinnedInAll
    || stageFilter !== 'all'
    || Boolean(companyFilter)
    || Boolean(keywordFilter)
    || Boolean(aiFilter)
    || Boolean(query.trim())
  ))
  const hasListSearch = scopeBase.length > 3 || Boolean(query.trim())
  const hasDatedInView = React.useMemo(
    () => categoryView.triageJobs.some(item => normalizePublishedAt(item.publishedAt)),
    [categoryView.triageJobs],
  )
  const showNewestSort = viewMode === 'all' && !inDismissedMode && hasDatedInView && !aiOrderMap
  const newestActive = showNewestSort && sortByNewest
  const sortOrder = newestActive ? 'newest' : 'default'
  const today = newestActive ? publicationDateText(Date.now(), { timeZone: config.timezone }) : ''
  const changeSort = order => {
    if (order === sortOrder) return
    setSortByNewest(order === 'newest')
    setExtraVisible(0)
  }
  // Only the paginated lists change order. Batch evaluation keeps the recommendation order.
  const display = React.useMemo(() => {
    if (!newestActive) return categoryView
    const options = { timeZone: config.timezone, today }
    return {
      jobs: sortByPublicationDay(categoryView.jobs, options),
      unknownJobs: showUnknownCategories ? sortByPublicationDay(categoryView.unknownJobs, options) : [],
    }
  }, [categoryView, showUnknownCategories, newestActive, config.timezone, today])
  const DEFAULT_JOB_LIMIT = isNarrowed ? 30 : 16
  const visibleLimit = DEFAULT_JOB_LIMIT + extraVisible
  const visibleJobs = display.jobs.slice(0, visibleLimit)
  const visibleUnknownJobs = showUnknownCategories ? display.unknownJobs.slice(0, visibleLimit) : []
  const hiddenJobCount = Math.max(0, categoryView.jobs.length - visibleJobs.length) + (showUnknownCategories ? Math.max(0, categoryView.unknownJobs.length - visibleUnknownJobs.length) : 0)

  const handleNextSpotlightBatch = React.useCallback(() => {
    const unactedIds = displayedSpotlightItems
      .filter(item => {
        const fb = item.feedback?.status
        const st = item.stage ?? item.status ?? 'discovered'
        return fb !== 'pinned' && fb !== 'dismissed' && SAVED_STAGE_SET.has(st) && !item.closedAt
      })
      .map(item => item.id)
    const nextExposures = recordBatchSkipExposure(exposureMap, unactedIds, localDayKey(new Date(), config.timezone))
    setExposureMap(nextExposures)
    writeProfileLocal(SPOTLIGHT_EXPOSURE_KEY, JSON.stringify(nextExposures))
    const nextBatch = selectSpotlightBatch(goalMatchedOpportunities, nextExposures, {
      excludeIds: new Set(displayedSpotlightItems.map(item => item.id)),
    })
    const nextIds = nextBatch.items.map(item => item.id)
    if (nextIds.length === 0) {
      setSpotlightExhausted(true)
      setSpotlightBatchIds([])
      writeProfileLocal(SPOTLIGHT_BATCH_KEY, '[]')
    } else {
      setSpotlightExhausted(false)
      setSpotlightBatchIds(nextIds)
      writeProfileLocal(SPOTLIGHT_BATCH_KEY, JSON.stringify(nextIds))
    }
  }, [displayedSpotlightItems, exposureMap, goalMatchedOpportunities, config.timezone])

  const handleResetSpotlightExposures = React.useCallback(() => {
    setExposureMap({})
    writeProfileLocal(SPOTLIGHT_EXPOSURE_KEY, '{}')
    setSpotlightExhausted(false)
    const fresh = selectSpotlightBatch(goalMatchedOpportunities, {})
    const nextIds = fresh.items.map(item => item.id)
    setSpotlightBatchIds(nextIds)
    writeProfileLocal(SPOTLIGHT_BATCH_KEY, JSON.stringify(nextIds))
    act.notify?.(t('jobs.spotlightResetToast'))
  }, [goalMatchedOpportunities, act, t])

  const handlePurgeLegacy = React.useCallback(async () => {
    if (purgingLegacy || busy) return
    setPurgingLegacy(true)
    try {
      await act('purge-legacy-matches', {}, res => (
        res?.purgedCount > 0 ? t('jobs.legacyPurgeToast', { count: res.purgedCount }) : ''
      ))
    } finally {
      setPurgingLegacy(false)
    }
  }, [purgingLegacy, busy, act, t])

  const recheckSingleJob = React.useCallback(async item => {
    if (!item?.id) return
    const runSingle = payload => act.background('triage-jobs', payload, result => {
      if (result?.alreadyRunning || result?.running) return t('jobs.triageBusyToast')
      if (result?.staleConfirmation) return t('jobs.triageStaleConfirmToast')
      if (result?.requiresConfirmation) return ''
      if (result?.mode === 'llm') return t('jobs.retriageToast', { count: 1 })
      if (result?.missingJdCount > 0) return t('jobs.retriageMissingJdToast')
      return t('jobs.retriageUnchanged')
    })
    const wasAutoSend = config.sendToModel === true
    if (wasAutoSend) {
      const res = await runSingle({ id: item.id, recheck: true })
      if (!res?.result?.requiresConfirmation) return
    }
    const previewReply = await act.background('triage-preview', { id: item.id }, res => {
      if (res?.alreadyRunning || res?.running) return t('jobs.triageBusyToast')
      if (res?.staleConfirmation) return t('jobs.triageStaleConfirmToast')
      if (!res?.confirmToken || !res?.count) {
        return res?.missingJdCount > 0 ? t('jobs.retriageMissingJdToast') : t('jobs.retriageUnchanged')
      }
      return ''
    })
    const token = previewReply?.result?.confirmToken || ''
    const previewSendToModel = previewReply?.result?.sendToModel === true
    if (token) {
      await runSingle({
        confirmed: true,
        confirmToken: token,
        ...(wasAutoSend || previewSendToModel ? { autoConfirmed: true } : {}),
      })
    }
  }, [act, config.sendToModel, t])

  const isCompleteRubricCard = j => {
    const r = j?.match?.rubric
    return j?.match?.zone === 'rubric_v2' && j?.match?.mode === 'llm' && r && r.incomplete !== true
      && !(typeof r.E === 'number' && r.E >= 2 && (!Array.isArray(r.resumeEvidence) || r.resumeEvidence.length === 0))
  }
  const isFilteredMissingJd = j => j?.match?.zone === 'missing_jd'
    || (j?.match?.mode !== 'llm' && (j?.match?.missingJd || j?.match?.uncertaintyCode === 'missing_jd'))
  const eligibleFiltered = isNarrowed
    // Preserve the existing triage eligibility within the visible category scope.
    ? selectFilteredTriageJobs(filtered, { goalMatchedIds, viewMode, isCompleteRubricCard })
    : []
  const filteredPendingIds = isNarrowed
    ? [
        ...eligibleFiltered.filter(j => j?.match?.zone !== 'legacy_v1' && !isFilteredMissingJd(j)).map(j => j.id),
        ...eligibleFiltered.filter(j => isFilteredMissingJd(j)).map(j => j.id),
        ...eligibleFiltered.filter(j => j?.match?.zone === 'legacy_v1').map(j => j.id),
      ].slice(0, 500)
    : undefined

  const requestBatchTriage = React.useCallback(async () => {
    if (isNarrowed && (!filteredPendingIds || filteredPendingIds.length === 0)) {
      act.notify(t('jobs.triageFilteredEmptyToast'))
      return
    }
    const reqProfileKey = state.profileKey
    const wasAutoSend = config.sendToModel === true
    const previewArgs = isNarrowed
      ? { limit: DEFAULT_TRIAGE_BATCH_LIMIT, upgradeLegacy: true, filterScope: 'filtered', targetJobIds: filteredPendingIds }
      : { limit: DEFAULT_TRIAGE_BATCH_LIMIT, upgradeLegacy: true, filterScope: 'default' }
    setTriaging(true)
    let token = ''
    let previewSendToModel = wasAutoSend
    try {
      const previewReply = await act.background('triage-preview', previewArgs, r => {
        if (r?.alreadyRunning || r?.running) return t('jobs.triageBusyToast')
        if (r?.staleConfirmation) return t('jobs.triageStaleConfirmToast')
        if (!r?.confirmToken || !r?.count) {
          return r?.missingJdCount > 0
            ? t('jobs.retriageMissingJdBatchToast', { count: r.missingJdCount })
            : (isNarrowed ? t('jobs.triageFilteredEmptyToast') : t('jobs.retriageUpToDate'))
        }
        return ''
      })
      if (profileKeyRef.current !== reqProfileKey) return
      token = previewReply?.result?.confirmToken || ''
      previewSendToModel = previewReply?.result?.sendToModel === true
    } finally {
      if (profileKeyRef.current === reqProfileKey) setTriaging(false)
    }
    if (token) {
      setTriaging(true)
      try {
        const reply = await act.background('triage-jobs', {
          confirmed: true,
          confirmToken: token,
          ...(wasAutoSend || previewSendToModel ? { autoConfirmed: true } : {}),
        }, r => {
          if (r?.alreadyRunning) return t('jobs.triageBusyToast')
          if (r?.staleConfirmation) return t('jobs.triageStaleConfirmToast')
          if (r?.requiresConfirmation) return t('jobs.triageNeedsConfirmToast')
          if (r?.emptyTarget) return isNarrowed ? t('jobs.triageFilteredEmptyToast') : t('jobs.triageEmptyTargetToast')
          if (r?.mode === 'cached' || r?.skipped) return t('jobs.retriageUpToDate')
          const missing = Number(r?.missingJdCount || 0)
          const scored = Number(r?.llmScoredCount || 0)
          if (!scored && !missing) return t('jobs.retriageNoNewScores')
          if (!scored) return t('jobs.retriageMissingJdBatchToast', { count: missing })
          return missing > 0 ? t('jobs.retriageToastWithMissing', { count: scored, missing }) : t('jobs.retriageToast', { count: scored })
        })
        if (profileKeyRef.current !== reqProfileKey) return
        if (reply?.result?.receipt) {
          setLastRunReceipt(reply.result.receipt)
          setDismissedReceiptAt('')
        }
      } finally {
        if (profileKeyRef.current === reqProfileKey) setTriaging(false)
      }
    }
  }, [isNarrowed, filteredPendingIds, config.sendToModel, state.profileKey, act, t])

  useRiseList(listRef, `${viewMode}:${inDismissedMode ? 'dismissed' : 'active'}:${stageFilter}:${companyFilter?.key || ''}:${keywordFilter}:${aiFilter?.label || ''}:${visibleJobs.length}:${query}`)

  const watchBar = (
    <WatchTransparencyBar
      state={state}
      busy={busy}
      act={act}
      compact={inSidebar}
      activeCompanyKey={companyFilter?.key || ''}
      activeCompanyLabel={companyFilter?.label || ''}
      activeKeyword={keywordFilter}
      matchedCountBySource={matchedCountBySource}
      onToggleCompany={toggleCompanyFilter}
      onToggleKeyword={toggleKeywordFilter}
      onManageBoards={openBoards}
      onEditGoal={openGoalEditor}
      onSources={onSources}
    />
  )
  const showRail = !inSidebar || list(state.recordings?.interviews).length > 0 || notices.length > 0

  return <div className="ca-jobs-screen" data-surface="jobs" ref={topRef}>
    <div className="ca-dsh-page-head ca-jobs-page-head">
      <div className="ca-jobs-head-top">
        <h2>{t('jobs.title')}</h2>
        <div className="ca-inline ca-jobs-head-actions">
          {opportunities.length > 0 && (() => {
            const isTriageRunning = triaging || Boolean(triage?.running)
            const evaluatedCount = Number(triage?.evaluatedCount ?? triage?.llmTriagedCount ?? 0)
            const triageProgressLabel = triage?.progress?.total > 1
              ? t('jobs.triagingProgress', { completed: triage.progress.completed, total: triage.progress.total })
              : t('jobs.triaging')
            const triageTooltipText = evaluatedCount > 0
              ? t('jobs.retriageTooltipScored', { evaluated: evaluatedCount, limit: DEFAULT_TRIAGE_BATCH_LIMIT })
              : t('jobs.retriageTooltip', { limit: DEFAULT_TRIAGE_BATCH_LIMIT })
            const buttonLabel = isNarrowed
              ? t('jobs.retriageFiltered', { limit: DEFAULT_TRIAGE_BATCH_LIMIT })
              : t('jobs.retriageCandidates', { limit: DEFAULT_TRIAGE_BATCH_LIMIT })
            const progressTotal = Math.max(0, Number(triage?.progress?.total || 0))
            const progressCompleted = Math.max(0, Number(triage?.progress?.completed || 0))
            const filledCells = progressTotal > 0
              ? Math.min(TRIAGE_PROGRESS_CELLS, Math.floor((progressCompleted / progressTotal) * TRIAGE_PROGRESS_CELLS))
              : 0
            return <span className="ca-tip-anchor">
              <Button variant="ghost" size="sm" disabled={isTriageRunning}
                className={isTriageRunning ? 'ca-triage-btn is-running' : 'ca-triage-btn'}
                icon={<DeepSeekMark size={13} className={isTriageRunning ? 'is-pulsing' : ''} />}
                onClick={requestBatchTriage}>
                {isTriageRunning ? (
                  <span className="ca-triage-progress-inline">
                    <TextShimmer active>{triageProgressLabel}</TextShimmer>
                    <span className="ca-triage-cells" aria-hidden="true">
                      {Array.from({ length: TRIAGE_PROGRESS_CELLS }, (_, idx) => {
                        const cls = idx < filledCells
                          ? 'ca-triage-cell is-filled'
                          : (idx === filledCells ? 'ca-triage-cell is-active' : 'ca-triage-cell')
                        return <span key={idx} className={cls} />
                      })}
                    </span>
                  </span>
                ) : buttonLabel}
              </Button>
              <span className="ca-tip-pop is-right" role="tooltip">
                <strong>
                  {triage?.basisResume
                    ? t('jobs.basisResume', { title: `${triage.basisResume.title}${triage.basisResume.versionTag ? ` ${triage.basisResume.versionTag}` : ''}` })
                    : t('jobs.basisGoal')}
                </strong>
                <span>{triageTooltipText}</span>
              </span>
            </span>
          })()}
          <Button variant="primary" size="sm" onClick={() => openBoards('curated')}>
            {boards.length > 0 ? t('jobs.boardsBtnCount', { count: boards.length }) : t('jobs.subscribeBoardsBtn')}
          </Button>
        </div>
      </div>
      {!showGoalEditor && (
        <button
          type="button"
          className={`ca-goal-anchor-pill${hasGoal ? ' is-set' : ' is-unset'}`}
          aria-label={t('jobs.goalAnchorAria')}
          onClick={openGoalEditor}
        >
          <svg className="ca-goal-anchor-icon" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.45" />
            <circle cx="8" cy="8" r="2.5" stroke="currentColor" strokeWidth="1.45" />
            <circle cx="8" cy="8" r="0.9" fill="currentColor" />
          </svg>
          {hasGoal ? <>
            {trackTag && <span className={`ca-goal-track-badge${userScope === 'campus' ? ' is-campus' : ''}`}>{trackTag}</span>}
            <span className="ca-goal-anchor-text">
              {(() => {
                const rawGoal = String(state.intent?.roleSummary || config.goal || '').trim()
                const displayGoal = extraTargetCities.length > 0 && !state.intent?.migrationPendingReview
                  ? stripCityTokensFromRoleGoal(rawGoal, { allowEmpty: true })
                  : rawGoal
                if (displayGoal) return displayGoal
                return goalTerms.length > 0 ? goalTerms.slice(0, 3).join(' · ') : t('jobs.goalSetPrompt')
              })()}
            </span>
            {extraTargetCities.length > 0 && (
              <span className="ca-goal-city-badge" title={t('jobs.goalCitiesTitle', { cities: extraTargetCities.join(' / ') })}>
                + {extraTargetCities.join(' · ')}
              </span>
            )}
            {excludedTargetCities.length > 0 && (
              <span className="ca-goal-city-badge is-exclude">
                − {excludedTargetCities.join(' · ')}
              </span>
            )}
            {config.goal && goalTerms.length > 0 && (
              <span className="ca-goal-anchor-meta">{t('jobs.goalKeywordsCount', { count: goalTerms.length })}</span>
            )}
            <span className="ca-goal-anchor-action">{t('jobs.goalEdit')}</span>
          </> : (
            <span className="ca-goal-anchor-text">+ {t('jobs.goalSetPrompt')}</span>
          )}
        </button>
      )}
    </div>

    {showGoalEditor && (
      <GoalEditorPanel
        config={config}
        intent={state.intent}
        patrolProfile={state.patrolProfile}
        act={act}
        busy={busy}
        isFirstTime={!hasGoal && !goalEditing}
        onDone={() => setGoalEditing(false)}
        onDismissGuide={dismissGoalGuide}
      />
    )}

    {inSidebar && watchBar}

    <FollowUps
      opportunities={state.opportunities}
      timezone={config.timezone}
      personalSync={state.personalSync}
      personalSchedule={config.personalSchedule}
      busy={busy}
      act={act}
      onOpenJob={onOpenJob}
      onSources={onSources}
    />

    {/* Unified Single-Layer Switcher + Pinned Collection Toolbar (0px jump across tabs) */}
    <div className="ca-jobs-mode-bar">
      {opportunities.length > 0 ? (
        <SegmentedControl
          id="jobs-view-mode"
          label={t('jobs.modeAria')}
          value={viewMode}
          onChange={next => selectViewMode(next, { persist: true })}
          options={[
            { value: 'spotlight', label: t('jobs.spotlightTab') },
            { value: 'all', label: t('jobs.allRolesTab', { count: activeOpportunities.length }) },
            { value: 'pinned', label: t('jobs.scopePinned', { count: pinnedOpportunities.length }) },
          ]}
        />
      ) : (
        <span className="ca-jobs-empty-heading">{t('jobs.openRoles')}</span>
      )}
      <div className="ca-jobs-toolbar">
        {pendingOpportunities.length > 0 && (
          <button
            type="button"
            className={`ca-pending-pill${pendingDrawerOpen ? ' is-open' : ''}`}
            aria-expanded={pendingDrawerOpen}
            onClick={() => setPendingDrawerOpen(v => !v)}
          >
            <span>{t('jobs.pendingImportsPill', { count: pendingOpportunities.length })}</span>
          </button>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="ca-nowrap-btn"
          aria-expanded={collectOpen}
          onClick={toggleCollectPanel}
        >
          {t('jobs.collectJobs')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="ca-nowrap-btn"
          icon={<Icon name={manual ? 'close' : 'plus'} size={13} />}
          aria-expanded={manual}
          onClick={() => setManual(v => {
            const next = !v
            if (next) setCollectOpen(false)
            return next
          })}
        >
          {manual ? t('common.collapse') : t('jobs.addJob')}
        </Button>
      </div>
    </div>

    {compareBanner}

    {pendingIntakes.length > 0 && (
      <section className="ca-sb-bridge-card ca-sb-intake-card">
        {pendingIntakes.length > 1 && (
          <div className="ca-sb-bridge-head">
            <div className="ca-sb-bridge-title">
              <strong>{t('workbench.pendingIntakesCount', { count: pendingIntakes.length })}</strong>
            </div>
          </div>
        )}
        <div className="ca-sb-intake-list">
          {pendingIntakes.slice(0, 3).map(item => {
            const targetJob = item.opportunityId ? oppById.get(item.opportunityId) : null
            const roleLabel = targetJob ? [targetJob.company, targetJob.title].filter(Boolean).join(' · ') : ''
            const acceptLabel = item.kind === 'receipt' ? t('composer.acceptReceipt') : t('common.confirm')
            const badgeLabel = item.kind === 'receipt' ? t('composer.titleReceipt') : t('composer.titleSuggestion')
            return (
              <div key={item.id} className="ca-sb-intake-row">
                <div className="ca-sb-intake-title">
                  <i className="ca-sb-strip-dot is-blue" aria-hidden="true" />
                  <strong>{badgeLabel}</strong>
                  {roleLabel && <span className="ca-sb-intake-role" title={roleLabel}>{roleLabel}</span>}
                </div>
                <p className="ca-sb-bridge-summary">{item.question || item.summary}</p>
                <div className="ca-sb-intake-foot">
                  <Button variant="ghost" size="sm" disabled={!!busy}
                    onClick={() => act('dismiss-intake', { id: item.id }, t('composer.toastDismissed'))}>{t('common.dismiss')}</Button>
                  <Button variant="primary" size="sm" disabled={!!busy}
                    onClick={() => act('accept-intake', { id: item.id }, t('composer.toastSaved'))}>{acceptLabel}</Button>
                </div>
              </div>
            )
          })}
        </div>
        {pendingIntakes.length > 3 && (
          <div className="ca-sb-intake-more">
            {t('workbench.pendingIntakesMore', { count: pendingIntakes.length - 3 })}
          </div>
        )}
      </section>
    )}

    {pendingDrawerOpen && pendingOpportunities.length > 0 && (
      <PendingImportsDrawer
        items={pendingOpportunities}
        act={act}
        busy={busy}
        onClose={() => setPendingDrawerOpen(false)}
      />
    )}
    {collectOpen && (
      <CollectJobsPanel
        cua={cuaCap}
        config={config}
        boardsCount={boards.length}
        onOpenBoards={openBoards}
        onLaunchCua={onStartSession ? opts => launchCuaCollect(opts) : null}
        onUsePaste={() => { setCollectOpen(false); setManual(true) }}
        onClose={() => setCollectOpen(false)}
      />
    )}
    {manual && <AddJob act={act} busy={busy} onDone={() => setManual(false)} />}
    {(() => {
      const serverReceipt = triage?.lastReceipt || null
      const activeReceipt = (serverReceipt?.at && (!lastRunReceipt?.at || serverReceipt.at >= lastRunReceipt.at))
        ? serverReceipt
        : (lastRunReceipt || serverReceipt)
      const receiptKey = activeReceipt ? (activeReceipt.at || JSON.stringify(activeReceipt.counts || {})) : ''
      if (!activeReceipt || (dismissedReceiptAt && dismissedReceiptAt === receiptKey)) return null
      return <TriageReceiptBanner receipt={activeReceipt} onDismiss={() => dismissTriageReceipt(receiptKey)} />
    })()}

    {viewMode === 'all' && !inDismissedMode && opportunities.length > 0 && (
      <LifecycleStateMachine
        counts={bucketCounts}
        activeStage={stageFilter}
        onSelect={setStageFilter}
      />
    )}

    {/* 2-Column Desktop Cockpit (single-col inside DSH where native chat lives on the left) */}
    <div className={`ca-jobs-cockpit${inSidebar ? ' is-single-col' : ''}`}>
      <div className="ca-jobs-main">
        {viewMode === 'spotlight' ? (
          <JobsSpotlightDeck
            items={displayedSpotlightItems}
            hasAlternativeSpotlight={hasAlternativeSpotlight}
            hasAnyExposures={Object.keys(exposureMap).length > 0}
            config={config}
            personalSync={state.personalSync}
            opportunitiesCount={opportunities.length}
            goalFilteredEmpty={goalLocation.hasLocationFilter && goalMatchedOpportunities.length === 0 && opportunities.length > 0}
            pendingManualCount={goalMatchedOpportunities.filter(j => !j.closedAt && j.feedback?.status !== 'dismissed' && j.provider === 'manual' && j.match?.zone === 'pending_local').length}
            triage={triage}
            activeOperations={state.activeOperations}
            busy={busy}
            purgingLegacy={purgingLegacy}
            act={act}
            onSelect={onOpenJob}
            onResume={onResume}
            onTailorJob={onTailorJob}
            onRecheckMatch={recheckSingleJob}
            onNextBatch={handleNextSpotlightBatch}
            onResetExposures={handleResetSpotlightExposures}
            onSwitchToAll={() => selectViewMode('all', { persist: true })}
            onEditGoal={openGoalEditor}
            onRunBatchTriage={requestBatchTriage}
            onPurgeLegacy={handlePurgeLegacy}
            onOpenBoards={openBoards}
            onOpenCollect={() => setCollectOpen(true)}
            onAddManual={() => setManual(true)}
            onAddToChat={(inSidebar || onStartSession) ? addJobToChat : null}
          />
        ) : (() => {
          const hasListRight = viewMode === 'all' && !inDismissedMode && ((triage?.legacyCount || 0) > 0 || dismissedOpportunities.length > 0 || pinnedOpportunities.length > 0)
          const showListBar = opportunities.length > 0 && (inDismissedMode || hasListSearch || showNewestSort || externalFilterCount > 0 || hasListRight)
          const renderJobCard = item => (
            <JobCard
              item={item}
              config={config}
              personalSync={state.personalSync}
              activeOperations={state.activeOperations}
              basisResume={triage?.basisResume || null}
              aiReason={aiFilter?.reasons?.[item.id] || ''}
              busy={busy}
              act={act}
              onSelect={onOpenJob}
              onResume={onResume}
              onTailorJob={onTailorJob}
              onRecheckMatch={recheckSingleJob}
              onAddToChat={(inSidebar || onStartSession) ? () => addJobToChat(item) : null}
            />
          )
          const renderJobList = items => {
            let previous
            return items.map(item => {
              const group = newestActive && publicationGroupKey(item.publishedAt, { now: today, timeZone: config.timezone })
              const startsGroup = group && (group.kind !== previous?.kind || group.day !== previous?.day)
              previous = group
              return (
                <React.Fragment key={item.id}>
                  {startsGroup && renderDateHeading(group, locale, t)}
                  {renderJobCard(item)}
                </React.Fragment>
              )
            })
          }
          return (
          <div className="ca-jobs-list-shell">
            <JobsCategoryFilter view={categoryView} selected={categorySelection} onChange={changeCategories} />
            {showListBar && (
              <div className="ca-jobs-list-bar">
                <div className="ca-jobs-list-bar-left">
                  {inDismissedMode && (
                    <span className="ca-dismissed-bar-pill">
                      <span>{t('jobs.dismissedBannerLabel', { count: dismissedOpportunities.length })}</span>
                      <button type="button" className="ca-text-button" onClick={() => setShowDismissed(false)}>
                        {t('jobs.backToActiveList')}
                      </button>
                    </span>
                  )}
                  {(hasListSearch || showNewestSort) && (
                    <div className="ca-jobs-search-group">
                      {hasListSearch && (
                        <label className="ca-jobs-search-field">
                          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                            <circle cx="6.75" cy="6.75" r="4.75" />
                            <path d="m10.5 10.5 3.5 3.5" strokeLinecap="round" />
                          </svg>
                          <input
                            className="ca-jobs-search"
                            type="search"
                            value={query}
                            onChange={e => setQuery(e.target.value)}
                            placeholder={t('jobs.searchPlaceholder')}
                            aria-label={t('jobs.searchAria')}
                          />
                        </label>
                      )}
                      {showNewestSort && (
                        <div
                          className="ca-jobs-order"
                          role="radiogroup"
                          aria-label={t('jobs.sortOrderAria')}
                          onKeyDown={event => handleRadioGroupKeyDown(event, sortOrder, changeSort)}
                        >
                          {['default', 'newest'].map(order => (
                            <button
                              key={order}
                              value={order}
                              type="button"
                              role="radio"
                              aria-checked={sortOrder === order}
                              tabIndex={sortOrder === order ? 0 : -1}
                              title={t(order === 'newest' ? 'jobs.sortNewestHint' : 'jobs.sortRecommendedHint')}
                              onClick={() => changeSort(order)}
                            >
                              <svg width="14" height="14" viewBox="0 0 14 14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
                                <path d="M1.5 3h11M1.5 7h7M1.5 11h3" />
                              </svg>
                              {t(order === 'newest' ? 'jobs.sortNewest' : 'jobs.sortRecommended')}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                  {companyFilter && (
                    <button type="button" className="ca-filter-chip" title={companyFilter.label} onClick={() => setCompanyFilter(null)}>
                      <span className="ca-filter-chip-text">{companyFilter.label}</span>
                      <span className="ca-filter-chip-x" aria-hidden="true">×</span>
                    </button>
                  )}
                  {keywordFilter && (
                    <button type="button" className="ca-filter-chip" title={t('jobs.keywordFilterChip', { keyword: keywordFilter })} onClick={() => setKeywordFilter('')}>
                      <span className="ca-filter-chip-text">{t('jobs.keywordFilterChip', { keyword: keywordFilter })}</span>
                      <span className="ca-filter-chip-x" aria-hidden="true">×</span>
                    </button>
                  )}
                  {aiFilter && (
                    <button type="button" className="ca-filter-chip is-ai" title={aiFilter.label} onClick={() => setAiFilter(null)}>
                      <span className="ca-inline-mark"><DeepSeekMark size={12} /><span className="ca-filter-chip-text">{aiFilter.label}</span></span>
                      <span className="ca-filter-chip-x" aria-hidden="true">×</span>
                    </button>
                  )}
                  {(externalFilterCount > 1 || (externalFilterCount > 0 && Boolean(query.trim()))) && (
                    <button type="button" className="ca-active-filters-clear" onClick={clearRefineFilters}>
                      {t('common.clearAll')}
                    </button>
                  )}
                </div>
                {hasListRight && (
                  <div className="ca-jobs-list-bar-right">
                    {!inDismissedMode && (triage?.legacyCount || 0) > 0 && (
                      <LegacyPurgeControl count={triage.legacyCount} purging={purgingLegacy} disabled={!!busy} onPurge={handlePurgeLegacy} />
                    )}
                    {!inDismissedMode && pinnedOpportunities.length > 0 && (
                      <button
                        type="button"
                        className={`ca-jobs-hide-pinned-btn${excludePinnedInAll ? ' is-active' : ''}`}
                        aria-pressed={excludePinnedInAll}
                        onClick={toggleHidePinned}
                      >
                        {excludePinnedInAll
                          ? t('jobs.hidePinnedActive', { count: pinnedOpportunities.length })
                          : t('jobs.hidePinnedBtn', { count: pinnedOpportunities.length })}
                      </button>
                    )}
                    {!inDismissedMode && dismissedOpportunities.length > 0 && (
                      <button
                        type="button"
                        className="ca-text-button"
                        onClick={() => {
                          setSortByNewest(false)
                          setShowDismissed(true)
                        }}
                      >
                        {t('jobs.showDismissedLink', { count: dismissedOpportunities.length })}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {visibleJobs.length || categoryView.unknownJobs.length ? <>
              <div className="ca-job-list" ref={listRef} data-sort={sortOrder}>
                {renderJobList(visibleJobs)}
              </div>
              {(hiddenJobCount > 0 || extraVisible > 0) && (
                <div className="ca-job-list-more">
                  {hiddenJobCount > 0 && (
                    <Button variant="outline" size="sm" onClick={() => setExtraVisible(n => n + 30)}>
                      {t('jobs.loadMoreJobs', { count: hiddenJobCount })}
                    </Button>
                  )}
                  {extraVisible > 0 && (
                    <Button variant="ghost" size="sm" onClick={() => setExtraVisible(0)}>
                      {t('jobs.collapseList')}
                    </Button>
                  )}
                </div>
              )}
              {categoryView.unknownJobs.length > 0 && <div className="ca-job-category-unknown">
                <button type="button" className="ca-text-button" aria-expanded={showUnknownCategories}
                  onClick={() => setShowUnknownCategories(value => !value)}>
                  {t(showUnknownCategories ? 'jobs.categoryUnknownHide' : 'jobs.categoryUnknownShow', { count: categoryView.unknownJobs.length })}
                </button>
                {showUnknownCategories && (
                  <div className="ca-job-list" data-sort={sortOrder}>
                    {renderJobList(visibleUnknownJobs)}
                  </div>
                )}
              </div>}
            </> : (() => {
              const scopeReasonLabel = viewMode === 'pinned'
                ? t('jobs.scopePinned', { count: pinnedOpportunities.length })
                : inDismissedMode
                  ? t('jobs.scopeDismissed', { count: dismissedOpportunities.length })
                  : ''
              const stageReasonLabel = viewMode === 'all' && !inDismissedMode && stageFilter !== 'all'
                ? (activeStageBucket?.labelKey ? t(activeStageBucket.labelKey) : activeStageBucket?.label || stageFilter)
                : ''
              const reasonParts = [
                scopeReasonLabel,
                ...JOB_CATEGORIES.filter(category => categorySelection.includes(category.id)).map(category => locale === 'en' ? category.en : category.zh),
                excludePinnedInAll ? t('jobs.hidePinnedActive', { count: pinnedOpportunities.length }) : '',
                stageReasonLabel,
                companyFilter?.label || '',
                companyFilter && goalLocation.hasLocationFilter
                  && opportunities.some(item => matchesJobFilter(item, companyFilter) && !item.closedAt && item.feedback?.status !== 'dismissed')
                  && !goalMatchedOpportunities.some(item => matchesJobFilter(item, companyFilter) && !item.closedAt && item.feedback?.status !== 'dismissed')
                  ? t('jobs.emptyLocationGoal') : '',
                keywordFilter ? t('jobs.keywordFilterChip', { keyword: keywordFilter }) : '',
                aiFilter?.label || '',
                query.trim() ? `“${query.trim()}”` : '',
              ].filter(Boolean)
              const hasRefineConstraint = Boolean(
                (viewMode === 'all' && !inDismissedMode && (stageFilter !== 'all' || excludePinnedInAll))
                || companyFilter || keywordFilter || aiFilter || query.trim() || categorySelection.length > 0,
              )
              const locationGoalEmpty = viewMode === 'all' && !inDismissedMode && goalLocation.hasLocationFilter && !hasRefineConstraint
              return (
                <div className="ca-jobs-empty">
                  <div className="ca-jobs-empty-art" aria-hidden="true">
                    <EmptySearchEmblem size={54} emptyCatalog={opportunities.length === 0} />
                  </div>
                  <p className="ca-jobs-empty-title">
                    {opportunities.length === 0
                      ? t('jobs.emptyNoJobs')
                      : (locationGoalEmpty ? t('jobs.emptyLocationGoal') : t('jobs.emptyFiltered'))}
                  </p>
                  {opportunities.length > 0 && (
                    <p className="ca-jobs-empty-sub">
                      {reasonParts.length > 0
                        ? t('jobs.emptyScopeReasons', { filters: reasonParts.join(' · ') })
                        : t('jobs.totalInLibrary', { count: opportunities.length })}
                    </p>
                  )}
                  <div className="ca-inline">
                    {opportunities.length === 0 ? <>
                      <Button variant="primary" size="sm" onClick={() => openBoards('curated')}>{t('jobs.subscribeBoardsCta')}</Button>
                      <Button variant="outline" size="sm" onClick={() => setCollectOpen(true)}>{t('jobs.collectJobs')}</Button>
                      <Button variant="outline" size="sm" onClick={() => setManual(true)}>{t('jobs.addJob')}</Button>
                    </> : <>
                      {hasRefineConstraint && (
                        <Button variant="outline" size="sm" onClick={() => {
                          clearRefineFilters()
                          if (excludePinnedInAll) setHidePinnedPref(false)
                        }}>{t('jobs.clearFilters')}</Button>
                      )}
                      {viewMode === 'all' && !inDismissedMode && goalLocation.hasLocationFilter && (
                        <Button variant={locationGoalEmpty ? 'outline' : 'ghost'} size="sm" onClick={openGoalEditor}>
                          {t('jobs.editGoalBtn')}
                        </Button>
                      )}
                      {(viewMode === 'pinned' || inDismissedMode) && (
                        <Button variant="ghost" size="sm" onClick={() => {
                          selectViewMode('all', { persist: false })
                          resetToAllActive()
                        }}>{t('jobs.resetToActiveScope')}</Button>
                      )}
                    </>}
                  </div>
                </div>
              )
            })()}
          </div>
          )
        })()}
      </div>

      {showRail && <aside className="ca-jobs-rail" aria-label={t('jobs.railAria')}>
        {/* Transparent Background Watchdog Status Bar (shown on right rail in standalone view) */}
        {!inSidebar && watchBar}

        <RecordingQueue recordings={state.recordings} opportunities={state.opportunities} config={config}
          busy={busy} act={act} onOpenJob={onOpenJob} />

        {notices.length > 0 && <Section title={t('jobs.careerReflections')}>
          <div className="ca-stream">
            {notices.map(item => <article className="ca-row" key={item.id}>
              <div className="ca-row-body">
                <h3>{item.title || t('jobs.notableChange')}</h3>
                <p>{item.text ?? item.reason ?? item.message}</p>
              </div>
              <div className="ca-row-actions">
                <Button variant="ghost" size="sm" disabled={!!busy}
                  onClick={() => act('suggestion-review', { id: item.id, decision: 'dismiss' }, t('composer.toastDismissed'))}>{t('common.gotIt')}</Button>
              </div>
            </article>)}
          </div>
        </Section>}
      </aside>}
    </div>

    {boardsTab && <BoardSubscribeSheet state={state} busy={busy} act={act} initialTab={boardsTab} onClose={() => setBoardsTab('')} onStartSession={onStartSession} />}
    {activeJob && <JobDetailSheet
      job={activeJob}
      initialSection={focusedJobSection}
      focusNotes={Boolean(focusedJob?.focusNotes)}
      inSidebar={inSidebar}
      state={state}
      busy={busy}
      act={act}
      onClose={onClearFocus}
      onResume={onResume}
      onTailorJob={onTailorJob}
      onResumeWithPrompt={onResumeWithPrompt}
      onSources={onSources}
      onStartSession={onStartSession}
    />}
  </div>
}

