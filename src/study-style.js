import { el } from './ui.js'

// Keep raw calculation results intact. A template can then restore the original
// script colors without running the script again or changing its source.
export function styledPlots(plots, overrides) {
  if (!overrides?.length) return plots
  return plots.map((plot, i) => {
    const style = overrides[i]
    if (!style) return plot
    const copy = { ...plot }
    if (!plot.colors && /^#[\da-f]{6}$/i.test(style.color))
      copy.color = style.color + (plot.color?.slice(7) ?? '')
    if (plot.type === 'line' && [1, 2, 3, 4].includes(style.width)) copy.lineWidth = style.width
    return copy
  })
}

export function styleControls(form, plots, overrides) {
  const section = el('details', 'plot-styles')
  section.append(el('summary', '', '线条与颜色'))
  const controls = []
  for (const [index, plot] of plots.entries()) {
    if (plot.colors && plot.type !== 'line') continue
    const title = plot.title || '曲线 ' + (index + 1)
    const row = el('div', 'setting-row plot-row')
    row.append(el('span', '', title))
    const color = el('input')
    color.type = 'color'
    color.setAttribute('aria-label', title + ' 颜色')
    const baseColor = plot.color.slice(0, 7).toLowerCase()
    color.value = overrides?.[index]?.color ?? baseColor
    if (plot.colors) row.append(el('small', '', '动态配色'))
    else row.append(color)

    const width = el('select')
    const baseWidth = plot.lineWidth ?? 1
    if (plot.type === 'line') {
      width.setAttribute('aria-label', title + ' 线宽')
      for (const n of [1, 2, 3, 4]) width.append(new Option(n + ' px', String(n)))
      width.value = String(overrides?.[index]?.width ?? baseWidth)
      row.append(width)
    }
    controls.push({ index, color, baseColor, width, baseWidth })
    section.append(row)
  }
  if (controls.length) form.append(section)
  let reset = false
  return {
    reset() {
      reset = true
      for (const control of controls) {
        control.color.value = control.baseColor
        control.width.value = String(control.baseWidth)
      }
    },
    read() {
      // Temporarily absent curves (e.g. a disabled volume MA) keep their style.
      const styles = !reset && Array.isArray(overrides) ? overrides.slice() : []
      for (const { index, color, baseColor, width, baseWidth } of controls) {
        const style = {}
        if (color.isConnected && color.value !== baseColor) style.color = color.value
        if (width.value && Number(width.value) !== baseWidth) style.width = Number(width.value)
        styles[index] = Object.keys(style).length ? style : null
      }
      return styles.some(Boolean) ? styles : null
    },
  }
}
