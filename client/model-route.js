import React from 'react'
import { getActiveLocale, useI18n } from './i18n.jsx'

export function resolveDefaultModelRow(rows = []) {
  if (!Array.isArray(rows) || rows.length === 0) return null
  return rows.find(row => row?.isDefault)
    ?? rows.find(row => typeof row?.route === 'string' && row.route.startsWith('deepseek-official:'))
    ?? rows[0]
    ?? null
}

export function resolveDefaultModelRoute(rows = []) {
  return resolveDefaultModelRow(rows)?.route || ''
}

export function useModels() {
  const { t } = useI18n()
  const [attempt, setAttempt] = React.useState(0)
  const [catalog, setCatalog] = React.useState({ rows: [], pending: true, error: '' })
  React.useEffect(() => {
    const controller = new AbortController()
    setCatalog({ rows: [], pending: true, error: '' })
    fetch('api/career-agent/models', {
      headers: { 'x-career-agent': '1', 'x-career-locale': getActiveLocale() },
      credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
    })
      .then(async response => {
        if (!response.ok) throw new Error(t('composer.modelsLoadFailed', { status: response.status }))
        const rows = await response.json()
        if (!Array.isArray(rows)) throw new Error(t('composer.modelsBadFormat'))
        const options = new Map()
        for (const row of rows) {
          if (!row?.provider || !row.id) continue
          const route = `${row.provider}:${row.id}`
          options.set(route, {
            route,
            name: row.name || row.id,
            provider: row.providerName || row.provider,
            ...(row.isDefault ? { isDefault: true } : {}),
            ...(row.defaultReasoningEffort ? { defaultReasoningEffort: row.defaultReasoningEffort } : {}),
            ...(row.reasoning?.efforts?.length ? { reasoning: row.reasoning } : {}),
          })
        }
        if (!controller.signal.aborted) setCatalog({ rows: [...options.values()], pending: false, error: '' })
      })
      .catch(error => {
        if (!controller.signal.aborted) setCatalog({ rows: [], pending: false, error: error.message })
      })
    return () => controller.abort()
  }, [attempt, t])
  return { ...catalog, retry: () => setAttempt(value => value + 1) }
}
