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
    indigo: isDark ? '#7c86f5' : '#5e6ad2',
    teal: isDark ? '#34d399' : '#0d9488',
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
    const openSeries = rows.map(r => ({ value: r.openCount, item: r }))
    const newSeries = rows.map(r => ({ value: r.isSeedDay ? 0 : r.newCount, item: r }))
    const closedSeries = rows.map(r => ({ value: r.isSeedDay ? 0 : (r.closedCount ?? 0), item: r }))
    const maxNew = Math.max(3, ...rows.map(r => (r.isSeedDay ? 0 : Math.max(r.newCount || 0, r.closedCount || 0))))
    const maxOpen = Math.max(4, ...rows.map(r => r.openCount || 0))

    return {
      animationDuration: 360,
      color: [tokens.indigo, tokens.teal, tokens.rose],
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
            `<div style="display:flex;justify-content:space-between;gap:16px"><span>${escapeHtml(isEn ? 'Open roles' : '在招存量')}</span><b>${Number(item.openCount || 0)}</b></div>`,
          ]
          if (!item.isSeedDay) {
            rowsHtml.push(`<div style="display:flex;justify-content:space-between;gap:16px;color:${tokens.teal}"><span>${escapeHtml(isEn ? 'New additions' : '新收录')}</span><b>+${Number(item.newCount || 0)}</b></div>`)
            if (canShowClosed) {
              rowsHtml.push(`<div style="display:flex;justify-content:space-between;gap:16px;color:${tokens.muted}"><span>${escapeHtml(isEn ? 'Closed' : '已关闭')}</span><b>-${Number(item.closedCount || 0)}</b></div>`)
            }
          } else {
            rowsHtml.push(`<div style="color:${tokens.subtle};margin-top:3px;font-size:11px">${escapeHtml(isEn ? 'Baseline snapshot' : '首批收录基线日')}</div>`)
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
        data: [
          isEn ? 'Open' : '在招存量',
          isEn ? 'New' : '新增',
          ...(canShowClosed ? [isEn ? 'Closed' : '关闭'] : []),
        ],
      },
      grid: {
        top: 30,
        left: compact ? 28 : 34,
        right: compact ? 8 : 26,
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
      yAxis: [
        {
          type: 'value',
          min: 0,
          max: Math.ceil(maxOpen * 1.15),
          splitNumber: 3,
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { color: tokens.subtle, fontSize: 10 },
          splitLine: { lineStyle: { color: tokens.lineSubtle, type: 'dashed' } },
        },
        {
          type: 'value',
          show: false,
          min: 0,
          max: Math.ceil(maxNew * 2.2),
        },
      ],
      series: [
        {
          name: isEn ? 'Open' : '在招存量',
          type: 'line',
          yAxisIndex: 0,
          smooth: 0.35,
          showSymbol: rows.length <= 6,
          symbol: 'circle',
          symbolSize: 5,
          lineStyle: { width: 2, color: tokens.indigo },
          itemStyle: { color: tokens.indigo, borderColor: tokens.cardBg, borderWidth: 1.5 },
          areaStyle: {
            color: {
              type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
              colorStops: [
                { offset: 0, color: tokens.isDark ? 'rgba(124, 134, 245, 0.24)' : 'rgba(94, 106, 210, 0.16)' },
                { offset: 1, color: tokens.isDark ? 'rgba(124, 134, 245, 0.00)' : 'rgba(94, 106, 210, 0.00)' },
              ],
            },
          },
          data: openSeries,
        },
        {
          name: isEn ? 'New' : '新增',
          type: 'bar',
          yAxisIndex: 1,
          barWidth: 5,
          itemStyle: { color: tokens.teal, borderRadius: [3, 3, 0, 0], opacity: 0.68 },
          data: newSeries,
        },
        ...(canShowClosed
          ? [{
              name: isEn ? 'Closed' : '关闭',
              type: 'bar',
              yAxisIndex: 1,
              barWidth: 4,
              itemStyle: { color: tokens.rose, borderRadius: [3, 3, 0, 0], opacity: 0.42 },
              data: closedSeries,
            }]
          : []),
      ],
    }
  }, [rows, canShowClosed, compact, isEn])

  return (
    <EChartSurface
      option={buildOption}
      height={compact ? 190 : 235}
      ariaLabel={isEn ? 'Market velocity chart' : '市场招聘走势图'}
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

    const seenBucket = new Map()
    const placedRows = rows.map(r => {
      const baseX = Number(r[xKey] || 0)
      const baseY = Number(r.seniorPct || 0)
      const key = `${Math.round(baseX / 5)}:${Math.round(baseY / 8)}`
      const idx = seenBucket.get(key) || 0
      seenBucket.set(key, idx + 1)
      const offsetX = idx === 0 ? 0 : (idx % 2 === 1 ? 3.2 : -3.2) * Math.ceil(idx / 2)
      const offsetY = idx === 0 ? 0 : (idx % 2 === 1 ? -5.0 : 5.0) * Math.ceil(idx / 2)
      return {
        raw: r,
        plotX: Math.max(4, Math.min(axisMaxX - 4, baseX + offsetX)),
        plotY: Math.max(4, Math.min(99, baseY + offsetY)),
      }
    })

    const bucketPoints = status => placedRows
      .filter(p => p.raw.coverage === status)
      .map(p => {
        const r = p.raw
        const nearRight = sufficient ? p.plotX >= 70 : p.plotX >= rawMaxX * 0.70
        const nearTop = p.plotY >= 82
        return {
          value: [p.plotX, p.plotY, Number(r.companyCount || 1), r],
          name: r.shortLabel || r.label,
          symbolSize: Math.max(compact ? 9 : 11, Math.min(compact ? 18 : 24, 7 + Number(r.companyCount || 1) * 2)),
          label: { position: nearRight ? 'left' : (nearTop ? 'bottom' : 'top') },
          itemStyle: selectedSkillId && selectedSkillId === r.id
            ? { borderWidth: 2.5, borderColor: tokens.ink, shadowBlur: 8, shadowColor: 'rgba(94, 106, 210, 0.25)' }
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
      labelLayout: { hideOverlap: true, moveOverlap: 'shiftY' },
      emphasis: { scale: 1.25 },
    }

    return {
      animationDuration: 360,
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
        min: 0,
        max: axisMaxX,
        splitNumber: 4,
        axisLine: { show: false },
        axisTick: { show: false },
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
        max: 110,
        interval: 25,
        axisLine: { show: false },
        axisTick: { show: false },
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
            data: [{ xAxis: midX }, { yAxis: 50 }],
          },
          markArea: {
            silent: true,
            itemStyle: { color: tokens.isDark ? 'rgba(124, 134, 245, 0.05)' : 'rgba(94, 106, 210, 0.035)' },
            label: {
              show: true,
              position: 'insideTopRight',
              distance: 6,
              fontSize: 10,
              color: tokens.subtle,
              formatter: isEn ? 'High Priority' : '多数要 · 资深更重',
            },
            data: [[{ xAxis: midX, yAxis: 50 }, { xAxis: sufficient ? 100 : rawMaxX, yAxis: 100 }]],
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

  return (
    <EChartSurface
      option={buildOption}
      height={compact ? 255 : 275}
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

  const buildOption = React.useCallback(tokens => {
    const heightMax = Math.max(1, maxCount)
    const rangeColors = tokens.isDark
      ? ['#171b23', '#232842', '#353e7a', '#4f46e5', '#6e7bf2']
      : ['#f3f5f8', '#e6e9fc', '#c7cdf7', '#8994ea', '#5e6ad2']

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
          const company = rowList[rowIdx]?.company || ''
          const track = colList[colIdx]?.label || ''
          const count = cellObj?.count ?? (Array.isArray(val) ? val[2] : 0)
          const new7d = cellObj?.new7d ?? 0
          if (!company || !track) return ''
          return [
            `<div style="font-weight:600;margin-bottom:4px;color:${tokens.ink}">${escapeHtml(company)} · ${escapeHtml(track)}</div>`,
            `<div style="display:flex;justify-content:space-between;gap:14px"><span style="color:${tokens.muted}">${escapeHtml(isEn ? 'Open roles' : '在招')}</span><b>${Number(count || 0)}</b></div>`,
            new7d > 0 ? `<div style="display:flex;justify-content:space-between;gap:14px;color:${tokens.teal}"><span>${escapeHtml(isEn ? 'New 7d' : '近7天新开')}</span><b>+${Number(new7d)}</b></div>` : '',
            Number(count || 0) > 0
              ? `<div style="color:${tokens.indigo};font-size:11px;margin-top:4px">${escapeHtml(isEn ? 'Click cell to open jobs' : '点击格子查看这批岗位')}</div>`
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
            borderColor: tokens.indigo,
            borderWidth: 2,
          },
        },
      }],
    }
  }, [rowList, colList, dataCells, maxCount, compact, isEn])

  const height = Math.max(compact ? 175 : 210, rowList.length * (compact ? 34 : 38) + 54)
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
