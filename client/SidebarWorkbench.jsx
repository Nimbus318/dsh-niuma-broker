import React from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { useI18n } from './i18n.jsx'
import { request } from './shared.js'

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
    if (typeof window !== 'undefined') window.addEventListener('niuma:inspector-bump', onBump)
    const timer = window.setInterval(checkVersion, 1000)
    return () => {
      window.clearInterval(timer)
      if (typeof window !== 'undefined') window.removeEventListener('niuma:inspector-bump', onBump)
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

function InspectorBridgeStrip({
  activeTab,
  snapshot,
  error,
  busy,
  editorDirty,
  selectedEditIds,
  onToggleEdit,
  onApplyProposal,
  onDismissProposal,
  onUndoApply,
  onFocusJob,
  onQuoteJob,
  onClearCompare,
}) {
  const { t } = useI18n()
  const pendingProposal = snapshot?.pendingProposal || null
  const lastUndo = snapshot?.lastUndo || null
  const jobsState = snapshot?.jobs || {}
  const compareItems = Array.isArray(jobsState.items) && jobsState.activeFilter === 'compare' ? jobsState.items : []
  const watchouts = Array.isArray(jobsState.watchouts) ? jobsState.watchouts : []
  const hasCompareBanner = Boolean(jobsState.verdict || jobsState.criteria || watchouts.length > 0 || compareItems.length > 0)

  if (activeTab === 'resume' && pendingProposal?.items?.length) {
    const rejected = Array.isArray(pendingProposal.rejected) ? pendingProposal.rejected : []
    return (
      <section className="ca-sb-bridge-card" role="region" aria-label={t('workbench.proposalTitle', { count: pendingProposal.items.length })}>
        <div className="ca-sb-bridge-head">
          <div className="ca-sb-bridge-title">
            <strong>{t('workbench.proposalTitle', { count: pendingProposal.items.length })}</strong>
            <span className="ca-sb-bridge-badge">{t('workbench.guardBadge')}</span>
          </div>
          <div className="ca-sb-bridge-actions">
            <Button variant="primary" size="sm" disabled={busy || editorDirty || selectedEditIds.length === 0} onClick={onApplyProposal}>
              {t('workbench.applySelected', { count: selectedEditIds.length })}
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={onDismissProposal}>
              {t('workbench.dismissProposal')}
            </Button>
          </div>
        </div>
        {editorDirty && <div className="ca-sb-bridge-warn" role="status">{t('workbench.saveDraftFirst')}</div>}
        {pendingProposal.summary && <p className="ca-sb-bridge-summary">{pendingProposal.summary}</p>}
        {rejected.length > 0 && (
          <div className="ca-sb-bridge-warn">{t('workbench.rejectedByGuard', { count: rejected.length })}</div>
        )}
        <div className="ca-sb-bridge-diff-list">
          {pendingProposal.items.map(item => (
            <label key={item.id} className="ca-sb-bridge-diff-item">
              <input
                type="checkbox"
                checked={selectedEditIds.includes(item.id)}
                disabled={busy}
                onChange={() => onToggleEdit(item.id)}
              />
              <div className="ca-sb-bridge-diff-body">
                <div className="ca-sb-diff-del">- {item.originalLine}</div>
                <div className="ca-sb-diff-add">+ {item.proposedLine}</div>
                {item.reason && <div className="ca-sb-diff-reason">{item.reason}</div>}
              </div>
            </label>
          ))}
        </div>
      </section>
    )
  }

  if (activeTab === 'resume' && lastUndo) {
    return (
      <div className="ca-sb-bridge-strip">
        <span>{t('workbench.appliedProposalToast')}</span>
        <div className="ca-sb-bridge-actions">
          <Button variant="ghost" size="sm" disabled={busy || editorDirty} onClick={onUndoApply}>
            {t('workbench.undoLastApply')}
          </Button>
        </div>
      </div>
    )
  }

  if (activeTab === 'jobs' && hasCompareBanner) {
    return (
      <section className="ca-sb-bridge-card">
        <div className="ca-sb-bridge-head">
          <div className="ca-sb-bridge-title">
            <strong>{t('workbench.jobsHeading')}</strong>
            {jobsState.criteria && <span className="ca-sb-bridge-badge">{jobsState.criteria}</span>}
          </div>
          <div className="ca-sb-bridge-actions">
            <Button variant="ghost" size="sm" onClick={onClearCompare}>
              {t('workbench.dismissProposal')}
            </Button>
          </div>
        </div>
        {jobsState.verdict && <p className="ca-sb-bridge-summary">{jobsState.verdict}</p>}
        {watchouts.length > 0 && (
          <div className="ca-sb-bridge-warn">{watchouts.join(' · ')}</div>
        )}
        {compareItems.length > 0 && (
          <div className="ca-sb-bridge-compare-list">
            {compareItems.map(job => {
              const title = [job.company, job.title].filter(Boolean).join(' · ') || job.id
              const fit = job.aiRow?.fit || job.matchTierLabel || ''
              const highlight = job.aiRow?.highlight || job.matchReason || ''
              const gap = job.aiRow?.gap || job.matchCaution || ''
              const citeList = (Array.isArray(job.quotes) ? job.quotes.filter(q => q?.text) : []).slice(0, 2)
              return (
                <div key={job.id} className="ca-sb-bridge-compare-item">
                  <div className="ca-sb-bridge-chips">
                    <button type="button" className="ca-sb-bridge-chip" onClick={() => onFocusJob(job.id)}>
                      {title}{fit ? ` (${fit})` : ''}
                    </button>
                  </div>
                  {highlight && <div className="ca-sb-bridge-compare-meta">+ {highlight}</div>}
                  {gap && <div className="ca-sb-bridge-warn">- {gap}</div>}
                  {citeList.length > 0 && (
                    <div className="ca-sb-bridge-quotes">
                      {citeList.map(q => (
                        <button
                          key={q.id}
                          type="button"
                          className="ca-sb-quote-btn"
                          onClick={() => onQuoteJob?.(job, q.text)}
                          title={t('workbench.askQuoteBtn')}
                        >
                          <span>“{q.text}”</span>
                          <strong>· {t('workbench.askQuoteBtn')}</strong>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </section>
    )
  }

  if (error) {
    return <div className="ca-sb-bridge-strip is-err">{error}</div>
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
  const [busy, setBusy] = React.useState(false)
  const [localNav, setLocalNav] = React.useState(navState)

  React.useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const onDirty = event => setEditorDirty(Boolean(event?.detail?.dirty))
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
    const items = snapshot?.pendingProposal?.items
    setSelectedEditIds(Array.isArray(items) ? items.filter(i => i.checked !== false).map(i => i.id) : [])
  }, [snapshot?.pendingProposal?.id])

  const cancelEditorAutosave = (clearDraft = false) => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('niuma:cancel-resume-autosave', { detail: { clearDraft } }))
    }
  }

  const notifyWorkspaceReload = (resumeId = '') => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('niuma:workspace-reload', { detail: { resumeId } }))
    }
  }

  const handleApplyProposal = async () => {
    if (!snapshot?.resume || busy || editorDirty) return
    setBusy(true)
    cancelEditorAutosave(false)
    try {
      const result = await postAction({
        type: 'apply-proposal',
        selectedIds: selectedEditIds,
        proposalId: snapshot?.pendingProposal?.id || '',
        baseHash: snapshot.resume.baseHash || '',
      })
      cancelEditorAutosave(true)
      const nextResumeId = String(result?.resumeId || snapshot.resume.id || '').trim()
      if (nextResumeId) setExplicitResumeId(nextResumeId)
      notifyWorkspaceReload(nextResumeId)
    } catch {
      // Error state and snapshot refresh are handled inside postAction
    } finally {
      setBusy(false)
    }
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

  const handleUndoApply = async () => {
    if (!snapshot?.resume || busy || editorDirty) return
    setBusy(true)
    cancelEditorAutosave(false)
    try {
      const result = await postAction({ type: 'undo-resume', resumeId: snapshot.resume.id })
      cancelEditorAutosave(true)
      const nextResumeId = String(result?.resumeId || snapshot.resume.id || '').trim()
      if (nextResumeId) setExplicitResumeId(nextResumeId)
      notifyWorkspaceReload(nextResumeId)
    } catch {
      // Handled inside postAction
    } finally {
      setBusy(false)
    }
  }

  const bumpLocalNav = patch => {
    setLocalNav(prev => ({
      seq: (prev?.seq || 0) + 1000,
      tab: patch.tab || activeTab,
      jobIds: patch.jobIds ?? null,
      resumeId: patch.resumeId ?? '',
      resetSelection: Boolean(patch.resetSelection),
    }))
  }

  const inspectorBanner = (
    <InspectorBridgeStrip
      activeTab={activeTab}
      snapshot={snapshot}
      error={error}
      busy={busy}
      editorDirty={editorDirty}
      selectedEditIds={selectedEditIds}
      onToggleEdit={id => setSelectedEditIds(cur => (cur.includes(id) ? cur.filter(x => x !== id) : [...cur, id]))}
      onApplyProposal={() => void handleApplyProposal()}
      onDismissProposal={() => void handleDismissProposal()}
      onUndoApply={() => void handleUndoApply()}
      onFocusJob={jobId => bumpLocalNav({ tab: 'jobs', jobIds: [jobId] })}
      onQuoteJob={(job, quoteText) => onQuoteJob?.(job, quoteText)}
      onClearCompare={() => {
        setExplicitJobIds(null)
        void postAction({ type: 'clear-compare' }).catch(() => {})
        bumpLocalNav({ tab: 'jobs', resetSelection: true })
        void reload()
      }}
    />
  )

  return (
    <div className="ca-sb-workbench-frame">
      {renderFullPanel?.({
        inSidebar: true,
        navState: localNav,
        onTabChange: next => setActiveTab(next),
        onStartSession: prompt => onSendPrompt?.(prompt),
        inspectorBanner,
      })}
    </div>
  )
}
