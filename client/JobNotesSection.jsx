import React from 'react'
import { JOB_NOTE_SLOTS, estimateAnnualCash, isRumorText, listFilledNoteSlots } from '../src/job-notes.mjs'
import { useI18n } from './i18n.jsx'
import { request } from './shared.js'

function translateWithFallback(t, key, zhFallback, enFallback, locale) {
  const val = t?.(key)
  if (val && val !== key) return val
  return String(locale || '').toLowerCase().startsWith('en') ? enFallback : zhFallback
}

export function resolvePublicSalaryDisplay(job, t, locale = 'zh') {
  const listedSalary = String(
    job?.listedSalary || (job?.salarySource === 'listed' ? (job?.salaryHint || job?.comp?.jd || '') : '') || '',
  ).trim()
  const jdSalary = !listedSalary
    ? String(job?.salarySource === 'jd' ? (job?.salaryHint || job?.comp?.jd || '') : (job?.comp?.jd || job?.salaryHint || '')).trim()
    : ''
  const text = listedSalary || jdSalary
  if (!text) return null
  const isListed = Boolean(listedSalary)
  const prefix = isListed
    ? translateWithFallback(t, 'jobNotes.listedPrefix', '平台标示：', 'Listed: ', locale)
    : translateWithFallback(t, 'jobNotes.jdPrefix', 'JD：', 'JD: ', locale)
  const tag = isListed
    ? translateWithFallback(t, 'jobNotes.listedSalaryTag', '平台标示', 'Listed', locale)
    : translateWithFallback(t, 'jobNotes.jdPrefix', 'JD', 'JD', locale).replace(/[:：\s]+$/u, '')
  return { text, isListed, source: isListed ? 'listed' : 'jd', prefix, tag }
}

function shortDate(iso, locale = 'zh') {
  if (!iso) return ''
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  try {
    return new Date(ms).toLocaleDateString(locale === 'en' ? 'en-US' : 'zh-CN', { month: '2-digit', day: '2-digit' })
  } catch {
    return ''
  }
}

function NoteIcon({ kind }) {
  if (kind === 'book') {
    return (
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M4.25 2.5h7.5a1 1 0 0 1 1 1v10.25l-4.75-2.6-4.75 2.6V3.5a1 1 0 0 1 1-1Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
      </svg>
    )
  }
  if (kind === 'undo') {
    return (
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M5.5 4.25 2.5 7l3 2.75" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M3 7h6.25a3.75 3.75 0 1 1 0 7.5H7.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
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

export default function JobNotesSection({ job, busy = false, focusNotes = false, onNoteMutated = null }) {
  const { t, locale } = useI18n()
  const note = job?.jobNote || null
  const slotsObj = note?.slots || {}
  const publicSalary = React.useMemo(() => resolvePublicSalaryDisplay(job, t, locale), [job, t, locale])
  const filledRows = React.useMemo(() => listFilledNoteSlots(note), [note])
  const unfilledSlots = React.useMemo(
    () => JOB_NOTE_SLOTS.filter(s => !slotsObj[s] && !note?.pendingSuggestions?.[s]),
    [slotsObj, note?.pendingSuggestions],
  )

  const [editingSlot, setEditingSlot] = React.useState('')
  const [draftValue, setDraftValue] = React.useState('')
  const [bodyOpen, setBodyOpen] = React.useState(() => Boolean(note?.body))
  const [bodyDraft, setBodyDraft] = React.useState(() => String(note?.body || ''))
  const [saving, setSaving] = React.useState(false)
  const [errorMsg, setErrorMsg] = React.useState('')
  const [focusPulse, setFocusPulse] = React.useState(false)
  const rootRef = React.useRef(null)

  React.useEffect(() => {
    setEditingSlot('')
    setDraftValue('')
    setBodyOpen(Boolean(job?.jobNote?.body))
    setBodyDraft(String(job?.jobNote?.body || ''))
    setErrorMsg('')
  }, [job?.id])

  React.useEffect(() => {
    if (!editingSlot) {
      setBodyDraft(String(note?.body || ''))
    }
  }, [note?.body, editingSlot])

  React.useEffect(() => {
    if (!focusNotes || !job?.id) return undefined
    setFocusPulse(true)
    window.requestAnimationFrame(() => {
      rootRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
    })
    const timer = window.setTimeout(() => setFocusPulse(false), 1200)
    return () => window.clearTimeout(timer)
  }, [focusNotes, job?.id])

  if (!job?.id) return null

  const mutateNote = async payload => {
    if (saving || busy) return null
    setSaving(true)
    setErrorMsg('')
    try {
      const res = await request('inspector-action', { jobId: job.id, ...payload }, undefined, { locale })
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('niuma:inspector-bump'))
        window.dispatchEvent(new CustomEvent('niuma:workspace-reload', { detail: {} }))
      }
      onNoteMutated?.(res?.result || null)
      return res?.result || null
    } catch (err) {
      setErrorMsg(err?.message || t('jobNotes.saveFailed'))
      return null
    } finally {
      setSaving(false)
    }
  }

  const startEdit = (slot, currentText = '') => {
    setEditingSlot(slot)
    setDraftValue(currentText)
    setErrorMsg('')
  }

  const submitSlot = async (slot, textOverride = null) => {
    const val = String(textOverride ?? draftValue).trim()
    const ok = await mutateNote({ type: 'update-job-note', slot, text: val, clear: !val })
    if (ok) {
      setEditingSlot('')
      setDraftValue('')
    }
  }

  const submitBody = async () => {
    const cur = String(note?.body || '')
    if (bodyDraft === cur) return
    await mutateNote({ type: 'update-job-note', body: bodyDraft })
  }

  const activeAddingSlot = editingSlot && !slotsObj[editingSlot] && !note?.pendingSuggestions?.[editingSlot] ? editingSlot : ''

  return (
    <section
      ref={rootRef}
      className={`ca-jd-notes-card${focusPulse ? ' is-focused' : ''}`}
      aria-label={t('jobNotes.sectionTitle')}
    >
      <div className="ca-jd-notes-head">
        <div className="ca-jd-notes-head-title">
          <span className="ca-jd-notes-head-icon"><NoteIcon kind="book" /></span>
          <strong>{t('jobNotes.sectionTitle')}</strong>
          {filledRows.length > 0 && <span className="ca-jd-notes-count">{filledRows.length}</span>}
        </div>
        {Array.isArray(note?.log) && note.log.length > 0 && (
          <button
            type="button"
            className="ca-jd-notes-undo-btn"
            disabled={saving || !!busy}
            onClick={() => void mutateNote({ type: 'undo-job-note' })}
          >
            <NoteIcon kind="undo" />
            <span>{t('jobNotes.undo')}</span>
          </button>
        )}
      </div>

      {(filledRows.length > 0 || publicSalary) && (
        <div className="ca-jd-notes-list">
          {filledRows.map(row => {
            const isEditing = editingSlot === row.slot
            const isUnknown = row.status === 'unknown'
            const cash = row.slot === 'comp' && !isUnknown && row.parsed
              ? estimateAnnualCash(row.parsed, locale)
              : ''
            const dateStr = shortDate(row.at, locale)
            const sourceTag = row.text
              ? `${row.source === 'manual' ? t('jobNotes.sourceManual') : t('jobNotes.sourceChat')}${dateStr ? ` ${dateStr}` : ''}`
              : ''

            return (
              <div key={row.slot} className="ca-jd-notes-row">
                <span className="ca-jd-notes-label">{t(`jobNotes.slot.${row.slot}`)}</span>
                <div className="ca-jd-notes-val-wrap">
                  {isEditing ? (
                    <div className="ca-jd-notes-inline-edit">
                      <input
                        type="text"
                        className="ca-input ca-jd-notes-input"
                        maxLength={60}
                        autoFocus
                        value={draftValue}
                        placeholder={t(`jobNotes.placeholder.${row.slot}`)}
                        onChange={e => setDraftValue(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === 'Enter') { e.preventDefault(); void submitSlot(row.slot) }
                          if (e.key === 'Escape') { e.preventDefault(); setEditingSlot('') }
                        }}
                      />
                      <button type="button" className="ca-jd-notes-mini-btn is-primary" disabled={saving} onClick={() => void submitSlot(row.slot)}>
                        {t('common.save')}
                      </button>
                      <button type="button" className="ca-jd-notes-mini-btn is-ghost" disabled={saving} onClick={() => setEditingSlot('')}>
                        {t('common.cancel')}
                      </button>
                    </div>
                  ) : (
                    <div className="ca-jd-notes-val-line">
                      {row.text ? (
                        <button
                          type="button"
                          className={`ca-jd-notes-val-btn${isUnknown ? ' is-unknown' : ''}${row.rumor || isRumorText(row.text) ? ' is-rumor' : ''}`}
                          onClick={() => startEdit(row.slot, isUnknown ? '' : row.text)}
                          title={row.said ? `${row.said} · ${t('jobNotes.clickToEdit')}` : t('jobNotes.clickToEdit')}
                        >
                          <span>{row.text}</span>
                          <span className="ca-jd-notes-edit-pen"><NoteIcon kind="pen" /></span>
                        </button>
                      ) : null}
                      {cash && (
                        <span className="ca-jd-notes-cash">
                          <span>≈ {cash}</span>
                          <span className="ca-tip-anchor">
                            <button type="button" className="ca-jd-notes-info" aria-label={t('jobNotes.cashFormulaNote')}>ⓘ</button>
                            <span className="ca-tip-pop" role="tooltip">{t('jobNotes.cashFormulaNote')}</span>
                          </span>
                        </span>
                      )}
                      {(sourceTag || row.text) && (
                        <span className="ca-jd-notes-row-end">
                          {sourceTag && <span className="ca-jd-notes-meta">{sourceTag}</span>}
                          {row.text && (
                            <button
                              type="button"
                              className="ca-jd-notes-clear"
                              disabled={saving || !!busy}
                              aria-label={t('jobNotes.clearSlot')}
                              title={t('jobNotes.clearSlot')}
                              onClick={() => void mutateNote({ type: 'update-job-note', slot: row.slot, clear: true })}
                            >
                              <NoteIcon kind="close" />
                            </button>
                          )}
                        </span>
                      )}
                    </div>
                  )}

                  {row.slot === 'comp' && publicSalary && (
                    <div className="ca-jd-notes-meta" data-public-salary-source={publicSalary.source}>
                      {`${publicSalary.prefix}${publicSalary.text}`}
                    </div>
                  )}

                  {row.pendingSuggestion && (
                    <div className="ca-jd-notes-suggest">
                      <span className="ca-jd-notes-suggest-dot" aria-hidden="true" />
                      <span className="ca-jd-notes-suggest-copy">
                        <span>{t('jobNotes.pendingPrefix')} </span>
                        <strong>{row.pendingSuggestion.text}</strong>
                      </span>
                      <div className="ca-jd-notes-suggest-actions">
                        <button
                          type="button"
                          className="ca-jd-notes-mini-btn is-primary"
                          disabled={saving || !!busy}
                          onClick={() => void mutateNote({
                            type: 'accept-job-note-suggestion',
                            slot: row.slot,
                            expectedAt: row.pendingSuggestion.at || '',
                            expectedText: row.pendingSuggestion.text || '',
                          })}
                        >
                          {t('jobNotes.replaceAction')}
                        </button>
                        <button
                          type="button"
                          className="ca-jd-notes-mini-btn is-ghost"
                          disabled={saving || !!busy}
                          aria-label={t('common.dismiss')}
                          onClick={() => void mutateNote({
                            type: 'dismiss-job-note-suggestion',
                            slot: row.slot,
                            expectedAt: row.pendingSuggestion.at || '',
                            expectedText: row.pendingSuggestion.text || '',
                          })}
                        >
                          {t('jobNotes.dismissAction')}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )
          })}
          {!slotsObj.comp && publicSalary && (
            <div key="__public-salary" className="ca-jd-notes-row" data-public-salary-source={publicSalary.source}>
              <span className="ca-jd-notes-label">{t('jobNotes.slot.comp')}</span>
              <div className="ca-jd-notes-val-wrap">
                <div className="ca-jd-notes-val-line">
                  <span className="ca-jd-notes-meta">{`${publicSalary.prefix}${publicSalary.text}`}</span>
                  <span className="ca-jd-notes-row-end">
                    <span className="ca-jd-notes-meta">{publicSalary.tag}</span>
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {activeAddingSlot && (
        <div className="ca-jd-notes-row is-adding">
          <span className="ca-jd-notes-label">{t(`jobNotes.slot.${activeAddingSlot}`)}</span>
          <div className="ca-jd-notes-inline-edit">
            <input
              type="text"
              className="ca-input ca-jd-notes-input"
              maxLength={60}
              autoFocus
              value={draftValue}
              placeholder={t(`jobNotes.placeholder.${activeAddingSlot}`)}
              onChange={e => setDraftValue(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') { e.preventDefault(); void submitSlot(activeAddingSlot) }
                if (e.key === 'Escape') { e.preventDefault(); setEditingSlot('') }
              }}
            />
            <button type="button" className="ca-jd-notes-mini-btn is-primary" disabled={saving} onClick={() => void submitSlot(activeAddingSlot)}>
              {t('common.save')}
            </button>
            <button type="button" className="ca-jd-notes-mini-btn is-ghost" disabled={saving} onClick={() => setEditingSlot('')}>
              {t('common.cancel')}
            </button>
          </div>
        </div>
      )}

      <div className="ca-jd-notes-chips">
        {unfilledSlots.length > 0 && <span className="ca-jd-notes-add-prefix">{t('jobNotes.addPrefix')}</span>}
        {unfilledSlots.map(slot => (
          <button
            key={slot}
            type="button"
            className="ca-jd-notes-chip"
            disabled={saving || !!busy}
            onClick={() => startEdit(slot, '')}
          >
            {t(`jobNotes.slot.${slot}`)}
          </button>
        ))}
        <button
          type="button"
          className={`ca-jd-notes-chip is-body-toggle${bodyOpen ? ' is-active' : ''}`}
          aria-expanded={bodyOpen}
          onClick={() => setBodyOpen(v => !v)}
        >
          {note?.body ? t('jobNotes.bodyToggleHas') : t('jobNotes.bodyToggle')}
        </button>
      </div>

      {bodyOpen && (
        <div className="ca-jd-notes-body-wrap">
          <textarea
            className="ca-input ca-jd-notes-textarea"
            rows={2}
            maxLength={4000}
            value={bodyDraft}
            placeholder={t('jobNotes.bodyPlaceholder')}
            onChange={e => setBodyDraft(e.target.value)}
            onBlur={() => void submitBody()}
            onKeyDown={e => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault()
                void submitBody()
              }
            }}
          />
        </div>
      )}

      {errorMsg && <p className="ca-jd-notes-err" role="alert">{errorMsg}</p>}
    </section>
  )
}
