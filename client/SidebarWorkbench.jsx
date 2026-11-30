import React from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { useI18n } from './i18n.jsx'
import { profileRequestHeaders } from './profile-storage.js'
import { download, request, validatedLink } from './shared.js'

const LOCAL_PREVIEW_DEBOUNCE_MS = 180

function useInspectorSnapshot({ visible = true, initialIntent = 'jobs', explicitJobIds = null, explicitResumeId = '' }) {
  const { locale, t } = useI18n()
  const [snapshot, setSnapshot] = React.useState(null)
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState('')
  const versionRef = React.useRef(0)

  const jobIdsKey = Array.isArray(explicitJobIds) ? explicitJobIds.join(',') : ''

  const loadSnapshot = React.useCallback(async (signal = undefined) => {
    try {
      const qs = new URLSearchParams({ view: 'snapshot', intent: initialIntent })
      if (jobIdsKey) qs.set('jobIds', jobIdsKey)
      if (explicitResumeId) qs.set('resumeId', explicitResumeId)
      const data = await request(`inspector?${qs.toString()}`, null, signal, { locale })
      versionRef.current = Number(data?.version || 0)
      setSnapshot(data)
      setError('')
    } catch (err) {
      if (err.name !== 'AbortError') setError(err.message || t('workbench.loadFailed'))
    } finally {
      setLoading(false)
    }
  }, [initialIntent, jobIdsKey, explicitResumeId, locale, t])

  React.useEffect(() => {
    if (!visible) return undefined
    const controller = new AbortController()
    void loadSnapshot(controller.signal)

    const checkVersion = async () => {
      if (typeof document !== 'undefined' && document.hidden) return
      try {
        const res = await request('inspector?view=version', null, controller.signal, { locale })
        if (Number(res?.version || 0) !== versionRef.current) {
          void loadSnapshot(controller.signal)
        }
      } catch {}
    }

    const onBump = () => { void loadSnapshot(controller.signal) }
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
    await loadSnapshot()
    return res?.result
  }, [loadSnapshot, locale])

  return { snapshot, loading, error, setError, reload: loadSnapshot, postAction }
}

export function SidebarJobsTab({
  visible = true,
  explicitJobIds = null,
  onOpenPicker,
  onQuoteToChat,
  onOpenMainJob,
  onSwitchToResume,
}) {
  const { t } = useI18n()
  const { snapshot, loading, error, setError, reload, postAction } = useInspectorSnapshot({
    visible,
    initialIntent: 'jobs',
    explicitJobIds,
  })
  const [busyId, setBusyId] = React.useState('')

  const jobsState = snapshot?.jobs || {}
  const items = Array.isArray(jobsState.items) ? jobsState.items : []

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
    <div className="ca-sb-root">
      <div className="ca-sb-head">
        <div className="ca-sb-head-title">
          <strong>{t('workbench.jobsHeading')}</strong>
          <span className="ca-sb-badge">{t('workbench.jobsCount', { count: items.length })}</span>
        </div>
        <div className="ca-sb-head-actions">
          {onOpenPicker && <Button variant="ghost" size="sm" onClick={() => onOpenPicker('jobs')}>{t('workbench.pickJobsBtn')}</Button>}
          <Button variant="ghost" size="sm" onClick={() => void reload()}>{t('workbench.refresh')}</Button>
        </div>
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

      {loading && !snapshot ? (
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
            return (
              <article key={job.id} className="ca-sb-card">
                <div className="ca-sb-card-head">
                  <div>
                    <div className="ca-sb-card-company">{job.company || t('workbench.unknownCompany')}</div>
                    <h3 className="ca-sb-card-title">{job.title}</h3>
                  </div>
                  <div className="ca-sb-pill-row">
                    <span className="ca-sb-pill is-stage">{job.stageLabel}</span>
                    {job.aiRow?.fit && <span className="ca-sb-pill is-fit">{job.aiRow.fit}</span>}
                  </div>
                </div>

                <dl className="ca-sb-facts">
                  <div><dt>{t('workbench.fieldLocation')}</dt><dd>{job.location || '—'}</dd></div>
                  <div><dt>{t('workbench.fieldSalary')}</dt><dd>{job.salaryHint || t('workbench.salaryUnlisted')}</dd></div>
                  <div><dt>{t('workbench.fieldSource')}</dt><dd>{job.sourceSite || '—'}</dd></div>
                </dl>

                {job.missingFlags?.length > 0 && (
                  <div className="ca-sb-flags">
                    {job.missingFlags.map(f => <span key={f} className="ca-sb-flag">{f}</span>)}
                  </div>
                )}

                {(job.aiRow?.highlight || job.aiRow?.gap) && (
                  <div className="ca-sb-ai-notes">
                    {job.aiRow.highlight && <div className="ca-sb-note is-plus"><strong>+</strong> {job.aiRow.highlight}</div>}
                    {job.aiRow.gap && <div className="ca-sb-note is-gap"><strong>△</strong> {job.aiRow.gap}</div>}
                  </div>
                )}

                {job.quotes?.length > 0 && (
                  <div className="ca-sb-quotes">
                    <div className="ca-sb-subhead">{t('workbench.jdQuotesTitle')}</div>
                    {job.quotes.map(q => (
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
                  </div>
                )}

                <div className="ca-sb-card-actions">
                  <Button variant="ghost" size="sm" disabled={busyId === job.id} onClick={() => void togglePin(job)}>
                    {job.pinned ? t('workbench.unpin') : t('workbench.pin')}
                  </Button>
                  {safeUrl && (
                    <a className="ca-sb-link-btn" href={safeUrl} target="_blank" rel="noreferrer noopener">
                      {t('workbench.openSource')}
                    </a>
                  )}
                  {onSwitchToResume && (
                    <Button variant="ghost" size="sm" onClick={() => onSwitchToResume(job)}>
                      {t('workbench.tailorThisJob')}
                    </Button>
                  )}
                  {onOpenMainJob && (
                    <Button variant="ghost" size="sm" onClick={() => onOpenMainJob(job.id)}>
                      {t('workbench.openInMain')}
                    </Button>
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

export function SidebarResumeTab({
  visible = true,
  explicitResumeId = '',
  onQuoteResumeLine,
  onOpenMainResume,
}) {
  const { locale, t } = useI18n()
  const [activeResumeId, setActiveResumeId] = React.useState(explicitResumeId)
  React.useEffect(() => {
    setActiveResumeId(explicitResumeId)
  }, [explicitResumeId])
  const { snapshot, loading, error, setError, postAction } = useInspectorSnapshot({
    visible,
    initialIntent: 'resume',
    explicitResumeId: activeResumeId,
  })
  const [mode, setMode] = React.useState('preview')
  const [resumesList, setResumesList] = React.useState([])
  const [draftText, setDraftText] = React.useState('')
  const [draftBaseHash, setDraftBaseHash] = React.useState('')
  const [dirty, setDirty] = React.useState(false)
  const [dirtyResumeId, setDirtyResumeId] = React.useState('')
  const [baseConflict, setBaseConflict] = React.useState(false)
  const [selectedEditIds, setSelectedEditIds] = React.useState([])
  const [previewHtml, setPreviewHtml] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [toast, setToast] = React.useState('')

  const resume = snapshot?.resume || null
  const pendingProposal = snapshot?.pendingProposal || null
  const lastUndo = snapshot?.lastUndo || null

  React.useEffect(() => {
    if (!visible) return undefined
    let active = true
    void request('inspector?view=picker', null, undefined, { locale }).then(res => {
      if (active) setResumesList(res?.resumes || [])
    }).catch(() => {})
    return () => { active = false }
  }, [visible, snapshot?.version, locale])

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

  React.useEffect(() => {
    if (!visible || !resume || mode !== 'preview') return undefined
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      try {
        const res = await request('local-preview', {
          id: dirty ? undefined : resume.id,
          title: resume.title,
          text: dirty ? draftText : resume.text,
          template: resume.template || 'onyx',
          ...(resume.style ? { style: resume.style } : {}),
        }, controller.signal, { locale })
        setPreviewHtml(res?.result?.html || '')
      } catch {}
    }, LOCAL_PREVIEW_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [visible, mode, resume?.id, resume?.baseHash, resume?.template, dirty, draftText, locale])

  const showToast = msg => {
    setToast(msg)
    window.setTimeout(() => setToast(cur => cur === msg ? '' : cur), 3000)
  }

  const saveMarkdown = async ({ forceOverwrite = false } = {}) => {
    if (!resume) return
    setBusy(true)
    setError('')
    try {
      const res = await postAction({
        type: 'save-resume-md',
        resumeId: resume.id,
        text: draftText,
        baseHash: draftBaseHash || resume.baseHash,
        ...(forceOverwrite ? { forceOverwrite: true } : {}),
      })
      if (res?.resumeId) setActiveResumeId(res.resumeId)
      setDraftBaseHash(res?.baseHash || '')
      setDirty(false)
      setDirtyResumeId(res?.resumeId || resume.id)
      setBaseConflict(false)
      showToast(t('workbench.savedToast'))
    } catch (err) {
      if (err?.code === 'REVISION_CHANGED') setBaseConflict(true)
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }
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

  const handleExportPdf = async () => {
    if (!resume) return
    setBusy(true)
    setError('')
    try {
      let targetId = resume.id
      if (resume.status !== 'approved') {
        const approvedRes = await postAction({ type: 'approve-resume', resumeId: resume.id })
        targetId = approvedRes?.resume?.id || targetId
      }
      const response = await fetch('api/career-agent/export-pdf', {
        method: 'POST',
        credentials: 'same-origin',
        headers: profileRequestHeaders({
          'content-type': 'application/json',
          'x-career-locale': locale,
        }),
        body: JSON.stringify({
          id: targetId,
          template: resume.template || 'onyx',
          ...(resume.style ? { style: resume.style } : {}),
        }),
      })
      if (!response.ok) {
        const errData = await response.json().catch(() => null)
        throw new Error(errData?.error || t('workbench.exportFailed'))
      }
      const blob = await response.blob()
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `${(resume.title || 'resume').replace(/[\\/:*?"<>|]/gu, '')}.pdf`
      anchor.click()
      setTimeout(() => URL.revokeObjectURL(url), 5000)
      showToast(t('workbench.pdfExportedToast'))
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const bulletLines = React.useMemo(
    () => (resume?.lines || []).filter(l => /^\s*[-*•]\s+\S/.test(l.text)).slice(0, 10),
    [resume?.lines],
  )

  return (
    <div className="ca-sb-root">
      <div className="ca-sb-head">
        <div className="ca-sb-head-title">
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
          ) : <strong>{t('workbench.tabResume')}</strong>}
          {resume && (
            <span className={`ca-sb-badge ${dirty ? 'is-dirty' : resume.status === 'approved' ? 'is-ok' : 'is-pending'}`}>
              {dirty ? t('workbench.unsaved') : resume.status === 'approved' ? t('workbench.approved') : t('workbench.pending')}
            </span>
          )}
        </div>
        <div className="ca-sb-head-actions">
          <div className="ca-sb-seg">
            <button type="button" className={mode === 'preview' ? 'is-active' : ''} onClick={() => setMode('preview')}>
              {t('workbench.previewMode')}
            </button>
            <button type="button" className={mode === 'md' ? 'is-active' : ''} onClick={() => setMode('md')}>
              MD
            </button>
          </div>
          {resume && (
            <Button variant="ghost" size="sm" disabled={busy || dirty} onClick={() => void handleExportPdf()}>
              {resume.status === 'approved' ? t('workbench.exportPdf') : t('workbench.approveAndExport')}
            </Button>
          )}
        </div>
      </div>

      {toast && <div className="ca-sb-toast">{toast}</div>}
      {error && <div className="ca-sb-error">{error}</div>}
      {baseConflict && (
        <div className="ca-sb-conflict">
          <span>{t('workbench.concurrentConflict')}</span>
          <div className="ca-sb-btn-row">
            <Button variant="ghost" size="sm" onClick={() => { setDraftText(resume?.text || ''); setDraftBaseHash(resume?.baseHash || ''); setDirty(false); setBaseConflict(false); setError('') }}>
              {t('workbench.reloadLatest')}
            </Button>
            {mode === 'md' && (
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
            <Button variant="primary" size="sm" disabled={busy || dirty || selectedEditIds.length === 0} onClick={() => void handleApplyProposal()}>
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

      {loading && !snapshot ? (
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
            value={draftText}
            onChange={e => { setDraftText(e.target.value); setDirty(true) }}
            onKeyDown={e => {
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                e.preventDefault()
                void handleSaveMd()
              }
            }}
            spellCheck={false}
          />
          <div className="ca-sb-editor-foot">
            <Button variant="ghost" size="sm" disabled={busy || !dirty} onClick={() => { setDraftText(resume.text || ''); setDraftBaseHash(resume.baseHash || ''); setDirty(false); setBaseConflict(false); setError('') }}>
              {t('workbench.revertDraft')}
            </Button>
            <Button variant="primary" size="sm" disabled={busy || !dirty || baseConflict} onClick={() => void handleSaveMd()}>
              {t('workbench.saveMd')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="ca-sb-preview-wrap">
          {previewHtml ? (
            <iframe
              className="ca-sb-preview-frame"
              title={resume.title}
              srcDoc={previewHtml}
              sandbox="allow-same-origin"
            />
          ) : (
            <pre className="ca-sb-raw-fallback">{resume.text}</pre>
          )}
          {bulletLines.length > 0 && onQuoteResumeLine && (
            <div className="ca-sb-quick-lines">
              <div className="ca-sb-subhead">{t('workbench.quickAskResumeTitle')}</div>
              {bulletLines.map(line => (
                <div key={line.lineNumber} className="ca-sb-quick-line">
                  <span className="ca-sb-quick-line-text">L{line.lineNumber}: {line.text}</span>
                  <button type="button" className="ca-sb-quote-ask" onClick={() => onQuoteResumeLine(resume, line)}>
                    {t('workbench.askResumeLineBtn')}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
