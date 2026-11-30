import React from 'react'
import { Button, SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives'
import CompanyAvatar from './CompanyAvatar.jsx'
import { BrokerBrandEmblem } from './Emblems.jsx'
import { LocalRichEditor } from './LocalRichEditor.jsx'
import LocalTemplatePaper, { exportResumeArtifact } from './LocalTemplatePaper.jsx'
import { Icon } from './ResumeLibrary.jsx'
import { useI18n } from './i18n.jsx'
import { normalizeResumeStyle } from '../src/resume-style.mjs'
import { request, validatedLink } from './shared.js'

function useInspectorSnapshot({
  visible = true,
  jobsFilter = '',
  explicitJobIds = null,
  explicitResumeId = '',
}) {
  const { locale, t } = useI18n()
  const [snapshot, setSnapshot] = React.useState(null)
  const [loading, setLoading] = React.useState(true)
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
      if (jobsFilter) qs.set('filter', jobsFilter)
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
      if (seq === loadSeqRef.current) {
        inFlightRef.current = false
        setLoading(false)
      }
    }
  }, [jobsFilter, jobIdsKey, explicitResumeId, locale, t])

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
    if (typeof window !== 'undefined') window.addEventListener('niuma:inspector-bump', onBump)
    const timer = window.setInterval(checkVersion, 1000)
    return () => {
      window.clearInterval(timer)
      if (typeof window !== 'undefined') window.removeEventListener('niuma:inspector-bump', onBump)
      controller.abort()
    }
  }, [visible, loadSnapshot, locale])

  const postAction = React.useCallback(async payload => {
    const res = await request('inspector-action', payload, undefined, { locale })
    await loadRef.current()
    return res?.result
  }, [locale])

  const silentAction = React.useCallback(async payload => {
    const res = await request('inspector-action', payload, undefined, { locale })
    const nextVer = Number(res?.result?.version || 0)
    if (nextVer === versionRef.current + 1) versionRef.current = nextVer
    else if (nextVer > versionRef.current + 1) void loadRef.current()
    return res?.result
  }, [locale])

  return { snapshot, loading, error, setError, reload: loadSnapshot, postAction, silentAction }
}

function JobsView({
  snapshot,
  loading,
  error,
  setError,
  reload,
  postAction,
  jobsFilter,
  onSelectFilter,
  onOpenPicker,
  onQuoteToChat,
  onOpenMainJob,
  onTailorJob,
  onResearchJob,
}) {
  const { t } = useI18n()
  const [busyId, setBusyId] = React.useState('')
  const [expandedQuotes, setExpandedQuotes] = React.useState({})
  const jobsState = snapshot?.jobs || {}
  const items = Array.isArray(jobsState.items) ? jobsState.items : []
  const counts = jobsState.counts || {}
  const activeFilter = jobsFilter || jobsState.activeFilter || ''

  const filters = [
    ...(counts.compare > 0 || activeFilter === 'compare'
      ? [{ id: 'compare', label: t('workbench.filterCompare', { count: counts.compare || 0 }) }]
      : []),
    { id: 'pinned', label: t('workbench.filterPinned', { count: counts.pinned || 0 }) },
    { id: 'top', label: t('workbench.filterTop', { count: counts.top || 0 }) },
    { id: 'progress', label: t('workbench.filterProgress', { count: counts.progress || 0 }) },
  ]

  const togglePin = async job => {
    setBusyId(job.id)
    try {
      await postAction({ type: 'pin-job', jobId: job.id, pinned: !job.pinned })
    } catch (err) {
      setError(err.message)
    } finally {
      setBusyId('')
    }
  }

  return (
    <div className="ca-sb-body">
      <div className="ca-sb-filters" role="tablist" aria-label={t('workbench.tabJobsShort')}>
        {filters.map(f => (
          <button
            key={f.id}
            type="button"
            role="tab"
            aria-selected={activeFilter === f.id}
            className={`ca-sb-filter-btn${activeFilter === f.id ? ' is-active' : ''}`}
            onClick={() => onSelectFilter(f.id)}
          >
            {f.label}
          </button>
        ))}
      </div>

      {error && <div className="ca-sb-error">{error}</div>}

      {(jobsState.criteria || jobsState.verdict || jobsState.watchouts?.length > 0) && (
        <section className="ca-sb-verdict">
          {jobsState.criteria && <div className="ca-sb-criteria">{t('workbench.criteriaLabel')}{jobsState.criteria}</div>}
          {jobsState.verdict && <p className="ca-sb-verdict-text">{jobsState.verdict}</p>}
          {jobsState.watchouts?.length > 0 && (
            <ul className="ca-sb-watchouts">
              {jobsState.watchouts.map((w, idx) => <li key={idx}>{w}</li>)}
            </ul>
          )}
        </section>
      )}

      {loading && !snapshot?.jobs ? (
        <div className="ca-sb-empty">{t('workbench.loading')}</div>
      ) : items.length === 0 ? (
        <div className="ca-sb-empty">
          <p>{t('workbench.emptyJobsHint')}</p>
          {onOpenPicker && <Button variant="primary" size="sm" onClick={() => onOpenPicker('jobs')}>{t('workbench.pickJobsBtn')}</Button>}
        </div>
      ) : (
        <div className="ca-sb-grid">
          {items.map(job => {
            const safeUrl = validatedLink(job.url)
            const metaLine = [
              job.location,
              job.salaryHint || t('workbench.salaryUnlisted'),
              job.sourceSite,
              job.closed ? t('jobs.closedTag') : '',
            ].filter(Boolean).join(' · ')
            const summaryText = job.intel?.lead || job.matchReason || ''
            const allQuotes = Array.isArray(job.quotes) ? job.quotes : []
            const isExpanded = Boolean(expandedQuotes[job.id])
            const visibleQuotes = isExpanded ? allQuotes : allQuotes.slice(0, 2)
            const hiddenCount = Math.max(0, allQuotes.length - visibleQuotes.length)

            return (
              <article key={job.id} className="ca-sb-card">
                <div className="ca-sb-card-head">
                  <div className="ca-sb-card-identity">
                    <CompanyAvatar company={job.company} url={job.url} size={32} />
                    <div className="ca-sb-card-titles">
                      <div className="ca-sb-card-company">{job.company || t('workbench.unknownCompany')}</div>
                      <h3 className="ca-sb-card-title">{job.title}</h3>
                    </div>
                  </div>
                  <div className="ca-sb-pill-row">
                    {job.matchTierLabel && (
                      <span className={`ca-sb-pill is-tier-${job.matchTier || 'good'}`}>{job.matchTierLabel}</span>
                    )}
                    {job.stage && job.stage !== 'discovered' && (
                      <span className="ca-sb-pill is-stage">{job.stageLabel}</span>
                    )}
                    {job.aiRow?.fit && <span className="ca-sb-pill is-fit">{job.aiRow.fit}</span>}
                  </div>
                </div>

                {metaLine && <div className="ca-sb-meta-line">{metaLine}</div>}

                {(summaryText || job.intel?.insights?.length > 0 || job.intel?.highlights?.length > 0 || job.intel?.riskNotes?.length > 0 || job.matchCaution) && (
                  <div className="ca-sb-intel">
                    {summaryText && <p className="ca-sb-intel-lead">{summaryText}</p>}
                    {job.intel?.insights?.length > 0 && (
                      <div className="ca-sb-intel-pills">
                        {job.intel.insights.map((ins, idx) => (
                          <span key={idx} className={`ca-sb-pill ${ins.kind === 'edge' ? 'is-fit' : 'is-stage'}`}>
                            {ins.label}
                          </span>
                        ))}
                      </div>
                    )}
                    {job.intel?.highlights?.map((h, idx) => (
                      <div key={`hl-${idx}`} className="ca-sb-note is-plus"><strong>+</strong> {h}</div>
                    ))}
                    {job.intel?.riskNotes?.map((r, idx) => (
                      <div key={`rk-${idx}`} className="ca-sb-note is-gap"><strong>!</strong> {r}</div>
                    ))}
                    {!job.intel?.riskNotes?.length && job.matchCaution && (
                      <div className="ca-sb-note is-gap"><strong>!</strong> {job.matchCaution}</div>
                    )}
                  </div>
                )}

                {(job.aiRow?.highlight || job.aiRow?.gap) && (
                  <div className="ca-sb-ai-notes">
                    {job.aiRow.highlight && <div className="ca-sb-note is-plus"><strong>+</strong> {job.aiRow.highlight}</div>}
                    {job.aiRow.gap && <div className="ca-sb-note is-gap"><strong>△</strong> {job.aiRow.gap}</div>}
                  </div>
                )}

                {visibleQuotes.length > 0 && (
                  <div className="ca-sb-quotes">
                    {visibleQuotes.map(q => (
                      <div key={q.id} className={`ca-sb-quote is-${q.category || 'focus'}`}>
                        <span className="ca-sb-quote-text">“{q.text}”</span>
                        {onQuoteToChat && (
                          <button
                            type="button"
                            className="ca-sb-quote-ask"
                            onClick={() => onQuoteToChat(job, q.text)}
                          >
                            {t('workbench.askQuoteBtn')}
                          </button>
                        )}
                      </div>
                    ))}
                    {(hiddenCount > 0 || (isExpanded && allQuotes.length > 2)) && (
                      <button
                        type="button"
                        className="ca-sb-quote-more"
                        onClick={() => setExpandedQuotes(prev => ({ ...prev, [job.id]: !isExpanded }))}
                      >
                        {isExpanded ? t('workbench.lessQuotes') : t('workbench.moreQuotes', { count: hiddenCount })}
                      </button>
                    )}
                  </div>
                )}

                <div className="ca-sb-card-actions">
                  <button type="button" className={`ca-sb-action-btn${job.pinned ? ' is-pinned' : ''}`} disabled={busyId === job.id} onClick={() => void togglePin(job)}>
                    {job.pinned ? t('workbench.unpin') : t('workbench.pin')}
                  </button>
                  {safeUrl && (
                    <a className="ca-sb-action-btn" href={safeUrl} target="_blank" rel="noreferrer noopener">
                      {t('workbench.openSource')}
                    </a>
                  )}
                  {onTailorJob && (
                    <button type="button" className="ca-sb-action-btn is-accent" onClick={() => onTailorJob(job)}>
                      <Icon name="file" size={12} />{t('workbench.tailorThisJob')}
                    </button>
                  )}
                  {onResearchJob && (
                    <button type="button" className="ca-sb-action-btn" onClick={() => onResearchJob(job)}>
                      {t('workbench.researchJobBtn')}
                    </button>
                  )}
                  {onOpenMainJob && (
                    <button type="button" className="ca-sb-action-btn" onClick={() => onOpenMainJob(job.id)}>
                      {t('workbench.openInMain')}
                    </button>
                  )}
                </div>
              </article>
            )
          })}
        </div>
      )}
    </div>
  )
}

function ResumeView({
  visible,
  snapshot,
  loading,
  error,
  setError,
  postAction,
  silentAction,
  setActiveResumeId,
  focusJob,
  onBackToJobs,
  onClearFocusJob,
  onQuoteResumeLine,
  onOpenMainResume,
  onTailorResumeWithAi,
  onExportCtrlChange,
}) {
  const { bcp47, t } = useI18n()
  const [mode, setMode] = React.useState('preview')
  const [resumesList, setResumesList] = React.useState([])
  const [draftText, setDraftText] = React.useState('')
  const [draftBaseHash, setDraftBaseHash] = React.useState('')
  const [dirty, setDirty] = React.useState(false)
  const [dirtyResumeId, setDirtyResumeId] = React.useState('')
  const [baseConflict, setBaseConflict] = React.useState(false)
  const [selectedEditIds, setSelectedEditIds] = React.useState([])
  const [busy, setBusy] = React.useState(false)
  const [toast, setToast] = React.useState('')
  const [exportState, setExportState] = React.useState({ ready: false, exporting: '' })
  const [directExporting, setDirectExporting] = React.useState('')
  const [localTemplate, setLocalTemplate] = React.useState('onyx')
  const [localStyle, setLocalStyle] = React.useState({})
  const appearanceTimerRef = React.useRef(null)
  const lastAppearanceEditRef = React.useRef(0)
  const syncedAppearanceIdRef = React.useRef('')
  const paperExportRef = React.useRef(null)
  const segId = React.useId()

  const resume = snapshot?.resume || null
  const isCurrentDraft = Boolean(resume && dirtyResumeId === resume.id)
  const editorText = isCurrentDraft ? draftText : (resume?.text || '')
  const isDirty = Boolean(dirty && isCurrentDraft)
  const pendingProposal = snapshot?.pendingProposal || null
  const lastUndo = snapshot?.lastUndo || null
  const templates = Array.isArray(snapshot?.templates) ? snapshot.templates : []
  const pdfSupported = Boolean(snapshot?.pdfSupported)

  const modeOptions = React.useMemo(() => [
    { value: 'preview', label: t('workbench.previewMode') },
    { value: 'edit', label: t('workbench.editMode') },
    { value: 'md', label: 'MD' },
  ], [t])

  React.useEffect(() => {
    if (!visible) return undefined
    let active = true
    void request('inspector?view=picker', null, undefined, { locale: bcp47 }).then(res => {
      if (active) setResumesList(res?.resumes || [])
    }).catch(() => {})
    return () => { active = false }
  }, [visible, snapshot?.version, bcp47])

  React.useEffect(() => {
    if (!resume) return
    if (!dirty || dirtyResumeId !== resume.id) {
      setDraftText(resume.text || '')
      setDraftBaseHash(resume.baseHash || '')
      setDirty(false)
      setDirtyResumeId(resume.id)
      setBaseConflict(false)
    } else if (draftText !== resume.text) {
      setBaseConflict(true)
    }
  }, [resume?.id, resume?.baseHash])

  React.useEffect(() => {
    if (!pendingProposal?.items) {
      setSelectedEditIds([])
      return
    }
    setSelectedEditIds(pendingProposal.items.filter(i => i.checked !== false).map(i => i.id))
  }, [pendingProposal?.id])

  React.useEffect(() => () => window.clearTimeout(appearanceTimerRef.current), [])

  React.useEffect(() => {
    if (!resume) return
    if (Date.now() - lastAppearanceEditRef.current < 1500 && resume.id === syncedAppearanceIdRef.current) return
    syncedAppearanceIdRef.current = resume.id
    setLocalTemplate(resume.template || 'onyx')
    setLocalStyle(resume.style && typeof resume.style === 'object' ? resume.style : {})
  }, [resume?.id, resume?.template, resume?.style])

  const showToast = msg => {
    setToast(msg)
    window.setTimeout(() => setToast(cur => cur === msg ? '' : cur), 3000)
  }

  const saveMarkdown = React.useCallback(async ({ forceOverwrite = false } = {}) => {
    if (!resume) return ''
    setBusy(true)
    setError('')
    try {
      const res = await postAction({
        type: 'save-resume-md',
        resumeId: resume.id,
        text: editorText,
        baseHash: draftBaseHash || resume.baseHash,
        ...(forceOverwrite ? { forceOverwrite: true } : {}),
      })
      const nextId = res?.resumeId || resume.id
      if (res?.resumeId) setActiveResumeId(res.resumeId)
      setDraftBaseHash(res?.baseHash || '')
      setDirty(false)
      setDirtyResumeId(nextId)
      setBaseConflict(false)
      showToast(t('workbench.savedToast'))
      return nextId
    } catch (err) {
      if (err?.code === 'REVISION_CHANGED') setBaseConflict(true)
      setError(err.message)
      return ''
    } finally {
      setBusy(false)
    }
  }, [resume, editorText, draftBaseHash, postAction, setActiveResumeId, setError, t])

  const handleSaveMd = () => saveMarkdown({ forceOverwrite: false })

  const handleApplyProposal = async () => {
    if (!pendingProposal || !resume) return
    setBusy(true)
    setError('')
    try {
      const res = await postAction({
        type: 'apply-proposal',
        proposalId: pendingProposal.id,
        selectedIds: selectedEditIds,
        baseHash: resume.baseHash,
      })
      if (res?.resumeId) setActiveResumeId(res.resumeId)
      setDraftBaseHash(res?.baseHash || '')
      setDirty(false)
      setDirtyResumeId(res?.resumeId || resume.id)
      setBaseConflict(false)
      showToast(t('workbench.appliedProposalToast'))
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const persistAppearance = React.useCallback((nextTemplate, nextStyle, { debounce = false } = {}) => {
    if (!resume) return
    const resumeId = resume.id
    const resolvedTpl = nextTemplate || localTemplate || 'onyx'
    const resolvedStyle = nextStyle && typeof nextStyle === 'object' ? nextStyle : {}
    syncedAppearanceIdRef.current = resumeId
    lastAppearanceEditRef.current = Date.now()
    setLocalTemplate(resolvedTpl)
    setLocalStyle(resolvedStyle)
    window.clearTimeout(appearanceTimerRef.current)
    const commit = async () => {
      try {
        await silentAction({
          type: 'update-appearance',
          resumeId,
          template: resolvedTpl,
          style: resolvedStyle,
        })
      } catch (err) {
        setError(err.message)
      }
    }
    if (debounce) {
      appearanceTimerRef.current = window.setTimeout(() => { void commit() }, 140)
    } else {
      void commit()
    }
  }, [resume, localTemplate, silentAction, setError])

  const handleBeforeExport = React.useCallback(async targetId => {
    if (!resume) return false
    let id = targetId || resume.id
    const needsApprove = isDirty || resume.status !== 'approved'
    if (isDirty) {
      const savedId = await saveMarkdown({ forceOverwrite: false })
      if (!savedId) return false
      id = savedId
    }
    if (needsApprove) {
      const approvedRes = await postAction({ type: 'approve-resume', resumeId: id })
      if (approvedRes?.resume?.id) {
        id = approvedRes.resume.id
        setActiveResumeId(id)
      }
    }
    const verified = await request('inspector-action', { type: 'prepare-export', resumeId: id }, undefined, { locale: bcp47 })
    return { targetId: id, text: verified?.result?.text || editorText || resume.text || '' }
  }, [resume, isDirty, editorText, saveMarkdown, postAction, setActiveResumeId, bcp47])

  const handleExportClick = React.useCallback(async () => {
    if (!resume || busy || directExporting || exportState.exporting) return
    const kind = pdfSupported ? 'pdf' : 'html'
    if (mode === 'preview' && paperExportRef.current) {
      if (kind === 'pdf') await paperExportRef.current.downloadPdf(resume.id)
      else await paperExportRef.current.downloadHtml(resume.id)
      return
    }
    setDirectExporting(kind)
    setError('')
    try {
      await exportResumeArtifact({
        kind,
        targetId: resume.id,
        title: resume.title,
        template: localTemplate,
        style: normalizeResumeStyle(localStyle, localTemplate),
        text: editorText || resume.text || '',
        beforeExport: handleBeforeExport,
        t,
      })
    } catch (err) {
      setError(err.message)
    } finally {
      setDirectExporting('')
    }
  }, [resume, busy, directExporting, exportState.exporting, pdfSupported, mode, localTemplate, localStyle, editorText, handleBeforeExport, setError, t])

  const exportLabel = !resume
    ? ''
    : isDirty
      ? (pdfSupported ? t('resume.saveExportPdf') : t('resume.saveExport'))
      : (resume.status === 'approved' ? (pdfSupported ? t('workbench.exportPdf') : 'HTML') : t('workbench.approveAndExport'))
  const exportDisabled = Boolean(busy || directExporting || exportState.exporting)

  React.useEffect(() => {
    if (!onExportCtrlChange) return
    onExportCtrlChange(resume ? { label: exportLabel, disabled: exportDisabled, onClick: handleExportClick } : null)
  }, [onExportCtrlChange, resume?.id, exportLabel, exportDisabled, handleExportClick])

  const bulletLines = React.useMemo(
    () => (resume?.lines || []).filter(l => /^\s*[-*•]\s+\S/.test(l.text)).slice(0, 10),
    [resume?.lines],
  )

  return (
    <div className="ca-sb-body">
      <div className="ca-sb-subbar">
        <div className="ca-sb-subbar-left">
          {resumesList.length > 0 && resume ? (
            <select
              className="ca-sb-select"
              value={resume.id}
              onChange={e => {
                const nextId = e.target.value
                setActiveResumeId(nextId)
                void postAction({ type: 'select-resume', resumeId: nextId })
              }}
              aria-label={t('workbench.selectResumeLabel')}
            >
              {resumesList.map(r => (
                <option key={r.id} value={r.id}>{r.title}</option>
              ))}
            </select>
          ) : <strong>{t('workbench.tabResumeShort')}</strong>}
          {resume && (
            <span className={`ca-sb-badge ${isDirty ? 'is-dirty' : resume.status === 'approved' ? 'is-ok' : 'is-pending'}`}>
              {isDirty ? t('workbench.unsaved') : resume.status === 'approved' ? t('workbench.approved') : t('workbench.pending')}
            </span>
          )}
        </div>
        <SegmentedControl
          id={`${segId}-mode`}
          label={t('workbench.tabResume')}
          className="ca-compact-seg"
          value={mode}
          options={modeOptions}
          onChange={setMode}
        />
      </div>

      {focusJob && (
        <div className="ca-sb-focus-job">
          <span className="ca-sb-focus-label">
            {t('workbench.tailoringForJob', { job: [focusJob.company, focusJob.title].filter(Boolean).join(' · ') })}
          </span>
          <div className="ca-sb-btn-row">
            {onTailorResumeWithAi && resume && (
              <button type="button" className="ca-sb-quote-ask" onClick={() => onTailorResumeWithAi(resume, focusJob)}>
                {t('workbench.tailorWithAiBtn')}
              </button>
            )}
            <button type="button" className="ca-sb-quote-ask" onClick={onBackToJobs}>
              {t('workbench.backToJobs')}
            </button>
            <button type="button" className="ca-sb-icon-btn" onClick={onClearFocusJob} aria-label={t('common.close')}>
              ×
            </button>
          </div>
        </div>
      )}

      {toast && <div className="ca-sb-toast">{toast}</div>}
      {error && <div className="ca-sb-error">{error}</div>}
      {baseConflict && (
        <div className="ca-sb-conflict">
          <span>{t('workbench.concurrentConflict')}</span>
          <div className="ca-sb-btn-row">
            <Button variant="ghost" size="sm" onClick={() => { setDraftText(resume?.text || ''); setDraftBaseHash(resume?.baseHash || ''); setDirty(false); setDirtyResumeId(resume?.id || ''); setBaseConflict(false); setError('') }}>
              {t('workbench.reloadLatest')}
            </Button>
            {(mode === 'md' || mode === 'edit') && (
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => void saveMarkdown({ forceOverwrite: true })}>
                {t('workbench.overwriteSave')}
              </Button>
            )}
          </div>
        </div>
      )}

      {pendingProposal && (
        <section className="ca-sb-proposal">
          <div className="ca-sb-proposal-head">
            <div>
              <strong>{t('workbench.proposalTitle', { count: pendingProposal.items?.length || 0 })}</strong>
              {pendingProposal.summary && <p className="ca-sb-proposal-sum">{pendingProposal.summary}</p>}
            </div>
            <span className="ca-sb-pill is-fit">{t('workbench.guardBadge')}</span>
          </div>

          <div className="ca-sb-diff-list">
            {(pendingProposal.items || []).map(item => {
              const checked = selectedEditIds.includes(item.id)
              return (
                <label key={item.id} className="ca-sb-diff-row">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => setSelectedEditIds(cur => cur.includes(item.id) ? cur.filter(x => x !== item.id) : [...cur, item.id])}
                  />
                  <div className="ca-sb-diff-body">
                    <div className="ca-sb-diff-meta">
                      <span>L{item.lineNumber}</span>
                      {item.reason && <span>· {item.reason}</span>}
                      {item.evidenceTitle && <span className="ca-sb-ev-tag">{item.evidenceTitle}</span>}
                    </div>
                    <div className="ca-sb-diff-del">- {item.originalLine}</div>
                    <div className="ca-sb-diff-add">+ {item.proposedLine}</div>
                  </div>
                </label>
              )
            })}
          </div>

          {pendingProposal.rejected?.length > 0 && (
            <div className="ca-sb-rejected">
              <div className="ca-sb-subhead">{t('workbench.rejectedByGuard', { count: pendingProposal.rejected.length })}</div>
              {pendingProposal.rejected.map((r, i) => (
                <div key={i} className="ca-sb-rejected-item">{r.reason}</div>
              ))}
            </div>
          )}

          <div className="ca-sb-proposal-actions">
            <Button variant="primary" size="sm" disabled={busy || isDirty || selectedEditIds.length === 0} onClick={() => void handleApplyProposal()}>
              {t('workbench.applySelected', { count: selectedEditIds.length })}
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void postAction({ type: 'dismiss-proposal', proposalId: pendingProposal.id })}>
              {t('workbench.dismissProposal')}
            </Button>
          </div>
        </section>
      )}

      {lastUndo && !pendingProposal && (
        <div className="ca-sb-undo-bar">
          <span>{lastUndo.summary}</span>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              setError('')
              try {
                const res = await postAction({ type: 'undo-resume', resumeId: lastUndo.resumeId })
                if (res?.resumeId) setActiveResumeId(res.resumeId)
                setDraftBaseHash(res?.baseHash || '')
              } catch (err) {
                setError(err.message)
              } finally {
                setBusy(false)
              }
            }}
          >
            {t('workbench.undoLastApply')}
          </Button>
        </div>
      )}

      {isDirty && (
        <div className="ca-sb-save-bar">
          <span className="ca-sb-muted">{t('workbench.unsaved')}</span>
          <div className="ca-sb-btn-row">
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setDraftText(resume?.text || ''); setDraftBaseHash(resume?.baseHash || ''); setDirty(false); setDirtyResumeId(resume?.id || ''); setBaseConflict(false); setError('') }}>
              {t('workbench.revertDraft')}
            </Button>
            <Button variant="primary" size="sm" disabled={busy || baseConflict} onClick={() => void handleSaveMd()}>
              {t('workbench.saveMd')}
            </Button>
          </div>
        </div>
      )}

      {loading && !resume ? (
        <div className="ca-sb-empty">{t('workbench.loading')}</div>
      ) : !resume ? (
        <div className="ca-sb-empty">
          <p>{snapshot?.resumeError || t('workbench.noResumes')}</p>
          {onOpenMainResume && <Button variant="primary" size="sm" onClick={onOpenMainResume}>{t('workbench.openInMain')}</Button>}
        </div>
      ) : mode === 'md' ? (
        <div className="ca-sb-editor-wrap">
          <textarea
            className="ca-sb-editor"
            value={editorText}
            onChange={e => { setDraftText(e.target.value); setDirty(true); setDirtyResumeId(resume.id) }}
            onKeyDown={e => {
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                e.preventDefault()
                void handleSaveMd()
              }
            }}
            spellCheck={false}
          />
        </div>
      ) : mode === 'edit' ? (
        <div className="ca-sb-rich-wrap">
          <LocalRichEditor
            key={resume.id}
            text={editorText}
            onChange={next => {
              if (next !== editorText) {
                setDraftText(next)
                setDirty(true)
                setDirtyResumeId(resume.id)
              }
            }}
            onSaveShortcut={() => void handleSaveMd()}
            disabled={busy}
          />
        </div>
      ) : (
        <div className="ca-sb-studio-stage">
          <LocalTemplatePaper
            title={resume.title}
            text={isDirty ? editorText : resume.text}
            previewingUnapplied={isDirty || resume.status !== 'approved'}
            templates={templates}
            template={localTemplate}
            onSelectTemplate={nextTpl => persistAppearance(nextTpl, localStyle)}
            styleOverrides={localStyle}
            onStyleChange={patch => {
              const merged = normalizeResumeStyle({ ...(localStyle || {}), ...patch }, localTemplate)
              persistAppearance(localTemplate, merged, { debounce: true })
            }}
            onStyleReset={() => persistAppearance(localTemplate, {})}
            resumeId={resume.id}
            pdfSupported={pdfSupported}
            beforeExport={handleBeforeExport}
            externalExportRef={paperExportRef}
            onExportState={setExportState}
          />
          {bulletLines.length > 0 && onQuoteResumeLine && (
            <details className="ca-sb-quick-details">
              <summary>{t('workbench.quickAskResumeTitle')}</summary>
              <div className="ca-sb-quick-lines">
                {bulletLines.map(line => (
                  <div key={line.lineNumber} className="ca-sb-quick-line">
                    <span className="ca-sb-quick-line-text">L{line.lineNumber}: {line.text}</span>
                    <button type="button" className="ca-sb-quote-ask" onClick={() => onQuoteResumeLine(resume, line)}>
                      {t('workbench.askResumeLineBtn')}
                    </button>
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      )}
    </div>
  )
}

export function SidebarWorkbench({
  visible = true,
  navState = null,
  onOpenPicker,
  onQuoteToChat,
  onQuoteResumeLine,
  onAttachJobForTailor,
  onResearchJob,
  onDiscoverJobs,
  onTailorResumeWithAi,
  onOpenMain,
}) {
  const { bcp47, t } = useI18n()
  const [activeTab, setActiveTab] = React.useState(navState?.tab === 'jobs' ? 'jobs' : 'resume')
  const [jobsFilter, setJobsFilter] = React.useState('')
  const [explicitJobIds, setExplicitJobIds] = React.useState(() => (Array.isArray(navState?.jobIds) ? navState.jobIds : null))
  const [explicitResumeId, setExplicitResumeId] = React.useState(() => String(navState?.resumeId || ''))
  const [focusJob, setFocusJob] = React.useState(null)
  const [resumeExportBtn, setResumeExportBtn] = React.useState(null)
  const navId = React.useId()

  React.useEffect(() => {
    if (!navState) return
    if (navState.tab === 'jobs' || navState.tab === 'resume') setActiveTab(navState.tab)
    if (Array.isArray(navState.jobIds)) {
      setExplicitJobIds(navState.jobIds)
      setJobsFilter('compare')
    } else if (navState.resetSelection) {
      setExplicitJobIds(null)
      setJobsFilter('')
    }
    if (navState.resumeId) setExplicitResumeId(navState.resumeId)
    else if (navState.resetSelection) setExplicitResumeId('')
  }, [navState?.seq, navState?.tab])

  const { snapshot, loading, error, setError, reload, postAction, silentAction } = useInspectorSnapshot({
    visible,
    jobsFilter,
    explicitJobIds,
    explicitResumeId,
  })

  const tabOptions = React.useMemo(() => [
    { value: 'resume', label: t('workbench.tabResumeShort') },
    { value: 'jobs', label: t('workbench.tabJobsShort') },
  ], [t])

  const handleSelectFilter = nextFilter => {
    setJobsFilter(nextFilter)
    if (nextFilter !== 'compare') setExplicitJobIds(null)
  }

  const handleTailorJob = job => {
    setFocusJob(job)
    setActiveTab('resume')
    onAttachJobForTailor?.(job)
  }

  return (
    <div className="ca-page ca-sb-host ca-sb-root" lang={bcp47}>
      <header className="ca-sb-topbar">
        <div className="ca-sb-topbar-left">
          <BrokerBrandEmblem size={18} />
          <SegmentedControl
            id={`${navId}-tab`}
            label={t('workbench.sidebarTitle')}
            className="ca-compact-seg"
            value={activeTab}
            options={tabOptions}
            onChange={setActiveTab}
          />
          {snapshot?.hasPendingProposal && activeTab !== 'resume' && (
            <span className="ca-sb-pending-dot" title={t('workbench.proposalTitle', { count: 1 })} aria-label={t('workbench.pending')} />
          )}
        </div>
        <div className="ca-sb-topbar-right">
          {activeTab === 'jobs' ? (
            <>
              {onDiscoverJobs && (
                <Button variant="ghost" size="sm" onClick={() => onDiscoverJobs()}>
                  {t('workbench.discoverJobsBtn')}
                </Button>
              )}
              {onOpenPicker && (
                <Button variant="ghost" size="sm" onClick={() => onOpenPicker('jobs')}>
                  {t('workbench.pickJobsBtn')}
                </Button>
              )}
              <Button variant="ghost" size="sm" onClick={() => void reload()}>
                {t('workbench.refresh')}
              </Button>
            </>
          ) : resumeExportBtn && (
            <Button variant="ghost" size="sm" disabled={resumeExportBtn.disabled} onClick={() => void resumeExportBtn.onClick()}>
              {resumeExportBtn.label}
            </Button>
          )}
          {onOpenMain && (
            <button
              type="button"
              className="ca-sb-icon-btn"
              title={t('workbench.openInMain')}
              aria-label={t('workbench.openInMain')}
              onClick={() => onOpenMain(activeTab, focusJob?.id || '')}
            >
              ↗
            </button>
          )}
        </div>
      </header>

      <div hidden={activeTab !== 'jobs'} style={activeTab === 'jobs' ? { display: 'contents' } : undefined}>
        <JobsView
          snapshot={snapshot}
          loading={loading}
          error={error}
          setError={setError}
          reload={reload}
          postAction={postAction}
          jobsFilter={jobsFilter}
          onSelectFilter={handleSelectFilter}
          onOpenPicker={onOpenPicker}
          onQuoteToChat={onQuoteToChat}
          onOpenMainJob={id => onOpenMain?.('jobs', id)}
          onTailorJob={handleTailorJob}
          onResearchJob={onResearchJob}
        />
      </div>
      <div hidden={activeTab !== 'resume'} style={activeTab === 'resume' ? { display: 'contents' } : undefined}>
        <ResumeView
          visible={visible}
          snapshot={snapshot}
          loading={loading}
          error={error}
          setError={setError}
          postAction={postAction}
          silentAction={silentAction}
          setActiveResumeId={setExplicitResumeId}
          focusJob={focusJob}
          onBackToJobs={() => setActiveTab('jobs')}
          onClearFocusJob={() => setFocusJob(null)}
          onQuoteResumeLine={onQuoteResumeLine}
          onOpenMainResume={() => onOpenMain?.('resume')}
          onTailorResumeWithAi={onTailorResumeWithAi}
          onExportCtrlChange={setResumeExportBtn}
        />
      </div>
    </div>
  )
}
