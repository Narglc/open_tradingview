const paths = {
  focus: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 15h18M9 10l3-3 3 3m-3-3v5"/>',
  swap: '<path d="M3 7h17l-4-4m5 14H4l4 4"/>',
  compare: '<path d="M3 6l5 5 4-5 9 8M3 17l4-2 4 4 10-14"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M10 2h4l.6 2.5 2 .9 2.3-1.2 2.8 3-1.3 2.2.9 2 2.2.6v3l-2.4.5-1 2 1 2-2.4 2.4-2.5-1.1-1.8.7L14 24h-4l-.7-2.5-2-.8-2.1 1.1-2.8-2.9 1.2-2.1-.9-2L.5 14v-3l2.3-.7 1-2L2.6 6l2.6-2.5 2.2 1.2 2-.9z" transform="translate(1 0) scale(.91)"/>',
  edit: '<path d="m14 6 4 4M5 15 16.5 3.5a2.8 2.8 0 0 1 4 4L9 19l-6 2z"/>',
  bell: '<path d="M5.5 10a6.5 6.5 0 0 1 13 0c0 4 1 5 2 7H3.5c1-2 2-3 2-7M10 20a2.5 2.5 0 0 0 4 0M12 2v1"/>',
  grid: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 3v18M3 12h18"/>',
  rectangle: '<path d="M7 5h13v10M4 9v10h13"/><rect x="2" y="3" width="5" height="5" rx="1"/><rect x="17" y="16" width="5" height="5" rx="1"/>',
  fib: '<path d="M3 4h14M3 9h18M3 12h18M3 15h18M7 20h14"/><circle cx="4" cy="20" r="2"/><circle cx="20" cy="4" r="2"/>',
  channel: '<path d="M3 14 18 4M6 20l15-10M5 17l4-2.67M12 12l2-1.33M17 8.67l2-1.34"/>',
  layout: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18m-5 0v11"/>',
  code: '<path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-13-2 16"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
  expand: '<path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/>',
  crosshair: '<circle cx="12" cy="12" r="7"/><path d="M12 2v5m0 10v5M2 12h5m10 0h5"/>',
  trend: '<circle cx="5" cy="17" r="2"/><circle cx="19" cy="6" r="2"/><path d="m7 16 10-9"/>',
  horizontal: '<path d="M2 12h7m6 0h7"/><rect x="9" y="9" width="6" height="6" rx="1"/>',
  wave: '<path d="M2 13h4l3-8 5 14 3-9 2 3h3"/>',
  layers: '<path d="m12 3 10 5-10 5L2 8zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  fit: '<path d="M3 8V4h4m10 0h4v4M3 16v4h4m10 0h4v-4M8 12h8m-6-2-2 2 2 2m4-4 2 2-2 2"/>',
  eraser: '<path d="m9 19-5-5a2 2 0 0 1 0-3l8-8a2 2 0 0 1 3 0l5 5a2 2 0 0 1 0 3l-8 8H9Zm-3-9 8 8m-2 2h9"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 4 2c-1.2.8-1.5 1.2-1.5 3m0 3h.01"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
  indicator: '<path d="M15 4c-2-1-4 0-4.5 3L9 17c-.3 2-2 3-4 2m2-10h8m1 4 5 6m0-6-5 6"/>',
  templates: '<rect x="3" y="4" width="13" height="13" rx="2"/><path d="M7 8h5m-5 4h3m9-5h1v13H7v-1"/>',
  ruler: '<path d="m3 15 12-12 6 6L9 21zM12 6l3 3m-6 0 2 2m-5 1 3 3"/>',
  undo: '<path d="m8 4-5 5 5 5M4 9h9a6 6 0 0 1 0 12"/>',
  camera: '<path d="M3 7h4l2-3h6l2 3h4v13H3z"/><circle cx="12" cy="13" r="3.5"/>',
  readings: '<path d="M4 4v16h16M8 8h3m3 0h4m-10 5h5m3 0h2"/>',
  candles:
    '<path d="M6 3v4m0 10v4m6-19v8m0 6v6m6-19v3m0 8v6"/><rect x="4" y="7" width="4" height="10" rx=".7"/><rect x="10" y="10" width="4" height="6" rx=".7"/><rect x="16" y="6" width="4" height="8" rx=".7"/>',
  watchlist: '<path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1Z"/><path d="M8 8h8m-8 3h6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  older: '<path d="m10 6-6 6 6 6m8-12-6 6 6 6"/>',
  toEnd: '<path d="m6 6 6 6-6 6m12-12v12"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v5m10-5v5M3 10h18m-13 5h3"/>',
  close: '<path d="m6 6 12 12m0-12L6 18"/>',
  activity: '<path d="M3 12h4l3-7 4 14 3-8 2 1h2"/>',
  range: '<path d="M3 7v10m18-10v10M4 12h16"/>',
  database:
    '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v7c0 4 16 4 16 0V5M4 12v6c0 4 16 4 16 0v-6"/>',
  saved: '<path d="M6 17a5 5 0 0 1-1-10 7 7 0 0 1 13-1 5 5 0 0 1 0 10m-9-2 3 3 6-6"/>',
  sliders:
    '<path d="M3 7h5m4 0h9M3 17h9m4 0h5"/><circle cx="10" cy="7" r="2"/><circle cx="14" cy="17" r="2"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/>',
  eyeoff:
    '<path d="m3 3 18 18m-5-4a9 9 0 0 1-4 1c-6 0-10-6-10-6a17 17 0 0 1 4-5m4-2c6-1 10 5 12 7a19 19 0 0 1-3 4"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3m-9 0 1 13h10l1-13m-8 4v5m4-5v5"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  external: '<path d="M14 4h6v6m-1-5-9 9m0-9H5v14h14v-5"/>',
  play: '<path d="m7 4 13 8-13 8z"/>',
}

export function icon(name) {
  return (
    '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">' +
    (paths[name] || '') +
    '</svg>'
  )
}

export const assets = {
  BTC: { name: '比特币', en: 'Bitcoin', glyph: '₿', color: '#f29937' },
  ETH: { name: '以太坊', en: 'Ethereum', glyph: '♦', color: '#818bd0' },
  SOL: { name: '索拉纳', en: 'Solana', glyph: '≋', color: '#8d66d8' },
  XRP: { name: '瑞波币', en: 'XRP', glyph: '✕', color: '#536174' },
  DOGE: { name: '狗狗币', en: 'Dogecoin', glyph: 'Ð', color: '#b6994c' },
  LINK: { name: '链环', en: 'Chainlink', glyph: '⬡', color: '#4b70d8' },
}
export const intervals = { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1h', '4h': '4h', '1d': '1D' }
export const periodName = {
  '1m': '1 分钟',
  '5m': '5 分钟',
  '15m': '15 分钟',
  '1h': '1 小时',
  '4h': '4 小时',
  '1d': '1 天',
}
export const $ = (id) => document.getElementById(id)
export function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}
export function button(label, onClick, className = '', glyph = '') {
  const node = el('button', className)
  node.type = 'button'
  node.title = label
  node.setAttribute('aria-label', label)
  if (glyph) node.innerHTML = icon(glyph)
  else node.textContent = label
  node.addEventListener('click', onClick)
  return node
}
export function coin(symbol) {
  const node = el('span', 'coin coin-' + symbol)
  const asset = assets[symbol]
  node.style.setProperty('--coin', asset.color)
  node.textContent = asset.glyph
  node.setAttribute('aria-hidden', 'true')
  return node
}
const quoteDecimals = { BTC: 2, ETH: 2, SOL: 3, XRP: 4, DOGE: 5, LINK: 3 }
export function quotePrecision(symbol, value, raw = false) {
  const tickDigits = quoteDecimals[symbol] ?? 2
  if (!Number.isFinite(value) || value <= 0) return tickDigits
  // Use the instrument's stable tick size unless it leaves fewer than four
  // significant digits. Never infer a wide price axis from floating-point noise.
  const minimum = 3 - Math.floor(Math.log10(value))
  if (minimum <= tickDigits) return tickDigits
  let digits = Math.min(12, minimum)
  if (raw) {
    while (digits < 12 && Number(value.toFixed(digits)) !== value) digits++
  }
  return digits
}
export function price(value, symbol) {
  if (!Number.isFinite(value)) return '—'
  const decimals = quotePrecision(symbol, value, true)
  return value.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
}
export function percentage(value) {
  return Number.isFinite(value) ? (value > 0 ? '+' : '') + value.toFixed(2) + '%' : '—'
}
export function volume(value) {
  return Number.isFinite(value)
    ? Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(value)
    : '—'
}
export function notify(message) {
  const toast = $('toast')
  toast.textContent = message
  toast.classList.add('show')
  clearTimeout(notify.timer)
  notify.timer = setTimeout(() => toast.classList.remove('show'), 2600)
}
