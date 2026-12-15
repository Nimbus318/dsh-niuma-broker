import React from 'react'
import { useI18n } from './i18n.jsx'

export default function JobsCategoryFilter({ view, selected, onChange }) {
  const { t, locale } = useI18n()
  if (!view.showChips) return null
  return <div className="ca-job-category-filters" role="group" aria-label={t('jobs.categoryFilterLabel')}>
    <span className="ca-publication-filter-label">{t('jobs.categoryFilterLabel')}</span>
    {view.available.map(category => (
      <button key={category.id} type="button" className={`ca-filter-chip${selected.includes(category.id) ? ' is-selected' : ''}`}
        aria-pressed={selected.includes(category.id)} onClick={() => onChange(selected.includes(category.id)
          ? selected.filter(id => id !== category.id) : [...selected, category.id])}>
        <span>{locale === 'en' ? category.en : category.zh}</span><span>{view.counts[category.id]}</span>
      </button>
    ))}
    {selected.length > 0 && <button type="button" className="ca-text-button" onClick={() => onChange([])}>{t('jobs.categoryFilterClear')}</button>}
  </div>
}
