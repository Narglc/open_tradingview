import { UP, DOWN } from './builtins.js'

export function appearance(value = {}) {
  const color = (key, fallback) => typeof value?.[key] === 'string' && /^#[0-9a-f]{6}$/i.test(value[key])
    ? value[key] : fallback
  return {
    scale: value?.scale === 'log' ? 'log' : 'normal',
    inverted: value?.inverted === true,
    grid: ['solid', 'none', 'horizontal'].includes(value?.grid) ? value.grid : 'dotted',
    magnet: value?.magnet === true,
    extremes: value?.extremes !== false,
    priceLine: value?.priceLine !== false,
    up: color('up', UP), down: color('down', DOWN), line: color('line', '#6a9dff'),
  }
}

// Only bars whose centre falls inside the viewport participate. Prefer the
// last touch of an extreme, and use closes on curves where wicks do not exist.
export function visibleExtremes(bars, range, mode) {
  if (!range) return []
  const first = Math.max(0, Math.ceil(range.from))
  const end = Math.min(bars.length - 1, Math.floor(range.to))
  if (end < first) return []
  const curve = mode === 'area' || mode === 'line'
  const hi = curve ? 'close' : 'high', lo = curve ? 'close' : 'low'
  let top = first, bottom = first
  for (let i = first + 1; i <= end; i++) {
    if (bars[i][hi] >= bars[top][hi]) top = i
    if (bars[i][lo] <= bars[bottom][lo]) bottom = i
  }
  if (bars[top][hi] === bars[bottom][lo]) return []
  return [{ index: top, price: bars[top][hi] }, { index: bottom, price: bars[bottom][lo] }]
}
