import React from 'react'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import { useI18n } from './i18n.jsx'
import { stripBulletPrefix, stripMarkdownInline } from './shared.js'

/** Chevron icon shared by collapsible editorial review cards. */
export function ReviewChevron() {
  return (
    <svg className="ca-review-chevron" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M6 4l4 4-4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** Collapsible Notion/Apple editorial card frame shared across proposal & review panels. */
export function EditorialReviewCard({
  cardRef = null,
  open,
  onToggleOpen,
  surface = undefined,
  ariaLabel = undefined,
  title,
  headerTags = null,
  barSub = null,
  headerRight = null,
  footHint = '',
  footActions = null,
  children,
}) {
  return (
    <section
      ref={cardRef}
      className={`ca-review-card${open ? ' is-open' : ''}`}
      data-surface={surface}
      role={ariaLabel ? 'region' : undefined}
      aria-label={ariaLabel}
    >
      <div className="ca-review-bar">
        <button type="button" className="ca-review-bar-toggle" aria-expanded={open} onClick={onToggleOpen}>
          <ReviewChevron />
          <span className="ca-review-bar-title">{title}</span>
          {headerTags}
          {!open && barSub}
        </button>
        {headerRight}
      </div>
      <div className="ca-review-collapse" aria-hidden={!open}>
        <div className="ca-review-collapse-inner">
          {children}
          {footActions && (
            <div className="ca-review-staged-foot">
              <span className="ca-review-staged-foot-hint">{footHint}</span>
              <div className="ca-review-staged-foot-actions">{footActions}</div>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}

/** Shared single diff row inside collapsible editorial review cards. */
export function EditorialReviewRow({
  rank,
  kept = true,
  kindLabel,
  kindClass = 'is-edit',
  badges = null,
  reason = '',
  toggle = null,
  onClick,
  dataAttr = null,
  children,
}) {
  return (
    <div className="ca-ed-row" data-excluded={!kept || undefined} onClick={onClick} {...dataAttr}>
      <span className="ca-ed-rank" aria-hidden="true">{String(rank).padStart(2, '0')}</span>
      <div className="ca-ed-body">
        <div className="ca-ed-row-head">
          <span className={`ca-ed-kind${kindClass ? ` ${kindClass}` : ''}`}>{kindLabel}</span>
          {badges}
          {reason && <span className="ca-ed-reason" title={reason}>{reason}</span>}
          {toggle && (
            <button
              type="button"
              className={`ca-ed-toggle${toggle.extraClass ? ` ${toggle.extraClass}` : ''}${kept ? ' is-kept' : ''}`}
              aria-pressed={kept}
              disabled={toggle.disabled}
              onClick={event => {
                event.stopPropagation()
                toggle.onToggle?.()
              }}
            >
              {toggle.label}
            </button>
          )}
        </div>
        {children}
      </div>
    </div>
  )
}

function computeSpanDelta(before, after) {
  if (before === after) return { changed: false }
  let start = 0
  const minLen = Math.min(before.length, after.length)
  while (start < minLen && before[start] === after[start]) start += 1
  let end = 0
  while (end < minLen - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end += 1
  const removed = before.slice(start, before.length - end)
  const added = after.slice(start, after.length - end)
  const localized = (start + end) >= Math.max(4, Math.floor(after.length * 0.3))
  return { changed: true, start, end, removed, added, localized }
}

/** Render a calm inline-highlight before/after comparison or single add/remove note for one resume bullet edit. */
export function EditorialDiff({ kind = 'edit', source, text, kept, rank, promoted }) {
  const { t } = useI18n()
  const before = stripMarkdownInline(stripBulletPrefix(source))
  const after = stripMarkdownInline(stripBulletPrefix(text))
  const delta = React.useMemo(() => (kind === 'edit' ? computeSpanDelta(before, after) : null), [kind, before, after])

  if (kind === 'insert' || kind === 'delete') {
    const line = kind === 'insert' ? after : before
    const noteKey = kind === 'insert'
      ? (kept ? 'resume.addedLineNote' : 'resume.skippedInsertNote')
      : (kept ? 'resume.removedLineNote' : 'resume.keptOriginalNote')
    return (
      <div className={`ca-ed-card${!kept ? ' is-rejected' : ''}`}>
        <p className="ca-ed-main">
          {!kept ? line : kind === 'insert' ? <mark className="ca-ed-mark">{line}</mark> : <del className="ca-ed-del">{line}</del>}
        </p>
        <span className="ca-ed-note">{t(noteKey)}</span>
      </div>
    )
  }

  if (!kept) {
    return (
      <div className="ca-ed-card is-rejected">
        <p className="ca-ed-main">{before}</p>
        <span className="ca-ed-note">{t('resume.keptOriginalNote')}</span>
      </div>
    )
  }

  if (!delta.changed) {
    return (
      <div className="ca-ed-card">
        <p className="ca-ed-main">{after}</p>
        {promoted && <span className="ca-ed-note">{t('resume.promotedOnlyNote', { rank })}</span>}
      </div>
    )
  }

  const head = after.slice(0, delta.start)
  const tail = delta.end > 0 ? after.slice(after.length - delta.end) : ''
  const compactOld = delta.localized && delta.removed && delta.removed.length <= 18

  return (
    <div className="ca-ed-card">
      <p className="ca-ed-main">
        {delta.localized && delta.added ? (
          <>{head}<mark className="ca-ed-mark">{delta.added}</mark>{tail}</>
        ) : after}
      </p>
      {compactOld ? (
        <span className="ca-ed-note">{t('resume.originalDeltaNote', { removed: delta.removed, added: delta.added || t('resume.trimmed') })}</span>
      ) : (
        <p className="ca-ed-origin">
          <span>{t('resume.originalLine')}</span>
          <span>{before}</span>
        </p>
      )}
    </div>
  )
}

function parseGapChips(raw = '') {
  const clean = String(raw || '').trim()
  if (!clean) return { lead: '', chips: [] }
  let lead = ''
  let body = clean
  const colonMatch = /^(.{6,90}?[：:])\s*([\s\S]+)$/.exec(clean)
  if (colonMatch && /[;；\n]/.test(colonMatch[2])) {
    lead = colonMatch[1].replace(/[：:]\s*$/, '')
    body = colonMatch[2]
  }
  const parts = body
    .split(/[;；\n]+/u)
    .map(s => s.replace(/^[\s•·\-–—\d.、]+|[。；;.\s]+$/gu, '').trim())
    .filter(Boolean)
  if (parts.length <= 1) return { lead: '', chips: [], prose: clean }
  return { lead, chips: parts, prose: '' }
}

/** Interactive JD gap chips shown inside tailored resume review cards. */
export function GapsPanel({ gaps, onPickGap }) {
  const { t } = useI18n()
  const [expanded, setExpanded] = React.useState(false)
  const parsed = React.useMemo(() => parseGapChips(gaps), [gaps])
  if (!gaps) return null
  const limit = 6
  const visible = expanded ? parsed.chips : parsed.chips.slice(0, limit)
  const hiddenCount = Math.max(0, parsed.chips.length - visible.length)

  return (
    <div className="ca-gaps-panel">
      <div className="ca-gaps-head">
        <div className="ca-inline">
          <strong>{t('resume.gapsTitle')}</strong>
          {parsed.chips.length > 0 && <span className="ca-gaps-count">{t('common.countItems', { count: parsed.chips.length })}</span>}
        </div>
        {onPickGap && <button type="button" className="ca-text-button" onClick={() => onPickGap(t('resume.askAiGapsPrompt'))}>{t('resume.askAiGaps')}</button>}
      </div>
      {parsed.lead && <p className="ca-gaps-lead">{parsed.lead}</p>}
      {parsed.chips.length > 0 ? (
        <>
          <div className="ca-gaps-chips">
            {visible.map((chip, idx) => (
              <button key={idx} type="button" className="ca-gap-chip" title={t('resume.gapChipTitle')}
                onClick={() => onPickGap?.(t('resume.gapChipSeed', { chip }))}>
                <span className="ca-gap-plus" aria-hidden="true">+</span>
                <span>{chip}</span>
              </button>
            ))}
            {hiddenCount > 0 && (
              <button type="button" className="ca-gap-chip is-more" onClick={() => setExpanded(true)}>
                {t('resume.expandMoreGaps', { count: hiddenCount })}
              </button>
            )}
            {expanded && parsed.chips.length > limit && (
              <button type="button" className="ca-gap-chip is-more" onClick={() => setExpanded(false)}>{t('common.collapse')}</button>
            )}
          </div>
          <p className="ca-gaps-tip">{t('resume.gapsTip')}</p>
        </>
      ) : <p className="ca-gaps-prose">{parsed.prose}</p>}
    </div>
  )
}

/** Native editorial card & banners for AI line-level proposals staged via DSH bridge. */
export function NativeProposalReview({
  bridge,
  resumes,
  currentResumeId,
  busy,
  hasStaged,
  hasStagedOrUndo,
  editorDetachedFromBase = false,
  onSelectVersion,
  onJumpToRow,
}) {
  const { t } = useI18n()
  const [open, setOpen] = React.useState(true)
  const [rejectedOpen, setRejectedOpen] = React.useState(false)
  const proposal = bridge?.proposal?.items?.length ? bridge.proposal : null
  const matchesCurrent = Boolean(proposal && (!proposal.resumeId || proposal.resumeId === currentResumeId))

  React.useEffect(() => {
    if (proposal?.id) {
      setOpen(true)
      setRejectedOpen(false)
    }
  }, [proposal?.id])

  if (proposal && !matchesCurrent) {
    const targetResume = resumes.find(r => r.id === proposal.resumeId)
    return (
      <div className="ca-sb-bridge-strip" role="region" aria-label={t('workbench.proposalTitle', { count: proposal.items.length })}>
        <div className="ca-sb-strip-copy">
          <i className="ca-sb-strip-dot is-blue" aria-hidden="true" />
          <strong>{t('workbench.proposalTitle', { count: proposal.items.length })}</strong>
          {targetResume?.title && <span className="ca-sb-strip-sub">{targetResume.title}</span>}
        </div>
        <div className="ca-sb-strip-actions">
          {proposal.resumeId && (
            <Button variant="outline" size="sm" onClick={() => onSelectVersion?.(proposal.resumeId)}>
              {t('common.open')}
            </Button>
          )}
          <Button variant="ghost" size="sm" disabled={!!bridge?.busy} onClick={() => bridge?.onDismissProposal?.()}>
            {t('workbench.dismissProposal')}
          </Button>
        </div>
      </div>
    )
  }

  if (matchesCurrent) {
    const totalCount = proposal.items.length
    const selectedSet = new Set(Array.isArray(bridge?.selectedEditIds) ? bridge.selectedEditIds : [])
    const selectedCount = proposal.items.filter(row => selectedSet.has(row.id)).length
    const rejectedList = Array.isArray(proposal.rejected) ? proposal.rejected : []
    const isSingle = totalCount === 1
    const allSelected = selectedCount === totalCount
    const blockedByLocal = Boolean(hasStaged || bridge?.editorDirty || editorDetachedFromBase)
    const proposalBusy = Boolean(busy || bridge?.busy)
    const footHint = selectedCount === 0
      ? t('resume.stagedNoneHint')
      : isSingle
        ? t('resume.stagedSingleHint')
        : t('resume.stagedMultiHint', { selected: selectedCount, total: totalCount })

    return (
      <EditorialReviewCard
        open={open}
        onToggleOpen={() => setOpen(v => !v)}
        surface="native-proposal-review"
        ariaLabel={t('workbench.proposalTitle', { count: totalCount })}
        title={t('workbench.proposalTitle', { count: totalCount })}
        headerTags={
          <span className="ca-sb-guard-meta">
            <span>{t('resume.selectedEdits', { selected: selectedCount, total: totalCount })}</span>
            <span className="ca-sb-guard-shield" title={t('workbench.guardIconTitle')} aria-label={t('workbench.guardBadge')}>
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M8 1.6 3 3.7v3.6c0 3.2 2.1 5.9 5 7.1 2.9-1.2 5-3.9 5-7.1V3.7L8 1.6Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
                <path d="m5.7 8 1.5 1.5 3.1-3.1" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
          </span>
        }
        headerRight={!isSingle && (
          <div className="ca-sb-strip-actions">
            <button type="button" className="ca-text-button" disabled={proposalBusy || hasStaged} onClick={() => bridge?.onToggleAll?.()}>
              {allSelected ? t('resume.skipAllEdits') : t('resume.includeAllEdits')}
            </button>
          </div>
        )}
        footHint={footHint}
        footActions={
          <>
            <Button variant="ghost" size="sm" disabled={proposalBusy} onClick={() => bridge?.onDismissProposal?.()}>
              {t('workbench.dismissProposal')}
            </Button>
            <Button variant="primary" size="sm" disabled={proposalBusy || blockedByLocal || selectedCount === 0}
              onClick={() => bridge?.onApplyProposal?.()}>
              {t('workbench.applySelected', { count: selectedCount })}
            </Button>
          </>
        }
      >
        {(proposal.summary || blockedByLocal) && (
          <div className="ca-change-summary ca-sb-guard-summary">
            {proposal.summary && <span>{proposal.summary}</span>}
            {blockedByLocal && <span className="ca-dirty-pill" role="status">{t('workbench.saveDraftFirst')}</span>}
          </div>
        )}
        <div className="ca-review-list">
          {proposal.items.map((row, index) => {
            const kept = selectedSet.has(row.id)
            return (
              <EditorialReviewRow
                key={row.id || index}
                rank={index + 1}
                kept={kept}
                kindLabel={t('agent.changeEdit')}
                reason={row.reason}
                onClick={() => onJumpToRow?.(row)}
                toggle={{
                  disabled: proposalBusy || hasStaged,
                  label: kept ? <>✓ {t('resume.includeEditPill')}</> : t('resume.skippedEditPill'),
                  onToggle: () => bridge?.onToggleEdit?.(row.id),
                }}
              >
                <EditorialDiff source={row.originalLine} text={row.proposedLine} kept={kept} rank={index + 1} promoted={false} />
              </EditorialReviewRow>
            )
          })}
        </div>
        {rejectedList.length > 0 && (
          <div className="ca-sb-guard-rejected">
            <button
              type="button"
              className="ca-sb-disclosure-btn"
              aria-expanded={rejectedOpen}
              onClick={() => setRejectedOpen(v => !v)}
            >
              <i className="ca-sb-strip-dot is-warn" aria-hidden="true" />
              <span>{t('workbench.rejectedDetailsToggle', { count: rejectedList.length })}</span>
              <svg className="ca-sb-disclosure-chevron" width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                <path d={rejectedOpen ? 'M3 7.5 6 4.5l3 3' : 'M4.5 2.75 7.75 6 4.5 9.25'} stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            {rejectedOpen && (
              <ul className="ca-sb-cmp-watch-list">
                {rejectedList.map((rej, i) => (
                  <li key={i}>{typeof rej === 'string' ? rej : [rej.reason, rej.originalLine].filter(Boolean).join(' · ')}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </EditorialReviewCard>
    )
  }

  const undoResumeId = bridge?.lastUndo?.resumeId || ''
  if (!proposal && bridge?.lastUndo && !hasStagedOrUndo && (!undoResumeId || undoResumeId === currentResumeId)) {
    return (
      <div className="ca-sb-bridge-strip" role="status">
        <div className="ca-sb-strip-copy">
          <i className="ca-sb-strip-dot is-ok" aria-hidden="true" />
          <strong>{t('workbench.appliedProposalToast')}</strong>
        </div>
        <div className="ca-sb-strip-actions">
          <Button variant="outline" size="sm" disabled={!!busy || !!bridge.busy || !!bridge.editorDirty}
            onClick={() => bridge.onUndoApply?.()}>
            {t('workbench.undoLastApply')}
          </Button>
        </div>
      </div>
    )
  }

  return null
}
