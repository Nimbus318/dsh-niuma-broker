import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { buildCuaCollectPrompt, CUA_PLATFORMS, MIN_CUA_DSH_LABEL, MIN_CUA_DSH_VERSION } from './cua-prompt.mjs'
import { sanitizeListedSalary } from './opportunities.mjs'

export { buildCuaCollectPrompt, CUA_PLATFORMS, MIN_CUA_DSH_LABEL, MIN_CUA_DSH_VERSION }
export const CUA_SUPPORTED_PLATFORMS = new Set(['darwin', 'win32'])

const CUA_PLUGIN_PACKAGES = new Set([
  '@deepseek-ai/dsh-cua-bundle',
  '@deepseek-ai/dsh-cua-mcp',
  '@deepseek-ai/dsh-cua',
  '@deepseek-ai/dsh-cua-macos',
  '@deepseek-ai/dsh-cua-windows',
])

const KNOWN_SOURCE_HOSTS = [
  { re: /(?:^|\.)zhipin\.com$/iu, label: 'BOSS直聘' },
  { re: /(?:^|\.)nowcoder\.com$/iu, label: '牛客' },
  { re: /(?:^|\.)maimai\.cn$/iu, label: '脉脉' },
  { re: /(?:^|\.)lagou\.com$/iu, label: '拉勾' },
  { re: /(?:^|\.)liepin\.com$/iu, label: '猎聘' },
  { re: /(?:^|\.)linkedin\.com$/iu, label: 'LinkedIn' },
]

export function inferSourceSiteFromUrl(rawUrl, fallback = '') {
  const cleanFallback = typeof fallback === 'string' ? fallback.trim().slice(0, 60) : ''
  if (cleanFallback) return cleanFallback
  try {
    const parsed = URL.parse(String(rawUrl || '').trim())
    if (!parsed?.hostname) return ''
    const matched = KNOWN_SOURCE_HOSTS.find(item => item.re.test(parsed.hostname))
    if (matched) return matched.label
    return parsed.hostname.replace(/^www\./iu, '').slice(0, 60)
  } catch {
    return ''
  }
}

function parseSemver(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u.exec(String(version || '').trim())
  if (!match) return null
  const pre = match[4]?.split('.') ?? []
  if ([match[1], match[2], match[3], ...pre].some(part => /^0\d+$/u.test(part))) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: pre.map(part => (/^\d+$/u.test(part) ? Number(part) : part)),
  }
}

export function compareSemver(a, b) {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return null
  for (const key of ['major', 'minor', 'patch']) {
    if (pa[key] !== pb[key]) return pa[key] - pb[key]
  }
  if (!pa.pre.length && !pb.pre.length) return 0
  if (!pa.pre.length) return 1
  if (!pb.pre.length) return -1
  const len = Math.max(pa.pre.length, pb.pre.length)
  for (let i = 0; i < len; i += 1) {
    if (i >= pa.pre.length) return -1
    if (i >= pb.pre.length) return 1
    const left = pa.pre[i]
    const right = pb.pre[i]
    if (left === right) continue
    if (typeof left === 'number' && typeof right === 'number') return left - right
    if (typeof left === 'number') return -1
    if (typeof right === 'number') return 1
    return left < right ? -1 : 1
  }
  return 0
}

function validVersion(version) {
  return typeof version === 'string' && parseSemver(version) ? version.trim() : ''
}

function isHostPackage(name) {
  if (name === '@deepseek-ai/dsh') return true
  // CUA helpers such as dsh-cua-animations are not providers or host version sources.
  return typeof name === 'string' && name.startsWith('@deepseek-ai/dsh-')
    && !CUA_PLUGIN_PACKAGES.has(name) && !name.startsWith('@deepseek-ai/dsh-cua-')
}

export async function detectCuaCapability({ ctx = null, optionalService = null, platform = process.platform } = {}) {
  const resolveSvc = key => {
    if (typeof optionalService === 'function') return optionalService(key)
    try {
      return typeof ctx?.get === 'function' ? (ctx.get(key) ?? null) : (ctx?.[key] ?? null)
    } catch {
      return null
    }
  }
  const platformSupported = CUA_SUPPORTED_PLATFORMS.has(platform)
  const computerUse = resolveSvc('computerUse')
  const providerName = typeof computerUse?.providerName === 'string' ? computerUse.providerName.trim() : ''

  const { runtimeVersion, installAnchor, dir } = ctx?.profileContext ?? {}
  let dshVersion = validVersion(runtimeVersion)
  let cuaBundlePresent = false
  let diagnostic = ''

  if (!dshVersion && typeof installAnchor === 'string' && installAnchor) {
    try {
      const pkg = JSON.parse(await readFile(installAnchor, 'utf8'))
      if (isHostPackage(pkg?.name)) dshVersion = validVersion(pkg.version)
    } catch {
      // Older installations may not expose a readable package manifest.
    }
  }

  const inventory = resolveSvc('pluginInventory')
  if (typeof inventory?.list === 'function') {
    try {
      const snap = await Promise.race([
        Promise.resolve(inventory.list()),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 600)),
      ])
      const entries = Array.isArray(snap?.entries) ? snap.entries : []
      let fallbackVersion = ''
      for (const entry of entries) {
        const name = entry?.moduleName
        if (CUA_PLUGIN_PACKAGES.has(name)) {
          cuaBundlePresent = true
          if (entry?.diagnostic && !diagnostic) diagnostic = String(entry.diagnostic).slice(0, 240)
        } else if (!dshVersion && isHostPackage(name)) {
          if (name === '@deepseek-ai/dsh-base' || name === '@deepseek-ai/dsh') dshVersion = validVersion(entry.meta?.version)
          else fallbackVersion ||= validVersion(entry.meta?.version)
        }
      }
      dshVersion ||= fallbackVersion
    } catch {
      // Ignore slow/unavailable inventory lookup; fall back to runtime metadata or profile package.json.
    }
  }

  dshVersion ||= validVersion(resolveSvc('runtimeInfo')?.version)

  if (!dshVersion && dir) {
    try {
      const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
      const bundles = Array.isArray(pkg?.dsh?.profile?.bundles) ? pkg.dsh.profile.bundles : []
      if (bundles.some(b => CUA_PLUGIN_PACKAGES.has(String(b || '')))) cuaBundlePresent = true
      const depVer = pkg?.dependencies?.['@deepseek-ai/dsh-subagent-codex']
      dshVersion = validVersion(pkg?.dependencies?.['@deepseek-ai/dsh-base'])
        || validVersion(pkg?.dependencies?.['@deepseek-ai/dsh'])
        || validVersion(depVer)
    } catch {}
  }

  const versionCmp = dshVersion ? compareSemver(dshVersion, MIN_CUA_DSH_VERSION) : null
  let status = 'unknown'
  if (!platformSupported) status = 'unsupported_platform'
  else if (providerName) status = 'ready'
  else if (versionCmp !== null && versionCmp < 0) status = 'upgrade_required'
  else if (cuaBundlePresent || computerUse || (versionCmp !== null && versionCmp >= 0)) status = 'disabled'

  return {
    status,
    platform,
    platformSupported,
    providerName,
    dshVersion,
    minDshVersion: MIN_CUA_DSH_VERSION,
    minDshLabel: MIN_CUA_DSH_LABEL,
    cuaBundlePresent,
    ...(diagnostic ? { diagnostic } : {}),
  }
}

export function buildResumeOnboardingSkillPrompt({ locale = 'zh' } = {}) {
  if (String(locale || '').toLowerCase().startsWith('en')) {
    return [
      'Help the user create or import their first resume in Niuma Broker using verified facts only:',
      '1. If the user attached/dropped a resume file (PDF/Word/image/Markdown) or pasted resume text: read it via your native file/document/vision tools, extract EVERY factual detail faithfully (ZERO fabricated metrics, employers, dates, or skills), organize into clean Markdown (`# Name`, contact line, `## Summary`, `## Experience`, `## Projects`, `## Education`, `## Skills`), and call `career_broker_save_resume_draft`.',
      '2. If the user wants to draft from scratch: ask 2-3 short focused rounds (target role, core projects & verifiable outcomes, education/skills). Never invent metrics. Once gathered, format clean Markdown and call `career_broker_save_resume_draft`.',
      '3. After calling `career_broker_save_resume_draft`, keep your chat reply under 120 words and ask the user to preview the formatted A4 draft in the Niuma Broker workbench and click approve.',
    ].join('\n')
  }
  return [
    '帮助用户在牛马经纪人工作台建立或导入第一份简历（严禁编造任何经历、数值、日期或头衔）：',
    '1. 若用户在对话中拖入/上传了现有简历文件（PDF / Word / 图片 / Markdown）或粘贴了原文：用原生文件读取/文档/视觉能力完整读取内容，忠实整理为结构化 Markdown（`# 姓名`、联系方式行、`## 个人简介`、`## 工作经历`、`## 项目经历`、`## 教育背景`、`## 技能`），然后调用 `career_broker_save_resume_draft` 保存为待确认初稿。',
    '2. 若用户希望从零起草：分 2～3 轮简短提问收集「目标岗位」「核心项目/工作成果（只写可核实事实）」「教育背景与核心技能」，收集齐后整理为结构化 Markdown 并调用 `career_broker_save_resume_draft`。',
    '3. 调用完工具后，左侧回复控制在 150 字以内，提示用户在牛马经纪人工作台查看 A4 排版效果并点击确认采纳。',
  ].join('\n')
}

export function registerBrokerDshTools({
  ctx,
  optionalService,
  exclusive,
  stageOpportunities,
  addOpportunities = null,
  registerAtsBoard,
  setPatrolCadence = null,
  store,
  ensureManualAuthorized,
  publish,
  inspector = null,
}) {
  const disposers = []
  const toolsSvc = optionalService?.('tools')
  if (typeof toolsSvc?.register === 'function') {
    const makeStringOutput = (projector = null) => ({
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
      ...(typeof projector === 'function' ? { presentationMeta: projector } : {}),
    })

    const importTool = {
      name: 'career_broker_import_opportunity',
      description: 'Stage 1..10 curated job opportunities found via active browsing or an open recruitment tab into Niuma Broker Pending Import drawer for user review (may be called in batches; never overwrites without confirmation).',
      parameters: {
        type: 'object',
        properties: {
          jobs: {
            type: 'array',
            maxItems: 10,
            description: 'Up to 10 curated job postings with full details (call again in another batch if more).',
            items: {
              type: 'object',
              properties: {
                company: { type: 'string', description: 'Company name' },
                title: { type: 'string', description: 'Role title' },
                location: { type: 'string', description: 'City or remote' },
                url: { type: 'string', description: 'Canonical https:// posting URL if visible' },
                jd: { type: 'string', description: 'Full visible job description text' },
                sourceSite: { type: 'string', description: 'Source platform name (always pass when known, e.g. 牛客, BOSS直聘, 脉脉, 猎聘, LinkedIn, 官网)' },
                listedSalary: { type: 'string', description: 'Public salary range visibly displayed on the job page (e.g. "30-50K·15薪" or "$180k-$220k"); leave empty if unlisted, NEVER guess' },
                salary: { type: 'string', description: 'Optional alias for listedSalary (single-line visible public salary range, max 80 chars, never guessed)' },
              },
              required: ['company', 'title'],
            },
          },
          company: { type: 'string', description: 'Single job shortcut: company name (when jobs[] is omitted)' },
          title: { type: 'string', description: 'Single job shortcut: role title (when jobs[] is omitted)' },
          location: { type: 'string', description: 'Single job shortcut: location' },
          url: { type: 'string', description: 'Single job shortcut: https:// URL' },
          jd: { type: 'string', description: 'Single job shortcut: JD body' },
          sourceSite: { type: 'string', description: 'Single job shortcut: source platform name (always pass when known, e.g. 牛客, BOSS直聘, 脉脉, 猎聘, LinkedIn, 官网)' },
          listedSalary: { type: 'string', description: 'Single job shortcut: public salary range visibly displayed on the job page (leave empty if unlisted, NEVER guess)' },
          salary: { type: 'string', description: 'Single job shortcut: optional alias for listedSalary' },
        },
      },
      output: makeStringOutput((args, value) => {
        const m = /已暂存\s+(\d+)\s+个岗位/u.exec(String(value || ''))
        const fallback = Array.isArray(args?.jobs) ? args.jobs.length : (args?.company || args?.title ? 1 : 0)
        return {
          niumaWorkbench: true,
          intent: 'jobs',
          action: 'staged-jobs',
          count: m ? Number(m[1]) : fallback,
        }
      }),
      execute: async (rawArgs = {}) => exclusive(async () => {
        const rawItems = Array.isArray(rawArgs?.jobs)
          ? rawArgs.jobs
          : (rawArgs?.company || rawArgs?.title ? [rawArgs] : [])
        const items = rawItems.map(item => {
          if (!item || typeof item !== 'object') return item
          const listedSalary = sanitizeListedSalary(item.listedSalary) || sanitizeListedSalary(item.salary)
          const clean = { ...item }
          delete clean.salary
          if (listedSalary) clean.listedSalary = listedSalary
          else delete clean.listedSalary
          return clean
        })
        const stageFn = typeof stageOpportunities === 'function'
          ? stageOpportunities
          : (typeof addOpportunities === 'function' ? addOpportunities : null)
        if (typeof stageFn !== 'function') {
          throw new Error('当前环境未启用岗位暂存回调。')
        }
        const res = await stageFn(items, { captureMode: 'dsh-agent' })
        const count = Number(res?.count ?? (Array.isArray(res?.staged) ? res.staged.length : items.length))
        if (count > 0) inspector?.bump?.('jobs')
        const capturedSalaries = items.map(it => it?.listedSalary).filter(Boolean)
        const salarySummary = count > 0 && capturedSalaries.length > 0
          ? `（含平台标示薪资：${capturedSalaries.slice(0, 3).join('、')}${capturedSalaries.length > 3 ? ' 等' : ''}）`
          : ''
        return `已暂存 ${count} 个岗位到牛马经纪人「待确认」抽屉（含完整字段与来源标记）${salarySummary}，请前往牛马经纪人「岗位机会」页核对后点击入库。`
      }),
    }

    const workWinTool = {
      name: 'career_broker_record_work_win',
      description: 'Record ONE verifiable personal work fact as a private Pending work-win card ONLY when the user explicitly asks to log/remember it (e.g. "记一笔", "记录成果", "record this work win"). Separate personal action/metrics from team credit, include origin pointer when available, keep private (`shareable: false`) until user approves, and NEVER call passively or for brainstorms.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Concise factual achievement title (8-30 chars)' },
          text: { type: 'string', description: 'Factual description of what YOU delivered/resolved (first-person or neutral resume style, separating personal work from team credit)' },
          role: { type: 'string', description: 'Your explicit ownership role if stated' },
          impact: { type: 'string', description: 'Verified outcome or quantified metric if any' },
          sourceRef: { type: 'string', description: 'Optional verifiable origin pointer (PR/doc/ticket/session reference, max 240 chars)' },
          reasonTag: { type: 'string', enum: ['impact', 'gap', 'milestone', 'ownership'], description: 'Optional reason tag' },
          reasonText: { type: 'string', description: 'Optional 1-sentence reason why this belongs on the resume' },
        },
        required: ['title', 'text'],
      },
      output: makeStringOutput((args, value) => ({
        niumaWorkbench: true,
        intent: 'resume',
        action: 'work-win',
        title: String(args?.title || '').slice(0, 80),
        count: String(value || '').includes('待审区') ? 1 : 0,
      })),
      execute: async (rawArgs = {}) => exclusive(async () => {
        const title = String(rawArgs?.title || '').trim().slice(0, 180)
        const text = String(rawArgs?.text || '').trim().slice(0, 6000)
        const sourceRef = typeof rawArgs?.sourceRef === 'string' && rawArgs.sourceRef.trim()
          ? rawArgs.sourceRef.trim().slice(0, 240)
          : ''
        if (!title || !text) throw new Error('记录工作成果需要非空的标题和事实描述。')
        await ensureManualAuthorized?.('dsh-agent')
        const eventId = `win-${randomUUID()}`
        const ev = {
          id: eventId,
          sourceId: 'manual',
          projectId: 'dsh-agent',
          kind: 'work-evidence',
          occurredAt: new Date().toISOString(),
          ...(sourceRef ? { sourceRef } : {}),
          evidence: [{
            title,
            text,
            ...(typeof rawArgs?.role === 'string' && rawArgs.role.trim() ? { role: rawArgs.role.trim().slice(0, 1200) } : {}),
            ...(typeof rawArgs?.impact === 'string' && rawArgs.impact.trim() ? { impact: rawArgs.impact.trim().slice(0, 2000) } : {}),
            ...(typeof rawArgs?.reasonTag === 'string' && ['impact', 'gap', 'milestone', 'ownership'].includes(rawArgs.reasonTag) ? { reasonTag: rawArgs.reasonTag } : {}),
            ...(typeof rawArgs?.reasonText === 'string' && rawArgs.reasonText.trim() ? { reasonText: rawArgs.reasonText.trim().slice(0, 240) } : {}),
          }],
        }
        const saved = await store.ingestEvents([ev], { explicitManual: true })
        if (saved.accepted) {
          publish?.('evidence.proposed', { eventId, count: saved.evidence.length })
          inspector?.bump?.('resume')
        }
        return `已将工作成果「${title}」放入牛马经纪人待审区（默认仅本地可见，经你确认「写入简历」后才会用于简历生成）。`
      }),
    }

    const registerBoardTool = {
      name: 'career_broker_register_ats_board',
      description: 'Hand over a supported hosted ATS recruitment URL (e.g. *.jobs.feishu.cn, job-boards.greenhouse.io, jobs.ashbyhq.com, jobs.lever.co, app.mokahr.com) discovered during browsing so Niuma Broker switches to fast native API sync, filters matching full JDs into Pending Import, and returns nextAction ("stop" or "continue_cua"). Call this immediately before clicking through postings on hosted ATS portals.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Observed https:// recruitment portal URL (e.g. https://infinigence.jobs.feishu.cn/infinigence)' },
          company: { type: 'string', description: 'Optional company name for matching and display' },
          keywords: { type: 'array', items: { type: 'string' }, description: 'Optional search keywords for this one-off hunt (overrides saved profile terms when provided)' },
          hiringScope: { type: 'string', enum: ['campus', 'experienced', 'both'], description: 'Optional hiring track override for this hunt' },
          limit: { type: 'integer', description: 'Optional maximum number of roles to stage (1–10)' },
          subscribe: { type: 'boolean', description: 'Optional boolean to subscribe this board for patrol updates' },
        },
        required: ['url'],
      },
      output: makeStringOutput((_args, value) => {
        const m = /(?:已将\s+(\d+)\s+个岗位写入|staged\s+(\d+)\s+roles)/iu.exec(String(value || ''))
        const count = m ? Number(m[1] || m[2] || 0) : 0
        return {
          niumaWorkbench: true,
          intent: 'jobs',
          action: count > 0 ? 'staged-jobs' : 'ats-board',
          count,
        }
      }),
      execute: async (rawArgs = {}) => {
        if (typeof registerAtsBoard !== 'function') {
          return 'nextAction: continue_cua — 当前环境未启用原生招聘板移交，请继续使用 CUA 读取页面岗位。'
        }
        const res = await registerAtsBoard({
          url: rawArgs?.url,
          company: rawArgs?.company,
          keywords: Array.isArray(rawArgs?.keywords) ? rawArgs.keywords : undefined,
          hiringScope: typeof rawArgs?.hiringScope === 'string' ? rawArgs.hiringScope : '',
          limit: rawArgs?.limit,
          subscribe: rawArgs?.subscribe === true,
        })
        if (Number(res?.stagedCount || 0) > 0) inspector?.bump?.('jobs')
        return `${res?.message || ''}${res?.nextAction ? ` [nextAction=${res.nextAction}]` : ''}`.trim()
      },
    }

    const saveResumeDraftTool = {
      name: 'career_broker_save_resume_draft',
      description: 'Save an extracted resume (from a dropped PDF/Word/image/Markdown file or pasted text) or a conversationally drafted Markdown resume into Niuma Broker Right Sidebar as a pending draft for human review and approval. Never invents facts or overwrites existing approved resumes.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short resume title (e.g. "基础简历" or target role; max 180 chars)' },
          markdown: { type: 'string', description: 'Complete, cleanly structured Markdown resume text based strictly on verified user facts' },
        },
        required: ['markdown'],
      },
      presentCall: () => ({
        card: 'generic',
        kind: 'edit',
        title: '推送简历初稿到工作台',
      }),
      output: makeStringOutput((args, value) => {
        try {
          const parsed = JSON.parse(String(value || '{}'))
          return {
            niumaWorkbench: true,
            intent: 'resume',
            action: 'resume-draft',
            resumeId: parsed.resumeId || '',
            title: parsed.title || String(args?.title || '').slice(0, 80),
            count: parsed.resumeId ? 1 : 0,
          }
        } catch {
          return {
            niumaWorkbench: true,
            intent: 'resume',
            action: 'resume-draft',
            title: String(args?.title || '').slice(0, 80),
            count: 0,
          }
        }
      }),
      execute: async (rawArgs = {}) => exclusive(async () => {
        const markdown = String(rawArgs?.markdown || '').trim().slice(0, 100_000)
        if (markdown.length < 20) {
          throw new Error('保存简历初稿需要至少 20 个字符的 Markdown 正文，请先补充或提取完整简历内容。')
        }
        const title = String(rawArgs?.title || '').trim().slice(0, 180) || '基础简历'
        const entry = await store.importResume({ title, text: markdown })
        publish?.('resume.proposed', { id: entry.id, title: entry.title })
        if (typeof inspector?.selectResumeInView === 'function') inspector.selectResumeInView(entry.id)
        else inspector?.bump?.('resume')
        return JSON.stringify({
          resumeId: entry.id,
          title: entry.title,
          status: entry.status,
          message: `已将简历初稿「${entry.title}」推送到牛马经纪人工作台（待确认），请提示用户在工作台预览排版并点击确认采纳。`,
        })
      }),
    }

    const patrolCadenceTool = {
      name: 'career_broker_set_patrol_cadence',
      description: 'Update ONLY Niuma Broker background board-patrol cadence (`intervalMinutes`, 60..10080 minutes, e.g. 60=1h, 120=2h, 300=5h, 360=6h, 720=12h, 1440=1d, 10080=7d) when the user explicitly asks to change patrol frequency. Does NOT touch sendToModel or authorized sources.',
      parameters: {
        type: 'object',
        properties: {
          intervalMinutes: {
            type: 'integer',
            minimum: 60,
            maximum: 10080,
            description: 'Patrol interval in minutes (integer 60..10080, e.g. 60, 120, 300, 360, 720, 1440, 10080)',
          },
        },
        required: ['intervalMinutes'],
      },
      output: makeStringOutput((args, value) => ({
        niumaWorkbench: true,
        intent: 'jobs',
        action: 'patrol-cadence',
        intervalMinutes: Number(args?.intervalMinutes) || 0,
        ok: !String(value || '').includes('不支持'),
      })),
      execute: async (rawArgs = {}) => {
        if (typeof setPatrolCadence !== 'function') {
          return '当前环境不支持直接调整定时巡检频次。'
        }
        const minutes = Number(rawArgs?.intervalMinutes)
        if (!Number.isInteger(minutes) || minutes < 60 || minutes > 10080) {
          throw new Error('巡检间隔（分钟）须为 60 至 10080 之间的整数（例如 60、360、1440）。')
        }
        const res = await setPatrolCadence(minutes)
        return res?.message || `已将官网定时巡检频次调整为每 ${minutes} 分钟一次。`
      },
    }

    for (const tool of [importTool, workWinTool, registerBoardTool, saveResumeDraftTool, patrolCadenceTool]) {
      try {
        const off = toolsSvc.register(tool)
        if (typeof off === 'function') disposers.push(off)
        else if (typeof off?.dispose === 'function') disposers.push(() => off.dispose())
      } catch {}
    }
  }

  const skillsSvc = optionalService?.('skills')
  if (typeof skillsSvc?.registerProvider === 'function') {
    const candidate = {
      name: 'niuma-collect-jobs',
      description: 'Proactively hunt matching job postings on recruitment platforms or company career sites via DSH Computer Use, handing off supported hosted ATS portals (*.jobs.feishu.cn, Greenhouse, Ashby, Lever, Moka) via career_broker_register_ats_board for instant zero-CUA sync.',
      whenToUse: 'Use when the user asks DSH to find/search matching jobs on recruitment sites OR extract jobs from an open job/listing tab into Niuma Broker.',
      invocation: { modelInvocable: true, userInvocable: false },
      source: 'bundled',
      provider: 'niuma-broker',
      rank: 600,
      locator: 'niuma-collect-jobs',
    }
    const resumeSkillCandidate = {
      name: 'niuma-build-resume',
      description: 'Extract an uploaded/dropped resume file (PDF, Word, image, or Markdown) or conversationally draft a first resume from verified user facts and save it into Niuma Broker via career_broker_save_resume_draft.',
      whenToUse: 'Use when the user drops/attaches a resume file, pastes a resume to import into Niuma Broker, or asks to chat a few rounds to draft their first resume.',
      invocation: { modelInvocable: true, userInvocable: false },
      source: 'bundled',
      provider: 'niuma-broker',
      rank: 600,
      locator: 'niuma-build-resume',
    }
    try {
      const offSkill = skillsSvc.registerProvider(() => ({
        name: 'niuma-broker',
        list: async () => [candidate, resumeSkillCandidate],
        get: async (requested) => {
          if (requested?.name === candidate.name) {
            return { ...candidate, content: buildCuaCollectPrompt({ locale: 'zh', mode: 'hunt' }) }
          }
          if (requested?.name === resumeSkillCandidate.name) {
            return { ...resumeSkillCandidate, content: buildResumeOnboardingSkillPrompt({ locale: 'zh' }) }
          }
          return undefined
        },
      }))
      if (typeof offSkill === 'function') disposers.push(offSkill)
      else if (typeof offSkill?.dispose === 'function') disposers.push(() => offSkill.dispose())
    } catch {}
  }

  return () => {
    for (const off of disposers.splice(0)) {
      try { off() } catch {}
    }
  }
}

export function createStagingSeed({ company, title, location = '', url = '' }) {
  const href = String(url || '').trim()
  const seed = href || `${String(company || '').toLowerCase()}\0${String(title || '').toLowerCase()}\0${String(location || '').toLowerCase()}`
  return createHash('sha256').update(seed).digest('hex').slice(0, 24)
}
