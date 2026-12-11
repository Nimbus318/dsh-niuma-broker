import React from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { EmptySearchEmblem } from './Emblems.jsx'
import { JobCard, PinStarButton, StarIcon } from './JobCard.jsx'
import { SAVED_STAGE_SET } from '../src/jobs-deck.mjs'
import { useI18n } from './i18n.jsx'

export { PinStarButton, StarIcon }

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

export default function JobsSpotlightDeck({
  items = [],
  hasAlternativeSpotlight = false,
  hasAnyExposures = false,
  config = {},
  personalSync = null,
  opportunitiesCount = 0,
  goalFilteredEmpty = false,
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
  onEditGoal,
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
          {opportunitiesCount === 0
            ? t('jobs.emptyNoJobs')
            : (goalFilteredEmpty ? t('jobs.emptyLocationGoal') : t('jobs.spotlightEmptyTitle'))}
        </p>
        <p className="ca-jobs-empty-sub">
          {opportunitiesCount === 0
            ? t('jobs.spotlightHeadline')
            : goalFilteredEmpty
              ? t('jobs.totalInLibrary', { count: opportunitiesCount })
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
              {goalFilteredEmpty && onEditGoal && (
                <Button variant="primary" size="sm" onClick={onEditGoal}>
                  {t('jobs.editGoalBtn')}
                </Button>
              )}
              {!goalFilteredEmpty && effectiveUnreviewedCount > 0 && onRunBatchTriage && (
                <Button variant="primary" size="sm" disabled={!!busy} onClick={onRunBatchTriage}>
                  {t('jobs.spotlightEvalNow')}
                </Button>
              )}
              {legacyCount > 0 && onPurgeLegacy && (
                <LegacyPurgeControl count={legacyCount} purging={purgingLegacy} disabled={!!busy} onPurge={onPurgeLegacy} />
              )}
              {hasAnyExposures && !goalFilteredEmpty && (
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
      <div className="ca-job-list">
        {items.map(item => (
          <JobCard
            key={item.id}
            item={item}
            config={config}
            personalSync={personalSync}
            activeOperations={activeOperations}
            basisResume={triage?.basisResume || null}
            batchResolved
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
