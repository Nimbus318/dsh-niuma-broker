import React from 'react'
import { Button, Switch, Tag, useDismissOnOutsidePointer, useModalLayer } from '@deepseek-ai/dsh-client-ui-primitives'
import { AiThinkingBubble, AiTraceCard, TRACE_STEPS, useTrackedOperation } from './AiActivity.jsx'
import { resolveDefaultModelRoute, useModels } from './model-route.js'
import { CopyButton } from './Motion.jsx'
import { DeepSeekMark } from './Emblems.jsx'
import { buildAutoIntelTogglePatch } from '../src/automation-toggles.mjs'
import { useI18n } from './i18n.jsx'
import { annotateJd, buildDiligencePrompt, buildStudyPrompt, buildUserJdSignals, mergeJdRiskItems } from '../src/jd-highlight.mjs'

export const AUTO_INTEL_ATTEMPTED = new Set()

export function AnnotatedJd({ job, state, tailoredResumes, busy, act, dismiss, inSidebar = false, onStartSession, onQuoteJd = null, onSources = null }) {
  const { t, locale } = useI18n()
  const catalog = useModels()
  // Editorial highlight filter: 'all' | 'match' | 'learn' | 'risk' | 'off'
  const [hlFilter, setHlFilter] = React.useState('all')
  // Single-focus on-demand inspector lens: '' | 'learn' | 'risk' | 'diligence'
  const [activeLens, setActiveLens] = React.useState('')
  const [pinnedTerm, setPinnedTerm] = React.useState('')
  const [pinPulse, setPinPulse] = React.useState(0)
  const [activeProbeTerm, setActiveProbeTerm] = React.useState('')
  const [selectionQuote, setSelectionQuote] = React.useState(null)
  const onQuoteJdRef = React.useRef(onQuoteJd)
  onQuoteJdRef.current = onQuoteJd
  const intelOp = useTrackedOperation(act, {
    scopeKey: job?.id ? `job-intel:${job.id}` : '',
    nonBlocking: true,
    serverOps: state.activeOperations,
  })
  const probeOp = useTrackedOperation(act, {
    scopeKey: job?.id ? `jd-probe:${job.id}` : '',
    nonBlocking: true,
    serverOps: state.activeOperations,
  })
  const probing = probeOp.running
  const bodyRef = React.useRef(null)
  const inspectorRef = React.useRef(null)

  const model = state.config?.model || resolveDefaultModelRoute(catalog.rows)

  React.useEffect(() => {
    setHlFilter('all')
    setActiveLens('')
    setPinnedTerm('')
    setActiveProbeTerm('')
    setSelectionQuote(null)
  }, [job?.id])

  React.useEffect(() => {
    const dom = bodyRef.current
    if (!dom || typeof document === 'undefined' || typeof window === 'undefined') return undefined
    const syncSelectionQuote = () => {
      if (typeof onQuoteJdRef.current !== 'function') {
        setSelectionQuote(null)
        return
      }
      const sel = window.getSelection?.()
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setSelectionQuote(null)
        return
      }
      if (!dom.contains(sel.anchorNode) || !dom.contains(sel.focusNode)) {
        setSelectionQuote(null)
        return
      }
      const raw = String(sel.toString() || '').replace(/\s+/gu, ' ').trim()
      if (raw.length < 2) {
        setSelectionQuote(null)
        return
      }
      const range = sel.getRangeAt(0)
      const rect = range.getBoundingClientRect()
      const host = dom.getBoundingClientRect()
      if (!rect || !host || (!rect.width && !rect.height)) {
        setSelectionQuote(null)
        return
      }
      const x = Math.max(64, Math.min(Math.max(64, host.width - 64), (rect.left - host.left) + rect.width / 2))
      const relTop = rect.top - host.top
      const y = relTop < 42 ? Math.max(6, (rect.bottom - host.top) + 6) : Math.max(6, relTop - 36)
      setSelectionQuote({ text: raw.slice(0, 600), left: x, top: y })
    }
    const scheduleSync = () => window.requestAnimationFrame(syncSelectionQuote)
    const onSelectionChange = () => {
      const sel = window.getSelection?.()
      if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !dom.contains(sel.anchorNode) || !dom.contains(sel.focusNode)) {
        setSelectionQuote(null)
      }
    }
    const onPointerDown = event => {
      if (event.target instanceof Element && event.target.closest?.('.ca-jd-quote-pill')) return
      setSelectionQuote(null)
    }
    dom.addEventListener('mouseup', scheduleSync)
    dom.addEventListener('keyup', scheduleSync)
    dom.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('selectionchange', onSelectionChange)
    return () => {
      dom.removeEventListener('mouseup', scheduleSync)
      dom.removeEventListener('keyup', scheduleSync)
      dom.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('selectionchange', onSelectionChange)
    }
  }, [job?.id, job?.jd])

  const autoIntelEnabled = state.config?.autoJobIntel === true
    && state.config?.sendToModel === true
    && state.mode !== 'off'

  // Auto-silent private broker brief on open: runs 100% async in background without locking any UI button.
  React.useEffect(() => {
    const id = job?.id
    if (!autoIntelEnabled) return
    if (!id || job.intel || job.closedAt || job.jdPreview || !job.jd || String(job.jd).trim().length < 40) return
    if (!model || intelOp.running || AUTO_INTEL_ATTEMPTED.has(id)) return
    const timer = window.setTimeout(() => {
      if (AUTO_INTEL_ATTEMPTED.has(id)) return
      AUTO_INTEL_ATTEMPTED.add(id)
      void intelOp.run('job-intel', { id, auto: true }, {
        kind: 'job-intel',
        label: `${job.company || ''} · ${job.title || ''}`.replace(/^\s*·\s*/, ''),
      })
    }, 280)
    return () => window.clearTimeout(timer)
  }, [autoIntelEnabled, job?.id, job?.intel, job?.closedAt, job?.jd, model, intelOp.running, intelOp.run])

  const tailoredGaps = React.useMemo(
    () => tailoredResumes.map(r => r.gaps || '').filter(Boolean).join('\n'),
    [tailoredResumes],
  )
  const annotated = React.useMemo(() => {
    const signals = buildUserJdSignals({
      resumes: state.resumes,
      evidence: state.evidence,
      reflections: state.reflections,
      config: state.config,
      job,
      tailoredGaps,
      locale,
    })
    return annotateJd(job.jd, signals)
  }, [state.resumes, state.evidence, state.reflections, state.config, job, tailoredGaps, locale])

  const { matched, focused, learn = [], gaps, risks } = annotated.summary
  const learnItems = React.useMemo(() => {
    const base = Array.isArray(learn) ? learn : []
    const matchedKeys = new Set(
      [...matched, ...focused]
        .map(item => String(item?.term || '').toLowerCase())
        .filter(Boolean),
    )
    const seen = new Set(base.map(item => String(item?.term || '').toLowerCase()).filter(Boolean))
    const savedExtra = []
    for (const p of Array.isArray(job.probes) ? job.probes : []) {
      const term = String(p?.term || '').trim()
      if (!term) continue
      const key = term.toLowerCase()
      if (matchedKeys.has(key) || seen.has(key)) continue
      seen.add(key)
      savedExtra.push({ term, isBonus: Boolean(p.isBonus), reason: '' })
    }
    return savedExtra.length > 0 ? [...base, ...savedExtra] : base
  }, [learn, matched, focused, job.probes])
  const matchCount = matched.length + focused.length
  const learnCount = learnItems.length + gaps.length
  const riskCount = risks.length
  const hasAny = matchCount + learnCount + riskCount > 0

  const probesByKey = React.useMemo(() => {
    const map = new Map()
    for (const p of Array.isArray(job.probes) ? job.probes : []) {
      if (p?.term) map.set(p.term.toLowerCase(), p)
    }
    return map
  }, [job.probes])

  const activeProbe = activeProbeTerm ? probesByKey.get(activeProbeTerm.toLowerCase()) ?? null : null
  const activeLearnItem = activeProbeTerm
    ? learnItems.find(l => l.term.toLowerCase() === activeProbeTerm.toLowerCase())
    : null

  const activeStudyPrompt = React.useMemo(() => (
    activeProbeTerm ? buildStudyPrompt({
      job, term: activeProbeTerm, isBonus: Boolean(activeProbe?.isBonus || activeLearnItem?.isBonus), matched, locale,
    }) : ''
  ), [job, activeProbeTerm, activeProbe, activeLearnItem?.isBonus, matched, locale])

  const intel = job.intel ?? null
  const [intelPrefOpen, setIntelPrefOpen] = React.useState(false)
  const intelPrefRef = React.useRef(null)
  const intelPrefDialogRef = React.useRef(null)
  const closeIntelPref = React.useCallback(() => setIntelPrefOpen(false), [])

  useDismissOnOutsidePointer(intelPrefRef, intelPrefOpen, setIntelPrefOpen)
  useModalLayer(intelPrefDialogRef, intelPrefOpen, closeIntelPref)
  const riskItems = React.useMemo(
    () => mergeJdRiskItems(intel?.riskNotes, risks),
    [intel?.riskNotes, risks],
  )

  const diligencePrompt = React.useMemo(
    () => buildDiligencePrompt({ job, risks: riskItems, matched, diligence: intel?.diligence ?? [], locale }),
    [job, riskItems, matched, intel?.diligence, locale],
  )

  const launchDshSession = prompt => {
    if (!prompt) return
    if (!inSidebar) dismiss?.()
    onStartSession?.(prompt)
  }

  const toggleLens = lens => {
    setActiveLens(cur => {
      if (cur === lens) return ''
      return lens
    })
  }

  const closeInspector = () => {
    setActiveLens('')
    setActiveProbeTerm('')
    setPinnedTerm('')
  }

  // Explicitly scroll to & spotlight a term inside the JD body (NEVER hijacks viewport when opening a probe card!)
  const focusTermInJd = term => {
    const key = term.toLowerCase()
    if (hlFilter === 'off') setHlFilter('all')
    setPinnedTerm(key)
    setPinPulse(v => v + 1)
    window.requestAnimationFrame(() => {
      const target = bodyRef.current?.querySelector(`[data-jd-term="${CSS.escape(key)}"]`)
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
  }

  const openProbe = async (term, isBonus = false, { scrollToInspector = false } = {}) => {
    const clean = String(term || '').trim()
    if (!clean) return
    setActiveLens('learn')
    setActiveProbeTerm(clean)
    setPinnedTerm(clean.toLowerCase())
    if (scrollToInspector) {
      window.requestAnimationFrame(() => {
        inspectorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      })
    }
    if (probesByKey.has(clean.toLowerCase()) || probing) return
    await probeOp.run('jd-probe', { id: job.id, term: clean, isBonus }, { kind: 'jd-probe', label: clean })
  }

  // Collapse 5 internal categories into 3 calm editorial tones: match | learn | risk
  const visualBucketOf = kind => {
    if (kind === 'match' || kind === 'focus') return 'match'
    if (kind === 'learn' || kind === 'gap') return 'learn'
    if (kind === 'risk') return 'risk'
    return ''
  }

  const renderSegments = segments => segments.map((seg, i) => {
    const bucket = visualBucketOf(seg.kind)
    if (!bucket || hlFilter === 'off') return <React.Fragment key={i}>{seg.text}</React.Fragment>
    const key = (seg.term || seg.text).toLowerCase()
    const isPinned = Boolean(pinnedTerm && pinnedTerm === key)
    if (hlFilter !== 'all' && hlFilter !== bucket && !isPinned) {
      return <React.Fragment key={i}>{seg.text}</React.Fragment>
    }
    const tip = bucket === 'risk' && seg.translation
      ? t('jobDetail.jdRiskTooltip', {
          category: seg.category || t('jobDetail.jdRiskSignal'),
          translation: seg.translation,
          question: seg.question ? t('jobDetail.jdRiskQuestion', { question: seg.question }) : '',
        })
      : bucket === 'match'
        ? t('jobDetail.jdMatchTooltip', { reason: seg.reason, term: seg.term })
        : t('jobDetail.jdTermTooltip', { reason: seg.reason, term: seg.term })
    const handleClick = () => {
      const selected = typeof window !== 'undefined' ? String(window.getSelection?.()?.toString() || '').trim() : ''
      if (selected.length >= 2) return
      if (bucket === 'risk') {
        setActiveLens('risk')
        setPinnedTerm(key)
        window.requestAnimationFrame(() => {
          inspectorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
        })
      } else if (bucket === 'match') {
        setPinnedTerm(cur => (cur === key ? '' : key))
        setPinPulse(v => v + 1)
      } else {
        void openProbe(seg.term || seg.text, Boolean(seg.isBonus), { scrollToInspector: true })
      }
    }
    return <mark
      key={isPinned ? `${i}-${pinPulse}` : i}
      role="button"
      tabIndex={0}
      data-jd-term={key}
      className={`ca-jd-mark is-${bucket}${isPinned ? ' is-pinned' : ''}`}
      title={tip}
      onClick={handleClick}
      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleClick() } }}
    >{seg.text}</mark>
  })

  const instantVerdict = (() => {
    const parts = []
    const listSep = locale === 'en' ? ', ' : '、'
    if (job.match?.reason && job.match.tier !== 'skip') {
      parts.push(job.match.reason)
    } else if (matched.length >= 3) {
      parts.push(t('jobDetail.jdMatchedMany', { count: matched.length, terms: matched.slice(0, 3).map(m => m.term).join(listSep) }))
    } else if (matched.length > 0) {
      parts.push(t('jobDetail.jdMatchedFew', { count: matched.length, terms: matched.slice(0, 3).map(m => m.term).join(listSep) }))
    } else {
      parts.push(t('jobDetail.jdMatchedNone'))
    }
    if (learnItems.length > 0) parts.push(t('jobDetail.jdLearnNote', { count: learnItems.length }))
    if (riskItems.length > 0) parts.push(t('jobDetail.jdRiskNote', { count: riskItems.length }))
    return locale === 'en' ? `${parts.join('; ')}.` : `${parts.join('，')}。`
  })()

  const inspectorOpen = activeLens !== ''
  const configuredModel = state.config?.model || ''
  const backgroundModelLabel = React.useMemo(() => {
    if (!configuredModel) return t('sources.modelFollowDsh')
    const matched = catalog.rows.find(r => r.route === configuredModel)
    return matched?.name || configuredModel.split(':')[1] || configuredModel
  }, [configuredModel, catalog.rows, t])

  return <div className="ca-jd-workspace">
    {/* Layer 1: Full-Width Editorial Briefing Bar + Compact Header Tools */}
    <section className="ca-jd-summary" aria-label={t('jobDetail.summaryAria')}>
      <div className="ca-jd-brief-head">
        <div className="ca-jd-brief-label">
          {intelOp.running ? (
            <>
              <span className="ca-ai-orb is-inline" aria-hidden="true" />
              <span>{t('jobDetail.aiIntelActive')}</span>
            </>
          ) : intel ? (
            <>
              <span className="ca-jd-brief-mark" aria-hidden="true"><DeepSeekMark size={14} /></span>
              <span>{t('jobDetail.aiIntelDone')}</span>
            </>
          ) : (
            <span>{t('jobDetail.quickOverview')}</span>
          )}
        </div>

        <div className="ca-jd-brief-controls">
          <button
            type="button"
            className={`ca-jd-brief-action${!intel ? ' is-primary' : ''}${intelOp.running ? ' is-running' : ''}`}
            disabled={intelOp.running}
            onClick={() => {
              AUTO_INTEL_ATTEMPTED.add(job.id)
              void intelOp.run('job-intel', { id: job.id }, {
                kind: 'job-intel',
                label: `${job.company} · ${job.title}`,
                toast: t('jobDetail.toastIntelDone'),
              })
            }}
          >
            {intel ? (
              <svg className={intelOp.running ? 'is-spinning' : ''} width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M13.2 6.8A5.4 5.4 0 0 0 3.7 4.4L2.5 5.6m0-2.8v2.8h2.8M2.8 9.2a5.4 5.4 0 0 0 9.5 2.4l1.2-1.2m0 2.8v-2.8h-2.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            ) : (
              <DeepSeekMark size={13} />
            )}
            <span>{intelOp.running ? t('jobDetail.intelRunning') : (intel ? t('common.refresh') : t('jobDetail.intelTrigger'))}</span>
          </button>

          <div className="ca-jd-pref-wrap" ref={intelPrefRef}>
            <button
              type="button"
              className={`ca-jd-brief-pref-btn${intelPrefOpen ? ' is-open' : ''}`}
              aria-label={t('jobDetail.intelPrefAria')}
              aria-haspopup="dialog"
              aria-expanded={intelPrefOpen}
              title={autoIntelEnabled ? t('jobDetail.intelPrefTitleOn') : t('jobDetail.intelPrefTitleOff')}
              onClick={() => setIntelPrefOpen(v => !v)}
            >
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M2.5 4.5h7M12.5 4.5h1M2.5 11.5h1M6.5 11.5h7" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
                <circle cx="11" cy="4.5" r="1.5" stroke="currentColor" strokeWidth="1.35" />
                <circle cx="5" cy="11.5" r="1.5" stroke="currentColor" strokeWidth="1.35" />
              </svg>
            </button>
            {intelPrefOpen && (
              <div ref={intelPrefDialogRef} className="ca-jd-pref-pop ca-popover-surface" role="dialog" aria-label={t('jobDetail.intelPrefDialogAria')}>
                <div className="ca-jd-pref-row">
                  <strong className="ca-jd-pref-label">{t('sources.autoIntelTitle')}</strong>
                  <Switch
                    label={t('sources.autoIntelTitle')}
                    checked={autoIntelEnabled}
                    onChange={next => {
                      const runner = typeof act?.background === 'function' ? act.background : act
                      const cfg = buildAutoIntelTogglePatch(state, next)
                      void runner('configure', { config: cfg }, next ? t('sources.toastAutoIntelOn') : t('sources.toastAutoIntelOff'))
                    }}
                  />
                </div>
                {onSources && (
                  <div className="ca-jd-pref-row is-model">
                    <span className="ca-jd-pref-model-meta">
                      <strong>{t('sources.backgroundModelShort')}</strong>
                      <small>{backgroundModelLabel}</small>
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setIntelPrefOpen(false)
                        dismiss?.()
                        onSources('model')
                      }}
                    >
                      {t('sources.changeModelBtn')}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="ca-jd-summary-copy">
        {intel ? <>
          {intel.roleRealism && (
            <p className="ca-jd-realism-line">{intel.roleRealism}</p>
          )}
          {intel.verdict && (
            <p className={intel.roleRealism ? 'ca-jd-verdict-sub' : 'ca-jd-verdict-line'}>{intel.verdict}</p>
          )}
          {Array.isArray(intel.insights) && intel.insights.length > 0 ? (
            <ul className="ca-jd-insights">
              {intel.insights.map((item, idx) => {
                const kind = ['edge', 'gap', 'scope'].includes(item?.kind) ? item.kind : 'scope'
                const kindLabel = kind === 'edge'
                  ? t('jobDetail.intelKindEdge')
                  : kind === 'gap'
                    ? t('jobDetail.intelKindGap')
                    : t('jobDetail.intelKindScope')
                return (
                  <li key={idx} className="ca-jd-insight-row">
                    <span className="ca-jd-insight-label">
                      <i className={`ca-jd-insight-dot is-${kind}`} aria-hidden="true" />
                      <span>{kindLabel}</span>
                    </span>
                    <div className="ca-jd-insight-body">
                      <span className="ca-jd-insight-text">{item.reading}</span>
                      {item.quote && (
                        <button
                          type="button"
                          className="ca-jd-quote-btn"
                          title={t('jobDetail.intelQuoteTitle', { quote: item.quote })}
                          onClick={() => focusTermInJd(item.quote)}
                        >
                          <span>{item.quote}</span>
                          <span className="ca-jd-quote-arrow" aria-hidden="true">↘</span>
                        </button>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          ) : intel.highlights?.length > 0 && (
            <ul className="ca-jd-verdict-points">
              {intel.highlights.map((pt, idx) => <li key={idx}>{pt}</li>)}
            </ul>
          )}
        </> : (
          <p className="ca-jd-verdict-line">{instantVerdict}</p>
        )}
      </div>

      {intelOp.activity && intelOp.activity.phase !== 'ready' && (
        <AiTraceCard
          compact
          activity={intelOp.activity}
          title={intelOp.activity.phase === 'error' ? t('jobDetail.intelFailed') : t('jobDetail.intelWorking')}
          onDismiss={intelOp.dismiss}
        />
      )}

      <div className="ca-jd-lens-bar" role="tablist" aria-label={t('jobDetail.lensBarAria')}>
        <button
          type="button"
          role="tab"
          aria-selected={activeLens === 'learn'}
          className={`ca-jd-lens-btn${activeLens === 'learn' ? ' is-active' : ''}`}
          onClick={() => toggleLens('learn')}
        >
          <span>{t('jobDetail.lensLearn')}</span>
          <span className="ca-jd-lens-count">
            {intelOp.running
              ? t('jobDetail.riskAnalyzing')
              : (!intel && learnItems.length === 0)
                ? t('jobDetail.riskPending')
                : learnItems.length}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeLens === 'risk'}
          className={`ca-jd-lens-btn${activeLens === 'risk' ? ' is-active' : ''}${riskItems.length > 0 ? ' has-alert' : ''}`}
          onClick={() => toggleLens('risk')}
        >
          {riskItems.length > 0 && <i className="ca-jd-lens-dot is-warn" aria-hidden="true" />}
          <span>{t('jobDetail.lensRisk')}</span>
          <span className="ca-jd-lens-count">
            {intelOp.running
              ? t('jobDetail.riskAnalyzing')
              : !intel
                ? t('jobDetail.riskPending')
                : riskItems.length > 0
                  ? t('jobDetail.riskCount', { count: riskItems.length })
                  : t('jobDetail.riskNone')}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeLens === 'diligence'}
          className={`ca-jd-lens-btn${activeLens === 'diligence' ? ' is-active' : ''}`}
          onClick={() => toggleLens('diligence')}
        >
          <span>{t('jobDetail.lensDiligence')}</span>
          <span className="ca-jd-lens-count">
            {intelOp.running
              ? t('jobDetail.riskAnalyzing')
              : intel?.diligence?.length > 0
                ? t('jobDetail.diligenceCount', { count: intel.diligence.length })
                : t('jobDetail.diligenceDshReady')}
          </span>
        </button>
      </div>
    </section>

    {/* Layer 2: Single-Focus On-Demand Inspector (0px footprint when closed) */}
    {inspectorOpen && (
      <section ref={inspectorRef} className="ca-jd-inspector" role="region" aria-label={t('jobDetail.inspectorAria')}>
        {activeLens === 'learn' && (
          <div className="ca-jd-panel">
            <div className="ca-jd-panel-head">
              <div className="ca-inline">
                <strong title={t('jobDetail.learnSub')}>{t('jobDetail.learnHeading')}</strong>
              </div>
              <button type="button" className="ca-text-button" onClick={closeInspector}>{t('common.collapse')}</button>
            </div>

            {learnItems.length > 0 ? (
              <div className="ca-jd-topic-list">
                {learnItems.slice(0, 12).map(item => {
                  const isSelected = activeProbeTerm.toLowerCase() === item.term.toLowerCase()
                  const cached = probesByKey.has(item.term.toLowerCase())
                  return <button
                    key={item.term}
                    type="button"
                    className={`ca-jd-topic-pill${isSelected ? ' is-selected' : ''}`}
                    title={item.reason}
                    onClick={() => void openProbe(item.term, Boolean(item.isBonus))}
                  >
                    <span>{item.term}</span>
                    {item.isBonus && <small>{t('jobDetail.bonusShort')}</small>}
                    {cached && <small className="is-done">{t('jobDetail.probedShort')}</small>}
                  </button>
                })}
              </div>
            ) : !activeProbeTerm ? (
              intelOp.running ? (
                <div className="ca-jd-empty-lens">
                  <p className="ca-meta">{t('jobDetail.riskAnalyzing')}</p>
                </div>
              ) : !intel ? (
                <div className="ca-jd-empty-lens">
                  <Button variant="outline" size="sm" disabled={intelOp.running} onClick={() => {
                    AUTO_INTEL_ATTEMPTED.add(job.id)
                    void intelOp.run('job-intel', { id: job.id }, {
                      kind: 'job-intel',
                      label: `${job.company} · ${job.title}`,
                      toast: t('jobDetail.toastIntelDone'),
                    })
                  }}>{t('jobDetail.intelTrigger')}</Button>
                </div>
              ) : (
                <p className="ca-meta">{t('jobDetail.learnEmpty')}</p>
              )
            ) : null}

            {activeProbeTerm && (
              <div className="ca-jd-probe-view">
                <div className="ca-jd-probe-view-head">
                  <div className="ca-inline">
                    <strong>{activeProbeTerm}</strong>
                    {(activeProbe?.isBonus || activeLearnItem?.isBonus) && <Tag tone="neutral">{t('jobDetail.bonusTag')}</Tag>}
                  </div>
                  <div className="ca-inline">
                    <button type="button" className="ca-text-button" onClick={() => focusTermInJd(activeProbeTerm)}>{t('jobDetail.locateInJd')}</button>
                    <button type="button" className="ca-text-button" onClick={() => { setActiveProbeTerm(''); setPinnedTerm('') }}>{t('jobDetail.closeProbe')}</button>
                  </div>
                </div>

                {!activeProbe && probing ? (
                  <AiThinkingBubble
                    activity={probeOp.activity}
                    title={t('jobDetail.probingTerm', { term: activeProbeTerm })}
                    steps={TRACE_STEPS['jd-probe']}
                  />
                ) : activeProbe ? <>
                  <div className="ca-jd-probe-sections">
                    <div className="ca-jd-probe-sec">
                      <strong>{t('jobDetail.probeRole')}</strong>
                      <p>{activeProbe.summary}</p>
                      {activeProbe.whyItMatters && <p className="ca-jd-probe-muted">{activeProbe.whyItMatters}</p>}
                    </div>
                    {activeProbe.bridgeToYou && (
                      <div className="ca-jd-probe-sec">
                        <strong>{t('jobDetail.probeBridge')}</strong>
                        <p>{activeProbe.bridgeToYou}</p>
                      </div>
                    )}
                    {activeProbe.interviewQuestions?.length > 0 && (
                      <div className="ca-jd-probe-sec">
                        <strong>{t('jobDetail.probeQuestions')}</strong>
                        <ul>{activeProbe.interviewQuestions.map((q, i) => <li key={i}>{q}</li>)}</ul>
                      </div>
                    )}
                  </div>

                  <div className="ca-jd-probe-actions">
                    {onStartSession && (
                      <Button variant="primary" size="sm" onClick={() => launchDshSession(inSidebar ? { prompt: activeStudyPrompt, job } : activeStudyPrompt)}>
                        {t('jobDetail.openDshStudy')}
                      </Button>
                    )}
                    <CopyButton text={activeStudyPrompt} label={t('jobDetail.copyDshStudy')} />
                  </div>
                </> : null}
              </div>
            )}
          </div>
        )}

        {activeLens === 'risk' && (
          <div className="ca-jd-panel">
            <div className="ca-jd-panel-head">
              <div className="ca-inline">
                <strong>{t('jobDetail.riskHeading')}</strong>
                {riskItems.length > 0 && <span className="ca-jd-lens-count">{riskItems.length}</span>}
              </div>
              <button type="button" className="ca-text-button" onClick={closeInspector}>{t('common.collapse')}</button>
            </div>
            {riskItems.length > 0 ? (
              <ul className="ca-jd-risk-list">
                {riskItems.map((item, idx) => {
                  const targetKey = (item.locateTerm || '').toLowerCase()
                  const isFocused = Boolean(targetKey && pinnedTerm === targetKey)
                  return <li key={idx} className={`ca-jd-risk-item${isFocused ? ' is-focused' : ''}`}>
                    <div className="ca-jd-risk-head">
                      <span className="ca-jd-risk-quote">{item.term}</span>
                      {item.locateTerm && (
                        <button type="button" className={`ca-jd-risk-locate${isFocused ? ' is-active' : ''}`}
                          onClick={() => isFocused ? setPinnedTerm('') : focusTermInJd(item.locateTerm)}>
                          {isFocused ? t('jobDetail.unlocate') : t('jobDetail.locateOriginal')}
                        </button>
                      )}
                    </div>
                    <p className="ca-jd-risk-desc">{item.translation}</p>
                    {item.question && (
                      <p className="ca-jd-risk-q">
                        <span>{t('jobDetail.askBackLabel')}</span>
                        {item.question}
                      </p>
                    )}
                  </li>
                })}
              </ul>
            ) : intelOp.running ? (
              <div className="ca-jd-empty-lens">
                <p className="ca-meta">{t('jobDetail.riskAnalyzingHint')}</p>
              </div>
            ) : !intel ? (
              <div className="ca-jd-empty-lens">
                <p className="ca-meta">{t('jobDetail.riskPendingHint')}</p>
                <Button variant="outline" size="sm" disabled={intelOp.running} onClick={() => {
                  AUTO_INTEL_ATTEMPTED.add(job.id)
                  void intelOp.run('job-intel', { id: job.id }, {
                    kind: 'job-intel',
                    label: `${job.company} · ${job.title}`,
                    toast: t('jobDetail.toastIntelDone'),
                  })
                }}>{t('jobDetail.riskAnalyzeBtn')}</Button>
              </div>
            ) : (
              <div className="ca-jd-empty-lens">
                <p className="ca-meta">{t('jobDetail.riskEmpty')}</p>
              </div>
            )}
          </div>
        )}

        {activeLens === 'diligence' && (
          <div className="ca-jd-panel">
            <div className="ca-jd-panel-head">
              <div className="ca-inline">
                <strong>{t('jobDetail.diligenceHeading')}</strong>
              </div>
              <button type="button" className="ca-text-button" onClick={closeInspector}>{t('common.collapse')}</button>
            </div>
            {intel?.diligence?.length > 0 ? (
              <ul className="ca-jd-verdict-points">
                {intel.diligence.map((item, idx) => <li key={idx}>{item}</li>)}
              </ul>
            ) : intelOp.running ? (
              <div className="ca-jd-empty-lens">
                <p className="ca-meta">{t('jobDetail.diligenceAnalyzingHint')}</p>
              </div>
            ) : (
              <div className="ca-jd-empty-lens">
                <p className="ca-meta">{t('jobDetail.diligenceEmptyHint')}</p>
              </div>
            )}
            <div className="ca-jd-diligence-actions">
              {onStartSession && (
                <Button variant="primary" size="sm" onClick={() => launchDshSession(inSidebar ? { prompt: diligencePrompt, job } : diligencePrompt)}>
                  {t('jobDetail.openDshDiligence')}
                </Button>
              )}
              <CopyButton text={diligencePrompt} label={t('jobDetail.copyDshDiligence')} />
              {!intel && !intelOp.running && (
                <Button variant="outline" size="sm" onClick={() => {
                  AUTO_INTEL_ATTEMPTED.add(job.id)
                  void intelOp.run('job-intel', { id: job.id }, {
                    kind: 'job-intel',
                    label: `${job.company} · ${job.title}`,
                    toast: t('jobDetail.toastIntelDone'),
                  })
                }}>
                  {t('jobDetail.extractDiligenceBtn')}
                </Button>
              )}
            </div>
          </div>
        )}
      </section>
    )}

    {/* Layer 3: Uncluttered Editorial JD Document Canvas */}
    <section className="ca-jd-reader" aria-label={t('jobDetail.jdReaderAria')}>
      <div className="ca-jd-reader-bar">
        <div className="ca-jd-filter-group" role="group" aria-label={t('jobDetail.hlFilterAria')}>
          {hasAny ? <>
            <button type="button" className={`ca-jd-filter-btn${hlFilter === 'all' ? ' is-active' : ''}`}
              onClick={() => { setHlFilter('all'); setPinnedTerm('') }}>{t('common.all')}</button>
            {matchCount > 0 && (
              <button type="button" className={`ca-jd-filter-btn${hlFilter === 'match' ? ' is-active' : ''}`}
                onClick={() => { setHlFilter('match'); setPinnedTerm('') }}>
                <i className="ca-jd-swatch is-match" aria-hidden="true" />
                <span>{t('jobDetail.hlMatch', { count: matchCount })}</span>
              </button>
            )}
            {learnCount > 0 && (
              <button type="button" className={`ca-jd-filter-btn${hlFilter === 'learn' ? ' is-active' : ''}`}
                onClick={() => { setHlFilter('learn'); setPinnedTerm('') }}>
                <i className="ca-jd-swatch is-learn" aria-hidden="true" />
                <span>{t('jobDetail.hlLearn', { count: learnCount })}</span>
              </button>
            )}
            {riskCount > 0 && (
              <button type="button" className={`ca-jd-filter-btn${hlFilter === 'risk' ? ' is-active' : ''}`}
                onClick={() => { setHlFilter('risk'); setPinnedTerm('') }}>
                <i className="ca-jd-swatch is-risk" aria-hidden="true" />
                <span>{t('jobDetail.hlRisk', { count: riskCount })}</span>
              </button>
            )}
            <button type="button" className={`ca-jd-filter-btn${hlFilter === 'off' ? ' is-active' : ''}`}
              onClick={() => { setHlFilter('off'); setPinnedTerm('') }}>{t('jobDetail.hlPlain')}</button>
            {pinnedTerm && (
              <button type="button" className="ca-filter-chip" onClick={() => setPinnedTerm('')}>
                <span>{t('jobDetail.hlFocus', { term: pinnedTerm })}</span>
                <span className="ca-filter-chip-x" aria-hidden="true">×</span>
              </button>
            )}
          </> : <span className="ca-meta">{t('jobDetail.rawJdLabel')}</span>}
        </div>
        <CopyButton text={job.jd} label={t('jobDetail.copyJd')} />
      </div>

      <div className={`ca-jd-body${pinnedTerm ? ' has-pinned' : ''}`} ref={bodyRef}>
        {annotated.blocks.map((block, idx) => {
          if (block.type === 'heading') return <h4 key={idx} className="ca-jd-h">{block.text}</h4>
          if (block.type === 'list') {
            return <ul key={idx} className="ca-jd-ul">
              {block.items.map((segs, li) => <li key={li}>{renderSegments(segs)}</li>)}
            </ul>
          }
          return <p key={idx} className="ca-jd-p">{renderSegments(block.segments)}</p>
        })}
        {selectionQuote && onQuoteJd && (
          <button
            type="button"
            className="ca-jd-quote-pill"
            style={{ left: selectionQuote.left, top: selectionQuote.top, transform: 'translateX(-50%)' }}
            onMouseDown={event => event.preventDefault()}
            onClick={() => {
              const quoteText = selectionQuote.text
              setSelectionQuote(null)
              try { window.getSelection()?.removeAllRanges?.() } catch {}
              onQuoteJd(quoteText)
            }}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M3.5 6.5h3.2v3.2H4.2c-.4 0-.7-.3-.7-.7V6.5Zm0 0c0-1.9 1-3.1 2.8-3.6M9.3 6.5h3.2v3.2H10c-.4 0-.7-.3-.7-.7V6.5Zm0 0c0-1.9 1-3.1 2.8-3.6" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span>{t('workbench.quoteSelectionBtn')}</span>
          </button>
        )}
      </div>
    </section>
  </div>
}

