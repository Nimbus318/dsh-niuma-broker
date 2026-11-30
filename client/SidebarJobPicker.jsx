import React from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import CompanyAvatar from './CompanyAvatar.jsx'
import { BrokerBrandEmblem } from './Emblems.jsx'
import { Icon } from './ResumeLibrary.jsx'
import { useI18n } from './i18n.jsx'
import { request } from './shared.js'

const MAX_MULTI_JOBS = 5

export function SidebarJobPicker({
  open,
  initialKind = 'jobs',
  onClose,
  onInsertJobs,
  onInsertResume,
  onOpenSidebar,
}) {
  const { locale, bcp47, t } = useI18n()
  const [kind, setKind] = React.useState(initialKind === 'resume' ? 'resume' : 'jobs')
  const [query, setQuery] = React.useState('')
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState('')
  const [data, setData] = React.useState({ jobs: [], resumes: [] })
  const [selectedJobIds, setSelectedJobIds] = React.useState([])
  const [selectedResumeId, setSelectedResumeId] = React.useState('')
  const inputRef = React.useRef(null)

  React.useEffect(() => {
    if (!open) return undefined
    setKind(initialKind === 'resume' ? 'resume' : 'jobs')
    setError('')
    setSelectedJobIds([])
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20)
    const onKeyDown = event => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose?.()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, initialKind, onClose])

  React.useEffect(() => {
    if (!open) return undefined
    const controller = new AbortController()
    let active = true
    const timer = window.setTimeout(async () => {
      setLoading(true)
      try {
        const res = await request(`inspector?view=picker&q=${encodeURIComponent(query.trim())}`, null, controller.signal, { locale })
        if (!active) return
        setData({ jobs: res.jobs || [], resumes: res.resumes || [] })
        setSelectedResumeId(cur => cur || res.resumes?.[0]?.id || '')
        setError('')
      } catch (err) {
        if (active && err.name !== 'AbortError') setError(err.message || t('workbench.loadFailed'))
      } finally {
        if (active) setLoading(false)
      }
    }, query ? 120 : 0)
    return () => {
      active = false
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [open, query, locale, t])

  if (!open || typeof document === 'undefined') return null

  const toggleJob = id => {
    setSelectedJobIds(prev => {
      if (prev.includes(id)) return prev.filter(x => x !== id)
      if (prev.length >= MAX_MULTI_JOBS) return prev
      return [...prev, id]
    })
  }

  const chosenJobs = (data.jobs || []).filter(j => selectedJobIds.includes(j.id))
  const chosenResume = (data.resumes || []).find(r => r.id === selectedResumeId) || data.resumes?.[0] || null

  const groups = [
    { key: 'pinned', label: t('workbench.groupPinned'), items: (data.jobs || []).filter(j => j.pinned) },
    { key: 'progress', label: t('workbench.groupProgress'), items: (data.jobs || []).filter(j => !j.pinned && j.hasProgress) },
    { key: 'open', label: t('workbench.groupOpen'), items: (data.jobs || []).filter(j => !j.pinned && !j.hasProgress && !j.closed) },
    { key: 'closed', label: t('workbench.groupClosed'), items: (data.jobs || []).filter(j => !j.pinned && !j.hasProgress && j.closed) },
  ].filter(g => g.items.length > 0)

  return createPortal(
    <div className="ca-page ca-sb-host ca-sb-picker-backdrop" lang={bcp47} role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) onClose?.() }}>
      <div className="ca-sb-picker" role="dialog" aria-modal="true" aria-label={t('workbench.pickerTitle')}>
        <div className="ca-sb-picker-head">
          <div className="ca-sb-head-title">
            <BrokerBrandEmblem size={18} />
            <div className="ca-sb-seg">
              <button type="button" className={kind === 'jobs' ? 'is-active' : ''} onClick={() => setKind('jobs')}>
                {t('workbench.tabJobs')}
              </button>
              <button type="button" className={kind === 'resume' ? 'is-active' : ''} onClick={() => setKind('resume')}>
                {t('workbench.tabResume')}
              </button>
            </div>
          </div>
          <button type="button" className="ca-sb-close" onClick={() => onClose?.()} aria-label={t('common.close')}>×</button>
        </div>

        <div className="ca-sb-picker-search">
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={kind === 'jobs' ? t('workbench.searchJobsPlaceholder') : t('workbench.searchResumePlaceholder')}
          />
          {kind === 'jobs' && <span className="ca-sb-picker-limit">{selectedJobIds.length}/{MAX_MULTI_JOBS}</span>}
        </div>

        {error && <div className="ca-sb-error">{error}</div>}

        <div className="ca-sb-picker-list">
          {loading && !data.jobs.length && !data.resumes.length && <div className="ca-sb-muted">{t('workbench.loading')}</div>}
          {kind === 'jobs' ? (
            groups.length === 0 && !loading ? <div className="ca-sb-muted">{t('workbench.noJobs')}</div> : groups.map(group => (
              <div key={group.key} className="ca-sb-picker-group">
                <div className="ca-sb-picker-group-label">{group.label}</div>
                {group.items.map(job => {
                  const checked = selectedJobIds.includes(job.id)
                  const disabled = !checked && selectedJobIds.length >= MAX_MULTI_JOBS
                  return (
                    <button
                      type="button"
                      key={job.id}
                      disabled={disabled}
                      className={`ca-sb-picker-row${checked ? ' is-selected' : ''}`}
                      onClick={() => toggleJob(job.id)}
                    >
                      <span className={`ca-sb-check${checked ? ' is-checked' : ''}`}>{checked ? '✓' : ''}</span>
                      <CompanyAvatar company={job.company} url={job.url} size={28} />
                      <span className="ca-sb-picker-main">
                        <span className="ca-sb-picker-title">{job.company ? `${job.company} · ` : ''}{job.title}</span>
                        <span className="ca-sb-picker-sub">
                          {[job.matchTierLabel, job.location, job.stage !== 'discovered' ? job.stageLabel : '', job.sourceSite].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
            ))
          ) : (
            (data.resumes || []).length === 0 && !loading ? <div className="ca-sb-muted">{t('workbench.noResumes')}</div> : (data.resumes || []).map(res => {
              const active = chosenResume?.id === res.id
              return (
                <button
                  type="button"
                  key={res.id}
                  className={`ca-sb-picker-row${active ? ' is-selected' : ''}`}
                  onClick={() => setSelectedResumeId(res.id)}
                >
                  <span className={`ca-sb-radio${active ? ' is-checked' : ''}`} />
                  <span className="ca-sb-picker-doc-ic"><Icon name="file" size={16} /></span>
                  <span className="ca-sb-picker-main">
                    <span className="ca-sb-picker-title">{res.title}</span>
                    <span className="ca-sb-picker-sub">{[res.isDefault ? t('workbench.defaultResume') : '', res.status === 'approved' ? t('workbench.approved') : t('workbench.pending')].filter(Boolean).join(' · ')}</span>
                  </span>
                </button>
              )
            })
          )}
        </div>

        <div className="ca-sb-picker-foot">
          {kind === 'jobs' ? (
            <>
              <Button variant="ghost" size="sm" disabled={chosenJobs.length === 0} onClick={() => { onOpenSidebar?.('jobs', chosenJobs); onClose?.() }}>
                {t('workbench.openInSidebar')}
              </Button>
              <Button variant="primary" size="sm" disabled={chosenJobs.length === 0} onClick={() => { onInsertJobs?.(chosenJobs); onClose?.() }}>
                {t('workbench.insertJobsCount', { count: chosenJobs.length })}
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" size="sm" disabled={!chosenResume} onClick={() => { onOpenSidebar?.('resume', chosenResume); onClose?.() }}>
                {t('workbench.previewInSidebar')}
              </Button>
              <Button variant="primary" size="sm" disabled={!chosenResume} onClick={() => { onInsertResume?.(chosenResume); onClose?.() }}>
                {t('workbench.insertResume')}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
