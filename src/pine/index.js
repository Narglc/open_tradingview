export { pineExamples } from './examples.js'

// A worker evaluates one script at a time. interpret() creates all per-bar and
// per-script state inside the call, so successful workers can be reused.
const idle = new Set()
const queue = []
let running = 0
const capacity = 3

function drain() {
  while (queue.length && running < capacity) {
    const task = queue.shift()
    // Superseded chart renders already discard their entire result set.
    if (task.current && !task.current()) {
      task.resolve()
      continue
    }
    const slot = idle.values().next().value
    if (slot) {
      idle.delete(slot)
      clearTimeout(slot.timer)
    }
    let worker
    try {
      worker = slot?.worker ?? new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
    } catch (err) {
      task.reject(err)
      continue
    }
    running++
    execute(worker, task)
  }
}

function execute(worker, { input, resolve, reject }) {
  const timer = setTimeout(() => finish(Error('Pine 计算超时，已终止 Worker')), 8000)
  function finish(error, result) {
    clearTimeout(timer)
    worker.onmessage = worker.onmessageerror = worker.onerror = null
    running--
    if (error) {
      worker.terminate()
      reject(error)
    } else {
      const slot = { worker }
      slot.timer = setTimeout(() => {
        idle.delete(slot)
        worker.terminate()
      }, 30000)
      idle.add(slot)
      if (result.error) reject(Object.assign(Error(result.error), { inputs: result.inputs }))
      else resolve(result.result)
    }
    drain()
  }
  worker.onerror = e => finish(Error(e.message || 'Pine Worker 加载失败'))
  worker.onmessageerror = () => finish(Error('Pine Worker 返回的数据无效'))
  worker.onmessage = ({ data }) => finish(null, data)
  try { worker.postMessage(input) } catch (e) { finish(e) }
}

export async function runPine(
  source,
  candles,
  params = {},
  context = { symbol: 'BTC', interval: '5m', exchange: 'OKX' },
  current,
) {
  if (typeof Worker === 'undefined') {
    if (typeof document !== 'undefined') throw Error('浏览器需要支持 Web Worker 才能运行 Pine')
    const { interpret } = await import('./engine.js')
    return interpret(source, candles, params, context)
  }
  return new Promise((resolve, reject) => {
    queue.push({ input: { source, candles, params, context }, current, resolve, reject })
    drain()
  })
}
