import { assets } from '../ui.js'

function drawLegends(ctx, chart, bounds, groups, family) {
  for (const { pane, element } of groups) {
    const box = pane.getHTMLElement()?.getBoundingClientRect()
    if (!box?.height) continue
    const top = box.top - bounds.top
    const width = chart.paneSize(pane.paneIndex()).width
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, top, width, box.height)
    ctx.clip()
    let y = top + 5
    for (const row of element.children) {
      const title = row.querySelector('strong')
      const parts = [{ text: title.textContent, color: getComputedStyle(title).color, font: '600 12px ' + family }]
      for (const cell of row.querySelectorAll('.otv-chart-values > span')) {
        const value = cell.querySelector('b')
        parts.push({
          text: [cell.querySelector('small').textContent, value.textContent].filter(Boolean).join(' '),
          color: getComputedStyle(value).color, font: '11px ' + family,
        })
      }
      let x = 12
      for (const part of parts) {
        ctx.font = part.font
        const length = ctx.measureText(part.text).width
        const space = width - x - 8
        if (space <= 0 || (part !== parts[0] && length > space)) break
        ctx.fillStyle = '#10141c'
        ctx.fillRect(x - 4, y, Math.min(length, space) + 9, 20)
        ctx.fillStyle = part.color
        ctx.fillText(part.text, x, y + 10, space)
        x += length + 10
      }
      y += 23
    }
    ctx.restore()
  }
}

// Lightweight Charts renders its attribution as an inline SVG outside the canvases.
async function drawAttribution(ctx, svg, bounds) {
  const rect = svg.getBoundingClientRect()
  const copy = svg.cloneNode(true)
  const style = getComputedStyle(svg)
  for (const name of ['--fill', '--stroke']) copy.style.setProperty(name, style.getPropertyValue(name))
  const image = new Image()
  const xml = new XMLSerializer().serializeToString(copy)
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml)
  await image.decode()
  ctx.drawImage(image, rect.left - bounds.left, rect.top - bounds.top, rect.width, rect.height)
}

export async function exportChartPng(chart, market, groups) {
  // This flushes pending chart updates and captures axes, pane separators and
  // top-layer drawing primitives at their native resolution.
  const capture = chart.takeScreenshot(true, false)
  const element = chart.chartElement()
  const bounds = element.getBoundingClientRect()
  if (!bounds.width || !bounds.height || !capture.width || !capture.height) throw Error('图表没有可导出的可视区域')
  const scaleX = capture.width / bounds.width
  const scaleY = capture.height / bounds.height
  const header = Math.round(36 * scaleY)
  const output = document.createElement('canvas')
  output.width = capture.width
  output.height = capture.height + header
  const ctx = output.getContext('2d')
  ctx.fillStyle = '#10141c'
  ctx.fillRect(0, 0, output.width, output.height)
  ctx.drawImage(capture, 0, header)
  ctx.scale(scaleX, scaleY)
  const family = chart.options().layout.fontFamily
  ctx.font = '600 15px ' + family
  ctx.textBaseline = 'middle'
  ctx.fillStyle = '#e0e7f2'
  const { symbol, interval, exchange } = market
  const pair = Object.hasOwn(assets, symbol) ? symbol + '/USDT' : symbol
  ctx.fillText([pair, interval, exchange].filter(Boolean).join('  ·  ') || 'OpenChart', 10, 18, Math.max(1, bounds.width - 20))
  ctx.translate(0, header / scaleY)
  drawLegends(ctx, chart, bounds, groups, family)
  const logo = element.querySelector('#tv-attr-logo svg')
  if (logo) await drawAttribution(ctx, logo, bounds)
  return new Promise((resolve, reject) => {
    output.toBlob(blob => blob ? resolve(blob) : reject(Error('无法编码图表 PNG')), 'image/png')
  })
}
