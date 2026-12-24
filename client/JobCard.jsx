import { publicationStamp } from '../src/job-publication.mjs'
import React from 'react'
import { Button, StateDot, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import CompanyAvatar from './CompanyAvatar.jsx'
import { DeepSeekMark } from './Emblems.jsx'
import { bucketToneOf } from './LifecycleMachine.jsx'
import { Icon } from './ResumeLibrary.jsx'
import { MatchScoreBadge, cleanTriageDisplayText } from './TriageRubricPanel.jsx'
import { useActiveJobOps } from './AiActivity.jsx'
import { SAVED_STAGE_SET } from '../src/jobs-deck.mjs'
import { resolveDefaultHiringScope } from '../src/job-view-scope.mjs'
import { boardForSourceId, contextualBoardChannelLabel, list, opportunityOriginLabel, readableDate, stageLabel } from './shared.js'
import { listFilledNoteSlots } from '../src/job-notes.mjs'
import { resolvePublicSalaryDisplay } from './JobNotesSection.jsx'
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

function latestJobSummary(item, timezone, t, locale) {
  const receipts = list(item.receipts ?? item.history)
  if (!receipts.length) return ''
  const ordered = [...receipts].sort((a, b) => (b.occurredAt || '').localeCompare(a.occurredAt || ''))
  const top = ordered[0]
  const customNote = String(top.notes || '').trim()
  if (top.type === 'interview_confirmed' && top.startsAt) {
    return `${t('jobs.summaryInterview', { round: top.round || t('jobs.defaultInterview'), time: readableDate(top.startsAt, timezone, locale) })}${top.location ? ` ${top.location}` : ''}`
  }
  if (top.type === 'offer_received') {
    const formLabel = top.form === 'written' ? t('followups.writtenOffer') : top.form === 'verbal' ? t('followups.verbalOffer') : ''
    if (top.replyBy) return t('jobs.summaryOfferDeadline', { form: formLabel || 'Offer', time: readableDate(top.replyBy, timezone, locale) })
    return [formLabel, customNote].filter(Boolean).join(' ')
  }
  if (top.type === 'interview_invited' || top.type === 'interview_completed') {
    return [top.round, customNote].filter(Boolean).join(' ')
  }
  if ((top.type === 'application_submitted' || top.type === 'resume_sent') && String(top.material || '').trim()) {
    const mat = t('jobs.summaryMaterial', { material: String(top.material).trim() })
    return customNote ? `${mat} ${customNote}` : mat
  }
  return customNote
}

function extractCityBadgeText(rawLocation = '') {
  const clean = String(rawLocation || '')
    .trim()
    .split(/[\/,，、;；|·\s]+/u)[0]
    ?.replace(/^(?:中国|国内|广东省?|浙江省?|江苏省?|四川省?|湖北省?|陕西省?)[·/\-\s]*/u, '')
    .replace(/市$/u, '')
    .trim()
  return clean || ''
}

function shortenCardCaution(rawCaution = '') {
  const clean = String(rawCaution || '')
    .replace(/^[留意注意提示：:\s]+/u, '')
    .replace(/^(?:必需的|岗位要求|现有履历|履历中?|候选人)/u, '')
    .replace(/[。；;！!]+$/u, '')
    .trim()
  if (!clean) return ''
  return clean.length > 26 ? `${clean.slice(0, 25)}…` : clean
}

function buildCardFactChips({
  item,
  match,
  isMissingJd,
  isEvaluated,
  isDiscoveryStage,
  isDismissed,
  batchResolved,
  displayCaution,
  originLabel,
  liveProgressText,
  publicSalary,
  maxChips = 3,
  t,
}) {
  const chips = []
  if (batchResolved && isDismissed) {
    chips.push({ key: 'dismissed', tone: 'neutral', text: t('jobs.spotlightDismissedStatus'), title: '' })
  }
  if (isMissingJd) {
    chips.push({ key: 'missing-jd', tone: 'warn', text: t('jobs.cardFactMissingJd'), title: displayCaution || t('jobs.cardFactMissingJd') })
  } else if (displayCaution) {
    const locCaution = list(match?.factSignals).find(s => s?.key === 'location' && s?.kind === 'caution')
    if (locCaution || /不在目标城市|outside.*city/iu.test(displayCaution)) {
      const city = extractCityBadgeText(item.location)
      const label = city
        ? t('jobs.cardFactLocationMismatch', { city })
        : t('jobs.cautionPrefix', { text: shortenCardCaution(displayCaution) })
      chips.push({ key: 'caution', tone: 'warn', text: label, title: displayCaution })
    } else {
      const short = shortenCardCaution(displayCaution)
      if (short) {
        chips.push({ key: 'caution', tone: 'warn', text: t('jobs.cautionPrefix', { text: short }), title: displayCaution })
      }
    }
  }

  if (isDiscoveryStage && liveProgressText && chips.length < maxChips) {
    chips.push({ key: 'progress', tone: 'info', text: liveProgressText, title: liveProgressText })
  }

  if (publicSalary?.text && chips.length < maxChips) {
    const label = `${publicSalary.prefix}${publicSalary.text}`
    chips.push({ key: 'listed-salary', tone: 'neutral', text: label, title: label })
  }

  if (isEvaluated && chips.length < maxChips) {
    if (Number(match?.rubric?.D ?? 0) >= 2 && chips.length < maxChips) {
      chips.push({ key: 'dir', tone: 'good', text: t('jobs.cardFactDirectionOk'), title: '' })
    }
    if (Number(match?.rubric?.E ?? 0) >= 2 && chips.length < maxChips) {
      chips.push({ key: 'ev', tone: 'good', text: t('jobs.cardFactEvidenceOk'), title: '' })
    }
    const locMatch = list(match?.factSignals).find(s => s?.key === 'location' && s?.kind === 'match')
    if (locMatch && chips.length < maxChips) {
      chips.push({ key: 'loc-ok', tone: 'neutral', text: t('jobs.cardFactLocationOk'), title: locMatch.detail || '' })
    }
  }

  if (originLabel && chips.length < maxChips) {
    chips.push({ key: 'origin', tone: 'neutral', text: originLabel, title: originLabel })
  }

  return chips.slice(0, maxChips)
}

function nextStepHintForStage(stage, t) {
  switch (stage) {
    case 'contacted':
    case 'resume_sent':
    case 'submitted':
    case 'acknowledged':
      return t('jobs.nextStepSubmitted')
    case 'invited':
      return t('jobs.nextStepInvited')
    case 'interview_confirmed':
      return t('jobs.nextStepInterviewConfirmed')
    case 'interview_completed':
      return t('jobs.nextStepInterviewCompleted')
    case 'offer_received':
      return t('jobs.nextStepOffer')
    default:
      return ''
  }
}

export function JobCard({
  item,
  config = {},
  personalSync = null,
  activeOperations = null,
  basisResume = null,
  aiReason = '',
  batchResolved = false,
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
  const [justAdded, setJustAdded] = React.useState(false)
  const addedTimerRef = React.useRef(null)
  React.useEffect(() => () => { if (addedTimerRef.current) window.clearTimeout(addedTimerRef.current) }, [])

  const liveOps = useActiveJobOps(item.id, activeOperations)
  const receipts = list(item.receipts ?? item.history)
  const stage = item.stage ?? item.status ?? 'discovered'
  const stageTone = ['offer_received', 'offer_accepted', 'started'].includes(stage) ? 'success'
    : ['invited', 'interview_confirmed', 'interview_completed'].includes(stage) ? 'info'
      : ['rejected', 'withdrawn', 'offer_declined'].includes(stage) ? 'neutral' : 'outline'
  const syncCount = Object.values(personalSync?.items ?? {}).filter(si => si?.opportunityId === item.id && si.verified).length
  const latestNote = latestJobSummary(item, config.timezone, t, locale)
  const nextStepNote = !latestNote && receipts.length > 0 && !item.closedAt ? nextStepHintForStage(stage, t) : ''
  const subscribedBoards = list(config.boards)
  const preset = boardForSourceId(item.sourceId)
  const matchedBoard = subscribedBoards.find(
    b => `${String(b.provider || '').toLowerCase()}:${String(b.slug || '').toLowerCase()}` === String(item.sourceId || '').toLowerCase(),
  )
  const userScope = resolveDefaultHiringScope(config)
  const companyName = (locale === 'en' && item.company === preset?.company && preset?.companyEn) || item.company || t('common.company')
  const channelBadge = contextualBoardChannelLabel(preset, t, { userScope, boards: subscribedBoards })
  const originLabel = opportunityOriginLabel(item, t)
  const companyMetaText = [
    companyName,
    channelBadge,
    syncCount > 0 && t('jobs.syncedCalendar'),
  ].filter(Boolean).join(' ')

  const publicationId = React.useId()
  const pubStamp = publicationStamp(item.publishedAt, { timeZone: config.timezone, locale })

  const match = item.match ?? null
  const isMissingJd = Boolean(match && match.mode !== 'llm' && (match.missingJd || match.uncertaintyCode === 'missing_jd'))
  const matchZone = match?.zone || (isMissingJd ? 'missing_jd' : match?.mode === 'llm' ? 'legacy_v1' : 'pending_local')
  const isEvaluated = matchZone === 'rubric_v2' || matchZone === 'legacy_v1'
  const isPinned = item.feedback?.status === 'pinned'
  const isDismissed = item.feedback?.status === 'dismissed'
  const isDiscoveryStage = SAVED_STAGE_SET.has(stage)
  const isTrackedElsewhere = !isDiscoveryStage || Boolean(item.closedAt)
  const isResolved = batchResolved && (isDismissed || (!isPinned && isTrackedElsewhere))

  const intelVerdict = cleanTriageDisplayText(item.intel?.verdict || '')
  const displayReason = cleanTriageDisplayText(
    aiReason || (isEvaluated ? (match?.reason || '') : (intelVerdict || match?.reason || '')),
  )
  const displayCaution = cleanTriageDisplayText(match?.caution || '')
  const summaryText = displayReason || displayCaution || (isEvaluated && (
    match?.tier === 'top' ? t('jobs.tierTop')
      : match?.tier === 'good' ? t('jobs.tierGood')
        : match?.tier === 'stretch' ? t('jobs.tierStretch') : t('jobs.tierLow')
  ))
  const canRecheck = !isDismissed && (item.oneOff || matchedBoard || item.provider === 'manual' || isPinned)

  const recheck = async () => {
    if (!onRecheckMatch) return
    setRechecking(true)
    try {
      await onRecheckMatch(item)
    } finally {
      setRechecking(false)
    }
  }

  const submitFeedback = async (status, reason = '') => {
    setDismissOpen(false)
    const toast = status === 'pinned'
      ? t('jobs.feedbackPinnedToast')
      : status === 'clear'
        ? (isPinned ? t('jobs.feedbackUnpinnedToast') : t('jobs.feedbackRestoredToast'))
        : t('jobs.feedbackSavedToast')
    await act('job-feedback', { id: item.id, status, reason }, toast)
  }

  const handleTailor = async () => {
    if (onTailorJob) {
      onTailorJob(item)
      return
    }
    const reply = await act('tailor-resume', { id: item.id }, t('jobs.tailorResumeToast'))
    if (reply?.result?.id) onResume?.(reply.result.id)
  }

  const handleAddToChat = () => {
    onAddToChat?.()
    setJustAdded(true)
    if (addedTimerRef.current) window.clearTimeout(addedTimerRef.current)
    addedTimerRef.current = window.setTimeout(() => setJustAdded(false), 1500)
  }

  const stageText = stageLabel(stage, t) || t('stage.discovered')
  const cardAriaLabel = [item.title || t('common.role'), companyName, stageText].filter(Boolean).join(' ')
  const liveProgressText = latestNote || nextStepNote
  const showProgress = !isDiscoveryStage && Boolean(liveProgressText)
  const hasStageBadge = !isDiscoveryStage || receipts.length > 0
  const showScoreInFacts = hasStageBadge && (isDiscoveryStage || isEvaluated)
  const publicSalary = resolvePublicSalaryDisplay(item, t, locale)
  const factChips = buildCardFactChips({
    item,
    match,
    isMissingJd,
    isEvaluated,
    isDiscoveryStage,
    isDismissed,
    batchResolved,
    displayCaution,
    originLabel,
    liveProgressText,
    publicSalary,
    maxChips: showScoreInFacts ? 2 : 3,
    t,
  })
  const hasFacts = showScoreInFacts || factChips.length > 0
  const compSlot = item.jobNote?.slots?.comp
  const cardCompText = compSlot && compSlot.status !== 'unknown' ? String(compSlot.text || '').trim() : ''
  const compSourceTag = cardCompText
    ? (compSlot.source === 'manual' ? t('jobNotes.sourceManualTag') : t('jobNotes.sourceChatTag'))
    : ''
  const extraNoteSlots = listFilledNoteSlots(item.jobNote).filter(s => s.slot !== 'comp' && s.text)
  const noteDotPreview = extraNoteSlots
    .slice(0, 2)
    .map(s => `${t(`jobNotes.slot.${s.slot}`)}：${s.text}`)
    .join('\n') || (item.jobNote?.body ? String(item.jobNote.body).trim().slice(0, 80) : '')

  return (
    <article
      className={`ca-job-card${isPinned ? ' is-pinned' : ''}${isDismissed || (isDiscoveryStage && !item.closedAt && isEvaluated && match?.tier === 'skip') ? ' is-dimmed' : ''}${isResolved ? ' is-resolved' : ''}${dismissOpen ? ' is-dismiss-open' : ''}${scoreOpen ? ' is-score-open' : ''}`}
      data-rise
      data-job-id={item.id}
      data-stage={stage}
      data-tone={bucketToneOf(stage)}
      data-fit-tier={isEvaluated ? (match?.tier || '') : ''}
      data-match-zone={matchZone}
    >
      {/* Slot 1: Eyebrow */}
      <div className="ca-jc-eyebrow">
        <CompanyAvatar
          className="ca-jc-avatar"
          company={companyName}
          domain={matchedBoard?.domain || ''}
          slug={matchedBoard?.slug || ''}
          url={item.url}
          size={32}
        />
        <div className="ca-jc-company">
          <span className="ca-jc-company-text" title={companyMetaText}>{companyMetaText}</span>
          {cardCompText && (
            <span className="ca-jc-comp-pill" title={`${cardCompText}${compSourceTag ? ` ${compSourceTag}` : ''}`}>
              {cardCompText}{compSourceTag ? ` ${compSourceTag}` : ''}
            </span>
          )}
          {noteDotPreview && <span className="ca-jc-note-dot" title={noteDotPreview} aria-label={noteDotPreview} />}
          {liveOps.anyRunning && (
            <span className="ca-live-op-pill">
              <StateDot state="ongoing" size={8} />
              <span>{liveOps.label}</span>
            </span>
          )}
        </div>
        {(item.location || pubStamp) && (
          <div className="ca-jc-meta">
            {item.location && <span className="ca-jc-location" title={item.location}>{item.location}</span>}
            {pubStamp && (
              <time
                id={publicationId}
                className="ca-jc-publication"
                dateTime={pubStamp.exactDay}
                data-today={pubStamp.ageDays === 0}
                title={t('jobs.publishedOn', { date: pubStamp.exactDay })}
                aria-label={t('jobs.publishedOn', { date: pubStamp.exactDay })}
              >
                {t('jobs.publishedRelative', { date: pubStamp.label })}
              </time>
            )}
          </div>
        )}
        <div className="ca-jc-status" onClick={event => event.stopPropagation()}>
          {hasStageBadge ? (
            <button
              type="button"
              className="ca-jc-stage-btn"
              onClick={() => onSelect(item.id, 'progress')}
              aria-label={`${stageText} ${t('jobDetail.tabProgress', { count: receipts.length })}`}
            >
              <Tag tone={stageTone}>{stageText}</Tag>
            </button>
          ) : (
            <MatchScoreBadge
              match={match}
              intel={item.intel || null}
              isDismissed={isDismissed}
              basisResume={basisResume}
              open={scoreOpen}
              onToggle={() => setScoreOpen(v => !v)}
              onClose={() => setScoreOpen(false)}
              onRecheck={canRecheck && onRecheckMatch ? recheck : undefined}
              rechecking={rechecking}
            />
          )}
        </div>
      </div>

      {/* Slot 2: Title Row */}
      <div className="ca-jc-title-row">
        <h3>
          <button
            type="button"
            className="ca-job-card-open"
            aria-label={cardAriaLabel}
            aria-describedby={pubStamp ? publicationId : undefined}
            onClick={() => onSelect(item.id, isDiscoveryStage && !item.closedAt ? 'jd' : 'progress')}
          >
            {item.title || t('common.role')}
          </button>
        </h3>
        {item.closedAt && <Tag tone="danger">{t('jobs.closedTag')}</Tag>}
      </div>

      {/* Slot 3: Uniform Summary / Next Step Line */}
      <div className="ca-jc-summary">
        {aiReason ? (
          <div className="ca-job-ai-reason">
            <span className="ca-job-ai-mark" aria-hidden="true"><DeepSeekMark size={11} /></span>
            <span className="ca-job-ai-reason-text">{aiReason}</span>
          </div>
        ) : showProgress ? (
          <p className="ca-job-latest">{t('jobs.cardNextStepPrefix', { text: liveProgressText })}</p>
        ) : summaryText ? (
          <div className="ca-jc-reason">
            {displayReason && (match?.mode === 'llm' || (!isEvaluated && intelVerdict)) && (
              <span className="ca-job-ai-mark" aria-hidden="true"><DeepSeekMark size={11} /></span>
            )}
            <span className="ca-jc-reason-text">{summaryText}</span>
          </div>
        ) : (
          <div className="ca-jc-unassessed">
            <span>{t('jobs.cardNotEvaluated')}</span>
            {canRecheck && onRecheckMatch && (
              <button
                type="button"
                className="ca-text-button"
                disabled={rechecking || !!busy}
                onClick={event => {
                  event.stopPropagation()
                  void recheck()
                }}
              >
                {t('jobs.cardCheckFitBtn')}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Slot 4: Job facts and watch signals */}
      <div
        className={`ca-jc-facts${hasFacts ? '' : ' is-empty'}`}
        onClick={showScoreInFacts ? (event => event.stopPropagation()) : undefined}
        aria-hidden={hasFacts ? undefined : 'true'}
      >
        {showScoreInFacts && (
          <MatchScoreBadge
            match={match}
            intel={item.intel || null}
            isDismissed={isDismissed}
            basisResume={basisResume}
            open={scoreOpen}
            onToggle={() => setScoreOpen(v => !v)}
            onClose={() => setScoreOpen(false)}
            onRecheck={canRecheck && onRecheckMatch ? recheck : undefined}
            rechecking={rechecking}
          />
        )}
        {factChips.map(chip => (
          chip.key === 'caution' && isEvaluated ? (
            <button
              key={chip.key}
              type="button"
              className={`ca-jc-fact-chip is-${chip.tone}`}
              title={chip.title || undefined}
              onClick={event => {
                event.stopPropagation()
                setScoreOpen(v => !v)
              }}
            >
              {chip.text}
            </button>
          ) : (
            <span
              key={chip.key}
              className={`ca-jc-fact-chip is-${chip.tone}`}
              title={chip.title || undefined}
            >
              {chip.text}
            </span>
          )
        ))}
      </div>

      {/* Slot 5: Symmetrical Footer Actions + Optional Dismiss Bar */}
      <div className="ca-jc-footer" onClick={event => event.stopPropagation()}>
        <div className="ca-jc-actions">
          <div className="ca-inline">
            {!isDismissed && (
              <PinStarButton
                pinned={isPinned}
                compact
                disabled={!!busy}
                onToggle={() => void submitFeedback(isPinned ? 'clear' : 'pinned')}
              />
            )}
            {!item.closedAt && !isDismissed && (
              <Button variant="ghost" size="sm" disabled={!!busy} onClick={handleTailor}>
                {t('jobs.tailorResume')}
              </Button>
            )}
            {onAddToChat && (
              <Button
                variant="ghost"
                size="sm"
                className={`ca-add-to-chat-btn${justAdded ? ' is-done' : ''}`}
                icon={<Icon name={justAdded ? 'check' : 'chatPlus'} size={13} />}
                disabled={!!busy}
                title={t('workbench.addJobToChatTitle')}
                onClick={handleAddToChat}
              >
                {justAdded ? t('workbench.addedToChatShort') : t('workbench.addToChatBtn')}
              </Button>
            )}
          </div>
          {isDismissed ? (
            <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => void submitFeedback('clear')}>
              {t('common.restore')}
            </Button>
          ) : (!item.closedAt && isDiscoveryStage) ? (
            <Button variant="ghost" size="sm" className="ca-jc-dismiss-btn" disabled={!!busy} onClick={() => setDismissOpen(v => !v)}>
              {t('jobs.hideJob')}
            </Button>
          ) : !item.closedAt ? (
            <Button
              variant="ghost"
              size="sm"
              className="ca-jc-progress-btn"
              disabled={!!busy}
              onClick={() => onSelect(item.id, 'progress')}
            >
              {t('jobs.cardRecordProgressBtn')}
            </Button>
          ) : null}
        </div>

        {dismissOpen && (
          <div className="ca-feedback-bar">
            <span className="ca-feedback-prompt">{t('jobs.feedbackPrompt')}</span>
            <button type="button" className="ca-feedback-opt" onClick={() => void submitFeedback('dismissed', 'direction')}>{t('jobs.reasonDirection')}</button>
            <button type="button" className="ca-feedback-opt" onClick={() => void submitFeedback('dismissed', 'location')}>{t('jobs.reasonLocation')}</button>
            <button type="button" className="ca-feedback-opt" onClick={() => void submitFeedback('dismissed', 'company')}>{t('jobs.reasonCompany')}</button>
            <button type="button" className="ca-feedback-opt is-quiet" onClick={() => void submitFeedback('dismissed', 'other')}>{t('jobs.reasonOther')}</button>
            <button type="button" className="ca-text-button" onClick={() => setDismissOpen(false)}>{t('common.cancel')}</button>
          </div>
        )}
      </div>
    </article>
  )
}
