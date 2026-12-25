import React from 'react'
import { normalizePublishedAt, publicationDateText, publicationStamp } from '../src/job-publication.mjs'
import { useI18n } from './i18n.jsx'

const month = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' })

// The leaf represents a calendar day in the display zone, not a second instant.
function CalendarLeaf({ stamp }) {
  const { locale } = useI18n()
  const { exactDay, isFresh } = stamp
  return (
    <span className="ca-calendar-leaf" data-fresh={isFresh} aria-hidden="true">
      <span>{locale === 'en' ? month.format(Date.parse(exactDay)) : `${Number(exactDay.slice(5, 7))}月`}</span>
      <strong>{Number(exactDay.slice(8))}</strong>
    </span>
  )
}

export function PublicationDate({ value, timeZone }) {
  const { locale, t } = useI18n()
  const stamp = publicationStamp(value, { timeZone, locale })
  if (!stamp) return null
  const exact = publicationDateText(value, { timeZone, full: true })
  const date = new Date(stamp.exactDay).toLocaleDateString(locale === 'en' ? 'en-US' : 'zh-CN', {
    dateStyle: 'long', timeZone: 'UTC',
  })
  return (
    <time className="ca-detail-publication" dateTime={normalizePublishedAt(value)}>
      <CalendarLeaf stamp={stamp} />
      <span>
        <strong className="ca-publication-label">{t('jobs.publicationLabel')}</strong>
        <span className="ca-publication-exact">
          {date}
          {exact.length > 10 && <span>{exact.slice(11)}</span>}
        </span>
      </span>
    </time>
  )
}
