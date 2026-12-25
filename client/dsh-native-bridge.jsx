import React from 'react'
import { getActiveLocale, I18nProvider } from './i18n.jsx'
import { translate } from '../src/i18n/index.mjs'
import { request } from './shared.js'
import { sourceMatchesForgotten } from './draft-store.js'
import { BrokerBrandEmblem, ResumeChipBadge } from './Emblems.jsx'
import { SidebarWorkbench } from './SidebarWorkbench.jsx'

const WORKBENCH_TAB_ID = 'dsh-niuma-broker/workbench'
const WORKBENCH_KIND = 'niuma-workbench'
const STYLE_ATTR = 'data-niuma-css'
export const CAREER_AGENT_CSS = typeof __CAREER_AGENT_CSS__ === 'string' ? __CAREER_AGENT_CSS__ : ''
const WORKBENCH_TOOL_INTENTS = new Map([
  ['career_broker_list_focus_jobs', 'jobs'],
  ['career_broker_compare_jobs', 'jobs'],
  ['career_broker_note_job_fact', 'jobs'],
  ['career_broker_read_jd_span', 'jobs'],
  ['career_broker_inspect_resume', 'resume'],
  ['career_broker_propose_resume_edits', 'resume'],
  ['career_broker_propose_progress', 'jobs'],
  ['career_broker_import_opportunity', 'jobs'],
  ['career_broker_register_ats_board', 'jobs'],
  ['career_broker_record_work_win', 'resume'],
  ['career_broker_save_resume_draft', 'resume'],
  ['career_broker_read_market_insights', 'insights'],
])

let activeBridgeHandle = null

function BrokerGuideIcon({ size = 18, className = '' } = {}) {
  return <BrokerBrandEmblem size={size} className={className} />
}

function JobChipBadge() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="ca-sb-inline-chip-icon">
      <rect x="1.5" y="2" width="13" height="12" rx="3.2" fill="#2e5be0" />
      <path d="M1.5 5.2C1.5 3.43 2.93 2 4.7 2h6.6c1.77 0 3.2 1.43 3.2 3.2v.6H1.5v-.6Z" fill="#688df7" fillOpacity="0.45" />
      <rect x="3.6" y="4.5" width="8.8" height="1.7" rx="0.85" fill="#ffffff" />
      <rect x="3.6" y="8.4" width="5.2" height="1.5" rx="0.75" fill="#d9e5ff" />
      <rect x="3.6" y="10.9" width="4" height="1.4" rx="0.7" fill="#b7cdfc" />
      <circle cx="11.3" cy="10.2" r="1.7" fill="#f7b944" />
    </svg>
  )
}

function mountWorkbenchStyles() {
  if (typeof document === 'undefined' || !document.head) return () => {}
  if (!CAREER_AGENT_CSS) return () => {}
  let styleEl = document.head.querySelector(`style[${STYLE_ATTR}="1"]`)
  if (!styleEl) {
    styleEl = document.createElement('style')
    styleEl.setAttribute(STYLE_ATTR, '1')
    document.head.appendChild(styleEl)
  }
  styleEl.textContent = CAREER_AGENT_CSS
  return () => {
    try { styleEl?.remove?.() } catch {}
  }
}

export function formatJobMention({ id, company = '', title = '' }) {
  const safeId = String(id || '').trim()
  const label = ([company, title].filter(Boolean).join(' · ') || safeId)
    .replace(/[\[\]()\r\n]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 72)
  return `@[${label}](niuma-job:${safeId})`
}

export function formatResumeMention({ id, title = '' }) {
  const safeId = String(id || '').trim()
  const label = (String(title || '').trim() || safeId)
    .replace(/[\[\]()\r\n]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 72)
  return `@[${label}](niuma-resume:${safeId})`
}

function nextMention(text, from = 0) {
  const raw = String(text || '')
  const re = /@\[([^\]\r\n]+)\]\((niuma-job|niuma-resume):([^\s)]+)\)/gu
  re.lastIndex = Math.max(0, Number(from) || 0)
  const m = re.exec(raw)
  if (!m) return undefined
  return {
    id: 'niuma-workbench',
    start: m.index,
    end: m.index + m[0].length,
    data: {
      kind: m[2],
      entityId: m[3],
      label: m[1],
      raw: m[0],
    },
  }
}

export function parseWorkbenchMentions(text, from = 0) {
  const out = []
  let pos = Math.max(0, Number(from) || 0)
  while (true) {
    const hit = nextMention(text, pos)
    if (!hit) break
    out.push({
      kind: hit.data.kind,
      id: hit.data.entityId,
      label: hit.data.label,
      raw: hit.data.raw,
      start: hit.start,
      end: hit.end,
    })
    pos = hit.end
  }
  return out
}

export function summarizeTurnArtifacts(items = []) {
  const list = (Array.isArray(items) ? items : []).filter(item => item && typeof item === 'object')
  if (list.length === 0) return []
  const primary = list.filter(item => Number(item.count || 0) > 0 || (item.action === 'job-note' && Number(item.pendingCount || 0) > 0))
  if (primary.length > 0) {
    const byIntent = new Map()
    for (const item of primary) {
      const key = item.action === 'job-note' ? 'jobs-note' : (item.intent === 'resume' ? 'resume' : 'jobs')
      const prev = byIntent.get(key)
      if (prev && prev.action === 'staged-jobs' && item.action === 'staged-jobs') {
        byIntent.set(key, { ...item, count: Number(prev.count || 0) + Number(item.count || 0) })
      } else {
        byIntent.set(key, item)
      }
    }
    const merged = Array.from(byIntent.values())
    const noteCard = byIntent.get('jobs-note')
    if (noteCard && merged.length > 1) {
      const nonNote = merged.filter(x => x.action !== 'job-note')
      const latestOther = nonNote[nonNote.length - 1]
      return latestOther ? [latestOther, noteCard] : [noteCard]
    }
    return [merged[merged.length - 1]]
  }
  const last = list[list.length - 1]
  return [{ ...last, count: 0, syncOnly: true }]
}

let activeSpotlightCleanup = null

/** Remove any active right-sidebar spotlight coachmark and its listeners. */
export function clearSidebarSpotlight() {
  if (typeof activeSpotlightCleanup === 'function') {
    try { activeSpotlightCleanup() } catch {}
    activeSpotlightCleanup = null
  }
}

/** Draw a persistent DOM blue spotlight frame around the Right Sidebar Niuma location. */
export function triggerSidebarSpotlight(variant = 'migrated') {
  if (variant === 'none' || typeof document === 'undefined' || !document.body) return
  clearSidebarSpotlight()
  const mode = variant === 'welcome' ? 'welcome' : 'migrated'

  const host = document.createElement('div')
  host.setAttribute('data-niuma-spotlight', mode)
  host.className = 'ca-spotlight-box'
  host.setAttribute('aria-live', 'polite')

  const badge = document.createElement('div')
  badge.className = 'ca-spotlight-badge'
  const label = document.createElement('span')
  label.textContent = translate(getActiveLocale(), mode === 'welcome' ? 'workbench.spotlightWelcome' : 'workbench.spotlightHint')
  badge.appendChild(label)
  host.appendChild(badge)
  document.body.appendChild(host)

  let disposed = false
  let raf = null
  let armTimer = null
  let dismissTimer = null
  let ro = null
  let frames = 0

  const findTarget = () => {
    const selectors = ['[data-niuma-sidebar-root="1"]', '[data-sidebar-right-panel]', '[data-rightbar-col]']
    const vw = window.innerWidth || 9999
    const vh = window.innerHeight || 9999
    for (const sel of selectors) {
      for (const el of document.querySelectorAll(sel)) {
        const style = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(el) : null
        if (style && (style.display === 'none' || style.visibility === 'hidden')) continue
        const r = el.getBoundingClientRect()
        if (r.width > 40 && r.height > 80 && r.right > 0 && r.left < vw && r.bottom > 0 && r.top < vh) return el
      }
    }
    return null
  }

  const syncBounds = () => {
    if (disposed) return false
    const target = findTarget()
    if (target) {
      const r = target.getBoundingClientRect()
      if (r.width > 40 && r.height > 80) {
        host.style.top = `${Math.round(r.top) + 4}px`
        host.style.left = `${Math.round(r.left) + 4}px`
        host.style.width = `${Math.round(r.width) - 8}px`
        host.style.height = `${Math.round(r.height) - 8}px`
        host.style.opacity = '1'
        if (!ro && typeof ResizeObserver === 'function') {
          ro = new ResizeObserver(syncBounds)
          ro.observe(target)
        }
        return true
      }
    }
    host.style.opacity = '0'
    return false
  }

  const pump = () => {
    if (disposed) return
    syncBounds()
    if (frames++ < 45) raf = requestAnimationFrame(pump)
  }
  pump()

  const onResize = () => syncBounds()
  const onDismiss = () => clearSidebarSpotlight()
  window.addEventListener('resize', onResize)
  armTimer = window.setTimeout(() => {
    if (!disposed) document.addEventListener('pointerdown', onDismiss, { capture: true, once: true })
  }, 300)
  dismissTimer = window.setTimeout(() => clearSidebarSpotlight(), 5500)

  activeSpotlightCleanup = () => {
    disposed = true
    if (raf !== null) cancelAnimationFrame(raf)
    if (armTimer !== null) window.clearTimeout(armTimer)
    if (dismissTimer !== null) window.clearTimeout(dismissTimer)
    try { ro?.disconnect?.() } catch {}
    window.removeEventListener('resize', onResize)
    document.removeEventListener('pointerdown', onDismiss, { capture: true })
    try { host.remove() } catch {}
  }
}

function getService(ctx, key) {
  try {
    return typeof ctx?.get === 'function' ? (ctx.get(key) ?? null) : (ctx?.[key] ?? null)
  } catch {
    return null
  }
}

export function triggerWorkbenchJobsSend(jobs = [], opts = {}) {
  return activeBridgeHandle?.sendJobsToChat?.(jobs, opts) ?? false
}

export function triggerWorkbenchJobQuote(job, quoteText, opts = {}) {
  return activeBridgeHandle?.quoteJobToChat?.(job, quoteText, opts) ?? false
}

export function openWorkbenchFromBridge(opts = {}) {
  return activeBridgeHandle?.openWorkbench?.(opts) ?? false
}

export function sendPromptFromBridge(payload, opts = {}) {
  return activeBridgeHandle?.sendPrompt?.(payload, opts) ?? false
}

export function installDshNativeBridge(ctx, { renderFullWorkbench, onOpenMainJob, onOpenMainResume } = {}) {
  const disposers = []
  disposers.push(mountWorkbenchStyles())

  let navSeq = 0
  const navBySession = new Map()
  const navListeners = new Set()
  const openWorkbench = ({ sessionId = '', tab = 'resume', jobIds = null, resumeId = '', drawer = '', resetSelection = false, focusNotes = false, userInitiated = false } = {}) => {
    const sr = getService(ctx, 'sidebarRight')
    const mountedSessionId = String(sr?.mounted?.getSnapshot?.() || '')
    const targetSessionId = String(sessionId || mountedSessionId)
    if (!userInitiated && sessionId && mountedSessionId && mountedSessionId !== String(sessionId)) return false
    const nextNav = {
      seq: ++navSeq,
      tab: tab === 'insights' ? 'insights' : tab === 'jobs' ? 'jobs' : 'resume',
      jobIds: Array.isArray(jobIds) ? jobIds : null,
      resumeId: String(resumeId || ''),
      drawer: drawer === 'pending-imports' || drawer === 'library' ? drawer : '',
      resetSelection: Boolean(resetSelection),
      focusNotes: Boolean(focusNotes),
    }
    if (targetSessionId) navBySession.set(targetSessionId, nextNav)
    for (const fn of navListeners) fn(targetSessionId, nextNav)
    if (typeof sr?.openTab !== 'function') return false
    try {
      sr.openTab(WORKBENCH_KIND, {
        params: {
          tab: nextNav.tab,
          ...(nextNav.jobIds ? { jobIds: nextNav.jobIds } : {}),
          ...(nextNav.resumeId ? { resumeId: nextNav.resumeId } : {}),
          ...(nextNav.drawer ? { drawer: nextNav.drawer } : {}),
          ...(nextNav.resetSelection ? { resetSelection: true } : {}),
          ...(nextNav.focusNotes ? { focusNotes: true } : {}),
        },
      })
      return true
    } catch {
      return false
    }
  }

  const normDraft = s => String(s || '').replace(/\s+/gu, ' ').trim()
  const stripDraftPunct = s => normDraft(s).replace(/[\p{P}\p{S}\s]+/gu, '')
  const lastSeededPromptBySession = new Map()
  const seededChatDrafts = []
  const isSeededDraftLine = (line, entry) => {
    const compactLine = stripDraftPunct(line)
    if (compactLine.length < 6) return false
    if (entry.compactParts.some(p => {
      if (p.length < 6) return false
      if (compactLine === p || compactLine.includes(p)) return true
      return compactLine.length >= Math.max(12, Math.floor(p.length * 0.6)) && p.includes(compactLine)
    })) {
      return true
    }
    return (entry.rawCompactLines || []).some(p => p.length >= 12 && (
      compactLine.startsWith(p.slice(0, 8)) || compactLine.endsWith(p.slice(-8))
    ))
  }
  const stripSeededDraftPortion = (rawDraft, entry) => {
    if (rawDraft.includes(entry.rawText)) {
      return rawDraft.replace(entry.rawText, '').replace(/\n{3,}/gu, '\n\n').trim()
    }
    const kept = []
    for (const line of rawDraft.split(/\r?\n/u)) {
      if (isSeededDraftLine(line, entry)) {
        const anchor = (entry.rawAnchorLines || []).find(a => a.length >= 6 && line.indexOf(a) > 0)
        if (anchor) kept.push(line.slice(0, line.indexOf(anchor)).trimEnd())
        continue
      }
      kept.push(line)
    }
    return kept.join('\n').replace(/\n{3,}/gu, '\n\n').trim()
  }
  const readSessionListIds = sessions => {
    const rawList = typeof sessions?.list?.getSnapshot === 'function'
      ? sessions.list.getSnapshot()
      : (typeof sessions?.list === 'function' ? sessions.list() : [])
    const items = Array.isArray(rawList)
      ? rawList
      : (Array.isArray(rawList?.ids) ? rawList.ids : [])
    return items.map(s => s?.id || s?.sessionId || s).filter(Boolean)
  }
  const scrubSeededEntry = entry => {
    const sessions = getService(ctx, 'sessions')
    const uiConv = getService(ctx, 'conversation')
    const sr = getService(ctx, 'sidebarRight')
    const mountedSid = String(sr?.mounted?.getSnapshot?.() || '')
    const listSids = readSessionListIds(sessions)
    const targetSids = entry.sessionId
      ? [entry.sessionId]
      : [mountedSid, ...listSids].filter(Boolean)
    let clearedAny = false
    for (const sid of new Set(targetSids)) {
      try {
        const binding = sessions?.binding?.(sid)
        const input = binding?.ctx ? uiConv?.input?.for?.(binding.ctx) : null
        const rawDraft = String(input?.state?.getSnapshot?.()?.draft || '')
        const compactDraft = stripDraftPunct(rawDraft)
        const hasSeeded = Boolean(rawDraft) && (
          rawDraft.includes(entry.rawText)
          || entry.compactParts.some(part => (compactDraft ? compactDraft.includes(part) : rawDraft.includes(part)))
          || rawDraft.split(/\r?\n/u).some(line => isSeededDraftLine(line, entry))
        )
        if (hasSeeded) {
          input?.setDraft?.(stripSeededDraftPortion(rawDraft, entry))
          clearedAny = true
        }
      } catch {}
    }
    return clearedAny
  }
  const trackSeededDraft = (sid, text, sourceIds = []) => {
    const cleanIds = (Array.isArray(sourceIds) ? sourceIds : []).filter(Boolean)
    const rawText = String(text || '').trim()
    if (!rawText || !cleanIds.length) return null
    const rawLines = rawText.split(/\r?\n/u).map(s => s.trim()).filter(Boolean)
    const rawCompactLines = rawLines.map(stripDraftPunct).filter(Boolean)
    const rawAnchorLines = rawLines.map(s => s.slice(0, 8)).filter(s => s.length >= 6)
    const compactParts = rawText.split(/[\n。；;：:]+/u).map(stripDraftPunct).filter(p => p.length >= 6)
    const fullCompact = stripDraftPunct(rawText)
    if (fullCompact.length >= 6 && !compactParts.includes(fullCompact)) compactParts.push(fullCompact)
    if (!compactParts.length) compactParts.push(rawText)
    const entry = { sessionId: String(sid || ''), rawText, rawCompactLines, rawAnchorLines, compactParts, sourceIds: cleanIds, pendingForgetAt: 0 }
    seededChatDrafts.push(entry)
    if (seededChatDrafts.length > 32) seededChatDrafts.shift()
    return entry
  }
  if (typeof window !== 'undefined') {
    const pendingTimers = new Set()
    const sweepPendingForgotten = () => {
      const now = Date.now()
      for (let i = seededChatDrafts.length - 1; i >= 0; i -= 1) {
        const entry = seededChatDrafts[i]
        if (!entry.pendingForgetAt) continue
        if (scrubSeededEntry(entry) || (now - entry.pendingForgetAt) > 15_000) {
          seededChatDrafts.splice(i, 1)
        }
      }
    }
    const sessionsSvc = getService(ctx, 'sessions')
    const srSvc = getService(ctx, 'sidebarRight')
    for (const sub of [sessionsSvc?.list?.subscribe, srSvc?.mounted?.subscribe]) {
      if (typeof sub === 'function') {
        try {
          const unsub = sub(() => sweepPendingForgotten())
          if (typeof unsub === 'function') disposers.push(unsub)
        } catch {}
      }
    }
    disposers.push(() => {
      for (const timer of pendingTimers) clearTimeout(timer)
      pendingTimers.clear()
    })
    const onForgotten = event => {
      const forgottenId = typeof event?.detail?.sourceId === 'string' ? event.detail.sourceId.trim() : ''
      let hasPending = false
      for (let i = seededChatDrafts.length - 1; i >= 0; i -= 1) {
        const entry = seededChatDrafts[i]
        if (!sourceMatchesForgotten(entry.sourceIds, forgottenId)) continue
        const clearedAny = scrubSeededEntry(entry)
        if (clearedAny || !entry.compactParts.length) {
          seededChatDrafts.splice(i, 1)
        } else if (!entry.sessionId) {
          entry.pendingForgetAt = Date.now()
          hasPending = true
        }
      }
      if (hasPending) {
        for (const delay of [30, 150, 500]) {
          const t = setTimeout(() => {
            pendingTimers.delete(t)
            sweepPendingForgotten()
          }, delay)
          pendingTimers.add(t)
        }
      }
    }
    window.addEventListener('niuma:source-forgotten', onForgotten)
    disposers.push(() => window.removeEventListener('niuma:source-forgotten', onForgotten))
  }

  const insertIntoSession = (sessionId, { references = [], quote = null, prompt = '', sourceIds = [], replaceSeeded = false, openFilePicker = false } = {}) => {
    const sessions = getService(ctx, 'sessions')
    const uiConv = getService(ctx, 'conversation')
    if (!sessionId || typeof sessions?.binding !== 'function' || !uiConv?.input?.for) return false
    const binding = sessions.binding(sessionId)
    if (!binding?.ctx) return false
    const input = uiConv.input.for(binding.ctx)
    if (!input) return false

    const finishSuccess = () => {
      if (typeof input.focus === 'function') input.focus()
      if (openFilePicker) {
        try {
          if (typeof input.pickFiles === 'function' && (typeof input.canPickFiles !== 'function' || input.canPickFiles())) {
            input.pickFiles()
          } else if (typeof uiConv.input.pickFiles === 'function' && (typeof uiConv.input.canPickFiles !== 'function' || uiConv.input.canPickFiles(sessionId))) {
            uiConv.input.pickFiles(sessionId)
          }
        } catch {}
      }
      return true
    }

    const readRefSet = snap => {
      const refs = new Set()
      if (typeof input.getReferences === 'function') {
        for (const r of (input.getReferences() || [])) {
          if (r?.ref) refs.add(r.ref)
        }
      }
      if (Array.isArray(snap?.occurrences)) {
        for (const occ of snap.occurrences) {
          if (occ?.ref) refs.add(occ.ref)
          if (occ?.clipboardText) refs.add(occ.clipboardText)
        }
      }
      return refs
    }
    const initSnap = typeof input.state?.getSnapshot === 'function' ? input.state.getSnapshot() : undefined
    const hasReadableDraft = Boolean(initSnap && typeof initSnap.draft === 'string')
    const existingDraftStr = hasReadableDraft ? initSnap.draft : ''
    const existingRefs = readRefSet(initSnap)

    const stripSeededText = (text, refsSet) => {
      let s = String(text || '')
      if (!refsSet || refsSet.size === 0) return s
      for (const ref of refsSet) {
        if (ref) s = s.replaceAll(ref, '')
      }
      return s.replace(/\s+/gu, ' ').trim()
    }
    const ownedSeed = lastSeededPromptBySession.get(sessionId)
    const ownSeedMatchesRefs = Boolean(
      ownedSeed
      && [...existingRefs].every(ref => existingDraftStr.includes(ref) || ownedSeed.refs.has(ref)),
    )
    const isReplacingOwned = Boolean(
      replaceSeeded
      && hasReadableDraft
      && existingDraftStr
      && ownedSeed
      && stripSeededText(existingDraftStr, ownedSeed.refs) === stripSeededText(ownedSeed.text, ownedSeed.refs)
      && ownSeedMatchesRefs,
    )

    const hasExistingRef = r => existingRefs.has(r.ref) || existingDraftStr.includes(r.ref)
    const uniqueIncoming = []
    if (references.length > 0) {
      if (typeof input.canInsertReferences === 'function' && !input.canInsertReferences()) return false
      const seenIncoming = new Set()
      for (const r of references) {
        if (!r?.ref || seenIncoming.has(r.ref)) continue
        seenIncoming.add(r.ref)
        uniqueIncoming.push(r)
      }
    }
    let freshRefs = isReplacingOwned
      ? uniqueIncoming
      : uniqueIncoming.filter(r => !hasExistingRef(r))

    const hasAddRefs = typeof input.addReferences === 'function'
    const refsAlreadyPresent = references.length > 0 && freshRefs.length === 0
    const bodyPrompt = String(prompt || '').trim()
    const cleanQuote = String(quote?.text || '').trim()
    const quoteAlreadyPresent = Boolean(cleanQuote && hasReadableDraft && existingDraftStr.includes(cleanQuote))
    const canRichQuote = typeof input.insertQuote === 'function'
      || (typeof input.captureInsertion === 'function' && typeof input.insertText === 'function')
    const inlineQuote = (cleanQuote && !quoteAlreadyPresent && !canRichQuote) ? `「${cleanQuote}」` : ''
    const inlineRefs = (!hasAddRefs && freshRefs.length > 0) ? freshRefs.map(r => r.ref).join(' ') : ''
    const inlineParts = [inlineRefs, inlineQuote, bodyPrompt].filter(Boolean)
    const incomingText = (inlineRefs && !inlineQuote && !bodyPrompt)
      ? `${inlineRefs} `
      : inlineParts.join('\n')

    let textOk = false
    let wroteText = false
    let wroteViaSetDraft = false
    let writtenDraftFallback = ''
    const normExisting = normDraft(existingDraftStr)
    const isBoxEmpty = Boolean(hasReadableDraft && !normExisting && existingRefs.size === 0)
    const ownSeedAfterWrite = Boolean(bodyPrompt && !inlineQuote && !cleanQuote && (isReplacingOwned || isBoxEmpty))
    if (incomingText) {
      const normIncoming = normDraft(incomingText)
      const incomingRefSet = new Set(uniqueIncoming.map(r => r.ref))
      const allRefsMatch = uniqueIncoming.every(hasExistingRef)
        && (!isReplacingOwned || ![...(ownedSeed?.refs || [])].some(r => !incomingRefSet.has(r)))
      const isDuplicate = Boolean(
        hasReadableDraft
        && normIncoming
        && normExisting === normIncoming
        && (!isReplacingOwned || allRefsMatch),
      )
      if (isDuplicate) {
        textOk = true
        if (isReplacingOwned && hasAddRefs) freshRefs = []
      } else if (typeof uiConv.input.requestDraftInitialization === 'function') {
        try {
          const res = uiConv.input.requestDraftInitialization(binding, {
            prompt: incomingText,
            whenDraftExists: (isReplacingOwned || isBoxEmpty) ? 'replace' : 'append',
          })
          if (res !== 'blocked') {
            textOk = true
            wroteText = true
          } else {
            return false
          }
        } catch {
          return false
        }
      } else if (typeof input.setDraft === 'function' && hasReadableDraft) {
        // Avoid flattening structured chips or quotes if they live outside snap.draft.
        const hasOpaqueRefs = [...existingRefs].some(ref => !existingDraftStr.includes(ref))
          || (Array.isArray(initSnap?.quotes) && initSnap.quotes.length > 0)
        if (hasOpaqueRefs) return false
        try {
          const nextDraft = (isReplacingOwned || isBoxEmpty)
            ? incomingText
            : `${existingDraftStr}${existingDraftStr.endsWith('\n') ? '' : '\n'}${incomingText}`
          input.setDraft(nextDraft)
          textOk = true
          wroteText = true
          wroteViaSetDraft = true
          writtenDraftFallback = nextDraft
        } catch {
          return false
        }
      } else {
        return false
      }
    }

    let wroteQuote = false
    let quoteAdded = quoteAlreadyPresent || Boolean(inlineQuote && textOk)
    const tryRichQuote = () => {
      if (!cleanQuote || quoteAdded) return
      if (typeof input.insertQuote === 'function') {
        try {
          const summaryObj = typeof quote.summary === 'object' && quote.summary
            ? quote.summary
            : quote.summary
              ? { label: quote.label || 'JD', title: quote.summary, body: quote.body || quote.text }
              : undefined
          if (input.insertQuote(quote.text, summaryObj)) {
            quoteAdded = true
            wroteQuote = true
            return
          }
        } catch {}
      }
      if (typeof input.captureInsertion === 'function' && typeof input.insertText === 'function') {
        try {
          const span = input.captureInsertion()
          if (input.insertText(`${quote.text} `, span)) {
            quoteAdded = true
            wroteQuote = true
          }
        } catch {}
      }
    }

    // Without requestDraftInitialization, abort cleanly before mutating addReferences if rich quote fails.
    if (cleanQuote && !quoteAdded && canRichQuote && !wroteText && hasAddRefs && typeof uiConv.input.requestDraftInitialization !== 'function') {
      tryRichQuote()
      if (!quoteAdded) return false
    }

    // Add structured chips and quotes AFTER requestDraftInitialization so 'replace' never wipes them out.
    let refsAdded = false
    if (freshRefs.length > 0 && hasAddRefs) {
      try {
        refsAdded = Boolean(input.addReferences(freshRefs.map(ref => ({
          source: 'niuma-workbench',
          ref: ref.ref,
          label: ref.label,
          appearance: 'file',
          clipboardText: ref.ref,
        }))))
      } catch {}
    }

    tryRichQuote()

    let inlineDegradedRefs = false
    let inlineDegradedQuote = false
    const degradedRefsText = freshRefs.map(r => r.ref).join(' ')
    const degradedQuoteText = cleanQuote ? `「${cleanQuote}」` : ''
    const didMutate = wroteText || refsAdded || wroteQuote
    if (didMutate) {
      const needRefsFallback = freshRefs.length > 0 && hasAddRefs && !refsAdded
      const needQuoteFallback = Boolean(cleanQuote && !quoteAdded)
      const pendingParts = [
        needRefsFallback ? degradedRefsText : '',
        needQuoteFallback ? degradedQuoteText : '',
      ].filter(Boolean)
      if (pendingParts.length > 0) {
        const addedRefsThisCall = refsAdded ? freshRefs.map(r => r.ref) : []
        const writeAppendFallback = extraText => {
          if (!extraText) return false
          if (typeof uiConv.input.requestDraftInitialization === 'function') {
            try {
              return uiConv.input.requestDraftInitialization(binding, {
                prompt: extraText,
                whenDraftExists: 'append',
              }) !== 'blocked'
            } catch {
              return false
            }
          }
          if (typeof input.setDraft === 'function' && hasReadableDraft) {
            try {
              const curSnap = input.state?.getSnapshot?.()
              const cur = typeof curSnap?.draft === 'string' ? curSnap.draft : ''
              const curHasWritten = Boolean(
                cur
                && writtenDraftFallback
                && (cur !== existingDraftStr || existingDraftStr === writtenDraftFallback)
                && cur.startsWith(writtenDraftFallback)
                && addedRefsThisCall.every(ref => cur.includes(ref)),
              )
              const baseDraft = wroteViaSetDraft ? (curHasWritten ? cur : writtenDraftFallback) : cur
              if (baseDraft.includes(extraText)) return true
              const curRefs = readRefSet(curSnap)
              if (
                wroteQuote
                || (Array.isArray(curSnap?.quotes) && curSnap.quotes.length > 0)
                || [...curRefs, ...addedRefsThisCall].some(ref => !baseDraft.includes(ref))
              ) {
                return false
              }
              const nextDraft = baseDraft ? `${baseDraft}${baseDraft.endsWith('\n') ? '' : '\n'}${extraText}` : extraText
              input.setDraft(nextDraft)
              wroteViaSetDraft = true
              writtenDraftFallback = nextDraft
              return true
            } catch {
              return false
            }
          }
          return false
        }
        if (writeAppendFallback(pendingParts.join('\n'))) {
          if (needRefsFallback) {
            refsAdded = true
            inlineDegradedRefs = true
          }
          if (needQuoteFallback) {
            quoteAdded = true
            inlineDegradedQuote = true
          }
        }
      }
    }

    const trackedSegments = []
    if (textOk && bodyPrompt) trackedSegments.push(bodyPrompt)
    if (inlineDegradedRefs && degradedRefsText) trackedSegments.push(degradedRefsText)
    if (inlineDegradedQuote && degradedQuoteText) trackedSegments.push(degradedQuoteText)
    if (trackedSegments.length > 0 && Array.isArray(sourceIds) && sourceIds.length > 0) {
      trackSeededDraft(sessionId, trackedSegments.join('\n'), sourceIds)
    }
    const ok = didMutate || (
      (!incomingText || textOk)
      && (freshRefs.length === 0 || !hasAddRefs || refsAdded)
      && (!cleanQuote || quoteAdded)
      && (textOk || refsAdded || quoteAdded || (refsAlreadyPresent && !incomingText && !cleanQuote))
    )
    if (ok && ownSeedAfterWrite) {
      // Accept postDraft only when it reflects fallbackSeedText (protects against deferred snapshot updates & degraded inline refs).
      const fallbackSeedText = (wroteViaSetDraft && writtenDraftFallback)
        ? writtenDraftFallback
        : (inlineDegradedRefs && degradedRefsText ? `${incomingText}\n${degradedRefsText}` : incomingText)
      const postDraft = typeof input.state?.getSnapshot === 'function' ? input.state.getSnapshot()?.draft : undefined
      const postDraftApplied = typeof postDraft === 'string'
        && (!existingDraftStr || postDraft !== existingDraftStr || existingDraftStr === fallbackSeedText)
        && (!fallbackSeedText || normDraft(postDraft).startsWith(normDraft(fallbackSeedText)))
      lastSeededPromptBySession.set(sessionId, {
        text: postDraftApplied ? postDraft : fallbackSeedText,
        refs: new Set((hasAddRefs && !inlineDegradedRefs) ? uniqueIncoming.map(r => r.ref) : []),
      })
    } else if (didMutate) {
      lastSeededPromptBySession.delete(sessionId)
    }
    return ok ? finishSuccess() : false
  }

  const sendJobsToChat = (jobs = [], { sessionId = '', prompt = '' } = {}) => {
    const picked = (Array.isArray(jobs) ? jobs : []).slice(0, 5).filter(j => j?.id)
    if (picked.length === 0) return false
    const hasPrompt = Boolean(String(prompt || '').trim())
    if (hasPrompt) {
      void request('inspector-action', { type: 'select-jobs', jobIds: picked.map(j => j.id) }, undefined, { locale: getActiveLocale() }).catch(() => {})
    }
    const refs = picked.map(job => ({
      ref: formatJobMention(job),
      label: [job.company, job.title].filter(Boolean).join(' · ') || job.id,
    }))
    const sr = getService(ctx, 'sidebarRight')
    const layout = getService(ctx, 'layout')
    const targetSessionId = sessionId || sr?.mounted?.getSnapshot?.() || ''
    if (targetSessionId && insertIntoSession(targetSessionId, { references: refs, prompt })) {
      if (hasPrompt) {
        try { layout?.selectPanel?.(null) } catch {}
        openWorkbench({ tab: 'jobs', jobIds: picked.map(j => j.id) })
      }
      return true
    }
    const ws = getService(ctx, 'uiWorkspace')
    const promptText = [refs.map(r => r.ref).join(' '), String(prompt || '').trim()].filter(Boolean).join('\n') || `${refs.map(r => r.ref).join(' ')} `
    if (typeof ws?.startSession === 'function') {
      ws.startSession(undefined, { prompt: promptText, whenDraftExists: 'keep' })
      if (hasPrompt) {
        try { layout?.selectPanel?.(null) } catch {}
        window.setTimeout(() => openWorkbench({ tab: 'jobs', jobIds: picked.map(j => j.id) }), 120)
      }
      return true
    }
    return false
  }

  const quoteJobToChat = (job, quoteText, { sessionId = '', prompt = '' } = {}) => {
    const text = String(quoteText || '').trim()
    if (!job?.id || !text) return false
    const ref = formatJobMention(job)
    const label = [job.company, job.title].filter(Boolean).join(' · ') || job.id
    const targetSid = sessionId || getService(ctx, 'sidebarRight')?.mounted?.getSnapshot?.() || ''
    const quoteLabel = translate(getActiveLocale(), 'jobDetail.jdQuoteLabel')
    const cleanPrompt = String(prompt || '').trim()
    if (targetSid && insertIntoSession(targetSid, {
      references: [{ ref, label }],
      quote: { label: quoteLabel, title: label, text },
      ...(cleanPrompt ? { prompt: cleanPrompt } : {}),
    })) {
      return true
    }
    const ws = getService(ctx, 'uiWorkspace')
    const fallbackPrompt = `${ref} 「${text}」${cleanPrompt ? ` ${cleanPrompt}` : ''}`.trim()
    if (typeof ws?.startSession === 'function') {
      ws.startSession(undefined, { prompt: fallbackPrompt, whenDraftExists: 'keep' })
      return true
    }
    return false
  }

  const sendPrompt = (payload, { sessionId = '' } = {}) => {
    const isObj = Boolean(payload && typeof payload === 'object')
    const clean = String(isObj ? (payload.prompt ?? payload.text ?? '') : (payload || '')).trim()
    const resume = isObj ? payload.resume : null
    const quote = isObj ? payload.quote : null
    const refs = []
    if (resume?.id) {
      refs.push({
        ref: formatResumeMention(resume),
        label: resume.title || resume.id,
      })
    }
    const seenJobIds = new Set()
    const jobInputs = [
      ...(isObj && payload.job ? [payload.job] : []),
      ...(isObj && Array.isArray(payload.jobs) ? payload.jobs : []),
    ]
    for (const item of jobInputs) {
      if (!item?.id || seenJobIds.has(item.id)) continue
      seenJobIds.add(item.id)
      refs.push({
        ref: formatJobMention(item),
        label: [item.company, item.title].filter(Boolean).join(' · ') || item.id,
      })
      if (seenJobIds.size >= 5) break
    }
    const sourceIds = isObj && Array.isArray(payload.sourceIds)
      ? payload.sourceIds.map(id => String(id || '').trim()).filter(Boolean)
      : []
    const replaceSeeded = Boolean(isObj && payload.replaceSeeded)
    const openFilePicker = Boolean(isObj && payload.openFilePicker)
    if (!clean && refs.length === 0 && !quote) return false
    const targetSid = sessionId || getService(ctx, 'sidebarRight')?.mounted?.getSnapshot?.() || ''
    if (targetSid && insertIntoSession(targetSid, { references: refs, quote, prompt: clean, sourceIds, replaceSeeded, openFilePicker })) {
      return true
    }
    const ws = getService(ctx, 'uiWorkspace')
    const fallbackPrompt = [refs.map(r => r.ref).join(' '), quote?.text ? `「${quote.text}」` : '', clean]
      .filter(Boolean)
      .join(' ')
    if (typeof ws?.startSession === 'function') {
      const started = ws.startSession(undefined, { prompt: fallbackPrompt, whenDraftExists: 'keep' })
      if (fallbackPrompt && sourceIds.length > 0) {
        const entry = trackSeededDraft(typeof started === 'string' ? started : '', fallbackPrompt, sourceIds)
        if (started && typeof started.then === 'function' && entry) {
          void started.then(newSid => {
            if (typeof newSid === 'string' && newSid) entry.sessionId = newSid
          }).catch(() => {})
        }
      }
      return true
    }
    return false
  }

  activeBridgeHandle = { sendJobsToChat, quoteJobToChat, openWorkbench, sendPrompt }

  // 1. Register single unified Right Sidebar Tab (`sidebarRightTabs` + `sidebar.right.pane.tab`)
  if (typeof ctx?.inject === 'function') {
    const stopSidebar = ctx.inject(['slots', 'sidebarRightTabs'], scope => {
      const t = (key, vars) => translate(getActiveLocale(), key, vars)
      const tabs = scope.sidebarRightTabs
      const d1 = tabs.register({
        id: WORKBENCH_TAB_ID,
        kind: WORKBENCH_KIND,
        priority: 'extension',
        keepMounted: true,
        title: () => t('workbench.sidebarTitle'),
        guide: [{
          id: 'niuma-workbench',
          order: 70,
          icon: BrokerGuideIcon,
          title: () => t('workbench.sidebarTitle'),
          description: () => t('workbench.guideWorkbenchDesc'),
        }],
      })

      const WorkbenchTabBody = ({ sessionId: slotSessionId, useTabInfo }) => {
        const info = typeof useTabInfo === 'function' ? useTabInfo() : null
        const visible = info ? Boolean(info.tab?.visible) : true
        const sessionId = slotSessionId || info?.tab?.sessionId || getService(ctx, 'sidebarRight')?.mounted?.getSnapshot?.() || ''
        const [localNav, setLocalNav] = React.useState(() => {
          const p = info?.tab?.navigation?.params
          if (p && typeof p === 'object' && (p.tab || p.jobIds || p.resumeId || p.drawer || p.resetSelection || p.focusNotes)) {
            return {
              seq: 0,
              tab: p.tab === 'insights' ? 'insights' : p.tab === 'jobs' ? 'jobs' : 'resume',
              jobIds: Array.isArray(p.jobIds) ? p.jobIds : null,
              resumeId: String(p.resumeId || ''),
              drawer: p.drawer === 'pending-imports' || p.drawer === 'library' ? p.drawer : '',
              resetSelection: Boolean(p.resetSelection),
              focusNotes: Boolean(p.focusNotes),
            }
          }
          return (sessionId && navBySession.get(sessionId)) || null
        })
        React.useEffect(() => {
          const onNav = (targetSid, next) => {
            if (!targetSid || !sessionId || targetSid === sessionId) setLocalNav(next)
          }
          navListeners.add(onNav)
          return () => navListeners.delete(onNav)
        }, [sessionId])

        const handleSendPrompt = payload => sendPrompt(payload, { sessionId })

        return (
          <I18nProvider>
            <SidebarWorkbench
              visible={visible}
              navState={localNav}
              renderFullPanel={renderFullWorkbench}
              onSendPrompt={handleSendPrompt}
            />
          </I18nProvider>
        )
      }

      const s1 = scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
        name: 'sidebar.right.pane.tab', key: WORKBENCH_TAB_ID,
      }, WorkbenchTabBody))

      return () => {
        for (const fn of [s1, d1]) {
          try { if (typeof fn === 'function') fn(); else fn?.dispose?.() } catch {}
        }
      }
    })
    if (typeof stopSidebar === 'function') disposers.push(stopSidebar)

    // 2. Register '@' source + sent inline chip renderer (`ctx.inputTriggers` + `ctx.uiConversation`)
    const stopRefs = ctx.inject(['inputTriggers', 'uiConversation', 'slots'], scope => {
      const source = {
        trigger: '@',
        name: 'niuma-workbench',
        order: 6,
        showGroupTitle: true,
        async candidates(_session, { query, signal }) {
          try {
            const res = await request(`inspector?view=picker&q=${encodeURIComponent(query || '')}`, null, signal, { locale: getActiveLocale() })
            if (signal?.aborted) return []
            const jobRows = (res.jobs || []).slice(0, 6).map(j => ({
              name: `niuma-job:${j.id}`,
              label: `${j.company ? `${j.company} · ` : ''}${j.title}`,
              description: [j.location, j.stageLabel].filter(Boolean).join(' · '),
              section: translate(getActiveLocale(), 'workbench.tabJobs'),
              value: formatJobMention(j),
            }))
            const resumeRows = (res.resumes || []).slice(0, 3).map(r => ({
              name: `niuma-resume:${r.id}`,
              label: r.title,
              description: r.status === 'approved' ? translate(getActiveLocale(), 'workbench.approved') : translate(getActiveLocale(), 'workbench.pending'),
              section: translate(getActiveLocale(), 'workbench.tabResume'),
              value: formatResumeMention(r),
            }))
            return [...jobRows, ...resumeRows]
          } catch {
            return []
          }
        },
        onPick({ candidate }) {
          if (!candidate?.value) return undefined
          return {
            insert: {
              source: 'niuma-workbench',
              ref: candidate.value,
              label: candidate.label || candidate.name,
              appearance: 'file',
              clipboardText: candidate.value,
            },
          }
        },
        openReference(_session, { ref }) {
          const hit = nextMention(ref, 0)
          if (!hit) return false
          if (hit.data.kind === 'niuma-job') {
            void request('inspector-action', { type: 'select-jobs', jobIds: [hit.data.entityId] }, undefined, { locale: getActiveLocale() })
            return openWorkbench({ tab: 'jobs', jobIds: [hit.data.entityId] })
          }
          if (hit.data.kind === 'niuma-resume') {
            void request('inspector-action', { type: 'select-resume', resumeId: hit.data.entityId }, undefined, { locale: getActiveLocale() })
            return openWorkbench({ tab: 'resume', resumeId: hit.data.entityId })
          }
          return false
        },
        codec: {
          clipboardText: ref => ref,
          serialize: ref => Promise.resolve(ref),
        },
      }
      const dSrc = scope.inputTriggers.registerSource(source)
      const dRule = scope.uiConversation.userText.register({
        id: 'niuma-workbench',
        order: 25,
        match: (text, from) => nextMention(text, from),
      })
      const ChipComp = ({ node, raw, data }) => {
        const info = node?.data ?? data
        const isResume = info?.kind === 'niuma-resume'
        return (
          <button
            type="button"
            className="ca-sb-inline-chip"
            data-kind={info?.kind || ''}
            onClick={() => {
              if (info?.kind === 'niuma-job') {
                void request('inspector-action', { type: 'select-jobs', jobIds: [info.entityId] }, undefined, { locale: getActiveLocale() })
                  .then(() => { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('niuma:inspector-bump')) })
                  .catch(() => {})
                openWorkbench({ tab: 'jobs', jobIds: [info.entityId], userInitiated: true })
              } else if (info?.kind === 'niuma-resume') {
                void request('inspector-action', { type: 'select-resume', resumeId: info.entityId }, undefined, { locale: getActiveLocale() })
                  .then(() => { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('niuma:inspector-bump')) })
                  .catch(() => {})
                openWorkbench({ tab: 'resume', resumeId: info.entityId, userInitiated: true })
              }
            }}
          >
            {isResume ? <ResumeChipBadge /> : <JobChipBadge />}
            <span className="ca-sb-inline-chip-text">{info?.label || info?.raw || raw}</span>
          </button>
        )
      }
      const dChip = scope.slots.inject('conversation.user.text.node', () => scope.slots.register({
        name: 'conversation.user.text.node', key: 'niuma-workbench', priority: 100,
      }, ChipComp))
      return () => {
        for (const fn of [dChip, dRule, dSrc]) {
          try { if (typeof fn === 'function') fn(); else fn?.dispose?.() } catch {}
        }
      }
    })
    if (typeof stopRefs === 'function') disposers.push(stopRefs)

    // 4. Intent-Driven Right Sidebar Auto-Routing & Left Turn Artifact Cards
    const autoOpenedCalls = new Set()
    const recentCallNames = new Map()
    const stopIntentSync = ctx.inject(['uiConversation', 'sessions', 'slots'], scope => {
      const def = {
        kind: 'niuma-workbench-artifact',
        target: 'chat',
        match: event => {
          if (event.type === 'tool/call') {
            const cid = String(event.data?.callId || '')
            const tname = String(event.data?.name || '')
            if (cid && tname) {
              if (recentCallNames.size > 256) recentCallNames.clear()
              recentCallNames.set(cid, tname)
            }
            return null
          }
          if (event.type !== 'tool/result' && event.type !== 'tool/ptc-dispatch') return null
          const d = event.data
          if (!d || typeof d !== 'object') return null
          if (event.type === 'tool/result' && d.message?.isError === true) return null
          const meta = d.meta
          const callId = String(d.message?.source?.callId || d.message?.toolCallId || d.callId || d.subCallId || '')
          if (!callId) return null
          const toolName = String(d.name || d.message?.source?.toolName || recentCallNames.get(callId) || '')
          const intent = meta?.niumaWorkbench ? meta.intent : WORKBENCH_TOOL_INTENTS.get(toolName)
          if (!intent) return null
          return { id: callId, role: 'start' }
        },
        start: (context, match) => {
          const d = match?.event?.data || {}
          const meta = d.meta || {}
          const cid = String(d.message?.source?.callId || d.message?.toolCallId || d.callId || d.subCallId || context?.id || match?.id || '')
          const tname = String(d.name || d.message?.source?.toolName || recentCallNames.get(cid) || '')
          const action = String(
            meta.action || (
              tname === 'career_broker_note_job_fact' ? 'job-note'
                : tname === 'career_broker_import_opportunity' ? 'staged-jobs'
                  : tname === 'career_broker_record_work_win' ? 'work-win'
                    : tname === 'career_broker_save_resume_draft' ? 'resume-draft'
                      : tname === 'career_broker_register_ats_board' ? 'ats-board' : ''
            ),
          )
          return {
            callId: cid,
            intent: meta.intent || WORKBENCH_TOOL_INTENTS.get(tname) || 'jobs',
            action,
            title: meta.title || '',
            resumeId: String(meta.resumeId || ''),
            jobId: String(meta.jobId || ''),
            jobIds: Array.isArray(meta.jobIds) ? meta.jobIds.map(String).filter(Boolean) : [],
            criteria: String(meta.criteria || ''),
            verdict: String(meta.verdict || ''),
            watchouts: Array.isArray(meta.watchouts) ? meta.watchouts.map(String).filter(Boolean) : [],
            jobLabel: String(meta.jobLabel || ''),
            summaryText: String(meta.summaryText || ''),
            txId: String(meta.txId || ''),
            logId: String(meta.logId || ''),
            count: Number(meta.count || meta.acceptedCount || 0),
            pendingCount: Number(meta.pendingCount || 0),
            hasWorkbenchMeta: Boolean(meta?.niumaWorkbench),
          }
        },
        update: c => c.state,
        buildViewNode: c => {
          const data = c.state
          if (!data) return null
          return {
            key: c.key,
            kind: 'niuma-workbench-artifact',
            id: c.id,
            target: 'chat',
            anchorSeq: (c.start ?? c.matches[0])?.event?.seq ?? 0,
            location: (c.start ?? c.matches[0])?.location,
            visibility: 'hidden',
            data,
          }
        },
      }
      const dEv = scope.uiConversation.events.register(def)

      const TurnArtifacts = ({ turn, sessionId }) => {
        const [items, setItems] = React.useState([])
        const [undoneCalls, setUndoneCalls] = React.useState({})
        const [staleCalls, setStaleCalls] = React.useState({})
        const [undoBusyId, setUndoBusyId] = React.useState('')
        const [sidebarForeground, setSidebarForeground] = React.useState(() => (
          Boolean(sessionId && getService(ctx, 'sidebarRight')?.mounted?.getSnapshot?.() === sessionId)
        ))
        React.useEffect(() => {
          const sr = getService(ctx, 'sidebarRight')
          const syncMounted = () => setSidebarForeground(Boolean(sessionId && sr?.mounted?.getSnapshot?.() === sessionId))
          syncMounted()
          const unsubMounted = typeof sr?.mounted?.subscribe === 'function' ? sr.mounted.subscribe(syncMounted) : null
          if (!sessionId || !turn?.turn) return () => { try { unsubMounted?.() } catch {} }
          try {
            const binding = scope.sessions.binding(sessionId)
            const chat = binding ? scope.uiConversation.binding(binding).target('chat') : null
            const src = chat?.getSnapshot?.()?.nodes?.turnDataSource?.(Number(turn.turn), 'niuma-workbench-artifact')
            if (!src) return () => { try { unsubMounted?.() } catch {} }
            const sync = () => {
              const list = src.getSnapshot?.() || []
              setItems(list)
              const latest = list[list.length - 1]
              if (latest && !autoOpenedCalls.has(latest.callId)) {
                autoOpenedCalls.add(latest.callId)
                const mountedId = getService(ctx, 'sidebarRight')?.mounted?.getSnapshot?.()
                const isForeground = Boolean(mountedId && mountedId === sessionId)
                const sheetOpen = typeof document?.querySelector === 'function' && Boolean(document.querySelector('.ca-in-sidebar .ca-source-sheet'))
                if (typeof window !== 'undefined') {
                  window.dispatchEvent(new CustomEvent('niuma:inspector-bump'))
                  if (latest.action === 'job-note' && latest.jobId) {
                    window.dispatchEvent(new CustomEvent('niuma:job-note-flash', { detail: { jobId: latest.jobId, at: Date.now() } }))
                  }
                  if (Number(latest.count || 0) > 0 || latest.action === 'staged-jobs' || latest.action === 'work-win' || latest.action === 'resume-draft' || latest.action === 'ats-board' || latest.action === 'job-note') {
                    window.dispatchEvent(new CustomEvent('niuma:workspace-reload', {
                      detail: { resumeId: isForeground && !sheetOpen ? (latest.resumeId || '') : '' },
                    }))
                  }
                }
                if (isForeground && !sheetOpen && latest.action !== 'job-note' && latest.intent !== 'insights' && latest.action !== 'read-insights') {
                  const drawer = latest.action === 'staged-jobs' && Number(latest.count || 0) > 0
                    ? 'pending-imports'
                    : latest.action === 'work-win' ? 'library' : ''
                  openWorkbench({
                    sessionId,
                    tab: latest.intent === 'resume' ? 'resume' : 'jobs',
                    resumeId: latest.resumeId || '',
                    drawer,
                    resetSelection: !latest.resumeId,
                  })
                }
              }
            }
            sync()
            const unsubSrc = src.subscribe?.(sync)
            return () => {
              try { unsubSrc?.() } catch {}
              try { unsubMounted?.() } catch {}
            }
          } catch {
            return () => { try { unsubMounted?.() } catch {} }
          }
        }, [turn?.turn, sessionId])

        const handleUndoNote = async card => {
          if (!card?.jobId || undoneCalls[card.callId] || staleCalls[card.callId] || undoBusyId === card.callId) return
          setUndoBusyId(card.callId)
          try {
            const res = await request('inspector-action', {
              type: 'undo-job-note',
              jobId: card.jobId,
              txId: card.txId || '',
              logId: card.logId || '',
            }, undefined, { locale: getActiveLocale() })
            if (res?.result?.stale) {
              setStaleCalls(cur => ({ ...cur, [card.callId]: true }))
              return
            }
            if (res?.result?.undone) {
              setUndoneCalls(cur => ({ ...cur, [card.callId]: true }))
            }
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('niuma:inspector-bump'))
              window.dispatchEvent(new CustomEvent('niuma:workspace-reload', { detail: {} }))
            }
          } catch {
            // Undo failure leaves card enabled for retry
          } finally {
            setUndoBusyId(cur => (cur === card.callId ? '' : cur))
          }
        }

        const summaryCards = React.useMemo(
          () => summarizeTurnArtifacts(items).filter(card => !(card.syncOnly && sidebarForeground)),
          [items, sidebarForeground],
        )
        if (!summaryCards.length) return null
        return (
          <div className="ca-sb-turn-cards">
            {summaryCards.map(card => {
              if (card.action === 'job-note' && !card.syncOnly) {
                const isUndone = Boolean(undoneCalls[card.callId])
                const isStale = Boolean(staleCalls[card.callId])
                const noteText = isUndone
                  ? translate(getActiveLocale(), 'jobNotes.turnCardUndone', { job: card.jobLabel || card.jobId })
                  : Number(card.count || 0) > 0
                    ? translate(getActiveLocale(), 'jobNotes.turnCardSaved', {
                        job: card.jobLabel || card.jobId,
                        summary: card.summaryText || '',
                      })
                    : translate(getActiveLocale(), 'jobNotes.turnCardConflict', {
                        job: card.jobLabel || card.jobId,
                      })
                return (
                  <div key={card.callId} className="ca-sb-turn-card is-job-note">
                    <span className="ca-sb-turn-card-icon" aria-hidden="true"><BrokerBrandEmblem size={14} /></span>
                    <span className="ca-sb-turn-card-label">{noteText}</span>
                    <span className="ca-sb-turn-note-actions">
                      {Number(card.count || 0) > 0 && card.jobId && (
                        <button
                          type="button"
                          className="ca-sb-turn-inline-btn"
                          disabled={isUndone || isStale || undoBusyId === card.callId}
                          onClick={() => void handleUndoNote(card)}
                        >
                          {isUndone
                            ? translate(getActiveLocale(), 'jobNotes.undone')
                            : isStale
                              ? translate(getActiveLocale(), 'jobNotes.undoStale')
                              : translate(getActiveLocale(), 'jobNotes.undo')}
                        </button>
                      )}
                      {card.jobId && (
                        <button
                          type="button"
                          className="ca-sb-turn-inline-btn is-primary"
                          onClick={() => openWorkbench({
                            sessionId,
                            tab: 'jobs',
                            jobIds: [card.jobId],
                            focusNotes: true,
                            userInitiated: true,
                          })}
                        >
                          {translate(getActiveLocale(), 'jobNotes.editBtn')}
                        </button>
                      )}
                    </span>
                  </div>
                )
              }
              const targetTab = card.intent === 'resume' ? 'resume' : (card.intent === 'insights' || card.action === 'read-insights') ? 'insights' : 'jobs'
              const targetDrawer = card.action === 'staged-jobs' && !card.syncOnly
                ? 'pending-imports'
                : card.action === 'work-win' && !card.syncOnly ? 'library' : ''
              const labelText = card.syncOnly
                ? translate(getActiveLocale(), targetTab === 'resume' ? 'workbench.turnCardResumeSync' : targetTab === 'insights' ? 'nav.insights' : 'workbench.turnCardJobsSync')
                : card.action === 'staged-jobs'
                  ? translate(getActiveLocale(), 'workbench.turnCardStagedJobs', { count: card.count || 0 })
                  : card.action === 'work-win'
                    ? translate(getActiveLocale(), 'workbench.turnCardWorkWin')
                    : card.action === 'resume-draft'
                      ? translate(getActiveLocale(), 'workbench.turnCardResumeDraft', { title: card.title || translate(getActiveLocale(), 'common.baseResume') })
                      : targetTab === 'resume'
                        ? translate(getActiveLocale(), 'workbench.turnCardResume', { count: card.count || 0 })
                        : translate(getActiveLocale(), 'workbench.turnCardJobs', { count: card.count || 0 })
              const ctaKey = !card.syncOnly && card.action === 'staged-jobs'
                ? 'workbench.reviewStagedJobsCta'
                : !card.syncOnly && card.action === 'work-win'
                  ? 'workbench.reviewWorkWinCta'
                  : !card.syncOnly && card.action === 'resume-draft'
                    ? 'workbench.reviewResumeDraftCta'
                    : 'workbench.openRight'
              const jobIdsList = Array.isArray(card.jobIds) ? card.jobIds.filter(Boolean) : []
              const handleReplayClick = () => {
                if (targetTab === 'jobs' && jobIdsList.length > 0) {
                  void request('inspector-action', {
                    type: 'select-jobs',
                    jobIds: jobIdsList,
                    ...(card.criteria ? { criteria: card.criteria } : {}),
                    ...(card.verdict ? { verdict: card.verdict } : {}),
                    ...(Array.isArray(card.watchouts) && card.watchouts.length > 0 ? { watchouts: card.watchouts } : {}),
                  }, undefined, { locale: getActiveLocale() })
                    .then(() => { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('niuma:inspector-bump')) })
                    .catch(() => {})
                }
                openWorkbench({
                  sessionId,
                  tab: targetTab,
                  drawer: targetDrawer,
                  jobIds: targetTab === 'jobs' && jobIdsList.length > 0 ? jobIdsList : null,
                  resumeId: card.resumeId || '',
                  resetSelection: targetTab === 'jobs' ? jobIdsList.length !== 1 : !card.resumeId,
                  userInitiated: true,
                })
                if (typeof window !== 'undefined' && targetTab === 'jobs') {
                  window.dispatchEvent(new CustomEvent('niuma:reveal-compare', { detail: { at: Date.now() } }))
                }
              }
              return (
                <button
                  type="button"
                  key={card.callId}
                  className={`ca-sb-turn-card${card.syncOnly ? ' is-quiet' : ''}`}
                  onClick={handleReplayClick}
                >
                  <span className="ca-sb-turn-card-icon" aria-hidden="true"><BrokerBrandEmblem size={14} /></span>
                  <span className="ca-sb-turn-card-label">{labelText}</span>
                  <span className="ca-sb-turn-card-cta">
                    <span>{translate(getActiveLocale(), ctaKey)}</span>
                    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                      <path d="M4.5 2.75 7.75 6 4.5 9.25" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </span>
                </button>
              )
            })}
          </div>
        )
      }

      const dTail = scope.slots.inject('conversation.chat.turnTail', () => scope.slots.register({
        name: 'conversation.chat.turnTail',
        id: 'dsh-niuma-broker/workbench-tail',
        inject: sessionId => ({ sessionId }),
      }, TurnArtifacts))

      return () => {
        try { dTail?.() } catch {}
        try { dEv?.() } catch {}
      }
    })
    if (typeof stopIntentSync === 'function') disposers.push(stopIntentSync)
  }

  const dispose = () => {
    clearSidebarSpotlight()
    activeBridgeHandle = null
    for (const off of disposers.splice(0)) {
      try { off?.() } catch {}
    }
  }
  dispose.sendPrompt = sendPrompt
  return dispose
}
