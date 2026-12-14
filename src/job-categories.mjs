// View-only taxonomy. These tags never enter search intent, prompts or scores.
export const JOB_CATEGORIES = Object.freeze([
  { id: 'engineering', zh: '研发', en: 'Engineering' },
  { id: 'product', zh: '产品', en: 'Product' },
  { id: 'design', zh: '设计', en: 'Design' },
  { id: 'data', zh: '数据与研究', en: 'Data & Research' },
  { id: 'sales', zh: '销售与解决方案', en: 'Sales & Solutions' },
  { id: 'marketing', zh: '市场与运营', en: 'Marketing & Operations' },
  { id: 'corporate', zh: '综合与其他', en: 'Corporate & Other' },
].map(category => Object.freeze(category)))

// Native ATS categories are profession metadata; departments and JD keywords
// are deliberately excluded. Keep the vocabulary short and occupation-specific.
const NATIVE_NAMES = {
  engineering: ['研发', '研发类', '技术', '技术类', '技术研发', '测试', '测试类', '质量', 'engineering', 'technology', 'r&d', '软件研发'],
  product: ['产品', '产品类', 'product', '产品策划'],
  design: ['设计', '设计类', '美术', '美术类', '技术美术', 'design', 'art'],
  data: ['数据', '数据类', '商业分析类', '数据分析', '研究', 'data', 'research'],
  sales: ['销售', '销售类', '销售/bd类', '商务', '解决方案', 'sales', 'solutions'],
  marketing: ['运营', '运营类', '市场', '市场类', '市场营销类', '内容类', 'marketing', 'operations', 'content'],
  corporate: ['职能', '职能类', '综合类', '其他', '游戏类', '教研教学类', '金融类', '客户体验', '客服与客户支持类', 'corporate', 'other'],
}
const OCCUPATIONS = {
  engineering: ['工程师', '研发', '后端开发', '前端开发', '软件开发', '测试开发', '全栈开发', '架构师', '算法', '运维', '程序员', '技术美术', 'engineer', 'developer', 'architect', 'devops', 'sre', 'sdet'],
  product: ['产品经理', '产品专家', '产品助理', '产品负责人', '产品总监', '产品策划', '游戏策划', 'product manager', 'product owner', 'head of product', 'product director'],
  design: ['设计师', '交互设计', '视觉设计', '技术美术', 'designer', 'technical artist'],
  data: ['数据分析', '商业分析', '经营分析', '数据科学', '研究员', '研究专家', 'data analyst', 'business analyst', 'data scientist', 'researcher', 'research scientist'],
  sales: ['销售经理', '销售工程师', '销售专家', '销售代表', '政企销售', '商务经理', '业务开发', '商务拓展', '商务合作', '客户经理', '解决方案', '售前', 'sales engineer', 'sales manager', 'sales representative', 'sales specialist', 'account executive', 'account manager', 'business development', 'solutions', 'solution architect'],
  marketing: ['运营', '市场经理', '市场开发', '市场营销', '品牌营销', '营销经理', '公关', '编辑', '内容创作', '文案', 'marketing', 'operations', 'editor', 'copywriter', 'content creator'],
  corporate: ['人力资源', '财务', '会计', '法务', '行政', '招聘经理', '采购', '物流经理', '供应链经理', '仓储经理', '教研', '教师', '教学', '客服', '客户支持', 'human resources', 'accountant', 'legal counsel', 'recruiter', 'customer support', 'customer service', 'procurement', 'teacher'],
}

export function containsOccupation(text, name) {
  let start = text.indexOf(name)
  while (start !== -1) {
    if (!/^[a-z]/.test(name) || (!/[a-z]/.test(text[start - 1] || '') && !/[a-z]/.test(text[start + name.length] || ''))) return true
    start = text.indexOf(name, start + 1)
  }
  return false
}

export function jobCategoryTags(job = {}) {
  const title = String(job.title || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ')
  const native = String(job.sourceJobCategory || '').normalize('NFKC').toLowerCase().split(/\s*[>/|、]\s*/)
  return JOB_CATEGORIES.filter(category =>
    NATIVE_NAMES[category.id].some(name => native.includes(name))
    || OCCUPATIONS[category.id].some(name => containsOccupation(title, name)),
  ).map(category => category.id)
}

/** Counts come from the pre-category scope, so other chips remain selectable. */
export function selectJobCategoryView(jobs = [], selected = [], { showUnknown = false } = {}) {
  const selection = new Set(selected.filter(id => JOB_CATEGORIES.some(category => category.id === id)))
  const counts = Object.fromEntries(JOB_CATEGORIES.map(category => [category.id, 0]))
  const tagged = []
  const unknownJobs = []
  for (const job of jobs) {
    const tags = jobCategoryTags(job)
    if (!tags.length) { unknownJobs.push(job); continue }
    for (const id of tags) counts[id]++
    if (!selection.size || tags.some(id => selection.has(id))) tagged.push(job)
  }
  const available = JOB_CATEGORIES.filter(category => counts[category.id] > 0)
  // If nothing can be tagged, keep the existing list usable rather than hiding it all.
  const foldUnknown = available.length > 0 || selection.size > 0
  const jobsInView = foldUnknown ? tagged : (selection.size ? [] : jobs)
  return {
    counts, available, showChips: available.length > 1 || selection.size > 0,
    jobs: jobsInView, unknownJobs: foldUnknown ? unknownJobs : [],
    // Triage uses exactly the expanded view, never hidden/other-category jobs.
    triageJobs: showUnknown && foldUnknown ? [...jobsInView, ...unknownJobs] : jobsInView,
    narrowed: selection.size > 0 || (foldUnknown && unknownJobs.length > 0 && !showUnknown),
  }
}
