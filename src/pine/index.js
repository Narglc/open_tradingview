export { pineExamples } from './examples.js'

export async function runPine(
  source,
  candles,
  params = {},
  context = { symbol: 'BTC', interval: '5m', exchange: 'OKX' },
) {
  // Node callers run the same bounded data-only interpreter as the browser worker.
  if (typeof Worker === 'undefined') {
    if (typeof document !== 'undefined') throw Error('浏览器需要支持 Web Worker 才能运行 Pine')
    const { interpret } = await import('./engine.js')
    return interpret(source, candles, params, context)
  }
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
  return new Promise((resolve, reject) => {
    const finish = (fn, value) => {
      clearTimeout(timer)
      worker.terminate()
      fn(value)
    }
    const timer = setTimeout(() => finish(reject, Error('Pine 计算超时，已终止 Worker')), 8000)
    worker.onerror = (e) => finish(reject, Error(e.message || 'Pine Worker 加载失败'))
    worker.onmessageerror = () => finish(reject, Error('Pine Worker 返回的数据无效'))
    worker.onmessage = ({ data }) =>
      data.error ? finish(reject, Error(data.error)) : finish(resolve, data.result)
    try {
      worker.postMessage({ source, candles, params, context })
    } catch (e) {
      finish(reject, e)
    }
  })
}
