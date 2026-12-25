import { createHash, randomUUID } from 'node:crypto'
import { projectOpportunityStage } from './opportunities.mjs'
import { renderLocalResume } from './local-templates.mjs'
import { renderLocalResumePdf } from './local-pdf.mjs'
import { predictNextPrompt, streamResumeAgentTurn } from './resume-agent.mjs'
import { resumeEditingLanguageDirective, uiLanguageDirective } from './i18n/prompt.mjs'
import { attributeChatResumeProvenance, isShareableEvidence } from './host-provenance.mjs'

export function requestHeader(req, name) {
  const headers = req?.headers
  if (!headers) return undefined
  if (typeof headers.get === 'function') return headers.get(name) ?? undefined
  const lower = name.toLowerCase()
  const value = headers[lower] ?? headers[name]
  return Array.isArray(value) ? value[0] : (typeof value === 'string' ? value : undefined)
}

export function jsonResponse(status, value) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

export async function readBinaryRequestBody(request, maxBytes = 500_000) {
  const declared = requestHeader(request, 'content-length')
  if (declared !== undefined) {
    const parsedLength = Number(declared)
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      throw new Error('提交的数据过大。')
    }
  }
  if (!request.body || typeof request.body.getReader !== 'function') {
    const buf = Buffer.from(await request.arrayBuffer())
    if (buf.byteLength > maxBytes) throw new Error('提交的数据过大。')
    return buf
  }
  const reader = request.body.getReader()
  const signal = request.signal
  const onAbort = () => { reader.cancel().catch(() => {}) }
  if (signal?.aborted) {
    onAbort()
    throw new Error('请求已取消。')
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  const chunks = []
  let bytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (signal?.aborted) throw new Error('请求已取消。')
      if (done) break
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value)
      bytes += chunk.byteLength
      if (bytes > maxBytes) {
        onAbort()
        throw new Error('提交的数据过大。')
      }
      chunks.push(chunk)
    }
  } finally {
    signal?.removeEventListener('abort', onAbort)
    try { reader.releaseLock() } catch {}
  }
  return Buffer.concat(chunks)
}

export async function readJsonRequestBody(request, maxBytes = 500_000) {
  const buf = await readBinaryRequestBody(request, maxBytes)
  try { return JSON.parse(buf.toString('utf8')) }
  catch { throw new Error('请提交有效的 JSON。') }
}

/**
 * Handles specialized POST endpoints (discovery suggestions, inline autocomplete,
 * streaming resume/JD study chats, PDF export, and local resume HTML preview).
 */
export function createHostPostRouteHandler(deps) {
  const {
    ctx,
    store,
    profileKey,
    getControl,
    isClosed,
    getRevision,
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
    isEvidenceGranted = null,
  } = deps

  return async function handlePostRoute({ slug, request, body, reqLocale, isEn }) {
    if (slug === 'suggest-directions') {
      const controller = new AbortController()
      const onAbort = () => controller.abort()
      if (request.signal?.aborted) controller.abort()
      else request.signal?.addEventListener('abort', onAbort, { once: true })
      try {
        const result = await suggestDiscoveryDirections(body ?? {}, controller.signal, reqLocale)
        return jsonResponse(200, { ok: true, result })
      } catch {
        return jsonResponse(200, { ok: true, result: { hasProfile: true, directions: [], keywords: [] } })
      } finally {
        request.signal?.removeEventListener('abort', onAbort)
      }
    }

    if (slug === 'suggest') {
      const control = getControl()
      if (control.config.tabAutocomplete === false) return jsonResponse(200, { ok: true, suggestion: '', suffix: '' })
      const rawPrefix = typeof body?.prefix === 'string' ? body.prefix.slice(0, 300) : ''
      if (!rawPrefix.trim()) return jsonResponse(200, { ok: true, suggestion: '', suffix: '' })
      const resolvedModel = control.config.tabModel || (typeof body?.model === 'string' && body.model.trim()) || await defaultTabModelRoute()
      const latestControl = getControl()
      if (!resolvedModel || latestControl.config.tabAutocomplete === false || request.signal?.aborted) {
        return jsonResponse(200, { ok: true, suggestion: '', suffix: '' })
      }
      const reqSurface = body?.surface === 'jd-study' ? 'jd-study'
        : body?.surface === 'library' ? 'library'
        : (body?.surface === 'inbox' || body?.surface === 'jobs' ? 'jobs' : 'resume')
      const isLibrarySurface = reqSurface === 'library'
      const requestedJobIds = isLibrarySurface ? [] : [...new Set([
        ...(typeof body?.opportunityId === 'string' && body.opportunityId.trim() ? [body.opportunityId.trim().slice(0, 120)] : []),
        ...(Array.isArray(body?.selectedOpportunityIds)
          ? body.selectedOpportunityIds
            .filter(id => typeof id === 'string' && id.trim())
            .map(id => id.trim().slice(0, 120))
          : []),
      ])].slice(0, 6)
      const jdCap = requestedJobIds.length > 1 ? 220 : 480
      const compactJd = text => String(text || '').replace(/\s+/gu, ' ').trim().slice(0, jdCap)
      const selectedJobs = requestedJobIds
        .map(id => (latestControl.opportunities ?? []).find(job => job?.id === id && !job.closedAt))
        .filter(Boolean)
        .map(job => ({
          id: job.id,
          company: String(job.company || '').slice(0, 80),
          title: String(job.title || '').slice(0, 120),
          location: String(job.location || '').slice(0, 60),
          stage: projectOpportunityStage(latestControl.receipts, job.id).stage,
          jdExcerpt: compactJd(job.jd),
        }))
      const activeJob = selectedJobs.length === 1 ? selectedJobs[0] : null
      const reqTopic = reqSurface === 'jd-study' && typeof body?.topic === 'string' ? body.topic.trim().slice(0, 80) : ''
      const recentHistory = reqSurface === 'jd-study' && reqTopic && Array.isArray(body?.history)
        ? body.history
          .slice(-4)
          .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof (m.content ?? m.text) === 'string')
          .map(m => ({ role: m.role, content: String(m.content ?? m.text).trim().slice(0, 260) }))
          .filter(m => m.content)
        : []
      const controller = new AbortController()
      const onAbort = () => controller.abort()
      if (request.signal?.aborted) controller.abort()
      else request.signal?.addEventListener('abort', onAbort, { once: true })
      try {
        const predicted = await predictNextPrompt({
          llm: ctx.llm,
          config: llmCallConfig(latestControl.config, resolvedModel, { sendToModel: true }, { kind: 'tab' }),
          surface: reqSurface,
          topic: reqTopic,
          prefix: rawPrefix,
          template: reqSurface === 'resume' && typeof body?.template === 'string' ? body.template.slice(0, 40) : '',
          style: reqSurface === 'resume' && body?.style && typeof body.style === 'object' ? body.style : {},
          history: recentHistory,
          activeJob,
          selectedJobs,
          locale: reqLocale,
          signal: controller.signal,
          canSuggest: () => getControl().config.tabAutocomplete !== false,
        })
        return jsonResponse(200, { ok: true, ...predicted })
      } catch {
        return jsonResponse(200, { ok: true, suggestion: '', suffix: '' })
      } finally {
        request.signal?.removeEventListener('abort', onAbort)
      }
    }

    const createNdjsonChatResponse = ({ turnId, startProfileKey, startRevision, onEvent = null, run }) => {
      const controller = new AbortController()
      activeChatAborts.add(controller)
      const onAbort = () => controller.abort()
      if (request.signal?.aborted) controller.abort()
      else request.signal?.addEventListener('abort', onAbort, { once: true })
      const encoder = new TextEncoder()
      const stream = new ReadableStream({
        start(streamController) {
          let streamClosed = false
          let committedTurn = false
          let seq = 0
          const isTurnValid = () => !streamClosed && !isClosed() && !controller.signal.aborted && profileKey === startProfileKey && (committedTurn || getRevision() === startRevision)
          const markCommitted = () => { committedTurn = true }
          const closeStream = () => {
            if (streamClosed) return
            streamClosed = true
            try { streamController.close() } catch {}
          }
          const emit = event => {
            if (!isTurnValid()) return
            let payload = event && typeof event === 'object' ? event : {}
            if ('replayState' in payload) {
              const { replayState: _omitReplay, ...rest } = payload
              payload = rest
            }
            if (onEvent) {
              const transformed = onEvent(payload, isTurnValid)
              if (transformed === null) return
              if (transformed) payload = transformed
            }
            const framed = { v: 1, turnId, seq: ++seq, ...payload }
            try { streamController.enqueue(encoder.encode(`${JSON.stringify(framed)}\n`)) } catch {}
          }
          ;(async () => {
            try {
              if (!isTurnValid()) return
              await run({ emit, signal: controller.signal, isTurnValid, markCommitted })
            } catch (err) {
              if (err?.name !== 'AbortError' && !controller.signal.aborted) {
                emit({ type: 'error', message: err?.message || (isEn ? 'Failed to process message. Please try again.' : '对话处理失败，请重试。') })
              }
            } finally {
              request.signal?.removeEventListener('abort', onAbort)
              activeChatAborts.delete(controller)
              closeStream()
            }
          })()
        },
        cancel() {
          controller.abort()
        },
      })
      return new Response(stream, {
        status: 200,
        headers: {
          'content-type': 'application/x-ndjson; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'x-accel-buffering': 'no',
        },
      })
    }

    if (slug === 'resume-chat') {
      const message = string(body?.message, 20_000, isEn ? 'Chat message' : '对话消息', false, reqLocale)
      const markdown = string(body?.markdown, 100_000, isEn ? 'Resume text' : '简历正文', false, reqLocale)
      const template = string(body?.template ?? 'onyx', 40, isEn ? 'Resume template' : '简历模板', false, reqLocale)
      const style = body?.style && typeof body.style === 'object' ? body.style : undefined
      const history = Array.isArray(body?.history) ? body.history.slice(-16) : []
      const requestedEffort = typeof body?.reasoningEffort === 'string'
        ? string(body.reasoningEffort, 40, isEn ? 'Reasoning effort' : '推理等级', true, reqLocale)
        : ''
      const turnId = (typeof body?.turnId === 'string' && body.turnId.trim())
        ? string(body.turnId, 120, 'turnId', true, reqLocale)
        : randomUUID()
      const resumeTitle = typeof body?.resumeTitle === 'string'
        ? string(body.resumeTitle, 180, isEn ? 'Resume title' : '简历标题', true, reqLocale)
        : ''
      const resolvedModel = (typeof body?.model === 'string' && body.model.trim()) || await defaultModelRoute()
      if (!resolvedModel) return jsonResponse(400, { ok: false, error: isEn ? 'Please configure at least one model in DeepSeek Harness settings.' : '请在 DeepSeek Harness 设置中添加至少一个可用模型。' })
      const startProfileKey = profileKey
      const startRevision = getRevision()
      const core = await store.summary()
      if (isClosed() || profileKey !== startProfileKey) {
        return jsonResponse(409, {
          ok: false,
          code: 'PROFILE_MISMATCH',
          error: isEn ? 'Active profile changed. Please retry.' : '当前配置档已切换，请重试。',
        })
      }
      if (getRevision() !== startRevision) {
        return jsonResponse(409, {
          ok: false,
          code: 'REVISION_CHANGED',
          error: isEn ? 'Workspace state updated. Please retry.' : '工作区状态已更新，请重试。',
        })
      }
      const control = getControl()
      const shareableEvidence = (core.evidence ?? []).filter(
        e => isShareableEvidence(e) && (!isEvidenceGranted || isEvidenceGranted(core, e)),
      )
      const injectedEvidence = shareableEvidence.slice(-20)
      const activeJobs = (control.opportunities ?? []).filter(job => job && !job.closedAt)
      const attachedJobId = typeof body?.attachedJobId === 'string' ? body.attachedJobId.trim().slice(0, 120) : ''
      const matchedAttached = attachedJobId
        ? (control.opportunities ?? []).find(job => job?.id === attachedJobId) ?? null
        : null
      const attachedJob = matchedAttached
        ? {
          id: matchedAttached.id,
          company: matchedAttached.company || '',
          title: matchedAttached.title || '',
          location: matchedAttached.location || '',
          jd: matchedAttached.jd || '',
        }
        : (body?.attachedJob && typeof body.attachedJob === 'object' && typeof body.attachedJob.jd === 'string' && body.attachedJob.jd.trim())
          ? {
            id: typeof body.attachedJob.id === 'string' ? body.attachedJob.id.slice(0, 120) : '',
            company: typeof body.attachedJob.company === 'string' ? body.attachedJob.company.slice(0, 160) : '',
            title: typeof body.attachedJob.title === 'string' ? body.attachedJob.title.slice(0, 240) : '',
            location: typeof body.attachedJob.location === 'string' ? body.attachedJob.location.slice(0, 120) : '',
            jd: body.attachedJob.jd.slice(0, 12_000),
          }
          : null
      const otherJobs = attachedJob?.id
        ? activeJobs.filter(job => job.id !== attachedJob.id)
        : activeJobs
      const contextItems = [
        { kind: 'resume', ...(resumeTitle ? { label: resumeTitle } : {}), chars: markdown.length },
        ...(attachedJob?.jd ? [{
          kind: 'job',
          label: [attachedJob.company, attachedJob.title].filter(Boolean).join(' · '),
          chars: Math.min(String(attachedJob.jd).trim().length, 10_000),
        }] : []),
        ...(injectedEvidence.length > 0 ? [{ kind: 'evidence', count: injectedEvidence.length, supplied: true }] : []),
        ...(otherJobs.length > 0 ? [{ kind: 'jobs', count: Math.min(otherJobs.length, 6) }] : []),
      ]
      const baseCallConfig = llmCallConfig(control.config, resolvedModel, { sendToModel: true })
      const callConfig = requestedEffort ? { ...baseCallConfig, reasoningEffort: requestedEffort } : baseCallConfig
      return createNdjsonChatResponse({
        turnId,
        startProfileKey,
        startRevision,
        onEvent: (payload, isTurnValid) => {
          if (payload.type === 'resume-update' && typeof payload.markdown === 'string' && payload.markdown.trim()) {
            if (!isTurnValid()) return null
            const {
              evidenceIds: boundIds,
              sourceIds,
              changeProvenance,
            } = attributeChatResumeProvenance({
              injectedEvidence,
              beforeMarkdown: markdown,
              afterMarkdown: payload.markdown,
              modelChanges: Array.isArray(payload.changes) ? payload.changes : [],
              explicitUsedIds: Array.isArray(payload.usedEvidenceIds) ? payload.usedEvidenceIds : [],
              userMessage: message,
              history,
              locale: reqLocale,
            })
            if (boundIds.length > 0 || changeProvenance.length > 0) {
              const hash = createHash('sha256').update(payload.markdown).digest('hex')
              if (recentChatProvenance.size >= 64) {
                const oldest = recentChatProvenance.keys().next().value
                if (oldest) recentChatProvenance.delete(oldest)
              }
              recentChatProvenance.set(hash, {
                evidenceIds: boundIds,
                sourceIds,
                changeProvenance,
                at: Date.now(),
              })
            }
            return {
              ...payload,
              citedEvidenceCount: boundIds.length,
              ...(boundIds.length ? { evidenceIds: boundIds, sourceIds } : {}),
              ...(changeProvenance.length ? { changeProvenance } : {}),
            }
          }
          return payload
        },
        run: async ({ emit, signal }) => {
          emit({ type: 'context', items: contextItems })
          await streamResumeAgentTurn({
            llm: ctx.llm,
            config: callConfig,
            markdown,
            template,
            style,
            message,
            history,
            evidence: shareableEvidence,
            opportunities: activeJobs,
            attachedJob,
            locale: reqLocale,
            emit,
            signal,
          })
        },
      })
    }

    if (slug === 'export-pdf') {
      const id = string(body?.id, 128, isEn ? 'resume version ID' : '简历版本', false, reqLocale)
      const template = string(body?.template ?? 'onyx', 40, isEn ? 'resume template' : '简历模板', false, reqLocale)
      const text = await store.exportResume(id)
      const record = (await store.summary()).resumes.find(row => row.id === id)
      const title = string(record?.title ?? (isEn ? 'Resume' : '简历'), 180, isEn ? 'resume title' : '简历标题', false, reqLocale)
      const style = body?.style && typeof body.style === 'object' ? body.style : undefined
      const rendered = await renderLocalResumePdf({ title, text, template, style, locale: reqLocale })
      const safeName = `${title}-${template}`.replace(/[\\/:*?"<>|\u0000-\u001f]/gu, '').trim() || 'resume'
      return new Response(new Uint8Array(rendered.pdf), {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-length': String(rendered.pdf.length),
          'content-disposition': `attachment; filename="resume.pdf"; filename*=UTF-8''${encodeURIComponent(safeName + '.pdf')}`,
          'x-pdf-pages': String(rendered.pages),
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        },
      })
    }

    if (slug === 'local-preview') {
      let text = typeof body?.text === 'string' && body.text.trim() ? body.text : ''
      let title = typeof body?.title === 'string' && body.title.trim() ? body.title : ''
      if (typeof body?.id === 'string' && body.id.trim()) {
        const id = string(body.id, 128, isEn ? 'resume version ID' : '简历版本', false, reqLocale)
        const verifiedText = await store.previewResume(id)
        if (!text) text = verifiedText
        if (!title) {
          const record = (await store.summary()).resumes.find(row => row.id === id)
          title = record?.title || (isEn ? 'Resume' : '简历')
        }
      }
      const result = await renderLocalResume({
        title: string(title || (isEn ? 'Resume' : '简历'), 180, isEn ? 'resume title' : '简历标题', false, reqLocale),
        text: string(text, 100_000, isEn ? 'resume content' : '简历正文', false, reqLocale),
        template: string(body?.template || 'onyx', 40, isEn ? 'resume template' : '简历模板', false, reqLocale),
        style: body?.style && typeof body.style === 'object' ? body.style : undefined,
        locale: reqLocale,
      })
      return jsonResponse(200, { ok: true, result })
    }

    return null
  }
}
