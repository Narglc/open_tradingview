const legacyPrefix = 'openchart.drawings.v1.'
const storagePrefix = 'openchart.drawings.v2.'
const tools = ['horizontal', 'trend', 'measure', 'rectangle', 'fib', 'channel']
const signedPrice = new Intl.NumberFormat('en-US', { signDisplay: 'exceptZero', maximumSignificantDigits: 6 })
const signedPercent = new Intl.NumberFormat('en-US', {
  signDisplay: 'exceptZero', minimumFractionDigits: 2, maximumFractionDigits: 2,
})

export function measurementLabels(start, end, bars) {
  const delta = end - start
  const percent = start === 0 ? NaN : delta / Math.abs(start) * 100
  const formatter = Math.abs(percent) < 0.01 && percent !== 0 ? signedPrice : signedPercent
  const relative = Number.isFinite(percent) ? formatter.format(percent) + '%' : '—'
  return [`${signedPrice.format(delta)} (${relative})`, `${bars > 0 ? '+' : ''}${bars} 根 K 线`]
}

function validPoint(point) {
  return Number.isFinite(point?.time) && Number.isFinite(point.price)
}

function validDrawing(item) {
  if (!validPoint(item?.start) || !tools.includes(item.type)) return false
  if (item.type === 'horizontal') return true
  if (!validPoint(item.end) || !Number.isSafeInteger(item.bars)) return false
  return item.type !== 'channel' || (validPoint(item.third) && Number.isSafeInteger(item.thirdBars))
}

function parse(raw) {
  try { return JSON.parse(raw) } catch { return undefined }
}

function readMarket(storage, key) {
  const items = new Map()
  const legacy = parse(storage.getItem(legacyPrefix + key))
  if (Array.isArray(legacy)) {
    const repeats = new Map()
    legacy.forEach((item, order) => {
      if (!validDrawing(item)) return
      // Independently opened tabs must agree on the ID, even for identical old strokes.
      const shape = JSON.stringify([item.type, item.start.time, item.start.price, item.end?.time, item.end?.price, item.bars])
      const occurrence = repeats.get(shape) || 0
      repeats.set(shape, occurrence + 1)
      const id = typeof item.id === 'string' && item.id ? item.id : 'v1.' + shape + '.' + occurrence
      items.set(id, { ...item, id, order, legacy: true })
    })
  }
  const prefix = storagePrefix + key + '.'
  for (let i = 0; i < storage.length; i++) {
    const name = storage.key(i)
    if (!name?.startsWith(prefix)) continue
    const id = name.slice(prefix.length)
    const raw = storage.getItem(name)
    // A tombstone hides an individual stroke in the read-only v1 array.
    if (raw === 'null') { items.delete(id); continue }
    const item = parse(raw)
    if (validDrawing(item) && item.id === id && Number.isSafeInteger(item.order)) items.set(id, item)
  }
  return items
}

function drawingId() {
  return crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4)),
    n => n.toString(16).padStart(8, '0')).join('')
}

function createDrawingStore(getStorage, onError) {
  const markets = new Map()
  let reported = false
  function report() {
    if (reported) return
    reported = true
    onError?.()
  }
  return function sync(key, addition, remove = []) {
    let book = markets.get(key)
    if (!book) {
      book = { items: new Map(), pending: new Map() }
      markets.set(key, book)
    }
    let storage
    let items = book.items
    try {
      const local = getStorage()
      items = readMarket(local, key)
      storage = local
    } catch { report() }

    if (addition) {
      let order = Date.now()
      for (const item of items.values()) order = Math.max(order, item.order + 1)
      for (const edit of book.pending.values()) order = Math.max(order, edit.item.order + 1)
      const item = { ...addition, id: drawingId(), order }
      book.pending.set(item.id, { item, remove: false })
    }
    // Undo and clear target exactly the IDs that were displayed at the gesture.
    for (const item of remove) book.pending.set(item.id, { item, remove: true })
    for (const [id, edit] of book.pending) {
      if (edit.remove) items.delete(id)
      else items.set(id, edit.item)
      if (!storage) continue
      const name = storagePrefix + key + '.' + id
      try {
        // Independent keys make even simultaneous additions from two tabs commute.
        if (!edit.remove) storage.setItem(name, JSON.stringify(edit.item))
        else if (edit.item.legacy) storage.setItem(name, 'null')
        else storage.removeItem(name)
        book.pending.delete(id)
      } catch { report() }
    }
    book.items = items
    return [...items.values()].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
  }
}

export function createDrawings({ indexOf, repaint, onState, onStorageError, getStorage = () => localStorage }) {
  let key
  let saved = []
  // Only clicks advance the draft. A hover can disappear without losing the channel baseline.
  let draft = null
  let preview = null
  let tool = 'crosshair'
  const sync = createDrawingStore(getStorage, onStorageError)

  function notify() {
    const available = saved.length > 0 || draft !== null
    onState?.({ canUndo: available, canClear: available })
  }

  function cancel() {
    if (!draft) return
    draft = preview = null
    repaint()
    notify()
  }

  function extend(point) {
    const bars = indexOf(point.time) - indexOf(draft.start.time)
    return draft.end ? { ...draft, third: point, thirdBars: bars } : { ...draft, end: point, bars }
  }

  notify()
  return {
    get active() { return tool !== 'crosshair' },
    get pending() { return draft !== null },
    get items() { return draft ? [...saved, preview ? extend(preview) : draft] : saved },
    select(identity) {
      key = identity
      draft = preview = null
      saved = sync(key)
      repaint()
      notify()
    },
    storageChanged(name) {
      if (!key || (name !== null && name !== legacyPrefix + key && !name.startsWith(storagePrefix + key + '.'))) return
      saved = sync(key)
      repaint()
      notify()
    },
    setTool(next) {
      tool = tools.includes(next) ? next : 'crosshair'
      cancel()
      return tool
    },
    cancel,
    reconcile() {
      if (!draft) return
      if (indexOf(draft.start.time) === undefined || (draft.end && indexOf(draft.end.time) === undefined)) cancel()
      else if (preview && indexOf(preview.time) === undefined) {
        preview = null
        repaint()
      }
    },
    move(point) {
      if (!draft) return
      preview = point
      repaint()
    },
    click(point) {
      if (!validPoint(point) || !key || tool === 'crosshair') return
      if (tool === 'channel' && draft && !draft.end &&
          point.time === draft.start.time && point.price === draft.start.price) return
      preview = null
      draft = draft ? extend(point) : { type: tool, start: point }
      if (validDrawing(draft)) {
        saved = sync(key, draft)
        draft = null
      }
      repaint()
      notify()
    },
    undo() {
      if (draft) { cancel(); return }
      if (!saved.length) return
      saved = sync(key, null, [saved.at(-1)])
      repaint()
      notify()
    },
    clear() {
      if (!saved.length && !draft) return
      saved = sync(key, null, saved)
      draft = preview = null
      repaint()
      notify()
    },
  }
}
