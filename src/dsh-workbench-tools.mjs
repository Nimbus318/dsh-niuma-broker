import { isShareableEvidence } from './host-provenance.mjs'

const MAX_JD_EXCERPT = 1200

function makeOutput(projector = null) {
  return {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
    ...(typeof projector === 'function' ? { presentationMeta: projector } : {}),
  }
}

function formatLineNumberedMarkdown(text, maxLines = 180) {
  const lines = String(text || '').split(/\r?\n/u)
  const limited = lines.slice(0, maxLines)
  const numbered = limited.map((line, idx) => `L${idx + 1}: ${line}`).join('\n')
  return lines.length > maxLines
    ? `${numbered}\n... (${lines.length - maxLines} more lines)`
    : numbered
}

/**
 * Registers the scoped, privacy-gated native DSH workbench tools on `ctx.tools`.
 */
export function registerWorkbenchDshTools({
  ctx,
  optionalService,
  getControl,
  isSendToModelAllowed,
  getGateEpoch,
  store,
  inspector,
  proposeProgress,
  getLocale = () => 'zh',
}) {
  const toolsSvc = optionalService?.('tools')
  if (typeof toolsSvc?.register !== 'function') return () => {}

  const currentLocale = () => String(getLocale?.() || 'zh')
  const assertModelAllowed = () => {
    const allowed = typeof isSendToModelAllowed === 'function'
      ? isSendToModelAllowed()
      : getControl?.()?.config?.sendToModel === true
    if (!allowed) {
      throw new Error(
        currentLocale().startsWith('en')
          ? 'Niuma Broker privacy gate is OFF (sendToModel=false). Refused to read jobs/resumes/evidence for the model; enable model sending in Niuma Broker -> Sources or compare locally in the sidebar.'
          : '牛马经纪人「模型发送开关」当前为关闭（sendToModel=false），已严格拒绝向模型读取岗位/简历/证据内容；可在牛马经纪人「来源与授权」开启，或直接在右侧栏做纯本地对照。',
      )
    }
  }
  const captureGate = () => {
    assertModelAllowed()
    return typeof getGateEpoch === 'function' ? Number(getGateEpoch() || 0) : 0
  }
  const assertGateUnchanged = startEpoch => {
    assertModelAllowed()
    if (typeof getGateEpoch === 'function' && Number(getGateEpoch() || 0) !== startEpoch) {
      throw new Error(
        currentLocale().startsWith('en')
          ? 'Niuma Broker privacy gate changed while reading context; aborted in-flight tool call.'
          : '读取上下文期间模型发送状态发生变更，已中止本次工具执行。',
      )
    }
  }

  const listFocusJobsTool = {
    name: 'career_broker_list_focus_jobs',
    description: 'Read-only ranked list of pinned, active-progress, and open Niuma Broker job postings (metadata only, up to 12). Use when the user asks which roles they are tracking or wants to pick roles to compare.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional keyword filter across company, title, or location' },
        limit: { type: 'integer', description: 'Max roles to return (1-12, default 8)' },
      },
    },
    output: makeOutput(),
    isConcurrencySafe: () => true,
    execute: async (args = {}) => {
      const gateEpoch = captureGate()
      const limit = Math.min(12, Math.max(1, Number(args?.limit) || 8))
      const uiCtx = inspector.getUiContext?.() || {}
      const { jobs } = await inspector.buildPickerData(args?.query || '', currentLocale())
      assertGateUnchanged(gateEpoch)
      const picked = jobs.slice(0, limit).map(j => ({
        id: j.id,
        company: j.company,
        title: j.title,
        location: j.location,
        stage: j.stageLabel,
        pinned: j.pinned,
        closed: j.closed,
        ...(j.comp?.jd ? { salaryHint: j.comp.jd } : {}),
      }))
      const activeJob = uiCtx.jobId ? picked.find(j => j.id === uiCtx.jobId) || jobs.find(j => j.id === uiCtx.jobId) || null : null
      return JSON.stringify({
        count: picked.length,
        sidebarContext: {
          activeTab: uiCtx.tab || 'jobs',
          activeResumeId: uiCtx.resumeId || '',
          activeJobId: uiCtx.jobId || '',
          activeJobTitle: activeJob ? `${activeJob.company ? `${activeJob.company} · ` : ''}${activeJob.title}` : '',
        },
        jobs: picked,
      })
    },
  }

  const compareJobsTool = {
    name: 'career_broker_compare_jobs',
    description: 'Push a curated 1..5 job comparison + verdict into Niuma Broker Right Sidebar workbench so the user visually inspects structured diffs and exact JD quotes. Call this whenever comparing/ranking specific jobs, and keep your chat reply concise (<= 200 chars of decisive judgment + trade-offs).',
    parameters: {
      type: 'object',
      properties: {
        jobIds: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 5,
          description: 'Exact 1..5 job IDs to compare side-by-side.',
        },
        criteria: { type: 'string', description: 'Crisp decision criteria (<= 20 Chinese chars / 40 chars, e.g. "技术方向 · 研发深度 · 值班成本")' },
        verdict: { type: 'string', description: 'Concise 1-2 sentence conclusion (<= 80 Chinese chars / 160 chars) across compared jobs' },
        watchouts: {
          type: 'array',
          items: { type: 'string' },
          description: 'Up to 3 concise missing items or diligence watchouts (<= 30 Chinese chars / 60 chars each)',
        },
        rows: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              jobId: { type: 'string' },
              fit: { type: 'string', description: 'Short tier/verdict label <= 12 chars (no 0-100 pseudo-scores)' },
              highlight: { type: 'string', description: 'Single concise match/upside (<= 40 Chinese chars / 80 chars)' },
              gap: { type: 'string', description: 'Single concise trade-off/gap (<= 40 Chinese chars / 80 chars)' },
              quote: { type: 'string', description: 'Short verbatim JD phrase <= 30 Chinese chars / 60 chars' },
            },
            required: ['jobId'],
          },
        },
      },
      required: ['jobIds'],
    },
    output: makeOutput((args, value) => {
      const clip = (v, n) => String(v || '').trim().slice(0, n)
      const criteria = clip(args?.criteria, 140)
      const verdict = clip(args?.verdict, 320)
      const watchouts = Array.isArray(args?.watchouts)
        ? args.watchouts.map(w => clip(w, 140)).filter(Boolean).slice(0, 4)
        : []
      const extraMeta = {
        ...(criteria ? { criteria } : {}),
        ...(verdict ? { verdict } : {}),
        ...(watchouts.length > 0 ? { watchouts } : {}),
      }
      try {
        const parsed = JSON.parse(String(value || '{}'))
        return {
          niumaWorkbench: true,
          intent: 'jobs',
          version: parsed.version,
          jobIds: parsed.jobIds,
          count: Array.isArray(parsed.jobIds) ? parsed.jobIds.length : 0,
          ...extraMeta,
        }
      } catch {
        return {
          niumaWorkbench: true,
          intent: 'jobs',
          jobIds: Array.isArray(args?.jobIds) ? args.jobIds : [],
          ...extraMeta,
        }
      }
    }),
    presentCall: args => {
      const n = Array.isArray(args?.jobIds) ? args.jobIds.length : 0
      return {
        card: 'generic',
        kind: 'edit',
        title: currentLocale().startsWith('en') ? `Compare jobs in sidebar (${n})` : `更新右侧岗位对照 (${n} 岗)`,
      }
    },
    execute: async (args = {}) => {
      const gateEpoch = captureGate()
      const locale = currentLocale()
      const res = inspector.setJobsComparison({
        jobIds: args?.jobIds,
        criteria: args?.criteria,
        verdict: args?.verdict,
        watchouts: args?.watchouts,
        rows: args?.rows,
        locale,
      })
      const snap = inspector.buildJobsSnapshot(locale, res.jobIds)
      if (typeof inspector.recordComparisonAsked === 'function' && res.askableByJobId) {
        await inspector.recordComparisonAsked(res.askableByJobId)
      }
      assertGateUnchanged(gateEpoch)
      return JSON.stringify({
        version: res.version,
        jobIds: res.jobIds,
        summary: snap.items.map(item => ({
          id: item.id,
          company: item.company,
          title: item.title,
          location: item.location,
          stage: item.stageLabel,
          salaryHint: item.salaryHint,
          comp: {
            jd: item.comp?.jd || '',
            mine: item.comp?.mine || '',
            status: item.comp?.status || '',
            ...(item.comp?.mineCash ? { mineAnnualCash: item.comp.mineCash } : {}),
            ...(item.comp?.jdCash ? { jdAnnualCash: item.comp.jdCash } : {}),
          },
          notes: (item.noteSlots || []).reduce((acc, s) => {
            if (s.slot !== 'comp' && s.text) acc[s.slot] = s.text
            return acc
          }, {}),
          askable: item.askable || [],
          missingFlags: item.missingFlags,
          topQuotes: item.quotes.slice(0, 3).map(q => q.text),
        })),
        instruction: '右侧对照工作台已同步刷新，请先在左侧对话仅用 <=200 字给出结论与取舍。若某岗位 askable 非空且该缺失项会改变结论，可在回复末尾顺带自然问 1 句（用户回答或说还没谈/不知道后，调用 career_broker_note_job_fact 记下）；切勿列清单或问卷式追问。',
      })
    },
  }

  const noteJobFactTool = {
    name: 'career_broker_note_job_fact',
    description: 'Record 1..3 user-stated facts (comp, place, schedule, team, level, concern) into a Niuma Broker job note. ONLY record what the user actually said in this conversation; copy a verbatim snippet into `said` (<=80 chars). NEVER invent market estimates or numbers absent from `said`. Prefix rumors with "听说：" / "Heard:". If user says they have not talked comp or do not know, record status="unknown". Never overwrites manual notes (surfaces as inline suggestion instead).',
    parameters: {
      type: 'object',
      properties: {
        jobId: { type: 'string', description: 'Exact existing job opportunity ID' },
        facts: {
          type: 'array',
          minItems: 1,
          maxItems: 3,
          items: {
            type: 'object',
            properties: {
              slot: {
                type: 'string',
                enum: ['comp', 'place', 'schedule', 'team', 'level', 'concern'],
                description: 'Note slot key',
              },
              text: { type: 'string', description: 'Concise user-grounded note text (<= 60 chars)' },
              said: { type: 'string', description: 'Verbatim quote fragment from the user message grounding any numbers (<= 80 chars)' },
              status: { type: 'string', enum: ['unknown'], description: 'Set to "unknown" when user says not yet discussed or unknown' },
              parsed: {
                type: 'object',
                description: 'Optional comp structure (ONLY numbers explicitly stated in `said`, never pre-multiplied guesses)',
                properties: {
                  currency: { type: 'string', description: 'CNY, USD, HKD, SGD, EUR, or GBP' },
                  monthlyMin: { type: 'number' },
                  monthlyMax: { type: 'number' },
                  months: { type: 'number' },
                  annualMin: { type: 'number' },
                  annualMax: { type: 'number' },
                },
              },
            },
            required: ['slot', 'text', 'said'],
          },
        },
      },
      required: ['jobId', 'facts'],
    },
    output: makeOutput((args, value) => {
      try {
        const parsed = JSON.parse(String(value || '{}'))
        return {
          niumaWorkbench: true,
          intent: 'jobs',
          action: 'job-note',
          version: parsed.version,
          jobId: parsed.jobId,
          jobLabel: parsed.jobLabel || '',
          summaryText: parsed.summaryText || '',
          txId: parsed.txId || '',
          logId: parsed.latestLogId || '',
          count: Array.isArray(parsed.applied) ? parsed.applied.length : 0,
          pendingCount: Array.isArray(parsed.pendingConfirmations) ? parsed.pendingConfirmations.length : 0,
        }
      } catch {
        return { niumaWorkbench: true, intent: 'jobs', action: 'job-note', jobId: args?.jobId || '' }
      }
    }),
    presentCall: () => ({
      card: 'generic',
      kind: 'edit',
      title: currentLocale().startsWith('en') ? 'Save job note from chat' : '记录岗位备注',
    }),
    execute: async (args = {}, exec = {}) => {
      const gateEpoch = captureGate()
      if (typeof inspector.noteJobFacts !== 'function') {
        throw new Error('Job notes recording is unavailable in this host session.')
      }
      let userTexts = null
      const sessionId = String(exec?.agent?.id || '').trim()
      if (sessionId && typeof ctx?.sessionQuery?.readSession === 'function') {
        try {
          const snap = await ctx.sessionQuery.readSession(sessionId)
          const events = Array.isArray(snap?.events) ? snap.events : []
          userTexts = events
            .filter(ev => ev?.type === 'user/message' && (!ev.data?.source?.kind || ev.data.source.kind === 'user'))
            .map(ev => {
              const content = ev.data?.content
              return Array.isArray(content)
                ? content.filter(p => p?.type === 'text' && typeof p.text === 'string').map(p => p.text).join('\n')
                : ''
            })
            .filter(Boolean)
        } catch {
          userTexts = []
        }
      }
      assertGateUnchanged(gateEpoch)
      const res = await inspector.noteJobFacts({ jobId: args?.jobId, facts: args?.facts, userTexts }, currentLocale())
      assertGateUnchanged(gateEpoch)
      if (
        res.applied.length === 0
        && res.pendingConfirmations.length === 0
        && Array.isArray(res.rejected)
        && res.rejected.some(r => r.reason === 'unverified_said')
      ) {
        throw new Error(
          currentLocale().startsWith('en')
            ? 'Refused unverified quote in `said`: facts must come from an actual user message in this conversation.'
            : '拒绝记录未经对话核实的备注：`said` 必须摘自本会话中用户的真实发言。',
        )
      }
      return JSON.stringify(res)
    },
  }

  const readJdSpanTool = {
    name: 'career_broker_read_jd_span',
    description: 'Read a bounded excerpt (<= 1200 chars) of ONE explicit job JD for deep verification. Never dumps receipt notes or private evidence.',
    parameters: {
      type: 'object',
      properties: {
        jobId: { type: 'string', description: 'Target job ID' },
        query: { type: 'string', description: 'Optional keyword to center the JD excerpt around' },
        offset: { type: 'integer', description: 'Optional character offset (used when query is omitted)' },
      },
      required: ['jobId'],
    },
    output: makeOutput(),
    isConcurrencySafe: () => true,
    execute: async (args = {}) => {
      assertModelAllowed()
      const id = String(args?.jobId || '').trim()
      const job = (getControl()?.opportunities ?? []).find(j => j.id === id)
      if (!job) throw new Error(`找不到指定岗位：${id}`)
      const jd = String(job.jd || '').trim()
      if (!jd) return JSON.stringify({ jobId: id, company: job.company, title: job.title, excerpt: '', empty: true })
      const q = String(args?.query || '').trim()
      let start = Math.max(0, Math.min(jd.length, Number(args?.offset) || 0))
      if (q) {
        const hit = jd.toLowerCase().indexOf(q.toLowerCase())
        if (hit >= 0) start = Math.max(0, hit - 180)
      }
      const excerpt = jd.slice(start, start + MAX_JD_EXCERPT)
      return JSON.stringify({
        jobId: id,
        company: job.company || '',
        title: job.title || '',
        location: job.location || '',
        totalLength: jd.length,
        start,
        excerpt,
        hasMore: start + excerpt.length < jd.length,
      })
    },
  }

  const inspectResumeTool = {
    name: 'career_broker_inspect_resume',
    description: 'Inspect current (or specified) Niuma Broker resume with line numbers and baseHash, plus ONLY approved shareable work evidence. Automatically focuses the Right Sidebar Resume Preview.',
    parameters: {
      type: 'object',
      properties: {
        resumeId: { type: 'string', description: 'Optional specific resume ID; omits to inspect active resume' },
      },
    },
    output: makeOutput((_args, value) => {
      try {
        const parsed = JSON.parse(String(value || '{}'))
        return {
          niumaWorkbench: true,
          intent: 'resume',
          version: parsed.version,
          resumeId: parsed.resumeId,
          title: parsed.title,
        }
      } catch {
        return { niumaWorkbench: true, intent: 'resume' }
      }
    }),
    isConcurrencySafe: () => true,
    execute: async (args = {}) => {
      const gateEpoch = captureGate()
      const requestedId = String(args?.resumeId || '').trim()
      const uiCtx = inspector.getUiContext?.() || {}
      const snap = await inspector.buildResumeSnapshot(requestedId, currentLocale())
      assertGateUnchanged(gateEpoch)
      if (snap.previewDenied || !snap.resume) {
        throw new Error(snap.error || '当前暂无可预览的简历版本，请先在牛马经纪人导入或生成简历。')
      }
      if (requestedId) inspector.selectResumeInView(snap.resume.id)
      const core = await store.summary()
      assertGateUnchanged(gateEpoch)
      const shareableEvidence = (core.evidence ?? [])
        .filter(isShareableEvidence)
        .slice(-24)
        .map(ev => ({
          id: ev.id,
          title: ev.title || '',
          impact: ev.impact || ev.summary || '',
        }))
      const linkedJob = snap.resume.opportunityId
        ? (core.opportunities ?? []).find(o => o.id === snap.resume.opportunityId) || null
        : null
      return JSON.stringify({
        version: snap.version,
        resumeId: snap.resume.id,
        title: snap.resume.title,
        status: snap.resume.status,
        baseHash: snap.resume.baseHash,
        sidebarContext: {
          activeTab: uiCtx.tab || 'resume',
          activeJobId: uiCtx.jobId || '',
          linkedJobTitle: linkedJob ? `${linkedJob.company ? `${linkedJob.company} · ` : ''}${linkedJob.title}` : '',
        },
        numberedLines: formatLineNumberedMarkdown(snap.resume.text),
        shareableEvidence,
      })
    },
  }

  const proposeResumeEditsTool = {
    name: 'career_broker_propose_resume_edits',
    description: 'Stage guarded line-by-line resume edit proposals into Niuma Broker Right Sidebar for human review (NEVER overwrites disk directly; enforced by resume-fact-guard against fabricated metrics/facts and baseline conflict). Call career_broker_inspect_resume first to get exact originalLine and baseHash.',
    parameters: {
      type: 'object',
      properties: {
        resumeId: { type: 'string', description: 'Target resume ID from career_broker_inspect_resume' },
        baseHash: { type: 'string', description: 'Exact baseHash from career_broker_inspect_resume' },
        summary: { type: 'string', description: '1-sentence summary of this tailoring pass' },
        edits: {
          type: 'array',
          minItems: 1,
          maxItems: 15,
          items: {
            type: 'object',
            properties: {
              originalLine: { type: 'string', description: 'Exact verbatim single line from the current resume' },
              proposedLine: { type: 'string', description: 'Single-line replacement wording without newly invented numbers or URLs' },
              reason: { type: 'string', description: 'Why this edit fits the target role' },
              evidenceId: { type: 'string', description: 'Optional shareable evidence ID supporting any new factual detail' },
            },
            required: ['originalLine', 'proposedLine'],
          },
        },
      },
      required: ['resumeId', 'baseHash', 'edits'],
    },
    output: makeOutput((args, value) => {
      try {
        const parsed = JSON.parse(String(value || '{}'))
        return {
          niumaWorkbench: true,
          intent: 'resume',
          version: parsed.version,
          resumeId: parsed.resumeId,
          proposalId: parsed.proposalId,
          acceptedCount: parsed.acceptedCount,
          rejectedCount: parsed.rejectedCount,
        }
      } catch {
        return { niumaWorkbench: true, intent: 'resume', resumeId: args?.resumeId || '' }
      }
    }),
    presentCall: args => {
      const n = Array.isArray(args?.edits) ? args.edits.length : 0
      return {
        card: 'generic',
        kind: 'edit',
        title: currentLocale().startsWith('en') ? `Stage resume line edits (${n})` : `暂存简历行级建议 (${n} 处)`,
      }
    },
    execute: async (args = {}) => {
      const gateEpoch = captureGate()
      const res = await inspector.stageResumeProposal({
        resumeId: args?.resumeId,
        baseHash: args?.baseHash,
        summary: args?.summary,
        edits: args?.edits,
        locale: currentLocale(),
        beforeCommit: () => assertGateUnchanged(gateEpoch),
      })
      assertGateUnchanged(gateEpoch)
      return JSON.stringify({
        version: res.version,
        resumeId: res.proposal.resumeId,
        proposalId: res.proposal.id,
        acceptedCount: res.acceptedCount,
        rejectedCount: res.rejectedCount,
        rejectedReasons: res.proposal.rejected.map(r => r.reason),
        instruction: '建议已推送到右侧「简历预览」Diff 面板等待用户一键应用；请只在左侧简洁总结调整思路（<=180字），如有被事实护栏拦截的条目请坦诚说明。',
      })
    },
  }

  const proposeProgressTool = {
    name: 'career_broker_propose_progress',
    description: 'Stage a verified application/interview/offer progress update for ONE existing Niuma Broker job posting into the Right Sidebar for explicit human confirmation (NEVER advances job stage silently before the user clicks confirm).',
    parameters: {
      type: 'object',
      properties: {
        opportunityId: { type: 'string', description: 'Exact existing job opportunity ID' },
        type: {
          type: 'string',
          enum: [
            'opened', 'application_prepared', 'contact_sent', 'resume_sent',
            'application_submitted', 'application_acknowledged',
            'interview_invited', 'interview_confirmed', 'interview_completed',
            'offer_received', 'offer_accepted', 'offer_declined', 'rejected', 'withdrawn', 'started',
          ],
          description: 'Progress milestone type',
        },
        evidence: { type: 'string', description: 'Verbatim quote or confirmed user fact supporting this update' },
        occurredAt: { type: 'string', description: 'Optional ISO 8601 timestamp with timezone' },
        round: { type: 'string', description: 'Interview round name (required for interview_* types)' },
        startsAt: { type: 'string', description: 'ISO 8601 interview start time (required for interview_confirmed)' },
        endsAt: { type: 'string', description: 'ISO 8601 interview end time (required for interview_confirmed)' },
        location: { type: 'string', description: 'Optional interview location or meeting link' },
        material: { type: 'string', description: 'Resume version title/label (required for application_submitted or resume_sent)' },
        form: { type: 'string', enum: ['written', 'verbal'], description: 'Offer form (required for offer_received)' },
        replyBy: { type: 'string', description: 'Optional ISO 8601 offer reply deadline' },
        notes: { type: 'string', description: 'Optional extra notes' },
        summary: { type: 'string', description: 'Optional short human-readable summary shown in sidebar card' },
      },
      required: ['opportunityId', 'type', 'evidence'],
    },
    output: makeOutput((args, value) => {
      try {
        const parsed = JSON.parse(String(value || '{}'))
        return {
          niumaWorkbench: true,
          intent: 'jobs',
          version: parsed.version,
          intakeId: parsed.intakeId,
          opportunityId: parsed.opportunityId,
          type: parsed.type,
        }
      } catch {
        return { niumaWorkbench: true, intent: 'jobs', opportunityId: args?.opportunityId || '' }
      }
    }),
    presentCall: () => ({
      card: 'generic',
      kind: 'edit',
      title: currentLocale().startsWith('en') ? 'Stage job progress update' : '暂存投递进度建议',
    }),
    execute: async (args = {}) => {
      const gateEpoch = captureGate()
      if (typeof proposeProgress !== 'function') {
        throw new Error('Progress staging is unavailable in this host session.')
      }
      const res = await proposeProgress(args, currentLocale())
      assertGateUnchanged(gateEpoch)
      return JSON.stringify({
        version: res.version,
        intakeId: res.id,
        opportunityId: res.opportunityId,
        type: res.type,
        summary: res.summary,
        instruction: '已将进展建议暂存到右侧「求职」工作台上方，请提示用户在右侧点确认落账。',
      })
    },
  }

  const disposers = []
  for (const tool of [listFocusJobsTool, compareJobsTool, noteJobFactTool, readJdSpanTool, inspectResumeTool, proposeResumeEditsTool, proposeProgressTool]) {
    try {
      const off = toolsSvc.register(tool)
      if (typeof off === 'function') disposers.push(off)
      else if (typeof off?.dispose === 'function') disposers.push(() => off.dispose())
    } catch {}
  }

  return () => {
    for (const off of disposers.splice(0)) {
      try { off() } catch {}
    }
  }
}
