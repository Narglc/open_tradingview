import { marketValue, sources } from './builtins.js'

const span = 500
const deviations = span - 1
export const endpointBars = span + deviations - 1

// One kernel per invocation. Centering the sums at the observed value keeps a
// flat price exactly flat, including on small ticks and at zero band width.
export function createNW(candles, { source, bandwidth, repaint }, charge, reserveHistory) {
  if (!sources.includes(source) || !Number.isFinite(bandwidth) || bandwidth <= 0 || typeof repaint !== 'boolean')
    throw Error('oc.nw 需要行情源名称、正带宽和重绘开关')
  reserveHistory(span * 3)
  charge(span)
  const weights = Float64Array.from({ length: span }, (_, d) => Math.exp(-0.5 * (d / bandwidth) ** 2))
  const value = i => marketValue(candles[i], source)
  const kernel = repaint ? centered() : endpoint()
  return (i, params) => {
    if (params.source !== source || params.bandwidth !== bandwidth || params.repaint !== repaint)
      throw Error('oc.nw 的参数在计算期间必须固定')
    return candles.length ? kernel(i) : [null, null, null]
  }

  function centered() {
    // Reserve the preceding candle for crossing tests. Fit only the trailing
    // window, evaluating all its prices on each side of each observation.
    const count = Math.min(span, candles.length - 1)
    const first = candles.length - count
    if (count < 2) return i => [null, null, value(i)]
    charge(count * count)
    const sample = Array.from({ length: count }, (_, j) => value(first + j))
    let error = 0
    const fit = sample.map((price, i) => {
      let sum = 0, total = 0
      for (let j = 0; j < count; j++) {
        const weight = weights[Math.abs(i - j)]
        sum += (sample[j] - price) * weight
        total += weight
      }
      const offset = sum / total
      error += Math.abs(offset)
      return price + offset
    })
    const width = error / (count - 1)
    return i => i < first ? [null, null, value(i)] : [fit[i - first], width, sample[i - first]]
  }

  function endpoint() {
    const den = weights.reduce((sum, w) => sum + w, 0)
    const prices = new Float64Array(span)
    const errors = new Float64Array(deviations)
    let total = 0, next = 0
    return i => {
      if (i !== next++) throw Error('非重绘 oc.nw 需要逐根计算')
      const price = value(i)
      prices[i % span] = price
      if (i < span - 1) return [null, null, price]
      charge(span)
      let sum = 0
      for (let lag = 1; lag < span; lag++)
        sum += (prices[(i - lag) % span] - price) * weights[lag]
      const offset = sum / den
      const index = i % deviations
      total -= errors[index]
      errors[index] = Math.abs(offset)
      total += errors[index]
      // Rebase once per block so rounded-off old outliers cannot linger.
      if (index === deviations - 1) total = errors.reduce((a, b) => a + b, 0)
      return [price + offset, i + 1 < endpointBars ? null : Math.max(0, total) / deviations, price]
    }
  }
}
