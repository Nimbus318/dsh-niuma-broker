import { jobCategoryContext, normalizeJobCategories } from './job-categories.mjs'
import { createStagingSeed, detectCuaCapability, inferSourceSiteFromUrl, registerBrokerDshTools } from './dsh-tools.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const PLUGIN_VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version || '0.0.0'
  } catch {
    return '0.0.0'
  }
})()

import {
  applyAuthorizeSourceToCareerState,
  applyExclusionsToCareerState,
  applyModeToCareerState,
  applyPreferencesToCareerState,
  applyRevokeSourceToCareerState,
  CareerStore,
} from './career.mjs'
import { ProfileStore } from './profile-store.mjs'
import { applyIntentPatch, intentTargetCitiesForConfig } from './search-intent.mjs'
import { organizeResumeVersions } from './resume-versions.mjs'
import {
  boardSourceId, canFetchOpportunityDetail, createInterviewIcs, extractSalaryHint, fetchOpportunityDetail,
  interviewGroupKey, MAX_SOURCES, mergeListedSalary, projectOpportunityStage,
  resolveOpportunityDetailTarget, validateBoardSource, validateReceipt,
} from './opportunities.mjs'
import {
  CAREER_LEVELS, MAX_EXCLUSION_RULES, modelRoute,
  observedInputs, resolveSessionProjects, SESSION_SOURCE, WORKSPACE_SCOPE_PREFIX,
} from './watch.mjs'
import { HIRING_SCOPES, intakeSearchSources, normalizeHiringScope } from './job-view-scope.mjs'
import { currentSubscription, findNamedCompanyBoards, hiringScopesFromText, mergeSearchBoards } from './company-boards.mjs'
import { proposeIntake, READONLY_INTAKE_KINDS } from './intake.mjs'
import { preferencePatch } from './preference-intake.mjs'
import { listPersonalTargets, readPersonalAppIcon } from './personal-schedule.mjs'
import { localResumeTemplates } from './local-templates.mjs'
import { findLocalPdfBrowser } from './local-pdf.mjs'
import { buildPatrolSearchProfile, isOpportunityJdIncomplete, resolveCachedJobMatch } from './job-triage.mjs'
import { createHostTriageController, sortOpportunitiesForView } from './host-triage.mjs'
import { analyzeMarketCorpus, shouldAutoRefreshMarketInsight, unwrapMarketReport } from './market-insights.mjs'
import { normalizeDomain } from './company-domains.mjs'
import { fetchCompanyLogo } from './company-logos.mjs'
import { RECORDING_PREFIX } from './recordings.mjs'
import { detectRuntimeLocale, normalizeLocale, normalizeLocalePreference } from './i18n/index.mjs'
import { attributeChatResumeProvenance, inferMarketProfile } from './host-provenance.mjs'
import { createHostReceipts, personalScheduleItems } from './host-receipts.mjs'
import { createHostDiscovery } from './host-discovery.mjs'
import { createHostWatch, indexByOpportunity, mergeBoards, RUN_SCOPES } from './host-watch.mjs'
import { createHostPostRouteHandler, jsonResponse, readJsonRequestBody, requestHeader } from './host-routes.mjs'
import { createHostInspector } from './host-inspector.mjs'
import { createHostResumeActions } from './host-resume-actions.mjs'
import { createHostAiActions } from './host-ai-actions.mjs'
import { registerWorkbenchDshTools, sanitizeListedSalary, readMarketInsightsFromHost } from './dsh-workbench-tools.mjs'
import { normalizeJobNotesMap } from './job-notes.mjs'
import { applyTargetCitiesConfigPatch, normalizeTargetCitiesPatch } from './jobs-deck.mjs'

export { attributeChatResumeProvenance, personalScheduleItems }

export const name = 'dsh-niuma-broker'
export const inject = ['profileContext', 'connection', 'sessionQuery', 'llm']
const API_PREFIX = '/api/career-agent'
export const FETCH_ROUTES = Object.freeze([
  { slug: 'state', methods: ['GET'], requestBody: 'buffered' },
  { slug: 'inspector', methods: ['GET'], requestBody: 'buffered' },
  { slug: 'resume-activity', methods: ['GET'], requestBody: 'buffered' },
  { slug: 'models', methods: ['GET'], requestBody: 'buffered' },
  { slug: 'personal-targets', methods: ['GET'], requestBody: 'buffered' },
  { slug: 'app-icon', methods: ['GET'], requestBody: 'buffered' },
  { slug: 'logo', methods: ['GET'], requestBody: 'buffered' },
  { slug: 'sessions', methods: ['GET'], requestBody: 'buffered' },
  { slug: 'workspaces', methods: ['GET'], requestBody: 'buffered' },
  { slug: 'action', methods: ['POST'], requestBody: 'streaming' },
  { slug: 'inspector-action', methods: ['POST'], requestBody: 'streaming' },
  { slug: 'local-preview', methods: ['POST'], requestBody: 'streaming' },
  { slug: 'export-pdf', methods: ['POST'], requestBody: 'streaming' },
  { slug: 'resume-chat', methods: ['POST'], requestBody: 'streaming' },
  { slug: 'suggest', methods: ['POST'], requestBody: 'streaming' },
  { slug: 'suggest-directions', methods: ['POST'], requestBody: 'streaming' },
])
const SOURCES = new Set([SESSION_SOURCE, 'manual', 'github', 'im', 'transcript', 'mail', 'memory', 'portal'])
const MODES = new Set(['off', 'observe', 'search'])
const DEFAULT_CONFIG = {
  intervalMinutes: 360, historyDays: 30, sendToModel: false, tabAutocomplete: true, watchSessions: true, autoJobIntel: false, model: '', tabModel: '', reasoningEffort: '', tabReasoningEffort: '',
  goal: '', jobCategories: [], hiringScope: '', searchTerms: [], targetCities: [], dismissedTerms: [], boards: [], discoverFromWeb: false, locale: 'auto',
  careerLevel: 'ic',
}
const MINUTE = 60_000
const DESTINATIONS = ['calendar', 'reminders', 'things']
const RESUME_ACTIVITY_TTL = 5 * MINUTE
const activityIdPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu
const MAX_RECORDINGS = 5000

const COMP_SIGNAL_RE = new RegExp(
  [
    '(?:[$£€¥₹]\\s?\\d[\\d,.]*(?:\\s?[kKmM]\\b)?)',
    '(?:\\b(?:USD|EUR|GBP|CAD|AUD|SGD|HKD|CHF|JPY|CNY|RMB)\\s?\\d[\\d,.]*(?:\\s?[kKmM]\\b)?)',
    '(?:\\d[\\d,.]*\\s*(?:USD|EUR|GBP|CAD|AUD|SGD|HKD|CHF|JPY|CNY|RMB)\\b)',
    '(?:\\b\\d+(?:\\.\\d+)?\\s*[kK]\\b(?!\\s*(?:gpu|gpus|card|cards|qps|tps|rpm|rps|node|nodes|token|tokens|ctx|context)))',
    '(?:\\b\\d+(?:\\.\\d+)?\\s*[mM]\\b(?=\\s*(?:usd|eur|gbp|cad|aud|sgd|jpy|cny|rmb|comp|package|tc|salary|equity|rsu|stock|yr|year|annually|per\\s+year)))',
    '(?:\\d+(?:\\.\\d+)?\\s*(?:w\\b|万)(?:\\s*[×x*]\\s*\\d{1,2})?)',
    '(?:(?:年薪|月薪|总包|底薪|基本薪资|薪资)\\s*[:：]?\\s*\\d)',
    '(?:\\b(?:total\\s+comp(?:ensation)?|TC|base\\s+salary|annual\\s+salary|base)\\s*[:=]?\\s*[$£€¥₹]?\\d)',
  ].join('|'),
  'iu',
)

export function hasCompensationSignal(text) {
  return COMP_SIGNAL_RE.test(String(text || ''))
}

function string(value, max, label, allowEmpty = false, locale = 'zh') {
  if (typeof value !== 'string' || value.length > max || (!allowEmpty && !value.trim()) || value.includes('\0')) {
    throw new Error(locale === 'en' ? `Invalid ${label}.` : `${label}内容无效。`)
  }
  return value.trim()
}

function flattenModelText(value, depth = 0) {
  if (value == null || depth > 4) return ''
  if (typeof value === 'string') return value.replace(/\0/gu, '').trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) {
    return value
      .map(item => flattenModelText(item, depth + 1))
      .filter(Boolean)
      .map(line => (/^[-*•\d]+[.)、\s]/u.test(line) ? line : `• ${line}`))
      .join('\n')
  }
  if (typeof value === 'object') {
    return Object.entries(value)
      .map(([k, v]) => {
        const text = flattenModelText(v, depth + 1)
        if (!text) return ''
        if (/^(summary|text|content|detail|description|value|point|item|points|items|reasons|reason|body|message)$/iu.test(k)) {
          return text
        }
        return `${k}：${text}`
      })
      .filter(Boolean)
      .join('\n')
  }
  return ''
}

function modelText(value, max, fallback = '') {
  const text = flattenModelText(value).trim()
  return (text || fallback).slice(0, max).trim()
}

function shortModelName(route) {
  const raw = String(route || '').trim()
  if (!raw) return ''
  const idx = raw.indexOf(':')
  return idx >= 0 ? raw.slice(idx + 1) : raw
}

function extractReadableExcerpt(rawJson, reasoningText, locale = 'zh') {
  const isEn = normalizeLocale(locale, 'zh') === 'en'
  const cleanStr = s => String(s || '')
    .replace(/\\n/gu, ' ')
    .replace(/\\t/gu, ' ')
    .replace(/\\"/gu, '"')
    .replace(/\\\\/gu, '\\')
    .replace(/\s+/gu, ' ')
    .trim()
  const raw = String(rawJson || '')
  if (raw) {
    // Pull the latest meaningful JSON string value being streamed (never expose raw JSON punctuation).
    const matches = [...raw.matchAll(/"(?:fit|gaps|message|resume|verdict|roleRealism|reading|quote|text|reason|meaning|question|summary|bridgeToYou|headline|marketSummary|signal|point|detail|howInCurrentJob)"\s*:\s*"((?:[^"\\]|\\.)*)/gu)]
    if (matches.length) {
      const latest = cleanStr(matches.at(-1)?.[1] || '')
      if (latest.length >= 6) return latest.length > 96 ? `…${latest.slice(-94)}` : latest
    }
  }
  const thought = cleanStr(reasoningText)
  if (thought.length >= 6) {
    const tail = thought.length > 92 ? `…${thought.slice(-90)}` : thought
    return `${isEn ? 'Thinking: ' : '思考：'}${tail}`
  }
  return ''
}

function list(value, max, label) {
  if (!Array.isArray(value) || value.length > max) throw new Error(`${label}内容无效。`)
  return value
}

function integer(value, min, max, label) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${label}应介于 ${min} 和 ${max} 之间。`)
  return value
}

function bool(value, label) {
  if (typeof value !== 'boolean') throw new Error(`${label}需要选择开启或关闭。`)
  return value
}

function validateConfig(patch, previous) {
  const next = { ...previous }
  if ('intervalMinutes' in patch) next.intervalMinutes = integer(patch.intervalMinutes, 1, 10080, '检查间隔（分钟）')
  if ('historyDays' in patch) next.historyDays = patch.historyDays === null
    ? null : integer(patch.historyDays, 1, 365, '历史回看（天）')
  if ('sendToModel' in patch) next.sendToModel = bool(patch.sendToModel, '模型处理')
  if ('tabAutocomplete' in patch) next.tabAutocomplete = bool(patch.tabAutocomplete, 'Tab 补全')
  if ('watchSessions' in patch) next.watchSessions = bool(patch.watchSessions, '工作成果提炼')
  if ('autoJobIntel' in patch) next.autoJobIntel = bool(patch.autoJobIntel, '展开岗位自动解读')
  if ('discoverFromWeb' in patch) next.discoverFromWeb = bool(patch.discoverFromWeb, '自动查找公开招聘板')
  if ('locale' in patch) next.locale = normalizeLocalePreference(patch.locale)
  if ('model' in patch) {
    next.model = string(patch.model, 200, '模型', true)
    if (next.model) modelRoute(next.model)
  }
  if ('tabModel' in patch) {
    next.tabModel = string(patch.tabModel, 200, 'Tab 补全模型', true)
    if (next.tabModel) modelRoute(next.tabModel)
  }
  if ('reasoningEffort' in patch) {
    const rawEffort = string(patch.reasoningEffort, 40, '推理等级', true)
    if (rawEffort && !/^[a-zA-Z0-9_-]{1,40}$/.test(rawEffort)) throw new Error('推理等级设置无效。')
    next.reasoningEffort = rawEffort
  }
  if ('tabReasoningEffort' in patch) {
    const rawEffort = string(patch.tabReasoningEffort, 40, 'Tab 补全推理等级', true)
    if (rawEffort && !/^[a-zA-Z0-9_-]{1,40}$/.test(rawEffort)) throw new Error('Tab 补全推理等级设置无效。')
    next.tabReasoningEffort = rawEffort
  }
  if ('jobCategories' in patch) next.jobCategories = normalizeJobCategories(patch.jobCategories, { strict: true })
  if (patch.intent && typeof patch.intent === 'object' && 'jobCategories' in patch.intent) normalizeJobCategories(patch.intent.jobCategories, { strict: true })
  if ('goal' in patch) next.goal = string(patch.goal, 2000, '目标', true)
  if ('targetCities' in patch) next.targetCities = normalizeTargetCitiesPatch(patch.targetCities)
  if ('targetCityAdd' in patch) string(patch.targetCityAdd, 48, '目标城市')
  if ('targetCityRemove' in patch) string(patch.targetCityRemove, 48, '目标城市')
  if ('excludeCityAdd' in patch) string(patch.excludeCityAdd, 48, '排除城市')
  if ('excludeCityRemove' in patch) string(patch.excludeCityRemove, 48, '排除城市')
  if ('targetSeniority' in patch && patch.targetSeniority != null && patch.targetSeniority !== '') {
    string(patch.targetSeniority, 40, '目标职级')
  }
  if ('hiringScope' in patch) {
    const raw = typeof patch.hiringScope === 'string' ? patch.hiringScope.trim().toLowerCase() : ''
    if (raw !== 'all' && !HIRING_SCOPES.has(raw)) throw new Error('招聘类型设置无效。')
    next.hiringScope = normalizeHiringScope(raw)
  }
  if ('searchTerms' in patch) {
    const seen = new Set()
    next.searchTerms = []
    for (const raw of list(patch.searchTerms, 24, '搜索词')) {
      const val = string(raw, 100, '搜索词')
      const low = val.toLowerCase()
      if (seen.has(low)) continue
      seen.add(low)
      next.searchTerms.push(val)
    }
    if (Array.isArray(next.dismissedTerms) && next.dismissedTerms.length) {
      next.dismissedTerms = next.dismissedTerms.filter(t => !seen.has(String(t || '').toLowerCase()))
    }
  }
  if ('dismissedTerms' in patch) {
    const seen = new Set()
    const activeSet = new Set((next.searchTerms ?? []).map(t => String(t || '').toLowerCase()))
    next.dismissedTerms = []
    for (const raw of list(patch.dismissedTerms, 48, '已忽略建议词')) {
      const val = string(raw, 100, '已忽略建议词')
      const low = val.toLowerCase()
      if (seen.has(low) || activeSet.has(low)) continue
      seen.add(low)
      next.dismissedTerms.push(val)
    }
  }
  if ('boards' in patch) {
    if (!Array.isArray(patch.boards)) throw new Error('公司招聘板格式无效。')
    if (patch.boards.length > MAX_SOURCES) throw new Error(`最多同时订阅 ${MAX_SOURCES} 家官网招聘板，请取消部分后再保存。`)
    next.boards = [...new Map(patch.boards
      .map(validateBoardSource).map(board => [boardSourceId(board), board])).values()]
  }
  if ('personalSchedule' in patch) {
    const targets = patch.personalSchedule
    if (!targets || typeof targets !== 'object' || Array.isArray(targets)) throw new Error('个人日程设置无效。')
    next.personalSchedule = Object.fromEntries(DESTINATIONS.map(destination => [
      destination, targets[destination] == null ? null : string(targets[destination], 180, '同步目标'),
    ]))
  }
  if ('careerLevel' in patch) {
    const rawLevel = typeof patch.careerLevel === 'string' ? patch.careerLevel.trim().toLowerCase() : ''
    if (!CAREER_LEVELS.has(rawLevel)) throw new Error('简历写入标尺档位无效。')
    next.careerLevel = rawLevel
  }
  return next
}

function validateExclusionsList(rawRules) {
  const seen = new Set()
  const out = []
  for (const rawRule of list(rawRules, MAX_EXCLUSION_RULES, '成果排除规则')) {
    const val = string(rawRule, 80, '成果排除规则')
    const low = val.toLowerCase()
    if (seen.has(low)) continue
    seen.add(low)
    out.push(val)
  }
  return out
}

function authorizeList(input) {
  return list(input, SOURCES.size, '数据来源').map(row => {
    if (!SOURCES.has(row?.id)) throw new Error('未知的数据来源。')
    return { id: row.id, projects: [...new Set(list(row.projects, 100, '会话或来源范围')
      .map(value => string(value, 128, '会话或来源范围')))] }
  }).filter(row => row.projects.length)
}

function picked(state, id) {
  const job = state.opportunities.find(opportunity => opportunity.id === id)
  if (!job) throw new Error('找不到这条机会。')
  return job
}

function isGeneralResume(row) {
  if (!row) return false
  if (row.opportunityId) return false
  if (row.general === false) return false
  return true
}

function resumeFor(resumes, opportunityId, defaultMasterTrackId = '') {
  const active = resumes.filter(row => !row?.archivedAt)
  if (opportunityId) {
    const tailoredApproved = active.findLast(row => row.status === 'approved' && row.opportunityId === opportunityId)
    if (tailoredApproved) return tailoredApproved
  }
  const tree = organizeResumeVersions(active, { defaultMasterTrackId })
  const preferredMaster = tree.masters.find(m => m.isDefault) ?? tree.masters[0] ?? null
  if (preferredMaster?.latestApproved) {
    const match = active.find(r => r.id === preferredMaster.latestApproved.id)
    if (match) return match
  }
  return active.findLast(row => row.status === 'approved' && isGeneralResume(row))
}

function resolveBasisResume(core, isEn) {
  const tree = organizeResumeVersions(core.resumes, { defaultMasterTrackId: core.defaultMasterTrackId })
  // Strict privacy boundary: NEVER expose unapproved/pending drafts as primaryResume.
  const primaryResume = resumeFor(core.resumes, undefined, core.defaultMasterTrackId)
  const basisTrack = primaryResume
    ? (tree.masters.find(m => m.revisions?.some(v => v.id === primaryResume.id))
      ?? tree.masters.find(m => m.trackId === primaryResume.trackId)
      ?? null)
    : null
  const basisResume = primaryResume
    ? {
      id: primaryResume.id,
      title: basisTrack?.title || primaryResume.trackTitle || primaryResume.title || (isEn ? 'Master Resume' : '通用简历'),
      versionTag: basisTrack?.latestApproved?.versionTag || '',
      isDefault: Boolean(basisTrack?.isDefault),
    }
    : null
  return { primaryResume, basisResume }
}

function release(record) {
  return { ...record, status: record.state ?? record.status }
}

export async function apply(ctx) {
  if (typeof ctx.connection?.fetch?.register !== 'function') {
    throw new Error('dsh-niuma-broker requires ctx.connection.fetch.register')
  }
  const dir = join(ctx.profileContext.dir, 'career-broker')
  // Collision-resistant namespace for same-origin browser storage isolation (not a security boundary).
  const profileKey = createHash('sha256').update(String(ctx.profileContext.dir || '')).digest('hex').slice(0, 12)
  // Never read uninjected services directly on ctx when ctx.get exists: Cordis throws when optional services are disabled.
  const optionalService = key => {
    try {
      return typeof ctx.get === 'function' ? (ctx.get(key) ?? null) : (ctx?.[key] ?? null)
    } catch {
      return null
    }
  }
  const registry = () => optionalService('workspaceRegistry')
  const resolveProjects = source => source.id === SESSION_SOURCE
    && !source.projects.includes('*') && source.projects.some(project => project.startsWith(WORKSPACE_SCOPE_PREFIX))
      ? resolveSessionProjects(source.projects, registry()) : undefined
  const profileStore = new ProfileStore({ dir, defaultConfig: DEFAULT_CONFIG })
  await profileStore.init({ freshInstallVersion: PLUGIN_VERSION })
  const store = new CareerStore({ file: join(dir, 'career.json'), engine: profileStore.careerEngine(), resolveProjects })
  let control = await profileStore.snapshot({ withJds: true })
  let controlEpoch = 0
  const CUA_CACHE_TTL_MS = 30_000
  let cachedCua = null
  let cuaProbeGen = 0
  let cachedView = null
  let cachedMarket = null
  let marketWarmupTimer = null
  let startupWarmupTimer = null
  async function getCuaCapability() {
    const providerName = typeof optionalService('computerUse')?.providerName === 'string'
      ? optionalService('computerUse').providerName.trim()
      : ''
    const now = Date.now()
    if (cachedCua && cachedCua.providerName === providerName && now - cachedCua.at < CUA_CACHE_TTL_MS) {
      return cachedCua.value
    }
    const gen = cuaProbeGen
    const startedAt = now
    const value = await detectCuaCapability({ ctx, optionalService })
    if (gen === cuaProbeGen && (!cachedCua || cachedCua.at <= startedAt)) {
      cachedCua = { at: Date.now(), providerName, value }
    }
    return value
  }
  let tail = Promise.resolve()
  let run = null
  let revision = 0
  let pendingSendToModelOff = 0
  const resumeActivities = new Map()
  const activeChatAborts = new Set()
  const recentChatProvenance = new Map()
  let closed = false
  const pendingTurns = new Map()
  let scheduleRun = null
  let nextSyncAt = 0
  let lastClientLocale = ''
  let inspector = null
  const recordingSources = new Map()
  const appIconCache = new Map()
  const logoCacheDir = join(dir, 'logo-cache')
  const initial = await store.summary()
  let sessionGrant = initial.sources.find(row => row.id === SESSION_SOURCE && !row.revokedAt)
  let currentMode = initial.mode
  const persistedSessionWakeMs = Date.parse(control.watch?.sessionNextRun ?? '')
  let wakeAt = currentMode !== 'off' && Number.isFinite(persistedSessionWakeMs) ? persistedSessionWakeMs : null
  if (currentMode !== 'off') {
    for (const id of control.watch?.pendingSessionIds ?? []) if (typeof id === 'string' && id) pendingTurns.set(id, -1)
  }

  function recordClientLocale(req) {
    const header = requestHeader(req, 'x-career-locale')
    if (typeof header === 'string' && header.trim()) {
      const normalized = normalizeLocale(header, '')
      if (normalized) lastClientLocale = normalized
    }
  }

  function activeLocale(req = null, body = null) {
    if (control.config.locale && control.config.locale !== 'auto') {
      return normalizeLocale(control.config.locale, 'zh')
    }
    const header = requestHeader(req, 'x-career-locale')
    if (typeof header === 'string' && header.trim()) return normalizeLocale(header, 'zh')
    if (typeof body?.locale === 'string' && body.locale.trim()) return normalizeLocale(body.locale, 'zh')
    if (lastClientLocale) return normalizeLocale(lastClientLocale, 'zh')
    return detectRuntimeLocale({ envLang: process.env.LC_ALL || process.env.LANG || '', fallback: 'zh' })
  }

  function canIngest(summary, sourceId, projectId) {
    return summary.mode !== 'off' && (summary.sources ?? []).some(source => !source.revokedAt && source.id === sourceId
      && Array.isArray(source.projects)
      && (source.projects.includes('*') || source.projects.includes(projectId) || resolveProjects(source)?.has(projectId)))
  }

  function isEvidenceGranted(coreObj, item) {
    if (!item?.sourceId) return true
    if (item.sourceId === 'manual') return !(coreObj.sources ?? []).some(s => s?.id === 'manual' && s.revokedAt)
    return canIngest({ ...coreObj, mode: 'observe' }, item.sourceId, item.projectId)
  }

  function exclusive(work) {
    const result = tail.then(work)
    tail = result.catch(() => {})
    return result
  }

  async function syncControlIfRevisionChanged() {
    const root = await profileStore.readRootRaw()
    if (root && root.revision !== control.revision) {
      control = await profileStore.hydrateSnapshot(root, { withJds: true })
      controlEpoch += 1
      cachedView = null
      cachedMarket = null
      inspectorMatchCtx = null
    }
  }

  async function commit(change, {
    touchInspector = true,
    expectedRevision = null,
    bumpAuthEpoch = false,
    withCatalog = true,
    withEvals = true,
    withJds = true,
  } = {}) {
    const { view, result } = await profileStore.transact(change, {
      expectedRevision,
      bumpAuthEpoch,
      withCatalog,
      withEvals,
      withJds,
    })
    if (withCatalog && withEvals && withJds) {
      control = view
    } else {
      control = await profileStore.snapshot({ withJds: true })
    }
    controlEpoch += 1
    cachedView = null
    cachedMarket = null
    inspectorMatchCtx = null
    if (touchInspector) inspector?.touch?.()
    return result
  }

  function publish(type, facts = {}) {
    // Plugin-to-plugin notifications carry IDs and status only, not career data.
    try { ctx.emit('career-broker/event', { type, at: new Date().toISOString(), ...facts }) } catch {}
  }

  const triage = createHostTriageController({
    ctx,
    store,
    getControl: () => control,
    isClosed: () => closed,
    getRevision: () => revision,
    isSendToModelAllowed: () => control.config.sendToModel === true && pendingSendToModelOff === 0,
    activeLocale: () => activeLocale(),
    defaultModelRoute: () => defaultModelRoute(),
    llmCallConfig: (...args) => llmCallConfig(...args),
    ensureOpportunityJd: (...args) => ensureOpportunityJd(...args),
    canFetchOpportunityDetail,
    exclusive,
    commit,
    publish,
    resumeFor,
    indexByOpportunity,
    boardSourceId,
  })

  const {
    receipt,
    updateReceipt,
    removeReceipt,
    resetReceipts,
    restoreReceipts,
    synchronize,
  } = createHostReceipts({
    store,
    getControl: () => control,
    isClosed: () => closed,
    getRevision: () => revision,
    getScheduleRun: () => scheduleRun,
    setScheduleRun: v => { scheduleRun = v },
    getNextSyncAt: () => nextSyncAt,
    setNextSyncAt: v => { nextSyncAt = v },
    activeLocale,
    exclusive,
    commit,
    publish,
    picked,
    string,
  })

  const {
    discoverCompanies,
    suggestDiscoveryDirections,
    searchCompanyJobs,
    resolveCompanyTarget,
    registerAtsBoardFromAgent,
  } = createHostDiscovery({
    ctx,
    store,
    optionalService,
    getControl: () => control,
    isClosed: () => closed,
    getRevision: () => revision,
    activeLocale,
    defaultModelRoute,
    defaultTabModelRoute,
    llmCallConfig,
    exclusive,
    commit,
    publish,
    createActivityTracker,
    resumeFor,
    stageOpportunities,
    normalizeOpportunityUrl,
    buildManualOpportunityRecord,
    mergeBoards,
    triage,
    string,
    modelText,
    shortModelName,
    extractReadableExcerpt,
  })

  const resumeActions = createHostResumeActions({
    ctx,
    store,
    profileStore,
    getControl: () => control,
    isClosed: () => closed,
    getRevision: () => revision,
    activeLocale,
    defaultModelRoute: () => defaultModelRoute(),
    llmCallConfig: (...args) => llmCallConfig(...args),
    exclusive,
    commit,
    publish,
    createActivityTracker,
    resumeActivity,
    resumeActivities,
    activityIdPattern,
    ensureOpportunityJd: (...args) => ensureOpportunityJd(...args),
    recentChatProvenance,
    canIngest,
    isGeneralResume,
    resumeFor,
    picked,
    decision,
    string,
    list,
    modelText,
    shortModelName,
    extractReadableExcerpt,
  })

  const aiActions = createHostAiActions({
    ctx,
    store,
    getControl: () => control,
    isClosed: () => closed,
    getRevision: () => revision,
    getCurrentMode: () => currentMode,
    isSendToModelOffPending: () => pendingSendToModelOff > 0,
    activeLocale,
    defaultModelRoute: () => defaultModelRoute(),
    llmCallConfig: (...args) => llmCallConfig(...args),
    exclusive,
    commit,
    publish,
    createActivityTracker,
    ensureOpportunityJd: (...args) => ensureOpportunityJd(...args),
    resumeActivities,
    activeChatAborts,
    recordingSources,
    getRecordingGrant: () => recordingGrant,
    loadRecording: (...args) => loadRecording(...args),
    canIngest,
    isEvidenceGranted,
    resolveBasisResume,
    resumeFor,
    picked,
    string,
    modelText,
    shortModelName,
    extractReadableExcerpt,
    MINUTE,
  })

  const {
    recordingGrant,
    recordingSummary,
    setRecordingSource,
    registerTranscriptSource,
    loadRecording,
    tick,
    ingest,
  } = createHostWatch({
    ctx,
    store,
    optionalService,
    resolveProjects,
    getControl: () => control,
    isClosed: () => closed,
    getRevision: () => revision,
    getCurrentMode: () => currentMode,
    getRun: () => run,
    setRun: v => { run = v },
    getWakeAt: () => wakeAt,
    setWakeAt: v => { wakeAt = v },
    pendingTurns,
    recordingSources,
    getMarketInsightRun: () => aiActions.getMarketInsightRun(),
    getLastAutoInsightAttemptAt: () => aiActions.getLastAutoInsightAttemptAt(),
    SOURCES,
    MAX_RECORDINGS,
    defaultHistoryDays: DEFAULT_CONFIG.historyDays,
    canIngest,
    invalidate,
    exclusive,
    commit,
    publish,
    activeLocale,
    defaultModelRoute,
    llmCallConfig,
    triage,
    mergeBoards,
    generateMarketInsight: (...args) => aiActions.generateMarketInsight(...args),
    buildMarketSnapshotContext: (...args) => aiActions.buildMarketSnapshotContext(...args),
    marketMissingSkills,
    resumeFor,
    string,
    bool,
  })

  const handlePostRoute = createHostPostRouteHandler({
    ctx,
    store,
    profileKey,
    getControl: () => control,
    isClosed: () => closed,
    getRevision: () => revision,
    activeChatAborts,
    recentChatProvenance,
    defaultModelRoute,
    defaultTabModelRoute,
    llmCallConfig,
    exclusive,
    commit,
    suggestDiscoveryDirections,
    resumeFor,
    picked,
    string,
    modelText,
  })

  let inspectorMatchCtx = null
  async function resolvePatrolProfileAndModel(loc = 'zh') {
    const core = await store.summary()
    const isEn = loc === 'en'
    const { primaryResume, basisResume } = resolveBasisResume(core, isEn)
    const primaryResumeText = primaryResume?.status === 'approved' && typeof primaryResume.text === 'string'
      ? primaryResume.text.slice(0, 4000)
      : ''
    const stateCurrentModel = (typeof control.config.model === 'string' && control.config.model.trim())
      || (typeof control.config.tabModel === 'string' && control.config.tabModel.trim())
      || (await defaultModelRoute().catch(() => ''))
    const patrolProfile = buildPatrolSearchProfile({
      resumeText: primaryResumeText,
      intent: control.intent ?? control.config.intent ?? null,
      jobCategories: control.config.jobCategories,
      goal: control.config.goal,
      searchTerms: control.config.searchTerms,
      targetCities: control.config.targetCities,
      evidence: core.evidence,
      feedback: control.jobFeedback ?? {},
    })
    return { core, primaryResume, basisResume, primaryResumeText, stateCurrentModel, patrolProfile }
  }
  async function ensureInspectorMatchContext(req = null, loc = null) {
    await syncControlIfRevisionChanged()
    const locale = loc || activeLocale(req)
    if (inspectorMatchCtx && inspectorMatchCtx.epoch === controlEpoch && inspectorMatchCtx.locale === locale) {
      return inspectorMatchCtx
    }
    const { patrolProfile, stateCurrentModel } = await resolvePatrolProfileAndModel(locale)
    inspectorMatchCtx = { epoch: controlEpoch, locale, patrolProfile, currentModel: stateCurrentModel }
    return inspectorMatchCtx
  }
  const resolveInspectorJobMatch = (job, ctrl, loc) => {
    const cached = ctrl?.jobMatches?.[job?.id]
    if (inspectorMatchCtx?.patrolProfile && inspectorMatchCtx.epoch === controlEpoch) {
      return resolveCachedJobMatch(cached, job, inspectorMatchCtx.patrolProfile, loc, { currentModel: inspectorMatchCtx.currentModel })?.match ?? cached ?? null
    }
    return cached ?? null
  }

  inspector = createHostInspector({
    store,
    getControl: () => control,
    exclusive,
    resumeFor,
    commitControl: commit,
    publish,
    canExportPdf: () => Boolean(findLocalPdfBrowser()),
    resolveJobMatch: resolveInspectorJobMatch,
  })
  inspector.prepareMatchContext = loc => ensureInspectorMatchContext(null, loc)

  async function summary(req = null, { deferMarket = false } = {}) {
    await syncControlIfRevisionChanged()
    const locale = activeLocale(req)
    const activeBoards = new Set(control.config.boards.map(boardSourceId))
    const {
      core,
      primaryResume,
      basisResume,
      primaryResumeText,
      stateCurrentModel,
      patrolProfile,
    } = await resolvePatrolProfileAndModel(locale)
    inspectorMatchCtx = { epoch: controlEpoch, locale, patrolProfile, currentModel: stateCurrentModel }
    const recordings = recordingSummary(core)
    const recordingNames = new Map(recordings.sources.map(source => [RECORDING_PREFIX + source.id, source.name]))

    const derivedKey = [
      controlEpoch,
      locale,
      stateCurrentModel,
      core.mode,
      core.defaultMasterTrackId || '',
      core.preferences?.timezone || '',
      core.sources.map(s => `${s.id}:${s.revokedAt || ''}:${s.forgottenAt || ''}:${(s.projects || []).join(',')}`).join('|'),
      core.resumes.map(r => `${r.id}:${r.status}:${r.archivedAt || ''}:${r.trackTitle || ''}:${r.updatedAt || r.reviewedAt || r.createdAt || ''}`).join('|'),
      core.evidence.map(e => `${e.id}:${e.status}:${e.shareable ? 1 : 0}:${e.title || ''}:${e.updatedAt || e.reviewedAt || ''}`).join('|'),
    ].join('::')
    const marketKey = `${derivedKey}::${control.marketInsights?.target?.generatedAt || ''}::${control.marketInsights?.all?.generatedAt || ''}::${Math.floor(Date.now() / 60_000)}`

    let view = cachedView?.key === derivedKey ? cachedView : null
    if (!view) {
      const terms = control.config.searchTerms
        .map(raw => ({ raw: String(raw || '').trim(), lower: String(raw || '').trim().toLowerCase() }))
        .filter(entry => entry.lower)
      const matches = opportunity => {
        const hay = `${opportunity.title} ${opportunity.location} ${String(opportunity.jd || '').slice(0, 1200)}`.toLowerCase()
        return terms.filter(term => hay.includes(term.lower)).map(term => term.raw)
      }
      const marketProfile = inferMarketProfile({
        resumeText: primaryResumeText,
        goal: control.config.goal,
        searchTerms: control.config.searchTerms,
        evidence: core.evidence,
        timezone: core.preferences?.timezone || control.config.timezone,
        locale,
      })
      const cachedMatches = control.jobMatches ?? {}
      const feedbackMap = control.jobFeedback ?? {}
      const stageRank = stage => {
        if (['offer_received', 'offer_accepted', 'started'].includes(stage)) return 4
        if (['invited', 'interview_confirmed', 'interview_completed'].includes(stage)) return 3
        if (['contacted', 'resume_sent', 'submitted', 'acknowledged'].includes(stage)) return 2
        if (['rejected', 'withdrawn', 'offer_declined'].includes(stage)) return 0
        return 1
      }
      const receiptsByOpp = indexByOpportunity(control.receipts)
      const draftByOpp = new Map()
      for (const row of control.drafts ?? []) {
        if (row?.opportunityId && !draftByOpp.has(row.opportunityId)) draftByOpp.set(row.opportunityId, row)
      }
      const intelByOpp = new Map()
      for (const row of control.intels ?? []) {
        if (row?.opportunityId && !intelByOpp.has(row.opportunityId)) intelByOpp.set(row.opportunityId, row)
      }
      const probesByOpp = new Map()
      for (const row of Object.values(control.jdProbes ?? {})) {
        if (!row?.opportunityId) continue
        const bucket = probesByOpp.get(row.opportunityId)
        if (bucket) bucket.push(row)
        else probesByOpp.set(row.opportunityId, [row])
      }
      const notesByOpp = indexByOpportunity(control.interviewNotes)
      const isTrackedJob = job => job.receiptCount > 0 || job.provider === 'manual' || job.feedback?.status === 'pinned'
      const isOpenListing = job => !job.closedAt && (job.oneOff === true || activeBoards.has(job.sourceId))
      const mappedJobs = control.opportunities.map(job => {
        const cached = cachedMatches[job.id]
        const resolved = resolveCachedJobMatch(cached, job, patrolProfile, locale, { currentModel: stateCurrentModel })
        const matchWithZone = { ...resolved.match, zone: resolved.zone }
        const feedback = feedbackMap[job.id] ?? null
        const oppReceipts = receiptsByOpp.get(job.id) ?? []
        const jdSalaryHint = job.listedSalary ? '' : extractSalaryHint(job.jd)
        return {
          ...job,
          ...(job.listedSalary
            ? { salaryHint: job.listedSalary, salarySource: 'listed' }
            : (jdSalaryHint ? { salaryHint: jdSalaryHint, salarySource: 'jd' } : {})),
          ...projectOpportunityStage(oppReceipts, job.id),
          matches: matches(job),
          match: matchWithZone,
          feedback,
          receipts: oppReceipts,
          draft: draftByOpp.get(job.id) ?? null,
          intel: intelByOpp.get(job.id) ?? null,
          probes: probesByOpp.get(job.id) ?? [],
          interviewNotes: notesByOpp.get(job.id) ?? [],
          jobNote: control.jobNotes?.[job.id] ?? null,
        }
      }).filter(job => isTrackedJob(job) || isOpenListing(job) || job.interviewNotes.length)

      const jobs = sortOpportunitiesForView({
        mappedJobs,
        patrolProfile,
        feedbackMap,
        isTrackedJob,
        isOpenListing,
        stageRank,
      })
      const trackedActive = jobs.filter(job => isTrackedJob(job) && stageRank(job.stage) > 0)
      const trackedClosed = jobs.filter(job => isTrackedJob(job) && stageRank(job.stage) === 0)
      const visibleFresh = jobs.filter(job => !isTrackedJob(job) && isOpenListing(job))
      const historyOnly = jobs.filter(job => !isTrackedJob(job) && !isOpenListing(job))
      const visibleOpportunities = [
        ...trackedActive,
        ...visibleFresh,
        ...trackedClosed,
        ...historyOnly,
      ]
      view = {
        key: derivedKey,
        marketProfile,
        patrolProfile,
        visibleFresh,
        visibleOpportunities,
      }
      cachedView = view
    }

    const { marketProfile, visibleFresh, visibleOpportunities } = view
    const feedbackMap = control.jobFeedback ?? {}
    const boardsPatrolOn = core.mode === 'search' && activeBoards.size > 0
    const triageSummary = triage.buildTriageSummary({
      visibleFresh,
      patrolProfile,
      feedbackMap,
      basisResume,
      locale,
    })
    const stripCohort = ({ cohort: _drop, ...rest }) => rest
    const grantedEvidence = (core.evidence ?? []).filter(item => isEvidenceGranted(core, item))
    const computeMarketSnapshot = () => {
      if (cachedMarket?.key === marketKey) return cachedMarket
      const rawTarget = analyzeMarketCorpus({
        opportunities: visibleOpportunities,
        allRawOpportunities: control.opportunities,
        activeBoardIds: activeBoards,
        watchResults: control.watch?.results ?? [],
        resumeText: primaryResumeText,
        evidence: grantedEvidence,
        intent: control.intent ?? control.config.intent ?? null,
        jobCategories: control.config.jobCategories,
        goal: control.config.goal, searchTerms: control.config.searchTerms, targetCities: control.config.targetCities,
        history: control.marketHistory ?? [],
        scope: 'target',
        locale,
        basisResume,
        aiReport: unwrapMarketReport(control.marketInsights?.target ?? null),
      })
      const rawAll = analyzeMarketCorpus({
        opportunities: visibleOpportunities,
        allRawOpportunities: control.opportunities,
        activeBoardIds: activeBoards,
        watchResults: control.watch?.results ?? [],
        resumeText: primaryResumeText,
        evidence: grantedEvidence,
        intent: control.intent ?? control.config.intent ?? null,
        jobCategories: control.config.jobCategories,
        goal: control.config.goal, searchTerms: control.config.searchTerms, targetCities: control.config.targetCities,
        history: control.marketHistory ?? [],
        scope: 'all',
        locale,
        basisResume,
        aiReport: unwrapMarketReport(control.marketInsights?.all ?? null),
      })
      cachedMarket = {
        key: marketKey,
        rawTarget,
        target: stripCohort(rawTarget),
        all: stripCohort(rawAll),
      }
      return cachedMarket
    }

    let marketEntry = cachedMarket?.key === marketKey ? cachedMarket : null
    if (!marketEntry && deferMarket) {
      if (!marketWarmupTimer && !closed) {
        marketWarmupTimer = setImmediate(() => {
          marketWarmupTimer = null
          if (!closed && cachedMarket?.key !== marketKey) {
            try { computeMarketSnapshot() } catch {}
          }
        })
      }
    } else if (!marketEntry) {
      marketEntry = computeMarketSnapshot()
    }
    const marketRadar = {
      target: marketEntry?.target ?? null,
      all: marketEntry?.all ?? null,
      loading: !marketEntry,
      reports: {
        target: control.marketInsights?.target ?? null,
        all: control.marketInsights?.all ?? null,
      },
      basisResume,
      running: aiActions.getMarketInsightRun() !== null,
      autoRefreshCheck: marketEntry
        ? shouldAutoRefreshMarketInsight({
          existingReport: control.marketInsights?.target ?? null,
          analysis: marketEntry.rawTarget,
          sendToModel: control.config.sendToModel === true,
          mode: core.mode,
          boardsOn: boardsPatrolOn,
        })
        : { due: false, reason: 'loading' },
    }
    const activeOperations = []
    const nowMs = Date.now()
    for (const [opId, row] of resumeActivities.entries()) {
      if (row && nowMs - row.at < RESUME_ACTIVITY_TTL && row.phase && row.phase !== 'ready' && row.phase !== 'error') {
        const { at, ...visible } = row
        activeOperations.push({ id: opId, ...visible, updatedAt: new Date(at).toISOString() })
      }
    }
    const activeTermSet = new Set((control.config.searchTerms ?? []).map(t => String(t || '').trim().toLowerCase()))
    const dismissedTermSet = new Set((control.config.dismissedTerms ?? []).map(t => String(t || '').trim().toLowerCase()))
    const savedGoalTrimmed = (control.config.goal || '').trim()
    const cachedDirections = control.discoveryDirections
    const directionsMatchGoal = Boolean(cachedDirections)
      && JSON.stringify(normalizeJobCategories(cachedDirections?.jobCategories)) === JSON.stringify(normalizeJobCategories(control.intent?.jobCategories))
      && (!control.intent?.jobCategories?.length || JSON.stringify(cachedDirections?.categoryContext) === JSON.stringify(jobCategoryContext(control.intent.jobCategories)))
      && (typeof cachedDirections.goal === 'string'
        ? cachedDirections.goal.trim() === savedGoalTrimmed
        : savedGoalTrimmed === '')
    const avoidLowers = (patrolProfile.avoidHints ?? []).map(a => String(a || '').trim().toLowerCase()).filter(Boolean)
    const suggestedTerms = (directionsMatchGoal && Array.isArray(cachedDirections?.keywords) ? cachedDirections.keywords : [])
      .map(kw => String(kw || '').trim())
      .filter(kw => {
        const low = kw.toLowerCase()
        return kw && !activeTermSet.has(low) && !dismissedTermSet.has(low)
          && !avoidLowers.some(a => low === a || low.includes(a))
      })
      .slice(0, 8)
    const cua = await getCuaCapability()
    const existingByUrl = new Map()
    const existingIds = new Set()
    for (const opp of control.opportunities ?? []) {
      if (!opp) continue
      if (opp.id) existingIds.add(opp.id)
      if (opp.url) existingByUrl.set(opp.url, opp.id)
    }
    const pendingOpportunities = (control.pendingOpportunities ?? []).map(row => {
      const manualId = `manual:${createStagingSeed(row)}`
      const dupId = (row.url && existingByUrl.get(row.url)) || (existingIds.has(manualId) ? manualId : '')
      const listedSalary = sanitizeListedSalary(row.listedSalary ?? row.salary ?? '')
      return { ...row, ...(listedSalary ? { listedSalary } : {}), ...(dupId ? { duplicateOpportunityId: dupId } : {}) }
    })
    const { workBricks: coreWorkBricks = [], exclusions: coreExclusions = [], notifications: coreNotifications = [], ...corePublic } = core
    const nowWeekCutoff = Date.now() - 7 * 86_400_000
    const activeBricks = core.mode === 'off' ? [] : coreWorkBricks
    const workBricksSummary = {
      recentWeekCount: activeBricks.filter(b => Date.parse(b.occurredAt || '') >= nowWeekCutoff).length,
      totalBuffered: activeBricks.length,
    }
    const hasMigrationFile = existsSync(profileStore.migrationFile)
    const hasPriorUserData = Boolean(
      (core.resumes?.length ?? 0) > 0
      || (control.opportunities?.length ?? 0) > 0
      || (control.config?.boards?.length ?? 0) > 0
      || (core.evidence?.length ?? 0) > 0
      || (core.sources?.length ?? 0) > 0
      || (control.receipts?.length ?? 0) > 0
      || (control.marketHistory?.length ?? 0) > 0
      || Boolean(String(control.config?.goal || '').trim())
      || Boolean(String(control.intent?.roleSummary || '').trim()),
    )
    const upgradeEligibleFromPreV020 = Boolean(!control.freshInstallVersion && (hasMigrationFile || hasPriorUserData))
    return {
      ...corePublic,
      revision: control.revision,
      authEpoch: control.authEpoch,
      intent: control.intent,
      profileKey,
      pluginVersion: PLUGIN_VERSION,
      upgradeEligibleFromPreV020,
      marketProfile,
      marketRadar,
      activeOperations,
      patrolProfile: {
        effectiveQueries: patrolProfile.effectiveQueries,
        expandedQueries: patrolProfile.expandedQueries,
        derivedSynonyms: [],
        suggestedTerms,
        targetCities: patrolProfile.targetCities,
        avoidHints: patrolProfile.avoidHints,
      },
      triageSummary,
      resumeTemplates: localResumeTemplates,
      capabilities: { pdfExport: Boolean(findLocalPdfBrowser()), cua },
      pendingOpportunities,
      workBricksSummary,
      sources: corePublic.sources.filter(source => !source.id.startsWith(RECORDING_PREFIX)),
      resumes: corePublic.resumes.map(item => (
        item.kind === 'tailored'
          ? { ...item, previewText: ['pending', 'approved'].includes(item.status) && typeof item.text === 'string' ? item.text : null }
          : item
      )),
      evidence: corePublic.evidence.map(item => ({ ...release(item), sourceName: recordingNames.get(item.sourceId), granted: isEvidenceGranted(core, item) })),
      config: { ...control.config, ...corePublic.preferences, evidenceExclusions: coreExclusions, mode: corePublic.mode,
        sources: corePublic.sources.filter(source => !source.revokedAt && !source.id.startsWith(RECORDING_PREFIX)) },
      notifications: coreNotifications,
      intakes: (control.intakes ?? []).filter(item => item.status === 'pending')
        .slice(-8).reverse().map(({ id, kind, summary, question, data, opportunityId }) => ({
          id, kind, summary, question, data, opportunityId,
          opportunityTitle: control.opportunities.find(job => job.id === (opportunityId ?? data?.opportunityId))?.title,
        })),
      opportunities: visibleOpportunities,
      discoveredCompanies: control.discoveredCompanies ?? null,
      discoveryDirections: control.discoveryDirections ?? null,
      recordings,
      watch: { ...control.watch, running: run !== null, queued: wakeAt !== null,
        nextRun: wakeAt !== null && (!control.watch.nextRun || wakeAt < Date.parse(control.watch.nextRun))
          ? new Date(wakeAt).toISOString() : control.watch.nextRun },
      personalSync: { ...control.personalSync, running: scheduleRun !== null },
    }
  }

  async function recordJobFeedback(body) {
    const id = string(body?.id, 255, '岗位编号')
    const job = picked(control, id)
    const status = typeof body?.status === 'string' ? body.status.trim() : ''
    const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 40) : ''
    if (!['dismissed', 'pinned', 'clear'].includes(status)) throw new Error('反馈状态无效。')
    // Preserve upgraded pre-fix rubric/legacy caches stored under legacy dismiss-count fingerprints.
    let canonicalFp = ''
    let legacyDismissFp = ''
    let canonicalFp1200 = ''
    let legacyDismissFp1200 = ''
    if (Object.keys(control.jobMatches ?? {}).length > 0 && Object.values(control.jobFeedback ?? {}).some(f => f?.status === 'dismissed')) {
      const core = await store.summary()
      const primary = resumeFor(core.resumes, undefined, core.defaultMasterTrackId)
      const preProfile = buildPatrolSearchProfile({
        resumeText: primary?.status === 'approved' && typeof primary.text === 'string' ? primary.text.slice(0, 4000) : '',
        intent: control.intent ?? control.config.intent ?? null,
        jobCategories: control.config.jobCategories,
        goal: control.config.goal, searchTerms: control.config.searchTerms, targetCities: control.config.targetCities,
        evidence: core.evidence,
        feedback: control.jobFeedback ?? {},
      })
      canonicalFp = preProfile.fingerprint || ''
      legacyDismissFp = preProfile.legacyDismissFingerprint || ''
      canonicalFp1200 = preProfile.legacyFingerprint1200 || ''
      legacyDismissFp1200 = preProfile.legacyDismissFingerprint1200 || ''
    }
    await commit(next => {
      if (((canonicalFp && legacyDismissFp) || (canonicalFp1200 && legacyDismissFp1200)) && next.jobMatches) {
        const migrated = { ...next.jobMatches }
        let touched = false
        for (const [oppId, match] of Object.entries(migrated)) {
          if (legacyDismissFp && canonicalFp && match?.fingerprint === legacyDismissFp) {
            migrated[oppId] = { ...match, fingerprint: canonicalFp }
            touched = true
          } else if (legacyDismissFp1200 && canonicalFp1200 && match?.fingerprint === legacyDismissFp1200) {
            migrated[oppId] = { ...match, fingerprint: canonicalFp1200 }
            touched = true
          }
        }
        if (touched) next.jobMatches = migrated
      }
      const map = { ...(next.jobFeedback ?? {}) }
      if (status === 'clear') {
        delete map[id]
      } else {
        map[id] = {
          status,
          reason: ['direction', 'location', 'company', 'seniority', 'other'].includes(reason) ? reason : '',
          company: job.company || '',
          title: job.title || '',
          location: job.location || '',
          at: new Date().toISOString(),
        }
      }
      next.jobFeedback = map
    })
    publish('opportunities.updated', { opportunityId: id, feedback: status })
    return { id, status, reason }
  }

  function invalidate() {
    revision += 1
    cuaProbeGen += 1
    cachedView = null
    cachedMarket = null
    inspectorMatchCtx = null
    cachedCua = null
    triage.clearPreviews()
    inspector?.reset?.()
    run?.abort.abort()
    triage.abort()
    aiActions.abortAll()
    for (const controller of activeChatAborts) controller.abort()
  }

  async function configure(patch, sessionProjects, { refreshWatch = true, expectedRevision = null } = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('设置格式无效。')
    await syncControlIfRevisionChanged()
    validateConfig(patch, control.config)
    const validatedExclusions = 'evidenceExclusions' in patch ? validateExclusionsList(patch.evidenceExclusions) : null
    const sources = 'sources' in patch ? authorizeList(patch.sources) : null
    if ('mode' in patch && !MODES.has(patch.mode)) throw new Error('请选择牛马经纪人的工作方式。')
    const explicitRev = expectedRevision ?? (Number.isInteger(patch.expectedRevision) ? patch.expectedRevision : null)
    const disablingSendToModel = patch.sendToModel === false
    if (disablingSendToModel) {
      if (control.config.sendToModel === true) invalidate()
      pendingSendToModelOff += 1
    }
    try {
      const preferences = Object.fromEntries(['timezone', 'notificationHour', 'notificationEndHour',
        'notificationsEnabled', 'allowReflections'].filter(key => key in patch).map(key => [key, patch[key]]))
      const patchKeys = Object.keys(patch)
      const categoryPatch = 'jobCategories' in patch || (patch.intent && typeof patch.intent === 'object' && 'jobCategories' in patch.intent)
      const isDisplayOnly = !categoryPatch && !sessionProjects
        && !('sources' in patch)
        && !('mode' in patch)
        && Object.keys(preferences).length === 0
        && patchKeys.length > 0
        && patchKeys.every(key => key === 'locale' || key === 'autoJobIntel' || key === 'tabAutocomplete'
          || key === 'reasoningEffort' || key === 'tabReasoningEffort' || key === 'dismissedTerms'
          || key === 'careerLevel' || key === 'evidenceExclusions' || key === 'targetCities'
          || key === 'targetCityAdd' || key === 'targetCityRemove' || key === 'excludeCityAdd'
          || key === 'excludeCityRemove' || key === 'targetSeniority' || key === 'dismissMigrationReview'
          || key === 'intent' || key === 'expectedRevision')
      const preserveWatchSchedule = !sessionProjects
        && !('sources' in patch)
        && !('mode' in patch)
        && Object.keys(preferences).length === 0
        && patchKeys.length > 0
        && patchKeys.every(key => key === 'locale' || key === 'autoJobIntel' || key === 'tabAutocomplete'
          || key === 'reasoningEffort' || key === 'tabReasoningEffort' || key === 'boards'
          || key === 'goal' || key === 'jobCategories' || key === 'hiringScope' || key === 'searchTerms' || key === 'targetCities'
          || key === 'targetCityAdd' || key === 'targetCityRemove' || key === 'excludeCityAdd'
          || key === 'excludeCityRemove' || key === 'targetSeniority' || key === 'dismissMigrationReview'
          || key === 'intent' || key === 'dismissedTerms' || key === 'discoverFromWeb'
          || key === 'personalSchedule' || key === 'careerLevel' || key === 'evidenceExclusions'
          || key === 'intervalMinutes' || key === 'expectedRevision')
      const shouldRefreshWatch = refreshWatch && !preserveWatchSchedule
      if (!preserveWatchSchedule) invalidate()
      else if (!isDisplayOnly && (categoryPatch || 'boards' in patch || 'goal' in patch || 'hiringScope' in patch || 'searchTerms' in patch)) {
        triage.abort()
        aiActions.abortMarketInsight()
      }

      const bumpAuthEpoch = Boolean(sessionProjects || sources || 'mode' in patch)
      const txOut = await commit(nextState => {
        const nowIso = store.timestamp()
        const careerState = store.attachScoped(nextState.career)
        const prevCareerMode = careerState.mode
        const prevActiveSources = careerState.sources
          .filter(row => !row.revokedAt && !row.id.startsWith('recording:'))
          .map(({ id, projects }) => ({ id, projects }))
        const existingSessionGrant = careerState.sources.find(row => row.id === SESSION_SOURCE && !row.revokedAt)

        if (Object.keys(preferences).length) applyPreferencesToCareerState(careerState, preferences, nowIso)
        if (sessionProjects) {
          if (sessionProjects.length) applyAuthorizeSourceToCareerState(careerState, { id: SESSION_SOURCE, projects: sessionProjects }, nowIso)
          else if (existingSessionGrant) applyRevokeSourceToCareerState(careerState, SESSION_SOURCE, nowIso)
        } else if (sources) {
          for (const source of careerState.sources) {
            if (!source.revokedAt && !source.id.startsWith('recording:') && !sources.some(row => row.id === source.id)) {
              applyRevokeSourceToCareerState(careerState, source.id, nowIso)
            }
          }
          for (const row of sources) applyAuthorizeSourceToCareerState(careerState, row, nowIso)
        }
        if ('mode' in patch) applyModeToCareerState(careerState, patch.mode)
        if (validatedExclusions !== null) applyExclusionsToCareerState(careerState, validatedExclusions)

        const prevCategories = normalizeJobCategories(nextState.intent?.jobCategories)
        const prevConfig = nextState.config
        const nextConfig = validateConfig(patch, prevConfig)
        nextState.intent = applyIntentPatch(nextState.intent, patch)
        nextConfig.targetCities = intentTargetCitiesForConfig(nextState.intent)
        nextConfig.searchTerms = [...nextState.intent.searchTerms]
        nextConfig.jobCategories = [...nextState.intent.jobCategories]
        delete nextConfig.expectedRevision
        nextState.config = nextConfig

        const prevGoalTrimmed = (prevConfig.goal || '').trim()
        const nextGoalTrimmed = (nextConfig.goal || '').trim()
        const modelChanged = (nextConfig.model || '') !== (prevConfig.model || '')
          || (nextConfig.tabModel || '') !== (prevConfig.tabModel || '')
        const categoriesChanged = JSON.stringify(prevCategories) !== JSON.stringify(nextState.intent.jobCategories)
        if (categoriesChanged && nextState.triageMeta?.autoKey) nextState.triageMeta = { ...nextState.triageMeta, autoKey: '' }
        if (nextGoalTrimmed !== prevGoalTrimmed || categoriesChanged) {
          nextState.discoveryDirections = null
        }
        if (modelChanged && nextState.jobMatches) {
          for (const [oppId, match] of Object.entries(nextState.jobMatches)) {
            if (match?.uncertaintyCode === 'context_window_exceeded') delete nextState.jobMatches[oppId]
          }
          if (nextState.triageMeta?.autoKey) nextState.triageMeta = { ...nextState.triageMeta, autoKey: '' }
        }
        const effectiveMode = careerState.mode
        if (!isDisplayOnly) {
          if (sessionProjects || (sources && JSON.stringify(prevActiveSources) !== JSON.stringify(sources))) {
            nextState.drafts = []
          }
          if ((nextConfig.historyDays ?? Infinity) > (prevConfig.historyDays ?? Infinity)) nextState.cursors = {}
          if (effectiveMode === 'off') {
            nextState.watch.nextRun = null
            nextState.watch.sessionNextRun = null
            nextState.watch.pendingSessionIds = []
          } else if (prevCareerMode !== 'off' || patch.mode) {
            if (shouldRefreshWatch) nextState.watch.nextRun = new Date().toISOString()
            else if ('intervalMinutes' in patch) {
              const anchorRaw = nextState.watch.lastBoardRun !== undefined ? nextState.watch.lastBoardRun : nextState.watch.lastRun
              const previous = Date.parse(anchorRaw ?? '')
              const anchor = Number.isFinite(previous) ? previous : Date.now()
              nextState.watch.nextRun = new Date(anchor + nextConfig.intervalMinutes * MINUTE).toISOString()
            }
          }
        }
        return {
          mode: effectiveMode,
          sessionGrant: careerState.sources.find(row => row.id === SESSION_SOURCE && !row.revokedAt),
          revision: (nextState.revision ?? 0) + 1,
        }
      }, { expectedRevision: explicitRev, bumpAuthEpoch, withCatalog: false, withEvals: true, withJds: false })

      currentMode = txOut.mode
      sessionGrant = txOut.sessionGrant
      if (!isDisplayOnly && (shouldRefreshWatch || patch.mode === 'off')) wakeAt = null
      if (sessionProjects || sources || patch.mode === 'off') pendingTurns.clear()
      publish('settings.changed')
      return { mode: txOut.mode, revision: control.revision }
    } finally {
      if (disablingSendToModel) pendingSendToModelOff = Math.max(0, pendingSendToModelOff - 1)
    }
  }

  function configureSessionScope(body) {
    const projects = [...new Set(list(body.projects, 100, '对话范围')
      .map(value => string(value, 128, '对话范围')))]
    if (projects.includes('*') && projects.length !== 1) throw new Error('全部对话已涵盖所有工作区。')
    for (const project of projects.filter(value => value !== '*')) {
      if (!project.startsWith(WORKSPACE_SCOPE_PREFIX)) {
        if (sessionGrant?.projects.includes(project)) continue
        throw new Error('请选择现有的 DSH 工作区。')
      }
      if (!registry()?.get(project.slice(WORKSPACE_SCOPE_PREFIX.length))) {
        throw new Error('所选的 DSH 工作区已不可用，请重新选择。')
      }
    }
    const patch = Object.fromEntries(['mode', 'model', 'tabModel', 'sendToModel', 'watchSessions', 'historyDays']
      .filter(key => Object.hasOwn(body, key)).map(key => [key, body[key]]))
    if (!('historyDays' in patch) && projects.some(value => value === '*' || value.startsWith(WORKSPACE_SCOPE_PREFIX))) {
      patch.historyDays = null
    }
    return configure(patch, projects)
  }

  function marketMissingSkills(state = control) {
    const rawGaps = state?.marketInsights?.target?.report?.personalAlignment?.gaps
      ?? state?.marketInsights?.target?.resumeAlignment?.gaps
      ?? state?.marketInsights?.target?.gaps
      ?? []
    return (Array.isArray(rawGaps) ? rawGaps : [])
      .map(g => (typeof g === 'string' ? g : (g?.skill || g?.area || g?.name || '')))
      .map(s => String(s || '').trim())
      .filter(Boolean)
      .slice(0, 6)
  }

  function normalizeOpportunityUrl(rawUrl) {
    const cleanUrl = string(rawUrl ?? '', 2000, '岗位链接', true)
    if (!cleanUrl) return ''
    const url = URL.parse(cleanUrl)
    if (!url || url.protocol !== 'https:' || url.username || url.password) {
      throw new Error('岗位链接需为有效的 HTTPS 链接，或留空。')
    }
    if (!url.hash || !(url.hash.length > 2 && (url.hash.startsWith('#/') || url.hash.startsWith('#!')))) {
      url.hash = ''
    }
    return url.href
  }

  function extractDetailIdentity(raw) {
    const target = resolveOpportunityDetailTarget({
      detailProvider: raw?.detailProvider || raw?.provider,
      detailSourceId: raw?.detailSourceId || raw?.sourceId,
      externalId: raw?.externalId,
    })
    if (!target) return {}
    return {
      detailProvider: target.provider,
      detailSourceId: String(raw?.detailSourceId || raw?.sourceId || ''),
      externalId: target.externalId,
    }
  }

  function buildManualOpportunityRecord(raw, existingOpportunities = control.opportunities) {
    const company = string(raw?.company, 160, '公司')
    const title = string(raw?.title, 300, '岗位')
    const location = string(raw?.location ?? '', 300, '位置', true)
    const href = normalizeOpportunityUrl(raw?.url ?? '')
    const seed = href || `${company.toLowerCase()}\0${title.toLowerCase()}\0${location.toLowerCase()}`
    const id = `manual:${createHash('sha256').update(seed).digest('hex').slice(0, 24)}`
    const prior = (existingOpportunities ?? []).find(job => job.id === id || (href && job.url === href)) ?? null
    const targetId = prior?.id || id
    const incomingJd = string(raw?.jd ?? '', 12_000, '职位描述', true)
    const priorHasFullJd = Boolean(prior && prior.jd && String(prior.jd).trim() && !prior.jdPreview)
    const incomingSite = typeof raw?.sourceSite === 'string' ? raw.sourceSite.trim().slice(0, 60) : ''
    const sourceSite = inferSourceSiteFromUrl(href || (prior?.url ?? ''), incomingSite) || (prior?.sourceSite || '')
    const captureMode = typeof raw?.captureMode === 'string' && raw.captureMode.trim()
      ? raw.captureMode.trim().slice(0, 32)
      : (prior?.captureMode || '')
    const listedSalary = sanitizeListedSalary(raw?.listedSalary ?? raw?.salary ?? '') || sanitizeListedSalary(prior?.listedSalary ?? '')
    const rawDetail = extractDetailIdentity(raw)
    const detailIdentity = Object.keys(rawDetail).length ? rawDetail : extractDetailIdentity(prior)
    const incomingPreview = raw?.jdPreview === true
    const nextJd = (priorHasFullJd && incomingPreview) ? prior.jd : (incomingJd || (prior?.jd ?? ''))
    const jdChanged = Boolean(nextJd && nextJd !== (prior?.jd ?? ''))
    const job = {
      ...(prior ?? {}),
      id: targetId,
      provider: prior?.provider && prior.provider !== 'manual' ? prior.provider : 'manual',
      sourceId: prior?.sourceId && prior.sourceId !== 'manual' ? prior.sourceId : 'manual',
      company,
      title,
      location,
      jd: nextJd,
      url: href || (prior?.url ?? ''),
      ...(sourceSite ? { sourceSite } : {}), ...(captureMode ? { captureMode } : {}),
      ...(listedSalary ? { listedSalary } : {}),
      ...detailIdentity,
      firstSeenAt: prior?.firstSeenAt ?? new Date().toISOString(),
      verifiedAt: prior?.verifiedAt ?? null,
      trust: prior?.trust ?? 'user_provided',
    }
    delete job.closedAt
    if (!listedSalary) delete job.listedSalary
    if (incomingPreview && !priorHasFullJd) {
      job.jdPreview = true
      delete job.jdPreviewHash
    } else if (priorHasFullJd || (incomingJd && !incomingPreview && (!prior?.jdPreview || jdChanged))) {
      delete job.jdPreview
      delete job.jdPreviewHash
    }
    return { job, prior }
  }

  async function upsertJob(raw) {
    let outcome
    await commit(next => {
      const { job, prior } = buildManualOpportunityRecord(raw, next.opportunities)
      outcome = { job, updated: Boolean(prior) }
      next.opportunities = [...next.opportunities.filter(item => item.id !== job.id), job]
      if (prior && prior.jd !== job.jd && next.jobMatches?.[job.id]) {
        delete next.jobMatches[job.id]
        triage.resetCooldown()
      }
    })
    publish('opportunity.added', { opportunityId: outcome.job.id, updated: outcome.updated })
    return outcome
  }

  async function addJob(raw) {
    return (await upsertJob(raw)).job
  }

  async function commitManualOpportunities(rawItems, { defaultCaptureMode = '' } = {}) {
    const items = Array.isArray(rawItems) ? rawItems : (rawItems ? [rawItems] : [])
    if (!items.length || items.length > 10) {
      throw new Error('每次批量导入 1 至 10 个岗位，请分批提交。')
    }
    const mode = typeof defaultCaptureMode === 'string' && defaultCaptureMode.trim() ? defaultCaptureMode.trim().slice(0, 32) : ''
    const outcomes = []
    let addedCount = 0
    let updatedCount = 0
    let jdChanged = false
    await commit(next => {
      outcomes.length = 0
      addedCount = 0
      updatedCount = 0
      jdChanged = false
      let nextOpps = Array.isArray(next.opportunities) ? next.opportunities.slice() : []
      for (const raw of items) {
        const entry = mode && !raw?.captureMode ? { ...raw, captureMode: mode } : raw
        const { job, prior } = buildManualOpportunityRecord(entry, nextOpps)
        nextOpps = [...nextOpps.filter(item => item.id !== job.id), job]
        outcomes.push({ job, updated: Boolean(prior) })
        if (prior) {
          updatedCount += 1
          if (prior.jd !== job.jd && next.jobMatches?.[job.id]) {
            delete next.jobMatches[job.id]
            jdChanged = true
          }
        } else {
          addedCount += 1
        }
      }
      next.opportunities = nextOpps
    })
    if (jdChanged) triage.resetCooldown()
    for (const entry of outcomes) {
      publish('opportunity.added', { opportunityId: entry.job.id, updated: entry.updated })
    }
    const opportunities = outcomes.map(entry => entry.job)
    return { committedCount: opportunities.length, addedCount, updatedCount, opportunities }
  }

  async function stageOpportunities(rawItems, meta = {}) {
    const items = Array.isArray(rawItems) ? rawItems : (rawItems ? [rawItems] : [])
    if (!items.length || items.length > 10) {
      throw new Error('每次暂存 1 至 10 个岗位，请分批读取。')
    }
    const nowIso = new Date().toISOString()
    const captureMode = typeof meta?.captureMode === 'string' && meta.captureMode.trim() ? meta.captureMode.trim().slice(0, 32) : 'cua'
    const normalized = items.map(raw => {
      const company = string(raw?.company, 160, '公司')
      const title = string(raw?.title, 300, '岗位')
      const location = string(raw?.location ?? '', 300, '位置', true)
      const url = normalizeOpportunityUrl(raw?.url ?? '')
      const jd = string(raw?.jd ?? '', 12_000, '职位描述', true)
      const sourceSite = inferSourceSiteFromUrl(url, typeof raw?.sourceSite === 'string' ? raw.sourceSite : '')
      const seedKey = createStagingSeed({ company, title, location, url })
      const id = `staged:${randomUUID().slice(0, 16)}`
      const listedSalary = sanitizeListedSalary(raw?.listedSalary ?? raw?.salary ?? '')
      const detailIdentity = extractDetailIdentity(raw)
      return {
        id, seedKey, company, title, location, url, jd,
        ...(raw?.jdPreview === true ? { jdPreview: true } : {}),
        ...(listedSalary ? { listedSalary } : {}),
        ...detailIdentity, sourceSite, capturedAt: nowIso, captureMode,
      }
    })
    await commit(next => {
      const existing = Array.isArray(next.pendingOpportunities) ? next.pendingOpportunities.slice() : []
      normalized.forEach((entry, i) => {
        let priorSalary = ''
        const filtered = existing.filter(item => {
          const same = item.id === entry.id || (item.seedKey || createStagingSeed(item)) === entry.seedKey || Boolean(entry.url && item.url === entry.url)
          if (same && !priorSalary) priorSalary = item.listedSalary || ''
          return !same
        })
        const listedSalary = mergeListedSalary(priorSalary, entry.listedSalary)
        normalized[i] = listedSalary ? { ...entry, listedSalary } : entry
        existing.splice(0, existing.length, ...filtered, normalized[i])
      })
      next.pendingOpportunities = existing.slice(-30)
    })
    publish('opportunity.staged', { count: normalized.length })
    return { staged: normalized, count: normalized.length }
  }

  function createActivityTracker(rawOperationId, kind, initialMeta = {}) {
    const operationId = rawOperationId == null ? null : string(rawOperationId, 36, '操作编号')
    if (operationId && !activityIdPattern.test(operationId)) throw new Error('操作编号无效。')
    const startedAt = Date.now()
    let current = { kind, phase: 'reading', startedAt, ...initialMeta }
    const update = (phase, extra = {}) => {
      if (!operationId) return
      current = { ...current, ...extra, ...(phase ? { phase } : {}), at: Date.now(), elapsedMs: Date.now() - startedAt }
      resumeActivities.delete(operationId)
      resumeActivities.set(operationId, current)
      while (resumeActivities.size > 64) resumeActivities.delete(resumeActivities.keys().next().value)
    }
    if (operationId) update('reading')
    return { operationId, update, startedAt }
  }

  const SALARY_DETAIL_PROVIDERS = new Set(['greenhouse', 'ashby', 'lever'])
  const inFlightJdFetch = new Map()
  const salaryHydratedIds = new Set()
  async function ensureOpportunityJd(id, { strict = false, signal = null } = {}) {
    const existing = picked(control, id)
    const hasFullJd = Boolean(existing.jd && String(existing.jd).trim() && !existing.jdPreview)
    const target = resolveOpportunityDetailTarget(existing)
    const needsSalaryOnly = hasFullJd
      && !existing.listedSalary
      && !salaryHydratedIds.has(id)
      && Boolean(target && SALARY_DETAIL_PROVIDERS.has(target.provider))
    if (hasFullJd && !needsSalaryOnly) {
      return { opportunity: existing, jd: existing.jd, fetched: false, cached: true }
    }
    if (!target) {
      return { opportunity: existing, jd: existing.jd || '', fetched: false, cached: true }
    }
    if (closed || signal?.aborted) {
      return { opportunity: existing, jd: hasFullJd ? existing.jd : '', fetched: false, cached: hasFullJd, aborted: true }
    }
    let entry = inFlightJdFetch.get(id)
    if (!entry) {
      const callers = new Set()
      const promise = (async () => {
        try {
          const hasActiveCaller = () => !closed && [...callers].some(caller => !caller.aborted)
          const detail = await fetchOpportunityDetail(existing)
          if (!hasActiveCaller()) {
            return { opportunity: existing, jd: hasFullJd ? existing.jd : '', fetched: true, cached: hasFullJd, aborted: true }
          }
          if (SALARY_DETAIL_PROVIDERS.has(target.provider)) salaryHydratedIds.add(id)
          const jd = typeof detail?.jd === 'string' ? detail.jd.trim() : ''
          const detailSalary = mergeListedSalary('', detail?.listedSalary)
          if (!hasFullJd && !jd && !detailSalary) return { opportunity: existing, jd: '', fetched: true, cached: false }
          if (hasFullJd && !detailSalary) return { opportunity: existing, jd: existing.jd, fetched: true, cached: true }
          let updated = existing
          let changed = false
          let jdChanged = false
          let committed = false
          await exclusive(async () => {
            if (!hasActiveCaller()) return
            await commit(next => {
              const row = next.opportunities.find(item => item.id === id)
              if (!row) return
              if (jd && (row.jdPreview || !row.jd || !String(row.jd).trim())) {
                const prevJd = row.jd || ''
                const prevPreview = Boolean(row.jdPreview)
                const nextPreview = detail?.jdPreview === true
                if (nextPreview) {
                  row.jdPreview = true
                  delete row.jdPreviewHash
                } else if (row.jdPreview) {
                  row.jdPreviewHash = createHash('sha256').update(prevJd).digest('hex')
                  delete row.jdPreview
                  changed = true
                  jdChanged = true
                }
                row.jd = jd
                if (prevJd !== jd || prevPreview !== nextPreview) {
                  changed = true
                  jdChanged = true
                  if (next.jobMatches?.[id]) {
                    delete next.jobMatches[id]
                    triage.resetCooldown()
                  }
                }
              }
              if (!row.listedSalary && detailSalary) {
                row.listedSalary = detailSalary
                changed = true
              }
              updated = { ...row }
            })
            committed = true
          })
          if (!committed) {
            return { opportunity: existing, jd: hasFullJd ? existing.jd : '', fetched: true, cached: hasFullJd, aborted: true }
          }
          return { opportunity: updated, jd: updated.jd || jd || existing.jd || '', fetched: true, cached: false, changed, jdChanged }
        } catch (err) {
          if (strict && !hasFullJd) throw err
          return { opportunity: existing, jd: hasFullJd ? existing.jd : '', fetched: true, cached: hasFullJd, error: err?.message || 'Fetch failed' }
        } finally {
          inFlightJdFetch.delete(id)
        }
      })()
      entry = { promise, callers }
      inFlightJdFetch.set(id, entry)
    }
    const caller = { aborted: false }
    entry.callers.add(caller)
    if (!signal) return entry.promise
    let onAbort
    const abortedPromise = new Promise(resolve => {
      onAbort = () => {
        caller.aborted = true
        resolve({ opportunity: existing, jd: '', fetched: false, cached: false, aborted: true })
      }
      if (signal.aborted) {
        onAbort()
      } else {
        signal.addEventListener('abort', onAbort, { once: true })
      }
    })
    try {
      return await Promise.race([entry.promise, abortedPromise])
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }

  function hostDefaultModelSelection() {
    let sel = null
    try {
      const svc = optionalService('agentDefaultModel')
      sel = svc?.currentSelection?.() ?? null
    } catch {
      return null
    }
    const provider = typeof sel?.provider === 'string' ? sel.provider.trim() : ''
    const model = typeof sel?.model === 'string' ? sel.model.trim() : ''
    if (!provider || !model) return null
    const reasoningEffort = typeof sel?.reasoningEffort === 'string' && sel.reasoningEffort.trim()
      ? sel.reasoningEffort.trim()
      : ''
    let available = false
    let providerLookupFailed = false
    try {
      const providers = ctx.llm?.listProviders?.() ?? []
      available = providers.some(item => item?.id === provider)
    } catch {
      providerLookupFailed = true
    }
    return {
      route: `${provider}:${model}`,
      provider,
      model,
      available,
      ...(providerLookupFailed ? { providerLookupFailed: true } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
    }
  }

  function effectiveReasoningEffortFor(route, baseConfig = control.config, { kind = 'main' } = {}) {
    const explicitEffort = kind === 'tab'
      ? (typeof baseConfig?.tabReasoningEffort === 'string' ? baseConfig.tabReasoningEffort.trim() : '')
      : (typeof baseConfig?.reasoningEffort === 'string' ? baseConfig.reasoningEffort.trim() : '')
    if (explicitEffort) return explicitEffort
    const explicitModel = kind === 'tab'
      ? Boolean((typeof baseConfig?.tabModel === 'string' && baseConfig.tabModel.trim()) || (typeof baseConfig?.model === 'string' && baseConfig.model.trim()))
      : Boolean(typeof baseConfig?.model === 'string' && baseConfig.model.trim())
    if (explicitModel) return ''
    const hostDefault = hostDefaultModelSelection()
    if (hostDefault && route === hostDefault.route && hostDefault.reasoningEffort) {
      return hostDefault.reasoningEffort
    }
    return ''
  }

  function llmCallConfig(baseConfig, route, overrides = {}, { kind = 'main' } = {}) {
    const resolvedEffort = effectiveReasoningEffortFor(route, baseConfig, { kind })
    return {
      ...baseConfig,
      model: route,
      ...(kind === 'tab'
        ? { reasoningEffort: resolvedEffort, tabReasoningEffort: resolvedEffort }
        : { reasoningEffort: resolvedEffort }),
      ...overrides,
    }
  }

  async function defaultModelRoute() {
    if (control.config.model) return control.config.model
    // Follow DSH's configured default provider/model directly; return '' when unconfigured rather than guessing another provider.
    const hostDefault = hostDefaultModelSelection()
    if (hostDefault?.route) return hostDefault.route
    return ''
  }

  async function defaultTabModelRoute() {
    if (control.config.tabModel) return control.config.tabModel
    return defaultModelRoute()
  }

  function resumeActivity(id) {
    const row = resumeActivities.get(id)
    if (row && Date.now() - row.at < RESUME_ACTIVITY_TTL) {
      const { at, ...visible } = row
      return { ...visible, updatedAt: new Date(at).toISOString() }
    }
    resumeActivities.delete(id)
    return null
  }

  async function draftIntake(body, locale, signal = undefined) {
    const startedAt = Date.now()
    const loc = normalizeLocale(locale || activeLocale(), 'zh')
    const isEn = loc === 'en'
    const text = string(body.text, 24_000, '交给经纪人的内容')
    const resolvedModel = (typeof body.model === 'string' && body.model.trim()) || await defaultModelRoute()
    const model = string(resolvedModel, 200, '模型', true)
    const core = await store.summary()
    const previous = (control.intakes ?? []).find(item => item.id === body.priorId && item.status === 'pending')
    if (previous && previous.model !== model) throw new Error(isEn ? 'Please keep using the same model for this draft, or start a new request.' : '请沿用这条提案的模型，或另起一条任务。')
    const opportunityId = body.opportunityId ?? previous?.opportunityId
    const selectedIds = Array.isArray(body.selectedOpportunityIds)
      ? [...new Set(body.selectedOpportunityIds.map(id => (typeof id === 'string' ? id.trim() : '')).filter(Boolean))].slice(0, 8)
      : []
    const selectedSet = new Set(selectedIds)
    const stageRankOf = (stage, closedAt) => {
      if (stage === 'offer_received' || stage === 'offer_accepted' || stage === 'started') return 4
      if (stage === 'invited' || stage === 'interviewing' || stage === 'interview_invited' || stage === 'interview_confirmed' || stage === 'interview_completed') return 3
      if (stage === 'submitted' || stage === 'acknowledged' || stage === 'contacted' || stage === 'application_submitted' || stage === 'application_acknowledged' || stage === 'contact_sent' || stage === 'resume_sent') return 2
      if (closedAt || stage === 'rejected' || stage === 'withdrawn' || stage === 'offer_declined') return 0
      return 1
    }
    const activeBoards = new Set(control.config.boards.map(boardSourceId))
    const terms = (control.config.searchTerms ?? [])
      .map(raw => ({ raw: String(raw || '').trim(), lower: String(raw || '').trim().toLowerCase() }))
      .filter(entry => entry.lower)
    const jobMatches = opportunity => {
      const hay = [opportunity.title, opportunity.location, opportunity.jd?.slice(0, 1200)].join(' ').toLowerCase()
      return terms.filter(term => hay.includes(term.lower)).map(term => term.raw)
    }
    const searchSources = intakeSearchSources(text, control.config.boards, body.viewSourceIds)
    const allowOneOff = !body.viewSourceIds?.length && !hiringScopesFromText(text).length && !findNamedCompanyBoards(text).length
    const jobs = opportunityId
      ? [picked(control, opportunityId)]
      : control.opportunities
          .map(job => {
            const proj = projectOpportunityStage(control.receipts, job.id)
            return {
              ...job,
              ...proj,
              matches: jobMatches(job),
              stageRank: stageRankOf(proj.stage, job.closedAt),
            }
          })
          .filter(job => {
            if (selectedSet.has(job.id)) return true
            if (searchSources) return !job.closedAt && (searchSources.has(job.sourceId) || (job.oneOff === true && allowOneOff)) && (!terms.length || job.matches.length)
            return job.receiptCount || job.provider === 'manual'
              || ((job.oneOff === true || activeBoards.has(job.sourceId)) && !job.closedAt && (!terms.length || job.matches.length))
          })
          .sort((a, b) => (Number(selectedSet.has(b.id)) - Number(selectedSet.has(a.id)))
            || (b.stageRank - a.stageRank)
            || (b.receiptCount - a.receiptCount)
            || (b.matches.length - a.matches.length)
            || (b.verifiedAt ?? '').localeCompare(a.verifiedAt ?? ''))
    const validSelectedIds = selectedIds.filter(id => jobs.some(job => job.id === id))
    const isLightPreference = !opportunityId
      && validSelectedIds.length === 0
      && !previous
      && text.length <= 140
      && /(?:巡检|盯盘|频率|频次|间隔|定时|提醒|通知|时区|职业观察|patrol|check every|cadence|frequency|interval|schedule|alert|notification|timezone|time zone|reflection)/iu.test(text)
      && !/(?:筛选|对比|比较|哪几个|推荐|面试|投递|offer|简历|岗位|公司|compare|filter|recommend|interview|apply|resume|job|role|company)/iu.test(text)
    const primaryResume = isLightPreference ? null : resumeFor(core.resumes, opportunityId, core.defaultMasterTrackId)
    const resumeExcerpt = primaryResume
      ? (await store.exportResume(primaryResume.id).catch(() => '')).slice(0, 2600)
      : ''
    const history = Array.isArray(body.history)
      ? body.history.slice(-8).map(row => ({
          role: row?.role === 'assistant' ? 'assistant' : 'user',
          text: typeof row?.text === 'string' ? row.text.trim().slice(0, 800) : '',
        })).filter(row => row.text)
      : []
    const atRevision = revision
    const proposal = await proposeIntake({
      llm: ctx.llm, config: llmCallConfig(control.config, model, { sendToModel: true }), text,
      locale: loc,
      signal,
      context: {
        opportunities: isLightPreference ? [] : jobs.slice(0, 60).map(job => {
          const isSelected = selectedSet.has(job.id)
          return {
            id: job.id, title: job.title, company: job.company, location: job.location,
            stage: projectOpportunityStage(control.receipts, job.id).stage,
            ...(isSelected ? { selected: true } : {}),
            matches: job.matches ?? jobMatches(job),
            ...(isSelected && job.intel?.verdict ? { intelVerdict: String(job.intel.verdict).slice(0, 320) } : {}),
            jdExcerpt: String(job.jd || '').slice(0, opportunityId ? 4000 : isSelected ? 1800 : 480),
            receipts: control.receipts
              .filter(r => r.opportunityId === job.id)
              .sort((a, b) => (b.occurredAt || '').localeCompare(a.occurredAt || ''))
              .slice(0, 8)
              .map(r => ({
                type: r.type,
                ...(r.round ? { round: r.round } : {}),
                ...(r.occurredAt ? { occurredAt: r.occurredAt } : {}),
                ...(r.form ? { form: r.form } : {}),
                ...(r.replyBy ? { replyBy: r.replyBy } : {}),
                ...(r.notes ? { notes: String(r.notes).slice(0, 240) } : {}),
              })),
          }
        }),
        ...(validSelectedIds.length ? { selectedOpportunityIds: validSelectedIds } : {}),
        hasSubscriptions: activeBoards.size > 0,
        boards: control.config.boards,
        resumeExcerpt,
        jobCategories: control.config.jobCategories,
        goal: control.config.goal,
        ...(control.config.hiringScope ? { hiringScope: control.config.hiringScope } : {}),
        searchTerms: control.config.searchTerms,
        history,
        prior: previous, timezone: core.preferences.timezone, date: new Date().toISOString(),
      },
    })
    if (READONLY_INTAKE_KINDS.has(proposal.kind)) {
      let data = proposal.data
      if (proposal.kind === 'compare' && !data?.followUp && Array.isArray(data?.items) && data.items.length >= 2) {
        const alreadyAnswered = /^(?:补充以下信息|以上薪资或内部细节暂时不补充|Additional details:|Skip compensation details)/iu.test(text)
          || hasCompensationSignal(text)
          || history.length >= 2
        if (!alreadyAnswered) {
          const jobById = new Map(jobs.map(j => [j.id, j]))
          const compared = data.items.map(it => jobById.get(it.opportunityId)).filter(Boolean)
          const offerJobs = compared.filter(j => ['offer_received', 'offer_accepted', 'started'].includes(j.stage))
          const missingComp = (offerJobs.length > 0 ? offerJobs : compared.slice(0, 2)).filter(j => {
            const notes = control.receipts.filter(r => r.opportunityId === j.id).map(r => r.notes || '').join(' ')
            return !hasCompensationSignal(notes)
          })
          if (offerJobs.length > 0 || validSelectedIds.length >= 2) {
            const fields = [
              ...missingComp.slice(0, 3).map(j => {
                const isOffer = ['offer_received', 'offer_accepted', 'started'].includes(j.stage)
                return {
                  id: `comp_${j.id}`,
                  opportunityId: j.id,
                  label: isEn
                    ? `${j.company} · ${j.title} — ${isOffer ? 'Offer Comp / Total Package' : 'Expected Comp / Level'}`
                    : `${j.company} · ${j.title} — ${isOffer ? 'Offer 薪资 / 总包' : '预期薪资 / 职级'}`,
                  placeholder: isEn ? 'e.g. $240k base + equity, or leave blank' : '如 55w×16 + 股票，或留空跳过',
                  options: isEn
                    ? ['Not discussed yet', 'Meets expectations', '15%+ above target']
                    : ['暂未谈薪', '与预期持平', '超预期 15%+'],
                }
              }),
              {
                id: 'priority',
                label: isEn ? 'What matters most to you right now?' : '现阶段你最看重哪一项？',
                placeholder: isEn ? 'Optional, e.g. Total comp / Domain pivot / WLB' : '选填，如：现金总包 / 方向转型 / WLB',
                options: isEn
                  ? ['Total comp first', 'Growth & domain pivot', 'WLB & stability']
                  : ['现金总包优先', '方向转型与成长', 'WLB 与稳定性'],
              },
            ]
            data = {
              ...data,
              followUp: {
                title: offerJobs.length > 0
                  ? (isEn ? 'Add offer comp & priorities for a final trade-off call' : '补齐 Offer 薪资与取舍权重，帮你做最终决断')
                  : (isEn ? 'Add expected comp & priorities to sharpen the comparison' : '补充薪资预期与偏好，帮你进一步甄别'),
                reason: offerJobs.length > 0
                  ? (isEn ? 'We are missing the offer package breakdown and your priority weights. Filling these in lets us weigh real upside (all fields optional).' : '目前缺少 Offer 的薪资总包结构与你的优先权重，补齐后可算清真实性价比（均可留空跳过）。')
                  : (isEn ? 'This first pass relies only on the JDs and your resume. Adding comp expectations or goals will make the trade-off sharper (all fields optional).' : '目前仅基于 JD 与简历做了初判，补充薪资预期或核心诉求后结论会更准（均可留空跳过）。'),
                fields,
              },
            }
          }
        }
      }
      const singleJob = opportunityId
        ? jobs[0]
        : validSelectedIds.length === 1
          ? jobs.find(j => j.id === validSelectedIds[0]) ?? jobs[0]
          : null
      const intakeContextItems = isLightPreference ? [] : [
        ...(singleJob ? [{
          kind: 'job',
          label: [singleJob.company, singleJob.title].filter(Boolean).join(' · '),
          chars: Math.min(String(singleJob.jd || '').length, opportunityId ? 4000 : 1800),
        }] : jobs.length > 0 ? [{ kind: 'jobs', count: Math.min(jobs.length, 60) }] : []),
        ...(resumeExcerpt ? [{ kind: 'resume', label: primaryResume?.title || '', chars: resumeExcerpt.length }] : []),
      ]
      return {
        id: randomUUID(),
        kind: proposal.kind,
        summary: proposal.summary,
        data,
        trace: {
          outcome: 'ok',
          elapsedMs: Math.max(100, Date.now() - startedAt),
          modelName: shortModelName(model),
          effort: control.config.reasoningEffort || '',
          contextItems: intakeContextItems,
          steps: [],
        },
        ephemeral: true,
      }
    }
    return exclusive(async () => {
      if (closed || atRevision !== revision) throw new Error('经纪人设置刚刚变化，请重新提交。')
      const item = {
        ...proposal, id: randomUUID(), model, status: 'pending', opportunityId,
      }
      await commit(next => {
        next.intakes = [...(next.intakes ?? []).filter(entry => entry.id !== previous?.id), item].slice(-30)
      })
      publish('intake.proposed', { intakeId: item.id, kind: item.kind })
      return { id: item.id }
    })
  }

  async function proposeProgressIntake(args = {}, loc = activeLocale()) {
    const isEn = normalizeLocale(loc, 'zh') === 'en'
    const opportunityId = String(args?.opportunityId || '').trim()
    const job = (control.opportunities ?? []).find(item => item.id === opportunityId)
    if (!job) {
      throw new Error(isEn ? `Job posting not found: ${opportunityId || '(empty)'}` : `找不到指定岗位：${opportunityId || '（空）'}`)
    }
    const rawData = {
      opportunityId,
      type: String(args?.type || '').trim(),
      occurredAt: String(args?.occurredAt || '').trim() || new Date().toISOString(),
      evidence: String(args?.evidence || '').trim(),
      ...(args?.round ? { round: String(args.round).trim() } : {}),
      ...(args?.startsAt ? { startsAt: String(args.startsAt).trim() } : {}),
      ...(args?.endsAt ? { endsAt: String(args.endsAt).trim() } : {}),
      ...(args?.location ? { location: String(args.location).trim() } : {}),
      ...(args?.material ? { material: String(args.material).trim() } : {}),
      ...(args?.materialId ? { materialId: String(args.materialId).trim() } : {}),
      ...(args?.form ? { form: String(args.form).trim() } : {}),
      ...(args?.replyBy ? { replyBy: String(args.replyBy).trim() } : {}),
      ...(args?.notes ? { notes: String(args.notes).trim() } : {}),
    }
    const validated = validateReceipt({ ...rawData, id: 'preview', confirmed: true, source: 'manual' })
    const { id: _id, confirmed: _confirmed, source: _source, ...normalizedData } = validated
    const roleLabel = [job.company, job.title].filter(Boolean).join(' · ') || opportunityId
    const summary = String(args?.summary || '').trim().slice(0, 200) || `${roleLabel} — ${normalizedData.type}`
    const atRevision = revision
    return exclusive(async () => {
      if (closed || atRevision !== revision) throw new Error(isEn ? 'Broker settings changed; please retry.' : '经纪人设置刚刚变化，请重新提交。')
      const item = {
        id: randomUUID(),
        kind: 'receipt',
        summary,
        data: normalizedData,
        opportunityId,
        status: 'pending',
        createdAt: new Date().toISOString(),
      }
      await commit(next => {
        next.intakes = [
          ...(next.intakes ?? []).filter(entry => !(entry.kind === 'receipt' && entry.opportunityId === opportunityId && entry.data?.type === normalizedData.type)),
          item,
        ].slice(-30)
      })
      publish('intake.proposed', { intakeId: item.id, kind: 'receipt' })
      return {
        id: item.id,
        version: inspector?.getVersion?.() ?? 0,
        opportunityId,
        type: normalizedData.type,
        summary,
      }
    })
  }

  async function acceptIntake(id) {
    const item = (control.intakes ?? []).find(entry => entry.id === id && entry.status === 'pending')
    if (!item) throw new Error('这条建议已处理。')
    const core = await store.summary()
    const { data } = item
    let result
    switch (item.kind) {
      case 'preferences':
        await configure(preferencePatch(data), undefined, { refreshWatch: false })
        result = { updated: true }
        break
      case 'search':
        result = await configure({
          mode: 'search', goal: data.goal, searchTerms: data.searchTerms,
          discoverFromWeb: true,
          boards: mergeSearchBoards(control.config.boards, data.boards || [], data.replacedBoardIds),
        })
        break
      case 'job': result = await addJob(data); break
      case 'evidence': {
        const sources = core.sources.filter(source => !source.revokedAt && !source.id.startsWith(RECORDING_PREFIX))
        const manual = sources.find(source => source.id === 'manual')
        const scoped = [...new Set([...(manual?.projects ?? []), 'personal'])]
        if (!manual?.projects.includes('personal') && !manual?.projects.includes('*')) {
          await configure({ sources: [...sources.filter(source => source.id !== 'manual'), { id: 'manual', projects: scoped }] })
        }
        result = await store.ingestEvents([{ id: `intake-${id}`, sourceId: 'manual', projectId: 'personal',
          kind: 'manual', occurredAt: new Date().toISOString(), evidence: [data] }], { explicitManual: true })
        break
      }
      case 'resume':
        result = await store.importResume(data)
        break
      case 'receipt':
        result = await receipt({ ...data, id: `intake-${id}`, confirmed: true, source: 'manual' })
        break
      case 'receipt_reset':
        result = await resetReceipts(data.opportunityId, { action: data.action, targetType: data.targetType })
        break
      case 'reflection':
        if (!core.preferences.allowReflections) await configure({ allowReflections: true })
        result = await store.recordReflection({ ...data, id: `intake-${id}` }, { explicitManual: true })
        break
      default: throw new Error('先回答这条追问，经纪人才能继续。')
    }
    await commit(next => { next.intakes = next.intakes.filter(entry => entry.id !== id) })
    publish('intake.applied', { intakeId: id, kind: item.kind })
    if (item.kind === 'search') void tick().catch(() => {})
    return result
  }

  function decision(body, allowed = ['approve', 'reject', 'revoke']) {
    const value = body.decision === 'dismiss' ? 'reject' : body.decision
    if (!allowed.includes(value)) throw new Error('无效的审阅动作。')
    return value
  }

  async function ensureManualAuthorized(projectId = 'personal') {
    const core = await store.summary()
    const manual = core.sources.find(source => !source.revokedAt && source.id === 'manual')
    if (!manual?.projects.includes(projectId) && !manual?.projects.includes('*')) {
      await store.authorizeSource({
        id: 'manual',
        projects: [...new Set([...(manual?.projects ?? []), projectId])],
      })
    }
  }

  async function action(body, reqLocale, signal = undefined) {
    const loc = normalizeLocale(reqLocale || activeLocale(null, body), 'zh')
    if (body?.action === 'run') {
      const scope = body?.scope == null ? 'all' : String(body.scope)
      if (!RUN_SCOPES.has(scope)) {
        throw new Error(loc === 'en' ? 'Invalid run scope.' : '无效的执行范围。')
      }
      const result = await tick(true, { scope, explicitManual: body?.explicitManual === true })
      if (result.error) throw new Error(result.error)
      return result
    }
    // Model drafting is split out so a user can pause or revoke a source
    // while a provider call is running.
    const topResume = await resumeActions.handleTopLevelAction(body, loc)
    if (topResume.handled) return topResume.result
    if (body?.action === 'job-intel') return aiActions.analyzeJobIntel(body.id, body.model, body.operationId, loc, { auto: body.auto === true })
    if (body?.action === 'fetch-job-jd') {
      const res = await ensureOpportunityJd(body.id, { strict: false })
      if (res.jdChanged && res.jd && !isOpportunityJdIncomplete(res.opportunity) && control.config.sendToModel === true && ctx.llm) {
        void triage.runJobTriage({ force: false, limit: 1, bypassCooldown: true, targetJobIds: [body.id], locale: loc }).catch(() => {})
      }
      return { id: body.id, jd: res.jd, fetched: res.fetched, cached: res.cached, ...(res.error ? { fetchError: res.error } : {}) }
    }
    if (body?.action === 'discover-companies') return discoverCompanies(body.query, body.model, body.operationId, loc, body.hiringScope)
    if (body?.action === 'company-resolve-target') return resolveCompanyTarget(body, loc)
    if (body?.action === 'company-search-jobs') return searchCompanyJobs(body, loc)
    if (body?.action === 'triage-preview') return triage.handleTriagePreviewAction(body, loc)
    if (body?.action === 'triage-jobs') return triage.handleTriageJobsAction(body, loc)
    if (body?.action === 'market-insight') {
      return aiActions.generateMarketInsight({
        scope: body.scope === 'all' ? 'all' : 'target',
        force: body.force !== false,
        model: body.model,
        operationId: body.operationId,
        locale: loc,
      })
    }
    if (body?.action === 'jd-probe') return aiActions.probeJdTopic(body, loc)
    if (body?.action === 'debrief') return aiActions.debrief(body, loc)
    if (body?.action === 'recording-debrief') return aiActions.recordingDebrief(body, loc)
    if (body?.action === 'draft-intake') return draftIntake(body, loc, signal)
    if (body?.action === 'schedule-sync') {
      await synchronize(true, loc)
      return control.personalSync ?? { items: {} }
    }
    return exclusive(async () => {
      const exclusiveResume = await resumeActions.handleExclusiveAction(body, loc)
      if (exclusiveResume.handled) return exclusiveResume.result
      switch (body?.action) {
        case 'configure': return configure(body.config, undefined, {
          expectedRevision: Number.isInteger(body?.expectedRevision) ? body.expectedRevision : null,
        })
        case 'recording-source': return setRecordingSource(body.id, body.enabled)
        case 'recording-dismiss': {
          aiActions.pendingInterview(body.id)
          aiActions.abortRecordingReview(body.id)
          await commit(next => { next.recordings.find(item => item.id === body.id).status = 'dismissed' }, { touchInspector: false })
          publish('recording.dismissed', { recordingId: body.id })
          return { dismissed: true }
        }
        case 'session-scope': return configureSessionScope(body)
        case 'ingest': {
          const ev = body.event
          if (ev?.sourceId === 'manual') {
            await ensureManualAuthorized(ev.projectId || 'personal')
            const result = await store.ingestEvents([ev], { explicitManual: true })
            if (result.accepted) publish('evidence.proposed', { eventId: ev.id, count: result.evidence.length })
            return result
          }
          return ingest(ev)
        }
        case 'evidence-update': {
          const updated = await store.updateEvidence(body.id, body.changes ?? {})
          if (!updated.shareable || updated.status !== 'approved') {
            invalidate()
            await commit(next => {
              const dirProv = next.discoveryDirections?.provenance
              if (next.discoveryDirections && (!dirProv || !Array.isArray(dirProv.evidenceIds) || dirProv.evidenceIds.includes(body.id))) {
                next.discoveryDirections = null
              }
              next.intels = (next.intels ?? []).filter(row => !row || !Array.isArray(row.evidenceIds) || !row.evidenceIds.includes(body.id))
              if (next.marketInsights && typeof next.marketInsights === 'object') {
                const kept = {}
                for (const [scopeKey, entry] of Object.entries(next.marketInsights)) {
                  const prov = entry?.provenance
                  if (prov && Array.isArray(prov.evidenceIds) && prov.evidenceIds.includes(body.id)) continue
                  kept[scopeKey] = entry
                }
                next.marketInsights = kept
              }
            })
          }
          publish('evidence.reviewed', { id: body.id, status: updated.status })
          if (body.applyToResume === true && updated.shareable && updated.status === 'approved') {
            const resume = await resumeActions.generateResume(updated.id, { locale: loc, explicitAi: true })
            return { ...updated, resumeId: resume.id }
          }
          return updated
        }
        case 'evidence-delete': {
          const removed = await store.deleteEvidence(body.id)
          invalidate()
          await commit(next => {
            const dirProv = next.discoveryDirections?.provenance
            if (next.discoveryDirections && (!dirProv || !Array.isArray(dirProv.evidenceIds) || dirProv.evidenceIds.includes(body.id))) {
              next.discoveryDirections = null
            }
            next.intels = (next.intels ?? []).filter(row => !row || !Array.isArray(row.evidenceIds) || !row.evidenceIds.includes(body.id))
            if (next.marketInsights && typeof next.marketInsights === 'object') {
              const kept = {}
              for (const [scopeKey, entry] of Object.entries(next.marketInsights)) {
                const prov = entry?.provenance
                if (prov && Array.isArray(prov.evidenceIds) && prov.evidenceIds.includes(body.id)) continue
                kept[scopeKey] = entry
              }
              next.marketInsights = kept
            }
          })
          publish('evidence.reviewed', { id: body.id, status: 'deleted' })
          return removed
        }
        case 'reflection-delete': {
          return store.deleteReflection(body.id)
        }
        case 'review': {
          const result = await store.reviewEvidence(body.id, {
            ...body.changes, action: decision(body), shareable: body.shareable,
          })
          if (!result.shareable || result.status !== 'approved') {
            invalidate()
            await commit(next => {
              const dirProv = next.discoveryDirections?.provenance
              if (next.discoveryDirections && (!dirProv || !Array.isArray(dirProv.evidenceIds) || dirProv.evidenceIds.includes(body.id))) {
                next.discoveryDirections = null
              }
              next.intels = (next.intels ?? []).filter(row => !row || !Array.isArray(row.evidenceIds) || !row.evidenceIds.includes(body.id))
              if (next.marketInsights && typeof next.marketInsights === 'object') {
                const kept = {}
                for (const [scopeKey, entry] of Object.entries(next.marketInsights)) {
                  const prov = entry?.provenance
                  if (prov && Array.isArray(prov.evidenceIds) && prov.evidenceIds.includes(body.id)) continue
                  kept[scopeKey] = entry
                }
                next.marketInsights = kept
              }
            })
          }
          publish('evidence.reviewed', { id: body.id, status: result.status })
          if (result.shareable && result.status === 'approved') {
            const resume = await resumeActions.generateResume(result.id, { locale: loc })
            return { ...result, resumeId: resume.id }
          }
          return result
        }
        case 'evidence-source': {
          const core = await store.summary()
          const row = core.evidence.find(item => item.id === body.id)
          if (!row || !canIngest(core, row.sourceId, row.projectId)) throw new Error('此来源目前不可读取。')
          const rawEventId = typeof row.eventId === 'string' ? row.eventId.trim() : ''
          if (row.sourceId !== SESSION_SOURCE || !rawEventId || rawEventId.startsWith('rollup:')) {
            return { text: row.sourceRef || '' }
          }
          const colonIdx = rawEventId.lastIndexOf(':')
          const seq = colonIdx >= 0 ? Number(rawEventId.slice(colonIdx + 1)) : Number.NaN
          if (!Number.isInteger(seq) || !row.projectId) return { text: row.sourceRef || '' }
          const snapshot = await ctx.sessionQuery?.readSession?.(row.projectId)
          if (!canIngest(core, SESSION_SOURCE, row.projectId)) throw new Error('此会话已移出当前授权范围。')
          const event = Array.isArray(snapshot?.events)
            ? snapshot.events.find(item => item.type === 'user/message' && item.seq === seq)
            : null
          if (!event) {
            if (row.sourceRef) return { text: row.sourceRef }
            throw new Error('原会话中已找不到这条消息。')
          }
          const episodes = observedInputs(snapshot, seq - 1, 0, 4).result
          const ep = episodes.find(candidate => candidate.key === `${row.projectId}:${seq}`)
          const parts = Array.isArray(event.data?.content) ? event.data.content : []
          const rawText = parts.filter(part => part?.type === 'text').map(part => part.text).join('\n').slice(0, 5000)
          return {
            text: rawText || row.sourceRef || '',
            ...(ep?.deliverySummary ? { deliverySummary: ep.deliverySummary } : {}),
          }
        }
        case 'evidence-dismiss-taste': {
          const id = string(body.id, 128, '成果编号')
          const rawPattern = typeof body.pattern === 'string' && body.pattern.trim() ? body.pattern.trim() : undefined
          const outcome = await store.dismissEvidenceTaste(id, rawPattern)
          publish('evidence.reviewed', { id, status: 'rejected' })
          return outcome
        }
        case 'evidence-remove-exclusion': {
          const targetRule = string(body.rule, 80, '成果排除规则')
          const exclusions = await store.removeExclusion(targetRule)
          publish('settings.changed')
          return { exclusions }
        }
        case 'reflection': return store.recordReflection(body.reflection)
        case 'reflection-review': return store.reviewReflection(body.id, { action: decision(body) })
        case 'suggestion-review': return store.reviewSuggestion(body.id, { action: body.decision })
        case 'accept-intake': return acceptIntake(body.id)
        case 'dismiss-intake':
          return commit(next => { next.intakes = (next.intakes ?? []).filter(entry => entry.id !== body.id) })
        case 'job-add': {
          if (Array.isArray(body.jobs)) {
            return commitManualOpportunities(body.jobs, { defaultCaptureMode: body.captureMode || 'manual' })
          }
          return addJob(body.job)
        }
        case 'staged-jobs-add': {
          const items = Array.isArray(body.jobs) ? body.jobs : (body.job ? [body.job] : [])
          return stageOpportunities(items, { captureMode: body.captureMode || 'manual' })
        }
        case 'staged-job-update': {
          const id = string(body.id, 128, '暂存岗位编号')
          const changes = body.changes && typeof body.changes === 'object' ? body.changes : body
          let updatedItem = null
          await commit(next => {
            const listRows = Array.isArray(next.pendingOpportunities) ? next.pendingOpportunities : []
            const idx = listRows.findIndex(item => item?.id === id)
            if (idx < 0) throw new Error('找不到这条待确认岗位。')
            const cur = listRows[idx]
            const company = 'company' in changes ? string(changes.company, 160, '公司') : cur.company
            const title = 'title' in changes ? string(changes.title, 300, '岗位') : cur.title
            const location = 'location' in changes ? string(changes.location ?? '', 300, '位置', true) : (cur.location ?? '')
            const url = 'url' in changes ? normalizeOpportunityUrl(changes.url ?? '') : (cur.url ?? '')
            const jd = 'jd' in changes ? string(changes.jd ?? '', 12_000, '职位描述', true) : (cur.jd ?? '')
            const sourceSite = 'sourceSite' in changes
              ? inferSourceSiteFromUrl(url, string(changes.sourceSite ?? '', 60, '来源站点', true))
              : (cur.sourceSite || inferSourceSiteFromUrl(url, ''))
            const listedSalary = ('listedSalary' in changes || 'salary' in changes)
              ? sanitizeListedSalary(changes.listedSalary ?? changes.salary ?? '')
              : sanitizeListedSalary(cur.listedSalary ?? '')
            const seedKey = createStagingSeed({ company, title, location, url })
            const nextId = `staged:${randomUUID().slice(0, 16)}`
            updatedItem = { ...cur, id: nextId, seedKey, company, title, location, url, jd, sourceSite }
            if (listedSalary) updatedItem.listedSalary = listedSalary
            else delete updatedItem.listedSalary
            listRows[idx] = updatedItem
            next.pendingOpportunities = listRows
          })
          return updatedItem
        }
        case 'staged-jobs-commit': {
          const requestedIds = Array.isArray(body.ids) ? new Set(body.ids.map(v => String(v || '').trim()).filter(Boolean)) : null
          let outcomes = []
          let addedCount = 0
          let updatedCount = 0
          let jdChanged = false
          await commit(next => {
            outcomes = []
            addedCount = 0
            updatedCount = 0
            jdChanged = false
            const queue = Array.isArray(next.pendingOpportunities) ? next.pendingOpportunities : []
            const targets = requestedIds ? queue.filter(item => requestedIds.has(item.id)) : queue.slice()
            if (!targets.length || (requestedIds && targets.length !== requestedIds.size)) {
              throw new Error(requestedIds ? '待确认岗位已更新或不存在，请刷新核对后再入库。' : '请先选择要入库的待确认岗位。')
            }
            let nextOpps = Array.isArray(next.opportunities) ? next.opportunities.slice() : []
            for (const item of targets) {
              const { job, prior } = buildManualOpportunityRecord(item, nextOpps)
              nextOpps = [...nextOpps.filter(entry => entry.id !== job.id), job]
              outcomes.push({ job, updated: Boolean(prior) })
              if (prior) {
                updatedCount += 1
                if (prior.jd !== job.jd && next.jobMatches?.[job.id]) {
                  delete next.jobMatches[job.id]
                  jdChanged = true
                }
              } else {
                addedCount += 1
              }
            }
            const committedIds = new Set(targets.map(t => t.id))
            next.opportunities = nextOpps
            next.pendingOpportunities = queue.filter(item => !committedIds.has(item.id))
          })
          if (jdChanged) triage.resetCooldown()
          for (const entry of outcomes) {
            publish('opportunity.added', { opportunityId: entry.job.id, updated: entry.updated })
          }
          const committed = outcomes.map(entry => entry.job)
          publish('opportunity.staged-committed', { addedCount, updatedCount, count: committed.length })
          return { committedCount: committed.length, addedCount, updatedCount, opportunities: committed }
        }
        case 'staged-jobs-dismiss': {
          const all = body.all === true
          const requestedIds = Array.isArray(body.ids) ? new Set(body.ids.map(v => String(v || '').trim()).filter(Boolean)) : new Set()
          let removedCount = 0
          await commit(next => {
            const prev = Array.isArray(next.pendingOpportunities) ? next.pendingOpportunities : []
            const kept = all ? [] : prev.filter(item => !requestedIds.has(item.id))
            removedCount = prev.length - kept.length
            next.pendingOpportunities = kept
          })
          return { dismissedCount: removedCount }
        }
        case 'job-feedback': return recordJobFeedback(body)
        case 'purge-legacy-matches': {
          let purgedCount = 0
          const core = await store.summary()
          const primaryResume = resumeFor(core.resumes, undefined, core.defaultMasterTrackId)
          const currentModel = (typeof control.config.model === 'string' && control.config.model.trim())
            || (typeof control.config.tabModel === 'string' && control.config.tabModel.trim())
            || (await defaultModelRoute().catch(() => ''))
          const purgeProfile = buildPatrolSearchProfile({
            resumeText: primaryResume?.status === 'approved' && typeof primaryResume.text === 'string' ? primaryResume.text.slice(0, 4000) : '',
            intent: control.intent ?? control.config.intent ?? null,
            jobCategories: control.config.jobCategories,
            goal: control.config.goal, searchTerms: control.config.searchTerms, targetCities: control.config.targetCities,
            evidence: core.evidence,
            feedback: control.jobFeedback ?? {},
          })
          await commit(next => {
            purgedCount = 0
            const trackedIds = new Set((next.receipts ?? []).map(r => r?.opportunityId).filter(Boolean))
            const activeBoards = new Set((next.config?.boards ?? []).map(boardSourceId).filter(Boolean))
            const oppById = new Map((next.opportunities ?? []).map(o => [o.id, o]))
            const map = { ...(next.jobMatches ?? {}) }
            for (const [oppId, match] of Object.entries(map)) {
              const opp = oppById.get(oppId) ?? null
              if (!opp || opp.closedAt) continue
              if (!(opp.oneOff === true || activeBoards.has(opp.sourceId))) continue
              if (trackedIds.has(oppId) || opp.provider === 'manual') continue
              const fbStatus = next.jobFeedback?.[oppId]?.status
              if (fbStatus === 'pinned' || fbStatus === 'dismissed') continue
              if (resolveCachedJobMatch(match, opp, purgeProfile, loc, { currentModel }).zone === 'legacy_v1') {
                delete map[oppId]
                purgedCount += 1
              }
            }
            next.jobMatches = map
          })
          if (purgedCount > 0) {
            triage.resetCooldown()
            publish('opportunities.updated', { purgedLegacyCount: purgedCount })
          }
          return { purgedCount }
        }
        case 'receipt': return receipt(body.receipt, loc)
        case 'receipt-update': return updateReceipt(body, loc)
        case 'receipt-remove': return removeReceipt(body.id)
        case 'receipt-reset': return resetReceipts(body.opportunityId, { action: body.mode ?? body.resetAction, targetType: body.targetType })
        case 'receipt-restore': return restoreReceipts(body.opportunityId, body.receipts)
        case 'calendar': {
          const item = control.receipts.find(row => row.id === body.id)
          const opp = picked(control, item?.opportunityId)
          const key = item ? interviewGroupKey(item) : ''
          const confirmations = key
            ? control.receipts
              .filter(row => row.opportunityId === item.opportunityId && row.type === 'interview_confirmed' && interviewGroupKey(row) === key)
              .sort((a, b) => (a.occurredAt || '').localeCompare(b.occurredAt || ''))
            : []
          const latest = confirmations.at(-1) ?? item
          const sequence = Math.max(0, confirmations.length - 1)
          return { text: createInterviewIcs(latest, opp, { sequence }) }
        }
        case 'forget': {
          const sourceId = typeof body.source === 'string' ? body.source.trim() : ''
          const isRecordingSource = sourceId.startsWith(RECORDING_PREFIX) && sourceId.length > RECORDING_PREFIX.length
          if (!SOURCES.has(sourceId) && !isRecordingSource) {
            throw new Error(loc === 'en' ? 'Please select a valid source to revoke.' : '请选择一个要撤销的来源。')
          }
          invalidate()
          recentChatProvenance.clear()
          const rawRecId = isRecordingSource ? sourceId.slice(RECORDING_PREFIX.length) : ''
          const { view } = await profileStore.forgetSourceAtomic({
            sourceId,
            erase: Boolean(body.erase),
            isRecordingSource,
            rawRecId,
            sessionSourceId: SESSION_SOURCE,
            now: store.timestamp(),
          })
          control = view
          controlEpoch += 1
          cachedView = null
          cachedMarket = null
          inspector?.touch?.()
          if (sourceId === SESSION_SOURCE) {
            sessionGrant = undefined
            pendingTurns.clear()
            wakeAt = null
          }
          publish('source.revoked', { sourceId })
          return { revoked: true, erased: Boolean(body.erase) }
        }
        default: throw new Error('未知的操作。')
      }
    })
  }

  ctx.provide('careerBroker', Object.freeze({
    ingest: event => exclusive(() => ingest(event)),
    registerTranscriptSource,
    debrief: (...args) => aiActions.debrief(...args),
    receipt: (input, projectId) => exclusive(async () => {
      const source = input?.source === 'email' ? 'mail' : 'portal'
      if (!canIngest(await store.summary(), source, projectId)) throw new Error('此回执来源或范围尚未授权。')
      // Other connectors may report receipts; application acceptance and
      // verified milestones still come from user confirmation on this page.
      if (input?.confirmed !== true || !['application_acknowledged', 'interview_invited', 'offer_received', 'rejected'].includes(input.type)) {
        throw new Error('此状态需要候选人在牛马经纪人中确认。')
      }
      return receipt(input)
    }),
  }))

  ctx.on('session/event', (session, event) => {
    if (event.type !== 'turn/end' || currentMode === 'off' || control.config.watchSessions === false || !control.config.sendToModel || !sessionGrant) return
    if (!session.header?.origin && canIngest({ mode: currentMode, sources: [sessionGrant] }, SESSION_SOURCE, session.id)) {
      if (pendingTurns.size >= 512 && !pendingTurns.has(session.id)) pendingTurns.delete(pendingTurns.keys().next().value)
      pendingTurns.set(session.id, event.seq)
      wakeAt = Math.min(wakeAt ?? Infinity, Date.now() + 15 * MINUTE)
    }
  })

  async function handleFetch(request) {
    recordClientLocale(request)
    const reqLocale = activeLocale(request)
    const isEn = reqLocale === 'en'
    const url = new URL(request.url, 'http://localhost')
    const rawPath = url.pathname
    const slug = rawPath.startsWith(`${API_PREFIX}/`) ? rawPath.slice(API_PREFIX.length + 1) : ''
    const method = (request.method || 'GET').toUpperCase()
    try {
      if (method === 'GET' && slug === 'state') {
        return jsonResponse(200, await summary(request, { deferMarket: url.searchParams.get('deferMarket') === '1' }))
      }
      const headerProfileKey = String(requestHeader(request, 'x-career-profile-key') || '').trim()
      if (headerProfileKey && headerProfileKey !== profileKey) {
        return jsonResponse(409, {
          ok: false,
          code: 'PROFILE_MISMATCH',
          error: isEn ? 'Active profile changed. Ignored stale request from another profile.' : '当前配置档已切换，已忽略来自另一配置档的过期请求。',
        })
      }
      if (method === 'GET' && slug === 'resume-activity') {
        const id = url.searchParams.get('id')
        return jsonResponse(200, id && activityIdPattern.test(id) ? resumeActivity(id) : null)
      }
      if (method === 'GET' && slug === 'inspector') {
        await ensureInspectorMatchContext(request, reqLocale)
        return jsonResponse(200, await inspector.readView(url, reqLocale))
      }
      if (method === 'GET' && slug === 'models') {
        const providers = ctx.llm.listProviders().slice(0, 16)
        const resolveModelMeta = typeof ctx.llm.resolveModelInfo === 'function'
          ? ctx.llm.resolveModelInfo.bind(ctx.llm)
          : (typeof ctx.llm.resolveModel === 'function' ? ctx.llm.resolveModel.bind(ctx.llm) : null)
        const models = await Promise.allSettled(providers.map(async provider => {
          const items = (await ctx.llm.listModels(provider.id)).slice(0, 45)
          return Promise.all(items.map(async model => {
            let reasoning
            if (resolveModelMeta) {
              try {
                const resolved = await resolveModelMeta(provider.id, model.id, AbortSignal.timeout(1500))
                const efforts = Array.isArray(resolved?.reasoning?.efforts)
                  ? resolved.reasoning.efforts
                    .filter(e => e && typeof e.id === 'string' && e.id)
                    .map(e => ({ id: e.id, name: (typeof e.name === 'string' && e.name) ? e.name : e.id }))
                  : []
                if (efforts.length > 0) {
                  reasoning = {
                    efforts,
                    ...(typeof resolved.reasoning.defaultEffort === 'string' && resolved.reasoning.defaultEffort
                      ? { defaultEffort: resolved.reasoning.defaultEffort }
                      : {}),
                  }
                }
              } catch {}
            }
            return {
              provider: provider.id,
              providerName: provider.name,
              id: model.id,
              name: model.name ?? model.id,
              ...(reasoning ? { reasoning } : {}),
            }
          }))
        }))
        const hostDefault = hostDefaultModelSelection()
        const rows = models.flatMap(row => row.status === 'fulfilled' ? row.value : []).map(item => {
          if (hostDefault && item.provider === hostDefault.provider && item.id === hostDefault.model) {
            return {
              ...item,
              isDefault: true,
              ...(hostDefault.reasoningEffort ? { defaultReasoningEffort: hostDefault.reasoningEffort } : {}),
            }
          }
          return item
        })
        if (hostDefault && hostDefault.available && !rows.some(item => item.provider === hostDefault.provider && item.id === hostDefault.model)) {
          const providerInfo = providers.find(p => p.id === hostDefault.provider)
          let fallbackName = hostDefault.model
          let fallbackReasoning
          if (resolveModelMeta) {
            try {
              const resolved = await resolveModelMeta(hostDefault.provider, hostDefault.model, AbortSignal.timeout(1500))
              if (typeof resolved?.name === 'string' && resolved.name) fallbackName = resolved.name
              const efforts = Array.isArray(resolved?.reasoning?.efforts)
                ? resolved.reasoning.efforts
                    .filter(e => e && typeof e.id === 'string' && e.id)
                    .map(e => ({ id: e.id, name: (typeof e.name === 'string' && e.name) ? e.name : e.id }))
                : []
              if (efforts.length > 0) {
                fallbackReasoning = {
                  efforts,
                  ...(typeof resolved.reasoning.defaultEffort === 'string' && resolved.reasoning.defaultEffort
                    ? { defaultEffort: resolved.reasoning.defaultEffort }
                    : {}),
                }
              }
            } catch {}
          }
          rows.unshift({
            provider: hostDefault.provider,
            providerName: providerInfo?.name ?? hostDefault.provider,
            id: hostDefault.model,
            name: fallbackName,
            ...(fallbackReasoning ? { reasoning: fallbackReasoning } : {}),
            isDefault: true,
            ...(hostDefault.reasoningEffort ? { defaultReasoningEffort: hostDefault.reasoningEffort } : {}),
          })
        }
        return jsonResponse(200, rows)
      }
      if (method === 'GET' && slug === 'personal-targets') {
        const destination = url.searchParams.get('destination')
        if (!DESTINATIONS.includes(destination)) throw new Error('未知的个人日程软件。')
        return jsonResponse(200, await listPersonalTargets(destination))
      }
      if (method === 'GET' && slug === 'app-icon') {
        const destination = url.searchParams.get('destination')
        if (!DESTINATIONS.includes(destination)) return new Response(null, { status: 404 })
        let png = appIconCache.get(destination)
        if (png === undefined) {
          png = await readPersonalAppIcon(destination)
          if (png) appIconCache.set(destination, png)
        }
        if (!png) return new Response(null, { status: 404 })
        return new Response(new Uint8Array(png), {
          status: 200,
          headers: {
            'content-type': 'image/png',
            'content-length': String(png.length),
            'cache-control': 'private, max-age=86400',
            'x-content-type-options': 'nosniff',
          },
        })
      }
      if (method === 'GET' && slug === 'logo') {
        const domain = normalizeDomain(url.searchParams.get('domain') || '')
        if (!domain) return new Response(null, { status: 404 })
        const hit = await fetchCompanyLogo(domain, logoCacheDir)
        if (!hit) return new Response(null, { status: 404 })
        return new Response(new Uint8Array(hit.buffer), {
          status: 200,
          headers: {
            'content-type': hit.contentType,
            'content-length': String(hit.buffer.length),
            'cache-control': 'private, max-age=604800',
            'x-content-type-options': 'nosniff',
          },
        })
      }
      if (method === 'GET' && slug === 'sessions') {
        const records = (await ctx.sessionQuery.listSessions()).filter(row => !row.header.origin).slice(0, 40)
        const titles = await ctx.sessionQuery.readTitleSnapshots(records.map(row => row.header.id))
        return jsonResponse(200, records.map(({ header }, index) => ({
          id: header.id, cwd: header.cwd, createdAt: header.createdAt,
          title: titles[index]?.status === 'fulfilled' ? titles[index].value.title?.title : undefined,
        })))
      }
      if (method === 'GET' && slug === 'workspaces') {
        return jsonResponse(200, (registry()?.list() ?? []).map(workspace => ({
          id: workspace.id, title: workspace.title, path: workspace.path, sessionCount: workspace.sessionIds.length,
        })))
      }
      const postRoutes = new Set([
        'local-preview', 'export-pdf', 'resume-chat',
        'suggest', 'suggest-directions',
      ])
      if (method === 'POST' && (postRoutes.has(slug) || slug === 'action' || slug === 'inspector-action')) {
        const contentType = requestHeader(request, 'content-type') || ''
        const isJsonReq = contentType.toLowerCase().startsWith('application/json')
        if (requestHeader(request, 'x-career-agent') !== '1' || !isJsonReq) {
          return jsonResponse(403, { ok: false, error: isEn ? 'Only same-origin plugin requests are allowed.' : '此操作只接受同源插件请求。' })
        }
        const body = await readJsonRequestBody(request, 500_000)
        const bodyProfileKey = body && typeof body === 'object' && typeof body.profileKey === 'string'
          ? body.profileKey.trim()
          : ''
        if (bodyProfileKey && bodyProfileKey !== profileKey) {
          return jsonResponse(409, {
            ok: false,
            code: 'PROFILE_MISMATCH',
            error: isEn ? 'Active profile changed. Ignored stale request from another profile.' : '当前配置档已切换，已忽略来自另一配置档的延迟写入。',
          })
        }
        if (slug === 'inspector-action') {
          await ensureInspectorMatchContext(request, reqLocale)
          return jsonResponse(200, { ok: true, result: await inspector.handleAction(body, { recordJobFeedback }) })
        }
        const handled = await handlePostRoute({ slug, request, body, reqLocale, isEn })
        if (handled) return handled
        const result = await action(body, reqLocale, request.signal)
        if (String(body?.action || '').startsWith('resume-')) inspector?.touch?.()
        return jsonResponse(200, { ok: true, result })
      }
      return jsonResponse(404, { ok: false, error: isEn ? 'Endpoint not found.' : '找不到此操作。' })
    } catch (error) {
      const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 400
      return jsonResponse(status, {
        ok: false,
        ...(error?.code ? { code: error.code } : {}),
        error: error?.message ?? (isEn ? 'Action failed.' : '操作失败。'),
      })
    }
  }

  const removeRoutes = []
  try {
    for (const { slug, methods, requestBody } of FETCH_ROUTES) {
      removeRoutes.push(ctx.connection.fetch.register({
        path: `${API_PREFIX}/${slug}`,
        methods,
        requestBody,
        fetch: handleFetch,
      }))
    }
  } catch (err) {
    for (const fn of removeRoutes.splice(0)) {
      try { Promise.resolve(fn?.()).catch(() => {}) } catch {}
    }
    throw err
  }

  ctx.effect(() => {
    const disposeBrokerTools = registerBrokerDshTools({
      ctx,
      optionalService,
      exclusive,
      stageOpportunities,
      registerAtsBoard: registerAtsBoardFromAgent,
      setPatrolCadence: async intervalMinutes => exclusive(async () => {
        if (closed) throw new Error('牛马经纪人服务已关闭。')
        await configure({ intervalMinutes })
        const cadence = intervalMinutes % 1440 === 0
          ? `每 ${intervalMinutes / 1440} 天一次`
          : intervalMinutes % 60 === 0
            ? `每 ${intervalMinutes / 60} 小时一次`
            : `每 ${intervalMinutes} 分钟一次`
        return {
          intervalMinutes,
          message: `已将官网定时巡检频次调整为${cadence}（${intervalMinutes} 分钟），未改动授权或送模开关。`,
        }
      }),
      store,
      ensureManualAuthorized,
      publish,
      inspector,
    })
    const disposeWorkbenchTools = registerWorkbenchDshTools({
      ctx, optionalService, getControl: () => control,
      isSendToModelAllowed: () => !closed && control.config.sendToModel === true && pendingSendToModelOff === 0,
      getGateEpoch: () => revision, store, inspector,
      proposeProgress: (args, loc) => proposeProgressIntake(args, loc),
      readMarketInsights: async opts => readMarketInsightsFromHost({ ...opts, core: await store.summary(), control, buildMarketSnapshotContext: (...args) => aiActions.buildMarketSnapshotContext(...args), analyzeMarketCorpus, canIngest }),
      getLocale: () => activeLocale(),
    })
    const runBackgroundLoop = () => {
      tick().catch(error => ctx.logger?.warn?.('牛马经纪人后台检查未完成: %s', error.message))
      synchronize().catch(() => ctx.logger?.warn?.('牛马经纪人未能记录个人日程同步结果。'))
    }
    const timerSvc = optionalService('timer')
    let stopLoop = null
    if (typeof timerSvc?.interval === 'function') {
      stopLoop = timerSvc.interval(runBackgroundLoop, 5000)
    } else if (typeof ctx.interval === 'function') {
      stopLoop = ctx.interval(runBackgroundLoop, 5000)
    } else {
      const timer = setInterval(runBackgroundLoop, 5000)
      timer.unref()
      stopLoop = () => clearInterval(timer)
    }
    startupWarmupTimer = setTimeout(() => {
      if (!closed) void summary(null, { deferMarket: false }).catch(() => {})
    }, 120)
    startupWarmupTimer.unref?.()
    return async () => {
      closed = true
      if (startupWarmupTimer) clearTimeout(startupWarmupTimer)
      if (marketWarmupTimer) clearImmediate(marketWarmupTimer)
      invalidate()
      try { disposeWorkbenchTools?.() } catch {}
      try { disposeBrokerTools?.() } catch {}
      try { stopLoop?.() } catch {}
      await Promise.all(removeRoutes.splice(0).map(fn => Promise.resolve(fn?.()).catch(() => {})))
      await tail
    }
  }, 'career broker host observer and authenticated routes')
}
