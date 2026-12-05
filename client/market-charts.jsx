import React from 'react'
import echarts from '../vendor/echarts/echarts.bundle.mjs'

function readTokens(el) {
  const cs = el && typeof window !== 'undefined' ? window.getComputedStyle(el) : null
  const isDark = typeof document !== 'undefined' && (
    document.documentElement.hasAttribute('data-ds-dark-theme')
    || document.body?.hasAttribute?.('data-ds-dark-theme')
  )
  const val = (name, fallback) => (cs?.getPropertyValue(name)?.trim() || fallback)
  return {
    isDark,
    bg: val('--ca-bg', isDark ? '#0b0d11' : '#f8f9fb'),
    cardBg: val('--ca-layer-3', isDark ? '#11141a' : '#ffffff'),
    layer: val('--ca-layer', isDark ? '#171b23' : '#f3f5f8'),
    menuBg: val('--ca-menu-bg', isDark ? 'rgba(20, 24, 32, 0.96)' : 'rgba(255, 255, 255, 0.96)'),
    ink: val('--ca-ink', isDark ? '#eceff4' : '#111827'),
    ink2: val('--ca-ink-2', isDark ? '#cbd5e1' : '#374151'),
    muted: val('--ca-muted', isDark ? '#94a3b8' : '#6b7280'),
    subtle: val('--ca-subtle', isDark ? '#64748b' : '#9ca3af'),
    line: val('--ca-line', isDark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(15, 23, 42, 0.08)'),
    lineSubtle: isDark ? 'rgba(255, 255, 255, 0.05)' : 'rgba(15, 23, 42, 0.05)',
    indigo: isDark ? '#94a3b8' : '#475569',
    accent: isDark ? '#38b2a6' : '#184e4a',
    teal: isDark ? '#2dd4bf' : '#0d9488',
    amber: isDark ? '#fbbf24' : '#d97706',
    slateStroke: isDark ? '#94a3b8' : '#64748b',
    rose: isDark ? '#fb7185' : '#e11d48',
  }
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const BASE_TOOLTIP = tokens => ({
  confine: true,
  backgroundColor: tokens.menuBg,
  borderColor: tokens.line,
  borderWidth: 1,
  borderRadius: 10,
  padding: [9, 12],
  textStyle: { color: tokens.ink, fontSize: 12, lineHeight: 18 },
  extraCssText: 'box-shadow: 0 10px 28px rgba(15, 23, 42, 0.14); backdrop-filter: blur(8px);',
})

function EChartSurface({ option, optionKey = '', smoothUpdate = false, height = 240, onPointClick = null, className = '', ariaLabel = '' }) {
  const boxRef = React.useRef(null)
  const chartRef = React.useRef(null)
  const clickRef = React.useRef(onPointClick)
  const appliedKeyRef = React.useRef('')
  const [themeTick, setThemeTick] = React.useState(0)
  clickRef.current = onPointClick

  React.useEffect(() => {
    const el = boxRef.current
    if (!el || typeof echarts?.init !== 'function') return undefined
    const chart = echarts.init(el, null, { renderer: 'svg' })
    chartRef.current = chart
    appliedKeyRef.current = ''
    const handleClick = params => {
      if (typeof clickRef.current === 'function') clickRef.current(params)
    }
    chart.on('click', handleClick)

    let ro = null
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(() => {
        try { chart.resize() } catch {}
      })
      ro.observe(el)
    }
    let mo = null
    if (typeof MutationObserver === 'function' && typeof document !== 'undefined') {
      mo = new MutationObserver(() => setThemeTick(v => v + 1))
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-ds-dark-theme', 'style'] })
    }
    return () => {
      try { ro?.disconnect() } catch {}
      try { mo?.disconnect() } catch {}
      try { chart.off('click', handleClick) } catch {}
      try { chart.dispose() } catch {}
      if (chartRef.current === chart) chartRef.current = null
    }
  }, [])

  React.useEffect(() => {
    const chart = chartRef.current
    const el = boxRef.current
    if (!chart || !el || !option) return
    const nextSig = optionKey ? `${optionKey}::t${themeTick}` : ''
    if (nextSig && appliedKeyRef.current === nextSig) return
    const isUpdate = Boolean(appliedKeyRef.current)
    appliedKeyRef.current = nextSig || `u${Date.now()}`
    const tokens = readTokens(el)
    const built = typeof option === 'function' ? option(tokens, isUpdate) : option
    if (built) {
      chart.setOption(built, {
        notMerge: !(smoothUpdate && isUpdate),
        lazyUpdate: true,
      })
    }
  }, [option, optionKey, smoothUpdate, themeTick])

  return (
    <div
      ref={boxRef}
      className={className ? `ca-ins-echart ${className}` : 'ca-ins-echart'}
      style={{ width: '100%', height: `${height}px` }}
      role={ariaLabel ? 'img' : undefined}
      aria-label={ariaLabel || undefined}
    />
  )
}

function niceCeiling(raw) {
  const n = Math.max(2, Number(raw || 0))
  if (n <= 10) return Math.ceil(n / 2) * 2
  const mag = 10 ** Math.floor(Math.log10(n))
  const norm = n / mag
  const step = norm <= 1.5 ? 0.25 : norm <= 3 ? 0.5 : 1
  return Math.ceil(norm / step) * step * mag
}

export function MarketTrendChart({
  series = [],
  canShowClosed = false,
  hasClosedBars = false,
  openSnapshotCount = null,
  openNow = null,
  compact = false,
  isEn = false,
  onSelectDay = null,
}) {
  const rows = Array.isArray(series) ? series : []
  const buildOption = React.useCallback((tokens, isUpdate = false) => {
    const labels = rows.map(r => r.label || r.dateKey.slice(5))
    const openVals = rows.map(r => (Number.isFinite(r?.openCount) ? r.openCount : null))
    const validOpenCount = Number.isFinite(openSnapshotCount)
      ? openSnapshotCount
      : openVals.filter(v => v !== null).length
    const showOpenLine = validOpenCount >= 3
    const showClosedSeries = Boolean(canShowClosed && (hasClosedBars || rows.some(r => (r?.closedCount || 0) > 0)))

    const openSeries = rows.map(r => ({ value: Number.isFinite(r?.openCount) ? r.openCount : null, item: r }))
    const newSeries = rows.map(r => ({ value: r.isSeedDay ? 0 : (r.newCount || 0), item: r }))
    const closedSeries = rows.map(r => ({ value: r.isSeedDay ? 0 : (r.closedCount ?? 0), item: r }))
    const maxNew = Math.max(2, ...rows.map(r => (r.isSeedDay ? 0 : Math.max(r.newCount || 0, showClosedSeries ? (r.closedCount || 0) : 0))))
    const maxOpen = Math.max(4, ...openVals.filter(v => v !== null))
    const axisNewMax = niceCeiling(maxNew * 1.2)
    const axisOpenMax = niceCeiling(maxOpen * 1.12)
    const dualBarMax = niceCeiling(maxNew * 1.8)

    const legendData = [
      ...(showOpenLine ? [isEn ? 'Open roles' : '在招存量'] : []),
      isEn ? 'New additions' : '每日新增',
      ...(showClosedSeries ? [isEn ? 'Closed' : '已关闭'] : []),
    ]

    const seriesList = []
    if (showOpenLine) {
      seriesList.push({
        name: isEn ? 'Open roles' : '在招存量',
        type: 'line',
        yAxisIndex: 0,
        connectNulls: true,
        smooth: 0.3,
        showSymbol: validOpenCount <= 8,
        symbol: 'circle',
        symbolSize: 5,
        lineStyle: { width: 2, color: tokens.ink2 },
        itemStyle: { color: tokens.ink2, borderColor: tokens.cardBg, borderWidth: 1.5 },
        areaStyle: {
          color: {
            type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
            colorStops: [
              { offset: 0, color: tokens.isDark ? 'rgba(203, 213, 225, 0.14)' : 'rgba(15, 23, 42, 0.08)' },
              { offset: 1, color: tokens.isDark ? 'rgba(203, 213, 225, 0.00)' : 'rgba(15, 23, 42, 0.00)' },
            ],
          },
        },
        data: openSeries,
      })
    }
    seriesList.push({
      name: isEn ? 'New additions' : '每日新增',
      type: 'bar',
      yAxisIndex: showOpenLine ? 1 : 0,
      barMaxWidth: showOpenLine ? 8 : (compact ? 12 : 16),
      barMinHeight: 1,
      itemStyle: { color: tokens.teal, borderRadius: [4, 4, 0, 0], opacity: showOpenLine ? 0.72 : 0.84 },
      label: !showOpenLine
        ? {
            show: true,
            position: 'top',
            distance: 4,
            fontSize: 10,
            color: tokens.muted,
            formatter: p => {
              const v = Number(p?.value ?? 0)
              return v > 0 ? `+${v}` : ''
            },
          }
        : undefined,
      data: newSeries,
    })
    if (showClosedSeries) {
      seriesList.push({
        name: isEn ? 'Closed' : '已关闭',
        type: 'bar',
        yAxisIndex: showOpenLine ? 1 : 0,
        barMaxWidth: showOpenLine ? 6 : 12,
        itemStyle: { color: tokens.rose, borderRadius: [4, 4, 0, 0], opacity: 0.48 },
        data: closedSeries,
      })
    }

    return {
      animationDuration: 360,
      color: showOpenLine ? [tokens.ink2, tokens.teal, tokens.rose] : [tokens.teal, tokens.rose],
      tooltip: {
        ...BASE_TOOLTIP(tokens),
        trigger: 'axis',
        axisPointer: { type: 'line', lineStyle: { color: tokens.line, width: 1, type: 'solid' } },
        formatter(params) {
          const first = Array.isArray(params) ? params[0] : params
          const item = first?.data?.item
          if (!item) return ''
          const rowsHtml = [
            `<div style="font-weight:600;margin-bottom:5px;color:${tokens.ink}">${escapeHtml(item.dateKey)}</div>`,
          ]
          if (Number.isFinite(item.openCount)) {
            rowsHtml.push(`<div style="display:flex;justify-content:space-between;gap:16px"><span>${escapeHtml(isEn ? 'Open roles' : '在招存量')}</span><b>${Number(item.openCount)}</b></div>`)
          } else if (Number.isFinite(openNow)) {
            rowsHtml.push(`<div style="display:flex;justify-content:space-between;gap:16px;color:${tokens.muted}"><span>${escapeHtml(isEn ? 'Current open' : '当前在招')}</span><b>${Number(openNow)}</b></div>`)
          }
          if (!item.isSeedDay) {
            rowsHtml.push(`<div style="display:flex;justify-content:space-between;gap:16px;color:${tokens.teal}"><span>${escapeHtml(isEn ? 'New additions' : '新收录')}</span><b>+${Number(item.newCount || 0)}</b></div>`)
            if (showClosedSeries) {
              rowsHtml.push(`<div style="display:flex;justify-content:space-between;gap:16px;color:${tokens.rose}"><span>${escapeHtml(isEn ? 'Closed' : '已关闭')}</span><b>-${Number(item.closedCount || 0)}</b></div>`)
            }
          } else {
            rowsHtml.push(`<div style="color:${tokens.subtle};margin-top:3px;font-size:11px">${escapeHtml(isEn ? 'Initial board baseline day' : '首批收录基线日')}</div>`)
          }
          return rowsHtml.join('')
        },
      },
      legend: {
        top: 0,
        right: 0,
        itemWidth: 8,
        itemHeight: 8,
        icon: 'circle',
        itemGap: 12,
        textStyle: { color: tokens.muted, fontSize: 11 },
        data: legendData,
      },
      grid: {
        top: 30,
        left: compact ? 30 : 36,
        right: showOpenLine ? (compact ? 32 : 38) : (compact ? 10 : 18),
        bottom: 22,
      },
      xAxis: {
        type: 'category',
        data: labels,
        boundaryGap: true,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: tokens.subtle, fontSize: 10, margin: 8 },
      },
      yAxis: showOpenLine
        ? [
            {
              type: 'value',
              min: 0,
              max: axisOpenMax,
              splitNumber: 4,
              axisLine: { show: false },
              axisTick: { show: false },
              axisLabel: { color: tokens.subtle, fontSize: 10 },
              splitLine: { lineStyle: { color: tokens.lineSubtle, type: 'dashed' } },
            },
            {
              type: 'value',
              position: 'right',
              min: 0,
              max: dualBarMax,
              minInterval: 1,
              splitNumber: 4,
              axisLine: { show: false },
              axisTick: { show: false },
              axisLabel: { color: tokens.teal, fontSize: 10, formatter: v => (v > 0 ? `+${v}` : '0') },
              splitLine: { show: false },
            },
          ]
        : [
            {
              type: 'value',
              min: 0,
              max: axisNewMax,
              minInterval: 1,
              splitNumber: 4,
              axisLine: { show: false },
              axisTick: { show: false },
              axisLabel: { color: tokens.subtle, fontSize: 10 },
              splitLine: { lineStyle: { color: tokens.lineSubtle, type: 'dashed' } },
            },
          ],
      series: seriesList,
    }
  }, [rows, canShowClosed, hasClosedBars, openSnapshotCount, openNow, compact, isEn])

  const trendKey = JSON.stringify([
    rows.map(r => [r.dateKey, r.openCount, r.newCount, r.closedCount, r.isSeedDay]),
    canShowClosed, hasClosedBars, openSnapshotCount, openNow, compact, isEn,
  ])

  return (
    <EChartSurface
      option={buildOption}
      optionKey={trendKey}
      height={compact ? 195 : 268}
      ariaLabel={isEn ? 'Market velocity chart' : '市场招聘走势图'}
      onPointClick={params => {
        const day = params?.data?.item
        if (day && typeof onSelectDay === 'function') onSelectDay(day)
      }}
    />
  )
}

function medianNumber(values = []) {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function formatQuadrantLabel(item, maxLen) {
  const raw = String(item?.shortLabel || item?.label || '').trim()
  const text = raw.replace(/\s*[（(][^）)]*$/u, '').trim()
  return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text
}

function estimateLabelWidthPx(text = '', fontSize = 11) {
  let width = 0
  for (const ch of String(text || '')) {
    width += ch.charCodeAt(0) > 127 ? fontSize : fontSize * 0.62
  }
  return Math.max(24, Math.ceil(width) + 8)
}

function boxesOverlap(a, b, pad = 2) {
  return !(
    a.x1 + pad <= b.x0
    || b.x1 + pad <= a.x0
    || a.y1 + pad <= b.y0
    || b.y1 + pad <= a.y0
  )
}

export function SkillQuadrantChart({
  items = [],
  sufficient = true,
  hasResume = false,
  compact = false,
  isEn = false,
  selectedSkillId = '',
  onSelectSkill = null,
}) {
  const rows = Array.isArray(items) ? items : []
  const buildOption = React.useCallback((tokens, isUpdate = false) => {
    const xKey = sufficient ? 'pct' : 'count'
    const xVals = rows.map(r => Number(r[xKey] || 0))
    const yVals = rows.map(r => Number(r.seniorPct || 0))

    const rawMinX = xVals.length ? Math.min(...xVals) : 0
    const rawMaxX = xVals.length ? Math.max(...xVals) : 50
    const xMin = sufficient
      ? (rawMinX >= 18 ? Math.max(0, Math.floor((rawMinX - 8) / 5) * 5) : 0)
      : 0
    const xMax = sufficient
      ? Math.min(100, Math.max(xMin + 35, Math.ceil((rawMaxX + 10) / 5) * 5))
      : Math.max(4, Math.ceil((rawMaxX + 1) * 1.15))

    const rawMinY = yVals.length ? Math.min(...yVals) : 0
    const rawMaxY = yVals.length ? Math.max(...yVals) : 60
    const ySpanRaw = rawMaxY - rawMinY
    const yMin = ySpanRaw < 55
      ? Math.max(0, Math.floor((rawMinY - 7) / 5) * 5)
      : 0
    const yMax = ySpanRaw < 55
      ? Math.min(100, Math.max(yMin + 25, Math.ceil((rawMaxY + 9) / 5) * 5))
      : 100

    const xSpan = Math.max(10, xMax - xMin)
    const ySpan = Math.max(10, yMax - yMin)
    const midX = Math.round(Math.max(xMin + xSpan * 0.22, Math.min(xMax - xSpan * 0.22, medianNumber(xVals))))
    const midY = Math.round(Math.max(yMin + ySpan * 0.22, Math.min(yMax - ySpan * 0.22, medianNumber(yVals))))

    // Visual bounding box estimate for iterative 2D non-overlapping placement in chart pixel space
    const chartW = compact ? 340 : 520
    const chartH = compact ? 225 : 240
    const maxLblLen = compact ? 9 : 12
    const nodes = rows.map((r, idx) => {
      const anchorX = Number(r[xKey] || 0)
      const anchorY = Number(r.seniorPct || 0)
      const nx = Math.max(0.06, Math.min(0.94, (anchorX - xMin) / xSpan))
      const ny = Math.max(0.08, Math.min(0.92, (anchorY - yMin) / ySpan))
      const radius = Math.max(compact ? 5 : 5.5, Math.min(compact ? 8.5 : 10, 4.5 + Number(r.companyCount || 1) * 0.55))
      const labelText = formatQuadrantLabel(r, maxLblLen)
      return {
        idx,
        raw: r,
        labelText,
        labelW: estimateLabelWidthPx(labelText, compact ? 10 : 11),
        labelH: 17,
        anchorPx: nx * chartW,
        anchorPy: ny * chartH,
        px: nx * chartW + ((idx % 3) - 1) * 1.5,
        py: ny * chartH + (((idx + 1) % 3) - 1) * 1.5,
        radius,
      }
    })

    const padPxX = 24
    const padPxY = 18
    for (let iter = 0; iter < 54; iter += 1) {
      for (let i = 0; i < nodes.length; i += 1) {
        for (let j = i + 1; j < nodes.length; j += 1) {
          const a = nodes[i]
          const b = nodes[j]
          const dx = b.px - a.px
          const dy = b.py - a.py
          const needDx = a.radius + b.radius + Math.min(68, Math.max(30, (a.labelW + b.labelW) * 0.34))
          const needDy = a.radius + b.radius + 26
          const distSq = (dx * dx) / (needDx * needDx) + (dy * dy) / (needDy * needDy)
          if (distSq < 1) {
            const angle = Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01
              ? ((i * 1.7 + j * 2.3) % (Math.PI * 2))
              : Math.atan2(dy, dx)
            const push = (1 - Math.sqrt(distSq)) * 0.48
            const shiftX = Math.cos(angle) * needDx * push
            const shiftY = Math.sin(angle) * needDy * push
            a.px -= shiftX
            a.py -= shiftY
            b.px += shiftX
            b.py += shiftY
          }
        }
      }
      for (const n of nodes) {
        n.px += (n.anchorPx - n.px) * 0.045
        n.py += (n.anchorPy - n.py) * 0.045
        n.px = Math.max(padPxX, Math.min(chartW - padPxX, n.px))
        n.py = Math.max(padPxY, Math.min(chartH - padPxY, n.py))
      }
    }

    // Place labels greedily across 8 slots in non-overlapping cross-series order
    const placedLabelRects = []
    const circleObstacles = nodes.map(n => ({
      idx: n.idx,
      x0: n.px - n.radius - 3,
      x1: n.px + n.radius + 3,
      y0: n.py - n.radius - 3,
      y1: n.py + n.radius + 3,
    }))

    const sortedByImportance = [...nodes].sort((a, b) => (b.raw.count - a.raw.count) || (a.idx - b.idx))
    for (const n of sortedByImportance) {
      const gap = n.radius + 6
      const diagY = Math.round(n.radius + 7)
      const candidates = [
        { pos: 'top', offset: null, x0: n.px - n.labelW / 2, x1: n.px + n.labelW / 2, y0: n.py + gap, y1: n.py + gap + n.labelH },
        { pos: 'bottom', offset: null, x0: n.px - n.labelW / 2, x1: n.px + n.labelW / 2, y0: n.py - gap - n.labelH, y1: n.py - gap },
        { pos: 'right', offset: null, x0: n.px + gap, x1: n.px + gap + n.labelW, y0: n.py - n.labelH / 2, y1: n.py + n.labelH / 2 },
        { pos: 'left', offset: null, x0: n.px - gap - n.labelW, x1: n.px - gap, y0: n.py - n.labelH / 2, y1: n.py + n.labelH / 2 },
        { pos: 'right', offset: [-2, -diagY], x0: n.px + gap - 2, x1: n.px + gap - 2 + n.labelW, y0: n.py + diagY - n.labelH / 2, y1: n.py + diagY + n.labelH / 2 },
        { pos: 'left', offset: [2, -diagY], x0: n.px - gap + 2 - n.labelW, x1: n.px - gap + 2, y0: n.py + diagY - n.labelH / 2, y1: n.py + diagY + n.labelH / 2 },
        { pos: 'right', offset: [-2, diagY], x0: n.px + gap - 2, x1: n.px + gap - 2 + n.labelW, y0: n.py - diagY - n.labelH / 2, y1: n.py - diagY + n.labelH / 2 },
        { pos: 'left', offset: [2, diagY], x0: n.px - gap + 2 - n.labelW, x1: n.px - gap + 2, y0: n.py - diagY - n.labelH / 2, y1: n.py - diagY + n.labelH / 2 },
      ]
      let bestCandidate = candidates[0]
      let bestPenalty = Infinity
      for (const c of candidates) {
        let penalty = 0
        if (c.x0 < 4 || c.x1 > chartW - 4 || c.y0 < 4 || c.y1 > chartH - 4) penalty += 200
        for (const obs of circleObstacles) {
          if (obs.idx !== n.idx && boxesOverlap(c, obs, 4)) penalty += 95
        }
        for (const r of placedLabelRects) {
          if (boxesOverlap(c, r, 4)) penalty += 120
        }
        if (penalty < bestPenalty) {
          bestPenalty = penalty
          bestCandidate = c
        }
      }
      const isSelectedNode = Boolean(selectedSkillId && selectedSkillId === n.raw.id)
      n.showLabel = bestPenalty < 90 || isSelectedNode
      if (n.showLabel) placedLabelRects.push(bestCandidate)
      n.labelPos = bestCandidate.pos
      n.labelOffset = bestCandidate.offset
      n.plotX = Number((xMin + (n.px / chartW) * xSpan).toFixed(2))
      n.plotY = Number((yMin + (n.py / chartH) * ySpan).toFixed(2))
    }

    const bucketPoints = status => nodes
      .filter(n => n.raw.coverage === status)
      .map(n => {
        const r = n.raw
        const isSelected = Boolean(selectedSkillId && selectedSkillId === r.id)
        const statusStroke = status === 'covered'
          ? tokens.teal
          : status === 'in_work_only'
            ? tokens.amber
            : (hasResume ? tokens.indigo : tokens.slateStroke)
        const selectedFill = status === 'covered'
          ? (tokens.isDark ? 'rgba(45, 212, 191, 0.42)' : 'rgba(13, 148, 136, 0.30)')
          : status === 'in_work_only'
            ? (tokens.isDark ? 'rgba(251, 191, 36, 0.46)' : 'rgba(217, 119, 6, 0.34)')
            : (tokens.isDark ? 'rgba(148, 163, 184, 0.34)' : 'rgba(71, 85, 105, 0.22)')
        const selectedHalo = status === 'covered'
          ? 'rgba(13, 148, 136, 0.38)'
          : status === 'in_work_only'
            ? 'rgba(217, 119, 6, 0.38)'
            : 'rgba(71, 85, 105, 0.36)'
        return {
          value: [n.plotX, n.plotY, Number(r.companyCount || 1), r],
          name: n.labelText,
          symbolSize: Math.round(n.radius * 2) + (isSelected ? 3 : 0),
          label: {
            show: Boolean(n.showLabel),
            position: n.labelPos,
            ...(n.labelOffset ? { offset: n.labelOffset } : {}),
            ...(isSelected ? { fontWeight: 600, color: tokens.ink } : {}),
          },
          itemStyle: isSelected
            ? {
                color: selectedFill,
                borderColor: statusStroke,
                borderWidth: 2.6,
                shadowBlur: 14,
                shadowColor: selectedHalo,
              }
            : undefined,
        }
      })

    const legendLabels = hasResume
      ? {
          covered: isEn ? 'Evidenced' : '简历已实证',
          in_work_only: isEn ? 'In work wins' : '成果待入简历',
          gap: isEn ? 'Needs proof' : '待补证明',
        }
      : {
          covered: isEn ? 'Core skill' : '市场需求',
          in_work_only: isEn ? 'In work wins' : '工作成果已有',
          gap: isEn ? 'Unmatched' : '待对标简历',
        }

    const commonSeriesProps = {
      type: 'scatter',
      label: {
        show: true,
        distance: 6,
        fontSize: compact ? 10 : 11,
        color: tokens.ink2,
        formatter: p => {
          const item = p?.data?.value?.[3]
          const raw = String(item?.shortLabel || item?.label || '')
          const text = raw.replace(/\s*[（(][^）)]*$/u, '').trim()
          const maxLen = compact ? 9 : 13
          return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text
        },
      },
      emphasis: { scale: 1.25 },
    }

    return {
      animationDuration: isUpdate ? 0 : 340,
      animationDurationUpdate: 140,
      tooltip: {
        ...BASE_TOOLTIP(tokens),
        trigger: 'item',
        formatter(params) {
          const item = params?.data?.value?.[3]
          if (!item) return ''
          const statusLabel = legendLabels[item.coverage] || item.coverage
          const freqVal = sufficient
            ? `${item.pct}% (${item.count} ${isEn ? 'roles' : '岗'} · ${item.companyCount} ${isEn ? 'cos' : '家'})`
            : `${item.count} ${isEn ? 'JDs' : '份'} · ${item.companyCount} ${isEn ? 'cos' : '家'}`
          const orNote = item.isOrGroup
            ? `<div style="color:${tokens.teal};font-size:11px;margin-top:3px">${escapeHtml(isEn ? 'Alternative language group satisfied' : '任选语言组（已覆盖同类主流语言）')}</div>`
            : ''
          const aiRoleMap = isEn
            ? { emerging: 'AI Signal: Emerging', differentiator: 'AI Signal: Differentiator', baseline: 'AI Signal: Baseline' }
            : { emerging: 'AI 识别：新兴趋势', differentiator: 'AI 识别：核心区分度', baseline: 'AI 识别：基础要求' }
          const aiNote = item.aiRole && aiRoleMap[item.aiRole]
            ? `<div style="color:${tokens.indigo};font-size:11px;margin-top:3px">${escapeHtml(aiRoleMap[item.aiRole])}</div>`
            : ''
          return [
            `<div style="font-weight:600;margin-bottom:5px;color:${tokens.ink}">${escapeHtml(item.label)}</div>`,
            `<div style="display:flex;justify-content:space-between;gap:14px"><span style="color:${tokens.muted}">${escapeHtml(isEn ? 'Frequency' : '普及度')}</span><b>${escapeHtml(freqVal)}</b></div>`,
            `<div style="display:flex;justify-content:space-between;gap:14px"><span style="color:${tokens.muted}">${escapeHtml(isEn ? 'Senior pull' : '资深岗占比')}</span><b>${Number(item.seniorPct || 0)}%</b></div>`,
            `<div style="display:flex;justify-content:space-between;gap:14px"><span style="color:${tokens.muted}">${escapeHtml(isEn ? 'Status' : '状态')}</span><b>${escapeHtml(statusLabel)}</b></div>`,
            orNote,
            aiNote,
            `<div style="color:${tokens.muted};font-size:11px;margin-top:5px">${escapeHtml(isEn ? 'Click to inspect JD evidence' : '点击气泡展开代表 JD 原句')}</div>`,
          ].filter(Boolean).join('')
        },
      },
      legend: {
        top: 0,
        left: 0,
        icon: 'circle',
        itemWidth: 8,
        itemHeight: 8,
        itemGap: compact ? 10 : 14,
        textStyle: { color: tokens.muted, fontSize: 11 },
      },
      grid: {
        top: 34,
        left: compact ? 36 : 40,
        right: compact ? 12 : 18,
        bottom: 26,
      },
      xAxis: {
        type: 'value',
        name: sufficient ? (isEn ? 'JD Share %' : 'JD 要求普及度') : (isEn ? 'JD Count' : '提及 JD 数'),
        nameLocation: 'middle',
        nameGap: 18,
        nameTextStyle: { color: tokens.subtle, fontSize: 10 },
        min: xMin,
        max: xMax,
        splitNumber: 4,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: tokens.subtle,
          fontSize: 10,
          formatter: v => (sufficient ? `${v}%` : String(v)),
        },
        splitLine: { lineStyle: { color: tokens.lineSubtle, type: 'dashed' } },
      },
      yAxis: {
        type: 'value',
        min: yMin,
        max: yMax,
        splitNumber: 4,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: tokens.subtle,
          fontSize: 10,
          formatter: v => `${v}%`,
        },
        splitLine: { lineStyle: { color: tokens.lineSubtle, type: 'dashed' } },
      },
      series: [
        {
          ...commonSeriesProps,
          name: legendLabels.covered,
          itemStyle: {
            color: tokens.isDark ? 'rgba(52, 211, 153, 0.28)' : 'rgba(13, 148, 136, 0.18)',
            borderColor: tokens.teal,
            borderWidth: 1.5,
          },
          data: bucketPoints('covered'),
          markLine: {
            silent: true,
            symbol: ['none', 'none'],
            lineStyle: { color: tokens.line, type: 'dashed', width: 1 },
            label: { show: false },
            data: [{ xAxis: midX }, { yAxis: midY }],
          },
          markArea: {
            silent: true,
            itemStyle: { color: tokens.isDark ? 'rgba(148, 163, 184, 0.05)' : 'rgba(15, 23, 42, 0.025)' },
            label: {
              show: true,
              position: 'insideTopRight',
              distance: 6,
              fontSize: 10,
              color: tokens.subtle,
              formatter: isEn ? 'High Demand · More Senior' : '高频 · 更偏资深',
            },
            data: [[{ xAxis: midX, yAxis: midY }, { xAxis: xMax, yAxis: yMax }]],
          },
        },
        {
          ...commonSeriesProps,
          name: legendLabels.in_work_only,
          symbol: 'diamond',
          itemStyle: {
            color: tokens.isDark ? 'rgba(251, 191, 36, 0.34)' : 'rgba(217, 119, 6, 0.24)',
            borderColor: tokens.amber,
            borderWidth: 1.7,
          },
          data: bucketPoints('in_work_only'),
        },
        {
          ...commonSeriesProps,
          name: legendLabels.gap,
          itemStyle: {
            color: tokens.isDark ? 'rgba(148, 163, 184, 0.14)' : 'rgba(100, 116, 139, 0.10)',
            borderColor: hasResume ? tokens.indigo : tokens.slateStroke,
            borderWidth: 1.5,
          },
          data: bucketPoints('gap'),
        },
      ],
    }
  }, [rows, sufficient, hasResume, compact, isEn, selectedSkillId])

  const quadKey = JSON.stringify([
    rows.map(r => [r.id, r.pct, r.count, r.seniorPct, r.companyCount, r.coverage, r.shortLabel]),
    sufficient, hasResume, compact, isEn, selectedSkillId,
  ])

  return (
    <EChartSurface
      option={buildOption}
      optionKey={quadKey}
      smoothUpdate
      height={compact ? 255 : 290}
      ariaLabel={isEn ? 'Skill demand vs readiness quadrant' : '能力需求与就绪象限图'}
      onPointClick={params => {
        const item = params?.data?.value?.[3]
        if (item && typeof onSelectSkill === 'function') onSelectSkill(item)
      }}
    />
  )
}

export function CompanyTrackHeatmapChart({
  companies = [],
  tracks = [],
  cells = [],
  maxCount = 1,
  compact = false,
  isEn = false,
  onSelectCell = null,
}) {
  const rowList = Array.isArray(companies) ? companies : []
  const colList = Array.isArray(tracks) ? tracks : []
  const dataCells = Array.isArray(cells) ? cells : []

  const buildOption = React.useCallback((tokens, isUpdate = false) => {
    const heightMax = Math.max(1, maxCount)
    const rangeColors = tokens.isDark
      ? ['#161a21', '#1a2a2a', '#214543', '#2c716c', '#43a39b']
      : ['#f4f5f7', '#e6efed', '#c0dbd6', '#56978f', '#174d48']

    return {
      animationDuration: 300,
      tooltip: {
        ...BASE_TOOLTIP(tokens),
        position: 'top',
        formatter(params) {
          const val = params?.value
          const colIdx = Number(Array.isArray(val) ? val[0] : -1)
          const rowIdx = Number(Array.isArray(val) ? val[1] : -1)
          const cellObj = params?.data?.cell
          const compObj = rowList[rowIdx]
          const company = compObj?.company || ''
          const compTotal = Number(compObj?.count || 0)
          const track = colList[colIdx]?.label || ''
          const count = cellObj?.count ?? (Array.isArray(val) ? val[2] : 0)
          const new7d = cellObj?.new7d ?? 0
          if (!company || !track) return ''
          const sharePct = compTotal > 0 ? Math.round((Number(count || 0) / compTotal) * 100) : 0
          return [
            `<div style="font-weight:600;margin-bottom:4px;color:${tokens.ink}">${escapeHtml(company)} · ${escapeHtml(track)}</div>`,
            `<div style="display:flex;justify-content:space-between;gap:14px"><span style="color:${tokens.muted}">${escapeHtml(isEn ? 'Matching roles' : '该方向在招')}</span><b>${Number(count || 0)}</b></div>`,
            compTotal > 0 ? `<div style="display:flex;justify-content:space-between;gap:14px"><span style="color:${tokens.muted}">${escapeHtml(isEn ? 'Company total' : '该公司总在招')}</span><span>${compTotal}${Number(count || 0) > 0 ? ` (${sharePct}%)` : ''}</span></div>` : '',
            new7d > 0 ? `<div style="display:flex;justify-content:space-between;gap:14px;color:${tokens.teal}"><span>${escapeHtml(isEn ? 'New 7d' : '近7天新开')}</span><b>+${Number(new7d)}</b></div>` : '',
            Number(count || 0) > 0
              ? `<div style="color:${tokens.accent};font-size:11px;margin-top:4px">${escapeHtml(isEn ? 'Click cell to open jobs' : '点击格子查看这批岗位')}</div>`
              : '',
          ].filter(Boolean).join('')
        },
      },
      grid: {
        top: 6,
        right: 8,
        bottom: compact ? 38 : 30,
        left: compact ? 68 : 88,
      },
      xAxis: {
        type: 'category',
        data: colList.map(c => c.shortLabel || c.label),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: tokens.muted,
          fontSize: compact ? 10 : 11,
          interval: 0,
          rotate: compact ? 18 : 0,
          formatter: v => {
            const maxLen = compact ? 8 : 13
            return String(v).length > maxLen ? `${String(v).slice(0, maxLen - 1)}…` : v
          },
        },
      },
      yAxis: {
        type: 'category',
        inverse: true,
        data: rowList.map(r => r.company),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: tokens.ink2,
          fontSize: compact ? 11 : 12,
          formatter: v => (String(v).length > (compact ? 7 : 10) ? `${String(v).slice(0, compact ? 6 : 9)}…` : v),
        },
      },
      visualMap: {
        min: 0,
        max: heightMax,
        show: false,
        inRange: { color: rangeColors },
      },
      series: [{
        type: 'heatmap',
        data: dataCells.map(c => ({
          value: [c.colIdx, c.rowIdx, c.count],
          cell: c,
          label: {
            color: (c.count / heightMax) >= 0.56 ? '#ffffff' : tokens.ink,
          },
        })),
        itemStyle: {
          borderRadius: 6,
          borderColor: tokens.cardBg,
          borderWidth: 3.5,
        },
        label: {
          show: true,
          fontSize: compact ? 11 : 12,
          fontWeight: 600,
          formatter: p => (Number(p?.value?.[2] || 0) > 0 ? String(p.value[2]) : ''),
        },
        emphasis: {
          itemStyle: {
            borderColor: tokens.ink,
            borderWidth: 1.5,
          },
        },
      }],
    }
  }, [rowList, colList, dataCells, maxCount, compact, isEn])

  const height = Math.max(compact ? 175 : 210, rowList.length * (compact ? 34 : 38) + 54)
  const matrixKey = JSON.stringify([
    rowList.map(r => r.company),
    colList.map(c => c.shortLabel || c.label),
    dataCells.map(c => [c.rowIdx, c.colIdx, c.count, c.new7d]),
    maxCount, compact, isEn,
  ])
  return (
    <EChartSurface
      option={buildOption}
      optionKey={matrixKey}
      height={height}
      ariaLabel={isEn ? 'Company and role-track distribution heatmap' : '公司与岗位方向分布热力图'}
      onPointClick={params => {
        const cell = params?.data?.cell
        if (cell && cell.count > 0 && typeof onSelectCell === 'function') onSelectCell(cell)
      }}
    />
  )
}
