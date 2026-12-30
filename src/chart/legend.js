const icons = {
  settings: ['M3 5h10m4 0h4M3 12h3m4 0h11M3 19h9m4 0h5', 'M15 2v6M8 9v6m6 1v6'],
  visible: ['M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z', 'M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z'],
  hidden: ['m3 3 18 18M9.6 5.3A12 12 0 0 1 12 5c6.4 0 10 7 10 7a18 18 0 0 1-3.1 4.2M6.1 6.8A20 20 0 0 0 2 12s3.6 7 10 7c1.6 0 3.1-.4 4.4-1'],
  remove: ['m6 6 12 12M18 6 6 18'],
}
const volumeFormat = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 })
const priceFormat = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 7 })

function control(label, icon, callback) {
  const button = document.createElement('button')
  button.type = 'button'
  button.title = label
  button.setAttribute('aria-label', label)
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  for (const path of icons[icon]) {
    const shape = document.createElementNS(svg.namespaceURI, 'path')
    shape.setAttribute('d', path)
    svg.append(shape)
  }
  button.append(svg)
  button.addEventListener('click', callback)
  return button
}

export function createLegend(study, callbacks) {
  const fixed = Number.isInteger(study.precision) && study.precision >= 0 && study.precision <= 20
    ? new Intl.NumberFormat('en-US', { minimumFractionDigits: study.precision, maximumFractionDigits: study.precision })
    : null
  const formatter = fixed || (study.format === 'volume' || study.title === 'VOLUME' ? volumeFormat : priceFormat)
  const row = document.createElement('div')
  row.className = 'otv-chart-legend'
  row.dataset.studyId = study.id
  const title = document.createElement('strong')
  title.textContent = study.title
  row.append(title)
  if (study.repainting != null) {
    row.classList.add('otv-chart-envelope')
    const mode = document.createElement('span')
    mode.className = study.repainting || study.warning ? 'otv-chart-caution' : 'otv-chart-mode'
    mode.textContent = study.warning ? '数据不足' : study.repainting ? '重绘' : '非重绘'
    mode.title = study.warning || (study.repainting ? '历史轨道与标记可能随最新行情变化' : '只使用当前和更早的 K 线')
    row.append(mode)
  }
  const hidden = study.visible === false
  if (hidden) row.classList.add('otv-chart-muted')
  const values = document.createElement('span')
  values.className = 'otv-chart-values'
  const cells = (hidden ? [] : study.plots).map(plot => {
    const item = document.createElement('span')
    const label = document.createElement('small')
    label.textContent = plot.title
    const number = document.createElement('b')
    item.append(label, number)
    values.append(item)
    return number
  })
  const buttons = document.createElement('span')
  buttons.className = 'otv-chart-buttons'
  for (const [name, icon, callback] of [
    ['设置', 'settings', callbacks.onSettings],
    [hidden ? '显示' : '隐藏', hidden ? 'hidden' : 'visible', callbacks.onToggle],
    ['移除', 'remove', callbacks.onRemove],
  ]) {
    if (callback) buttons.append(control(`${name} ${study.title}`, icon, () => callback(study.id)))
  }
  // Leaving the canvas resets the readout, so keep variable-width values after the controls.
  row.append(buttons, values)
  return {
    row,
    update(index) {
      cells.forEach((cell, j) => {
        const plot = study.plots[j]
        const sourceIndex = index - (study.offset || 0)
        const value = plot.values[sourceIndex]
        const formatted = Number.isFinite(value) ? formatter.format(value) : '—'
        if (cell.textContent !== formatted) cell.textContent = formatted
        cell.style.color = plot.colors?.[sourceIndex] || plot.color
      })
    },
  }
}
