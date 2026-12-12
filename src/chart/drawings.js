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

function validColor(color) {
  return typeof color === 'string' && /^#[a-f\d]{6}$/i.test(color)
}

export function drawingColor(item) {
  if (item.color) return item.color
  if (item.type === 'measure' && item.end) return item.end.price >= item.start.price ? '#69d9bc' : '#ff919e'
  if (item.type === 'rectangle') return '#79a7ff'
  if (item.type === 'channel') return '#52c6bb'
  if (item.type === 'fib') return '#a8b5ca'
  return '#e7aa65'
}

function sameDrawing(a, b) {
  return a === b || JSON.stringify(a) === JSON.stringify(b)
}

// Use the same logical positions for editing and rendering partially loaded drawings.
export function anchorIndices(item, indexOf) {
  const first = indexOf(item.start.time)
  if (item.type === 'horizontal' || !item.end) return first == null ? null : { start: first }
  const last = indexOf(item.end.time)
  const third = item.type === 'channel' && item.third ? indexOf(item.third.time) : null
  if (first == null && last == null && third == null) return null
  const start = first ?? (last != null ? last - item.bars : third - item.thirdBars)
  const positions = { start, end: last ?? start + item.bars }
  if (item.type === 'channel' && item.third) positions.third = third ?? start + item.thirdBars
  return positions
}

function moveAnchor(item, anchor, point, indexOf) {
  if (!validPoint(point)) return null
  const index = indexOf(point.time)
  if (!Number.isInteger(index)) return null
  const moved = { ...item, [anchor]: point }
  if (item.type === 'horizontal') return moved
  const positions = anchorIndices(item, indexOf)
  if (!positions) return null
  positions[anchor] = index
  moved.bars = positions.end - positions.start
  if (item.type === 'channel') {
    if (!moved.bars && moved.start.price === moved.end.price) return null
    moved.thirdBars = positions.third - positions.start
  }
  return validDrawing(moved) ? moved : null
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
  for (const item of items.values()) if (!validColor(item.color)) delete item.color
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
  return function sync(key, changes = []) {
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

    // Pending writes keep the original disk value as their precondition, even
    // if the same stroke was edited several times while storage was unavailable.
    for (const [id, edit] of book.pending) {
      if (storage && !sameDrawing(items.get(id), edit.before)) {
        book.pending.delete(id)
        continue
      }
      if (edit.after) items.set(id, edit.after)
      else items.delete(id)
    }
    const applied = []
    for (let { before, after } of changes) {
      if (after && !after.id) {
        let order = Date.now()
        for (const item of items.values()) order = Math.max(order, item.order + 1)
        after = { ...after, id: drawingId(), order }
      }
      const id = (before ?? after).id
      // A peer may have deleted or replaced this stroke before the storage event.
      if (!sameDrawing(items.get(id), before) || sameDrawing(before, after)) continue
      applied.push({ before, after })
      const pending = book.pending.get(id)
      book.pending.set(id, { before: pending ? pending.before : before, after })
      if (after) items.set(id, after)
      else items.delete(id)
    }
    for (const [id, edit] of book.pending) {
      if (!storage) continue
      const name = storagePrefix + key + '.' + id
      try {
        // Independent keys make even simultaneous additions from two tabs commute.
        if (edit.after) storage.setItem(name, JSON.stringify(edit.after))
        else if (edit.before?.legacy) storage.setItem(name, 'null')
        else storage.removeItem(name)
        book.pending.delete(id)
      } catch { report() }
    }
    book.items = items
    const sorted = [...items.values()].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
    return { sorted, applied }
  }
}

export function createDrawings({ indexOf, repaint, onState, onStorageError, getStorage = () => localStorage }) {
  let key
  let saved = []
  // Only clicks advance the draft. A hover can disappear without losing the channel baseline.
  let draft = null
  let preview = null
  let tool = 'crosshair'
  let selection = null
  let anchor = null
  let moved = null
  let past = [], future = []
  const sync = createDrawingStore(getStorage, onStorageError)

  function notify() {
    const available = saved.length > 0 || draft !== null
    onState?.({ canUndo: available || past.length > 0, canClear: available })
  }

  function cancel() {
    if (!draft && !selection) return
    draft = preview = selection = anchor = moved = null
    repaint()
    notify()
  }

  function refresh(changes) {
    const { sorted, applied } = sync(key, changes)
    const current = new Map(sorted.map(item => [item.id, item]))
    // Only invalidate history belonging to strokes changed by a different tab.
    const remote = new Set(saved.filter(item => !sameDrawing(current.get(item.id), item)).map(item => item.id))
    for (const { before } of applied) if (before) remote.delete(before.id)
    if (remote.size) {
      const keep = edit => !remote.has((edit.before ?? edit.after).id)
      past = past.filter(keep)
      future = future.filter(keep)
    }
    if (selection) {
      if (remote.has(selection.id)) anchor = moved = null
      selection = current.get(selection.id) ?? null
    }
    saved = sorted
    return applied[0]
  }

  function commit(before, after) {
    const edit = refresh([{ before, after }])
    if (edit) {
      past.push(edit)
      future = []
    }
    repaint()
    notify()
  }

  function history(undo) {
    if (draft || anchor) { cancel(); return }
    const edit = undo ? past.pop() : future.pop()
    // Existing drawings can still be undone in reverse order after a reload.
    const change = edit ?? (undo && saved.length ? { after: saved.at(-1) } : null)
    if (!change) return
    const { before, after } = change
    const applied = refresh([undo ? { before: after, after: before } : change])
    if (applied) {
      const target = undo ? future : past
      target.push(change)
      if (tool === 'crosshair') selection = applied.after ?? null
    }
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
    get canRedo() { return !draft && future.length > 0 },
    get selection() { return selection },
    get dragging() { return !!anchor },
    get items() {
      if (moved) return saved.map(item => item === selection ? moved : item)
      return draft ? [...saved, preview ? extend(preview) : draft] : saved
    },
    select(identity) {
      key = identity
      draft = preview = selection = anchor = moved = null
      past = []
      future = []
      saved = sync(key).sorted
      repaint()
      notify()
    },
    storageChanged(name) {
      if (!key || (name !== null && name !== legacyPrefix + key && !name.startsWith(storagePrefix + key + '.'))) return
      refresh()
      repaint()
      notify()
    },
    setTool(next) {
      tool = tools.includes(next) ? next : 'crosshair'
      cancel()
      return tool
    },
    cancel,
    pick(id) {
      if (tool !== 'crosshair') return
      anchor = moved = null
      selection = saved.find(item => item.id === id) ?? null
      repaint()
      notify()
    },
    beginDrag(name) {
      if (selection && ['start', 'end', 'third'].includes(name) && selection[name]) anchor = name
    },
    drag(point) {
      if (!anchor) return
      moved = moveAnchor(selection, anchor, point, indexOf)
      repaint()
    },
    endDrag(point) {
      if (!anchor) return
      const after = moveAnchor(selection, anchor, point, indexOf)
      anchor = moved = null
      if (after) commit(selection, after)
      else repaint()
    },
    setColor(color) {
      if (!selection || anchor || (color !== null && !validColor(color))) return
      const after = { ...selection }
      if (color === null) delete after.color
      else after.color = color
      commit(selection, after)
    },
    removeSelected() {
      if (selection && !anchor) commit(selection)
    },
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
        const item = draft
        draft = null
        commit(undefined, item)
        return
      }
      repaint()
      notify()
    },
    undo() { history(true) },
    redo() { history(false) },
    clear() {
      if (!key) return
      saved = sync(key, saved.map(before => ({ before }))).sorted
      draft = preview = selection = anchor = moved = null
      past = []
      future = []
      repaint()
      notify()
    },
  }
}
