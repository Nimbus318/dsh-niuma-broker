import { createHash, randomUUID } from 'node:crypto'
import { translate } from './i18n/index.mjs'
import { isShareableEvidence } from './host-provenance.mjs'
import { isItemSourceAuthorized } from './dsh-workbench-tools.mjs'
import { annotateJd } from './jd-highlight.mjs'
import { localResumeTemplates } from './local-templates.mjs'
import { projectOpportunityStage, sanitizeListedSalary } from './opportunities.mjs'
import { validateResumeEditLine } from './resume-fact-guard.mjs'
import {
  applyChatJobFacts,
  buildCompView,
  computeAskableForJobs,
  listFilledNoteSlots,
  recordAskedSlots,
  resolvePendingSuggestion,
  undoJobNote,
  updateManualJobNote,
} from './job-notes.mjs'

const MAX_COMPARE_JOBS = 5
const MAX_PICKER_JOBS = 80
const MAX_PROPOSAL_EDITS = 15
const BULLET_PREFIX_RE = /^(\s*(?:[-*•]|\d+[.)])\s+)(.*)$/u

export function hashResumeText(text) {
  return createHash('sha256').update(String(text || ''), 'utf8').digest('hex').slice(0, 16)
}

function conflictError(message) {
  const err = new Error(message)
  err.status = 409
  err.code = 'REVISION_CHANGED'
  return err
}

function splitLeadingBullet(line) {
  const raw = String(line || '')
  const match = BULLET_PREFIX_RE.exec(raw)
  if (!match) return { prefix: '', body: raw.trim() }
  return { prefix: match[1], body: match[2].trim() }
}

export function extractSalaryHint(jd, listedSalary = '') {
  const explicit = sanitizeListedSalary(listedSalary)
  if (explicit) return explicit
  const text = String(jd || '')
  const patterns = [
    /(?:\d{1,3}\s*[-~～]\s*\d{1,3}\s*[kKwW万](?:\s*[×*·]\s*\d{1,2}\s*薪)?)/u,
    /(?:\$\s*\d{2,3}[kK]?\s*[-~–]\s*\$?\s*\d{2,3}[kK])/u,
    /(?:年薪|月薪|薪资|Base)\s*[:：]?\s*[^\n。；;]{3,28}/iu,
  ]
  for (const re of patterns) {
    const m = re.exec(text)
    if (m?.[0]) return m[0].trim().slice(0, 40)
  }
  return ''
}

function resolveJobSalary(job) {
  const listedSalary = sanitizeListedSalary(job?.listedSalary)
  if (listedSalary) {
    return { listedSalary, salaryHint: listedSalary, salarySource: 'listed' }
  }
  const jdHint = extractSalaryHint(job?.jd)
  return {
    listedSalary: '',
    salaryHint: jdHint,
    salarySource: jdHint ? 'jd' : '',
  }
}

function isEnLocale(locale = 'zh') {
  return String(locale || '').toLowerCase().startsWith('en')
}

function buildMissingFlags(job, salaryHint, locale = 'zh') {
  const isEn = isEnLocale(locale)
  const flags = []
  if (!salaryHint) flags.push(isEn ? 'Salary unlisted' : '未标薪资')
  const jdLen = String(job?.jd || '').trim().length
  if (jdLen < 80 || job?.jdPreview) flags.push(isEn ? 'JD incomplete' : 'JD 待补全')
  if (job?.closedAt) flags.push(isEn ? 'Closed' : '已关闭')
  return flags
}

function stageLabel(stage, locale = 'zh') {
  const key = `stage.${stage}`
  const label = translate(isEnLocale(locale) ? 'en' : 'zh', key)
  if (label && label !== key) return label
  return isEnLocale(locale) ? 'Open' : '在看'
}

function matchTierMeta(match, locale = 'zh') {
  const tier = String(match?.tier || '').trim().toLowerCase()
  const isEn = isEnLocale(locale)
  if (tier === 'top') return { rank: 3, tier: 'top', label: isEn ? 'Top Fit' : '高匹配' }
  if (tier === 'good') return { rank: 2, tier: 'good', label: isEn ? 'Good Fit' : '值得看' }
  if (tier === 'stretch') return { rank: 1, tier: 'stretch', label: isEn ? 'Stretch' : '冲刺' }
  if (tier === 'skip') return { rank: -1, tier: 'skip', label: '' }
  return { rank: 0, tier: '', label: '' }
}

function urlHostname(rawUrl = '') {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '')
  } catch {
    return ''
  }
}

function buildLocalSignals(job, intel) {
  const signals = []
  if (Array.isArray(intel?.insights)) {
    for (const item of intel.insights) {
      if (item?.quote && typeof item.quote === 'string') {
        const cat = item.kind === 'gap' ? 'gap' : item.kind === 'edge' ? 'matched' : 'focus'
        signals.push({ term: item.quote, category: cat, priority: 90 })
      }
    }
  }
  if (Array.isArray(intel?.lookupTerms)) {
    for (const t of intel.lookupTerms.slice(0, 6)) {
      const term = typeof t === 'string' ? t : t?.term
      if (term) signals.push({ term, category: 'learn', priority: 70 })
    }
  }
  const jdText = String(job?.jd || '')
  if (signals.length === 0 && jdText) {
    const lines = jdText
      .split(/\r?\n/u)
      .map(s => s.replace(/^[-*•\d.)\s]+/u, '').trim())
      .filter(s => s.length >= 14 && s.length <= 160)
      .slice(0, 6)
    for (const line of lines) {
      signals.push({ term: line, category: 'focus', priority: 60 })
    }
  }
  return signals
}

function latestReceiptMap(receipts = []) {
  const byOpp = new Map()
  for (const row of receipts || []) {
    if (!row?.opportunityId) continue
    const ts = String(row.occurredAt || row.at || row.createdAt || '')
    const prev = byOpp.get(row.opportunityId)
    if (!prev || ts > prev.latestAt) {
      byOpp.set(row.opportunityId, {
        count: (prev?.count || 0) + 1,
        latestAt: ts,
      })
    } else {
      prev.count += 1
    }
  }
  return byOpp
}

export function createHostInspector({
  store,
  getControl,
  exclusive,
  resumeFor,
  commitControl,
  publish,
  canExportPdf = () => false,
  resolveJobMatch = null,
}) {
  const state = {
    version: 1,
    updatedAt: new Date().toISOString(),
    activeIntent: 'jobs',
    jobs: {
      jobIds: [],
      criteria: '',
      verdict: '',
      watchouts: [],
      rowsById: {},
      updatedAt: null,
    },
    resume: {
      resumeId: '',
      pendingProposal: null,
      lastUndo: null,
    },
    uiContext: {
      tab: 'resume',
      resumeId: '',
      jobId: '',
      updatedAt: null,
    },
  }

  function bump(intent = null) {
    state.version += 1
    state.updatedAt = new Date().toISOString()
    if (intent === 'jobs' || intent === 'resume') state.activeIntent = intent
    publish?.('inspector.changed', { version: state.version, activeIntent: state.activeIntent })
    return state.version
  }

  function rankJobs(control, query = '', locale = 'zh') {
    const needle = String(query || '').trim().toLowerCase()
    const receipts = Array.isArray(control?.receipts) ? control.receipts : []
    const feedbackMap = control?.jobFeedback ?? {}
    const matchesMap = control?.jobMatches ?? {}
    const rMap = latestReceiptMap(receipts)
    const rows = []
    for (const job of control?.opportunities ?? []) {
      if (!job?.id) continue
      const fb = feedbackMap[job.id]
      if (fb?.status === 'dismissed' && !needle) continue
      const haystack = `${job.company || ''} ${job.title || ''} ${job.location || ''} ${job.sourceSite || ''}`.toLowerCase()
      if (needle && !haystack.includes(needle)) continue
      const rInfo = rMap.get(job.id)
      const pinned = fb?.status === 'pinned'
      const stage = projectOpportunityStage(receipts, job.id)?.stage || 'discovered'
      const hasProgress = Boolean(rInfo?.count > 0 || (stage && stage !== 'discovered'))
      const match = typeof resolveJobMatch === 'function'
        ? resolveJobMatch(job, control, locale)
        : matchesMap[job.id]
      const tierMeta = matchTierMeta(match, locale)
      const noteEntry = control?.jobNotes?.[job.id] || null
      const { listedSalary, salaryHint, salarySource } = resolveJobSalary(job)
      const comp = buildCompView(noteEntry, salaryHint, locale)
      const noteSlots = listFilledNoteSlots(noteEntry).map(s => ({ slot: s.slot, text: s.text, status: s.status }))
      rows.push({
        id: job.id,
        company: job.company || '',
        title: job.title || '',
        location: job.location || '',
        sourceSite: job.sourceSite || job.provider || urlHostname(job.url),
        stage,
        stageLabel: stageLabel(stage, locale),
        pinned,
        hasProgress,
        matchTier: tierMeta.tier,
        matchTierLabel: tierMeta.label,
        matchRank: tierMeta.rank,
        matchScore: Number(match?.heuristicScore || 0),
        closed: Boolean(job.closedAt),
        updatedAt: rInfo?.latestAt || job.verifiedAt || job.firstSeenAt || '',
        url: job.url || '',
        listedSalary,
        salaryHint,
        salarySource,
        comp,
        noteSlots,
      })
    }
    rows.sort((a, b) =>
      Number(b.pinned) - Number(a.pinned)
      || Number(b.hasProgress) - Number(a.hasProgress)
      || (b.matchRank - a.matchRank)
      || (b.matchScore - a.matchScore)
      || Number(!b.closed) - Number(!a.closed)
      || String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
      || a.id.localeCompare(b.id)
    )
    return rows.slice(0, MAX_PICKER_JOBS)
  }

  async function resolveTargetResume(core, explicitResumeId = '') {
    const resumes = (core?.resumes ?? []).filter(r => r && !r.archivedAt && (r.status === 'pending' || r.status === 'approved'))
    if (explicitResumeId) {
      const exact = resumes.find(r => r.id === explicitResumeId)
      if (!exact) throw new Error('找不到指定的简历版本。')
      return exact
    }
    if (state.resume.resumeId) {
      const active = resumes.find(r => r.id === state.resume.resumeId)
      if (active) return active
      if (!explicitResumeId) {
        if (state.uiContext.resumeId === state.resume.resumeId) state.uiContext.resumeId = ''
        state.resume.resumeId = ''
      }
    }
    const primary = typeof resumeFor === 'function' ? resumeFor(core?.resumes ?? [], undefined, core?.defaultMasterTrackId) : null
    if (primary && !primary.archivedAt && (primary.status === 'pending' || primary.status === 'approved')) return primary
    return resumes[0] || null
  }

  async function buildPickerData(query = '', locale = 'zh') {
    const control = getControl()
    const core = await store.summary()
    const jobs = rankJobs(control, query, locale)
    const needle = String(query || '').trim().toLowerCase()
    const oppById = new Map((control?.opportunities ?? []).map(j => [j.id, j]))
    const defaultMasterTrackId = core.defaultMasterTrackId || ''
    const fallbackTitle = isEnLocale(locale) ? 'Untitled Resume' : '未命名简历'
    const resumes = (core.resumes ?? [])
      .filter(r => r && !r.archivedAt && (r.status === 'pending' || r.status === 'approved'))
      .filter(r => {
        if (!needle) return true
        const opp = r.opportunityId ? oppById.get(r.opportunityId) : null
        const haystack = `${r.title || ''} ${r.kind || ''} ${opp?.company || ''} ${opp?.title || ''}`.toLowerCase()
        return haystack.includes(needle)
      })
      .map(r => ({
        id: r.id,
        title: r.title || fallbackTitle,
        kind: r.kind || 'import',
        opportunityId: r.opportunityId || '',
        status: r.status || 'pending',
        isDefault: Boolean(r.trackId && r.trackId === defaultMasterTrackId),
        updatedAt: r.updatedAt || r.createdAt || '',
      }))
      .sort((a, b) =>
        Number(b.isDefault) - Number(a.isDefault)
        || String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
      )
      .slice(0, 30)
    return {
      version: state.version,
      jobs,
      resumes,
    }
  }

  const runExclusive = fn => (typeof exclusive === 'function' ? exclusive(fn) : fn())
  const mutateControl = async change => {
    if (typeof commitControl === 'function') {
      await commitControl(change)
      return
    }
    const ctrl = getControl?.()
    if (ctrl) await change(ctrl)
  }

  function setJobsComparison({ jobIds = [], criteria = '', verdict = '', watchouts = [], rows = [], locale = 'zh' } = {}) {
    const control = getControl()
    const byId = new Map((control?.opportunities ?? []).map(job => [job.id, job]))
    const receipts = Array.isArray(control?.receipts) ? control.receipts : []
    const validIds = []
    for (const rawId of Array.isArray(jobIds) ? jobIds : []) {
      const id = String(rawId || '').trim()
      if (!id || !byId.has(id) || validIds.includes(id)) continue
      validIds.push(id)
      if (validIds.length >= MAX_COMPARE_JOBS) break
    }
    if (validIds.length === 0) throw new Error('请至少选择一个有效岗位进行对比。')
    const validSet = new Set(validIds)
    const rowsById = {}
    for (const row of Array.isArray(rows) ? rows : []) {
      const id = String(row?.jobId || row?.id || '').trim()
      if (!id || !validSet.has(id)) continue
      rowsById[id] = {
        jobId: id,
        fit: String(row.fit || '').trim().slice(0, 24),
        highlight: String(row.highlight || '').trim().slice(0, 80),
        gap: String(row.gap || '').trim().slice(0, 80),
        quote: String(row.quote || '').trim().slice(0, 60),
      }
    }
    const cleanCriteria = String(criteria || '').trim().slice(0, 40)
    const cleanWatchouts = (Array.isArray(watchouts) ? watchouts : [])
      .map(w => String(w || '').trim().slice(0, 60))
      .filter(Boolean)
      .slice(0, 3)
    const askInputs = validIds.map(id => {
      const job = byId.get(id)
      return {
        id,
        stage: projectOpportunityStage(receipts, id)?.stage || 'discovered',
        location: job?.location || '',
        salaryHint: extractSalaryHint(job?.jd, job?.listedSalary),
      }
    })
    const { askableByJobId, preInterviewSalaryHint } = computeAskableForJobs(askInputs, control?.jobNotes ?? {}, {
      criteria: cleanCriteria,
    })
    if (
      preInterviewSalaryHint
      && cleanWatchouts.length < 3
      && !cleanWatchouts.some(w => /薪资|salary|comp|范围/iu.test(w))
    ) {
      cleanWatchouts.push(
        isEnLocale(locale)
          ? 'Ask HR for the salary band during your first-round chat'
          : '一面时可以顺便问下 HR 薪资范围',
      )
    }
    state.jobs = {
      jobIds: validIds,
      criteria: cleanCriteria,
      verdict: String(verdict || '').trim().slice(0, 160),
      watchouts: cleanWatchouts,
      rowsById,
      updatedAt: new Date().toISOString(),
    }
    const version = bump('jobs')
    return { version, jobIds: validIds, askableByJobId, preInterviewSalaryHint }
  }

  function buildJobsSnapshot(locale = 'zh', explicitJobIds = null, filterParam = '') {
    const control = getControl()
    const opportunities = control?.opportunities ?? []
    const byId = new Map(opportunities.map(j => [j.id, j]))
    const receipts = Array.isArray(control?.receipts) ? control.receipts : []
    const feedbackMap = control?.jobFeedback ?? {}
    const matchesMap = control?.jobMatches ?? {}
    const rMap = latestReceiptMap(receipts)
    const intels = new Map((control?.intels ?? []).filter(r => r?.opportunityId).map(r => [r.opportunityId, r]))

    const compareIds = Array.isArray(explicitJobIds) && explicitJobIds.length > 0
      ? explicitJobIds.filter(id => byId.has(id)).slice(0, MAX_COMPARE_JOBS)
      : state.jobs.jobIds.filter(id => byId.has(id))

    const pinnedPool = []
    const topPool = []
    const progressPool = []
    for (const job of opportunities) {
      if (!job?.id) continue
      const fb = feedbackMap[job.id]
      if (fb?.status === 'dismissed') continue
      const rInfo = rMap.get(job.id)
      const stage = projectOpportunityStage(receipts, job.id)?.stage || 'discovered'
      const hasProgress = Boolean(rInfo?.count > 0 || (stage && stage !== 'discovered'))
      const match = typeof resolveJobMatch === 'function'
        ? resolveJobMatch(job, control, locale)
        : matchesMap[job.id]
      const tierMeta = matchTierMeta(match, locale)
      const sortKey = {
        id: job.id,
        rank: tierMeta.rank,
        score: Number(match?.heuristicScore || 0),
        pinnedAt: String(fb?.updatedAt || fb?.at || ''),
        updatedAt: String(rInfo?.latestAt || job.verifiedAt || job.firstSeenAt || ''),
        closed: Boolean(job.closedAt),
      }
      if (fb?.status === 'pinned') pinnedPool.push(sortKey)
      if (!job.closedAt && (tierMeta.tier === 'top' || tierMeta.tier === 'good')) topPool.push(sortKey)
      if (hasProgress) progressPool.push(sortKey)
    }
    const cmpPool = (a, b) =>
      Number(!b.closed) - Number(!a.closed)
      || (b.rank - a.rank)
      || (b.score - a.score)
      || String(b.pinnedAt || b.updatedAt).localeCompare(String(a.pinnedAt || a.updatedAt))
      || a.id.localeCompare(b.id)
    pinnedPool.sort(cmpPool)
    topPool.sort(cmpPool)
    progressPool.sort(cmpPool)

    const validFilters = new Set(['compare', 'pinned', 'top', 'progress'])
    let activeFilter = validFilters.has(filterParam) ? filterParam : ''
    if (!activeFilter) {
      if (compareIds.length > 0) activeFilter = 'compare'
      else if (pinnedPool.length > 0) activeFilter = 'pinned'
      else if (progressPool.length > 0) activeFilter = 'progress'
      else if (topPool.length > 0) activeFilter = 'top'
    }

    let activeIds = []
    if (activeFilter === 'compare') {
      activeIds = compareIds
    } else if (activeFilter === 'pinned') {
      activeIds = pinnedPool.slice(0, 20).map(r => r.id)
    } else if (activeFilter === 'top') {
      activeIds = topPool.slice(0, 20).map(r => r.id)
    } else if (activeFilter === 'progress') {
      activeIds = progressPool.slice(0, 20).map(r => r.id)
    } else if (!filterParam && opportunities.length > 0) {
      activeIds = rankJobs(control, '', locale).slice(0, 6).map(r => r.id)
    }

    const items = activeIds.map(id => {
      const job = byId.get(id)
      const intel = intels.get(id) || null
      const match = typeof resolveJobMatch === 'function'
        ? resolveJobMatch(job, control, locale)
        : (matchesMap[id] || null)
      const tierMeta = matchTierMeta(match, locale)
      const stage = projectOpportunityStage(receipts, id)?.stage || 'discovered'
      const { listedSalary, salaryHint, salarySource } = resolveJobSalary(job)
      const signals = buildLocalSignals(job, intel)
      const highlighted = annotateJd(job.jd || '', signals)
      const sentences = String(job.jd || '')
        .split(/[。；;\r\n]+/u)
        .map(s => s.replace(/^[-*•\d.)\s]+/u, '').trim())
        .filter(s => s.length >= 12)
      const quotes = []
      const seenQuote = new Set()
      for (const block of highlighted.blocks || []) {
        for (const span of block.spans || []) {
          if (!span.category) continue
          const text = String(span.text || '').trim().split(/[。；;\r\n]+/u)[0]?.trim() || ''
          if (text.length < 4 || text.length > 120 || seenQuote.has(text)) continue
          seenQuote.add(text)
          quotes.push({
            id: `${id}:q:${quotes.length}`,
            text: text.slice(0, 110),
            category: span.category,
          })
          if (quotes.length >= 4) break
        }
        if (quotes.length >= 4) break
      }
      if (quotes.length === 0) {
        for (const snippet of sentences.slice(0, 4)) {
          quotes.push({
            id: `${id}:q:${quotes.length}`,
            text: snippet.slice(0, 110),
            category: 'focus',
          })
        }
      }
      const intelSummary = intel ? {
        lead: String(intel.verdict || intel.roleRealism || intel.lead || '').trim().slice(0, 180),
        insights: (Array.isArray(intel.insights) ? intel.insights : []).slice(0, 3).map(ins => ({
          kind: ins?.kind || 'scope',
          label: String(ins?.label || ins?.reading || '').trim().slice(0, 80),
          quote: String(ins?.quote || '').trim().slice(0, 110),
        })).filter(ins => ins.label),
        highlights: (Array.isArray(intel.highlights) ? intel.highlights : []).slice(0, 2)
          .map(h => String(h || '').trim().slice(0, 110))
          .filter(Boolean),
        riskNotes: (Array.isArray(intel.riskNotes) ? intel.riskNotes : [])
          .slice(0, 2)
          .map(r => (r && typeof r === 'object')
            ? [r.term, r.meaning].map(v => String(v || '').trim()).filter(Boolean).join('：')
            : String(r || '').trim())
          .map(s => s.slice(0, 110))
          .filter(Boolean),
      } : null
      const noteEntry = control?.jobNotes?.[id] || null
      const comp = buildCompView(noteEntry, salaryHint, locale)
      const noteSlots = listFilledNoteSlots(noteEntry)
      return {
        id: job.id,
        company: job.company || '',
        title: job.title || '',
        location: job.location || '',
        stage,
        stageLabel: stageLabel(stage, locale),
        matchTier: tierMeta.tier,
        matchTierLabel: tierMeta.label,
        matchReason: String(match?.reason || '').trim().slice(0, 180),
        matchCaution: String(match?.caution || '').trim().slice(0, 140),
        listedSalary,
        salaryHint,
        salarySource,
        comp,
        noteSlots,
        jobNote: noteEntry ? {
          slots: noteEntry.slots || {},
          body: noteEntry.body || '',
          updatedAt: noteEntry.updatedAt || '',
          pendingSuggestions: noteEntry.pendingSuggestions || {},
          hasUndo: Boolean(noteEntry.log?.length),
          latestLogId: noteEntry.log?.at(-1)?.id || '',
        } : null,
        sourceSite: job.sourceSite || job.provider || urlHostname(job.url),
        firstSeenAt: job.firstSeenAt || '',
        verifiedAt: job.verifiedAt || '',
        url: job.url || '',
        pinned: feedbackMap[id]?.status === 'pinned',
        closed: Boolean(job.closedAt),
        missingFlags: buildMissingFlags(job, salaryHint, locale),
        aiRow: state.jobs.rowsById?.[id] || null,
        intel: intelSummary,
        quotes,
      }
    })

    const { askableByJobId, preInterviewSalaryHint } = computeAskableForJobs(items, control?.jobNotes ?? {}, {
      criteria: state.jobs.criteria,
    })
    for (const item of items) {
      item.askable = askableByJobId[item.id] || []
    }

    return {
      version: state.version,
      criteria: state.jobs.criteria,
      verdict: state.jobs.verdict,
      watchouts: state.jobs.watchouts,
      preInterviewSalaryHint,
      updatedAt: state.jobs.updatedAt,
      activeFilter,
      counts: {
        compare: compareIds.length,
        pinned: pinnedPool.length,
        top: topPool.length,
        progress: progressPool.length,
      },
      items,
    }
  }

  async function buildResumeSnapshot(explicitResumeId = '', locale = 'zh') {
    const core = await store.summary()
    const target = await resolveTargetResume(core, explicitResumeId)
    if (!target) {
      return {
        version: state.version,
        resume: null,
        pendingProposal: null,
        lastUndo: null,
      }
    }
    if (!state.resume.resumeId) {
      state.resume.resumeId = target.id
    }
    let text
    try {
      text = await store.previewResume(target.id)
    } catch (err) {
      return {
        version: state.version,
        resume: null,
        pendingProposal: null,
        lastUndo: null,
        previewDenied: true,
        error: err?.message || (isEnLocale(locale) ? 'This resume version cannot be previewed.' : '此简历版本当前不可预览（可能关联了未披露或私密证据）。'),
      }
    }
    const baseHash = hashResumeText(text)
    const pending = state.resume.pendingProposal
      && state.resume.pendingProposal.resumeId === target.id
      && state.resume.pendingProposal.baseHash === baseHash
      ? state.resume.pendingProposal
      : null
    const lastUndo = state.resume.lastUndo && state.resume.lastUndo.resumeId === target.id
      ? { resumeId: target.id, appliedAt: state.resume.lastUndo.appliedAt, summary: state.resume.lastUndo.summary }
      : null

    const lines = text.split(/\r?\n/u).map((line, index) => ({
      lineIndex: index,
      lineNumber: index + 1,
      text: line,
      editable: Boolean(line.trim() && !/^#{1,6}\s/u.test(line.trim())),
    }))

    return {
      version: state.version,
      templates: localResumeTemplates,
      pdfSupported: Boolean(canExportPdf?.()),
      resume: {
        id: target.id,
        title: target.title || '未命名简历',
        kind: target.kind || 'import',
        status: target.status || 'pending',
        opportunityId: target.opportunityId || '',
        template: target.appearance?.template || 'onyx',
        style: target.appearance?.style || null,
        updatedAt: target.updatedAt || target.createdAt || '',
        baseHash,
        text,
        lines,
      },
      pendingProposal: pending,
      lastUndo,
    }
  }

  function selectResumeInView(resumeId = '') {
    const cleanId = String(resumeId || '').trim()
    if (cleanId === state.resume.resumeId && state.uiContext.resumeId === cleanId) {
      return { version: state.version, resumeId: cleanId }
    }
    state.resume.resumeId = cleanId
    state.uiContext = {
      ...state.uiContext,
      resumeId: cleanId,
      updatedAt: new Date().toISOString(),
    }
    const version = bump('resume')
    return { version, resumeId: state.resume.resumeId }
  }

  function syncUiContext({ tab = '', resumeId = '', jobId } = {}) {
    const nextTab = tab === 'jobs' || tab === 'insights' || tab === 'resume' ? tab : state.uiContext.tab
    const cleanResumeId = String(resumeId || '').trim()
    const cleanJobId = typeof jobId === 'string' ? jobId.trim() : state.uiContext.jobId
    const nextResumeId = cleanResumeId || state.resume.resumeId || state.uiContext.resumeId || ''
    const changed = nextTab !== state.uiContext.tab
      || cleanJobId !== state.uiContext.jobId
      || nextResumeId !== state.resume.resumeId
    state.uiContext = {
      tab: nextTab,
      resumeId: nextResumeId,
      jobId: cleanJobId,
      updatedAt: new Date().toISOString(),
    }
    if (cleanResumeId) state.resume.resumeId = cleanResumeId
    if (changed) bump(nextTab === 'jobs' ? 'jobs' : nextTab === 'resume' ? 'resume' : null)
    return { version: state.version, uiContext: { ...state.uiContext } }
  }

  async function stageResumeProposal({ resumeId = '', baseHash = '', summary = '', edits = [], locale = 'zh', beforeCommit = null } = {}) {
    const core = await store.summary()
    const target = await resolveTargetResume(core, resumeId)
    if (!target) throw new Error('尚未找到可调整的简历版本。')
    const currentText = await store.previewResume(target.id)
    const currentHash = hashResumeText(currentText)
    if (baseHash && baseHash !== currentHash) {
      throw conflictError('简历在提案期间已被修改（版本基线不一致），请重新读取最新简历后重试。')
    }

    const rawSources = Array.isArray(core?.sources) ? core.sources : null
    const evidenceById = new Map((core.evidence ?? []).map(ev => [ev.id, ev]))
    const rawLines = currentText.split(/\r?\n/u)
    const items = []
    const rejected = []
    const usedLineIndices = new Set()

    for (const rawEdit of (Array.isArray(edits) ? edits : []).slice(0, MAX_PROPOSAL_EDITS)) {
      const origInput = String(rawEdit?.originalLine || '').trim()
      const nextInputRaw = String(rawEdit?.proposedLine || '').trim()
      const reason = String(rawEdit?.reason || '').trim().slice(0, 200)
      const evidenceId = String(rawEdit?.evidenceId || '').trim()
      if (!origInput || !nextInputRaw) {
        rejected.push({ originalLine: origInput, proposedLine: nextInputRaw, reason: '原句与建议文本均不能为空。' })
        continue
      }

      let matches = rawLines.reduce((acc, line, idx) => {
        if (line === origInput) acc.push(idx)
        return acc
      }, [])
      if (matches.length === 0) {
        const origBody = splitLeadingBullet(origInput).body
        matches = rawLines.reduce((acc, line, idx) => {
          if (line.trim() === origInput || (origBody && splitLeadingBullet(line).body === origBody)) acc.push(idx)
          return acc
        }, [])
      }
      if (matches.length !== 1) {
        rejected.push({
          originalLine: origInput,
          proposedLine: nextInputRaw,
          reason: matches.length === 0 ? '未在当前简历中找到匹配的原文行。' : '原文行存在多处匹配，无法唯一定位。',
        })
        continue
      }
      const lineIndex = matches[0]
      if (usedLineIndices.has(lineIndex)) {
        rejected.push({ originalLine: origInput, proposedLine: nextInputRaw, reason: '同一行不能在同一提案中重复修改。' })
        continue
      }

      const matchedLine = rawLines[lineIndex]
      const { prefix: matchedPrefix, body: matchedBody } = splitLeadingBullet(matchedLine)
      const { body: nextBody } = splitLeadingBullet(nextInputRaw)
      if (!matchedBody) {
        rejected.push({ originalLine: matchedLine, proposedLine: nextInputRaw, reason: '不能改写空行。' })
        continue
      }
      if (!nextBody || nextBody === matchedBody) {
        rejected.push({ originalLine: matchedLine, proposedLine: nextInputRaw, reason: '建议文本与原文无实质改动。' })
        continue
      }

      let resolvedEvidence = null
      if (evidenceId) {
        const ev = evidenceById.get(evidenceId)
        if (!ev || !isShareableEvidence(ev) || (rawSources && !isItemSourceAuthorized(ev, rawSources))) {
          rejected.push({ originalLine: matchedLine, proposedLine: nextInputRaw, reason: '引用的成果证据未批准或未授权对外使用。' })
          continue
        }
        resolvedEvidence = ev
      }

      const guard = validateResumeEditLine({
        original: matchedLine,
        rewritten: nextBody,
        locale,
      })
      if (!guard.ok) {
        rejected.push({ originalLine: matchedLine, proposedLine: nextInputRaw, reason: guard.reason })
        continue
      }

      usedLineIndices.add(lineIndex)
      items.push({
        id: randomUUID(),
        lineIndex,
        lineNumber: lineIndex + 1,
        originalLine: matchedLine,
        proposedLine: `${matchedPrefix}${nextBody}`,
        reason,
        evidenceId: resolvedEvidence?.id || '',
        evidenceTitle: resolvedEvidence?.title || '',
        checked: true,
      })
    }

    const proposal = {
      id: randomUUID(),
      resumeId: target.id,
      baseHash: currentHash,
      summary: String(summary || '').trim().slice(0, 240),
      createdAt: new Date().toISOString(),
      items,
      rejected,
    }
    beforeCommit?.()
    state.resume.resumeId = target.id
    state.resume.pendingProposal = proposal
    const version = bump('resume')
    return {
      version,
      proposal,
      acceptedCount: items.length,
      rejectedCount: rejected.length,
    }
  }

  async function applyResumeProposal({ proposalId = '', selectedIds = null, baseHash = '' } = {}) {
    return exclusive(async () => {
      const proposal = state.resume.pendingProposal
      if (!proposal || (proposalId && proposal.id !== proposalId)) {
        throw new Error('待审提案已过期或不存在，请重新发起。')
      }
      const currentText = await store.previewResume(proposal.resumeId)
      const currentHash = hashResumeText(currentText)
      if (!baseHash || currentHash !== baseHash || currentHash !== proposal.baseHash) {
        state.resume.pendingProposal = null
        bump('resume')
        throw conflictError('简历内容在应用前已被其他编辑修改，已取消覆盖，请重新生成提案。')
      }

      const selectedSet = Array.isArray(selectedIds)
        ? new Set(selectedIds.map(String))
        : null
      const chosen = proposal.items
        .filter(item => (selectedSet ? selectedSet.has(item.id) : item.checked !== false))
        .sort((a, b) => b.lineIndex - a.lineIndex)
      if (chosen.length === 0) throw new Error('请至少勾选一条待应用的修改建议。')

      const lines = currentText.split(/\r?\n/u)
      for (const item of chosen) {
        if (lines[item.lineIndex] !== item.originalLine) {
          state.resume.pendingProposal = null
          bump('resume')
          throw conflictError('目标简历行内容已发生变化，已停止写入以防误覆盖。')
        }
        lines[item.lineIndex] = item.proposedLine
      }
      const nextText = lines.join('\n')
      const evidenceIds = [...new Set(chosen.map(i => i.evidenceId).filter(Boolean))]
      const currentMeta = (await store.summary()).resumes.find(r => r.id === proposal.resumeId)
      let revised
      try {
        revised = await store.reviseResume(proposal.resumeId, {
          text: nextText,
          inPlace: currentMeta?.status === 'pending' && currentMeta?.autoSaved === true,
          expectedBaseText: currentText,
          ...(evidenceIds.length ? { evidenceIds } : {}),
        })
      } catch (err) {
        if (err?.status === 409 || err?.code === 'REVISION_CHANGED') {
          state.resume.pendingProposal = null
          bump('resume')
        }
        throw err
      }
      const nextHash = hashResumeText(revised.text ?? nextText)
      state.resume.lastUndo = {
        resumeId: revised.id,
        previousText: currentText,
        appliedHash: nextHash,
        appliedAt: new Date().toISOString(),
        summary: proposal.summary || `应用 ${chosen.length} 处简历调整`,
      }
      state.resume.resumeId = revised.id
      state.resume.pendingProposal = null
      const version = bump('resume')
      return {
        version,
        resumeId: revised.id,
        appliedCount: chosen.length,
        baseHash: nextHash,
      }
    })
  }

  function dismissResumeProposal(proposalId = '') {
    if (state.resume.pendingProposal && (!proposalId || state.resume.pendingProposal.id === proposalId)) {
      state.resume.pendingProposal = null
      return { version: bump('resume'), dismissed: true }
    }
    return { version: state.version, dismissed: false }
  }

  async function saveResumeMarkdown({ resumeId = '', text = '', baseHash = '', forceOverwrite = false } = {}) {
    return exclusive(async () => {
      const core = await store.summary()
      const target = await resolveTargetResume(core, resumeId)
      if (!target) throw new Error('找不到目标简历。')
      const currentText = await store.previewResume(target.id)
      const currentHash = hashResumeText(currentText)
      if (!forceOverwrite && (!baseHash || baseHash !== currentHash)) {
        throw conflictError('检测到外部或 AI 刚更新了这份简历，请先刷新或确认覆盖，避免误覆盖最新改动。')
      }
      const nextText = String(text || '')
      if (!nextText.trim()) throw new Error('简历内容不能为空。')
      const revised = await store.reviseResume(target.id, {
        text: nextText,
        inPlace: target.status === 'pending' && target.autoSaved === true,
        ...(!forceOverwrite ? { expectedBaseText: currentText } : {}),
      })
      const nextHash = hashResumeText(revised.text ?? nextText)
      state.resume.lastUndo = {
        resumeId: revised.id,
        previousText: currentText,
        appliedHash: nextHash,
        appliedAt: new Date().toISOString(),
        summary: '侧边栏 Markdown 快改',
      }
      state.resume.resumeId = revised.id
      if (state.resume.pendingProposal?.resumeId === target.id) {
        state.resume.pendingProposal = null
      }
      const version = bump('resume')
      return {
        version,
        resumeId: revised.id,
        baseHash: nextHash,
      }
    })
  }

  async function approveResumeVersion(resumeId = '') {
    return exclusive(async () => {
      const id = String(resumeId || state.resume.resumeId || '').trim()
      if (!id) throw new Error('未指定简历版本。')
      const result = await store.reviewResume(id, { action: 'approve' })
      state.resume.resumeId = result.id || id
      return { version: bump('resume'), resume: result }
    })
  }

  async function undoResumeApply(resumeId = '', { forceOverwrite = false } = {}) {
    return exclusive(async () => {
      const undo = state.resume.lastUndo
      if (!undo || (resumeId && undo.resumeId !== resumeId)) {
        throw new Error('当前没有可撤销的侧边栏写入。')
      }
      const core = await store.summary()
      const target = await resolveTargetResume(core, undo.resumeId)
      if (!target) throw new Error('目标简历版本已不存在。')
      const currentText = await store.previewResume(target.id)
      const currentHash = hashResumeText(currentText)
      if (!forceOverwrite && undo.appliedHash && currentHash !== undo.appliedHash) {
        throw conflictError('在最近一次侧边栏修改之后又有新编辑，为防误覆盖已中止撤销。')
      }
      const revised = await store.reviseResume(target.id, {
        text: undo.previousText,
        inPlace: target.status === 'pending' && target.autoSaved === true,
        ...(!forceOverwrite ? { expectedBaseText: currentText } : {}),
      })
      state.resume.resumeId = revised.id
      state.resume.lastUndo = null
      const version = bump('resume')
      return {
        version,
        resumeId: revised.id,
        baseHash: hashResumeText(undo.previousText),
      }
    })
  }

  function formatSlotSummary(items = [], locale = 'zh') {
    const loc = isEnLocale(locale) ? 'en' : 'zh'
    return items
      .map(item => {
        const label = translate(loc, `jobNotes.slot.${item.slot}`)
        return label && label !== `jobNotes.slot.${item.slot}` ? `${label} ${item.text}` : item.text
      })
      .filter(Boolean)
      .join(' · ')
  }

  async function recordComparisonAsked(askableByJobId = {}) {
    const hasAny = Object.values(askableByJobId || {}).some(list => Array.isArray(list) && list.length > 0)
    if (!hasAny) return false
    await runExclusive(() => mutateControl(next => {
      next.jobNotes = recordAskedSlots(next.jobNotes, askableByJobId)
    }))
    return true
  }

  async function noteJobFacts({ jobId = '', facts = [], userTexts = null } = {}, locale = 'zh') {
    const id = String(jobId || '').trim()
    const opp = (getControl()?.opportunities ?? []).find(j => j.id === id)
    if (!opp) throw new Error(isEnLocale(locale) ? `Role not found: ${id}` : `找不到指定岗位：${id}`)
    let outcome = null
    await runExclusive(() => mutateControl(next => {
      outcome = applyChatJobFacts(next.jobNotes, id, facts, undefined, { userTexts })
      next.jobNotes = outcome.nextMap
    }))
    const version = bump('jobs')
    publish?.('opportunities.updated', { opportunityId: id, noteAction: 'chat' })
    const jobLabel = [opp.company, opp.title].filter(Boolean).join(' · ') || id
    const summaryText = outcome.applied.length > 0
      ? formatSlotSummary(outcome.applied, locale)
      : formatSlotSummary(outcome.pendingConfirmations, locale)
    return {
      version,
      jobId: id,
      company: opp.company || '',
      title: opp.title || '',
      jobLabel,
      txId: outcome.txId || '',
      logIds: outcome.logIds || [],
      applied: outcome.applied,
      pendingConfirmations: outcome.pendingConfirmations,
      rejected: outcome.rejected,
      summaryText,
      latestLogId: outcome.latestLogId || '',
    }
  }

  function ensureJobExists(jobId) {
    const id = String(jobId || '').trim()
    const opp = (getControl()?.opportunities ?? []).find(j => j.id === id)
    if (!opp) throw new Error(`找不到指定岗位：${id}`)
    return id
  }

  function reset() {
    state.jobs = { jobIds: [], criteria: '', verdict: '', watchouts: [], rowsById: {}, updatedAt: null }
    state.resume = { resumeId: '', pendingProposal: null, lastUndo: null }
    state.uiContext = { tab: 'resume', resumeId: '', jobId: '', updatedAt: null }
    state.activeIntent = 'jobs'
    bump()
  }

  async function handleAction(body = {}, { recordJobFeedback } = {}) {
    const type = String(body?.type || '').trim()
    switch (type) {
      case 'select-jobs':
        return setJobsComparison({
          jobIds: body.jobIds,
          ...(body.criteria !== undefined ? { criteria: body.criteria } : {}),
          ...(body.verdict !== undefined ? { verdict: body.verdict } : {}),
          ...(body.watchouts !== undefined ? { watchouts: body.watchouts } : {}),
        })
      case 'clear-compare': {
        state.jobs = { jobIds: [], criteria: '', verdict: '', watchouts: [], rowsById: {}, updatedAt: null }
        return { version: bump('jobs') }
      }
      case 'select-resume':
        return selectResumeInView(body.resumeId)
      case 'sync-ui-context':
        return syncUiContext(body)
      case 'apply-proposal':
        return applyResumeProposal({ proposalId: body.proposalId, selectedIds: body.selectedIds, baseHash: body.baseHash })
      case 'dismiss-proposal':
        return dismissResumeProposal(body.proposalId)
      case 'save-resume-md':
        return saveResumeMarkdown({ resumeId: body.resumeId, text: body.text, baseHash: body.baseHash, forceOverwrite: body.forceOverwrite === true })
      case 'approve-resume':
        return approveResumeVersion(body.resumeId)
      case 'prepare-export': {
        const id = String(body.resumeId || state.resume.resumeId || '').trim()
        if (!id) throw new Error('未指定简历版本。')
        const text = await store.exportResume(id)
        return { resumeId: id, text }
      }
      case 'update-appearance': {
        return exclusive(async () => {
          const id = String(body.resumeId || state.resume.resumeId || '').trim()
          if (!id) throw new Error('未指定简历版本。')
          const result = await store.updateResumeAppearance(id, {
            template: body.template,
            style: body.style,
          })
          return { version: bump('resume'), appearance: result?.appearance || null }
        })
      }
      case 'undo-resume':
        return undoResumeApply(body.resumeId, { forceOverwrite: body.forceOverwrite === true })
      case 'pin-job': {
        if (typeof recordJobFeedback !== 'function') throw new Error('不支持收藏操作。')
        const outcome = await recordJobFeedback({ id: body.jobId, status: body.pinned ? 'pinned' : 'clear' })
        return { version: bump('jobs'), ...outcome }
      }
      case 'update-job-note': {
        const jobId = ensureJobExists(body.jobId)
        let outcome = null
        await runExclusive(() => mutateControl(next => {
          outcome = updateManualJobNote(next.jobNotes, jobId, {
            slot: body.slot ? String(body.slot).trim() : '',
            text: body.text ?? '',
            clear: body.clear === true,
            ...(typeof body.body === 'string' ? { body: body.body } : {}),
          })
          next.jobNotes = outcome.nextMap
        }))
        publish?.('opportunities.updated', { opportunityId: jobId, noteAction: 'manual' })
        return { version: bump('jobs'), jobId, note: outcome.note, logId: outcome.logId }
      }
      case 'undo-job-note': {
        const jobId = ensureJobExists(body.jobId)
        let outcome = null
        await runExclusive(() => mutateControl(next => {
          outcome = undoJobNote(next.jobNotes, jobId, {
            txId: String(body.txId || '').trim(),
            logId: String(body.logId || '').trim(),
            slot: String(body.slot || '').trim(),
          })
          next.jobNotes = outcome.nextMap
        }))
        if (outcome?.undone) publish?.('opportunities.updated', { opportunityId: jobId, noteAction: 'undo' })
        return { version: outcome?.undone ? bump('jobs') : state.version, jobId, ...outcome }
      }
      case 'accept-job-note-suggestion':
      case 'dismiss-job-note-suggestion': {
        const jobId = ensureJobExists(body.jobId)
        const accept = type === 'accept-job-note-suggestion'
        let outcome = null
        await runExclusive(() => mutateControl(next => {
          outcome = resolvePendingSuggestion(next.jobNotes, jobId, String(body.slot || '').trim(), accept, undefined, {
            expectedAt: String(body.expectedAt || '').trim(),
            expectedText: String(body.expectedText || '').trim(),
          })
          next.jobNotes = outcome.nextMap
        }))
        if (outcome?.resolved) publish?.('opportunities.updated', { opportunityId: jobId, noteAction: accept ? 'accept' : 'dismiss' })
        return { version: outcome?.resolved ? bump('jobs') : state.version, jobId, ...outcome }
      }
      default:
        throw new Error('不支持的检查器操作类型。')
    }
  }

  async function readView(url, reqLocale = 'zh') {
    const view = String(url?.searchParams?.get('view') || 'snapshot').trim()
    if (view === 'version') {
      return {
        version: state.version,
        updatedAt: state.updatedAt,
        activeIntent: state.activeIntent,
        hasPendingProposal: Boolean(state.resume.pendingProposal?.items?.length),
      }
    }
    if (view === 'picker') {
      return buildPickerData(url?.searchParams?.get('q') || '', reqLocale)
    }
    const intentParam = String(url?.searchParams?.get('intent') || '').trim()
    const includeBoth = intentParam === 'all' || url?.searchParams?.get('both') === '1'
    const intent = intentParam === 'resume' || intentParam === 'jobs' ? intentParam : state.activeIntent
    const jobIdsParam = String(url?.searchParams?.get('jobIds') || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
    const filterParam = String(url?.searchParams?.get('filter') || '').trim()
    const resumeIdParam = String(url?.searchParams?.get('resumeId') || '').trim()
    const resumeSnap = includeBoth || intent === 'resume'
      ? await buildResumeSnapshot(resumeIdParam, reqLocale).catch(err => {
        if (!includeBoth || intentParam === 'resume') throw err
        return {
          resume: null,
          pendingProposal: null,
          lastUndo: null,
          previewDenied: true,
          error: err?.message || 'Resume unavailable.',
        }
      })
      : { resume: null, pendingProposal: null, lastUndo: null, previewDenied: false, error: '' }
    const jobs = includeBoth || intent === 'jobs'
      ? buildJobsSnapshot(reqLocale, jobIdsParam.length ? jobIdsParam : null, filterParam)
      : null
    return {
      version: state.version,
      updatedAt: state.updatedAt,
      activeIntent: intent,
      hasPendingProposal: Boolean(state.resume.pendingProposal?.items?.length),
      jobs,
      resume: resumeSnap.resume,
      templates: resumeSnap.templates || null,
      pdfSupported: Boolean(resumeSnap.pdfSupported),
      pendingProposal: resumeSnap.pendingProposal,
      lastUndo: resumeSnap.lastUndo,
      ...(resumeSnap.previewDenied ? { previewDenied: true, resumeError: resumeSnap.error } : {}),
    }
  }

  return {
    getVersion: () => state.version,
    touch: () => bump(),
    buildPickerData,
    setJobsComparison,
    recordComparisonAsked,
    noteJobFacts,
    buildJobsSnapshot,
    selectResumeInView,
    syncUiContext,
    getUiContext: () => ({ ...state.uiContext, resumeId: state.resume.resumeId || state.uiContext.resumeId || '' }),
    buildResumeSnapshot,
    stageResumeProposal,
    applyResumeProposal,
    dismissResumeProposal,
    saveResumeMarkdown,
    approveResumeVersion,
    undoResumeApply,
    handleAction,
    readView,
    reset,
  }
}
