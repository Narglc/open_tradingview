import { HistogramSeries, LineSeries, LineStyle, createSeriesMarkers } from 'lightweight-charts'
import { bandPrimitive } from './graphics.js'

function withLevels(levels) {
  return original => {
    const info = original()
    if (!levels.length) return info
    const range = info?.priceRange
    return { ...info, priceRange: {
      minValue: Math.min(range?.minValue ?? Infinity, ...levels),
      maxValue: Math.max(range?.maxValue ?? -Infinity, ...levels),
    } }
  }
}

export function markersFor(study, timeIndex) {
  if (study.visible === false) return []
  return (study.markers || []).filter(m => timeIndex.has(m.time)).map(m => ({
    ...m, shape: m.shape || (m.position === 'aboveBar' ? 'arrowDown' : 'arrowUp'),
  })).sort((a, b) => a.time - b.time)
}

export function createStudy(chart, pane, onDestroy) {
  let series = []
  let types = []
  let study
  let candles
  let levels = []
  let fill = null
  let markers = null

  function clearDecorations() {
    if (fill) series[0].detachPrimitive(fill)
    if (markers) markers.detach()
    for (const level of levels) series[0].removePriceLine(level)
    levels = []
    fill = markers = null
  }

  return {
    pane,
    update(next, bars, timeIndex, priceFormat) {
      clearDecorations()
      study = next
      candles = bars
      const visible = study.visible !== false
      // A marker-only or level-only study still needs an anchor series.
      const plots = study.plots.length ? study.plots : [{
        type: 'line', color: 'transparent', title: '', values: bars.map(c => study.overlay ? c.close : (study.levels?.[0]?.value ?? 0)),
      }]
      if (plots.length !== types.length || plots.some((p, i) => p.type !== types[i])) {
        for (const item of series) chart.removeSeries(item)
        series = plots.map(plot => chart.addSeries(plot.type === 'histogram' ? HistogramSeries : LineSeries, {}, pane.paneIndex()))
        types = plots.map(p => p.type)
      }
      const references = visible ? (study.levels || []).filter(l => Number.isFinite(l.value)) : []
      const isVolume = !study.overlay && study.plots[0]?.type === 'histogram' && study.title === 'VOLUME'
      plots.forEach((p, i) => {
        const options = {
          visible, priceLineVisible: false, lastValueVisible: false, color: p.color || '#8faef9',
          priceFormat: isVolume ? { type: 'volume' } : priceFormat,
          autoscaleInfoProvider: i === 0 && references.length ? withLevels(references.map(l => l.value)) : null,
        }
        if (p.type !== 'histogram') Object.assign(options, {
          lineStyle: study.repainting ? LineStyle.Dashed : LineStyle.Solid,
          lineWidth: Math.max(1, Math.min(4, Math.round(p.lineWidth || 1))),
          crosshairMarkerVisible: study.plots.length > 0, crosshairMarkerRadius: 3,
        })
        series[i].applyOptions(options)
        series[i].setData(bars.map(({ time }, n) => {
          const sourceIndex = n - (study.offset || 0)
          const value = p.values[sourceIndex]
          if (!Number.isFinite(value)) return { time }
          return p.colors?.[sourceIndex] ? { time, value, color: p.colors[sourceIndex] } : { time, value }
        }))
      })
      levels = references.map(l => series[0].createPriceLine({
        price: l.value, color: l.color || '#647189', lineWidth: 1, lineStyle: LineStyle.Dashed,
        axisLabelVisible: true, title: l.title === String(l.value) ? '' : (l.title || ''),
      }))
      if (visible && study.fills?.length) {
        fill = bandPrimitive(chart, series[0], () => ({ study, candles }))
        series[0].attachPrimitive(fill)
      }
      if (!study.overlay && visible && study.markers?.length) markers = createSeriesMarkers(series[0], markersFor(study, timeIndex))
    },
    destroy() {
      clearDecorations()
      for (const item of series) chart.removeSeries(item)
      onDestroy()
    },
  }
}
