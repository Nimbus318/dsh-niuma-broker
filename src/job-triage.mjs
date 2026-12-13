import { jobCategoryContext } from './job-categories.mjs'
import { createHash } from 'node:crypto'
import { PLACE_RULES, resolveCityTokenToId, PLACE_RULE_BY_ID } from './location-normalize.mjs'
import { CITY_ALIAS_GROUPS, canonicalCityToken, containsCityToken, intentTargetCitiesForConfig, normalizeSearchIntent, stripCityTokensFromRoleGoal } from './search-intent.mjs'
export { CITY_ALIAS_GROUPS }
import { modelJson } from './watch.mjs'
import { uiLanguageDirective } from './i18n/prompt.mjs'
import { CURATED_COMPANIES } from './company-boards.mjs'
import { canFetchOpportunityDetail } from './opportunities.mjs'
import {
  clearBm25fCache,
  evaluateStage0HardFilter,
  isActualInternOrCampusOpening,
  isInternOrCampusAvoidHint,
  rankOpportunitiesBm25f,
} from './triage-recall.mjs'
import { scoreOpportunityHeuristicWithDeps, tierForScore } from './triage-heuristic.mjs'
import {
  RESUME_SNAPSHOT_MAX_CHARS,
  RUBRIC_PROTOCOL_VERSION,
  buildRubricSystemPrompt,
  classifyRubricTierOptionA,
  classifyRubricTierOptionB,
  compareRubricOptionA,
  isCompleteRubricV2Match,
  isValidRubricV2Structure,
  normalizeRubricDimension,
  rankRubricOptionA,
  rankRubricOptionB,
  segmentExcerptBlocksForRubric,
  segmentTextForRubric,
  validateRubricItem,
} from './triage-rubric.mjs'

export {
  RESUME_SNAPSHOT_MAX_CHARS,
  RUBRIC_PROTOCOL_VERSION,
  classifyRubricTierOptionA,
  classifyRubricTierOptionB,
  clearBm25fCache,
  compareRubricOptionA,
  evaluateStage0HardFilter,
  isActualInternOrCampusOpening,
  isCompleteRubricV2Match,
  isValidRubricV2Structure,
  rankOpportunitiesBm25f,
  rankRubricOptionA,
  rankRubricOptionB,
  segmentTextForRubric,
  validateRubricItem,
}
const OUTSOURCE_TITLE_RE = /(?:劳务派遣|od岗|华为od|外派岗|驻场外包|外包驻场|外包岗|外包编|外包制|外包开发|外包工程|外包技术|外包美术|外包测试|外包员工|外包人员|人力外包|三方外包|第三方外包|(?:[（(\[【\s\-/·]|^)外包(?:[）)\]】\s\-/·]|$)|\boutsourced\s+(?:role|position|job|engineer|artist|developer|contractor|staff)\b|\bstaff\s+augmentation\b|\bagency\s+contractor\b)/giu
const OUTSOURCE_NEGATION_RE = /(?:非|不是|绝非|无|并非|不接受|不涉及|拒绝)[^，,。；;\n]{0,6}(?:外包|劳务派遣|od岗|华为od)|\b(?:non[- ]?outsourced|not\s+(?:an?\s+)?outsourced|no\s+outsourc(?:ed|ing))\b/iu
const OUTSOURCE_LABEL_PATTERN = /(?:全职|第三方|三方|人力)?(?:外包(?:驻场|岗位?|编制|用工)?|驻场外包|劳务派遣(?:用工|岗)?|外派编制|od岗|华为od|outsourced(?:\s+(?:role|position|contract))?|staff\s+augmentation|agency\s+dispatch)/u.source
const OUTSOURCE_DECLARATION_RE = new RegExp(
  String.raw`(?:(?:岗位性质|用工性质|用工形式|用工方式|聘用形式|招聘性质|编制类型|合同性质|合同类型|入职方式|岗位类型)\s*[:：]|(?:本岗位|该岗位|此岗位|本职位|该职位)\s*(?:为|系|属于|是))\s*${OUTSOURCE_LABEL_PATTERN}(?:\s*[（(][^）)]{1,12}[）)])?$`,
  'iu',
)
const STANDALONE_OUTSOURCE_LABEL_RE = new RegExp(`^${OUTSOURCE_LABEL_PATTERN}$`, 'iu')
const EMPLOYMENT_PRIORITY_RE = /(?:岗位性质|用工性质|用工形式|用工方式|聘用形式|招聘性质|编制类型|合同性质|合同类型|入职方式|聘用方|签约方|劳动合同|用工合同|派遣合同|雇佣合同|缴纳社保|代缴社保|发薪|劳务派遣|od岗|华为od|(?:本岗位|该岗位|此岗位|本职位|该职位)\s*(?:为|系|属于|是)|direct[- ]hire|this\s+(?:role|position|job)\s+is\s+(?:an?\s+)?outsourced|employed\s+(?:through|by|via)|staffing\s+agency|third[- ]party\s+(?:agency|vendor|firm|company))/iu
const EMPLOYMENT_MEDIUM_RE = /(?:外包|outsourc|staffing|agency|third[- ]party)/iu
const EMPLOYMENT_WEAK_RE = /(?:编制|直签|驻场|合同|contract)/iu
const VENDOR_COLLAB_ONLY_RE = /(?:(?:与|和|同|跟|对接|管理|审核|验收|配合|协助)[^。；;，,\n]{0,8}外包(?:供应商|服务商|厂商|团队|公司|伙伴|资源|资产)|(?:具备|拥有|有)[^。；;，,\n]{0,8}外包[^。；;，,\n]{0,8}(?:经验|经历|背景))/u
const EMPLOYMENT_EXPERIENCE_RE = /(?:招聘要求|岗位要求|任职要求|任职资格|资格要求|具备|拥有|优先|加分|经验|经历|背景|从业|履历)|\b(?:required|requirements?|qualifications?|experience|background|preferred|plus|nice\s+to\s+have)\b/iu

function isOutsourceAvoidHint(avoid = '') {
  const s = String(avoid || '').trim()
  return s === '外包' || /^outsourc(?:ed|ing)$/i.test(s)
}

export function jobContentFingerprint(job = {}) {
  const parts = [
    String(job?.title || ''),
    String(job?.jd || '').slice(0, 12_000),
  ]
  if (job?.jdPreview === true) parts.push('preview')
  return createHash('sha256')
    .update(JSON.stringify(parts))
    .digest('hex')
    .slice(0, 12)
}

export function legacyJobContentFingerprint(job = {}) {
  const parts = [
    String(job?.title || ''),
    String(job?.location || ''),
    String(job?.jd || '').slice(0, 12_000),
  ]
  if (job?.jdPreview === true) parts.push('preview')
  return createHash('sha256')
    .update(JSON.stringify(parts))
    .digest('hex')
    .slice(0, 12)
}

/**
 * Rekeys pre-v0.2.1 jobMatches fingerprints (which included raw location) onto location-free
 * jobContentFingerprint when upgrading, after verifying against each original posting.
 */
export function migrateLegacyJobMatchHashes(opportunities = [], jobMatches = {}) {
  if (!Array.isArray(opportunities) || !jobMatches || typeof jobMatches !== 'object') return 0
  let rekeyed = 0
  for (const job of opportunities) {
    if (!job?.id) continue
    const match = jobMatches[job.id]
    if (!match || typeof match !== 'object' || !match.jobFingerprint) continue
    const currentFp = jobContentFingerprint(job)
    if (match.jobFingerprint === currentFp) continue
    const legacyFp = legacyJobContentFingerprint(job)
    const rawLegacyFp = job.rawLocation && job.rawLocation !== job.location
      ? legacyJobContentFingerprint({ ...job, location: job.rawLocation })
      : ''
    if (match.jobFingerprint === legacyFp || (rawLegacyFp && match.jobFingerprint === rawLegacyFp)) {
      jobMatches[job.id] = { ...match, jobFingerprint: currentFp }
      rekeyed += 1
    }
  }
  return rekeyed
}

/**
 * Structural check for whether a job needs JD hydration before scoring:
 * true only when the source explicitly marked it a listing preview or normalized JD is empty.
 */
export function isOpportunityJdIncomplete(job = {}) {
  if (!job || typeof job !== 'object') return true
  if (job.jdPreview === true) return true
  return normalizeJdForTriage(job.jd || '').length === 0
}

export const MATCH_ZONE_RANK = Object.freeze({
  rubric_v2: 3,
  legacy_v1: 2,
  pending_local: 1,
  missing_jd: 0,
})

export const TIER_RANK = Object.freeze({
  top: 4,
  good: 3,
  stretch: 2,
  skip: 1,
})

export function isMissingJdMatch(match) {
  return Boolean(match && match.mode !== 'llm' && (match.missingJd === true || match.uncertaintyCode === 'missing_jd'))
}

export function extractFactSignals(breakdown = []) {
  if (!Array.isArray(breakdown)) return []
  const out = []
  for (const row of breakdown) {
    if (!row || row.key === 'base') continue
    const delta = Number(row.delta) || 0
    const isCaution = Boolean(row.explicitExclude || row.hardExclude || row.hiddenCompany || row.outsideTargetCountry || row.offRoleCap || delta < 0)
    const kind = isCaution ? 'caution' : (delta > 0 ? 'match' : 'miss')
    out.push({
      key: String(row.key || ''),
      kind,
      label: String(row.label || ''),
      detail: String(row.detail || ''),
      ...(row.explicitExclude ? { explicitExclude: true } : {}),
      ...(row.hardExclude ? { hardExclude: true } : {}),
    })
  }
  return out
}

export function parseStrictTriageScore(raw) {
  if (typeof raw !== 'number' || !Number.isInteger(raw)) return null
  if (raw < 0 || raw > 100) return null
  return raw
}

/**
 * Single canonical validity check shared by the triage queue selector and host read path.
 * Never infers invalidity merely from `score === heuristicScore`.
 */
export function isValidEvaluatedLlmMatch(match, job = null) {
  if (!match || match.mode !== 'llm') return false
  if (job && isOpportunityJdIncomplete(job)) return false
  if (match.protocolVersion === RUBRIC_PROTOCOL_VERSION || match.rubric !== undefined) {
    return isValidRubricV2Structure(match, job)
  }
  const tier = String(match.tier || '').trim().toLowerCase()
  if (!['top', 'good', 'stretch', 'skip'].includes(tier)) return false
  if (match.fallbackToHeuristic === true || match.uncertaintyCode === 'unverified_quote') return false
  if (parseStrictTriageScore(match.score) === null) return false
  if (tier === 'top' || tier === 'good') {
    if (typeof match.roleQuote !== 'string' || !match.roleQuote.trim()) return false
    if (job && !verifyRoleQuote(job, match.roleQuote).verified) return false
  }
  return true
}

/**
 * Partition any match record into one of 4 strict display/sort zones:
 * `rubric_v2` > `legacy_v1` > `pending_local` > `missing_jd`.
 */
export function classifyMatchZone(match, job = null) {
  if ((job && isOpportunityJdIncomplete(job)) || isMissingJdMatch(match)) return 'missing_jd'
  if (isValidRubricV2Structure(match, job)) return 'rubric_v2'
  if (isValidEvaluatedLlmMatch(match, job)) return 'legacy_v1'
  return 'pending_local'
}

function isAffirmativeOutsourcedTitle(titleLower = '') {
  for (const m of String(titleLower || '').matchAll(OUTSOURCE_TITLE_RE)) {
    const before = titleLower.slice(Math.max(0, m.index - 12), m.index)
    const after = titleLower.slice(m.index + m[0].length, m.index + m[0].length + 16)
    if (/(?:非|不是|绝非|无|并非|不接受|不涉及|拒绝)[^，,。；;\n]{0,4}$/u.test(before) || /\b(?:non[- ]?|not(?:\s+an?)?|no)\s*$/iu.test(before)) continue
    if (/^(?:供应商|服务商|管理|经理|总监|主管|负责人|对接|发包|审核|验收|监修|统筹|经验|背景|行业|vendor|manager|supervisor|lead|coordinator|experience|background)/iu.test(after)) continue
    return true
  }
  return false
}

function isExplicitOutsourceClause(clause = '') {
  const c = String(clause || '').trim()
  if (!c || OUTSOURCE_NEGATION_RE.test(c)) return false
  if (OUTSOURCE_DECLARATION_RE.test(c)) return true
  const cleanClause = c.replace(/^[\s\-*•·【\[\(（]+|[\s】\]\)）]+$/gu, '').trim()
  return STANDALONE_OUTSOURCE_LABEL_RE.test(cleanClause)
}

/**
 * Conservative offline fallback for explicit employment labels only (used when no model runs).
 * Nuanced JD prose (e.g. third-party labor contracts, vendor collaboration, prior experience)
 * is left eligible offline and evaluated by the batched AI re-ranking call with verbatim quote verification.
 */
function hasExplicitOutsourceLabel(titleLower = '', jdLower = '') {
  if (isAffirmativeOutsourcedTitle(titleLower)) return true
  for (const rawClause of String(jdLower || '').split(/[。；;！？!?\n,，]+/u)) {
    if (isExplicitOutsourceClause(rawClause)) return true
  }
  return false
}

function splitEmploymentSentences(text = '') {
  return String(text || '')
    .split(/[。！？!?\n]+|(?<=[.!?])\s+/u)
    .map(s => s.trim())
    .filter(Boolean)
}

const DUTY_OR_PROXY_RE = /(?:负责|协助|配合|主导|参与|统筹|管理|审核|办理|经办|代理|代表(?:公司|甲方|团队|部门)|为(?:外包|派遣|第三方|外部|其他)?(?:人员|员工|同学|团队|供应商)|帮(?:外包|派遣|员工))|\b(?:responsible\s+for|manage|managing|handle|handling|process(?:ing)?|coordinate|coordinating|on\s+behalf\s+of|for\s+outsourced\s+(?:staff|workers|personnel))\b/iu

function isAffirmativeOutsourcedSentence(sentence = '', normQuote = '') {
  const s = String(sentence || '').trim()
  if (!s || OUTSOURCE_NEGATION_RE.test(s)) return false

  const clauses = s.split(/[；;,，]+/u).map(c => c.trim()).filter(Boolean)
  const matchedIndices = normQuote
    ? clauses.map((c, i) => (normQuoteText(c).includes(normQuote) ? i : -1)).filter(i => i >= 0)
    : []
  const targetIndices = matchedIndices.length > 0 ? matchedIndices : clauses.map((_, i) => i)

  for (const ci of targetIndices) {
    const clause = clauses[ci]
    if (!clause || OUTSOURCE_NEGATION_RE.test(clause)) continue

    // Duties processing others' contracts or acting on behalf of the company in THIS clause,
    // or in a preceding clause governing a subjectless continuation clause, do not establish this applicant's employment.
    if (DUTY_OR_PROXY_RE.test(clause)) continue
    const hasExplicitSelfSubject = /^(?:本岗位|该岗位|此岗位|本职位|该职位|候选人|应聘者|入职后?|录用后?)/u.test(clause)
    if (!hasExplicitSelfSubject && ci > 0 && DUTY_OR_PROXY_RE.test(clauses.slice(0, ci).join('，'))) continue

    // Candidate-side third-party / outsourcing / dispatch labor contract or agency payroll/employment about THIS role/applicant.
    const hasApplicantContractSubject = hasExplicitSelfSubject
      || /^(?:员工|本人|个人|需|需要|须|将|均|统一|与|同|和|由|签订|签署|签)/u.test(clause)
      || /(?:本岗位|该岗位|此岗位|本职位|该职位|候选人|应聘者|入职后?|录用后?)[^。；;，,\n]{0,8}(?:与|同|和|由|签订|签署|签)/u.test(clause)
    if (hasApplicantContractSubject && !/(?:直接签订|与公司直接|公司直签)/u.test(clause)) {
      if (/(?:与|同|和|由)(?:第三方|三方|外包|外部|人力|派遣)(?:外包|派遣|人力)?(?:公司|机构|供应商|服务商|厂商|企业|单位)[^。；;，,\n]{0,8}(?:签订|签署|签)[^。；;，,\n]{0,4}(?:劳动合同|用工合同|派遣合同|雇佣合同)/u.test(clause)) return true
      if (/(?:签订|签署|签)(?:第三方|三方|外包|外部|人力|派遣)(?:外包|派遣|人力)?(?:公司|机构|供应商|服务商)?(?:的)?(?:劳动合同|用工合同|派遣合同|雇佣合同)/u.test(clause)) return true
      if (/(?:本岗位|该岗位|此岗位|入职后|录用后)?(?:由)?(?:第三方|三方|外包|外部|人力|派遣)(?:外包|派遣|人力)?(?:公司|机构|服务商)(?:直签|发薪|缴纳社保|代缴社保|用工|雇佣|聘用)/u.test(clause)) return true
    }

    // Qualification/experience clauses never establish THIS job's employment relationship
    if (EMPLOYMENT_EXPERIENCE_RE.test(clause)) continue

    // Explicit employment field / linking declaration / standalone label inside this clause
    if (isExplicitOutsourceClause(clause)) return true

    // English affirmative outsourced employment declaration
    if (/\b(?:this\s+(?:role|position|job)\s+is\s+(?:an?\s+)?outsourced|employed\s+(?:through|by|via)\s+(?:a\s+)?(?:third[- ]party|outsourcing|staffing)\s+(?:agency|vendor|firm|company)|(?:outsourced|staff\s+augmentation|agency\s+dispatch)\s+(?:role|position|employment|contract\s+role))\b/iu.test(clause)) {
      return true
    }
  }
  return false
}

const MAX_TRIAGE_JD_CHARS = 12_000
const DUTY_SECTION_RE = /(?:岗位职责|工作职责|工作内容|职位描述|核心职责|任职要求|任职资格|加分项|responsibilities|duties|what you'll do|requirements?|qualifications?|preferred)/iu

/** Normalize a JD while keeping paragraph and line boundaries intact up to the ingestion limit. */
export function normalizeJdForTriage(jd = '') {
  return String(jd || '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]+/gu, ' ')
    .replace(/\r\n?/gu, '\n')
    .replace(/[^\S\n]+/gu, ' ')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
    .slice(0, MAX_TRIAGE_JD_CHARS)
}

/** Conservatively estimate LLM token count for mixed CJK/English text. */
export function estimateTextTokens(text = '') {
  const str = String(text || '')
  if (!str) return 0
  let cjk = 0
  for (let i = 0; i < str.length; i += 1) {
    if (str.charCodeAt(i) >= 0x3000) cjk += 1
  }
  return Math.max(1, Math.ceil(cjk * 1.15 + (str.length - cjk) * 0.4))
}

function splitVerbatimSentenceSlices(block = '', maxChunkChars = 480) {
  const re = /(?:[。！？!?；;]+|\.(?=\s|$))(?:\s*)/gu
  const pieces = []
  let lastSegStart = 0
  let m
  while ((m = re.exec(block)) !== null) {
    const end = m.index + m[0].length
    pieces.push([lastSegStart, end])
    lastSegStart = end
  }
  if (lastSegStart < block.length) pieces.push([lastSegStart, block.length])
  if (pieces.length <= 1) return [block]

  const out = []
  let accStart = pieces[0][0]
  let accEnd = pieces[0][1]
  for (let i = 1; i < pieces.length; i += 1) {
    const pEnd = pieces[i][1]
    if (pEnd - accStart <= maxChunkChars) {
      accEnd = pEnd
    } else {
      const chunk = block.slice(accStart, accEnd).trim()
      if (chunk) out.push(chunk)
      accStart = pieces[i][0]
      accEnd = pEnd
    }
  }
  const lastChunk = block.slice(accStart, accEnd).trim()
  if (lastChunk) out.push(lastChunk)
  return out.length ? out : [block]
}

function splitParagraphBlocks(normJd, maxChars) {
  const paraSplit = normJd.split(/\n{2,}/u).map(p => p.trim()).filter(Boolean)
  const rawBlocks = paraSplit.length >= 2 ? paraSplit : normJd.split('\n').map(p => p.trim()).filter(Boolean)
  const blocks = []
  const maxSingleBlock = Math.max(360, Math.floor(maxChars * 0.55))
  for (const block of rawBlocks) {
    if (block.length <= maxSingleBlock) {
      blocks.push(block)
      continue
    }
    blocks.push(...splitVerbatimSentenceSlices(block, maxSingleBlock))
  }
  return blocks
}

/**
 * Excerpt an oversized JD strictly along complete paragraph boundaries when single-job
 * full-text exceeds model input budget, preserving the lead and later employment/duty sections.
 */
export function excerptJdByParagraphs(rawJd = '', maxChars = 4000) {
  const norm = normalizeJdForTriage(rawJd)
  if (!norm || norm.length <= maxChars) {
    return {
      text: norm,
      truncated: false,
      totalChars: norm.length,
      sentChars: norm.length,
      omittedChars: 0,
    }
  }
  const blocks = splitParagraphBlocks(norm, maxChars)
  if (!blocks.length) {
    const trimmed = norm.slice(0, maxChars).trim()
    return {
      text: trimmed,
      truncated: trimmed.length < norm.length,
      totalChars: norm.length,
      sentChars: trimmed.length,
      omittedChars: Math.max(0, norm.length - trimmed.length),
    }
  }

  const scored = blocks.map((text, idx) => {
    let priority = 1
    if (EMPLOYMENT_PRIORITY_RE.test(text) || isExplicitOutsourceClause(text)) priority = 4
    else if (EMPLOYMENT_MEDIUM_RE.test(text) && !VENDOR_COLLAB_ONLY_RE.test(text)) priority = 3
    else if (DUTY_SECTION_RE.test(text) || EMPLOYMENT_MEDIUM_RE.test(text) || EMPLOYMENT_WEAK_RE.test(text)) priority = 2
    return { idx, text, priority }
  })

  const picked = new Map()
  let usedChars = 0
  const sepAllowance = 3 // "\n…\n"
  const leadCap = Math.max(240, Math.floor(maxChars * 0.45))

  // Always reserve lead context first, trimming at sentence/char boundary only if block 0 alone > maxChars.
  for (const row of scored) {
    if (row.idx > 1 && usedChars > 0) break
    const cost = row.text.length + (picked.size ? 2 : 0)
    if (row.idx === 0 && cost > maxChars) {
      const clipped = row.text.slice(0, Math.max(120, maxChars - 2)).trim()
      picked.set(row.idx, clipped)
      usedChars = clipped.length
      break
    }
    if (usedChars + cost <= leadCap || (row.idx === 0 && cost <= maxChars)) {
      picked.set(row.idx, row.text)
      usedChars += cost
    } else {
      break
    }
  }

  // Fill remaining budget prioritizing high-signal employment/duty sections (tail-first on employment ties).
  const remaining = scored
    .filter(row => !picked.has(row.idx))
    .sort((a, b) => b.priority - a.priority || (b.priority >= 3 ? b.idx - a.idx : a.idx - b.idx))
  for (const row of remaining) {
    const extra = row.text.length + sepAllowance
    if (usedChars + extra <= maxChars) {
      picked.set(row.idx, row.text)
      usedChars += extra
    }
  }

  const ordered = [...picked.entries()].sort((a, b) => a[0] - b[0])
  const keptBlocks = []
  const parts = []
  let remainingChars = maxChars
  for (let i = 0; i < ordered.length; i += 1) {
    const [idx, rawBlockText] = ordered[i]
    const gapBefore = i > 0 && idx !== ordered[i - 1][0] + 1
    const sep = i === 0 ? '' : '\n'
    if (remainingChars <= sep.length + 12) break
    const text = rawBlockText.slice(0, Math.max(0, remainingChars - sep.length)).trim()
    if (!text) continue
    keptBlocks.push({ idx, text, gapBefore })
    parts.push(`${sep}${text}`)
    remainingChars -= sep.length + text.length
  }
  const joined = parts.join('').trim()
  return {
    text: joined,
    blocks: keptBlocks,
    truncated: true,
    totalChars: norm.length,
    sentChars: joined.length,
    omittedChars: Math.max(0, norm.length - joined.length),
  }
}

/** Resolve DSH model context window and output budget for dynamic triage batching. */
export async function resolveTriageModelBudget({ llm, config, signal, modelBudget } = {}) {
  const explicitCtx = Number(modelBudget?.contextWindow)
  const explicitOut = Number(modelBudget?.maxOutputTokens)
  let contextWindow = Number.isFinite(explicitCtx) && explicitCtx >= 2048 ? Math.round(explicitCtx) : 0
  let maxOutputTokens = Number.isFinite(explicitOut) && explicitOut >= 512 ? Math.round(explicitOut) : 0

  if ((!contextWindow || !maxOutputTokens) && llm && typeof config?.model === 'string' && config.model.includes(':')) {
    const sep = config.model.indexOf(':')
    const provider = config.model.slice(0, sep)
    const model = config.model.slice(sep + 1)
    if (provider && model) {
      const timeout = AbortSignal.timeout(1500)
      const lookupSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
      const resolveMeta = typeof llm.resolveModelInfo === 'function'
        ? llm.resolveModelInfo.bind(llm)
        : (typeof llm.resolveModel === 'function' ? llm.resolveModel.bind(llm) : null)
      if (resolveMeta) {
        try {
          const info = await resolveMeta(provider, model, lookupSignal)
          const cw = Number(info?.context?.contextWindow ?? info?.contextWindow)
          const mo = Number(info?.defaultMaxTokens ?? info?.maxOutputTokens ?? info?.maxTokens)
          if (!contextWindow && Number.isFinite(cw) && cw >= 2048) contextWindow = Math.round(cw)
          if (!maxOutputTokens && Number.isFinite(mo) && mo >= 512) maxOutputTokens = Math.round(mo)
        } catch {}
      }
      if ((!contextWindow || !maxOutputTokens) && typeof llm.listModels === 'function') {
        try {
          const list = await llm.listModels(provider)
          const match = Array.isArray(list) ? list.find(m => m?.id === model) : null
          const cw = Number(match?.context?.contextWindow ?? match?.contextWindow)
          const mo = Number(match?.defaultMaxTokens ?? match?.maxOutputTokens ?? match?.maxTokens)
          if (!contextWindow && Number.isFinite(cw) && cw >= 2048) contextWindow = Math.round(cw)
          if (!maxOutputTokens && Number.isFinite(mo) && mo >= 512) maxOutputTokens = Math.round(mo)
        } catch {}
      }
    }
  }

  return {
    contextWindow: contextWindow || 32_000,
    maxOutputTokens: maxOutputTokens || 4096,
  }
}

export function buildTriageSystemPromptWithContext(systemPrompt = '', sharedPayload = {}) {
  const base = String(systemPrompt || '')
  if (!sharedPayload || typeof sharedPayload !== 'object' || Object.keys(sharedPayload).length === 0) {
    return base
  }
  return `${base}\n\n## Candidate Profile & Resume (Stable Context)\n${JSON.stringify(sharedPayload)}`
}

/**
 * Plan context-aware LLM batches:
 * - Validates serialized input (system + shared resume/goal + job items) + required output budget
 *   against the model's context window and max output tokens.
 * - Long JDs go first as solo 1-job batches with full available input budget.
 * - Paragraph-boundary excerpting runs only when a single job alone still exceeds input budget.
 * - When a small model window cannot fit even a minimal solo triage call with viable output tokens,
 *   marks those jobs for explicit heuristic degradation instead of sending broken max_tokens=1 calls.
 */
export function planTriageBatches({
  jobs = [],
  sharedPayload = {},
  systemPrompt = '',
  budget = {},
  maxBatchSize = 4,
  longJdChars = 2200,
  highReasoning = false,
} = {}) {
  const MIN_VIABLE_OUTPUT_TOKENS = 384
  const MIN_SOLO_OUTPUT_TOKENS = 500
  const MIN_SOLO_JOB_TOKENS = 320
  const REQUEST_FRAMING_TOKENS = 140

  const contextWindow = Math.max(1024, Number(budget?.contextWindow) || 32_000)
  const rawMaxOut = Math.max(1, Number(budget?.maxOutputTokens) || 4096)
  const safeWindow = Math.floor(contextWindow * 0.90)
  const fullSystemPrompt = buildTriageSystemPromptWithContext(systemPrompt, sharedPayload)

  const measureActualInput = items => estimateTextTokens(fullSystemPrompt)
    + estimateTextTokens(JSON.stringify({ jobs: items }))
    + REQUEST_FRAMING_TOKENS

  const fixedTokens = measureActualInput([])
  const maxSoloJobTokens = safeWindow - MIN_SOLO_OUTPUT_TOKENS - fixedTokens
  if (rawMaxOut < MIN_VIABLE_OUTPUT_TOKENS || maxSoloJobTokens < MIN_SOLO_JOB_TOKENS) {
    return {
      batches: [],
      degradedEntries: jobs.map(job => ({ job, reason: 'context_window_exceeded' })),
      budget: {
        contextWindow,
        maxOutputTokens: rawMaxOut,
        reservedOutputTokens: 0,
        availableInputTokens: Math.max(0, maxSoloJobTokens),
        maxBatchSize: 0,
        contextInsufficient: true,
      },
    }
  }

  let reservedOutputTokens = Math.min(rawMaxOut, Math.max(MIN_SOLO_OUTPUT_TOKENS, Math.floor(contextWindow * 0.30)), 8192)
  const maxReservedForSolo = Math.max(MIN_SOLO_OUTPUT_TOKENS, safeWindow - fixedTokens - MIN_SOLO_JOB_TOKENS)
  reservedOutputTokens = Math.min(reservedOutputTokens, maxReservedForSolo)
  const availableInputTokens = Math.max(MIN_SOLO_JOB_TOKENS, safeWindow - reservedOutputTokens - fixedTokens)
  const maxItemsByOutput = Math.max(1, Math.min(maxBatchSize, Math.floor(Math.max(240, reservedOutputTokens - 260) / 240)))

  const minBatchOutput = highReasoning ? 6400 : 1600
  const desiredBatchOutput = count => Math.min(rawMaxOut, Math.max(minBatchOutput, 600 + count * 850), 12_288)
  const finalizeBatch = (entries, solo) => {
    const actualInputTokens = measureActualInput(entries.map(e => e.item))
    const roomForOutput = safeWindow - actualInputTokens
    const maxOutputTokens = Math.min(desiredBatchOutput(entries.length), rawMaxOut, roomForOutput)
    const fits = maxOutputTokens >= MIN_VIABLE_OUTPUT_TOKENS
      && actualInputTokens + maxOutputTokens <= safeWindow
    return {
      entries,
      solo,
      estimatedInputTokens: actualInputTokens,
      maxOutputTokens: Math.max(0, maxOutputTokens),
      fits,
    }
  }

  const soloThresholdTokens = Math.max(300, Math.floor(availableInputTokens * 0.45))
  const buildEntry = (job, jdText, excerptInfo = null, jPrefix = 'J1_') => {
    const truncated = Boolean(excerptInfo?.truncated)
    const jobSegments = (truncated && Array.isArray(excerptInfo?.blocks))
      ? segmentExcerptBlocksForRubric(excerptInfo.blocks, jPrefix)
      : segmentTextForRubric(jdText, jPrefix)
    const item = {
      id: job.id,
      company: cleanStr(job.company || '', 60),
      title: cleanStr(job.title || '', 120),
      jdSegments: jobSegments.numberedText,
      ...(truncated
        ? {
            jdTruncated: true,
            jdTotalChars: excerptInfo.totalChars,
            jdSentChars: excerptInfo.sentChars,
            jdOmittedChars: excerptInfo.omittedChars,
          }
        : {}),
    }
    return {
      job,
      item,
      jobSegments,
      jPrefix,
      tokens: estimateTextTokens(JSON.stringify(item)) + 16,
      truncated,
      totalChars: normalizeJdForTriage(job.jd).length,
      sentChars: jdText.length,
    }
  }

  const soloBatches = []
  const normalEntries = []
  const degradedEntries = []

  const planSoloOrDegrade = (job, fullJd, baseEntry) => {
    const jPrefix = baseEntry?.jPrefix || 'J1_'
    const directBatch = finalizeBatch([baseEntry], true)
    if (directBatch.fits) {
      soloBatches.push(directBatch)
      return
    }
    const wrapperTokens = estimateTextTokens(JSON.stringify({
      id: job.id,
      company: baseEntry.item.company,
      title: baseEntry.item.title,
      location: baseEntry.item.location,
      jdTruncated: true,
      jdTotalChars: fullJd.length,
      jdSentChars: fullJd.length,
      jdOmittedChars: fullJd.length,
    })) + 40
    const maxJdTokens = Math.max(120, maxSoloJobTokens - wrapperTokens)
    let charBudget = Math.max(160, Math.floor(maxJdTokens * 0.85))
    let fittedBatch = null
    for (let step = 0; step < 5; step += 1) {
      const excerpt = excerptJdByParagraphs(fullJd, charBudget)
      const entry = buildEntry(job, excerpt.text, excerpt, jPrefix)
      const candidateBatch = finalizeBatch([entry], true)
      if (candidateBatch.fits) {
        fittedBatch = candidateBatch
        break
      }
      if (charBudget <= 160) break
      const overRatio = maxJdTokens > 0 && entry.tokens > 0 ? (maxJdTokens / entry.tokens) * 0.72 : 0.65
      charBudget = Math.max(160, Math.min(charBudget - 60, Math.floor(charBudget * Math.min(0.75, overRatio))))
    }
    if (fittedBatch) soloBatches.push(fittedBatch)
    else degradedEntries.push({ job, reason: 'context_window_exceeded' })
  }

  for (let jobIdx = 0; jobIdx < jobs.length; jobIdx += 1) {
    const job = jobs[jobIdx]
    const jPrefix = `J${jobIdx + 1}_`
    const fullJd = normalizeJdForTriage(job.jd || '')
    const baseEntry = buildEntry(job, fullJd, null, jPrefix)
    if (fullJd.length >= longJdChars || baseEntry.tokens > soloThresholdTokens || !finalizeBatch([baseEntry], true).fits) {
      planSoloOrDegrade(job, fullJd, baseEntry)
    } else {
      normalEntries.push(baseEntry)
    }
  }

  const batches = soloBatches.map(({ fits: _drop, ...batch }) => batch)
  let current = []
  for (const entry of normalEntries) {
    if (current.length > 0 && (current.length >= maxItemsByOutput || !finalizeBatch([...current, entry], false).fits)) {
      const { fits: _drop, ...flushed } = finalizeBatch(current, false)
      batches.push(flushed)
      current = []
    }
    if (current.length === 0 && !finalizeBatch([entry], false).fits) {
      planSoloOrDegrade(entry.job, normalizeJdForTriage(entry.job.jd || ''), entry)
      continue
    }
    current.push(entry)
  }
  if (current.length > 0) {
    const { fits: _drop, ...flushed } = finalizeBatch(current, false)
    batches.push(flushed)
  }

  return {
    batches,
    degradedEntries,
    budget: {
      contextWindow,
      maxOutputTokens: rawMaxOut,
      reservedOutputTokens,
      availableInputTokens,
      maxBatchSize: maxItemsByOutput,
      ...(degradedEntries.length > 0 ? { contextInsufficient: batches.length === 0 } : {}),
    },
  }
}

function normQuoteText(str = '') {
  return String(str || '')
    .replace(/：/gu, ':')
    .replace(/（/gu, '(')
    .replace(/）/gu, ')')
    .replace(/[\r\n\t\s]+/gu, ' ')
    .trim()
    .replace(/^[「」『』""''`《》【】\[\]•·\-*\s]+|[「」『』""''`《》【】\[\]。，,；;！!？?\s]+$/gu, '')
    .toLowerCase()
}

function verifyRoleQuote(job, rawQuote) {
  const quote = cleanStr(rawQuote || '', 80)
  const normQuote = normQuoteText(quote)
  const hasHan = /[\u4e00-\u9fff]/u.test(normQuote)
  if (!normQuote || (hasHan ? normQuote.length < 3 : normQuote.length < 6)) {
    return { quote: '', verified: false }
  }
  const titleNorm = normQuoteText(String(job?.title || ''))
  const jdNorm = normQuoteText(normalizeJdForTriage(job?.jd || ''))
  if (titleNorm.includes(normQuote) || jdNorm.includes(normQuote)) {
    return { quote, verified: true }
  }
  return { quote: '', verified: false }
}

function localizedUncertaintyReason(code = '', locale = 'zh') {
  const isEn = locale === 'en'
  switch (code) {
    case 'missing_jd':
      return isEn ? 'Full JD text is missing — verify actual duties and terms' : '缺少完整 JD 正文，建议打开原链接核实职责与条款'
    case 'excerpted_jd':
      return isEn ? 'Long JD was excerpted by paragraph — verify omitted sections' : 'JD 过长已按完整段落节选，未展示部分请核对原文'
    case 'unverified_quote':
      return isEn ? 'Model quote did not match original text — verify posting' : '模型引文未在原文逐字命中，建议对照原 JD 核实'
    case 'unverified_resume_evidence':
      return isEn ? 'High resume fit was claimed without valid [R*] resume citations — verify evidence manually' : '模型给出较高履历匹配但未提供有效 [R*] 简历编号依据，已标为待核实'
    case 'missing_jd_id':
    case 'invalid_jd_id':
      return isEn ? 'Model omitted or fabricated JD segment citations — kept in pending queue' : '模型缺少或引用了无效的 [J*] 岗位句段编号，已保留在待分析队列'
    case 'invalid_resume_id':
      return isEn ? 'Model cited an invalid resume segment ID — kept in pending queue' : '模型引用了无效的 [R*] 简历句段编号，已保留在待分析队列'
    case 'invalid_rubric_d':
    case 'invalid_rubric_e':
    case 'invalid_rubric_l':
      return isEn ? 'Model omitted a valid Rubric rating — kept in pending queue' : '模型未返回有效的三维 Rubric 评级，已保留在待分析队列'
    case 'missing_score':
      return isEn ? 'Model response omitted a valid numeric score — kept in pending queue' : '模型未返回有效评分结果，已保留在待分析队列'
    case 'context_window_exceeded':
      return isEn
        ? 'Model context or output window cannot fit the full triage request — degraded to local heuristic; switch to a larger-window model to re-evaluate'
        : '当前模型上下文或输出窗口放不下完整评估请求，已降级为本地规则评估；可切换更大窗口模型后重评'
    default:
      return isEn ? 'JD evidence is insufficient — verify details manually' : 'JD 有效证据不足，建议打开详情人工核对'
  }
}

function verifyEmploymentEvidence(job, rawType, rawQuote) {
  const typeStr = String(rawType || '').trim().toLowerCase().replace(/[\s-]+/g, '_')
  const type = typeStr === 'outsourced'
    ? 'outsourced'
    : (typeStr === 'direct_hire' || typeStr === 'direct')
      ? 'direct_hire'
      : 'unknown'
  if (type === 'unknown') return { type: 'unknown', quote: '', verified: false }

  const quote = cleanStr(rawQuote || '', 60)
  const normQuote = normQuoteText(quote)
  const hasHan = /[\u4e00-\u9fff]/u.test(normQuote)
  if (!normQuote || (hasHan ? normQuote.length < 2 : normQuote.length < 4)) {
    return { type: 'unknown', quote: '', verified: false }
  }

  const titleStr = String(job?.title || '')
  const jdStr = String(job?.jd || '')
  const normTitle = normQuoteText(titleStr)
  const titleMatched = normTitle.includes(normQuote)
  const matchedSentences = splitEmploymentSentences(jdStr).filter(sent => normQuoteText(sent).includes(normQuote))
  if (!titleMatched && matchedSentences.length === 0) {
    return { type: 'unknown', quote: '', verified: false }
  }

  if (type === 'outsourced') {
    const validTitle = titleMatched && isAffirmativeOutsourcedTitle(titleStr.toLowerCase())
    const validSentence = matchedSentences.some(sent => isAffirmativeOutsourcedSentence(sent, normQuote))
    if (!validTitle && !validSentence) {
      return { type: 'unknown', quote: '', verified: false }
    }
  }
  return { type, quote, verified: true }
}

function buildLocalizedAiOutsourceOverlay(base, outsourceAvoid, quote, locale, targetScore, { llmMode = false } = {}) {
  const isEn = locale === 'en'
  const detail = isEn
    ? `Avoid filter "${outsourceAvoid}" · "${quote}"`
    : `命中避雷词「${outsourceAvoid}」·「${quote}」`
  const reason = isEn
    ? `Matches avoid filter "${outsourceAvoid}" — outside target goal`
    : `命中避雷词「${outsourceAvoid}」，与当前目标不符`
  const score = Math.min(39, base.score, Number.isFinite(targetScore) ? targetScore : 39)
  const penaltyRow = {
    key: 'penalty',
    label: isEn ? 'Role & Filter Adjustments' : '职能与偏好修正',
    delta: llmMode ? 0 : score - base.score,
    hardExclude: true,
    detail,
  }
  const breakdown = llmMode ? [penaltyRow] : [...base.breakdown, penaltyRow]
  return {
    score,
    tier: 'skip',
    reason,
    caution: cleanTriageNarrative(detail, 110),
    breakdown,
    factSignals: extractFactSignals(breakdown),
  }
}

export function buildMissingJdMatch(job, profile, locale = 'zh', { hydrationFailed = false, now = new Date().toISOString() } = {}) {
  const base = scoreOpportunityHeuristic(job, profile, locale)
  const isEn = locale === 'en'
  const uncertaintyCode = 'missing_jd'
  const uncertaintyReason = hydrationFailed
    ? (isEn
      ? 'Could not fetch full JD from the official posting — open the link or retry later'
      : '未能从官网拉取完整岗位详情，请打开原页查看或稍后重试')
    : localizedUncertaintyReason(uncertaintyCode, locale)
  const reason = hydrationFailed
    ? (isEn ? 'Missing full JD (auto-fetch failed) — open official posting' : '缺岗位详情（自动补全失败），可打开官网查看')
    : (isEn ? 'Missing full JD — open official posting for details' : '缺岗位详情，请打开官网查看完整职责')
  return {
    ...base,
    reason: cleanTriageNarrative(reason, 120),
    caution: cleanTriageNarrative(uncertaintyReason, 110),
    mode: 'heuristic',
    missingJd: true,
    ...(hydrationFailed ? { jdHydrationFailed: true } : {}),
    uncertain: true,
    uncertaintyCode,
    uncertaintyReason,
    updatedAt: now,
  }
}

export function localizeCachedMatch(cached, job, profile, locale = 'zh') {
  if (cached && cached.mode !== 'llm' && (cached.missingJd === true || cached.uncertaintyCode === 'missing_jd')) {
    return buildMissingJdMatch(job, profile, locale, {
      hydrationFailed: cached.jdHydrationFailed === true,
      now: cached.updatedAt || new Date().toISOString(),
    })
  }
  if (cached?.mode === 'llm' && !isValidEvaluatedLlmMatch(cached, job)) {
    return scoreOpportunityHeuristic(job, profile, locale)
  }
  const localized = scoreOpportunityHeuristic(job, profile, locale)
  if (cached?.mode === 'heuristic' && cached.uncertaintyCode === 'context_window_exceeded') {
    const uncertaintyCode = 'context_window_exceeded'
    const uncertaintyReason = localizedUncertaintyReason(uncertaintyCode, locale)
    return {
      ...localized,
      mode: 'heuristic',
      uncertain: true,
      uncertaintyCode,
      uncertaintyReason,
      caution: cleanTriageNarrative(uncertaintyReason, 110) || localized.caution,
      degradedModel: cached.degradedModel || '',
      updatedAt: cached.updatedAt || localized.updatedAt,
    }
  }
  if (!cached || cached.mode !== 'llm') {
    return localized
  }

  const explicitExclude = localized.breakdown.some(factor => factor.explicitExclude)
  const outsourceAvoid = (profile?.avoidHints || []).find(isOutsourceAvoidHint)
  const employment = cached?.employment?.type
    ? verifyEmploymentEvidence(job, cached.employment.type, cached.employment.quote)
    : { type: 'unknown', quote: '', verified: false }
  const uncertain = cached?.uncertain === true
  const uncertaintyCode = uncertain ? (cached.uncertaintyCode || '') : ''
  const uncertaintyReason = uncertain ? localizedUncertaintyReason(uncertaintyCode, locale) : ''
  const evalBasisMeta = (cached?.evalBasis && typeof cached.evalBasis === 'object') ? { evalBasis: cached.evalBasis } : {}
  const roleMeta = {
    ...(cached?.primaryRoleFit ? { primaryRoleFit: cached.primaryRoleFit } : {}),
    ...(cached?.roleQuote ? { roleQuote: cached.roleQuote } : {}),
    ...(cached?.protocolVersion ? { protocolVersion: cached.protocolVersion } : {}),
    ...(cached?.rubric ? { rubric: cached.rubric } : {}),
    ...(Number.isFinite(cached?.recallRank) ? { recallRank: cached.recallRank } : {}),
    ...evalBasisMeta,
    ...(uncertain ? { uncertain: true, ...(uncertaintyCode ? { uncertaintyCode } : {}), uncertaintyReason } : {}),
  }

  if (!explicitExclude && outsourceAvoid && employment.verified && employment.type === 'outsourced') {
    const overlay = buildLocalizedAiOutsourceOverlay(localized, outsourceAvoid, employment.quote, locale, cached.score, { llmMode: true })
    if (cached?.protocolVersion === RUBRIC_PROTOCOL_VERSION && cached?.rubric) delete overlay.score
    return {
      opportunityId: cached.opportunityId || job?.id,
      ...overlay,
      ...roleMeta,
      mode: cached.mode,
      employment: { type: employment.type, quote: employment.quote },
      heuristicScore: cached.heuristicScore ?? localized.score,
      fingerprint: cached.fingerprint,
      jobFingerprint: cached.jobFingerprint || localized.jobFingerprint,
      updatedAt: cached.updatedAt,
    }
  }

  const isRubricV2Record = cached?.protocolVersion === RUBRIC_PROTOCOL_VERSION && Boolean(cached?.rubric)
  const explicitExcludeFactor = localized.breakdown.find(f => f.explicitExclude === true) || null
  const mismatchFactor = !explicitExcludeFactor ? (localized.breakdown.find(f => f.outsideTargetCountry === true) || null) : null
  const hiddenCompany = !explicitExcludeFactor ? (localized.breakdown.find(f => f.hiddenCompany === true) || null) : null
  const hiddenCaution = hiddenCompany ? cleanTriageNarrative(hiddenCompany.detail || '', 110) : ''
  const cachedCaution = cleanTriageNarrative(cached.caution || '', 110)
  const cachedReason = cleanTriageNarrative(cached.reason || '', 160)
  const hadHiddenMark = Boolean(cachedCaution && /^(?:你曾标记暂不看该公司|Company previously hidden)$/i.test(cachedCaution))
  const hadCountryMark = Boolean(
    (cachedCaution && /^(?:官网所列地点在目标国家以外|Listed location is outside your target country)$/i.test(cachedCaution))
    || (cachedReason && /^(?:官网所列地点在目标国家以外|Listed location is outside your target country)$/i.test(cachedReason)),
  )

  let resolvedCaution = cachedCaution
  let resolvedTier = cached.tier
  if (explicitExcludeFactor) {
    resolvedTier = 'skip'
    resolvedCaution = cleanTriageNarrative(explicitExcludeFactor.detail || '', 110) || resolvedCaution
  } else {
    if (!mismatchFactor && hadCountryMark) resolvedCaution = ''
    if (!hiddenCompany && hadHiddenMark) resolvedCaution = ''
    // Restore cached Rubric v2 downgrade cleanly from dimensions when constraint lifts.
    if (isRubricV2Record && cached.rubric && (cached.tier === 'stretch' || (!hiddenCompany && hadHiddenMark) || (!mismatchFactor && (hadCountryMark)))) {
      resolvedTier = classifyRubricTierOptionA({
        D: normalizeRubricDimension(cached.rubric.D),
        E: normalizeRubricDimension(cached.rubric.E, { allowUnknown: true }),
        L: normalizeRubricDimension(cached.rubric.L, { allowNull: true, allowUnknown: true }),
        incomplete: cached.rubric.incomplete === true,
      }) || cached.tier
    }
    if (mismatchFactor && (resolvedTier === 'top' || resolvedTier === 'good')) {
      resolvedTier = 'stretch'
    }
    if (isRubricV2Record && uncertain && resolvedTier === 'top') {
      resolvedTier = 'good'
    }
    if (hiddenCompany && (resolvedTier === 'top' || resolvedTier === 'good')) {
      resolvedTier = 'stretch'
    }
  }
  const finalReason = explicitExcludeFactor
    ? cleanTriageNarrative(localized.reason || explicitExcludeFactor.detail || cached.reason || '', 160)
    : ((!mismatchFactor && hadCountryMark) ? cleanTriageNarrative(localized.reason || '', 160) : cachedReason)
  const mismatchCaution = (!explicitExcludeFactor && mismatchFactor && (!resolvedCaution || hadHiddenMark))
    ? cleanTriageNarrative(mismatchFactor.detail || '', 110)
    : ''
  const finalCaution = (hiddenCompany && hiddenCaution && !resolvedCaution.includes(hiddenCaution))
    ? hiddenCaution
    : (mismatchCaution || resolvedCaution || (uncertain ? cleanTriageNarrative(uncertaintyReason, 110) : ''))
  return {
    opportunityId: cached.opportunityId || job?.id,
    reason: finalReason,
    caution: finalCaution,
    breakdown: explicitExclude ? localized.breakdown.filter(f => f.explicitExclude) : [],
    factSignals: extractFactSignals(localized.breakdown),
    ...roleMeta,
    ...(!isRubricV2Record && Number.isFinite(cached.score) ? { score: cached.score } : {}),
    tier: resolvedTier,
    mode: cached.mode,
    ...(employment.verified ? { employment: { type: employment.type, quote: employment.quote } } : {}),
    heuristicScore: cached.heuristicScore ?? localized.score,
    fingerprint: cached.fingerprint,
    jobFingerprint: cached.jobFingerprint || localized.jobFingerprint,
    updatedAt: cached.updatedAt,
  }
}

/**
 * Canonical cache-state resolver shared by `host.mjs` (`state()`) and `selectTriageCandidates()`.
 * Ensures list display and queue selection agree on legacy LLM caches, missing JDs, and model degradations.
 */
export function resolveCachedJobMatch(cached, job, profile, locale = 'zh', { currentModel = '', recheck = false } = {}) {
  const baseline = scoreOpportunityHeuristic(job, profile, locale)
  const currentJobFp = baseline.jobFingerprint || jobContentFingerprint(job)
  const activeModelStr = String(currentModel || '').trim()
  const explicitExclude = baseline.breakdown.some(factor => factor.explicitExclude === true)
  const incompleteJd = isOpportunityJdIncomplete(job)
  const sameProfile = Boolean(
    cached && (
      cached.fingerprint === profile?.fingerprint
      || (profile?.legacyDismissFingerprint && cached.fingerprint === profile.legacyDismissFingerprint)
    ),
  )

  if (incompleteJd) {
    const validMissingCache = Boolean(
      sameProfile
      && isMissingJdMatch(cached)
      && cached.jobFingerprint === currentJobFp,
    )
    const match = validMissingCache
      ? buildMissingJdMatch(job, profile, locale, {
          hydrationFailed: cached.jdHydrationFailed === true,
          now: cached.updatedAt || new Date().toISOString(),
        })
      : buildMissingJdMatch(job, profile, locale)
    return {
      match,
      zone: 'missing_jd',
      needsReview: Boolean(recheck || !validMissingCache),
      explicitExclude,
      incompleteJd: true,
      currentJobFp,
      baseline,
    }
  }

  const legacyLlmCompat = Boolean(
    cached?.mode === 'llm'
    && !cached?.protocolVersion
    && !cached?.evalBasis
    && (
      (profile?.legacyFingerprint1200 && cached.fingerprint === profile.legacyFingerprint1200)
      || (profile?.legacyDismissFingerprint1200 && cached.fingerprint === profile.legacyDismissFingerprint1200)
    ),
  )
  const sameCategoryContext = !profile?.jobCategories?.length
    || JSON.stringify(cached?.rubric?.categoryContext) === JSON.stringify(jobCategoryContext(profile.jobCategories))
  if ((sameProfile || legacyLlmCompat) && sameCategoryContext && cached?.mode === 'llm') {
    const jobFpValid = cached.jobFingerprint ? cached.jobFingerprint === currentJobFp : true
    if (jobFpValid && isValidEvaluatedLlmMatch(cached, job)) {
      const match = localizeCachedMatch(cached, job, profile, locale)
      const zone = classifyMatchZone(match, job)
      const isCompleteRubric = zone === 'rubric_v2' ? isCompleteRubricV2Match(match, job) : false
      return {
        match,
        zone,
        needsReview: Boolean(recheck),
        isLegacyCache: zone === 'legacy_v1',
        isCompleteRubric,
        isIncompleteRubric: zone === 'rubric_v2' && !isCompleteRubric,
        explicitExclude,
        incompleteJd: false,
        currentJobFp,
        baseline,
      }
    }
  }

  const contextDegradedSameModel = Boolean(
    sameProfile
    && cached?.mode === 'heuristic'
    && cached.uncertaintyCode === 'context_window_exceeded'
    && cached.jobFingerprint === currentJobFp
    && (!activeModelStr || !cached.degradedModel || cached.degradedModel === activeModelStr),
  )
  if (contextDegradedSameModel) {
    const match = localizeCachedMatch(cached, job, profile, locale)
    return {
      match,
      zone: 'pending_local',
      needsReview: Boolean(recheck),
      explicitExclude,
      incompleteJd: false,
      currentJobFp,
      baseline,
    }
  }

  return {
    match: baseline,
    zone: 'pending_local',
    needsReview: true,
    explicitExclude,
    incompleteJd: false,
    currentJobFp,
    baseline,
  }
}

export const CITY_TOKENS = [...new Set(CITY_ALIAS_GROUPS.flat())]

function cityVariants(city) {
  const low = String(city || '').trim().toLowerCase()
  const group = CITY_ALIAS_GROUPS.find(g => g.includes(low))
  return group || (low ? [low] : [])
}

function matchesCity(haystackLower, city) {
  return cityVariants(city).some(alias => containsCityToken(haystackLower, alias))
}

// Employers often publish city-only locations for jobs with country restrictions.
export const LOCATION_MARKETS = [
  { country: /美国|美國|united states|\busa\b/iu, locations: /美国|美國|united states|\bu\.?s(?:\.?a)?\b|san francisco|san jose|mountain view|sunnyvale|palo alto|menlo park|new york|seattle|bellevue|boston|austin|chicago|los angeles|redmond|washington,? dc|湾区|旧金山/iu },
  { country: /加拿大|canada/iu, locations: /加拿大|canada|toronto|vancouver|montr[ée]al/iu },
  { country: /新加坡|singapore/iu, locations: /新加坡|singapore/iu },
  { country: /中国|国内|\bchina\b/iu, locations: /中国|国内|\bchina\b|上海|北京|深圳|杭州|广州|成都|shanghai|beijing|shenzhen|hangzhou|guangzhou|chengdu/iu },
  { country: /英国|united kingdom|\buk\b/iu, locations: /英国|united kingdom|\buk\b|london|edinburgh/iu },
  { country: /法国|\bfrance\b/iu, locations: /法国|\bfrance\b|paris/iu },
  { country: /德国|germany/iu, locations: /德国|germany|berlin|munich/iu },
  { country: /瑞士|switzerland/iu, locations: /瑞士|switzerland|z[üu]rich/iu },
]

const GENERIC_SKIP_QUERY = new Set([
  'remote', '远程', '上海', '北京', '深圳', '杭州', '广州', '成都', '南京', '苏州', '武汉', '西安', '国内', '中国',
  'shanghai', 'beijing', 'shenzhen', 'hangzhou', 'singapore', '工程师', '研发', '开发', '技术', 'engineer', 'developer',
  ...CITY_TOKENS, '社招', '社会招聘', '校招', '校园招聘', '全职', '全职工作', '实习', '应届生',
  'full-time', 'full time', 'experienced hire', 'experienced-hire', 'experienced hiring', 'campus hiring', 'new grad',
])

// Cross-industry ultra-broad modifiers that must never solo-trigger high fit scores or hijack unrelated roles.
const BROAD_TERMS = new Set([
  'ai', 'ml', 'it', 'web', 'data', 'cloud', 'tech', 'llm', 'agent', 'rag', 'software', 'system', 'systems', 'platform',
  '大模型', '人工智能', '平台', '研发', '工程', '算法', '模型', '技术', '数据', '系统', '软件', '工具', '工作流',
])

const COMPANY_NAMES = new Set(CURATED_COMPANIES.flatMap(board => [board.company, board.companyEn, ...(board.aliases || [])])
  .filter(Boolean).map(name => name.toLowerCase()))

// Generic role nouns stripped when computing a specialty stem (industry-agnostic).
const ZH_ROLE_SUFFIX_RE = /(?:高级|资深|首席|专家|工程师|研究员|架构师|设计师|分析师|经理|专员|主管|总监|负责人|开发者|开发|研发|算法|方向|岗位|职位|岗)+$/u
const EN_ROLE_SUFFIX_RE = /(?:\s+(?:senior|staff|principal|lead|junior|engineer|engineers|researcher|researchers|scientist|scientists|specialist|specialists|architect|architects|designer|designers|analyst|analysts|manager|managers|developer|developers|algorithm|algorithms|role|roles|position|positions|job|jobs))+$/iu
const NAMED_ROLE_RE = /(?:[\p{Script=Han}A-Za-z0-9]{2,}(?:工程师|分析师|设计师|研究员|架构师|经理|专员|美术|策划|控制|运营|审计|分析|顾问|律师|医生|验证|开发|测试|算法)|[\p{Script=Han}]{2,}师|\S+\s+(?:engineer|analyst|designer|researcher|architect|manager|specialist|controller|auditor|artist|scientist|developer|counsel|photographer|accountant)s?)$/iu
const LEADING_BROAD_MODIFIER_RE = /^(?:ai|ml|llm|大模型|人工智能|智能)[\s-]+/iu

const RESUME_STOPWORDS_EN = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'over', 'under', 'through', 'across', 'using', 'used',
  'use', 'your', 'about', 'while', 'where', 'when', 'which', 'such', 'also', 'more', 'most', 'some', 'very', 'just',
  'only', 'both', 'each', 'every', 'other', 'being', 'have', 'has', 'had', 'were', 'been', 'will', 'would', 'could',
  'should', 'than', 'then', 'them', 'they', 'what', 'does', 'done', 'well', 'still', 'after', 'before', 'between',
  'during', 'without', 'within', 'since', 'until', 'upon', 'onto', 'towards', 'toward', 'against', 'among', 'around',
  'below', 'above', 'along', 'behind', 'beyond', 'near', 'plus', 'per', 'via', 'are', 'was', 'not', 'but', 'all', 'can',
  'our', 'out', 'its', 'who', 'how', 'any', 'few', 'may', 'own', 'now', 'way', 'new', 'work', 'worked', 'working',
  'experience', 'experienced', 'project', 'projects', 'team', 'teams', 'company', 'role', 'roles', 'skills', 'skill',
  'summary', 'education', 'university', 'college', 'degree', 'bachelor', 'master', 'phd', 'senior', 'staff', 'principal',
  'lead', 'junior', 'intern', 'engineer', 'engineering', 'developer', 'manager', 'director', 'specialist', 'analyst',
  'designer', 'architect', 'scientist', 'researcher', 'years', 'year', 'month', 'months', 'present', 'current', 'built',
  'build', 'building', 'designed', 'design', 'developed', 'develop', 'developing', 'implemented', 'implement', 'led',
  'managed', 'manage', 'improved', 'improve', 'reduced', 'reduce', 'increased', 'increase', 'delivered', 'deliver',
  'created', 'create', 'maintained', 'maintain', 'supported', 'support', 'collaborated', 'responsible', 'including',
  'based', 'high', 'large', 'scale', 'good', 'strong', 'best', 'core', 'main', 'key', 'multiple', 'various', 'end',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'com', 'org', 'net', 'http',
  'https', 'www', 'github', 'linkedin', 'email', 'phone', 'resume', 'cv', 'portfolio', 'location', 'city', 'china',
  'shanghai', 'beijing', 'shenzhen', 'hangzhou', 'guangzhou', 'chengdu', 'singapore', 'remote', 'usa', 'united', 'states',
  'london', 'san', 'francisco', 'york', 'seattle',
])

const RESUME_STOPWORDS_ZH = new Set([
  '工作经历', '工作经验', '职业经历', '项目经历', '项目经验', '教育背景', '教育经历', '个人简介', '个人概述', '自我评价',
  '专业技能', '核心技能', '技能清单', '核心优势', '联系方式', '联系信息', '获奖情况', '开源项目', '个人简历', '基础简历',
  '负责', '主导', '参与', '协助', '实现', '优化', '提升', '降低', '建设', '搭建', '设计', '开发', '研发', '维护', '推进',
  '推动', '落地', '完成', '交付', '支持', '支撑', '构建', '编写', '制定', '管理', '带领', '统筹', '协同', '协作', '配合',
  '沟通', '梳理', '重构', '迭代', '升级', '保障', '解决', '处理', '分析', '研究', '探索', '规划', '沉淀', '总结', '输出',
  '平台', '系统', '服务', '模块', '组件', '架构', '能力', '体系', '机制', '方案', '流程', '工具', '业务', '场景', '产品',
  '功能', '需求', '项目', '团队', '公司', '部门', '岗位', '职位', '方向', '领域', '行业', '客户', '用户', '成员', '核心',
  '主要', '重点', '关键', '基础', '整体', '全面', '深入', '高效', '稳定', '可靠', '安全', '性能', '效率', '质量', '成本',
  '体验', '效果', '指标', '数据', '技术', '工程', '代码', '语言', '框架', '算法', '模型', '熟悉', '精通', '掌握', '了解',
  '擅长', '具备', '拥有', '良好', '优秀', '丰富', '扎实', '以上', '相关', '以及', '通过', '基于', '结合', '针对', '围绕',
  '包括', '包含', '涉及', '提供', '带来', '实现', '达到', '至今', '目前', '期间', '阶段', '年度', '季度', '本科', '硕士',
  '博士', '毕业', '专业', '学院', '大学', '高级', '资深', '专家', '工程师', '研究员', '经理', '负责人', '架构师',
])

function cleanStr(v = '', max = 240) {
  return String(v || '').replace(/[\r\n\u0000-\u001f]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

/**
 * Strips inline [J*]/[R*] machine citation tags from triage prose and truncates
 * cleanly at sentence/clause boundaries without slicing words mid-phrase.
 */
export function cleanTriageNarrative(raw = '', max = 160) {
  const flat = cleanStr(raw, Math.max(max * 2, 480))
  if (!flat) return ''
  let text = flat
    .replace(/(?:(?:\[|【)\s*[JR]\d+(?:_\d+)?\s*(?:\]|】)\s*)+(?:(?:中|里)?的\s*)?/giu, ' ')
    .replace(/\s+([,，.。;；:：、!！?？])/gu, '$1')
    .replace(/([，。；：、！？])\s+/gu, '$1')
    .replace(/([（(])\s+/gu, '$1')
    .replace(/\s+([）)])/gu, '$1')
    .replace(/([,，;；:：、])\s*(?=[,，;；:：、。！？.!?])/gu, '')
    .replace(/^[\s,，;；:：、.。·•-]+/u, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
  if (!text || text.length <= max) return text

  const slice = text.slice(0, max)
  let bestStop = -1
  for (let i = slice.length - 1; i >= Math.floor(max * 0.45); i -= 1) {
    if ('。！？.!?'.includes(slice[i])) {
      bestStop = i + 1
      break
    }
  }
  if (bestStop > 0) return slice.slice(0, bestStop).trim()

  for (let i = slice.length - 1; i >= Math.floor(max * 0.55); i -= 1) {
    if ('；;，,'.includes(slice[i])) {
      return `${slice.slice(0, i).trim()}…`
    }
  }
  const spaceIdx = slice.lastIndexOf(' ')
  if (spaceIdx >= Math.floor(max * 0.6)) {
    return `${slice.slice(0, spaceIdx).trim()}…`
  }
  return `${text.slice(0, Math.max(1, max - 1)).trim()}…`
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function hasTerm(haystackLower, term) {
  const needle = String(term || '').toLowerCase().trim()
  if (!needle) return false
  if (/^[a-z0-9.+#_-]+$/i.test(needle)) {
    const boundaryChars = /[+#]/.test(needle) ? 'a-z0-9_+#.-' : 'a-z0-9_.-'
    const re = new RegExp(`(?:^|[^${boundaryChars}])${escapeRegExp(needle)}(?:$|[^${boundaryChars}])`, 'i')
    return re.test(haystackLower)
  }
  if (/^[a-z0-9]/i.test(needle) && /[a-z0-9]$/i.test(needle) && /[\s-]/u.test(needle)) {
    const pattern = escapeRegExp(needle).replace(/[\s‐‑–—-]+/gu, '[\\s‐‑–—-]+')
    return new RegExp(`(?:^|[^a-z0-9])${pattern}(?![a-z0-9])`, 'iu').test(haystackLower)
  }
  return haystackLower.includes(needle)
}

function parseAvoidHints(goal = '') {
  const hints = []
  const text = String(goal || '')
  for (const m of text.matchAll(/(?:不想看|不想找|不想做|不考虑|不接受|不投递?|不看|不要|排除|拒绝|避开|不做|不碰)([^，。,;；\n]{1,24})/gu)) {
    const seg = cleanStr(m[1], 28)
    if (!seg) continue
    for (const part of seg.split(/[、/和及与\s]+/u)) {
      const p = part
        .replace(/^(?:不想看|不想找|不想做|不考虑|不接受|不投递?|不看|不要|排除|拒绝|避开|不做|不碰)+/u, '')
        .replace(/^(?:纯|任何|一切|过于|什么|这类)/u, '')
        .replace(/(?:相关)?(?:岗|岗位|类|职位|方向|工作)$/u, '')
        .trim()
      if (p.length >= 2) hints.push(p)
    }
  }
  for (const m of text.matchAll(/\b(?:avoid|exclude|skip|no|not\s+looking\s+for)\s+([a-z0-9][a-z0-9\s/+-]{1,36}?)(?=[,.;!\n]|$|\band\b|\bor\b)/giu)) {
    const seg = cleanStr(m[1], 36)
      .toLowerCase()
      .replace(/^(?:any|pure|only)\s+/iu, '')
      .replace(/\s+(?:jobs?|roles?|positions?|openings?|work|tracks?)$/iu, '')
      .trim()
    if (seg.length >= 2 && !['the', 'any', 'more', 'longer', 'preference'].includes(seg)) hints.push(seg)
  }
  return [...new Set(hints)].slice(0, 10)
}

export function extractTargetCities(goal = '', searchTerms = [], resumeHead = '', extraTargetCities = [], intent = null) {
  const normIntent = normalizeSearchIntent(intent, {
    goal,
    searchTerms,
    targetCities: Array.isArray(extraTargetCities) ? extraTargetCities : [],
  })
  const structured = intentTargetCitiesForConfig(normIntent)
  if (structured.length) return [...new Set(structured)]
  const hasExplicitNegation = normIntent.excludeCities.length > 0
    || (normIntent.migrationNotes || []).some(note => note?.kind === 'negated_city')
  if (hasExplicitNegation || !resumeHead) return []
  const fromResume = CITY_TOKENS
    .filter(city => containsCityToken(String(resumeHead || '').toLowerCase(), city))
    .map(city => canonicalCityToken(city))
    .filter(Boolean)
  return [...new Set(fromResume)].slice(0, 3)
}

function estimateExperienceYears(resumeText = '', goal = '') {
  const goalMatch = String(goal || '').match(/(\d+)\s*[-–~到至]?\s*(\d+)?\s*(?:年|\+?\s*(?:years?|yrs?))/iu)
  if (goalMatch) return Number(goalMatch[1])
  const years = [...String(resumeText || '').matchAll(/\b(20\d{2})\b/g)]
    .map(m => Number(m[1]))
    .filter(y => y >= 2005 && y <= new Date().getFullYear())
  if (years.length >= 2) {
    const span = new Date().getFullYear() - Math.min(...years)
    return Math.max(0, Math.min(20, span))
  }
  if (/资深|高级|专家|架构师|负责人|\bsenior\b|\bstaff\b|\bprincipal\b|\blead\b/i.test(`${goal} ${resumeText.slice(0, 1200)}`)) {
    return 5
  }
  return 0
}

function isFilteredQueryTerm(term) {
  const low = String(term || '').trim().toLowerCase()
  return !low || low.length < 2 || GENERIC_SKIP_QUERY.has(low) || COMPANY_NAMES.has(low)
}

function stripGoalTargetClauses(goal = '') {
  return String(goal || '')
    .split(/[，,。；;！？!?\n]/u)
    .map(part => part.trim())
    .filter(part => part
      && !/^(?:我)?(?:以前|之前|此前|曾经|过去|做过)|^(?:I (?:used to|previously|formerly)|my previous)\b/iu.test(part)
      && !/^(?:我)?(?:不想看|不想找|不想做|不考虑|不接受|不投递?|不看|不要|排除|拒绝|避开|不做|不碰)|^(?:avoid|exclude|skip|no\s+|not\s+looking\s+for\s+)/iu.test(part))
}

/**
 * Extracts explicit target role phrases from the user's goal text (ignoring past-experience & avoid clauses).
 * Industry-agnostic: works for any role phrase the user writes, without hardcoded career buckets.
 */
function extractGoalTargetPhrases(goal = '', avoidHints = []) {
  const out = []
  const seen = new Set()
  const addPhrase = (raw) => {
    let phrase = cleanStr(raw, 120)
      .replace(/^(?:方向(?:是|为)?|主攻|侧重|聚焦|偏向)\s*/u, '')
      .replace(/^(?:我想找|想找|寻找|找|求职|目标(?:是|为)?|意向(?:是|为)?|想做|转向|转型(?:做|成|为)?|看|关注)\s*/u, '')
      .replace(/^(?:find|looking for|seeking|want|target(?:ing)?|open to)\s+(?:a|an|the)?\s*/iu, '')
      .replace(/^(?:在)?(?:上海|北京|深圳|杭州|广州|成都|南京|苏州|武汉|西安|国内|中国|美国|北美|英国|新加坡|海外|远程)(?:的|或|和|、)?(?:上海|北京|深圳|杭州|广州|成都|美国|远程)?(?:的)?\s*/iu, '')
      .replace(/^(?:我想找|想找|寻找|找|求职|目标|意向|想做|转向|转型|看|关注)\s*/u, '')
      .replace(/\b(?:in|at|near)\s+(?:the\s+)?(?:us|usa|united states|uk|london|san francisco|new york|seattle|singapore|china|shanghai|beijing|shenzhen|hangzhou|remote)\b.*$/iu, '')
      .replace(/^(?:senior|staff|principal|lead|junior|高级|资深|首席)\s*/iu, '')
      .replace(/\s*(?:jobs?|roles?|positions?|openings?|岗位|职位|岗|机会|方向)\s*$/iu, '')
      .trim()
      .slice(0, 40)
      .trim()
    if (!phrase || phrase.length < 2) return
    const low = phrase.toLowerCase()
    if (isFilteredQueryTerm(low) || BROAD_TERMS.has(low)) return
    if (avoidHints.some(a => hasTerm(low, a))) return
    if (seen.has(low)) return
    seen.add(low)
    out.push(phrase)
  }

  for (const clause of stripGoalTargetClauses(goal)) {
    const cleanedClause = clause
      .replace(/(?:我)?(?:不想看|不想找|不想做|不考虑|不接受|不投递?|不看|不要|排除|拒绝|避开|不做|不碰).*$/u, '')
      .replace(/\b(?:avoid|exclude|skip|no|not\s+looking\s+for)\b.*$/iu, '')
      .trim()
    for (const seg of cleanedClause.split(/[/|、]|\s+(?:or|and)\s+|或/iu)) {
      const s = seg.trim()
      if (!s) continue
      addPhrase(s)
    }
  }
  return out.slice(0, 6)
}

// Strictly bidirectional specialized bilingual role/function pairs (multi-word concrete terms only).
const BILINGUAL_ROLE_ALIASES = (() => {
  const pairs = [
    ['高校关系', 'university relations'],
    ['雇主品牌', 'employer branding'],
    ['校招运营', 'campus recruiting'],
    ['财务分析', 'financial analysis'],
    ['业财融合', 'finance business partner'],
    ['预算管理', 'budget management'],
    ['隐私合规', 'privacy compliance'],
    ['法务合规', 'compliance counsel'],
    ['用户增长', 'user growth'],
    ['增长运营', 'growth operations'],
    ['战略寻源', 'strategic sourcing'],
    ['供应链管理', 'supply chain management'],
    ['技术美术', 'technical artist'],
    ['算力调度', 'gpu scheduling'],
    ['集群调度', 'cluster scheduling'],
    ['商业智能', 'business intelligence'],
  ]
  const map = new Map()
  const link = (a, b) => {
    const arr = map.get(a) || []
    if (!arr.includes(b)) arr.push(b)
    map.set(a, arr)
  }
  for (const [zh, en] of pairs) {
    link(zh, en)
    link(en, zh)
  }
  return map
})()

/**
 * Derives a generic specialty stem from a user-supplied role phrase (e.g. "大模型推理工程师" -> "大模型推理",
 * "全身运动控制算法" -> "全身运动控制", "whole-body control algorithm engineer" -> "whole-body control"),
 * generic 3+-word English acronyms, and curated symmetric bilingual role aliases.
 * Never narrows down to ultra-broad modifiers like "AI" or "算法".
 */
function deriveRoleAliases(term, userTermLowers = new Set()) {
  const clean = cleanStr(term, 48)
  if (!clean) return []
  const aliases = [clean]
  const seen = new Set([clean.toLowerCase()])
  const push = (candidate) => {
    const c = cleanStr(candidate, 40)
    if (!c) return
    const low = c.toLowerCase()
    if (seen.has(low) || isFilteredQueryTerm(low) || BROAD_TERMS.has(low)) return
    const isCjk = /[\u4e00-\u9fff]/u.test(c)
    if (isCjk && c.replace(/[^\u4e00-\u9fff]/gu, '').length < 3) return
    if (!isCjk && c.length < 3) return
    seen.add(low)
    aliases.push(c)
  }

  // Strip a leading broad modifier before a concrete occupation (e.g. "AI Infrastructure Engineer" -> "Infrastructure Engineer",
  // "AI 技术美术" -> "技术美术"), while refusing to collapse down to bare "工程师" / "engineer".
  const strippedLeading = clean.replace(LEADING_BROAD_MODIFIER_RE, '').trim()
  if (strippedLeading && strippedLeading !== clean && NAMED_ROLE_RE.test(strippedLeading)) {
    push(strippedLeading)
  }

  const zhStem = clean.replace(ZH_ROLE_SUFFIX_RE, '').trim()
  if (zhStem && zhStem !== clean) push(zhStem)

  const enStem = clean.replace(EN_ROLE_SUFFIX_RE, '').trim()
  if (enStem && enStem !== clean) push(enStem)

  for (const keyCandidate of [clean, strippedLeading, zhStem, enStem]) {
    const mapped = BILINGUAL_ROLE_ALIASES.get(String(keyCandidate || '').toLowerCase().trim())
    if (mapped) {
      for (const bilingualAlias of mapped) {
        push(bilingualAlias)
      }
    }
  }

  // Generic 3+ word English acronym (e.g. "whole-body control" -> "wbc"), plus 2-word acronym when
  // the user themselves explicitly included that exact shorthand in searchTerms (e.g. "Technical Artist" + "TA").
  for (const candidate of [clean, strippedLeading, enStem]) {
    if (!candidate || /[\u4e00-\u9fff]/u.test(candidate)) continue
    const words = candidate.toLowerCase().split(/[\s‐‑–—-]+/u).filter(w => /^[a-z][a-z0-9]*$/u.test(w) && !RESUME_STOPWORDS_EN.has(w))
    if (words.length >= 3 && words.length <= 5) {
      const acronym = words.map(w => w[0]).join('')
      if (acronym.length >= 3 && !BROAD_TERMS.has(acronym) && !seen.has(acronym)) {
        seen.add(acronym)
        aliases.push(acronym)
      }
    } else if (words.length === 2 && NAMED_ROLE_RE.test(candidate)) {
      const acronym = words.map(w => w[0]).join('')
      if (acronym.length === 2 && userTermLowers.has(acronym) && !BROAD_TERMS.has(acronym) && !seen.has(acronym)) {
        seen.add(acronym)
        aliases.push(acronym)
      }
    }
  }
  return aliases
}

/**
 * Returns true when every occurrence of `alias` in the JD is peripheral rather than the role's primary duty:
 * - Cross-team collaboration ("与技术美术协作", "配合技术美术团队", "partner with the compliance analyst")
 * - Serving a downstream/partner team ("为技术美术团队提供模型能力", "support the technical artist team")
 * - Optional familiarity / nice-to-have background ("了解技术美术管线", "熟悉...者优先", "familiarity with ...")
 * - Prior-experience / qualification requirement ("岗位要求：3年以上技术美术相关工作经验", "Required: 3 years of experience as a Technical Artist")
 */
function isPeripheralRoleMention(jdLower, alias) {
  const clauses = String(jdLower || '')
    .split(/[。；;！？!?\n,，.]+/u)
    .map(c => c.trim())
    .filter(Boolean)
  let hitClauses = 0
  let peripheralClauses = 0
  for (const clause of clauses) {
    if (!hasTerm(clause, alias)) continue
    hitClauses += 1
    const needle = String(alias || '').toLowerCase().trim()
    const idx = clause.indexOf(needle)
    const before = idx >= 0 ? clause.slice(Math.max(0, idx - 48), idx) : clause
    const after = idx >= 0 ? clause.slice(idx + needle.length, idx + needle.length + 28) : ''
    const zhCollab = (/(?:与|和|同|跟|配合|协同|协助|联动|对接)[^。；;，,\n]{0,12}$/u.test(before)
      && /^(?:[^。；;，,\n]{0,10}(?:团队|部门|同学|同事|组|方向))?[^。；;，,\n]{0,10}(?:协作|合作|配合|沟通|对接|联动|一起|共同)/u.test(after))
      || /(?:配合|协助|对接|跨团队|跨部门)[^。；;，,\n]{0,8}$/u.test(before)
    const zhPartnerService = /(?:为|面向|服务于?|赋能|支持)[^。；;，,\n]{0,10}$/u.test(before)
      && /^[^。；;，,\n]{0,8}(?:团队|部门|同学|同事|组)/u.test(after)
    const zhFamiliarOrPreferred = /(?:了解|懂)[^。；;，,\n]{0,6}$/u.test(before)
      || /^[^。；;，,\n]{0,12}(?:者优先|优先|加分)/u.test(after)
      || (/(?:熟悉|具备|有)[^。；;，,\n]{0,8}$/u.test(before) && /^[^。；;，,\n]{0,12}(?:者优先|优先|加分|背景|知识)/u.test(after))
    const zhQualification = /(?:岗位要求|任职要求|任职资格|招聘要求|资格要求)[：:][^。；;，,\n]{0,20}$/u.test(before)
      || (/(?:要求|具备|拥有|具有|有|\d+\s*(?:\+|余)?年(?:以上|\+)?)[：:\s\S]{0,16}$/u.test(before)
        && /^[^。；;，,\n]{0,12}(?:相关)?(?:工作)?(?:经验|经历|背景|从业|履历)/u.test(after))
      || /^[^。；;，,\n]{0,8}(?:相关工作经验|工作经验|从业经验|背景经验)/u.test(after)
    const enCollab = /\b(?:partner|collaborate|work(?:ing)?(?:\s+closely)?|coordinate|align|interface|liaise)\s+with\b[^.;,\n]{0,20}$/iu.test(before)
      || /\b(?:in\s+collaboration\s+with|alongside)\b[^.;,\n]{0,16}$/iu.test(before)
    const enPartnerService = /\b(?:support(?:ing)?|serv(?:e|ing)|empower(?:ing)?|enable|for)\s+(?:the\s+)?$/iu.test(before)
      && /^\s*(?:team|group|org|department)s?\b/iu.test(after)
    const enFamiliarOrPreferred = /\b(?:familiar(?:ity)?\s+with|knowledge\s+of|understanding\s+of|exposure\s+to)\b[^.;,\n]{0,16}$/iu.test(before)
      || /^[^.;,\n]{0,20}\b(?:preferred|plus|bonus|nice\s+to\s+have)\b/iu.test(after)
    const enQualification = /\b(?:required|requirements?|qualifications?|must\s+have|\d+\+?\s*years?(?:\s+of)?(?:\s+\w+){0,2}\s+(?:experience|background)|experience\s+(?:as|in|with))\b[^.;,\n]{0,36}$/iu.test(before)
      || /^[^.;,\n]{0,20}\b(?:experience|background)\b/iu.test(after)
    if (zhCollab || zhPartnerService || zhFamiliarOrPreferred || zhQualification || enCollab || enPartnerService || enFamiliarOrPreferred || enQualification) {
      peripheralClauses += 1
    }
  }
  return hitClauses > 0 && peripheralClauses === hitClauses
}

/**
 * Dynamically extracts concrete technical / domain keywords from the candidate's own master resume
 * and approved shareable evidence — zero hardcoded industry buckets or fixed tech lists.
 */
export function extractDynamicResumeKeywords(resumeText = '', evidenceText = '', excludeLowers = new Set()) {
  const combined = `${String(resumeText || '').slice(0, 5000)}\n${String(evidenceText || '').slice(0, 1800)}`
  if (!combined.trim()) return []

  const scores = new Map() // low -> { label, score }
  const bump = (raw, weight) => {
    const label = cleanStr(raw, 28)
    if (!label) return
    const low = label.toLowerCase()
    if (excludeLowers.has(low) || GENERIC_SKIP_QUERY.has(low) || BROAD_TERMS.has(low) || COMPANY_NAMES.has(low)) return
    const existing = scores.get(low)
    if (existing) {
      existing.score += weight
      // Prefer mixed/upper case spelling (e.g. "UE5", "PyTorch", "vLLM")
      if (/[A-Z]/.test(label) && !/[A-Z]/.test(existing.label)) existing.label = label
    } else {
      scores.set(low, { label, score: weight })
    }
  }

  // Strip URLs, emails, and the candidate's own "# Name" heading before extracting domain keywords
  const sanitized = combined
    .replace(/^\s*#\s+[^\r\n]+/u, ' ')
    .replace(/https?:\/\/\S+/giu, ' ')
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/giu, ' ')

  // 1. English / alphanumeric proper terms & stack tokens (e.g. UE5, Houdini, MetaHuman, vLLM, CUDA, SystemVerilog, C++, PyTorch)
  for (const m of sanitized.matchAll(/(?<![a-z0-9_])([A-Za-z][A-Za-z0-9+#._-]{1,22})(?![a-z0-9_])/gu)) {
    const tok = m[1].replace(/^[._-]+|[._-]+$/gu, '')
    if (!tok || tok.length < 2) continue
    const low = tok.toLowerCase()
    if (RESUME_STOPWORDS_EN.has(low) || BROAD_TERMS.has(low) || /^\d+$/.test(low)) continue
    if (/^\d+[kKmM%]?$/u.test(tok)) continue
    const hasDigitOrSymbol = /[0-9+#.]/.test(tok)
    const isAllCaps = /^[A-Z][A-Z0-9+#.-]{1,10}$/.test(tok)
    const isCamelOrMixed = /[a-z][A-Z]|[A-Z][a-z]+[A-Z]/.test(tok)
    // Short 2-char Latin tokens must be uppercase or contain a symbol/digit (e.g. C#, C++, Go, UE, 3D)
    if (tok.length === 2 && !isAllCaps && !hasDigitOrSymbol) continue
    const bonus = (hasDigitOrSymbol || isAllCaps || isCamelOrMixed) ? 2.2 : 1.0
    bump(tok, bonus)
  }

  // 2. Concise Chinese domain phrases from delimited segments & structured skill/heading lists
  const ZH_EDGE_NOISE_HEAD = /^(?:主导|负责|参与|协助|基于|通过|结合|针对|围绕|使用|采用|熟悉|精通|掌握|了解|擅长|落地|设计|搭建|实现|优化|提升|降低|建设|开发|研发|构建|编写|推动|推进|支持|支撑|保障|管理|维护|完成|交付|高级|资深|首席|主要|核心|轻量|多|全|高|大)+/u
  const ZH_EDGE_NOISE_TAIL = /(?:建设|开发|研发|设计|搭建|实现|优化|提升|降低|落地|维护|支持|支撑|管理|工作|项目|经验|能力|体系|平台|系统|服务|框架|工具|方案|流程|机制|模块|组件|工程师|研究员|专家|架构师|经理|负责人|方向|领域|相关|以上)+$/u
  const lines = sanitized.split(/\r?\n/u)
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || /^###\s+[^·•|]+(?:[·•|]|$)/u.test(line) && !/技能|技术|工具|项目/u.test(line)) {
      // Skip employer/school subheadings ("### Company · Title") while keeping bullet lines & skill sections
      if (/^###\s+/u.test(line) && !/项目|技能|技术/u.test(line)) continue
    }
    const isStructuredSkillOrHeading = /^(?:#{1,4}\s+|[-*•]\s*(?:技能|技术|工具|方向|专长|核心|栈)|(?:专业技能|核心技能|技术栈|熟悉|精通|掌握)[：:])/u.test(line)
    const segments = line
      .replace(/^#{1,6}\s+|^[-*•▪●]+\s*/u, '')
      .split(/[、，,。；;：:|/（）()【】\[\]「」《》\s]+|[的与和及并或在为将把由从到以等]+/u)
      .map(s => s.trim())
      .filter(Boolean)

    for (const seg of segments) {
      for (const hm of seg.matchAll(/[\u4e00-\u9fff]{2,12}/gu)) {
        const cleaned = hm[0].replace(ZH_EDGE_NOISE_HEAD, '').replace(ZH_EDGE_NOISE_TAIL, '').trim()
        if (cleaned.length < 2) continue
        if (cleaned.length <= 8 && !RESUME_STOPWORDS_ZH.has(cleaned) && !BROAD_TERMS.has(cleaned)) {
          bump(cleaned, isStructuredSkillOrHeading ? 2.4 : 1.4)
          // For 4–6 char compounds like "异构算力调度" or "实时渲染管线", also index clean 2–4 char edge sub-phrases
          if (cleaned.length === 6) {
            const left = cleaned.slice(0, 4)
            const right = cleaned.slice(2, 6)
            if (!RESUME_STOPWORDS_ZH.has(left) && !BROAD_TERMS.has(left)) bump(left, 0.9)
            if (!RESUME_STOPWORDS_ZH.has(right) && !BROAD_TERMS.has(right)) bump(right, 0.9)
          }
        }
      }
    }
  }

  return [...scores.values()]
    .sort((a, b) => b.score - a.score || b.label.length - a.label.length)
    .slice(0, 24)
    .map(row => row.label)
}

/**
 * Builds a structured candidate search & triage profile by combining
 * user-owned SearchTerms + explicit Goal + dynamic Master Resume keywords + Approved Evidence + Negative Feedback.
 * Zero hardcoded industry buckets or fixed tech dictionaries.
 */
export function buildPatrolSearchProfile({
  resumeText = '',
  goal = '',
  searchTerms = [],
  targetCities: extraTargetCities = [],
  jobCategories = [],
  intent = null,
  evidence = [],
  feedback = {},
} = {}) {
  const resumeStr = String(resumeText || '')
  const goalStr = String(goal || '')
  const termsArr = Array.isArray(searchTerms)
    ? [...new Set(searchTerms.map(t => cleanStr(t, 48)).filter(Boolean))]
    : []
  const extraCitiesArr = Array.isArray(extraTargetCities)
    ? [...new Set(extraTargetCities.map(c => cleanStr(c, 48)).filter(Boolean))]
    : []
  const evText = (Array.isArray(evidence) ? evidence : [])
    .filter(e => e?.status === 'approved' && e?.shareable === true)
    .slice(-12)
    .map(e => `${e.title || ''} ${e.text || ''}`)
    .join(' ')

  // 1. Target cities & domestic/global affinity (respecting clause-safe SearchIntent negations)
  const normIntent = normalizeSearchIntent(intent, { goal: goalStr, searchTerms: termsArr, targetCities: extraCitiesArr, jobCategories })
  const targetCities = extractTargetCities(goalStr, termsArr, '', extraCitiesArr, normIntent)
  const geoQuery = [normIntent.roleSummary, ...termsArr, ...targetCities].join(' ').replace(/\bU\.?S(?:\.?A)?\b/g, 'United States')
  const targetMarkets = LOCATION_MARKETS.filter(market => market.country.test(geoQuery))
  if (targetCities.length === 0 && !targetMarkets.length && resumeStr) {
    targetCities.push(...extractTargetCities(goalStr, termsArr, resumeStr.slice(0, 600), extraCitiesArr, normIntent))
  }
  const wantsDomestic = /[\u4e00-\u9fff]|china|shanghai|beijing|shenzhen|hangzhou|guangzhou|chengdu/i.test(`${goalStr} ${termsArr.join(' ')} ${extraCitiesArr.join(' ')} ${resumeStr.slice(0, 600)}`)
  const wantsGlobal = /海外|国外|北美|美国|硅谷|欧洲|英国|新加坡|global|overseas|remote|usa|europe|singapore/i.test(`${goalStr} ${termsArr.join(' ')} ${extraCitiesArr.join(' ')}`)

  // 2. Avoid hints + experience years + implicit feedback penalties
  const avoidHints = parseAvoidHints(goalStr)
  const experienceYears = estimateExperienceYears(resumeStr, goalStr)
  const targetGoalPositive = stripGoalTargetClauses(goalStr)
    .map(clause => clause
      .replace(/(?:我)?(?:不想看|不想找|不想做|不考虑|不接受|不投递?|不看|不要|排除|拒绝|避开|不做|不碰).*$/u, '')
      .replace(/\b(?:avoid|exclude|skip|no|not\s+looking\s+for)\b.*$/iu, '')
      .trim())
    .join(' ')
  const positiveTargetText = `${targetGoalPositive} ${termsArr.join(' ')}`
  const wantsIntern = /实习|校招|应届|\bintern\b|\bcampus\b|\bnew grad\b/i.test(positiveTargetText)

  const dismissed = Object.values(feedback || {}).filter(f => f?.status === 'dismissed')
  const dislikedCompanies = new Set(
    dismissed
      .filter(f => f.reason === 'company' && f.company)
      .map(f => String(f.company).trim().toLowerCase()),
  )
  const dislikedCities = new Set(
    dismissed
      .filter(f => f.reason === 'location' && f.location)
      .flatMap(f => CITY_TOKENS.filter(c => hasTerm(String(f.location).toLowerCase(), c))),
  )
  const dislikedTitleTokens = new Set()
  for (const row of dismissed.filter(f => f.reason === 'direction' || !f.reason)) {
    const title = String(row.title || '').toLowerCase()
    for (const m of title.matchAll(/[a-z][a-z0-9+#.-]{2,18}|[\u4e00-\u9fff]{2,4}/gu)) {
      const tok = m[0]
      if (!GENERIC_SKIP_QUERY.has(tok) && !termsArr.some(t => t.toLowerCase() === tok)) {
        dislikedTitleTokens.add(tok)
      }
    }
  }

  // 3. 100% user-owned effective queries (specific user terms first, never hijacked by hardcoded clusters!)
  const userEffectiveTerms = termsArr.filter(term => !isFilteredQueryTerm(term) && !avoidHints.some(a => hasTerm(term.toLowerCase(), a)))
  const specificUserTerms = userEffectiveTerms.filter(t => !BROAD_TERMS.has(t.toLowerCase()))
  const broadUserTerms = userEffectiveTerms.filter(t => BROAD_TERMS.has(t.toLowerCase()))
  const goalTargets = extractGoalTargetPhrases(goalStr, avoidHints)

  const queryPool = []
  const pushQuery = q => {
    const clean = cleanStr(q, 32)
    if (!clean || isFilteredQueryTerm(clean)) return
    if (avoidHints.some(a => hasTerm(clean.toLowerCase(), a))) return
    if (!queryPool.some(item => item.toLowerCase() === clean.toLowerCase())) {
      queryPool.push(clean)
    }
  }
  // User's own specific searchTerms always own 100% of query slots; broad terms come after.
  for (const term of specificUserTerms) pushQuery(term)
  for (const term of broadUserTerms) pushQuery(term)
  // Only when the user has not saved any effective searchTerms yet, fall back to explicit goal phrases.
  if (queryPool.length === 0) {
    for (const phrase of goalTargets) pushQuery(phrase)
  }
  const effectiveQueries = [...queryPool]
  const expandedQueries = effectiveQueries.slice(0, 6)

  // 4. Dynamic resume keywords (no hardcoded TECH_TERMS!)
  const userTermLowers = new Set(termsArr.map(t => t.toLowerCase()))
  const resumeKeywords = extractDynamicResumeKeywords(resumeStr, evText, userTermLowers)

  // 5. Target role phrases for scoring (user's specific searchTerms + explicit goal targets, with generic stem/acronym aliases)
  const targetGroups = []
  const seenGroup = new Set()
  const addTargetGroup = (raw, source) => {
    const clean = cleanStr(raw, 48)
    const low = clean.toLowerCase()
    if (!clean || seenGroup.has(low) || isFilteredQueryTerm(low)) return
    if (avoidHints.some(a => hasTerm(low, a))) return
    seenGroup.add(low)
    const isBroad = BROAD_TERMS.has(low)
    const isNamedRole = NAMED_ROLE_RE.test(clean)
    targetGroups.push({
      term: clean,
      source, // 'searchTerm' | 'goal'
      isBroad,
      isNamedRole,
      aliases: isBroad ? [clean] : deriveRoleAliases(clean, userTermLowers),
    })
  }
  for (const term of termsArr) addTargetGroup(term, 'searchTerm')
  for (const phrase of goalTargets) addTargetGroup(phrase, 'goal')

  // Promote a user-confirmed 2-char Chinese role contraction (e.g. "运控" for "全身运动控制算法", "技美" for "技术美术")
  // when both non-adjacent characters appear in order in the stem of one of the user's own named-role targets.
  const namedRoleZhStems = targetGroups
    .filter(g => g.isNamedRole && !g.isBroad)
    .map(g => g.term.replace(ZH_ROLE_SUFFIX_RE, '').trim() || g.term)
    .filter(s => /[\u4e00-\u9fff]{4,}/u.test(s))
  if (namedRoleZhStems.length > 0) {
    for (const g of targetGroups) {
      if (g.isNamedRole || g.isBroad || !/^[\u4e00-\u9fff]{2}$/u.test(g.term)) continue
      const [c0, c1] = g.term
      if (namedRoleZhStems.some(stem => {
        const i0 = stem.indexOf(c0)
        if (i0 < 0) return false
        const i1 = stem.indexOf(c1, i0 + 2)
        return i1 > i0 + 1
      })) {
        g.isNamedRole = true
      }
    }
  }

  const buildProfileFingerprint = (resumeLimit, includeFeedback = false) => createHash('sha256').update(JSON.stringify({
    v: 16,
    ...(normIntent.jobCategories.length ? { jobCategories: jobCategoryContext(normIntent.jobCategories) } : {}),
    goal: goalStr.slice(0, 500),
    terms: termsArr,
    resumeHead: resumeStr.slice(0, resumeLimit),
    evCount: evText.length,
    avoidHints,
    // Canonical key freezes dismiss feedback so hiding a role never invalidates remaining AI verdicts.
    dislikedCompanies: includeFeedback ? [...dislikedCompanies].sort() : [],
    dislikedCities: includeFeedback ? [...dislikedCities].sort() : [],
    dismissCount: includeFeedback ? dismissed.length : 0,
  })).digest('hex').slice(0, 16)
  const hasLegacyDismissMeta = dismissed.length > 0 || dislikedCompanies.size > 0 || dislikedCities.size > 0
  const fingerprint = buildProfileFingerprint(2200, false)
  const legacyDismissFingerprint = hasLegacyDismissMeta ? buildProfileFingerprint(2200, true) : ''
  const legacyFingerprint1200 = buildProfileFingerprint(1200, false)
  const legacyDismissFingerprint1200 = hasLegacyDismissMeta ? buildProfileFingerprint(1200, true) : ''

  return {
    fingerprint,
    jobCategories: normIntent.jobCategories,
    ...(legacyDismissFingerprint && legacyDismissFingerprint !== fingerprint ? { legacyDismissFingerprint } : {}),
    legacyFingerprint1200,
    ...(legacyDismissFingerprint1200 && legacyDismissFingerprint1200 !== legacyFingerprint1200 ? { legacyDismissFingerprint1200 } : {}),
    goal: goalStr,
    searchTerms: termsArr,
    targetGroups,
    goalTargets,
    activeClusters: [],
    resumeKeywords,
    resumeTech: resumeKeywords,
    targetCities,
    targetMarkets: targetMarkets.map(market => LOCATION_MARKETS.indexOf(market)),
    wantsDomestic,
    wantsGlobal,
    avoidHints,
    experienceYears,
    wantsIntern,
    dislikedCompanies,
    dislikedCities,
    dislikedTitleTokens,
    effectiveQueries,
    expandedQueries,
    derivedSynonyms: [],
    feedbackSummary: dismissed.slice(-10).map(f => ({
      company: f.company || '',
      title: f.title || '',
      location: f.location || '',
      reason: f.reason || 'other',
    })),
  }
}

/** Pre-wired Stage 0 filter shared by offline scoring, candidate selection, and host post-hydration guards. */
export function isStage0HardExcluded(job, profile = {}, feedbackMap = {}) {
  return evaluateStage0HardFilter(job, profile, feedbackMap, {
    hasExplicitOutsourceLabel,
    isOutsourceAvoidHint,
    hasTerm,
  })
}

/** Pre-wired pure-JS BM25F recall ranking shared by queue selection and UI pending list display. */
export function rankPendingOpportunitiesBm25f(jobs = [], profile = {}, opts = {}) {
  return rankOpportunitiesBm25f(jobs, profile, {
    ...opts,
    hasExplicitOutsourceLabel,
    isOutsourceAvoidHint,
    hasTerm,
    matchesCity,
    locationMarkets: LOCATION_MARKETS,
    jobContentFingerprint,
  })
}

/**
 * Deterministic industry-agnostic job triage (0ms, runs offline and as instant baseline before LLM).
 * Zero hardcoded industry buckets or asymmetric caps: weights user searchTerms + explicit goal targets
 * + dynamic resume overlap + location/avoid/feedback constraints.
 */
function localizeCityName(city = '', locale = 'zh') {
  const isEn = locale === 'en'
  const clean = String(city || '').trim()
  if (!clean) return ''
  const id = resolveCityTokenToId(clean)
  if (id === 'remote') return isEn ? 'Remote' : '远程'
  const rule = PLACE_RULE_BY_ID.get(id)
  if (rule) return isEn ? rule.en : rule.zh
  return clean
}

export function scoreOpportunityHeuristic(job, profile, locale = 'zh') {
  return scoreOpportunityHeuristicWithDeps(job, profile, locale, {
    maxJdChars: MAX_TRIAGE_JD_CHARS,
    hasTerm,
    isPeripheralRoleMention,
    locationMarkets: LOCATION_MARKETS,
    matchesCity,
    localizeCity: localizeCityName,
    cleanStr,
    isStage0HardExcluded,
    extractFactSignals,
    jobContentFingerprint,
  })
}

const TRIAGE_SYSTEM_PROMPT = buildRubricSystemPrompt('zh')

/**
 * Select work that needs review before allocating slots to eligible jobs.
 * - Prioritizes fresh active board jobs up to `limit` (capped at 30), reserving discovery slots
 *   for hydratable full JDs while putting ready pending jobs first.
 * - When `upgradeLegacy` is enabled (explicit manual batch), allocates remaining unused slots to `legacy_v1` upgrades.
 * - Never lets manual/tracked older jobs crowd out fresh board openings.
 */
export function selectTriageCandidates({
  opportunities = [],
  activeBoards = new Set(),
  feedbackMap = {},
  receiptsByOpp = null,
  existingMatches = {},
  profile,
  locale = 'zh',
  limit = 30,
  force = false,
  recheck = false,
  upgradeLegacy = false,
  allowStage0Override = false,
  currentModel = '',
  recallMode = 'bm25f',
  expandedTerms = [],
} = {}) {
  const cap = Math.min(30, Math.max(1, Math.floor(Number(limit) || 30)))
  const boardSet = activeBoards instanceof Set ? activeBoards : new Set(activeBoards || [])
  const activeModelStr = String(currentModel || '').trim()
  const isTrackedOrManual = job => job.provider === 'manual'
    || (receiptsByOpp?.get(job.id)?.length ?? 0) > 0
    || feedbackMap?.[job.id]?.status === 'pinned'

  const inspectRow = (job, stage0) => {
    const cur = existingMatches?.[job.id]
    const resolved = resolveCachedJobMatch(cur, job, profile, locale, { currentModel: activeModelStr, recheck })
    const hydratableIncomplete = resolved.incompleteJd && canFetchOpportunityDetail(job)
    const jdLen = normalizeJdForTriage(job.jd || '').length
    const recency = String(job.verifiedAt || job.firstSeenAt || '')
    const explicitExclude = Boolean(
      resolved.explicitExclude
      || (stage0?.excluded && (stage0.reason === 'avoid_hint' || stage0.reason === 'hidden_company')),
    )
    const shouldReview = resolved.needsReview
      || (upgradeLegacy && (resolved.isLegacyCache || resolved.isIncompleteRubric))
    return {
      job,
      baseline: resolved.baseline,
      currentJobFp: resolved.currentJobFp,
      needsReview: shouldReview,
      isLegacyUpgrade: Boolean(upgradeLegacy && !resolved.needsReview && (resolved.isLegacyCache || resolved.isIncompleteRubric)),
      explicitExclude,
      stage0,
      incompleteJd: resolved.incompleteJd,
      hydratableIncomplete,
      jdLen,
      recency,
    }
  }

  const freshRows = []
  const manualRows = []
  for (const job of opportunities) {
    if (!job?.id || job.closedAt) continue
    if (feedbackMap?.[job.id]?.status === 'dismissed') continue
    const tracked = isTrackedOrManual(job)
    const fresh = !tracked && (job.oneOff === true || boardSet.has(job.sourceId))
    if (!fresh && !(force && (job.provider === 'manual' || feedbackMap?.[job.id]?.status === 'pinned' || (recheck && tracked)))) continue
    const stage0 = isStage0HardExcluded(job, profile, feedbackMap)
    // Stage 0 hard exclusions apply uniformly across patrol & batch recheck; only single-role override bypasses.
    if (stage0.excluded && !allowStage0Override) continue
    const row = inspectRow(job, stage0)
    if (row.incompleteJd && !row.hydratableIncomplete && !recheck) continue
    if (row.needsReview) (fresh ? freshRows : manualRows).push(row)
  }

  const pickedIds = new Set()
  const selectedFresh = []
  const pushRow = row => {
    if (!row || pickedIds.has(row.job.id) || selectedFresh.length >= cap) return false
    pickedIds.add(row.job.id)
    selectedFresh.push(row)
    return true
  }

  const byLegacyPriority = (a, b) => (b.baseline.score - a.baseline.score)
    || b.recency.localeCompare(a.recency)
    || String(a.job.id).localeCompare(String(b.job.id))
  const byLegacyDiscovery = (a, b) => (b.baseline.score - a.baseline.score)
    || (b.jdLen - a.jdLen)
    || b.recency.localeCompare(a.recency)
    || String(a.job.id).localeCompare(String(b.job.id))

  const recallRankById = new Map()
  if (recallMode === 'legacy') {
    const cleanLegacyAll = freshRows.filter(r => !r.explicitExclude)
    const pendingLegacy = cleanLegacyAll.filter(r => !r.isLegacyUpgrade)
    const highRule = pendingLegacy.filter(r => r.baseline.score >= 46).sort(byLegacyPriority)
    const lowRuleWithJd = pendingLegacy.filter(r => r.baseline.score < 46 && !r.incompleteJd && r.jdLen >= 40).sort(byLegacyDiscovery)
    const hydratableFresh = pendingLegacy.filter(r => r.baseline.score < 46 && r.hydratableIncomplete).sort(byLegacyPriority)
    const extraFresh = pendingLegacy.filter(r => r.baseline.score < 46 && !r.hydratableIncomplete && (r.incompleteJd || r.jdLen < 40)).sort(byLegacyPriority)

    const discoveryReserve = Math.min(lowRuleWithJd.length, Math.min(6, Math.max(2, Math.floor(cap * 0.2))))
    const primaryBudget = Math.max(0, cap - discoveryReserve)
    for (const row of highRule) {
      if (selectedFresh.length >= primaryBudget) break
      pushRow(row)
    }
    for (const row of lowRuleWithJd) {
      if (selectedFresh.length >= cap) break
      if (selectedFresh.filter(r => r.baseline.score < 46).length >= discoveryReserve) break
      pushRow(row)
    }
    for (const row of highRule) pushRow(row)
    for (const row of lowRuleWithJd) pushRow(row)
    for (const row of hydratableFresh) pushRow(row)
    if (force) {
      for (const row of extraFresh) pushRow(row)
      for (const row of cleanLegacyAll.filter(r => r.isLegacyUpgrade).sort(byLegacyPriority)) pushRow(row)
      if (recheck) {
        for (const row of freshRows.filter(r => r.explicitExclude).sort(byLegacyPriority)) pushRow(row)
      }
    }
  } else {
    const cleanFresh = freshRows.filter(r => !r.explicitExclude)
    const readyFresh = cleanFresh.filter(r => !r.isLegacyUpgrade && !r.incompleteJd)
    const hydratableFresh = cleanFresh.filter(r => !r.isLegacyUpgrade && r.hydratableIncomplete)
    const extraFresh = cleanFresh.filter(r => !r.isLegacyUpgrade && r.incompleteJd && !r.hydratableIncomplete)
    const legacyFresh = cleanFresh.filter(r => r.isLegacyUpgrade)

    // Rank ready jobs against the same pending corpus `host.mjs` (`state()`) displays so list order == queue order.
    const readyRank = rankPendingOpportunitiesBm25f(readyFresh.map(r => r.job), profile, {
      feedbackMap,
      expandedTerms,
    })
    readyRank.ranked.forEach((entry, idx) => recallRankById.set(entry.id, idx))
    const sortByRank = (rankResult, a, b) => {
      const ra = rankResult.byId.get(a.job.id)?.recallScore ?? 0
      const rb = rankResult.byId.get(b.job.id)?.recallScore ?? 0
      return (rb - ra)
        || b.recency.localeCompare(a.recency)
        || String(a.job.id).localeCompare(String(b.job.id))
    }

    readyFresh.sort((a, b) => sortByRank(readyRank, a, b))

    if (hydratableFresh.length > 0) {
      // Rank hydratable previews independently so they NEVER perturb readyFresh's df/avgdl or list parity.
      const hydratableRank = rankPendingOpportunitiesBm25f(
        hydratableFresh.map(r => r.job),
        profile,
        { feedbackMap, expandedTerms },
      )
      hydratableFresh.sort((a, b) => sortByRank(hydratableRank, a, b))
      const relevantHydratable = hydratableFresh.filter(r => (hydratableRank.byId.get(r.job.id)?.bm25fRaw ?? 0) > 0)
      const hydratableReserve = cap === 1
        ? ((readyFresh.length === 0 || (readyRank.byId.get(readyFresh[0].job.id)?.bm25fRaw ?? 0) <= 0)
            ? Math.min(1, relevantHydratable.length)
            : 0)
        : Math.min(relevantHydratable.length, Math.max(1, Math.min(6, Math.floor(cap * 0.2))))
      const readyPrimaryBudget = Math.max(0, cap - hydratableReserve)
      for (const row of readyFresh) {
        if (selectedFresh.length >= readyPrimaryBudget) break
        pushRow(row)
      }
      for (const row of relevantHydratable) {
        if (selectedFresh.length >= cap) break
        if (selectedFresh.filter(r => r.incompleteJd).length >= hydratableReserve) break
        pushRow(row)
      }
      for (const row of readyFresh) pushRow(row)
      for (const row of hydratableFresh) pushRow(row)
    } else {
      for (const row of readyFresh) pushRow(row)
    }

    if (force && selectedFresh.length < cap) {
      if (extraFresh.length > 0) {
        const extraRank = rankPendingOpportunitiesBm25f(extraFresh.map(r => r.job), profile, {
          feedbackMap,
          expandedTerms,
        })
        extraFresh.sort((a, b) => sortByRank(extraRank, a, b))
        for (const row of extraFresh) pushRow(row)
      }
      if (legacyFresh.length > 0) {
        const legacyRank = rankPendingOpportunitiesBm25f(legacyFresh.map(r => r.job), profile, {
          feedbackMap,
          expandedTerms,
        })
        const offset = recallRankById.size
        legacyRank.ranked.forEach((entry, idx) => recallRankById.set(entry.id, offset + idx))
        legacyFresh.sort((a, b) => sortByRank(legacyRank, a, b))
        for (const row of legacyFresh) pushRow(row)
      }
      if (allowStage0Override) {
        for (const row of freshRows.filter(r => r.explicitExclude).sort(byLegacyPriority)) pushRow(row)
      }
    }
  }

  let selected = [...selectedFresh]
  let freshCount = selectedFresh.length
  // Manual jobs NEVER run during auto-patrol (`force: false`). When the user explicitly clicks batch triage (`force: true`),
  // reserve a small prefix for user-added/captured manual roles so they are not starved behind hundreds of board roles.
  if (force && manualRows.length > 0) {
    const cleanManual = manualRows.filter(r => !r.explicitExclude)
    if (recallMode === 'legacy') {
      cleanManual.sort(byLegacyPriority)
    } else {
      const manualPending = cleanManual.filter(r => !r.isLegacyUpgrade)
      const manualLegacy = cleanManual.filter(r => r.isLegacyUpgrade)
      const manualRank = rankPendingOpportunitiesBm25f(cleanManual.map(r => r.job), profile, {
        feedbackMap,
        expandedTerms,
      })
      const sortManual = (a, b) => {
        const ra = manualRank.byId.get(a.job.id)?.recallScore ?? 0
        const rb = manualRank.byId.get(b.job.id)?.recallScore ?? 0
        return (rb - ra)
          || b.recency.localeCompare(a.recency)
          || String(a.job.id).localeCompare(String(b.job.id))
      }
      manualPending.sort(sortManual)
      manualLegacy.sort(sortManual)
      cleanManual.length = 0
      cleanManual.push(...manualPending, ...manualLegacy)
    }
    const manualEligible = allowStage0Override
      ? [...cleanManual, ...manualRows.filter(r => r.explicitExclude).sort(byLegacyPriority)]
      : cleanManual
    const manualPriorityPool = cleanManual.filter(r => !r.isLegacyUpgrade)
    const manualReserve = Math.min(manualPriorityPool.length, Math.max(1, Math.min(4, Math.floor(cap * 0.2))))
    const manualPrefix = manualPriorityPool.slice(0, manualReserve)
    const trimmedFresh = selectedFresh.slice(0, Math.max(0, cap - manualPrefix.length))
    const combined = [...manualPrefix, ...trimmedFresh]
    const seenIds = new Set(combined.map(r => r.job.id))
    for (const row of manualEligible) {
      if (combined.length >= cap) break
      if (!seenIds.has(row.job.id)) {
        seenIds.add(row.job.id)
        combined.push(row)
      }
    }
    selected = combined
    freshCount = trimmedFresh.length
  }

  const candidates = selected.map(r => r.job)
  const autoTriageKey = `${profile?.fingerprint || ''}:${selected.map(r => `${r.job.id}@${r.currentJobFp}`).sort().join(',')}`
  return {
    candidates,
    needsReviewCandidates: candidates,
    freshCandidateCount: freshCount,
    manualCandidateCount: selected.length - freshCount,
    autoTriageKey,
    recallEngine: recallMode,
    recallRankById: Object.fromEntries(recallRankById),
  }
}

export function buildTriageResumeSnapshot(resumeText = '') {
  const clipped = String(resumeText || '').slice(0, RESUME_SNAPSHOT_MAX_CHARS)
  const resumeSegments = segmentTextForRubric(clipped, 'R')
  const snapshotHash = createHash('sha256')
    .update(resumeSegments.numberedText || '')
    .digest('hex')
    .slice(0, 12)
  return { clipped, resumeSegments, snapshotHash }
}

export function buildTriageSharedPayload(profile = {}, resumeText = '') {
  const { resumeSegments } = buildTriageResumeSnapshot(resumeText)
  // Keep location preferences strictly outside LLM role/JD evaluation so changing targetCities never invalidates role fit.
  const roleOnlyGoal = cleanStr(stripCityTokensFromRoleGoal(profile.goal || ''), 600)
  return {
    candidateGoal: roleOnlyGoal,
    ...(profile.jobCategories?.length ? { candidateJobCategories: jobCategoryContext(profile.jobCategories) } : {}),
    candidateKeywords: (profile.searchTerms || []).slice(0, 16),
    avoidHints: profile.avoidHints || [],
    ...(resumeSegments.numberedText ? { candidateResumeSegments: resumeSegments.numberedText } : {}),
    negativeFeedback: profile.feedbackSummary || [],
  }
}

export function estimateTriageBatchTokens({ jobs = [], profile = {}, resumeText = '', locale = 'zh', budget = null } = {}) {
  const readyJobs = Array.isArray(jobs) ? jobs.filter(j => j?.id && !isOpportunityJdIncomplete(j)) : []
  if (!readyJobs.length) {
    return {
      minTokens: 0,
      maxTokens: 0,
      estimatedInputTokens: 0,
      minOutputTokens: 0,
      maxOutputTokens: 0,
      sendableCount: 0,
      degradedCount: 0,
      fullJdCount: 0,
      excerptedJdCount: 0,
    }
  }
  const systemPrompt = buildRubricSystemPrompt(locale, uiLanguageDirective, Boolean(profile.jobCategories?.length))
  const sharedPayload = buildTriageSharedPayload(profile, resumeText)
  const plan = planTriageBatches({
    jobs: readyJobs,
    sharedPayload,
    systemPrompt,
    budget: budget || { contextWindow: 32_000, maxOutputTokens: 4096 },
    maxBatchSize: 4,
  })
  let totalInput = 0
  let totalMinOut = 0
  let totalMaxOut = 0
  let fullJdCount = 0
  let excerptedJdCount = 0
  let sendableCount = 0
  for (const batch of plan.batches) {
    totalInput += batch.estimatedInputTokens || 0
    totalMinOut += batch.entries.length * 90 + 40
    totalMaxOut += Math.min(batch.maxOutputTokens || 0, batch.entries.length * 220 + 80)
    sendableCount += batch.entries.length
    for (const entry of batch.entries) {
      if (entry.truncated) excerptedJdCount += 1
      else fullJdCount += 1
    }
  }
  const degradedCount = (plan.degradedEntries || []).length
  if (plan.batches.length === 0) {
    return {
      minTokens: 0,
      maxTokens: 0,
      estimatedInputTokens: 0,
      minOutputTokens: 0,
      maxOutputTokens: 0,
      sendableCount: 0,
      degradedCount,
      fullJdCount: 0,
      excerptedJdCount: 0,
    }
  }
  return {
    minTokens: Math.max(120, Math.round((totalInput + totalMinOut) / 50) * 50),
    maxTokens: Math.max(240, Math.round((totalInput + totalMaxOut) / 50) * 50),
    estimatedInputTokens: totalInput,
    minOutputTokens: totalMinOut,
    maxOutputTokens: totalMaxOut,
    sendableCount,
    degradedCount,
    fullJdCount,
    excerptedJdCount,
  }
}

/**
 * Context-aware D/E/L Rubric semantic job triage with J/R segment verification,
 * 2,200-char canonical resume snapshot, full-JD delivery (excerpted only on budget overflow),
 * model-outside preference enforcement, and DSH native token accounting across all physical calls.
 */
export async function triageBatchWithLlm({
  llm,
  config,
  jobs = [],
  profile,
  resumeText = '',
  resumeId = '',
  recallRankById = null,
  signal,
  locale = 'zh',
  modelBudget = null,
  metricsOut = null,
  maxBatchSize = 4,
  maxRunMs = 10 * 60_000,
  idleTimeoutMs = 120_000,
  timeoutMs = 240_000,
  onProgress = null,
} = {}) {
  const list = Array.isArray(jobs) ? jobs.filter(j => j?.id) : []
  if (!list.length) {
    if (metricsOut && typeof metricsOut === 'object') {
      Object.assign(metricsOut, {
        llmCalls: 0,
        physicalCalls: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        reasoningTokens: 0,
        reportedUncachedInputTokens: null,
        reportedCacheReadTokens: null,
        reportedCacheWriteTokens: null,
        reportedOutputTokens: null,
        reportedReasoningTokens: null,
        reportedTotalTokens: null,
        usageReported: false,
        usageComplete: false,
        durationMs: 0,
        totalJobs: 0,
        fullJdCount: 0,
        excerptedJdCount: 0,
        totalJdChars: 0,
        sentJdChars: 0,
        batches: [],
      })
    }
    return []
  }

  const startedAt = Date.now()
  const now = new Date().toISOString()
  const incompleteSet = new Set(list.filter(isOpportunityJdIncomplete).map(j => j.id))
  const eligibleJobs = list.filter(j => !incompleteSet.has(j.id))
  const heuristicBaseMap = new Map(list.map(job => [
    job.id,
    incompleteSet.has(job.id)
      ? buildMissingJdMatch(job, profile, locale, { hydrationFailed: job._jdHydrationFailed === true, now })
      : scoreOpportunityHeuristic(job, profile, locale),
  ]))
  const fallbackMap = new Map(heuristicBaseMap)
  if (!llm || !config?.model || !config?.sendToModel || eligibleJobs.length === 0) {
    if (metricsOut && typeof metricsOut === 'object') {
      Object.assign(metricsOut, {
        llmCalls: 0,
        physicalCalls: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        reasoningTokens: 0,
        reportedUncachedInputTokens: null,
        reportedCacheReadTokens: null,
        reportedCacheWriteTokens: null,
        reportedOutputTokens: null,
        reportedReasoningTokens: null,
        reportedTotalTokens: null,
        usageReported: false,
        usageComplete: false,
        durationMs: Date.now() - startedAt,
        totalJobs: list.length,
        fullJdCount: 0,
        excerptedJdCount: 0,
        missingJdJobs: incompleteSet.size,
        totalJdChars: 0,
        sentJdChars: 0,
        batches: [],
      })
    }
    if (eligibleJobs.length === 0 && list.length > 0) {
      onProgress?.({ completed: list.length, total: list.length })
    }
    return [...fallbackMap.values()]
  }

  const systemPrompt = buildRubricSystemPrompt(locale, uiLanguageDirective, Boolean(profile.jobCategories?.length))
  const { resumeSegments, snapshotHash } = buildTriageResumeSnapshot(resumeText)
  const hasResume = resumeSegments.segments.length > 0
  const sharedPayload = buildTriageSharedPayload(profile, resumeText)
  const fullSystemPrompt = buildTriageSystemPromptWithContext(systemPrompt, sharedPayload)
  const resolvedBudget = await resolveTriageModelBudget({ llm, config, signal, modelBudget })
  const highReasoning = Boolean(
    config?.reasoningEffort && /high|max|ultra|xhigh/i.test(String(config.reasoningEffort)),
  )
  const { batches, degradedEntries = [], budget } = planTriageBatches({
    jobs: eligibleJobs,
    sharedPayload,
    systemPrompt,
    budget: resolvedBudget,
    maxBatchSize,
    highReasoning,
  })

  const recallRanks = recallRankById instanceof Map
    ? recallRankById
    : new Map(
        Object.entries(recallRankById && typeof recallRankById === 'object' ? recallRankById : {}),
      )

  const entryByJobId = new Map()
  for (const batch of batches) {
    for (const entry of batch.entries) entryByJobId.set(entry.job.id, entry)
  }

  const aggMetrics = {
    llmCalls: 0,
    physicalCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    reasoningTokens: 0,
    reportedUncachedInputTokens: null,
    reportedCacheReadTokens: null,
    reportedCacheWriteTokens: null,
    reportedOutputTokens: null,
    reportedReasoningTokens: null,
    reportedTotalTokens: null,
    usageReported: false,
    usageComplete: false,
    budget,
    totalJobs: list.length,
    fullJdCount: [...entryByJobId.values()].filter(e => !e.truncated).length,
    excerptedJdCount: [...entryByJobId.values()].filter(e => e.truncated).length,
    missingJdJobs: incompleteSet.size,
    succeededBatches: 0,
    failedBatches: 0,
    degradedBatches: degradedEntries.length > 0 ? 1 : 0,
    failedJobs: 0,
    cancelledJobs: 0,
    degradedJobs: degradedEntries.length,
    ...(degradedEntries.length > 0 ? { degradedReason: 'context_window_exceeded' } : {}),
    lastError: '',
    totalJdChars: [...entryByJobId.values()].reduce((acc, e) => acc + e.totalChars, 0),
    sentJdChars: [...entryByJobId.values()].reduce((acc, e) => acc + e.sentChars, 0),
    batches: [],
  }
  const usageAccum = {
    anyBatchReported: false,
    allBatchesComplete: batches.length > 0,
    uncachedInputSum: 0,
    uncachedInputAnyKnown: false,
    cacheReadSum: 0,
    cacheReadAnyKnown: false,
    cacheWriteSum: 0,
    cacheWriteAnyKnown: false,
    outputSum: 0,
    outputAnyKnown: false,
    reasoningSum: 0,
    reasoningAnyKnown: false,
    totalSum: 0,
    totalAllKnown: true,
  }
  const recordBatchUsage = callMetrics => {
    const phys = Number.isFinite(callMetrics?.physicalCalls)
      ? callMetrics.physicalCalls
      : (Number.isFinite(callMetrics?.attempts) ? callMetrics.attempts : 1)
    aggMetrics.physicalCalls += Math.max(0, phys)
    const u = callMetrics?.usage
    if (!u || typeof u !== 'object') {
      usageAccum.allBatchesComplete = false
      usageAccum.totalAllKnown = false
      return
    }
    usageAccum.anyBatchReported = true
    if (!u.usageComplete) usageAccum.allBatchesComplete = false
    const inTok = Number.isFinite(u.uncachedInputTokens) ? u.uncachedInputTokens : (Number.isFinite(u.inputTokens) ? u.inputTokens : null)
    const outTok = Number.isFinite(u.reportedOutputTokens) ? u.reportedOutputTokens : (Number.isFinite(u.outputTokens) ? u.outputTokens : null)
    const totTok = Number.isFinite(u.reportedTotalTokens) ? u.reportedTotalTokens : (Number.isFinite(u.totalTokens) && u.usageComplete ? u.totalTokens : null)
    if (inTok !== null) {
      usageAccum.uncachedInputSum += inTok
      usageAccum.uncachedInputAnyKnown = true
      aggMetrics.inputTokens += inTok
    }
    if (outTok !== null) {
      usageAccum.outputSum += outTok
      usageAccum.outputAnyKnown = true
      aggMetrics.outputTokens += outTok
    }
    if (totTok !== null) {
      usageAccum.totalSum += totTok
      aggMetrics.totalTokens += totTok
    } else {
      usageAccum.totalAllKnown = false
    }
    if (Number.isFinite(u.cacheReadTokens)) {
      usageAccum.cacheReadSum += u.cacheReadTokens
      usageAccum.cacheReadAnyKnown = true
    }
    if (Number.isFinite(u.cacheWriteTokens)) {
      usageAccum.cacheWriteSum += u.cacheWriteTokens
      usageAccum.cacheWriteAnyKnown = true
    }
    if (Number.isFinite(u.reasoningTokens)) {
      usageAccum.reasoningSum += u.reasoningTokens
      usageAccum.reasoningAnyKnown = true
      aggMetrics.reasoningTokens += u.reasoningTokens
    }
  }

  for (const { job } of degradedEntries) {
    const base = fallbackMap.get(job.id)
    if (!base) continue
    const uncertaintyCode = 'context_window_exceeded'
    const uncertaintyReason = localizedUncertaintyReason(uncertaintyCode, locale)
    fallbackMap.set(job.id, {
      ...base,
      mode: 'heuristic',
      uncertain: true,
      uncertaintyCode,
      uncertaintyReason,
      caution: cleanTriageNarrative(uncertaintyReason, 110) || base.caution,
      degradedModel: String(config?.model || ''),
      updatedAt: now,
    })
  }
  const outsourceAvoid = (profile.avoidHints || []).find(isOutsourceAvoidHint)
  let completedCount = incompleteSet.size + degradedEntries.length
  onProgress?.({ completed: completedCount, total: list.length })

  const isSplittableBatchError = err => {
    if (!err || err.noOutput === true) return false
    if (['LLM_TIMEOUT', 'LLM_MAX_TOKENS', 'LLM_INCOMPLETE_STREAM'].includes(err.code)) return true
    const msg = String(err.message || err || '')
    return /(?:超时|截断|长度上限|提前结束|timeout|max-tokens)/iu.test(msg)
  }
  const makeSubBatch = entriesSlice => {
    const estIn = estimateTextTokens(fullSystemPrompt)
      + estimateTextTokens(JSON.stringify({ jobs: entriesSlice.map(e => e.item) }))
      + 140
    const safeWin = Math.floor((budget.contextWindow || 32_000) * 0.90)
    const roomOut = Math.max(512, safeWin - estIn)
    const minSubOutput = highReasoning ? 6400 : 1600
    const desiredOut = Math.min(budget.maxOutputTokens || 4096, Math.max(minSubOutput, 600 + entriesSlice.length * 850), 12_288)
    return {
      entries: entriesSlice,
      solo: entriesSlice.length === 1,
      estimatedInputTokens: estIn,
      maxOutputTokens: Math.max(512, Math.min(desiredOut, roomOut)),
    }
  }

  let consecutiveTimeouts = 0
  const batchQueue = batches.map(b => ({ ...b }))
  while (batchQueue.length > 0) {
    const batch = batchQueue.shift()
    if (signal?.aborted) {
      usageAccum.allBatchesComplete = false
      aggMetrics.cancelledJobs += batch.entries.length
      for (const rem of batchQueue) {
        aggMetrics.cancelledJobs += rem.entries.length
      }
      break
    }
    const remainingRunMs = maxRunMs - (Date.now() - startedAt)
    if (remainingRunMs <= 0) {
      aggMetrics.failedBatches += 1
      aggMetrics.failedJobs += batch.entries.length
      for (const rem of batchQueue) {
        aggMetrics.failedBatches += 1
        aggMetrics.failedJobs += rem.entries.length
      }
      batchQueue.length = 0
      if (!aggMetrics.lastError) aggMetrics.lastError = 'triage_run_timeout'
      break
    }
    const batchTimeoutMs = Math.min(timeoutMs, Math.max(1, remainingRunMs))
    const batchIdleTimeoutMs = Math.min(idleTimeoutMs, batchTimeoutMs)
    let callMetrics = null
    let splitRetried = false
    try {
      aggMetrics.llmCalls += 1
      const output = await modelJson(
        llm,
        config,
        fullSystemPrompt,
        {
          jobs: batch.entries.map(entry => entry.item),
        },
        signal,
        {
          timeoutMs: batchTimeoutMs,
          idleTimeoutMs: batchIdleTimeoutMs,
          maxTokens: batch.maxOutputTokens,
          preferLowEffort: true,
          onMetrics: m => { callMetrics = m },
        },
      )
      consecutiveTimeouts = 0
      recordBatchUsage(callMetrics)

      const rawItems = Array.isArray(output?.items) ? output.items : []
      const batchEntryById = new Map(batch.entries.map(entry => [entry.job.id, entry]))
      const seenCounts = new Map()
      for (const row of rawItems) {
        if (!row || typeof row !== 'object') continue
        const id = String(row.id || '').trim()
        if (!batchEntryById.has(id)) continue
        seenCounts.set(id, (seenCounts.get(id) || 0) + 1)
      }

      const updatedInBatch = new Set()
      for (const row of rawItems) {
        if (!row || typeof row !== 'object') continue
        const id = String(row.id || '').trim()
        const sentEntry = batchEntryById.get(id)
        if (!sentEntry) continue
        const base = heuristicBaseMap.get(id)
        if (!base) continue
        // Duplicate rows for the same ID within one batch cannot leave half-applied LLM results.
        if ((seenCounts.get(id) || 0) !== 1) {
          fallbackMap.set(id, base)
          continue
        }

        const sentJob = { title: sentEntry.item.title || '', jd: sentEntry.jobSegments?.text || '' }
        const validation = validateRubricItem(row, {
          jobId: id,
          jobSegments: sentEntry.jobSegments,
          resumeSegments,
          hasResume,
        })
        if (!validation.valid) {
          fallbackMap.set(id, {
            ...base,
            mode: 'heuristic',
            fallbackToHeuristic: true,
            uncertain: true,
            uncertaintyCode: validation.errorCode,
            uncertaintyReason: localizedUncertaintyReason(validation.errorCode, locale),
            updatedAt: now,
          })
          continue
        }

        const employment = verifyEmploymentEvidence(sentJob, row.employmentType, row.employmentQuote)
        const aiOutsourceExclude = Boolean(outsourceAvoid && employment.verified && employment.type === 'outsourced')

        // Preferences `P` remain strictly outside model Rubric: enforce explicit exclusions
        // and target-country bounds cleanly without baking reversible hiddenCompany state into cache.
        const explicitExclude = base.breakdown.find(factor => factor.explicitExclude === true)
        const mismatch = base.breakdown.find(factor => factor.outsideTargetCountry === true)
        const cappedTier = (explicitExclude || aiOutsourceExclude)
          ? 'skip'
          : (mismatch && (validation.tier === 'top' || validation.tier === 'good'))
            ? 'stretch'
            : validation.tier

        let uncertaintyCode = ''
        if (validation.downgradedResumeEvidence) uncertaintyCode = 'unverified_resume_evidence'
        else if (sentEntry?.truncated) uncertaintyCode = 'excerpted_jd'
        else if (row.uncertain === true || validation.L === 'unknown' || validation.E === 'unknown') uncertaintyCode = 'model_uncertain'

        const uncertain = Boolean(uncertaintyCode)
        const uncertaintyReason = uncertain ? localizedUncertaintyReason(uncertaintyCode, locale) : ''
        const resolvedTier = (uncertain && cappedTier === 'top') ? 'good' : cappedTier
        const rRank = recallRanks.has(id) ? Number(recallRanks.get(id)) : list.findIndex(j => j.id === id)
        const rubricObj = {
          version: RUBRIC_PROTOCOL_VERSION,
          categoryContext: jobCategoryContext(profile.jobCategories),
          D: validation.D,
          E: validation.E,
          L: validation.L,
          incomplete: validation.incomplete,
          jdTruncated: Boolean(sentEntry.truncated),
          jdEvidence: validation.jdEvidence,
          resumeEvidence: validation.resumeEvidence,
          ...(resumeId ? { resumeId } : {}),
          snapshotHash,
        }

        if (!explicitExclude && aiOutsourceExclude) {
          updatedInBatch.add(id)
          const overlay = buildLocalizedAiOutsourceOverlay(base, outsourceAvoid, employment.quote, locale, undefined, { llmMode: true })
          delete overlay.score
          fallbackMap.set(id, {
            opportunityId: id,
            ...overlay,
            protocolVersion: RUBRIC_PROTOCOL_VERSION,
            rubric: rubricObj,
            recallRank: rRank,
            primaryRoleFit: validation.primaryRoleFit,
            roleQuote: validation.roleQuote,
            ...(uncertain ? { uncertain: true, uncertaintyCode, uncertaintyReason } : {}),
            employment: { type: employment.type, quote: employment.quote },
            heuristicScore: base.score,
            fingerprint: profile.fingerprint,
            jobFingerprint: base.jobFingerprint,
            mode: 'llm',
            updatedAt: now,
          })
          continue
        }

        updatedInBatch.add(id)
        const reason = explicitExclude
          ? (base.reason || explicitExclude.detail)
          : (mismatch?.detail || cleanTriageNarrative(row.reason || '', 160) || base.reason)
        const rawAiCaution = cleanTriageNarrative(row.caution || '', 110)
        const caution = explicitExclude
          ? (base.caution || explicitExclude.detail)
          : (mismatch?.detail || rawAiCaution || (uncertain ? cleanTriageNarrative(uncertaintyReason, 110) : ''))

        fallbackMap.set(id, {
          opportunityId: id,
          protocolVersion: RUBRIC_PROTOCOL_VERSION,
          tier: resolvedTier,
          rubric: rubricObj,
          recallRank: rRank,
          reason,
          caution,
          breakdown: explicitExclude ? base.breakdown.filter(f => f.explicitExclude) : [],
          factSignals: extractFactSignals(base.breakdown),
          primaryRoleFit: validation.primaryRoleFit,
          roleQuote: validation.roleQuote,
          ...(uncertain ? { uncertain: true, ...(uncertaintyCode ? { uncertaintyCode } : {}), uncertaintyReason } : {}),
          ...(employment.verified ? { employment: { type: employment.type, quote: employment.quote } } : {}),
          heuristicScore: base.score,
          fingerprint: profile.fingerprint,
          jobFingerprint: base.jobFingerprint,
          mode: 'llm',
          updatedAt: now,
        })
      }
      const batchEmpty = updatedInBatch.size === 0 && batch.entries.length > 0
      if (batchEmpty) {
        aggMetrics.failedBatches += 1
        aggMetrics.failedJobs += batch.entries.length
        if (!aggMetrics.lastError) aggMetrics.lastError = 'empty_llm_items'
      } else {
        aggMetrics.succeededBatches += 1
        const missed = batch.entries.filter(e => !updatedInBatch.has(e.job.id)).length
        if (missed > 0) aggMetrics.failedJobs += missed
      }
      aggMetrics.batches.push({
        size: batch.entries.length,
        solo: batch.solo,
        truncatedCount: batch.entries.filter(e => e.truncated).length,
        estimatedInputTokens: batch.estimatedInputTokens,
        maxOutputTokens: batch.maxOutputTokens,
        durationMs: callMetrics?.durationMs ?? 0,
        physicalCalls: callMetrics?.physicalCalls ?? 1,
        usage: callMetrics?.usage ?? null,
        ...(batchEmpty ? { failed: true, error: 'empty_llm_items' } : {}),
      })
    } catch (err) {
      if (callMetrics) recordBatchUsage(callMetrics)
      else usageAccum.allBatchesComplete = false
      const wasAborted = Boolean(signal?.aborted)
      if (!wasAborted && err?.code === 'LLM_TIMEOUT') consecutiveTimeouts += 1
      else consecutiveTimeouts = 0
      const circuitOpen = !wasAborted && (
        (consecutiveTimeouts >= 2 && aggMetrics.succeededBatches === 0)
        || consecutiveTimeouts >= 3
      )
      if (!wasAborted && !circuitOpen && batch.entries.length > 1 && isSplittableBatchError(err)) {
        splitRetried = true
        aggMetrics.lastError = cleanStr(String(err?.message || err || 'llm_error'), 240)
        aggMetrics.batches.push({
          size: batch.entries.length,
          solo: batch.solo,
          truncatedCount: batch.entries.filter(e => e.truncated).length,
          estimatedInputTokens: batch.estimatedInputTokens,
          maxOutputTokens: batch.maxOutputTokens,
          durationMs: callMetrics?.durationMs ?? 0,
          physicalCalls: callMetrics?.physicalCalls ?? 1,
          usage: callMetrics?.usage ?? null,
          splitRetried: true,
          error: aggMetrics.lastError,
        })
        const mid = Math.ceil(batch.entries.length / 2)
        const left = makeSubBatch(batch.entries.slice(0, mid))
        const right = makeSubBatch(batch.entries.slice(mid))
        batchQueue.unshift(left, right)
        continue
      }
      if (wasAborted) {
        aggMetrics.cancelledJobs += batch.entries.length
        for (const rem of batchQueue) {
          aggMetrics.cancelledJobs += rem.entries.length
        }
      } else {
        aggMetrics.failedBatches += 1
        aggMetrics.failedJobs += batch.entries.length
      }
      aggMetrics.lastError = cleanStr(String(err?.message || err || 'llm_error'), 240)
      aggMetrics.batches.push({
        size: batch.entries.length,
        solo: batch.solo,
        truncatedCount: batch.entries.filter(e => e.truncated).length,
        estimatedInputTokens: batch.estimatedInputTokens,
        maxOutputTokens: batch.maxOutputTokens,
        durationMs: callMetrics?.durationMs ?? 0,
        physicalCalls: callMetrics?.physicalCalls ?? 1,
        usage: callMetrics?.usage ?? null,
        ...(wasAborted ? { cancelled: true } : { failed: true }),
        error: aggMetrics.lastError,
      })
      if (wasAborted) break
      if (circuitOpen) {
        for (const rem of batchQueue) {
          aggMetrics.failedBatches += 1
          aggMetrics.failedJobs += rem.entries.length
        }
        batchQueue.length = 0
        break
      }
    } finally {
      if (!splitRetried) {
        completedCount += batch.entries.length
        onProgress?.({ completed: Math.min(list.length, completedCount), total: list.length })
      }
    }
  }

  aggMetrics.usageReported = usageAccum.anyBatchReported
  aggMetrics.usageComplete = usageAccum.anyBatchReported && usageAccum.allBatchesComplete && usageAccum.totalAllKnown
  aggMetrics.reportedUncachedInputTokens = usageAccum.anyBatchReported && usageAccum.uncachedInputAnyKnown ? usageAccum.uncachedInputSum : null
  aggMetrics.reportedCacheReadTokens = usageAccum.anyBatchReported && usageAccum.cacheReadAnyKnown ? usageAccum.cacheReadSum : null
  aggMetrics.reportedCacheWriteTokens = usageAccum.anyBatchReported && usageAccum.cacheWriteAnyKnown ? usageAccum.cacheWriteSum : null
  aggMetrics.reportedOutputTokens = usageAccum.anyBatchReported && usageAccum.outputAnyKnown ? usageAccum.outputSum : null
  aggMetrics.reportedReasoningTokens = usageAccum.anyBatchReported && usageAccum.reasoningAnyKnown ? usageAccum.reasoningSum : null
  aggMetrics.reportedTotalTokens = aggMetrics.usageComplete ? usageAccum.totalSum : null

  aggMetrics.durationMs = Date.now() - startedAt
  if (metricsOut && typeof metricsOut === 'object') {
    Object.assign(metricsOut, aggMetrics)
  }

  return [...fallbackMap.values()]
}
