import React from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { useI18n } from './i18n.jsx'
import { isSidebarGuideAutoSeenHeld, request, SIDEBAR_ENTRY_GUIDE_KEY } from './shared.js'
import { getActiveProfileKey, subscribeProfileChange, writeProfileLocal } from './profile-storage.js'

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
  const hasBanner = Boolean(jobsState.verdict || jobsState.criteria || watchouts.length > 0 || compareItems.length > 0)
  return { jobsState, compareItems, watchouts, hasBanner }
}

function InspectorBridgeStrip({
  activeTab,
  compareState,
  error,
  onFocusJob,
  onQuoteJob,
  onClearCompare,
}) {
  const { t } = useI18n()
  const { jobsState, compareItems, watchouts, hasBanner: hasCompareBanner } = compareState
  const [collapsed, setCollapsed] = React.useState(false)
  const compareKey = JSON.stringify([jobsState.criteria || '', jobsState.verdict || '', watchouts, compareItems])
  React.useEffect(() => {
    setCollapsed(false)
  }, [compareKey])

  if (activeTab === 'jobs' && hasCompareBanner) {
    return (
      <section className={`ca-sb-bridge-card${collapsed ? ' is-collapsed' : ''}`}>
        <div className="ca-sb-bridge-head">
          <div className="ca-sb-bridge-title">
            <strong>{t('workbench.jobsHeading')}</strong>
            {jobsState.criteria && <span className="ca-sb-bridge-badge">{jobsState.criteria}</span>}
          </div>
          <div className="ca-sb-bridge-actions">
            <Button variant="ghost" size="sm" aria-expanded={!collapsed} onClick={() => setCollapsed(v => !v)}>
              {collapsed ? t('common.expand') : t('common.collapse')}
            </Button>
            <Button variant="ghost" size="sm" onClick={onClearCompare}>
              {t('common.close')}
            </Button>
          </div>
        </div>
        {!collapsed && <>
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
                            <span className="ca-sb-quote-text">“{q.text}”</span>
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
        </>}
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
