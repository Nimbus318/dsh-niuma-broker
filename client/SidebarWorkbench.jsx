import React from 'react'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import CompanyAvatar from './CompanyAvatar.jsx'
import { useI18n } from './i18n.jsx'
import { isSidebarGuideAutoSeenHeld, request, SIDEBAR_ENTRY_GUIDE_KEY } from './shared.js'
import { getActiveProfileKey, subscribeProfileChange, writeProfileLocal } from './profile-storage.js'

function CmpSalaryIcon({ kind }) {
  if (kind === 'chat') {
    return (
      <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M2.75 4a1.5 1.5 0 0 1 1.5-1.5h7.5a1.5 1.5 0 0 1 1.5 1.5v5.5a1.5 1.5 0 0 1-1.5 1.5H6.6L3.65 13.4A.45.45 0 0 1 2.9 13v-2h.85a1.5 1.5 0 0 1-1-1.5V4Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
      </svg>
    )
  }
  if (kind === 'pen') {
    return (
      <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="m10.75 2.75 2.5 2.5-7.4 7.4-3.1.6.6-3.1 7.4-7.4Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
      </svg>
    )
  }
  return (
    <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M3 3 9 9M9 3 3 9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

function useInspectorSnapshot({ visible = true, explicitJobIds = null, explicitResumeId = '' }) {
  const { locale, t } = useI18n()
  const [snapshot, setSnapshot] = React.useState(null)
  const [error, setError] = React.useState('')
  const versionRef = React.useRef(0)
  const loadSeqRef = React.useRef(0)
  const inFlightRef = React.useRef(false)
  const jobIdsKey = Array.isArray(explicitJobIds) ? explicitJobIds.join(',') : ''

  const loadSnapshot = React.useCallback(async (signal = undefined) => {
    const seq = ++loadSeqRef.current
    inFlightRef.current = true
    try {
      const qs = new URLSearchParams({ view: 'snapshot', both: '1' })
      if (jobIdsKey) qs.set('jobIds', jobIdsKey)
      if (explicitResumeId) qs.set('resumeId', explicitResumeId)
      const data = await request(`inspector?${qs.toString()}`, null, signal, { locale })
      if (seq !== loadSeqRef.current) return
      versionRef.current = Number(data?.version || 0)
      setSnapshot(data)
      setError('')
    } catch (err) {
      if (seq === loadSeqRef.current && err.name !== 'AbortError') {
        setError(err.message || t('workbench.loadFailed'))
      }
    } finally {
      if (seq === loadSeqRef.current) inFlightRef.current = false
    }
  }, [jobIdsKey, explicitResumeId, locale, t])

  const loadRef = React.useRef(loadSnapshot)
  loadRef.current = loadSnapshot

  React.useEffect(() => {
    if (!visible) return undefined
    const controller = new AbortController()
    void loadSnapshot(controller.signal)

    const checkVersion = async () => {
      if (typeof document !== 'undefined' && document.hidden) return
      if (inFlightRef.current) return
      try {
        const res = await request('inspector?view=version', null, controller.signal, { locale })
        if (!inFlightRef.current && Number(res?.version || 0) !== versionRef.current) {
          void loadRef.current(controller.signal)
        }
      } catch {}
    }

    const onBump = () => { void loadRef.current(controller.signal) }
    const onVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden) void checkVersion()
    }
    if (typeof window !== 'undefined') window.addEventListener('niuma:inspector-bump', onBump)
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
    const timer = window.setInterval(checkVersion, 5000)
    return () => {
      window.clearInterval(timer)
      if (typeof window !== 'undefined') window.removeEventListener('niuma:inspector-bump', onBump)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
      controller.abort()
    }
  }, [visible, loadSnapshot, locale])

  const postAction = React.useCallback(async payload => {
    try {
      const res = await request('inspector-action', payload, undefined, { locale })
      await loadRef.current()
      return res?.result
    } catch (err) {
      setError(err?.message || t('workbench.loadFailed'))
      await loadRef.current().catch(() => {})
      throw err
    }
  }, [locale, t])

  return { snapshot, error, postAction, reload: loadSnapshot }
}

function readJobsCompareState(snapshot) {
  const jobsState = snapshot?.jobs || {}
  const compareItems = Array.isArray(jobsState.items) && jobsState.activeFilter === 'compare' ? jobsState.items : []
  const watchouts = Array.isArray(jobsState.watchouts) ? jobsState.watchouts : []
  const hasBanner = Boolean(jobsState.verdict || watchouts.length > 0 || compareItems.length >= 2)
  return { jobsState, compareItems, watchouts, hasBanner }
}

function InspectorBridgeStrip({
  activeTab,
  compareState,
  error,
  onFocusJob,
  onQuoteJob,
  onSendPrompt,
  postAction,
  onClearCompare,
}) {
  const { t } = useI18n()
  const { jobsState, compareItems, watchouts, hasBanner: hasCompareBanner } = compareState
  const [collapsed, setCollapsed] = React.useState(false)
  const [watchOpen, setWatchOpen] = React.useState(false)
  const [expandedQuotesByJob, setExpandedQuotesByJob] = React.useState({})
  const [quotedKey, setQuotedKey] = React.useState('')
  const [flashedJobId, setFlashedJobId] = React.useState('')
  const [editingSalaryJobId, setEditingSalaryJobId] = React.useState('')
  const [salaryDraft, setSalaryDraft] = React.useState('')
  const [savingSalaryJobId, setSavingSalaryJobId] = React.useState('')
  const quoteTimerRef = React.useRef(null)
  const flashTimerRef = React.useRef(null)
  const cardRef = React.useRef(null)
  React.useEffect(() => () => {
    if (quoteTimerRef.current) window.clearTimeout(quoteTimerRef.current)
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current)
  }, [])

  React.useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const onReveal = () => {
      setCollapsed(false)
      window.requestAnimationFrame(() => {
        cardRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
      })
    }
    window.addEventListener('niuma:reveal-compare', onReveal)
    return () => window.removeEventListener('niuma:reveal-compare', onReveal)
  }, [])

  React.useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const onFlash = event => {
      const id = String(event?.detail?.jobId || '').trim()
      if (!id) return
      setFlashedJobId(id)
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current)
      flashTimerRef.current = window.setTimeout(() => setFlashedJobId(''), 600)
    }
    window.addEventListener('niuma:job-note-flash', onFlash)
    return () => window.removeEventListener('niuma:job-note-flash', onFlash)
  }, [])

  const openSalaryEdit = (jobId, initialText = '') => {
    setEditingSalaryJobId(jobId)
    setSalaryDraft(initialText)
  }

  const saveSalaryEdit = async jobId => {
    if (!postAction || savingSalaryJobId === jobId) return
    const cleaned = String(salaryDraft || '').trim()
    setSavingSalaryJobId(jobId)
    try {
      await postAction({ type: 'update-job-note', jobId, slot: 'comp', text: cleaned, clear: !cleaned })
      setEditingSalaryJobId('')
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('niuma:workspace-reload', { detail: {} }))
    } catch {
      // Error surfaced via hook
    } finally {
      setSavingSalaryJobId('')
    }
  }

  const handleSuggestion = async (jobId, mode, pending = null) => {
    if (!postAction) return
    try {
      await postAction({
        type: mode === 'accept' ? 'accept-job-note-suggestion' : 'dismiss-job-note-suggestion',
        jobId,
        slot: 'comp',
        ...(pending?.at ? { expectedAt: pending.at } : {}),
        ...(pending?.text ? { expectedText: pending.text } : {}),
      })
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('niuma:workspace-reload', { detail: {} }))
    } catch {}
  }

  const compareKey = JSON.stringify([jobsState.criteria || '', jobsState.verdict || '', watchouts, compareItems.map(j => j.id)])
  React.useEffect(() => {
    setCollapsed(false)
    setWatchOpen(false)
    setExpandedQuotesByJob({})
    setEditingSalaryJobId('')
  }, [compareKey])

  const triggerQuote = (job, quote) => {
    onQuoteJob?.(job, quote.text)
    const key = `${job.id}:${quote.id}`
    setQuotedKey(key)
    if (quoteTimerRef.current) window.clearTimeout(quoteTimerRef.current)
    quoteTimerRef.current = window.setTimeout(() => setQuotedKey(''), 1500)
  }

  if (activeTab === 'jobs' && hasCompareBanner) {
    const headingText = compareItems.length > 0
      ? t('workbench.compareHeaderCount', { count: compareItems.length })
      : t('workbench.jobsHeading')
    const verdictSnippet = String(jobsState.verdict || '').replace(/\s+/gu, ' ').trim()
    return (
      <section ref={cardRef} className={`ca-sb-bridge-card${collapsed ? ' is-collapsed' : ''}`}>
        <div className="ca-sb-bridge-head">
          <div className="ca-sb-bridge-title">
            <strong>{headingText}</strong>
            {collapsed && verdictSnippet && (
              <span className="ca-sb-cmp-collapsed-snippet">{verdictSnippet}</span>
            )}
          </div>
          <div className="ca-sb-bridge-actions">
            <button
              type="button"
              className="ca-sb-icon-btn"
              aria-expanded={!collapsed}
              aria-label={collapsed ? t('common.expand') : t('common.collapse')}
              title={collapsed ? t('common.expand') : t('common.collapse')}
              onClick={() => setCollapsed(v => !v)}
            >
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d={collapsed ? 'M4.5 9.8 8 6.2l3.5 3.6' : 'M4.5 6.2 8 9.8l3.5-3.6'} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <button
              type="button"
              className="ca-sb-icon-btn"
              aria-label={t('common.close')}
              title={t('common.close')}
              onClick={onClearCompare}
            >
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M4.2 4.2 11.8 11.8M11.8 4.2 4.2 11.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </div>
        {!collapsed && <>
          {jobsState.criteria && (
            <div className="ca-sb-cmp-criteria" title={jobsState.criteria}>
              {t('workbench.criteriaMetaPrefix')}{jobsState.criteria}
            </div>
          )}
          {jobsState.verdict && <p className="ca-sb-bridge-summary is-verdict">{jobsState.verdict}</p>}
          {compareItems.length > 0 && (() => {
            const anyHasNotes = compareItems.some(j => (j.noteSlots || []).some(s => s.slot !== 'comp' && s.text))
            return (
              <div className="ca-sb-cmp-grid" data-cols={Math.min(3, compareItems.length)} data-has-notes={anyHasNotes ? '1' : undefined}>
                {compareItems.map(job => {
                  const company = job.company || job.id
                  const fit = job.aiRow?.fit || job.matchTierLabel || ''
                  const comp = job.comp || {}
                  const annualCash = comp.mine ? comp.mineCash : (comp.status === 'unknown' ? '' : comp.jdCash)
                  const nonCompNotes = (job.noteSlots || []).filter(s => s.slot !== 'comp' && s.text)
                  const highlight = job.aiRow?.highlight || job.matchReason || ''
                  const gap = job.aiRow?.gap || job.matchCaution || ''
                  const allQuotes = Array.isArray(job.quotes) ? job.quotes.filter(q => q?.text) : []
                  const showAllQuotes = Boolean(expandedQuotesByJob[job.id])
                  const visibleQuotes = showAllQuotes ? allQuotes.slice(0, 3) : allQuotes.slice(0, 1)
                  const extraQuoteCount = Math.max(0, Math.min(3, allQuotes.length) - 1)
                  return (
                    <div key={job.id} className="ca-sb-cmp-item">
                      <button type="button" className="ca-sb-cmp-job-btn" onClick={() => onFocusJob(job.id)}>
                        <span className="ca-sb-cmp-company">
                          <CompanyAvatar company={company} url={job.url} size={16} />
                          <span className="ca-sb-cmp-company-name">{[company, job.location].filter(Boolean).join(' · ')}</span>
                          {fit && <Tag tone="neutral">{fit}</Tag>}
                          <svg className="ca-sb-cmp-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                            <path d="M4.5 2.75 7.75 6 4.5 9.25" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        </span>
                        <span className="ca-sb-cmp-job-title">{job.title || job.id}</span>
                      </button>

                      <div className={`ca-sb-cmp-salary${flashedJobId === job.id ? ' is-note-flash' : ''}`}>
                        {editingSalaryJobId === job.id ? (
                          <div className="ca-sb-cmp-salary-edit-block">
                            <span className="ca-sb-cmp-row-label">{t('jobNotes.slot.comp')}</span>
                            <div className="ca-sb-cmp-salary-edit">
                              <input
                                type="text"
                                className="ca-sb-cmp-salary-input"
                                maxLength={60}
                                autoFocus
                                value={salaryDraft}
                                placeholder={t('jobNotes.placeholder.comp')}
                                onChange={e => setSalaryDraft(e.target.value)}
                                onKeyDown={e => {
                                  if (e.key === 'Enter') { e.preventDefault(); void saveSalaryEdit(job.id) }
                                  if (e.key === 'Escape') { e.preventDefault(); setEditingSalaryJobId('') }
                                }}
                              />
                              <button type="button" className="ca-sb-cmp-mini-btn is-primary" disabled={savingSalaryJobId === job.id} onClick={() => void saveSalaryEdit(job.id)}>
                                {t('common.save')}
                              </button>
                              <button type="button" className="ca-sb-cmp-mini-btn is-icon" aria-label={t('common.cancel')} onClick={() => setEditingSalaryJobId('')}>
                                <CmpSalaryIcon kind="close" />
                              </button>
                            </div>
                          </div>
                        ) : !comp.mine && !comp.jd && comp.status !== 'unknown' ? (
                          <div className="ca-sb-cmp-salary-unknown-row">
                            <span className="ca-sb-cmp-salary-unknown-left">
                              <span className="ca-sb-cmp-row-label">{t('jobNotes.slot.comp')}</span>
                              <span className="ca-sb-cmp-salary-unknown-text">{t('jobNotes.unknownShort')}</span>
                            </span>
                            <div className="ca-sb-cmp-salary-unknown-actions">
                              <button
                                type="button"
                                className="ca-sb-cmp-salary-ask-btn"
                                onClick={() => onSendPrompt?.({ job, prompt: t('jobNotes.chatSalaryDraft', { company }) })}
                              >
                                <CmpSalaryIcon kind="chat" />
                                <span>{t('jobNotes.chatFillShort')}</span>
                              </button>
                              <button
                                type="button"
                                className="ca-sb-cmp-salary-pen-btn"
                                aria-label={t('jobNotes.editSalaryAria')}
                                title={t('jobNotes.clickToEdit')}
                                onClick={() => openSalaryEdit(job.id, '')}
                              >
                                <CmpSalaryIcon kind="pen" />
                                <span>{t('jobNotes.manualFillShort')}</span>
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="ca-sb-cmp-salary-body">
                            <div className="ca-sb-cmp-salary-top">
                              <span className="ca-sb-cmp-row-label">{t('jobNotes.slot.comp')}</span>
                              {comp.mine ? (
                                <button
                                  type="button"
                                  className={`ca-sb-cmp-salary-btn${comp.rumor ? ' is-rumor' : ''}`}
                                  title={t('jobNotes.clickToEdit')}
                                  onClick={() => openSalaryEdit(job.id, comp.mine)}
                                >
                                  <span>{comp.mine}</span>
                                  <span className="ca-sb-cmp-salary-src">
                                    {comp.mineSource === 'manual' ? t('jobNotes.sourceManualTag') : t('jobNotes.sourceChatTag')}
                                  </span>
                                </button>
                              ) : comp.jd ? (
                                <button
                                  type="button"
                                  className="ca-sb-cmp-salary-btn"
                                  title={t('jobNotes.clickToEdit')}
                                  onClick={() => openSalaryEdit(job.id, '')}
                                >
                                  <span>{t('jobNotes.jdPrefix')}{comp.jd}</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="ca-sb-cmp-salary-btn is-muted"
                                  title={t('jobNotes.clickToEdit')}
                                  onClick={() => openSalaryEdit(job.id, '')}
                                >
                                  <span>{t('jobNotes.unknownStatus')}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                className="ca-sb-cmp-salary-edit-icon"
                                aria-label={t('jobNotes.editSalaryAria')}
                                title={t('jobNotes.clickToEdit')}
                                onClick={() => openSalaryEdit(job.id, comp.mine || '')}
                              >
                                <CmpSalaryIcon kind="pen" />
                              </button>
                            </div>
                            {annualCash && (
                              <span className="ca-sb-cmp-salary-cash">
                                <span>≈ {annualCash}</span>
                                <span className="ca-tip-anchor">
                                  <button type="button" className="ca-sb-cmp-cash-info" aria-label={t('jobNotes.cashFormulaNote')}>ⓘ</button>
                                  <span className="ca-tip-pop" role="tooltip">{t('jobNotes.cashFormulaNote')}</span>
                                </span>
                              </span>
                            )}
                            {comp.pendingSuggestion && (
                              <div className="ca-sb-cmp-salary-suggest">
                                <span className="ca-sb-cmp-suggest-dot" aria-hidden="true" />
                                <span className="ca-sb-cmp-suggest-copy">
                                  <span>{t('jobNotes.pendingPrefix')} </span>
                                  <strong>{comp.pendingSuggestion.text}</strong>
                                </span>
                                <button type="button" className="ca-sb-cmp-mini-btn is-primary" onClick={() => void handleSuggestion(job.id, 'accept', comp.pendingSuggestion)}>
                                  {t('jobNotes.replaceAction')}
                                </button>
                                <button type="button" className="ca-sb-cmp-mini-btn is-icon" aria-label={t('common.dismiss')} onClick={() => void handleSuggestion(job.id, 'dismiss', comp.pendingSuggestion)}>
                                  <CmpSalaryIcon kind="close" />
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                        {!comp.mine && !comp.jd && comp.status !== 'unknown' && editingSalaryJobId !== job.id && comp.pendingSuggestion && (
                          <div className="ca-sb-cmp-salary-suggest">
                            <span className="ca-sb-cmp-suggest-dot" aria-hidden="true" />
                            <span className="ca-sb-cmp-suggest-copy">
                              <span>{t('jobNotes.pendingPrefix')} </span>
                              <strong>{comp.pendingSuggestion.text}</strong>
                            </span>
                            <button type="button" className="ca-sb-cmp-mini-btn is-primary" onClick={() => void handleSuggestion(job.id, 'accept', comp.pendingSuggestion)}>
                              {t('jobNotes.replaceAction')}
                            </button>
                            <button type="button" className="ca-sb-cmp-mini-btn is-icon" aria-label={t('common.dismiss')} onClick={() => void handleSuggestion(job.id, 'dismiss', comp.pendingSuggestion)}>
                              <CmpSalaryIcon kind="close" />
                            </button>
                          </div>
                        )}
                      </div>

                      {anyHasNotes && (
                        nonCompNotes.length > 0 ? (
                          <div className={`ca-sb-cmp-notes${flashedJobId === job.id ? ' is-note-flash' : ''}`}>
                            {nonCompNotes.slice(0, 3).map((s, idx) => (
                              <span key={s.slot} className={`ca-sb-cmp-note-item${s.rumor ? ' is-rumor' : ''}`}>
                                {idx > 0 ? ' · ' : ''}{s.text}
                              </span>
                            ))}
                          </div>
                        ) : <span className="ca-sb-cmp-notes is-empty">—</span>
                      )}
                    {highlight ? (
                      <div className="ca-sb-cmp-point" data-kind="pro">
                        <svg className="ca-sb-cmp-pt-icon" width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                          <path d="M2.5 6.2 5 8.7 9.5 3.5" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                        <span>{highlight}</span>
                      </div>
                    ) : <span className="ca-sb-cmp-slot-empty" aria-hidden="true" />}
                    {gap ? (
                      <div className="ca-sb-cmp-point" data-kind="con">
                        <svg className="ca-sb-cmp-pt-icon" width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                          <circle cx="6" cy="6" r="4.5" stroke="currentColor" strokeWidth="1.3" />
                          <path d="M6 4v2.4M6 8.3h.01" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
                        </svg>
                        <span>{gap}</span>
                      </div>
                    ) : <span className="ca-sb-cmp-slot-empty" aria-hidden="true" />}
                    {allQuotes.length > 0 ? (
                      <div className="ca-sb-cmp-quotes">
                        {visibleQuotes.map(q => {
                          const key = `${job.id}:${q.id}`
                          const isQuoted = quotedKey === key
                          const cleanQuote = String(q.text || '').replace(/^[、,，.。;；:：\s]+/u, '')
                          return (
                            <button
                              key={q.id}
                              type="button"
                              className={`ca-sb-cmp-quote${isQuoted ? ' is-done' : ''}`}
                              onClick={() => triggerQuote(job, q)}
                              title={t('workbench.askQuoteBtn')}
                            >
                              <span className="ca-sb-cmp-quote-text">{cleanQuote}</span>
                              <span className="ca-sb-cmp-quote-cta">
                                {isQuoted ? `${t('workbench.addedToChatShort')} ✓` : `${t('workbench.askQuoteShort')} ↗`}
                              </span>
                            </button>
                          )
                        })}
                        {extraQuoteCount > 0 && (
                          <button
                            type="button"
                            className="ca-sb-cmp-more-btn"
                            aria-expanded={showAllQuotes}
                            onClick={() => setExpandedQuotesByJob(cur => ({ ...cur, [job.id]: !cur[job.id] }))}
                          >
                            {showAllQuotes ? t('common.collapse') : t('workbench.moreQuotesToggle', { count: extraQuoteCount })}
                          </button>
                        )}
                      </div>
                    ) : <span className="ca-sb-cmp-slot-empty" aria-hidden="true" />}
                  </div>
                )
              })}
            </div>
            )
          })()}
          {watchouts.length > 0 && (
            <div className="ca-sb-cmp-disclosure">
              <button
                type="button"
                className="ca-sb-disclosure-btn"
                aria-expanded={watchOpen}
                onClick={() => setWatchOpen(v => !v)}
              >
                <i className="ca-sb-strip-dot is-warn" aria-hidden="true" />
                <span>{t('workbench.watchoutsToggle', { count: watchouts.length })}</span>
                <svg className="ca-sb-disclosure-chevron" width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                  <path d={watchOpen ? 'M3 7.5 6 4.5l3 3' : 'M4.5 2.75 7.75 6 4.5 9.25'} stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
              {watchOpen && (
                <ul className="ca-sb-cmp-watch-list">
                  {watchouts.map((w, idx) => <li key={idx}>{w}</li>)}
                </ul>
              )}
            </div>
          )}
        </>}
      </section>
    )
  }

  if (error) {
    return (
      <div className="ca-sb-bridge-strip is-err">
        <span className="ca-sb-strip-copy">
          <i className="ca-sb-strip-dot is-err" aria-hidden="true" />
          <span>{error}</span>
        </span>
      </div>
    )
  }
  return null
}

export function SidebarWorkbench({
  visible = true,
  navState = null,
  renderFullPanel,
  onSendPrompt,
  onQuoteJob,
}) {
  const [activeTab, setActiveTab] = React.useState(navState?.tab === 'jobs' || navState?.tab === 'insights' ? navState.tab : 'resume')
  const [explicitJobIds, setExplicitJobIds] = React.useState(() => (Array.isArray(navState?.jobIds) ? navState.jobIds : null))
  const [explicitResumeId, setExplicitResumeId] = React.useState(() => String(navState?.resumeId || ''))
  const [selectedEditIds, setSelectedEditIds] = React.useState([])
  const [editorDirty, setEditorDirty] = React.useState(false)
  const editorDirtyRef = React.useRef(false)
  const [busy, setBusy] = React.useState(false)
  const [localNav, setLocalNav] = React.useState(navState)

  React.useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const onDirty = event => {
      const nextDirty = Boolean(event?.detail?.dirty)
      editorDirtyRef.current = nextDirty
      setEditorDirty(nextDirty)
    }
    const onActiveResume = event => {
      const nextId = String(event?.detail?.resumeId || '').trim()
      if (nextId) setExplicitResumeId(nextId)
    }
    window.addEventListener('niuma:resume-dirty', onDirty)
    window.addEventListener('niuma:active-resume-changed', onActiveResume)
    return () => {
      window.removeEventListener('niuma:resume-dirty', onDirty)
      window.removeEventListener('niuma:active-resume-changed', onActiveResume)
    }
  }, [])

  React.useEffect(() => {
    if (!navState) return
    setLocalNav(navState)
    if (navState.tab === 'jobs' || navState.tab === 'resume' || navState.tab === 'insights') {
      setActiveTab(navState.tab)
    }
    if (Array.isArray(navState.jobIds)) {
      setExplicitJobIds(navState.jobIds)
    } else if (navState.resetSelection) {
      setExplicitJobIds(null)
    }
    if (navState.resumeId) setExplicitResumeId(navState.resumeId)
    else if (navState.resetSelection) setExplicitResumeId('')
  }, [navState?.seq, navState?.tab])

  const { snapshot, error, postAction, reload } = useInspectorSnapshot({
    visible,
    explicitJobIds,
    explicitResumeId,
  })

  React.useEffect(() => {
    if (!visible) return undefined
    const markSeen = (pk = getActiveProfileKey()) => {
      if (pk && !isSidebarGuideAutoSeenHeld()) writeProfileLocal(SIDEBAR_ENTRY_GUIDE_KEY, '1', { profileKey: pk })
    }
    markSeen()
    return subscribeProfileChange(detail => markSeen(detail?.profileKey || getActiveProfileKey()))
  }, [visible])

  React.useEffect(() => {
    const items = snapshot?.pendingProposal?.items
    setSelectedEditIds(Array.isArray(items) ? items.filter(i => i.checked !== false).map(i => i.id) : [])
  }, [snapshot?.pendingProposal?.id])

  const cancelEditorAutosave = (clearDraft = false, clearLocalUndo = false, targetResumeId = '') => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('niuma:cancel-resume-autosave', { detail: { clearDraft, clearLocalUndo, targetResumeId } }))
    }
  }

  const notifyWorkspaceReload = (resumeId = '') => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('niuma:workspace-reload', { detail: { resumeId } }))
    }
  }

  const runProposalMutation = async (payload, targetId) => {
    setBusy(true)
    cancelEditorAutosave(false, false, targetId)
    try {
      const result = await postAction(payload)
      cancelEditorAutosave(true, true, targetId)
      const nextResumeId = String(result?.resumeId || targetId || '').trim()
      if (nextResumeId) setExplicitResumeId(nextResumeId)
      notifyWorkspaceReload(nextResumeId)
    } catch {
      // Error state and snapshot refresh are handled inside postAction
    } finally {
      setBusy(false)
    }
  }

  const handleApplyProposal = () => {
    if (!snapshot?.resume || busy || editorDirtyRef.current) return undefined
    return runProposalMutation({
      type: 'apply-proposal',
      selectedIds: selectedEditIds,
      proposalId: snapshot?.pendingProposal?.id || '',
      baseHash: snapshot.resume.baseHash || '',
    }, snapshot.resume.id)
  }

  const handleDismissProposal = async () => {
    if (busy) return
    setBusy(true)
    try {
      await postAction({ type: 'dismiss-proposal', proposalId: snapshot?.pendingProposal?.id || '' })
    } catch {
      // Handled inside postAction
    } finally {
      setBusy(false)
    }
  }

  const handleUndoApply = () => {
    if (!snapshot?.resume || busy || editorDirtyRef.current) return undefined
    const undoResumeId = snapshot.lastUndo?.resumeId || ''
    if (undoResumeId && undoResumeId !== snapshot.resume.id) return undefined
    const targetId = undoResumeId || snapshot.resume.id
    return runProposalMutation({ type: 'undo-resume', resumeId: targetId }, targetId)
  }

  const bumpLocalNav = patch => {
    setLocalNav(prev => ({
      seq: (prev?.seq || 0) + 1000,
      tab: patch.tab || activeTab,
      jobIds: patch.jobIds ?? null,
      resumeId: patch.resumeId ?? '',
      resetSelection: Boolean(patch.resetSelection),
      focusNotes: Boolean(patch.focusNotes),
    }))
  }

  const compareState = readJobsCompareState(snapshot)
  const hasInspectorBanner = Boolean(error) || (activeTab === 'jobs' && compareState.hasBanner)

  const inspectorBanner = hasInspectorBanner ? (
    <InspectorBridgeStrip
      activeTab={activeTab}
      compareState={compareState}
      error={error}
      onFocusJob={jobId => bumpLocalNav({ tab: 'jobs', jobIds: [jobId] })}
      onQuoteJob={(job, quoteText) => onQuoteJob?.(job, quoteText)}
      onSendPrompt={onSendPrompt}
      postAction={postAction}
      onClearCompare={() => {
        setExplicitJobIds(null)
        void postAction({ type: 'clear-compare' }).catch(() => {})
        bumpLocalNav({ tab: 'jobs', resetSelection: true })
        void reload()
      }}
    />
  ) : null

  const resumeProposalBridge = (snapshot?.pendingProposal?.items?.length || snapshot?.lastUndo) ? {
    proposal: snapshot?.pendingProposal?.items?.length ? snapshot.pendingProposal : null,
    lastUndo: snapshot?.lastUndo || null,
    selectedEditIds,
    busy,
    editorDirty,
    onToggleEdit: id => setSelectedEditIds(cur => (cur.includes(id) ? cur.filter(x => x !== id) : [...cur, id])),
    onToggleAll: () => {
      const items = snapshot?.pendingProposal?.items || []
      setSelectedEditIds(cur => (cur.length === items.length ? [] : items.map(it => it.id)))
    },
    onApplyProposal: () => void handleApplyProposal(),
    onDismissProposal: () => void handleDismissProposal(),
    onUndoApply: () => void handleUndoApply(),
  } : null

  return (
    <div className="ca-sb-workbench-frame">
      {renderFullPanel?.({
        inSidebar: true,
        navState: localNav,
        onTabChange: next => setActiveTab(next),
        onStartSession: prompt => onSendPrompt?.(prompt),
        inspectorBanner,
        resumeProposalBridge,
      })}
    </div>
  )
}
