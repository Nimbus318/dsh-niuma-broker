import React from 'react'
import { Button, SegmentedControl, useDismissOnOutsidePointer, useModalLayer } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  accentToThumbFilter, normalizeResumeStyle, RESUME_ACCENT_SWATCHES, templateDisplayName,
} from '../src/resume-style.mjs'
import { getActiveLocale, useI18n } from './i18n.jsx'
import {
  captureProfileContext,
  checkProfileMismatch,
  isProfileContextCurrent,
  profileRequestHeaders,
  readProfileLocal,
  subscribeProfileChange,
  writeProfileLocal,
} from './profile-storage.js'

const A4_WIDTH = 794
const A4_HEIGHT = 1123
const policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'"
const paperCss = `
  html,body{margin:0;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .rr{margin:0 auto;width:${A4_WIDTH}px}
  .rr-page{width:${A4_WIDTH}px;max-width:${A4_WIDTH}px}
  @page{size:A4;margin:0}
  @media print{
    html,body{background:#fff}
    .rr,.rr-page{width:auto;max-width:100%}
    .rr .rr-page{overflow:visible!important;box-shadow:none!important}
  }
`

function escape(value) {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
}

function paper({ html, css, lang }, title) {
  return `<!doctype html><html lang="${escape(lang || 'zh-CN')}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escape(policy)}"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style>${css.replaceAll('</', '<\\/')}${paperCss}</style></head><body><div class="rr">${html}</div></body></html>`
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.download = filename
  link.href = url
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

function layoutTag(item, t) {
  if (!item) return ''
  return item.columns === 2 ? t('template.double') : t('template.single')
}

export async function exportResumeArtifact({
  kind = 'pdf',
  targetId,
  title = '',
  template = 'onyx',
  style = {},
  text = '',
  cachedHtml = '',
  needsFreshRender = true,
  beforeExport,
  t,
}) {
  if (!targetId) return false
  const reqCtx = captureProfileContext()
  const exportResult = beforeExport ? await beforeExport(targetId) : true
  if (!exportResult || !isProfileContextCurrent(reqCtx)) return false
  const resolvedId = (exportResult && typeof exportResult === 'object' && exportResult.targetId)
    ? exportResult.targetId
    : targetId
  const persistedText = typeof exportResult === 'string'
    ? exportResult
    : (exportResult && typeof exportResult === 'object' && typeof exportResult.text === 'string'
        ? exportResult.text
        : text)
  const safeName = String(title || '').replace(/[\\/:*?"<>|\u0000-\u001f]/gu, '').trim() || t('nav.resume')

  if (kind === 'pdf') {
    const response = await fetch('api/career-agent/export-pdf', {
      method: 'POST', credentials: 'same-origin',
      headers: profileRequestHeaders({ 'content-type': 'application/json', 'x-career-locale': getActiveLocale() }, reqCtx),
      body: JSON.stringify({ id: resolvedId, template, style }),
    })
    if (!response.ok) {
      const failed = await response.json().catch(() => null)
      checkProfileMismatch(response, failed)
      if (!isProfileContextCurrent(reqCtx)) return false
      throw new Error(failed?.error || t('template.pdfFailed'))
    }
    if (!isProfileContextCurrent(reqCtx)) return false
    const blob = await response.blob()
    if (!isProfileContextCurrent(reqCtx)) return false
    triggerDownload(blob, `${safeName}-${template}.pdf`)
    return true
  }

  let html = cachedHtml || ''
  if ((!html || needsFreshRender || resolvedId !== targetId || (persistedText && persistedText !== text)) && persistedText) {
    const response = await fetch('api/career-agent/local-preview', {
      method: 'POST', credentials: 'same-origin',
      headers: profileRequestHeaders({ 'content-type': 'application/json', 'x-career-locale': getActiveLocale() }, reqCtx),
      body: JSON.stringify({ text: persistedText, title, template, style }),
    })
    const data = await response.json().catch(() => null)
    checkProfileMismatch(response, data)
    if (!isProfileContextCurrent(reqCtx)) return false
    if (!response.ok || !data?.ok || !data.result) {
      throw new Error(data?.error || t('template.previewFailed'))
    }
    html = paper(data.result, title)
  }
  if (!html || !isProfileContextCurrent(reqCtx)) return false
  triggerDownload(new Blob([html], { type: 'text/html;charset=utf-8' }), `${safeName}-${template}.html`)
  return true
}

function AppearancePopover({ anchorRef, effectiveStyle, hasCustomStyle, onStyleChange, onStyleReset, onClose }) {
  const { t, locale, bcp47 } = useI18n()
  const panelRef = React.useRef(null)
  const uid = React.useId()
  const fontOptions = React.useMemo(() => [
    { value: 'sans', label: t('template.sans') },
    { value: 'serif', label: t('template.serif') },
  ], [t])
  const densityOptions = React.useMemo(() => [
    { value: 'compact', label: t('template.compact') },
    { value: 'balanced', label: t('template.balanced') },
    { value: 'airy', label: t('template.airy') },
  ], [t])

  const dismissOutside = React.useCallback(next => {
    if (!next) onClose?.()
  }, [onClose])
  useDismissOnOutsidePointer(anchorRef, true, dismissOutside, panelRef)
  useModalLayer(panelRef, true, onClose)

  React.useEffect(() => {
    const onWindowBlur = () => {
      if (document.activeElement?.type === 'color') return
      onClose?.()
    }
    window.addEventListener('blur', onWindowBlur)
    return () => window.removeEventListener('blur', onWindowBlur)
  }, [onClose])

  return <div ref={panelRef} className="ca-popover ca-popover-surface ca-appearance-popover" role="dialog" aria-label={t('template.appearanceAria')}>
    <div className="ca-pop-section">
      <div className="ca-pop-head">
        <span>{t('template.accentColor')}</span>
        {hasCustomStyle && <button type="button" className="ca-text-button" onClick={onStyleReset}>{t('template.resetDefault')}</button>}
      </div>
      <div className="ca-swatch-grid">
        {RESUME_ACCENT_SWATCHES.map(swatch => {
          const active = effectiveStyle.accent.toLowerCase() === swatch.hex.toLowerCase()
          const swLabel = t(`template.swatch.${swatch.id}`) || swatch.label
          return <button key={swatch.id} type="button" className="ca-swatch"
            title={swLabel} aria-label={t('template.accentColorAria', { label: swLabel })} aria-pressed={active}
            style={{ '--swatch': swatch.hex }}
            onClick={() => onStyleChange({ accent: swatch.hex })} />
        })}
        <label className="ca-swatch ca-swatch-custom" title={t('template.customColorTitle')}>
          <input type="color" aria-label={t('template.customColorAria')} value={effectiveStyle.accent}
            onChange={event => onStyleChange({ accent: event.target.value })} />
          <span aria-hidden="true">+</span>
        </label>
      </div>
    </div>

    <div className="ca-pop-section">
      <div className="ca-pop-head"><span>{t('template.fontStyle')}</span></div>
      <SegmentedControl id={`${uid}-font`} label={t('template.fontStyle')} value={effectiveStyle.font}
        options={fontOptions} onChange={font => onStyleChange({ font })} />
    </div>

    <div className="ca-pop-section">
      <div className="ca-pop-head"><span>{t('template.density')}</span></div>
      <SegmentedControl id={`${uid}-density`} label={t('template.density')} value={effectiveStyle.density}
        options={densityOptions} onChange={density => onStyleChange({ density })} />
    </div>
  </div>
}

let cachedTemplatePreviewsPromise = null
function loadTemplatePreviewsChunk() {
  if (typeof __dshAsyncRequire === 'function') {
    if (!cachedTemplatePreviewsPromise) {
      cachedTemplatePreviewsPromise = __dshAsyncRequire('./client.template-previews.js').catch(err => {
        cachedTemplatePreviewsPromise = null
        throw err
      })
    }
    return cachedTemplatePreviewsPromise
  }
  if (typeof globalThis !== 'undefined' && typeof globalThis.__NIUMA_LOAD_TEMPLATE_PREVIEWS__ === 'function') {
    return globalThis.__NIUMA_LOAD_TEMPLATE_PREVIEWS__()
  }
  return Promise.resolve(null)
}

export default function LocalTemplatePaper({
  title, text, templates, beforeExport, playing, previewingUnapplied = false,
  resumeId, pdfSupported = false, retainedHtml, onRenderHtml,
  template: controlledTemplate, onSelectTemplate,
  styleOverrides, onStyleChange, onStyleReset,
  externalExportRef, onExportState,
  onQuoteSelection = null,
}) {
  const { t, locale, bcp47 } = useI18n()
  const layoutOptions = React.useMemo(() => [
    { value: 'all', label: t('template.all') },
    { value: 'single', label: t('template.single') },
    { value: 'double', label: t('template.double') },
  ], [t])
  const template = templates.some(item => item.id === controlledTemplate) ? controlledTemplate : templates[0]?.id
  const [layoutFilter, setLayoutFilter] = React.useState('all')
  const [stripOpen, setStripOpen] = React.useState(() => readProfileLocal('templateStripOpen') === '1')
  React.useEffect(() => subscribeProfileChange(() => {
    setStripOpen(readProfileLocal('templateStripOpen') === '1')
  }), [])
  const [templatePreviews, setTemplatePreviews] = React.useState(null)
  React.useEffect(() => {
    if (!stripOpen || templatePreviews) return undefined
    let cancelled = false
    void loadTemplatePreviewsChunk().then(mod => {
      if (cancelled) return
      const map = mod?.default && typeof mod.default === 'object' ? mod.default : mod
      if (map && typeof map === 'object') setTemplatePreviews(map)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [stripOpen, templatePreviews])
  const [fitPage, setFitPage] = React.useState(true)
  const [zoomed, setZoomed] = React.useState(false)
  const [styleOpen, setStyleOpen] = React.useState(false)
  const [buffers, setBuffers] = React.useState(() => [
    retainedHtml ? { key: '__retained__', html: retainedHtml } : null,
    null,
  ])
  const [activeSlot, setActiveSlot] = React.useState(0)
  const [refreshing, setRefreshing] = React.useState(false)
  const [error, setError] = React.useState('')
  const [rawHeight, setRawHeight] = React.useState(A4_HEIGHT)
  const [stageWidth, setStageWidth] = React.useState(520)
  const [stageHeight, setStageHeight] = React.useState(740)
  const [exporting, setExporting] = React.useState('')
  const [selectionQuote, setSelectionQuote] = React.useState(null)
  const frameRefs = React.useRef([null, null])
  const scrollRef = React.useRef(null)
  const stageRef = React.useRef(null)
  const stripRef = React.useRef(null)
  const appearanceAnchorRef = React.useRef(null)
  const closeStyle = React.useCallback(() => setStyleOpen(false), [])
  const onQuoteRef = React.useRef(onQuoteSelection)
  onQuoteRef.current = onQuoteSelection
  const selectionCleanupRef = React.useRef([null, null])
  const scaleRef = React.useRef(1)
  const scaledWidthRef = React.useRef(A4_WIDTH)

  const toggleStrip = React.useCallback(() => {
    setStripOpen(prev => {
      const next = !prev
      writeProfileLocal('templateStripOpen', next ? '1' : '0')
      return next
    })
  }, [])
  const gallery = React.useRef(null)
  const galleryButton = React.useRef(null)
  const galleryTitle = React.useId()
  const filterId = React.useId()
  const activeSlotRef = React.useRef(activeSlot)
  const buffersRef = React.useRef(buffers)
  activeSlotRef.current = activeSlot
  buffersRef.current = buffers

  const selected = templates.find(item => item.id === template)
  const effectiveStyle = React.useMemo(
    () => normalizeResumeStyle(styleOverrides, template),
    [styleOverrides, template],
  )
  const hasCustomStyle = Boolean(styleOverrides && Object.keys(styleOverrides).length > 0)
  const key = JSON.stringify([title, template, effectiveStyle, text])
  const activeBuffer = buffers[activeSlot]
  const current = activeBuffer?.key === key
  const visibleTemplates = React.useMemo(() => {
    if (layoutFilter === 'single') return templates.filter(item => item.columns === 1)
    if (layoutFilter === 'double') return templates.filter(item => item.columns === 2)
    return templates
  }, [templates, layoutFilter])

  React.useEffect(() => {
    onExportState?.({ ready: current && !error, exporting })
  }, [current, error, exporting, onExportState])

  React.useLayoutEffect(() => {
    const node = stageRef.current
    const scroller = scrollRef.current
    if (!node && !scroller) return
    const measure = () => {
      const w = node?.clientWidth ?? 0
      const h = scroller?.clientHeight ?? 0
      if (w > 120) setStageWidth(prev => Math.abs(prev - w) < 2 ? prev : w)
      if (h > 180) setStageHeight(prev => Math.abs(prev - h) < 2 ? prev : h)
    }
    measure()
    const observer = new ResizeObserver(measure)
    if (node) observer.observe(node)
    if (scroller) observer.observe(scroller)
    return () => observer.disconnect()
  }, [])

  React.useEffect(() => {
    if (!text?.trim() || !template) return
    const visible = activeSlotRef.current
    const other = 1 - visible
    if (buffersRef.current[visible]?.key === key) {
      setRefreshing(false)
      return
    }
    if (buffersRef.current[other]?.key === key) {
      const sheet = frameRefs.current[other]?.contentDocument?.querySelector('.rr')
      if (sheet) {
        const measured = Math.ceil(sheet.getBoundingClientRect().height || A4_HEIGHT)
        setRawHeight(Math.max(A4_HEIGHT, Math.min(A4_HEIGHT * 6, measured)))
      }
      setActiveSlot(other)
      setRefreshing(false)
      return
    }
    const controller = new AbortController()
    const reqCtx = captureProfileContext()
    setRefreshing(true)
    const delay = playing ? 260 : 120
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch('api/career-agent/local-preview', {
          method: 'POST', credentials: 'same-origin', signal: controller.signal,
          headers: profileRequestHeaders({ 'content-type': 'application/json', 'x-career-locale': getActiveLocale() }, reqCtx),
          body: JSON.stringify({ text, title, template, style: effectiveStyle }),
        })
        const data = await response.json().catch(() => null)
        checkProfileMismatch(response, data)
        if (!isProfileContextCurrent(reqCtx) || controller.signal.aborted) return
        if (!response.ok || !data?.ok) throw new Error(data?.error || t('template.previewFailed'))
        const html = paper(data.result, title)
        const nextEntry = { key, html }
        onRenderHtml?.(html)
        setError('')
        const curVisible = activeSlotRef.current
        const curOther = 1 - curVisible
        const existingOtherHtml = buffersRef.current[curOther]?.html
        setBuffers(prev => {
          if (!prev[curVisible]) {
            const copy = [...prev]
            copy[curVisible] = nextEntry
            return copy
          }
          const copy = [...prev]
          copy[curOther] = nextEntry
          return copy
        })
        if (buffersRef.current[curVisible] && existingOtherHtml === html) {
          setActiveSlot(curOther)
          setRefreshing(false)
        }
      } catch (reason) {
        if (!controller.signal.aborted) {
          setError(reason.message || t('template.previewFailed'))
          setRefreshing(false)
        }
      }
    }, delay)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [key, text, title, template, effectiveStyle, playing, onRenderHtml])

  React.useEffect(() => {
    setSelectionQuote(null)
  }, [key, activeSlot])

  React.useEffect(() => () => {
    for (let i = 0; i < 2; i += 1) {
      try { selectionCleanupRef.current[i]?.() } catch {}
      selectionCleanupRef.current[i] = null
    }
  }, [])

  function bindFrameSelection(slot, iframe) {
    try { selectionCleanupRef.current[slot]?.() } catch {}
    selectionCleanupRef.current[slot] = null
    const doc = iframe?.contentDocument
    const win = iframe?.contentWindow
    if (!doc || !win) return
    const syncSelection = () => {
      if (typeof onQuoteRef.current !== 'function') {
        setSelectionQuote(null)
        return
      }
      const sel = win.getSelection?.()
      if (!sel || sel.isCollapsed) {
        setSelectionQuote(null)
        return
      }
      const raw = String(sel.toString() || '').replace(/\s+/gu, ' ').trim()
      if (raw.length < 2) {
        setSelectionQuote(null)
        return
      }
      const range = sel.rangeCount > 0 ? sel.getRangeAt(0) : null
      if (!range) {
        setSelectionQuote(null)
        return
      }
      const r = range.getBoundingClientRect()
      if (!r || (!r.width && !r.height)) {
        setSelectionQuote(null)
        return
      }
      const s = scaleRef.current
      const sw = scaledWidthRef.current
      const left = Math.max(8, Math.min(Math.max(8, sw - 120), (r.left + r.width / 2) * s - 56))
      const top = Math.max(8, r.top * s - 38)
      setSelectionQuote({ text: raw.slice(0, 600), left, top })
    }
    const dismissSelection = () => setSelectionQuote(null)
    const preventLinkNav = event => {
      if (event?.target?.closest?.('a[href]')) event.preventDefault()
    }
    const scroller = scrollRef.current
    doc.addEventListener('mouseup', syncSelection)
    doc.addEventListener('keyup', syncSelection)
    doc.addEventListener('mousedown', dismissSelection)
    doc.addEventListener('click', preventLinkNav)
    scroller?.addEventListener('scroll', dismissSelection, { passive: true })
    selectionCleanupRef.current[slot] = () => {
      doc.removeEventListener('mouseup', syncSelection)
      doc.removeEventListener('keyup', syncSelection)
      doc.removeEventListener('mousedown', dismissSelection)
      doc.removeEventListener('click', preventLinkNav)
      scroller?.removeEventListener('scroll', dismissSelection)
    }
  }

  function handleFrameLoad(slot) {
    const iframe = frameRefs.current[slot]
    const entry = buffersRef.current[slot]
    if (!iframe || !entry) return
    const sheet = iframe.contentDocument?.querySelector('.rr')
    if (sheet) {
      const measured = Math.ceil(sheet.getBoundingClientRect().height || A4_HEIGHT)
      setRawHeight(Math.max(A4_HEIGHT, Math.min(A4_HEIGHT * 6, measured)))
    }
    bindFrameSelection(slot, iframe)
    if (slot !== activeSlotRef.current && entry.key === key) setActiveSlot(slot)
    if (entry.key === key) setRefreshing(false)
  }

  const scrollStrip = direction => {
    const node = stripRef.current
    if (!node) return
    node.scrollBy({ left: direction * Math.max(240, node.clientWidth * 0.72), behavior: 'smooth' })
  }

  const downloadHtml = React.useCallback(async (overrideId) => {
    if (exporting) return
    const reqCtx = captureProfileContext()
    setExporting('html')
    try {
      const targetId = overrideId || resumeId
      const slot = buffersRef.current[activeSlotRef.current]
      const html = slot?.html || ''
      const needsFreshRender = Boolean(!html || previewingUnapplied || slot?.key !== key)
      await exportResumeArtifact({
        kind: 'html',
        targetId,
        title,
        template,
        style: effectiveStyle,
        text,
        cachedHtml: needsFreshRender ? '' : html,
        needsFreshRender,
        beforeExport,
        t,
      })
    } catch (reason) {
      if (isProfileContextCurrent(reqCtx)) setError(reason.message || t('template.previewFailed'))
    } finally { setExporting('') }
  }, [beforeExport, effectiveStyle, exporting, key, previewingUnapplied, resumeId, template, text, title, t])

  const downloadPdf = React.useCallback(async (overrideId) => {
    const targetId = overrideId || resumeId
    if (!targetId || !pdfSupported || exporting) return
    const reqCtx = captureProfileContext()
    setExporting('pdf')
    setError('')
    try {
      await exportResumeArtifact({
        kind: 'pdf',
        targetId,
        title,
        template,
        style: effectiveStyle,
        text,
        beforeExport,
        t,
      })
    } catch (reason) {
      if (isProfileContextCurrent(reqCtx)) setError(reason.message || t('template.pdfFailed'))
    } finally { setExporting('') }
  }, [beforeExport, effectiveStyle, exporting, pdfSupported, resumeId, template, text, title, t])

  React.useImperativeHandle(externalExportRef, () => ({
    downloadPdf,
    downloadHtml,
  }), [downloadPdf, downloadHtml])

  const pageCount = Math.max(1, Math.ceil((rawHeight - 16) / A4_HEIGHT))
  const pageBreaks = Array.from({ length: Math.max(0, pageCount - 1) }, (_, index) => index + 1)
  const fitWidthScale = Math.min(1, Math.max(0.32, (stageWidth - 2) / A4_WIDTH))
  const fitPageScale = Math.min(1, Math.max(0.32, Math.max(260, stageHeight - 36) / rawHeight))
  const narrowZoomMode = !stripOpen && fitWidthScale < 0.68
  const canToggleFit = narrowZoomMode || (!stripOpen && pageCount === 1 && fitPageScale < fitWidthScale - 0.02)
  const isZoomedReading = narrowZoomMode ? zoomed : (!stripOpen && pageCount === 1 && !fitPage)
  React.useEffect(() => {
    if (fitWidthScale >= 0.72 && zoomed) setZoomed(false)
  }, [fitWidthScale, zoomed])
  const scale = narrowZoomMode
    ? (zoomed ? Math.min(1, Math.max(fitWidthScale * 1.45, 0.72)) : (pageCount === 1 && fitPage ? Math.min(fitWidthScale, fitPageScale) : fitWidthScale))
    : ((!stripOpen && pageCount === 1 && fitPage)
        ? Math.min(fitWidthScale, fitPageScale)
        : fitWidthScale)
  const scaledWidth = Math.round(A4_WIDTH * scale)
  const scaledHeight = Math.round(rawHeight * scale)
  scaleRef.current = scale
  scaledWidthRef.current = scaledWidth

  function onGalleryKeyDown(event) {
    const tiles = [...(gallery.current?.querySelectorAll('button[data-template]') ?? [])]
    const currentIndex = tiles.indexOf(document.activeElement)
    if (currentIndex < 0) return
    let next = -1
    if (event.key === 'ArrowRight') next = Math.min(tiles.length - 1, currentIndex + 1)
    else if (event.key === 'ArrowLeft') next = Math.max(0, currentIndex - 1)
    else if (event.key === 'ArrowDown') next = Math.min(tiles.length - 1, currentIndex + 4)
    else if (event.key === 'ArrowUp') next = Math.max(0, currentIndex - 4)
    if (next >= 0 && next !== currentIndex) {
      event.preventDefault()
      tiles[next].focus()
    }
  }

  return <section className="ca-local-paper" data-appearance-open={styleOpen ? 'true' : undefined} aria-label={t('template.paperAria')}>
    <div className="ca-stage-head" data-strip-open={stripOpen ? 'true' : 'false'}>
      <div className="ca-template-tools">
        {selected && <button type="button" className="ca-template-trigger" aria-expanded={stripOpen}
          aria-label={stripOpen ? t('template.collapseStripAria') : t('template.expandStripAria')}
          onClick={toggleStrip}>
          <strong>{templateDisplayName(selected, locale)}</strong>
          <span className="ca-template-spec">{t('template.pagesSpec', { layout: layoutTag(selected, t), count: pageCount })}</span>
          <svg className="ca-template-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M3 4.5 6 7.5l3-3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>}
        {previewingUnapplied && <span className="ca-preview-pending-pill" role="status">
          {t('template.previewPendingBadge')}
        </span>}
        {refreshing && activeBuffer && <span className="ca-preview-sync" role="status" aria-live="polite">
          <i aria-hidden="true" />{t('template.typesetting')}
        </span>}
      </div>

      <div className="ca-template-bar-actions">
        <div className="ca-appearance-anchor" ref={appearanceAnchorRef}>
          <Button variant="outline" size="sm" className="ca-appearance-trigger"
            aria-expanded={styleOpen} disabled={playing}
            onClick={() => setStyleOpen(v => !v)}>
            <span className="ca-color-dot" style={{ background: effectiveStyle.accent }} aria-hidden="true" />
            {t('template.appearance')}
          </Button>
          {styleOpen && <AppearancePopover
            anchorRef={appearanceAnchorRef}
            effectiveStyle={effectiveStyle}
            hasCustomStyle={hasCustomStyle}
            onStyleChange={onStyleChange}
            onStyleReset={onStyleReset}
            onClose={closeStyle}
          />}
        </div>

        {canToggleFit && <Button variant="ghost" size="sm"
          onClick={() => (narrowZoomMode ? setZoomed(v => !v) : setFitPage(v => !v))}
          title={isZoomedReading ? t('template.fitPageTitle') : t('template.zoomInTitle')}>
          {isZoomedReading ? t('template.fitPage') : t('template.zoomIn')}
        </Button>}
      </div>
    </div>

    <div className="ca-template-strip-collapse" data-open={stripOpen ? 'true' : 'false'} aria-hidden={!stripOpen}>
      <div className="ca-template-strip-collapse-inner">
        <div className="ca-template-inline-gallery" data-surface="template-gallery" ref={gallery}>
          <div className="ca-template-inline-gallery-head">
            <SegmentedControl id={filterId} label={t('template.filterColumnsAria')} className="ca-compact-seg"
              value={layoutFilter} options={layoutOptions} onChange={setLayoutFilter} />
            <div className="ca-inline">
              <button type="button" className="ca-text-button" tabIndex={stripOpen ? 0 : -1} onClick={toggleStrip}>
                {t('common.collapse')}
              </button>
            </div>
          </div>
          <div className="ca-template-gallery-grid" role="region" aria-label={t('template.galleryAria')} onKeyDown={onGalleryKeyDown}>
            {visibleTemplates.map(item => {
              const active = item.id === template
              const thumbHex = active ? effectiveStyle.accent : (item.defaultAccent || '#18181b')
              return <button key={item.id} type="button" className="ca-strip-card ca-gallery-grid-card"
                data-template={item.id} data-template-strip={item.id} aria-pressed={active}
                aria-label={t('template.applyTemplateAria', { label: templateDisplayName(item, locale), layout: layoutTag(item, t) })}
                tabIndex={stripOpen ? 0 : -1}
                disabled={playing}
                onClick={() => {
                  onSelectTemplate(item.id)
                  if (stageWidth < 560) {
                    setStripOpen(false)
                    writeProfileLocal('templateStripOpen', '0')
                  }
                }}>
                <span className="ca-strip-thumb">
                  {templatePreviews?.[item.id]
                    ? <img src={templatePreviews[item.id]} alt="" width="240" height="339" loading="lazy" draggable="false"
                        style={{ filter: accentToThumbFilter(thumbHex) }} />
                    : <span className="ca-mini-paper-placeholder" aria-hidden="true">
                        <span className="ca-mini-paper-skeleton">
                          <span className="is-head" />
                          <span className="is-sub" />
                          <span />
                          <span className="is-med" />
                          <span className="is-short" />
                        </span>
                      </span>}
                  {active && <span className="ca-strip-check" aria-hidden="true">✓</span>}
                </span>
                <span className="ca-strip-label">
                  <span>{templateDisplayName(item, locale)}</span>
                  <small>{layoutTag(item, t)}{item.atsSafe ? ' · ATS' : ''}</small>
                </span>
              </button>
            })}
          </div>
        </div>
      </div>
    </div>

    {error && <p className="ca-form-error ca-paper-error" role="alert">{error}</p>}

    <div
      className="ca-paper-stage-scroll"
      ref={scrollRef}
      data-fit-page={!stripOpen && pageCount === 1 && fitPage && !zoomed ? 'true' : undefined}
      data-zoomed={isZoomedReading && scaledWidth > stageWidth ? 'true' : undefined}
    >
      <div className="ca-paper-stage" ref={stageRef}>
        {!activeBuffer && !error && <div className="ca-paper-skeleton" role="status" style={{ width: scaledWidth, height: Math.round(A4_HEIGHT * scale) }}>
          <span>{t('template.rendering', { label: templateDisplayName(selected, locale) })}</span>
        </div>}
        {(buffers[0] || buffers[1]) && <div className="ca-paper-sheet-box"
          style={{ width: scaledWidth, height: scaledHeight }}
          data-refreshing={refreshing || undefined}>
          {[0, 1].map(slot => {
            const entry = buffers[slot]
            if (!entry) return null
            const isVisible = slot === activeSlot
            return <iframe key={slot}
              ref={node => { frameRefs.current[slot] = node }}
              className="ca-local-preview-frame"
              data-buffer-active={isVisible ? 'true' : 'false'}
              aria-hidden={!isVisible || undefined}
              tabIndex={isVisible ? 0 : -1}
              title={isVisible ? t('template.previewFrameTitle') : t('template.previewBufferTitle')}
              sandbox="allow-same-origin"
              referrerPolicy="no-referrer"
              srcDoc={entry.html}
              style={{
                width: A4_WIDTH,
                height: rawHeight,
                transform: `scale(${scale})`,
              }}
              onLoad={() => handleFrameLoad(slot)} />
          })}
          {pageBreaks.map(pageNumber => (
            <div key={pageNumber} className="ca-page-break-guide" aria-hidden="true"
              style={{ top: Math.round(pageNumber * A4_HEIGHT * scale) }}>
              <span>{t('common.pageN', { page: pageNumber + 1 })}</span>
            </div>
          ))}
          {selectionQuote && onQuoteSelection && (
            <button
              type="button"
              className="ca-paper-quote-pill"
              style={{ left: selectionQuote.left, top: selectionQuote.top }}
              onMouseDown={event => event.preventDefault()}
              onClick={() => {
                const quoteText = selectionQuote.text
                setSelectionQuote(null)
                try { frameRefs.current[activeSlot]?.contentWindow?.getSelection?.()?.removeAllRanges?.() } catch {}
                onQuoteSelection(quoteText)
              }}
            >
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M3.5 6.5h3.2v3.2H4.2c-.4 0-.7-.3-.7-.7V6.5Zm0 0c0-1.9 1-3.1 2.8-3.6M9.3 6.5h3.2v3.2H10c-.4 0-.7-.3-.7-.7V6.5Zm0 0c0-1.9 1-3.1 2.8-3.6" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span>{t('workbench.quoteSelectionBtn')}</span>
            </button>
          )}
        </div>}
      </div>
    </div>
  </section>
}
