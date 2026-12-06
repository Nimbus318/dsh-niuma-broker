import test from 'node:test'
import assert from 'node:assert/strict'
import { annotateJd, buildDiligencePrompt, buildStudyPrompt, buildUserJdSignals, mergeJdRiskItems, normalizeJobIntelOutput } from '../src/jd-highlight.mjs'
import { normalizeDomain, resolveCompanyDomain } from '../src/company-domains.mjs'

test('JD highlighter matches resume/evidence/search terms cleanly with strict ASCII boundaries and translates JD black-talk', () => {
  const jd = [
    '岗位职责：',
    '1. 负责公司大模型与 Agent 平台的 Kubernetes 和 GPU 算力调度系统，通过 email 与 Google 团队同步进展。',
    '2. 从 0 到 1 搭建高可用推理网关，需要极强的抗压能力强与扁平化管理心态。',
    '任职要求：',
    '- 熟悉 Rust、Go 与多区域异地双活架构，具备高并发系统经验。',
  ].join('\n')

  const signals = buildUserJdSignals({
    resumes: [{ status: 'approved', text: '# 林予安\n精通 Kubernetes、GPU 算力调度、Go 与 Agent 平台架构。' }],
    evidence: [{ status: 'approved', title: '千卡级 GPU 调度', text: '主导千卡集群调度与高并发推理网关。' }],
    config: { goal: '上海或远程 AI 基础设施方向', searchTerms: ['AI', '大模型'] },
    job: { company: 'MiniMax', title: 'AI 基础设施工程师', location: '上海', provider: 'feishu', jd },
    tailoredGaps: '简历暂缺「多区域异地双活」与 Rust 经验。',
  })

  const res = annotateJd(jd, signals)
  const matchedTerms = res.summary.matched.map(m => m.term.toLowerCase())
  const riskTerms = res.summary.risks.map(r => r.term)
  const gapTerms = res.summary.gaps.map(g => g.term)

  assert.ok(matchedTerms.includes('kubernetes'))
  assert.ok(matchedTerms.includes('gpu'))
  assert.ok(matchedTerms.includes('go'))
  // Static boilerplate rules no longer fire unsolicited risks before AI deep-read
  assert.equal(riskTerms.length, 0)
  assert.ok(gapTerms.includes('多区域异地双活'))

  // Ensure ASCII boundary check prevents "AI" matching inside "email" and "Go" inside "Google"
  const allHighlightedTexts = res.blocks.flatMap(b =>
    b.type === 'list' ? b.items.flat() : (b.segments || []),
  ).filter(s => s.kind).map(s => s.text.toLowerCase())
  assert.ok(!allHighlightedTexts.includes('ai'))
  const allPlain = res.blocks.flatMap(b =>
    b.type === 'list' ? b.items.flat() : (b.segments || []),
  ).filter(s => !s.kind).map(s => s.text).join(' ')
  assert.match(allPlain, /email/)
  assert.match(allPlain, /Google/)
})

test('buildDiligencePrompt prepares DSH-native web diligence briefs without search-engine links or static boilerplate', async () => {
  const { readFile } = await import('node:fs/promises')
  const jdHighlightSrc = await readFile(new URL('../src/jd-highlight.mjs', import.meta.url), 'utf8')
  const jobDetailSrc = (await Promise.all([
    readFile(new URL('../client/JobDetailSheet.jsx', import.meta.url), 'utf8'),
    readFile(new URL('../client/JobJdWorkbench.jsx', import.meta.url), 'utf8'),
  ])).join('\n')

  assert.doesNotMatch(jdHighlightSrc, /google\.com\/search|bing\.com\/search/)
  assert.doesNotMatch(jobDetailSrc, /google\.com\/search|bing\.com\/search/)

  const prompt = buildDiligencePrompt({
    job: { company: 'MiniMax', title: 'AI Infra Tech Lead', location: '上海', url: 'https://jobs.example.com/minimax-infra' },
    diligence: ['核实推理集群近半年人员变化', '确认 On-Call 轮值频率'],
    risks: [{ term: '抗压能力强' }],
    matched: [{ term: 'Kubernetes' }],
  })
  assert.match(prompt, /MiniMax/)
  assert.match(prompt, /核实推理集群近半年人员变化/)
  assert.match(prompt, /抗压能力强/)
  assert.match(prompt, /Kubernetes/)
})

test('JD highlighter renders AI-curated lookupTerms with bonus metadata and resolves cross-industry domains', () => {
  const jd = [
    '岗位职责：',
    '- 负责基于 Kubernetes 与 SGLang 的大模型推理集群建设。',
    '加分项：',
    '- 有 FP8 量化或 RDMA 网络调优经验优先。',
  ].join('\n')
  const signals = buildUserJdSignals({
    resumes: [{ status: 'approved', text: '# 林予安\n熟悉 Kubernetes 与 Go。' }],
    config: { searchTerms: ['大模型'] },
    job: { company: '宇树科技', title: 'AI 基础设施工程师', jd, intel: { lookupTerms: ['SGLang', 'FP8'] } },
  })
  const res = annotateJd(jd, signals)
  const learnTerms = res.summary.learn
  assert.ok(learnTerms.some(l => l.term === 'SGLang'))
  const fp8 = learnTerms.find(l => l.term === 'FP8')
  assert.ok(fp8 && fp8.isBonus === true)
  const studyPrompt = buildStudyPrompt({ job: { company: '宇树科技', title: 'AI 基础设施工程师' }, term: 'FP8', isBonus: true, matched: res.summary.matched })
  assert.match(studyPrompt, /FP8/)
  assert.match(studyPrompt, /加分项/)

  assert.equal(resolveCompanyDomain({ company: '宇树科技' }), 'unitree.com')
  assert.equal(resolveCompanyDomain({ company: '理想汽车' }), 'lixiang.com')
  assert.equal(resolveCompanyDomain({ domain: 'https://www.databricks.com/company/careers' }), 'databricks.com')
  assert.equal(normalizeDomain('localhost'), '')
})

test('JD highlighter annotates AI intel.riskNotes directly onto JD spans so locate-in-JD always finds real marks', () => {
  const jd = [
    '岗位职责：',
    '- 负责大模型开发机平台的架构设计与核心研发。',
    '- 推进 GPU 共享及碎片治理，建立线上故障应急处置机制。',
  ].join('\n')
  const signals = buildUserJdSignals({
    resumes: [{ status: 'approved', text: '# 林予安\n熟悉 GPU 配额评估。' }],
    job: {
      company: '字节跳动',
      title: 'AI Infra',
      jd,
      intel: {
        riskNotes: [
          { term: '架构设计与核心研发', meaning: '需要亲自写系统', question: '前三个月交付哪些模块？' },
          { term: 'GPU 共享及碎片治理', meaning: '偏底层资源治理', question: '目前上线到什么程度？' },
          { term: '应急处置机制', meaning: '可能含 On-Call', question: '夜间值班频率？' },
        ],
      },
    },
  })
  const res = annotateJd(jd, signals)
  const riskTerms = res.summary.risks.map(r => r.term)
  assert.ok(riskTerms.includes('架构设计与核心研发'))
  assert.ok(riskTerms.includes('GPU 共享及碎片治理'))
  assert.ok(riskTerms.includes('应急处置机制'))
  const allSegs = res.blocks.flatMap(b => b.type === 'list' ? b.items.flat() : (b.segments ?? []))
  assert.ok(allSegs.some(s => s?.kind === 'risk' && s.text === 'GPU 共享及碎片治理'))
})

test('mergeJdRiskItems reflects AI-detected context risks cleanly without noisy static boilerplate false positives', () => {
  const jd = '岗位要求：\n1. 良好的学习和自我驱动能力，具备良好的跨团队沟通协作能力。\n2. 负责多业务线协同落地与稳定性治理。'
  // Before AI runs: polite boilerplate like "自我驱动" must NOT flash as a false-positive risk
  const preSignals = buildUserJdSignals({
    resumes: [],
    job: { company: '阿里云', title: 'AI 平台研发', jd },
  })
  const preAnnotated = annotateJd(jd, preSignals)
  assert.equal(preAnnotated.summary.risks.length, 0)
  assert.equal(mergeJdRiskItems([], preAnnotated.summary.risks).length, 0)

  // After AI deep-read detects real structural risk: binds cleanly onto JD span and appears in riskItems
  const aiRisks = [
    { term: '多业务线协同落地', meaning: '可能存在多方需求拉扯与优先级冲突', question: '团队如何排优先级？' },
  ]
  const signals = buildUserJdSignals({
    resumes: [],
    job: { company: '阿里云', title: 'AI 平台研发', jd, intel: { riskNotes: aiRisks } },
  })
  const annotated = annotateJd(jd, signals)
  const merged = mergeJdRiskItems(aiRisks, annotated.summary.risks)
  assert.equal(merged.length, 1)
  assert.equal(merged[0].term, '多业务线协同落地')
  assert.equal(merged[0].locateTerm, '多业务线协同落地')
})

test('JD highlighter emits zero static learn guesses before AI runs, binds AI lookupTerms & insight quotes onto JD spans, and deduplicates verdict', () => {
  const jd = [
    '岗位职责：',
    '- 基于 Kubernetes、Docker、Linux 与微服务架构搭建大模型推理服务。',
    '- 调优 Go 网关，优化 KV-Cache 内存与 RDMA 通信延迟，涉及 Triton 算子融合。',
    '任职要求：',
    '- 熟悉 SQL、Python、H800 GPU 集群及夜间变更值班。',
  ].join('\n')

  // Before AI job-intel runs: NO hardcoded static learn guesses
  const preSignals = buildUserJdSignals({
    resumes: [{ status: 'approved', text: '# 候选人\n精通 K8s 容器编排、Golang 与 KV Cache 调度。' }],
    job: { company: '测试厂', title: 'AI Infra', jd },
  })
  const preAnnotated = annotateJd(jd, preSignals)
  assert.deepEqual(preAnnotated.summary.learn, [])

  // normalizeJobIntelOutput validates lookupTerms against JD text, strips hallucinations, and deduplicates verdict
  const normalized = normalizeJobIntelOutput(
    {
      roleRealism: '偏底层推理底座与显存调度研发。',
      verdict: '擅长高并发调度，核心匹配分布式经验。',
      insights: [
        { kind: 'edge', basis: 'stated', quote: 'KV-Cache 内存', reading: '直接对应你的显存优化经验。' },
        { kind: 'gap', basis: 'inferred', quote: '不存在的引用语', reading: '多半需承担低频夜间变更值守。' },
      ],
      lookupTerms: ['Triton 算子融合', 'Triton 算子融合', '不存在于JD的虚构词'],
    },
    { jdText: jd, alreadyShownReason: '擅长高并发调度，核心匹配分布式经验。' },
  )
  assert.equal(normalized.verdict, '')
  assert.equal(normalized.insights[0].quote, 'KV-Cache 内存')
  assert.equal(normalized.insights[1].quote, '')
  assert.deepEqual(normalized.lookupTerms, ['Triton 算子融合'])

  // Verified lookupTerms & insight quotes bind directly onto annotated JD marks
  const postSignals = buildUserJdSignals({
    resumes: [{ status: 'approved', text: '# 候选人\n熟悉 K8s。' }],
    job: { company: '测试厂', title: 'AI Infra', jd, intel: normalized },
  })
  const postAnnotated = annotateJd(jd, postSignals)
  assert.deepEqual(postAnnotated.summary.learn.map(l => l.term), ['Triton 算子融合'])
  const allSegs = postAnnotated.blocks.flatMap(b => b.type === 'list' ? b.items.flat() : (b.segments ?? []))
  assert.ok(allSegs.some(s => s?.kind && s.text.includes('KV-Cache 内存')))
  assert.ok(allSegs.some(s => s?.kind === 'learn' && s.text === 'Triton 算子融合'))
})

test('normalizeJobIntelOutput preserves >=33-char exact JD spans and downgrades unverified conjunction-split quotes to inferred', () => {
  const longSpan = '负责大模型分布式训练架构及千卡集群弹性调度核心研发工作'
  assert.ok(longSpan.length < 33)
  const exactLong = '负责千卡集群异构算力调度引擎及跨机通信性能优化的核心架构研发与稳定性治理落地'
  assert.ok(exactLong.length >= 33)
  const jd = [
    '岗位职责：',
    `- ${exactLong}。`,
    '- 熟悉 RDMA 网络协议与容器调度。',
  ].join('\n')

  const res = normalizeJobIntelOutput(
    {
      roleRealism: '偏底层大规模异构集群与通信架构研发。',
      insights: [
        { kind: 'scope', basis: 'stated', quote: exactLong, reading: '核心围绕千卡集群调度与跨机通信性能。' },
        { kind: 'gap', basis: 'stated', quote: 'RDMA和必须凌晨值班', reading: '需要长期承担高频夜间值班。' },
      ],
      lookupTerms: [exactLong],
    },
    { jdText: jd },
  )
  assert.equal(res.insights[0].quote, exactLong)
  assert.equal(res.insights[0].basis, 'stated')
  assert.equal(res.insights[1].quote, '', 'must not anchor hallucinated requirement via conjunction splitting')
  assert.equal(res.insights[1].basis, 'inferred', 'unverified quote must downgrade stated to inferred')
  assert.deepEqual(res.lookupTerms, [exactLong])
})

test('JD highlighter works dynamically across Finance, Legal, Medical & Supply Chain without CURATED_TERMS', async () => {
  const { readFile } = await import('node:fs/promises')
  const jdHighlightSrc = await readFile(new URL('../src/jd-highlight.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(jdHighlightSrc, /CURATED_TERMS/)

  const nonTechJd = [
    '任职要求：',
    '1. 持有 CPA 证书，精通 IFRS 国际准则、合并报表与税务筹划，熟练使用 SAP 系统；',
    '2. 熟悉合同审核、知识产权合规及制造行业 IATF16949、S&OP 流程；',
    '3. 有医疗院感防控或护士执业资格背景者加分。',
  ].join('\n')

  const signals = buildUserJdSignals({
    resumes: [{ status: 'approved', text: '# 李四\n8年财务主管，持有 CPA，精通 IFRS、合并报表与 SAP。' }],
    evidence: [{ status: 'approved', title: '跨国税务筹划', text: '主导海外子公司税务筹划与合同审核。' }],
    config: { goal: '上海 合规财务与知识产权', searchTerms: ['S&OP'] },
    job: { company: 'MedGroup', title: '合规财务专家', jd: nonTechJd },
    tailoredGaps: '简历暂缺「IATF16949」与 院感防控 经验。',
  })

  const annotated = annotateJd(nonTechJd, signals)
  const matched = annotated.summary.matched.map(m => m.term)
  const focused = annotated.summary.focused.map(m => m.term)
  const gaps = annotated.summary.gaps.map(m => m.term)

  for (const term of ['CPA', 'IFRS', 'SAP', '合并报表', '税务筹划', '合同审核']) {
    assert.ok(matched.includes(term), `expected matched "${term}", got ${matched}`)
  }
  for (const term of ['S&OP', '知识产权']) {
    assert.ok(focused.includes(term), `expected focused "${term}", got ${focused}`)
  }
  for (const term of ['IATF16949', '院感防控']) {
    assert.ok(gaps.includes(term), `expected gap "${term}", got ${gaps}`)
  }

  // Codex R1 P1 regressions:
  // 1) Explicit gap statements & mismatched license types never turn into false-positive matched skills
  const negRes = annotateJd('任职要求：\n1. 精通合同审核，持有医师执业资格证书。', buildUserJdSignals({
    resumes: [{ status: 'approved', text: '# 候选人\n缺少合同审核经验。持有护士执业资格证书。' }],
    job: { company: 'Clinic', title: '法务/合规', jd: '任职要求：\n1. 精通合同审核，持有医师执业资格证书。' },
  }))
  assert.deepEqual(negRes.summary.matched, [], 'negated experience & mismatched license must produce 0 matches')

  // 2) Lowercase English domain terms match while sentence-initial In/At/As stay out
  const lcSignals = buildUserJdSignals({
    resumes: [{ status: 'approved', text: 'Performed phlebotomy, venipuncture and triage daily. Used python, kubernetes, rust and docker.\nIn closing, At times, As needed.' }],
    job: { company: 'Lab', title: 'Clinical Ops', jd: 'Requirements:\n- Phlebotomy, Venipuncture, and Triage required.\n- Python, Kubernetes, Rust and Docker helpful.\n- In addition, At scale, As required.' },
  })
  const lcMatched = annotateJd('Requirements:\n- Phlebotomy, Venipuncture, and Triage required.\n- Python, Kubernetes, Rust and Docker helpful.\n- In addition, At scale, As required.', lcSignals).summary.matched.map(m => m.term.toLowerCase())
  for (const t of ['phlebotomy', 'venipuncture', 'triage', 'python', 'kubernetes', 'rust', 'docker']) {
    assert.ok(lcMatched.includes(t), `lowercase term "${t}" should match`)
  }
  for (const sw of ['in', 'at', 'as']) {
    assert.equal(lcMatched.includes(sw), false, `preposition "${sw}" must never match`)
  }

  // 3) Explicit user searchTerms / location preferences are never filtered by ASCII_STOPWORDS
  const prefJd = 'Location: Remote or Hybrid. Teams: Sales, English, Finance.'
  const prefFocused = annotateJd(prefJd, buildUserJdSignals({
    config: { goal: 'Remote or Hybrid', searchTerms: ['Sales', 'English', 'Finance'] },
    job: { company: 'Global', title: 'Sales Ops', jd: prefJd },
  })).summary.focused.map(f => f.term)
  for (const pref of ['Remote', 'Hybrid', 'Sales', 'English', 'Finance']) {
    assert.ok(prefFocused.includes(pref), `explicit user preference "${pref}" must highlight`)
  }

  // 4) Long Chinese compound clauses split on 的 and extract inner exact skills cleanly
  const compoundJd = '要求具备分布式系统、容量规划和可观测性经验。'
  const compoundMatched = annotateJd(compoundJd, buildUserJdSignals({
    resumes: [{ status: 'approved', text: '负责分布式系统的容量规划与生产环境可观测性建设。' }],
    job: { company: 'Cloud', title: 'SRE', jd: compoundJd },
  })).summary.matched.map(m => m.term)
  for (const c of ['分布式系统', '容量规划', '可观测性']) {
    assert.ok(compoundMatched.includes(c), `compound clause term "${c}" should match`)
  }

  // Grok R1 P1 regressions:
  // 1) Hyphenated cliché words & sentence-initial filler words never match; genuine acronyms (IFRS, SAP) still match
  const clicheJd = 'Cross-functional, Go-to-market, Real-time, Looking, We, IFRS, SAP'
  const clicheMatched = annotateJd(clicheJd, buildUserJdSignals({
    resumes: [{ status: 'approved', text: clicheJd }],
    job: { company: 'FinCorp', title: 'Finance Lead', jd: clicheJd },
  })).summary.matched.map(m => m.term)
  assert.deepEqual(clicheMatched.sort(), ['IFRS', 'SAP'], 'hyphenated cliches & Looking/We must not match')

  // 2) No arbitrary 4-char head/tail slicing (e.g. "国际财务报告准则" must not match "国际财务团队")
  const sliceJd = '要求加入国际财务团队，参与筹划方案评审。'
  const sliceRes = annotateJd(sliceJd, buildUserJdSignals({
    resumes: [{ status: 'approved', text: '熟悉国际财务报告准则、税务筹划方案。' }],
    job: { company: 'FinCorp', title: 'Accounting', jd: sliceJd },
  }))
  assert.deepEqual(sliceRes.summary.matched, [], 'no 4-char substring false matches on distinct multi-char terms')

  // 3) Role/system nouns like 经理/系统 stay attached so "财务经理/财务系统/报销系统" never degrade into generic "财务/报销"
  const roleJd = '公司财务状况稳定，财务报销及时。'
  const roleRes = annotateJd(roleJd, buildUserJdSignals({
    resumes: [{ status: 'approved', text: '曾任财务经理，主导财务系统与报销系统建设。' }],
    job: { company: 'RetailCo', title: 'Ops', jd: roleJd },
  }))
  assert.deepEqual(roleRes.summary.matched, [], 'stripped role/system suffixes must not cause false 2-char matches')

  // Round 2 P1 regressions (Codex + Grok):
  // A) Unacquired license ("尚未取得...") & email address ("julia@acme.com") never turn into false resume matches
  const credRes = annotateJd('持有医师执业资格证书。要求熟悉 Julia。', buildUserJdSignals({
    resumes: [{ status: 'approved', text: '联系人：julia@acme.com\n尚未取得医师执业资格证书。' }],
    job: { company: 'Clinic', title: 'Doctor', jd: '持有医师执业资格证书。要求熟悉 Julia。' },
    tailoredGaps: '尚未取得「医师执业资格」。',
  }))
  assert.deepEqual(credRes.summary.matched, [], '尚未取得 credential & email prefix must not match')
  assert.ok(credRes.summary.gaps.some(g => g.term === '医师执业资格'), '医师执业资格 remains in gaps')

  // B) Comma-joined negative list vs sentence period / "without" / "lack ... but ..." contrast
  assert.deepEqual(
    annotateJd('Python, Phlebotomy and Triage required.', buildUserJdSignals({
      resumes: [{ status: 'approved', text: 'No experience with python, phlebotomy or triage.' }],
      job: { jd: 'Python, Phlebotomy and Triage required.' },
    })).summary.matched,
    [],
    'comma-separated negative list must suppress all listed items',
  )
  assert.deepEqual(
    annotateJd('Python and Rust required.', buildUserJdSignals({
      resumes: [{ status: 'approved', text: 'I use Python daily. No experience with Rust.' }],
      job: { jd: 'Python and Rust required.' },
    })).summary.matched.map(m => m.term),
    ['Python'],
    'period cleanly terminates prior positive clause before No experience with ...',
  )
  assert.deepEqual(
    annotateJd('Kubernetes and Docker required.', buildUserJdSignals({
      resumes: [{ status: 'approved', text: 'Kubernetes without prior Docker experience in production.' }],
      job: { jd: 'Kubernetes and Docker required.' },
    })).summary.matched.map(m => m.term),
    ['Kubernetes'],
    'Kubernetes before without stays matched while Docker after without is suppressed',
  )
  assert.deepEqual(
    annotateJd('Python required for this role.', buildUserJdSignals({
      resumes: [{ status: 'approved', text: 'Python skills lack documentation but are strong.' }],
      job: { jd: 'Python required for this role.' },
    })).summary.matched.map(m => m.term),
    ['Python'],
    'clause before lack stays matched',
  )

  // C) Rejected location in goal ("Hybrid only, no Remote work.") never highlights Remote
  const locFocused = annotateJd('Location: Remote or Hybrid.', buildUserJdSignals({
    config: { goal: 'Hybrid only, no Remote work.' },
    job: { jd: 'Location: Remote or Hybrid.' },
  })).summary.focused.map(f => f.term)
  assert.deepEqual(locFocused, ['Hybrid'], 'negated Remote must not focus')

  // D) 2-letter TitleCase tools (Qt, Rx, Go) match cleanly
  const twoCharMatched = annotateJd('Experience with Qt and Go required.', buildUserJdSignals({
    resumes: [{ status: 'approved', text: 'Built desktop tools in Qt and services in Go.' }],
    job: { jd: 'Experience with Qt and Go required.' },
  })).summary.matched.map(m => m.term).sort()
  assert.deepEqual(twoCharMatched, ['Go', 'Qt'], '2-char TitleCase tools Qt and Go must match')

  // E) CJK word integrity & length >= 13 & no prefix/suffix over-stripping
  assert.deepEqual(
    annotateJd('负责地营销推广。', buildUserJdSignals({
      resumes: [{ status: 'approved', text: '擅长旅游目的地营销。' }],
      job: { jd: '负责地营销推广。' },
    })).summary.matched,
    [],
    '旅游目的地营销 must not split on 的 to match 地营销',
  )
  assert.deepEqual(
    annotateJd('要求精通大规模分布式数据库性能调优。', buildUserJdSignals({
      resumes: [{ status: 'approved', text: '擅长大规模分布式数据库性能调优。' }],
      job: { jd: '要求精通大规模分布式数据库性能调优。' },
    })).summary.matched.map(m => m.term),
    ['大规模分布式数据库性能调优'],
    '13-char exact CJK skill must match intact',
  )
  for (const [resumeLine, jdLine] of [
    ['熟悉财务的系统建设。', '公司财务状况稳定。'],
    ['推进报销的流程优化。', '财务报销及时。'],
    ['负责供应链管理工作。', '熟悉供应链上下游协同。'],
    ['主导客户关系管理。', '客户关系维护。'],
    ['负责生产环境安全。', '重视安全保障与合规。'],
    ['负责线上环境监控。', '需要监控告警能力。'],
    ['生产环境合规整改。', '熟悉合规要求。'],
  ]) {
    assert.deepEqual(
      annotateJd(jdLine, buildUserJdSignals({ resumes: [{ status: 'approved', text: resumeLine }], job: { jd: jdLine } })).summary.matched,
      [],
      `"${resumeLine}" must not falsely match "${jdLine}"`,
    )
  }
})
