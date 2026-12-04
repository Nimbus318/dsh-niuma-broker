import React from 'react'
import echarts from '../vendor/echarts/echarts.bundle.mjs'

function readTokens(el) {
  const cs = el && typeof window !== 'undefined' ? window.getComputedStyle(el) : null
  const val = (name, fallback) => (cs?.getPropertyValue(name)?.trim() || fallback)
  return {
    bg: val('--ca-bg', '#ffffff'),
    layer: val('--ca-layer', '#f7f8fa'),
    layer2: val('--ca-layer-2', '#f1f3f6'),
    menuBg: val('--ca-menu-bg', '#ffffff'),
    ink: val('--ca-ink', '#17191c'),
    ink2: val('--ca-ink-2', '#3f4552'),
    muted: val('--ca-muted', '#5c6370'),
    subtle: val('--ca-subtle', '#848c99'),
    line: val('--ca-line', 'rgba(23, 25, 28, 0.12)'),
    lineSubtle: val('--ca-line-subtle', 'rgba(23, 25, 28, 0.08)'),
    blue: val('--ca-blue', '#315bd6'),
    green: val('--ca-success', '#1d834e'),
    amber: val('--ca-warn', '#c47614'),
    red: val('--ca-error', '#c4323f'),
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

function EChartSurface({ option, height = 240, onPointClick = null, className = '', ariaLabel = '' }) {
  const boxRef = React.useRef(null)
  const chartRef = React.useRef(null)
  const clickRef = React.useRef(onPointClick)
  const [themeTick, setThemeTick] = React.useState(0)
  clickRef.current = onPointClick

  React.useEffect(() => {
    const el = boxRef.current
    if (!el || typeof echarts?.init !== 'function') return undefined
    const chart = echarts.init(el, null, { renderer: 'svg' })
    chartRef.current = chart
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
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] })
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
    const tokens = readTokens(el)
    const built = typeof option === 'function' ? option(tokens) : option
    if (built) {
      chart.setOption(built, { notMerge: true, lazyUpdate: true })
    }
  }, [option, themeTick])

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

export function MarketTrendChart({
  series = [],
  canShowClosed = false,
  compact = false,
  isEn = false,
  onSelectDay = null,
}) {
  const rows = Array.isArray(series) ? series : []
  const buildOption = React.useCallback(tokens => {
    const labels = rows.map(r => r.label || r.dateKey.slice(5))
    const openSeries = rows.map((r, i) => ({
      value: r.openCount,
      item: rows[i],
    }))
    const newSeries = rows.map((r, i) => ({
      value: r.isSeedDay ? 0 : r.newCount,
      item: rows[i],
    }))
    const closedSeries = rows.map((r, i) => ({
      value: r.isSeedDay ? 0 : (r.closedCount ?? 0),
      item: rows[i],
    }))
    const maxNew = Math.max(2, ...rows.map(r => (r.isSeedDay ? 0 : (r.newCount || 0) + (canShowClosed ? (r.closedCount || 0) : 0))))
    const maxOpen = Math.max(4, ...rows.map(r => r.openCount || 0))

    return {
      animationDuration: 320,
      color: [tokens.blue, tokens.green, tokens.red],
      tooltip: {
        trigger: 'axis',
        confine: true,
        backgroundColor: tokens.menuBg,
        borderColor: tokens.line,
        borderWidth: 1,
        textStyle: { color: tokens.ink, fontSize: 12 },
        axisPointer: { type: 'line', lineStyle: { color: tokens.line, type: 'dashed' } },
        formatter(params) {
          const first = Array.isArray(params) ? params[0] : params
          const item = first?.data?.item
          if (!item) return ''
          const dateLabel = escapeHtml(item.dateKey)
          const seedNote = item.isSeedDay
            ? `<div style="color:${tokens.subtle};margin-top:2px">${escapeHtml(isEn ? 'Initial baseline snapshot' : '首次全量建立基线日')}</div>`
            : ''
          const newLine = !item.isSeedDay
            ? `<div>${escapeHtml(isEn ? 'Newly discovered' : '新增收录')}: <b>+${Number(item.newCount || 0)}</b></div>`
            : ''
          const closedLine = canShowClosed && !item.isSeedDay
            ? `<div>${escapeHtml(isEn ? 'Closed' : '已关闭')}: <b>-${Number(item.closedCount || 0)}</b></div>`
            : ''
          return [
            `<div style="font-weight:600;margin-bottom:4px">${dateLabel}</div>`,
            `<div>${escapeHtml(isEn ? 'Open roles' : '在招存量')}: <b>${Number(item.openCount || 0)}</b></div>`,
            newLine,
            closedLine,
            seedNote,
          ].filter(Boolean).join('')
        },
      },
      legend: {
        top: 0,
        right: 0,
        itemWidth: 10,
        itemHeight: 6,
        textStyle: { color: tokens.muted, fontSize: 11 },
        data: [
          isEn ? 'Open roles' : '在招存量',
          isEn ? 'New' : '每日新增',
          ...(canShowClosed ? [isEn ? 'Closed' : '已关闭'] : []),
        ],
      },
      grid: {
        top: 30,
        left: compact ? 32 : 38,
        right: compact ? 14 : 34,
        bottom: 24,
      },
      xAxis: {
        type: 'category',
        data: labels,
        axisLine: { lineStyle: { color: tokens.line } },
        axisTick: { show: false },
        axisLabel: { color: tokens.subtle, fontSize: 10 },
      },
      yAxis: [
        {
          type: 'value',
          min: 0,
          max: Math.ceil(maxOpen * 1.15),
          splitNumber: 3,
          axisLabel: { color: tokens.subtle, fontSize: 10 },
          splitLine: { lineStyle: { color: tokens.lineSubtle, type: 'dashed' } },
        },
        {
          type: 'value',
          show: !compact,
          min: 0,
          max: Math.ceil(maxNew * 1.4),
          splitNumber: 3,
          axisLabel: { color: tokens.subtle, fontSize: 10, formatter: v => (v > 0 ? `+${v}` : '0') },
          splitLine: { show: false },
        },
      ],
      series: [
        {
          name: isEn ? 'Open roles' : '在招存量',
          type: 'line',
          yAxisIndex: 0,
          smooth: 0.28,
          symbol: 'circle',
          symbolSize: 5,
          lineStyle: { width: 2, color: tokens.blue },
          itemStyle: { color: tokens.blue },
          areaStyle: {
            color: {
              type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
              colorStops: [
                { offset: 0, color: 'rgba(49, 91, 214, 0.16)' },
                { offset: 1, color: 'rgba(49, 91, 214, 0.01)' },
              ],
            },
          },
          data: openSeries,
        },
        {
          name: isEn ? 'New' : '每日新增',
          type: 'bar',
          yAxisIndex: 1,
          barMaxWidth: 10,
          itemStyle: { color: tokens.green, borderRadius: [3, 3, 0, 0], opacity: 0.85 },
          data: newSeries,
        },
        ...(canShowClosed
          ? [{
              name: isEn ? 'Closed' : '已关闭',
              type: 'bar',
              yAxisIndex: 1,
              barMaxWidth: 8,
              itemStyle: { color: tokens.red, borderRadius: [3, 3, 0, 0], opacity: 0.55 },
              data: closedSeries,
            }]
          : []),
      ],
    }
  }, [rows, canShowClosed, compact, isEn])

  return (
    <EChartSurface
      option={buildOption}
      height={compact ? 195 : 220}
      ariaLabel={isEn ? 'Market trend chart' : '市场招聘走势与每日增量图'}
      onPointClick={params => {
        const day = params?.data?.item
        if (day && typeof onSelectDay === 'function') onSelectDay(day)
      }}
    />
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
  const buildOption = React.useCallback(tokens => {
    const xKey = sufficient ? 'pct' : 'count'
    const rawMaxX = sufficient
      ? Math.min(100, Math.max(50, Math.ceil((Math.max(10, ...rows.map(r => r.pct || 0)) + 10) / 10) * 10))
      : Math.max(4, ...rows.map(r => (r.count || 0) + 1))
    const axisMaxX = sufficient ? Math.max(rawMaxX, 108) : Math.ceil(rawMaxX * 1.15)
    const midX = sufficient ? Math.round(rawMaxX * 0.5) : Math.max(2, Math.round(rawMaxX * 0.5))

    // Separate identical (x, y) coordinates slightly so bubbles never hide behind one another.
    const seenBucket = new Map()
    const placedRows = rows.map(r => {
      const baseX = Number(r[xKey] || 0)
      const baseY = Number(r.seniorPct || 0)
      const key = `${Math.round(baseX / 3)}:${Math.round(baseY / 6)}`
      const idx = seenBucket.get(key) || 0
      seenBucket.set(key, idx + 1)
      const offsetX = idx === 0 ? 0 : (idx % 2 === 1 ? 3 : -3) * Math.ceil(idx / 2)
      const offsetY = idx === 0 ? 0 : (idx % 2 === 1 ? -4.5 : 4.5) * Math.ceil(idx / 2)
      const plotX = Math.max(2, Math.min(axisMaxX - 3, baseX + offsetX))
      const plotY = Math.max(3, Math.min(102, baseY + offsetY))
      return { raw: r, plotX, plotY, baseX, baseY }
    })

    const bucketPoints = status => placedRows
      .filter(p => p.raw.coverage === status)
      .map(p => {
        const r = p.raw
        const nearRight = sufficient ? p.plotX >= 72 : p.plotX >= rawMaxX * 0.72
        const nearTop = p.plotY >= 84
        const pos = nearRight ? 'left' : (nearTop ? 'bottom' : 'top')
        return {
          value: [p.plotX, p.plotY, Number(r.companyCount || 1), r],
          name: r.shortLabel || r.label,
          symbolSize: Math.max(compact ? 10 : 12, Math.min(compact ? 20 : 26, 8 + Number(r.companyCount || 1) * 2.2)),
          label: { position: pos },
          itemStyle: selectedSkillId && selectedSkillId === r.id
            ? { borderWidth: 2.5, borderColor: tokens.ink, shadowBlur: 6, shadowColor: 'rgba(0,0,0,0.22)' }
            : undefined,
        }
      })

    const legendLabels = hasResume
      ? {
          covered: isEn ? 'Evidenced' : '简历已实证',
          in_work_only: isEn ? 'In work wins' : '成果有 · 待入简历',
          gap: isEn ? 'Needs proof' : '暂缺证明',
        }
      : {
          covered: isEn ? 'Requirement' : '市场要求',
          in_work_only: isEn ? 'In work wins' : '工作成果已有',
          gap: isEn ? 'Unmatched' : '待对标简历',
        }

    const commonSeriesProps = {
      type: 'scatter',
      label: {
        show: true,
        distance: 5,
        fontSize: compact ? 10 : 11,
        color: tokens.ink2,
        width: compact ? 76 : 124,
        overflow: 'truncate',
        formatter: p => {
          const item = p?.data?.value?.[3]
          const text = String(item?.shortLabel || item?.label || '')
          const maxLen = compact ? 10 : 16
          return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text
        },
      },
      labelLayout: { hideOverlap: true, moveOverlap: 'shiftY' },
      emphasis: { scale: 1.25 },
    }

    return {
      animationDuration: 320,
      tooltip: {
        trigger: 'item',
        confine: true,
        backgroundColor: tokens.menuBg,
        borderColor: tokens.line,
        borderWidth: 1,
        textStyle: { color: tokens.ink, fontSize: 12 },
        formatter(params) {
          const item = params?.data?.value?.[3]
          if (!item) return ''
          const statusLabel = legendLabels[item.coverage] || item.coverage
          const freqText = sufficient
            ? `${item.pct}%（${item.count} 岗 · ${item.companyCount} 家公司）`
            : `${item.count} 份 JD（${item.companyCount} 家公司）`
          const freqEn = sufficient
            ? `${item.pct}% (${item.count} roles · ${item.companyCount} cos)`
            : `${item.count} JDs (${item.companyCount} cos)`
          const orNote = item.isOrGroup
            ? `<div style="color:${tokens.subtle};margin-top:2px">${escapeHtml(isEn ? 'Alternative group (any one counts)' : '任选要求组（掌握其一即算命中）')}</div>`
            : ''
          return [
            `<div style="font-weight:600;margin-bottom:4px">${escapeHtml(item.label)}</div>`,
            `<div>${escapeHtml(isEn ? 'Demand' : '需求热度')}: <b>${escapeHtml(isEn ? freqEn : freqText)}</b></div>`,
            `<div>${escapeHtml(isEn ? 'Senior pull' : '资深岗占比')}: <b>${Number(item.seniorPct || 0)}%</b></div>`,
            `<div>${escapeHtml(isEn ? 'Readiness' : '当前状态')}: <b>${escapeHtml(statusLabel)}</b></div>`,
            orNote,
            `<div style="color:${tokens.blue};margin-top:4px">${escapeHtml(isEn ? 'Click bubble to inspect JD quotes' : '点击气泡查看代表性 JD 原句与岗位')}</div>`,
          ].filter(Boolean).join('')
        },
      },
      legend: {
        top: 0,
        left: 0,
        itemWidth: 10,
        itemHeight: 10,
        itemGap: compact ? 8 : 14,
        textStyle: { color: tokens.muted, fontSize: compact ? 10.5 : 11 },
      },
      grid: {
        top: 40,
        left: compact ? 38 : 44,
        right: compact ? 18 : 26,
        bottom: 32,
      },
      xAxis: {
        type: 'value',
        name: sufficient ? (isEn ? 'JD Share %' : 'JD 要求占比 %') : (isEn ? 'JD Count' : '提及 JD 数'),
        nameLocation: 'middle',
        nameGap: 20,
        nameTextStyle: { color: tokens.subtle, fontSize: 10 },
        min: 0,
        max: axisMaxX,
        splitNumber: 4,
        axisLabel: {
          color: tokens.subtle,
          fontSize: 10,
          formatter: v => (sufficient ? (v > 100 ? '' : `${v}%`) : (v > rawMaxX ? '' : String(v))),
        },
        splitLine: { lineStyle: { color: tokens.lineSubtle, type: 'dashed' } },
      },
      yAxis: {
        type: 'value',
        min: 0,
        max: 112,
        interval: 25,
        axisLabel: {
          color: tokens.subtle,
          fontSize: 10,
          formatter: v => (v <= 100 ? `${v}%` : ''),
        },
        splitLine: { lineStyle: { color: tokens.lineSubtle, type: 'dashed' } },
      },
      series: [
        {
          ...commonSeriesProps,
          name: legendLabels.covered,
          itemStyle: { color: tokens.green, opacity: 0.88 },
          data: bucketPoints('covered'),
          markLine: {
            silent: true,
            symbol: ['none', 'none'],
            lineStyle: { color: tokens.line, type: 'dashed', width: 1 },
            label: { show: false },
            data: [{ xAxis: midX }, { yAxis: 50 }],
          },
          markArea: {
            silent: true,
            itemStyle: { color: 'rgba(49, 91, 214, 0.04)' },
            data: [[{ xAxis: midX, yAxis: 50 }, { xAxis: sufficient ? 100 : rawMaxX, yAxis: 100 }]],
          },
        },
        {
          ...commonSeriesProps,
          name: legendLabels.in_work_only,
          symbol: 'diamond',
          itemStyle: { color: tokens.amber, borderColor: tokens.bg, borderWidth: 1.5, opacity: 0.95 },
          data: bucketPoints('in_work_only'),
        },
        {
          ...commonSeriesProps,
          name: legendLabels.gap,
          itemStyle: {
            color: hasResume ? 'rgba(196, 50, 63, 0.22)' : 'rgba(92, 99, 112, 0.16)',
            borderColor: hasResume ? tokens.red : tokens.muted,
            borderWidth: 1.6,
          },
          data: bucketPoints('gap'),
        },
      ],
    }
  }, [rows, sufficient, hasResume, compact, isEn, selectedSkillId])

  return (
    <EChartSurface
      option={buildOption}
      height={compact ? 265 : 305}
      ariaLabel={isEn ? 'Skill demand vs readiness quadrant' : '能力需求与个人就绪度象限图'}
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

  const buildOption = React.useCallback(tokens => {
    const heightMax = Math.max(1, maxCount)
    return {
      animationDuration: 280,
      tooltip: {
        position: 'top',
        confine: true,
        backgroundColor: tokens.menuBg,
        borderColor: tokens.line,
        borderWidth: 1,
        textStyle: { color: tokens.ink, fontSize: 12 },
        formatter(params) {
          const val = params?.data?.raw || params?.value
          const colIdx = Number(Array.isArray(val) ? val[0] : params?.value?.[0] ?? -1)
          const rowIdx = Number(Array.isArray(val) ? val[1] : params?.value?.[1] ?? -1)
          const cellObj = params?.data?.cell
          const company = rowList[rowIdx]?.company || ''
          const track = colList[colIdx]?.label || ''
          const count = cellObj?.count ?? (Array.isArray(params?.value) ? params.value[2] : 0)
          const new7d = cellObj?.new7d ?? 0
          if (!company || !track) return ''
          return [
            `<div style="font-weight:600;margin-bottom:3px">${escapeHtml(company)} · ${escapeHtml(track)}</div>`,
            `<div>${escapeHtml(isEn ? 'Open matching roles' : '在招岗位')}: <b>${Number(count || 0)}</b></div>`,
            new7d > 0 ? `<div>${escapeHtml(isEn ? 'New in 7d' : '近 7 天新收录')}: <b>+${Number(new7d)}</b></div>` : '',
            Number(count || 0) > 0
              ? `<div style="color:${tokens.blue};margin-top:4px">${escapeHtml(isEn ? 'Click cell to open these jobs' : '点击格子查看这些岗位')}</div>`
              : '',
          ].filter(Boolean).join('')
        },
      },
      grid: {
        top: 10,
        right: 12,
        bottom: compact ? 44 : 48,
        left: compact ? 74 : 96,
      },
      xAxis: {
        type: 'category',
        data: colList.map(c => c.shortLabel || c.label),
        splitArea: { show: false },
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: tokens.muted,
          fontSize: compact ? 10 : 11,
          interval: 0,
          rotate: compact ? 18 : 12,
          formatter: v => (String(v).length > 10 ? `${String(v).slice(0, 9)}…` : v),
        },
      },
      yAxis: {
        type: 'category',
        inverse: true,
        data: rowList.map(r => r.company),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: tokens.ink,
          fontSize: compact ? 11 : 12,
          formatter: v => (String(v).length > (compact ? 7 : 10) ? `${String(v).slice(0, compact ? 6 : 9)}…` : v),
        },
      },
      visualMap: {
        min: 0,
        max: heightMax,
        show: false,
        inRange: {
          color: [tokens.layer, '#d6e3f8', '#7ba4ea', tokens.blue],
        },
      },
      series: [{
        type: 'heatmap',
        data: dataCells.map(c => ({
          value: [c.colIdx, c.rowIdx, c.count],
          cell: c,
          label: {
            color: (c.count / heightMax) >= 0.58 ? '#ffffff' : tokens.ink,
          },
        })),
        itemStyle: {
          borderRadius: 6,
          borderColor: tokens.bg,
          borderWidth: 3,
        },
        label: {
          show: true,
          fontSize: compact ? 11 : 12,
          fontWeight: 600,
          color: tokens.ink,
          formatter: p => (Number(p?.value?.[2] || 0) > 0 ? String(p.value[2]) : '·'),
        },
        emphasis: {
          itemStyle: {
            borderColor: tokens.blue,
            borderWidth: 2,
          },
        },
      }],
    }
  }, [rowList, colList, dataCells, maxCount, compact, isEn])

  const height = Math.max(compact ? 175 : 205, rowList.length * (compact ? 34 : 38) + 64)
  return (
    <EChartSurface
      option={buildOption}
      height={height}
      ariaLabel={isEn ? 'Company and role-track distribution heatmap' : '公司与岗位方向分布热力图'}
      onPointClick={params => {
        const cell = params?.data?.cell
        if (cell && cell.count > 0 && typeof onSelectCell === 'function') onSelectCell(cell)
      }}
    />
  )
}
