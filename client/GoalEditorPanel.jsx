import { JOB_CATEGORIES, jobCategoryLabels, normalizeJobCategories } from '../src/job-categories.mjs'
import React from 'react'
import { migrateBoardsToHiringScope, resolveDefaultHiringScope } from '../src/job-view-scope.mjs'
import { addCityToList, isRemoteAlias, removeCityFromList, stripCityTokensFromRoleGoal } from '../src/search-intent.mjs'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { DeepSeekMark } from './Emblems.jsx'
import { hiringScopeLabel, list } from './shared.js'
import { getActiveLocale, useI18n } from './i18n.jsx'
import {
  captureProfileContext,
  checkProfileMismatch,
  isProfileContextCurrent,
  profileRequestHeaders,
} from './profile-storage.js'

export default function GoalEditorPanel({ config, intent, patrolProfile, act, busy, isFirstTime, onDone, onSaved, onDismissGuide }) {
  const { t, locale } = useI18n()
  const inputRef = React.useRef(null)
  const initialScope = React.useMemo(() => resolveDefaultHiringScope(config), [config])
  const hasStructuredIntent = Boolean(intent && typeof intent === 'object')
  const rawInitialCities = hasStructuredIntent ? list(intent.includeCities) : list(config.targetCities)
  const initialIncludeCities = rawInitialCities.filter(c => !isRemoteAlias(c))
  const initialExcludeCities = list(intent?.excludeCities).filter(c => !isRemoteAlias(c))
  const initialRemotePolicy = (intent?.remotePolicy && intent.remotePolicy !== 'unset')
    ? intent.remotePolicy
    : (rawInitialCities.some(isRemoteAlias) ? 'allowed' : (intent?.remotePolicy || 'unset'))
  const [goal, setGoal] = React.useState(() => {
    const raw = intent?.roleSummary || config.goal || ''
    if (initialIncludeCities.length > 0 && !intent?.migrationPendingReview) {
      return stripCityTokensFromRoleGoal(raw, { allowEmpty: true })
    }
    return raw
  })
  const initialCategoriesKey = JSON.stringify(normalizeJobCategories(intent?.jobCategories ?? config.jobCategories))
  const [jobCategories, setJobCategories] = React.useState(() => JSON.parse(initialCategoriesKey))
  React.useEffect(() => { setJobCategories(JSON.parse(initialCategoriesKey)) }, [initialCategoriesKey])
  const [hiringScope, setHiringScope] = React.useState(() => initialScope)
  const [syncBoards, setSyncBoards] = React.useState(true)
  const [terms, setTerms] = React.useState(() => (list(intent?.searchTerms).length > 0 ? list(intent.searchTerms) : list(config.searchTerms)))
  const [targetCities, setTargetCities] = React.useState(() => initialIncludeCities)
  const [excludeCities, setExcludeCities] = React.useState(() => initialExcludeCities)
  const [remotePolicy, setRemotePolicy] = React.useState(() => initialRemotePolicy)
  const [dismissedTerms, setDismissedTerms] = React.useState(() => list(config.dismissedTerms))
  const [aiSuggestions, setAiSuggestions] = React.useState(() => list(patrolProfile?.suggestedTerms))
  const [suggestLoading, setSuggestLoading] = React.useState(false)
  const [termInput, setTermInput] = React.useState('')
  const [cityInput, setCityInput] = React.useState('')
  const [excludeCityInput, setExcludeCityInput] = React.useState('')
  const [saving, setSaving] = React.useState(false)

  const syncCitiesKey = JSON.stringify(initialIncludeCities)
  React.useEffect(() => {
    setTargetCities(initialIncludeCities)
  }, [syncCitiesKey])
  const syncExcludeKey = JSON.stringify(initialExcludeCities)
  React.useEffect(() => {
    setExcludeCities(initialExcludeCities)
  }, [syncExcludeKey])
  React.useEffect(() => {
    setRemotePolicy(initialRemotePolicy)
  }, [initialRemotePolicy])

  const currentBoards = React.useMemo(() => list(config.boards), [config.boards])
  const migrationPreview = React.useMemo(
    () => migrateBoardsToHiringScope(currentBoards, hiringScope),
    [currentBoards, hiringScope],
  )
  const showSyncOption = (hiringScope === 'experienced' || hiringScope === 'campus')
    && migrationPreview.migratedCount > 0

  React.useEffect(() => {
    window.requestAnimationFrame(() => inputRef.current?.focus())
  }, [])

  const suggestAbortRef = React.useRef(null)
  const suggestReqIdRef = React.useRef(0)
  const savedSuggestionKeyRef = React.useRef(JSON.stringify([(config.goal || '').trim(), initialCategoriesKey]))

  React.useEffect(() => {
    const nextSavedKey = JSON.stringify([(config.goal || '').trim(), initialCategoriesKey])
    const incoming = list(patrolProfile?.suggestedTerms)
    if (nextSavedKey !== savedSuggestionKeyRef.current) {
      savedSuggestionKeyRef.current = nextSavedKey
      suggestReqIdRef.current += 1
      suggestAbortRef.current?.abort()
      suggestAbortRef.current = null
      setSuggestLoading(false)
      setAiSuggestions(incoming)
      return
    }
    if (JSON.stringify([goal.trim(), JSON.stringify(jobCategories)]) === nextSavedKey && incoming.length > 0 && aiSuggestions.length === 0) {
      setAiSuggestions(incoming)
    }
  }, [config.goal, initialCategoriesKey, patrolProfile?.suggestedTerms])

  React.useEffect(() => () => {
    suggestReqIdRef.current += 1
    suggestAbortRef.current?.abort()
    suggestAbortRef.current = null
  }, [])

  const handleGoalChange = nextVal => {
    setGoal(nextVal)
    if (nextVal.trim() !== goal.trim()) {
      suggestReqIdRef.current += 1
      suggestAbortRef.current?.abort()
      suggestAbortRef.current = null
      setSuggestLoading(false)
      setAiSuggestions([])
    }
  }

  const changeCategories = next => {
    setJobCategories(normalizeJobCategories(next))
    suggestReqIdRef.current += 1
    suggestAbortRef.current?.abort()
    suggestAbortRef.current = null
    setSuggestLoading(false)
    setAiSuggestions([])
  }

  const loadAiSuggestions = React.useCallback(async (force = false) => {
    if (!goal.trim() && terms.length === 0 && jobCategories.length === 0) return
    const reqCtx = captureProfileContext()
    suggestAbortRef.current?.abort()
    const controller = new AbortController()
    suggestAbortRef.current = controller
    const reqId = ++suggestReqIdRef.current
    setSuggestLoading(true)
    try {
      const response = await fetch('api/career-agent/suggest-directions', {
        method: 'POST',
        credentials: 'same-origin',
        headers: profileRequestHeaders({ 'content-type': 'application/json', 'x-career-locale': locale || getActiveLocale() }, reqCtx),
        body: JSON.stringify({
          force,
          goal: goal.trim(),
          jobCategories,
          searchTerms: terms,
          dismissedTerms,
          explicitInteractive: true,
        }),
        signal: controller.signal,
      })
      const payload = await response.json().catch(() => null)
      checkProfileMismatch(response, payload)
      if (!isProfileContextCurrent(reqCtx)) return
      if (suggestReqIdRef.current === reqId && response.ok && payload?.ok && Array.isArray(payload.result?.keywords)) {
        setAiSuggestions(payload.result.keywords)
      }
    } catch {
      // Offline / aborted / no model: never fall back to hardcoded guesses
    } finally {
      if (suggestReqIdRef.current === reqId && isProfileContextCurrent(reqCtx)) {
        if (suggestAbortRef.current === controller) suggestAbortRef.current = null
        setSuggestLoading(false)
      }
    }
  }, [goal, terms, jobCategories, dismissedTerms, locale])

  const recommended = React.useMemo(() => {
    const excluded = new Set([
      ...terms.map(item => String(item || '').trim().toLowerCase()),
      ...dismissedTerms.map(item => String(item || '').trim().toLowerCase()),
    ])
    const out = []
    for (const item of aiSuggestions) {
      const clean = String(item || '').trim()
      const lower = clean.toLowerCase()
      if (!clean || excluded.has(lower)) continue
      excluded.add(lower)
      out.push(clean)
      if (out.length >= 6) break
    }
    return out
  }, [aiSuggestions, terms, dismissedTerms])

  const addTerm = raw => {
    const clean = String(raw || '').trim()
    if (!clean || terms.some(item => item.toLowerCase() === clean.toLowerCase()) || terms.length >= 24) return
    setTerms(cur => [...cur, clean])
    setDismissedTerms(cur => cur.filter(item => item.toLowerCase() !== clean.toLowerCase()))
  }

  const dismissSuggestion = raw => {
    const clean = String(raw || '').trim()
    if (!clean) return
    const nextDismissed = dismissedTerms.some(item => item.toLowerCase() === clean.toLowerCase())
      ? dismissedTerms
      : [...dismissedTerms, clean].slice(-48)
    setDismissedTerms(nextDismissed)
    setAiSuggestions(cur => cur.filter(item => item.toLowerCase() !== clean.toLowerCase()))
    const runner = typeof act?.background === 'function' ? act.background : act
    if (typeof runner === 'function') {
      void runner('configure', { config: { dismissedTerms: nextDismissed } }).catch?.(() => {})
    }
  }

  const removeTerm = target => setTerms(cur => cur.filter(item => item !== target))
  const addCity = raw => {
    if (isRemoteAlias(raw)) {
      setRemotePolicy(cur => (cur === 'only' ? 'only' : 'allowed'))
      return
    }
    setTargetCities(cur => addCityToList(cur, raw))
    setExcludeCities(cur => removeCityFromList(cur, raw))
  }
  const removeCity = target => setTargetCities(cur => removeCityFromList(cur, target))
  const addExcludeCity = raw => {
    if (isRemoteAlias(raw)) {
      setRemotePolicy('excluded')
      return
    }
    setExcludeCities(cur => addCityToList(cur, raw))
    setTargetCities(cur => removeCityFromList(cur, raw))
  }
  const removeExcludeCity = target => setExcludeCities(cur => removeCityFromList(cur, target))

  const submit = async event => {
    event.preventDefault()
    if (saving || busy) return
    const pendingTerm = termInput.trim()
    const finalTerms = pendingTerm && !terms.some(item => item.toLowerCase() === pendingTerm.toLowerCase())
      ? [...terms, pendingTerm].slice(0, 24)
      : terms
    const pendingCity = cityInput.trim()
    const pendingExclude = excludeCityInput.trim()
    const effectiveRemotePolicy = pendingExclude && isRemoteAlias(pendingExclude)
      ? 'excluded'
      : (pendingCity && isRemoteAlias(pendingCity) && remotePolicy !== 'only' ? 'allowed' : remotePolicy)
    const finalCities = (pendingCity ? addCityToList(targetCities, pendingCity) : targetCities)
      .filter(c => !isRemoteAlias(c))
    const finalExcludeCities = (pendingExclude ? addCityToList(excludeCities, pendingExclude) : excludeCities)
      .filter(c => !isRemoteAlias(c))
    const finalRemoteCities = (effectiveRemotePolicy === 'allowed' || effectiveRemotePolicy === 'only')
      ? addCityToList(finalCities, '远程')
      : finalCities
    const hasCityOrRemoteConstraint = finalCities.length > 0 || effectiveRemotePolicy === 'allowed' || effectiveRemotePolicy === 'only'
    const cleanRoleGoal = hasCityOrRemoteConstraint
      ? stripCityTokensFromRoleGoal(goal.trim(), { allowEmpty: true })
      : goal.trim()
    setSaving(true)
    try {
      const runner = typeof act?.background === 'function' ? act.background : act
      const patch = {
        goal: cleanRoleGoal,
        jobCategories,
        hiringScope,
        searchTerms: finalTerms,
        targetCities: finalRemoteCities,
        intent: {
          roleSummary: cleanRoleGoal,
          jobCategories,
          searchTerms: finalTerms,
          includeCities: finalCities,
          excludeCities: finalExcludeCities,
          remotePolicy: effectiveRemotePolicy,
          ...(intent?.migrationPendingReview ? { dismissMigrationReview: true } : {}),
        },
        dismissedTerms,
        ...(showSyncOption && syncBoards ? { boards: migrationPreview.nextBoards } : {}),
      }
      const reply = await runner('configure', {
        config: patch,
      }, t('jobs.goalSavedToast'))
      if (reply?.ok) {
        setTermInput('')
        setCityInput('')
        setExcludeCityInput('')
        onSaved?.()
        onDone?.()
      }
    } finally {
      setSaving(false)
    }
  }

  const scopeChanged = hiringScope !== (config.hiringScope || '')
  const citiesChanged = JSON.stringify(targetCities) !== JSON.stringify(initialIncludeCities)
  const excludeChanged = JSON.stringify(excludeCities) !== JSON.stringify(list(intent?.excludeCities))
  const remoteChanged = remotePolicy !== (intent?.remotePolicy || 'unset')
  const canSave = Boolean(
    jobCategories.length > 0 || JSON.stringify(jobCategories) !== initialCategoriesKey
    || goal.trim() || terms.length > 0 || termInput.trim() || targetCities.length > 0
    || cityInput.trim() || excludeCities.length > 0 || excludeCityInput.trim()
    || citiesChanged || excludeChanged || remoteChanged || scopeChanged,
  )

  return (
    <form className="ca-goal-editor-card" data-surface="goal-editor" onSubmit={submit}>
      <div className="ca-goal-editor-head">
        <div className="ca-goal-editor-title">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.4" />
            <circle cx="8" cy="8" r="2.6" stroke="currentColor" strokeWidth="1.4" />
            <circle cx="8" cy="8" r="0.9" fill="currentColor" />
          </svg>
          <strong>{isFirstTime ? t('jobs.goalGuideTitle') : t('jobs.goalLabelPrefix')}</strong>
        </div>
        <button type="button" className="ca-text-button" onClick={isFirstTime ? onDismissGuide : onDone}>
          {isFirstTime ? t('jobs.goalLater') : t('common.cancel')}
        </button>
      </div>

      <div className="ca-goal-track-row">
        <span className="ca-goal-terms-label">{t('jobs.hiringTrackLabel')}</span>
        <div className="ca-goal-track-pills" role="radiogroup" aria-label={t('jobs.hiringTrackAria')}>
          {[
            { value: 'experienced', label: t('jobs.hiringTrackExperienced') },
            { value: 'campus', label: t('jobs.hiringTrackCampus') },
          ].map(opt => {
            const active = hiringScope === opt.value
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={active}
                className={`ca-goal-track-pill${active ? ' is-active' : ''}`}
                onClick={() => setHiringScope(opt.value)}
              >
                {opt.label}
              </button>
            )
          })}
        </div>
      </div>

      <div className="ca-goal-category-row">
        <span className="ca-goal-terms-label">{t('jobs.categoriesLabel')}</span>
        <div className="ca-goal-category-picker">
          <div className="ca-goal-category-count">
            {jobCategories.length ? t('jobs.categoriesSelected', { count: jobCategories.length }) : t('jobs.categoriesUnlimited')}
            <button type="button" className="ca-text-button" disabled={!jobCategories.length}
              onClick={() => changeCategories([])}>{t('jobs.categoriesClear')}</button>
          </div>
          <fieldset>
            <legend>{t('jobs.categoriesChoose')}</legend>
            <div className="ca-goal-category-options">
              {JOB_CATEGORIES.map(category => (
                <label key={category.id}>
                  <input type="checkbox" checked={jobCategories.includes(category.id)}
                    onChange={event => changeCategories(event.target.checked
                      ? [...jobCategories, category.id]
                      : jobCategories.filter(id => id !== category.id))} />
                  <span>{t(`jobs.categories.${category.id}`)}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <p className="ca-goal-category-help">{t('jobs.categoriesHint')}</p>
        </div>
        {jobCategories.map(id => (
          <span key={id} className="ca-term-chip is-selected">
            <span>{t(`jobs.categories.${id}`)}</span>
            <button type="button" aria-label={t('jobs.categoriesRemove', { category: jobCategoryLabels([id], locale)[0] })}
              onClick={() => changeCategories(jobCategories.filter(item => item !== id))}>×</button>
          </span>
        ))}
      </div>

      {showSyncOption && (
        <label className="ca-goal-sync-check">
          <input
            type="checkbox"
            checked={syncBoards}
            onChange={e => setSyncBoards(e.target.checked)}
          />
          <span>
            {t('jobs.hiringTrackSyncBoards', {
              count: migrationPreview.migratedCount,
              track: hiringScopeLabel(hiringScope, t),
            })}
            {migrationPreview.unavailable.length > 0 && (
              <em>{t('jobs.hiringTrackSyncUnavailable', { count: migrationPreview.unavailable.length })}</em>
            )}
          </span>
        </label>
      )}

      <div className="ca-goal-editor-main">
        <input
          ref={inputRef}
          className="ca-goal-input"
          value={goal}
          maxLength={400}
          onChange={e => handleGoalChange(e.target.value)}
          placeholder={t('jobs.goalPlaceholderInline')}
          aria-label={t('jobs.goalLabelPrefix')}
        />
        <Button type="submit" variant="primary" size="sm" disabled={saving || !!busy || !canSave}>
          {saving ? t('common.saving') : t('common.save')}
        </Button>
      </div>

      {(targetCities.length > 0 || excludeCities.length > 0 || remotePolicy !== 'unset' || goal.trim() || jobCategories.length > 0) && (
        <>
          <div className="ca-goal-editor-terms">
            <span className="ca-goal-terms-label">{t('jobs.goalCitiesLabel')}</span>
            <div className="ca-goal-terms-list">
              {targetCities.map(city => (
                <span key={city} className="ca-term-chip is-selected">
                  <span>{city}</span>
                  <button type="button" aria-label={t('jobs.goalRemoveCityAria', { city })} onClick={() => removeCity(city)}>×</button>
                </span>
              ))}
              <input
                className="ca-goal-term-input"
                value={cityInput}
                placeholder={t('jobs.goalAddCityPh')}
                onChange={e => setCityInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ',') {
                    e.preventDefault()
                    addCity(cityInput)
                    setCityInput('')
                  }
                }}
              />
            </div>
          </div>
          <div className="ca-goal-editor-terms">
            <span className="ca-goal-terms-label">{t('jobs.goalExcludeCitiesLabel')}</span>
            <div className="ca-goal-terms-list">
              {excludeCities.map(city => (
                <span key={city} className="ca-term-chip is-excluded">
                  <span>− {city}</span>
                  <button type="button" aria-label={t('jobs.goalRemoveExcludeCityAria', { city })} onClick={() => removeExcludeCity(city)}>×</button>
                </span>
              ))}
              <input
                className="ca-goal-term-input"
                value={excludeCityInput}
                placeholder={t('jobs.goalAddExcludeCityPh')}
                onChange={e => setExcludeCityInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ',') {
                    e.preventDefault()
                    addExcludeCity(excludeCityInput)
                    setExcludeCityInput('')
                  }
                }}
              />
            </div>
          </div>
          <div className="ca-goal-track-row">
            <span className="ca-goal-terms-label">{t('jobs.goalRemoteLabel')}</span>
            <div className="ca-goal-track-pills" role="radiogroup" aria-label={t('jobs.goalRemoteLabel')}>
              {[
                { value: 'unset', label: t('jobs.goalRemoteUnset') },
                { value: 'allowed', label: t('jobs.goalRemoteAllowed') },
                { value: 'only', label: t('jobs.goalRemoteOnly') },
                { value: 'excluded', label: t('jobs.goalRemoteExcluded') },
              ].map(opt => {
                const active = remotePolicy === opt.value
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={`ca-goal-track-pill${active ? ' is-active' : ''}`}
                    onClick={() => {
                      setRemotePolicy(opt.value)
                      if (isRemoteAlias(cityInput)) setCityInput('')
                      if (isRemoteAlias(excludeCityInput)) setExcludeCityInput('')
                    }}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
          </div>
          {intent?.migrationPendingReview && list(intent.migrationNotes).length > 0 && (
            <div className="ca-goal-migration-banner" role="status">
              <div className="ca-goal-migration-copy">
                <strong>{t('jobs.goalMigrationNoticeTitle')}</strong>
                <span>{list(intent.migrationNotes).map(n => n?.clause || n?.city).filter(Boolean).join(' · ')}</span>
              </div>
              <button
                type="button"
                className="ca-text-button ca-nowrap-btn"
                onClick={() => void act('configure', { config: { dismissMigrationReview: true } })}
              >
                {t('jobs.goalMigrationDismiss')}
              </button>
            </div>
          )}
        </>
      )}

      <div className="ca-goal-editor-terms">
        <span className="ca-goal-terms-label">{t('jobs.goalKeywordsLabel')}</span>
        <div className="ca-goal-terms-list">
          {terms.map(term => (
            <span key={term} className="ca-term-chip is-selected">
              <span>{term}</span>
              <button type="button" aria-label={t('boards.removeTermAria', { term })} onClick={() => removeTerm(term)}>×</button>
            </span>
          ))}
          <input
            className="ca-goal-term-input"
            value={termInput}
            placeholder={t('jobs.goalAddKeywordPh')}
            onChange={e => setTermInput(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault()
                addTerm(termInput)
                setTermInput('')
              }
            }}
          />
        </div>
      </div>

      {(recommended.length > 0 || goal.trim() || terms.length > 0 || jobCategories.length > 0) && (
        <div className="ca-goal-editor-recs">
          <span className="ca-goal-terms-label">{t('jobs.goalRecommended')}</span>
          <div className="ca-goal-rec-pills">
            {recommended.map(kw => (
              <span key={kw} className="ca-suggest-chip">
                <button type="button" className="ca-suggest-chip-add" onClick={() => addTerm(kw)}
                  title={t('jobs.acceptSuggestedKeywordTitle', { keyword: kw })}>
                  + {kw}
                </button>
                <button type="button" className="ca-suggest-chip-dismiss"
                  aria-label={t('jobs.dismissSuggestedKeywordAria', { keyword: kw })}
                  title={t('jobs.dismissSuggestedKeywordAria', { keyword: kw })}
                  onClick={() => dismissSuggestion(kw)}>
                  ×
                </button>
              </span>
            ))}
            <button
              type="button"
              className="ca-suggest-trigger-btn"
              disabled={suggestLoading}
              onClick={() => void loadAiSuggestions(recommended.length > 0)}
            >
              <DeepSeekMark size={12} />
              <span>
                {suggestLoading
                  ? t('jobs.goalSuggestLoading')
                  : recommended.length > 0
                    ? t('jobs.goalSuggestRefresh')
                    : t('jobs.goalSuggestBtn')}
              </span>
            </button>
          </div>
        </div>
      )}
    </form>
  )
}
