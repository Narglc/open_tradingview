import { button, el } from '../ui.js'
import { drawingColor } from './drawings.js'

const names = {
  horizontal: '水平线', trend: '趋势线', measure: '区间测量',
  rectangle: '矩形', fib: '斐波那契回撤', channel: '平行通道',
}

export function createDrawingEditor(root, chart, drawings, dragPoint, signal) {
  const toolbar = el('div', 'otv-drawing-toolbar')
  toolbar.hidden = true
  toolbar.setAttribute('role', 'toolbar')
  toolbar.setAttribute('aria-label', '画线编辑')
  const label = el('span')
  const color = el('input')
  color.type = 'color'
  color.title = '画线颜色'
  color.setAttribute('aria-label', color.title)
  color.addEventListener('change', () => drawings.setColor(color.value))
  const reset = button('恢复默认颜色', () => drawings.setColor(null))
  reset.textContent = '默认'
  const undo = button('撤销', drawings.undo, '', 'undo')
  const redo = button('重做', drawings.redo, 'otv-drawing-redo', 'undo')
  const remove = button('删除选中画线', deleteSelection, 'otv-drawing-delete', 'trash')
  const close = button('取消选择', dismiss, '', 'close')
  toolbar.append(label, color, reset, undo, redo, remove, close)
  root.append(toolbar)
  root.tabIndex = -1

  // Only handles receive drag events. Wheel events still bubble to the chart,
  // and the DOM controls stay out of chart snapshots.
  const layer = el('div', 'otv-drawing-handles')
  chart.chartElement().append(layer)
  const handles = ['start', 'end', 'third'].map(name => {
    const handle = el('span', 'otv-drawing-anchor')
    handle.hidden = true
    handle.dataset.anchor = name
    layer.append(handle)
    return handle
  })
  let drag = null
  function showAnchors(shape, size) {
    layer.hidden = !shape
    if (!shape) return
    // Lift the toolbar above nearby handles when the price pane fills the chart.
    const height = root.clientHeight
    let bottom = 38
    const points = [shape.start, shape.end, shape.third].filter(Boolean)
    for (const [x, y] of points.sort((a, b) => b[1] - a[1])) {
      if (x < 0 || x > size.width || y < 0 || y > size.height) continue
      const distance = height - y
      if (distance > bottom - 12 && distance < bottom + 54) bottom = distance + 14
    }
    toolbar.style.bottom = Math.min(bottom, height - 46) + 'px'
    layer.style.width = size.width + 'px'
    layer.style.height = size.height + 'px'
    for (const handle of handles) {
      const point = shape[handle.dataset.anchor]
      handle.hidden = !point
      if (!point) continue
      handle.style.left = point[0] + 'px'
      handle.style.top = point[1] + 'px'
    }
  }
  function update(state) {
    const item = drawings.selection
    if (!drawings.dragging) drag = null
    if (!item) layer.hidden = true
    toolbar.hidden = !item && !drawings.canRedo
    for (const control of [label, color, reset, remove]) control.hidden = !item
    if (item) {
      label.textContent = names[item.type]
      color.value = drawingColor(item)
      reset.disabled = !item.color
    }
    undo.disabled = !state.canUndo
    redo.disabled = !drawings.canRedo
  }
  function dismiss() {
    drawings.cancel()
    toolbar.hidden = true
  }
  function deleteSelection() {
    drawings.removeSelected()
    toolbar.hidden = undo.disabled
    root.focus({ preventScroll: true })
  }
  function pick(item) {
    if (!item) { dismiss(); return }
    drawings.pick(item.id)
    root.focus({ preventScroll: true })
  }
  root.addEventListener('keydown', event => {
    if (event.target === color || event.altKey || event.isComposing) return
    const key = event.key.toLowerCase()
    if (event.ctrlKey || event.metaKey) {
      if (key === 'y' || (key === 'z' && event.shiftKey)) drawings.redo()
      else if (key === 'z') drawings.undo()
      else return
    } else if (key === 'escape') dismiss()
    else if (key === 'delete' && drawings.selection) deleteSelection()
    else return
    event.preventDefault()
  })

  layer.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return
    event.preventDefault()
    root.focus({ preventScroll: true })
    layer.setPointerCapture(event.pointerId)
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY }
    drawings.beginDrag(event.target.dataset.anchor)
  })
  function destination(event) {
    if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 3) return null
    return dragPoint(event)
  }
  layer.addEventListener('pointermove', event => {
    if (drag?.id === event.pointerId) drawings.drag(destination(event))
  })
  layer.addEventListener('pointerup', event => {
    if (drag?.id !== event.pointerId) return
    drawings.endDrag(destination(event))
    drag = null
  })
  function cancelDrag() {
    drag = null
    drawings.endDrag(null)
  }
  layer.addEventListener('lostpointercapture', cancelDrag)
  layer.addEventListener('pointercancel', cancelDrag)
  window.addEventListener('blur', cancelDrag, { signal })
  return { pick, dismiss, update, showAnchors }
}
