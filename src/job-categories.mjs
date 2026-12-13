// Browser-safe, single-level taxonomy. IDs are persisted; labels are localized.
export const JOB_CATEGORIES = Object.freeze([
  { id: 'engineering', zh: '技术研发类', en: 'Engineering', scope: '软件、算法、架构、运维、安全、硬件研发' },
  { id: 'quality', zh: '测试与质量类', en: 'Testing & Quality', scope: '软件测试、测试开发、质量保障' },
  { id: 'product', zh: '产品类', en: 'Product', scope: '产品经理、产品助理、产品专家' },
  { id: 'data', zh: '数据与商业分析类', en: 'Data & Business Analysis', scope: '数据分析、商业分析、数据科学' },
  { id: 'operations', zh: '运营类', en: 'Operations', scope: '用户、产品、商家、平台运营' },
  { id: 'design', zh: '设计类', en: 'Design', scope: '视觉、交互、UX/UI、工业设计、技术美术' },
  { id: 'marketing', zh: '市场营销类', en: 'Marketing', scope: '品牌、广告、增长营销、公关' },
  { id: 'sales', zh: '销售与商务类', en: 'Sales & Business Development', scope: '销售、BD、渠道、客户经理' },
  { id: 'retail', zh: '零售与供应链类', en: 'Retail & Supply Chain', scope: '零售、物流、仓储、供应链' },
  { id: 'content', zh: '内容类', en: 'Content', scope: '编辑、内容创作；游戏策划归入其他' },
  { id: 'other', zh: '其他', en: 'Other', scope: '以上类别未覆盖的岗位，包括教研教学、金融、客服与客户支持，以及职能类（人力、行政、财务、法务、采购）、游戏类（游戏策划）；具体方向以用户目标和关键词为准，不代表不限' },
].map(category => Object.freeze(category)))

export function normalizeJobCategories(raw, { strict = false } = {}) {
  if (strict && (!Array.isArray(raw) || raw.length > JOB_CATEGORIES.length)) {
    throw new Error(`岗位类别必须为数组，最多选择 ${JOB_CATEGORIES.length} 个类别。`)
  }
  const values = Array.isArray(raw) ? raw : []
  if (strict && values.some(id => typeof id !== 'string' || !JOB_CATEGORIES.some(c => c.id === id))) {
    throw new Error('岗位类别设置无效。')
  }
  // Canonical order makes set-equivalent selections share cache keys.
  const migrated = strict ? values : values.map(id => id === 'corporate' ? 'other' : id)
  return JOB_CATEGORIES.filter(c => migrated.includes(c.id)).map(c => c.id)
}

export function jobCategoryLabels(raw, locale = 'zh') {
  const ids = normalizeJobCategories(raw)
  return JOB_CATEGORIES.filter(c => ids.includes(c.id)).map(c => locale === 'en' ? c.en : c.zh)
}

export function jobCategoryContext(raw) {
  const ids = normalizeJobCategories(raw)
  return JOB_CATEGORIES.filter(c => ids.includes(c.id)).map(c => ({ id: c.id, label: c.zh, scope: c.scope }))
}

// Explicit occupation names are a small, declarative taxonomy, not search
// keywords. AI Infra/Product/engineering keywords in a JD do not establish a
// profession. Unknown titles stay unknown; there is no catch-all Other guess.
const OCCUPATION_NAMES = Object.freeze({
  quality: ['测试开发', '测试工程师', '软件测试', '质量保障', '质量工程师', 'test engineer', 'qa engineer', 'quality assurance', 'sdet'],
  product: ['产品经理', '产品专家', '产品助理', '产品负责人', '产品总监', '产品策划', 'product manager', 'product owner', 'head of product', 'product director'],
  data: ['数据分析', '商业分析', '经营分析', '数据科学', 'data analyst', 'business analyst', 'data scientist'],
  operations: ['运营', 'operations manager', 'operations specialist'],
  design: ['设计师', '设计专家', '交互设计', '视觉设计', '技术美术', 'designer', 'technical artist'],
  marketing: ['市场营销', '市场经理', '品牌营销', '营销经理', '公关', 'marketing', 'public relations'],
  sales: ['销售', '商务经理', '商务拓展', '商务合作', '客户经理', 'sales', 'business development', 'account executive', 'account manager'],
  retail: ['供应链', '物流', '仓储', '零售', '采购', 'supply chain', 'logistics', 'retail', 'procurement'],
  content: ['编辑', '内容创作', '文案', 'editor', 'copywriter', 'content creator'],
  other: ['游戏策划', '游戏制作人', '教研', '教师', '教学', '金融', '财务', '会计', '法务', '行政', '人力资源', '招聘经理', '客服', '客户支持', 'customer support', 'customer service', 'game designer', 'game producer', 'teacher', 'accountant', 'human resources'],
  engineering: ['工程师', '后端开发', '前端开发', '研发', '开发工程师', '软件工程师', '算法工程师', '架构师', '运维工程师', '安全工程师', '硬件工程师', '程序员', 'software engineer', 'software developer', 'backend engineer', 'frontend engineer', 'full stack', 'data engineer', 'algorithm engineer', 'research engineer', 'machine learning engineer', 'architect', 'devops', 'sre'],
})

const SOURCE_CATEGORY_NAMES = Object.freeze({
  engineering: ['技术类', '技术', '研发', '研发类', 'engineering'],
  quality: ['测试', '测试类', '质量', 'testing', 'quality'],
  product: ['产品', '产品类', 'product'],
  data: ['数据类', '商业分析类', 'data'],
  operations: ['运营', '运营类', 'operations'],
  design: ['设计', '设计类', 'design'],
  marketing: ['市场', '市场营销类', 'marketing'],
  sales: ['销售', '销售/BD类', '销售类', 'sales'],
  retail: ['零售类', '物流&供应链', 'retail'],
  content: ['内容类', 'content'],
  other: ['职能', '职能类', '综合类', '游戏类', '教研教学类', '金融类', '客户体验', '客服与客户支持类', '其他', 'other'],
})

function containsOccupation(text, name) {
  let start = text.indexOf(name)
  while (start !== -1) {
    // English occupation names must be whole words (e.g. sales != Salesforce).
    if (!/^[a-z]/.test(name) || (!/[a-z]/.test(text[start - 1] || '') && !/[a-z]/.test(text[start + name.length] || ''))) return true
    start = text.indexOf(name, start + 1)
  }
  return false
}

export function resolveJobCategory(job) {
  const title = String(job?.title || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ')
  const named = Object.entries(OCCUPATION_NAMES).filter(([, names]) => names.some(name => containsOccupation(title, name)))
    .map(([id]) => id)
  // Technical product, test development and technical art are specific
  // occupations; "研发" in their team/title does not turn them into engineering.
  const specific = named.filter(id => id !== 'engineering')
  const ids = specific.length ? specific : named
  if (ids.length === 1) return { id: ids[0], basis: 'title' }
  if (ids.length > 1) return { id: null, basis: 'ambiguous' }
  // A recruiting category is distinct from a department/team (orgUnit).
  const sourceName = String(job?.sourceJobCategory || '').trim().toLowerCase()
  const source = JOB_CATEGORIES.find(c => [c.zh.toLowerCase(), c.en.toLowerCase(), ...(SOURCE_CATEGORY_NAMES[c.id] || []).map(n => n.toLowerCase())].includes(sourceName))
  return { id: source?.id || null, basis: source ? 'source' : 'unknown' }
}

export function classifyJobCategoryFit(job, rawCategories = []) {
  const categories = normalizeJobCategories(rawCategories)
  if (!categories.length) return 'unset'
  const occupation = resolveJobCategory(job)
  if (occupation.id) return categories.includes(occupation.id) ? 'match' : 'rejected'
  // Only unresolved occupations need semantic JD review. D is relative to its
  // original selected categories; it cannot be reused after a selection change.
  const match = job?.match
  const rubric = match?.rubric
  if (JSON.stringify(rubric?.categoryContext) !== JSON.stringify(jobCategoryContext(categories))) return 'pending'
  if (match?.zone !== 'rubric_v2' || match?.mode !== 'llm'
    || !Number.isInteger(rubric?.D) || rubric.D < 0 || rubric.D > 3
    || !Array.isArray(rubric.jdEvidence) || !rubric.jdEvidence.length) return 'pending'
  return rubric.D >= 2 ? 'match' : 'rejected'
}
