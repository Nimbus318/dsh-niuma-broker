import React from 'react'
import { Button, StateDot, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import CompanyAvatar from './CompanyAvatar.jsx'
import { EmptySearchEmblem } from './Emblems.jsx'
import { Icon } from './ResumeLibrary.jsx'
import { MatchScoreBadge, cleanTriageDisplayText } from './TriageRubricPanel.jsx'
import { useActiveJobOps } from './AiActivity.jsx'
import {
  boardForSourceId,
  contextualBoardChannelLabel,
  list,
} from './shared.js'
import { resolveDefaultHiringScope } from '../src/job-view-scope.mjs'
import { SAVED_STAGE_SET } from '../src/jobs-deck.mjs'
import { useI18n } from './i18n.jsx'

const PIN_SPARKS = Object.freeze([
  [0, 14],
  [60, 17],
  [120, 13],
  [180, 16],
  [240, 14],
  [300, 17],
])

export function StarIcon({ filled = false, size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 1.65 9.95 5.6l4.36.63-3.15 3.08.74 4.34L8 11.6l-3.9 2.05.74-4.34L1.69 6.23l4.36-.63L8 1.65Z"
        fill={filled ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function PinStarButton({ pinned = false, disabled = false, compact = false, onToggle }) {
  const { t } = useI18n()
  const prevPinnedRef = React.useRef(pinned)
  const [bursting, setBursting] = React.useState(false)
  const [unpinning, setUnpinning] = React.useState(false)

  React.useEffect(() => {
    const prev = prevPinnedRef.current
    prevPinnedRef.current = pinned
    if (!prev && pinned) {
      setUnpinning(false)
      setBursting(true)
      const timer = window.setTimeout(() => setBursting(false), 540)
      return () => window.clearTimeout(timer)
    }
    if (prev && !pinned) {
      setBursting(false)
      setUnpinning(true)
      const timer = window.setTimeout(() => setUnpinning(false), 220)
      return () => window.clearTimeout(timer)
    }
    return undefined
  }, [pinned])

  const className = [
    'ca-pin-btn',
    pinned && 'is-pinned',
    compact && 'is-compact',
    bursting && 'is-bursting',
    unpinning && 'is-unpinning',
  ].filter(Boolean).join(' ')

  return (
    <button
      type="button"
      className={className}
      aria-pressed={pinned}
      aria-label={pinned ? t('jobs.unpinJobAria') : t('jobs.pinJobAria')}
      title={pinned ? t('jobs.unpinJobAria') : t('jobs.pinJobAria')}
      disabled={disabled}
      onClick={event => {
        event.stopPropagation()
        onToggle?.()
      }}
    >
      <span className="ca-pin-glyph">
        <StarIcon filled={pinned} size={compact ? 13 : 14} />
        {bursting && (
          <span className="ca-pin-burst" aria-hidden="true">
            <span className="ca-pin-ring" />
            {PIN_SPARKS.map(([deg, dist]) => (
              <span
                key={deg}
                className="ca-pin-spark"
                style={{ '--ca-spark-angle': `${deg}deg`, '--ca-spark-dist': `${dist}px` }}
              />
            ))}
          </span>
        )}
      </span>
      {!compact && <span>{pinned ? t('jobs.pinnedJob') : t('jobs.pinJob')}</span>}
    </button>
  )
}

export function LegacyPurgeControl({ count = 0, purging = false, disabled = false, onPurge }) {
  const { t } = useI18n()
  const [confirming, setConfirming] = React.useState(false)
  React.useEffect(() => {
    if (count <= 0) setConfirming(false)
  }, [count])
  if (!count || count <= 0 || !onPurge) return null
  if (confirming) {
    return (
      <span className="ca-legacy-purge-confirm" role="group" aria-label={t('jobs.legacyPurgeBtn', { count })}>
        <span>{t('jobs.legacyPurgeConfirm')}</span>
        <Button
          variant="outline"
          size="sm"
          disabled={purging || disabled}
          onClick={() => {
            setConfirming(false)
            onPurge()
          }}
        >
          {t('jobs.legacyPurgeConfirmAction')}
        </Button>
        <Button variant="ghost" size="sm" disabled={purging} onClick={() => setConfirming(false)}>
          {t('common.cancel')}
        </Button>
      </span>
    )
  }
  return (
    <Button variant="ghost" size="sm" disabled={purging || disabled} onClick={() => setConfirming(true)}>
      {t('jobs.legacyPurgeBtn', { count })}
    </Button>
  )
}

function SpotlightCard({
  item,
  config,
  activeOperations = null,
  basisResume = null,
  act,
  busy,
  onSelect,
  onResume,
  onTailorJob,
  onRecheckMatch,
  onAddToChat = null,
}) {
  const { t, locale } = useI18n()
  const [dismissOpen, setDismissOpen] = React.useState(false)
  const [scoreOpen, setScoreOpen] = React.useState(false)
  const [rechecking, setRechecking] = React.useState(false)
  const liveOps = useActiveJobOps(item.id, activeOperations)

  const match = item.match ?? null
  const isPinned = item.feedback?.status === 'pinned'
  const isDismissed = item.feedback?.status === 'dismissed'
  const stage = item.stage ?? item.status ?? 'discovered'
  const isTrackedElsewhere = !SAVED_STAGE_SET.has(stage) || Boolean(item.closedAt)
  const isResolved = isDismissed || (!isPinned && isTrackedElsewhere)
  const prevPinnedRef = React.useRef(isPinned)
  const [justPinned, setJustPinned] = React.useState(false)
  React.useEffect(() => {
    const prev = prevPinnedRef.current
    prevPinnedRef.current = isPinned
    if (!prev && isPinned) {
      setJustPinned(true)
      const timer = window.setTimeout(() => setJustPinned(false), 620)
      return () => window.clearTimeout(timer)
    }
    if (!isPinned) setJustPinned(false)
    return undefined
  }, [isPinned])

  const subscribedBoards = list(config.boards)
  const preset = boardForSourceId(item.sourceId)
  const matchedBoard = subscribedBoards.find(
    b => `${String(b.provider || '').toLowerCase()}:${String(b.slug || '').toLowerCase()}` === String(item.sourceId || '').toLowerCase(),
  )
  const userScope = resolveDefaultHiringScope(config)
  const companyName = (locale === 'en' && item.company === preset?.company && preset?.companyEn) || item.company || t('common.company')
  const channelBadge = contextualBoardChannelLabel(preset, t, { userScope, boards: subscribedBoards })
  const companyMetaText = [companyName, item.location, channelBadge].filter(Boolean).join(' · ')
  const displayReason = cleanTriageDisplayText(match?.reason || '')
  const displayCaution = cleanTriageDisplayText(match?.caution || '')
  const canRecheck = !isDismissed && (item.oneOff || matchedBoard || item.provider === 'manual' || isPinned)

  const submitFeedback = async (status, reason = '') => {
    setDismissOpen(false)
    const toast = status === 'pinned'
      ? t('jobs.feedbackPinnedToast')
      : status === 'clear'
        ? (isPinned ? t('jobs.feedbackUnpinnedToast') : t('jobs.feedbackRestoredToast'))
        : t('jobs.feedbackSavedToast')
    await act('job-feedback', { id: item.id, status, reason }, toast)
  }

  const handleRecheck = async () => {
    if (!onRecheckMatch) return
    setRechecking(true)
    try {
      await onRecheckMatch(item)
    } finally {
      setRechecking(false)
    }
  }

  return (
    <article
      className={`ca-spotlight-card${isPinned ? ' is-pinned' : ''}${justPinned ? ' is-just-pinned' : ''}${isDismissed ? ' is-dismissed' : ''}${isResolved ? ' is-resolved' : ''}${scoreOpen ? ' is-score-open' : ''}`}
      data-job-id={item.id}
      data-fit-tier={match?.tier || ''}
    >
      {justPinned && <span className="ca-spotlight-glint" aria-hidden="true" />}
      <div className="ca-spotlight-eyebrow">
        <div className="ca-spotlight-company">
          <CompanyAvatar
            company={companyName}
            domain={matchedBoard?.domain || ''}
            slug={matchedBoard?.slug || ''}
            url={item.url}
            size={22}
            className="ca-spotlight-avatar"
          />
          <span className="ca-spotlight-company-text" title={companyMetaText}>{companyMetaText}</span>
          {liveOps.anyRunning && (
            <span className="ca-live-op-pill">
              <StateDot state="ongoing" size={8} />
              <span>{liveOps.label}</span>
            </span>
          )}
        </div>
        <div className="ca-spotlight-card-badge" onClick={event => event.stopPropagation()}>
          <MatchScoreBadge
            match={match}
            intel={item.intel || null}
            isDismissed={isDismissed}
            basisResume={basisResume}
            open={scoreOpen}
            onToggle={() => setScoreOpen(v => !v)}
            onClose={() => setScoreOpen(false)}
            onRecheck={canRecheck && onRecheckMatch ? handleRecheck : undefined}
            rechecking={rechecking}
          />
        </div>
      </div>

      <div className="ca-spotlight-title-row">
        <h3>
          <button
            type="button"
            className="ca-spotlight-open"
            onClick={() => onSelect(item.id, 'jd')}
          >
            {item.title || t('common.role')}
          </button>
        </h3>
        {isDismissed && <Tag tone="neutral">{t('jobs.spotlightDismissedStatus')}</Tag>}
        {!isPinned && !isDismissed && isTrackedElsewhere && <Tag tone="info">{t('jobs.spotlightTrackedStatus')}</Tag>}
      </div>

      {(displayReason || displayCaution) && (
        <div className="ca-spotlight-card-copy">
          {displayReason && <p className="ca-spotlight-reason">{displayReason}</p>}
          {displayCaution && !displayReason.includes(displayCaution) && (
            <p className="ca-spotlight-caution">{t('jobs.cautionPrefix', { text: displayCaution })}</p>
          )}
        </div>
      )}

      <div className="ca-spotlight-card-actions" onClick={event => event.stopPropagation()}>
        <div className="ca-inline">
          {!isDismissed && (
            <PinStarButton
              pinned={isPinned}
              disabled={!!busy}
              onToggle={() => void submitFeedback(isPinned ? 'clear' : 'pinned')}
            />
          )}
          {!item.closedAt && !isDismissed && (
            <Button
              variant="ghost"
              size="sm"
              disabled={!!busy}
              onClick={async () => {
                if (onTailorJob) {
                  onTailorJob(item)
                  return
                }
                const reply = await act('tailor-resume', { id: item.id }, t('jobs.tailorResumeToast'))
                if (reply?.result?.id) onResume?.(reply.result.id)
              }}
            >
              {t('jobs.tailorResume')}
            </Button>
          )}
          {onAddToChat && (
            <Button
              variant="ghost"
              size="sm"
              className="ca-add-to-chat-btn"
              icon={<Icon name="chatPlus" size={13} />}
              disabled={!!busy}
              title={t('workbench.addJobToChatTitle')}
              onClick={onAddToChat}
            >
              {t('workbench.addToChatBtn')}
            </Button>
          )}
        </div>
        {isDismissed ? (
          <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => void submitFeedback('clear')}>
            {t('common.restore')}
          </Button>
        ) : (
          <Button variant="ghost" size="sm" className="ca-spotlight-dismiss-btn" disabled={!!busy} onClick={() => setDismissOpen(v => !v)}>
            {t('jobs.hideJob')}
          </Button>
        )}
      </div>

      {dismissOpen && (
        <div className="ca-feedback-bar" onClick={event => event.stopPropagation()}>
          <span className="ca-feedback-prompt">{t('jobs.feedbackPrompt')}</span>
          <button type="button" className="ca-feedback-opt" onClick={() => void submitFeedback('dismissed', 'direction')}>{t('jobs.reasonDirection')}</button>
          <button type="button" className="ca-feedback-opt" onClick={() => void submitFeedback('dismissed', 'location')}>{t('jobs.reasonLocation')}</button>
          <button type="button" className="ca-feedback-opt" onClick={() => void submitFeedback('dismissed', 'company')}>{t('jobs.reasonCompany')}</button>
          <button type="button" className="ca-feedback-opt is-quiet" onClick={() => void submitFeedback('dismissed', 'other')}>{t('jobs.reasonOther')}</button>
          <button type="button" className="ca-text-button" onClick={() => setDismissOpen(false)}>{t('common.cancel')}</button>
        </div>
      )}
    </article>
  )
}

export default function JobsSpotlightDeck({
  items = [],
  hasAlternativeSpotlight = false,
  hasAnyExposures = false,
  config = {},
  opportunitiesCount = 0,
  pendingManualCount = 0,
  triage = null,
  activeOperations = null,
  busy = '',
  purgingLegacy = false,
  act,
  onSelect,
  onResume,
  onTailorJob,
  onRecheckMatch,
  onNextBatch,
  onResetExposures,
  onSwitchToAll,
  onRunBatchTriage,
  onPurgeLegacy,
  onOpenBoards,
  onOpenCollect,
  onAddManual,
  onAddToChat = null,
}) {
  const { t } = useI18n()
  const legacyCount = Number(triage?.legacyCount || 0)
  const unreviewedCount = Number(triage?.unreviewedCount || 0)
  const effectiveUnreviewedCount = unreviewedCount + Number(pendingManualCount || 0)
  const actedInBatch = items.filter(item => {
    const fb = item.feedback?.status
    const stage = item.stage ?? item.status ?? 'discovered'
    return fb === 'pinned' || fb === 'dismissed' || !SAVED_STAGE_SET.has(stage) || Boolean(item.closedAt)
  }).length
  const canNextBatch = items.length > 0 && (hasAlternativeSpotlight || actedInBatch > 0)

  if (items.length === 0) {
    return (
      <div className="ca-spotlight-empty">
        <div className="ca-jobs-empty-art" aria-hidden="true">
          <EmptySearchEmblem size={54} emptyCatalog={opportunitiesCount === 0} />
        </div>
        <p className="ca-jobs-empty-title">
          {opportunitiesCount === 0 ? t('jobs.emptyNoJobs') : t('jobs.spotlightEmptyTitle')}
        </p>
        <p className="ca-jobs-empty-sub">
          {opportunitiesCount === 0
            ? t('jobs.spotlightHeadline')
            : effectiveUnreviewedCount > 0
              ? t('jobs.spotlightEmptyPendingHint', { pending: effectiveUnreviewedCount })
              : legacyCount > 0
                ? t('jobs.spotlightEmptyLegacyHint', { legacy: legacyCount })
                : t('jobs.spotlightEmptyHandledHint')}
        </p>
        <div className="ca-inline ca-spotlight-empty-actions">
          {opportunitiesCount === 0 ? (
            <>
              <Button variant="primary" size="sm" onClick={() => onOpenBoards?.('curated')}>{t('jobs.subscribeBoardsCta')}</Button>
              <Button variant="outline" size="sm" onClick={onOpenCollect}>{t('jobs.collectJobs')}</Button>
              <Button variant="outline" size="sm" onClick={onAddManual}>{t('jobs.addJob')}</Button>
            </>
          ) : (
            <>
              {effectiveUnreviewedCount > 0 && onRunBatchTriage && (
                <Button variant="primary" size="sm" disabled={!!busy} onClick={onRunBatchTriage}>
                  {t('jobs.spotlightEvalNow')}
                </Button>
              )}
              {legacyCount > 0 && onPurgeLegacy && (
                <LegacyPurgeControl count={legacyCount} purging={purgingLegacy} disabled={!!busy} onPurge={onPurgeLegacy} />
              )}
              {hasAnyExposures && (
                <Button variant="ghost" size="sm" onClick={onResetExposures}>
                  {t('jobs.spotlightResetSkipped')}
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={onSwitchToAll}>
                {t('jobs.spotlightBrowseAll')}
              </Button>
            </>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="ca-spotlight-deck" data-surface="jobs-spotlight">
      <div className="ca-spotlight-list">
        {items.map(item => (
          <SpotlightCard
            key={item.id}
            item={item}
            config={config}
            activeOperations={activeOperations}
            basisResume={triage?.basisResume || null}
            act={act}
            busy={busy}
            onSelect={onSelect}
            onResume={onResume}
            onTailorJob={onTailorJob}
            onRecheckMatch={onRecheckMatch}
            onAddToChat={onAddToChat ? () => onAddToChat(item) : null}
          />
        ))}
      </div>

      <div className="ca-spotlight-footer">
        <Button
          variant="outline"
          size="sm"
          disabled={!canNextBatch || !!busy}
          onClick={onNextBatch}
        >
          {t('jobs.spotlightNextBatch')}
        </Button>
        <Button variant="ghost" size="sm" onClick={onSwitchToAll}>
          {t('jobs.spotlightBrowseAll')} →
        </Button>
      </div>
    </div>
  )
}
