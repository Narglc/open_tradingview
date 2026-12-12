import { interpret } from './engine.js'
self.onmessage = ({ data: { source, candles, params, context } }) => {
  try {
    self.postMessage({ result: interpret(source, candles, params, context) })
  } catch (e) {
    self.postMessage({ error: e.message || String(e), inputs: e.inputs })
  }
}
