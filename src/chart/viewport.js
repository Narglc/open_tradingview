// Logical ranges include both end bars and may extend into either empty margin.
export function centeredRange(center, bars) {
  const radius = (bars - 1) / 2
  return { from: center - radius, to: center + radius }
}

// An arbitrary instant between two loaded opens belongs to the earlier bar.
export function candleAtTime(candles, time) {
  if (!Number.isFinite(time) || !candles.length || time < candles[0].time || time > candles.at(-1).time) return -1
  let low = 0
  let high = candles.length - 1
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (candles[mid].time <= time) low = mid
    else high = mid - 1
  }
  return low
}

export function restoreRange(range, previous, next, nextIndex, followLatest = true) {
  if (!range || !next.length || !previous.length) return null
  const last = previous.length - 1
  if (followLatest && range.to >= last && next.at(-1).time >= previous[last].time) {
    const shift = next.length - previous.length
    return { from: range.from + shift, to: range.to + shift }
  }
  const center = (range.from + range.to) / 2
  const anchor = Math.max(0, Math.min(last, Math.round(center)))
  const match = nextIndex.get(previous[anchor].time)
  if (match !== undefined) return { from: range.from + (match - anchor), to: range.to + (match - anchor) }

  // A rolling window can evict the center while retaining one side.
  for (let i = Math.max(0, Math.floor(range.from)); i <= Math.min(last, Math.ceil(range.to)); i++) {
    const j = nextIndex.get(previous[i].time)
    if (j !== undefined) return { from: range.from + (j - i), to: range.to + (j - i) }
  }
  const width = range.to - range.from
  if (previous[anchor].time < next[0].time) return { from: 0, to: width }
  const nearest = candleAtTime(next, previous[anchor].time)
  if (nearest >= 0) return centeredRange(nearest, width + 1)
  const to = next.length - 1
  return { from: to - width, to }
}

// Observe the range *after* the native gesture. A zoom changes spacing and
// offset separately, so synchronous range notifications include an intermediate
// position. Only a released touch needs more samples for native kinetic scroll.
export function watchHistoryEdges(canvas, scale, getCandles, onEdge, signal) {
  const pointers = new Map()
  const notified = new Map()
  let previous = null
  let frame = 0
  let inputDirection = null
  let coastUntil = 0
  let lastWheel = -Infinity
  let moved = false
  let pinchSpan = 0

  function interrupt() {
    cancelAnimationFrame(frame)
    frame = 0
    previous = inputDirection = null
    coastUntil = 0
    moved = false
  }

  function notify(direction, time) {
    if (notified.get(direction) === time) return
    notified.set(direction, time)
    onEdge(direction)
  }

  function sample(now) {
    frame = 0
    const before = previous
    const after = scale.getVisibleLogicalRange()
    const candles = getCandles()
    const intent = inputDirection
    previous = inputDirection = null
    if (!before || !after || !candles.length) return

    const left = after.from - before.from
    const right = after.to - before.to
    const epsilon = 1e-6
    const changed = Math.abs(left) > epsilon || Math.abs(right) > epsilon
    if (coastUntil && changed) coastUntil = now + 120
    if (now < coastUntil) {
      previous = after
      frame = requestAnimationFrame(sample)
    } else coastUntil = 0

    // At the hard scroll limit a second outward drag/wheel cannot move the
    // range. Its direction still lets the caller retry a failed page.
    const retryZoom = !changed && intent === 'zoomOut'
    if (after.from <= 0.5 && (left < -epsilon || retryZoom || (!changed && intent === 'older'))) notify('older', candles[0].time)
    if (after.to >= candles.length - 1.5 && (right > epsilon || retryZoom || (!changed && intent === 'newer'))) notify('newer', candles.at(-1).time)
  }

  function observe(direction = null) {
    previous ??= scale.getVisibleLogicalRange()
    inputDirection = direction
    if (!frame) frame = requestAnimationFrame(sample)
  }
  function begin() {
    interrupt()
    notified.clear()
  }
  const capture = { capture: true, passive: true, signal }
  canvas.addEventListener('pointerdown', event => {
    if (!pointers.size) {
      begin()
      lastWheel = -Infinity
    }
    const box = canvas.getBoundingClientRect()
    // The left scale is hidden. Exclude the right scale and the pane dividers.
    if (event.button !== 0 || event.target.tagName !== 'CANVAS' || event.clientX - box.left >= scale.width()) return
    pointers.set(event.pointerId, { x: event.clientX, axis: event.clientY >= box.bottom - scale.height() })
  }, capture)
  window.addEventListener('pointermove', event => {
    const point = pointers.get(event.pointerId)
    if (!point || pointers.size !== 1) return
    const dx = event.clientX - point.x
    if (Math.abs(dx) < (moved ? 0.01 : 5)) return
    point.x = event.clientX
    moved = true
    if (point.axis) observe(dx > 0 ? 'older' : null)
    else observe(dx > 0 ? 'older' : 'newer')
  }, capture)
  function pinch(event) {
    if (pointers.size !== 2 || event.touches.length !== 2) return
    const [a, b] = event.touches
    const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
    if (event.type === 'touchmove' && distance !== pinchSpan) {
      moved = true
      observe(distance < pinchSpan ? 'zoomOut' : null)
    }
    pinchSpan = distance
  }
  canvas.addEventListener('touchstart', pinch, capture)
  canvas.addEventListener('touchmove', pinch, capture)
  window.addEventListener('pointerup', event => {
    if (!pointers.delete(event.pointerId) || pointers.size || !moved || event.pointerType !== 'touch') return
    coastUntil = performance.now() + 120
    observe(inputDirection)
  }, capture)
  window.addEventListener('pointercancel', event => {
    if (pointers.delete(event.pointerId)) interrupt()
  }, capture)
  canvas.addEventListener('wheel', event => {
    if (!event.deltaX && !event.deltaY) return
    const now = performance.now()
    if (now - lastWheel > 200) begin()
    lastWheel = now
    if (event.deltaX) observe(event.deltaX < 0 ? 'older' : 'newer')
    else observe(event.deltaY > 0 ? 'zoomOut' : null)
  }, capture)
  signal.addEventListener('abort', interrupt, { once: true })
  return interrupt
}
