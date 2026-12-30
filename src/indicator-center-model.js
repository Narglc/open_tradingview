import { personalIndicators } from './personal-indicators.js'

const details = {
  boll: {
    label: '布林带', category: '波动', overlay: true,
    purpose: '观察价格在上下轨之间的位置，带宽收窄或扩大反映波动变化。',
    fast: { length: 10, mult: 2 }, slow: { length: 50, mult: 2.5 },
  },
  ema: {
    label: '指数移动平均线', category: '趋势', overlay: true,
    purpose: '近期收盘价的权重更高，适合观察趋势转向和价格回撤。',
    fast: { length: 5 }, slow: { length: 26 },
  },
  ma: {
    label: '简单移动平均线', category: '趋势', overlay: true,
    purpose: '将一段时间的收盘价等权平均，用均线的方向观察价格趋势。',
    fast: { length: 5 }, slow: { length: 60 },
  },
  rsi: {
    label: '相对强弱指数', category: '动量', overlay: false,
    purpose: '比较近期上涨与下跌的力度，用 70 和 30 两条参考线观察超买与超卖。',
    fast: { length: 6, smoothingLength: 6 }, slow: { length: 21, smoothingLength: 21 },
  },
  macd: {
    label: '平滑异同移动平均线', category: '动量', overlay: false,
    purpose: '用快慢均线的差值跟踪趋势，柱高表示 DIF 与信号线 DEA 之间的距离。',
    fast: { fastLength: 6, slowLength: 13, signalLength: 5 },
    slow: { fastLength: 24, slowLength: 52, signalLength: 18 },
  },
  kdj: {
    label: '随机指标', category: '动量', overlay: false,
    purpose: '衡量收盘价在近期高低区间中的位置，J 线对短期转折更敏感。',
    fast: { length: 5, kLength: 3, dLength: 3 }, slow: { length: 21, kLength: 5, dLength: 5 },
  },
  volume: {
    label: '成交量', category: '成交量', overlay: false,
    purpose: '对比每根 K 线的成交量与均量线，识别放量和缩量。',
    fast: { maLength: 5 }, slow: { maLength: 60 },
  },
  range: {
    label: '区间过滤通道', category: '波动', overlay: true,
    purpose: '用近期价格变动确定通道宽度，过滤区间内的细小波动。',
  },
  ut: {
    label: 'ATR 跟踪信号', category: '波动', overlay: true,
    purpose: '用真实波幅调整跟踪线，以 K 线颜色和箭头标出价格穿越的方向。',
  },
  qqe: {
    label: '双 QQE 动量柱', category: '动量', overlay: false,
    purpose: '比较两组平滑 RSI 与各自阈值，用彩色柱标出动量方向一致的区间。',
  },
  nwe: {
    label: '核回归包络通道', category: '波动', overlay: true,
    purpose: 'LuxAlgo · 用高斯核估计趋势，以绝对偏差确定上下轨。默认重绘，历史轨道与标记会变化。关闭后仅使用当前和更早的数据。',
  },
  supertrend: {
    label: '超级趋势', category: '趋势', overlay: true,
    purpose: '用 ATR 调整趋势线与价格的距离，收盘价突破时标出方向切换。',
  },
  htf: {
    label: '大周期均线', category: '趋势', overlay: true,
    purpose: '将大周期已收盘的 EMA 叠加到当前图表，便于对照不同周期的趋势。',
  },
}

const key = 'openchart.indicator-center.v1'
const normalize = text => text.normalize('NFKC').toLowerCase().replace(/\s+/g, '')

function describe(item) {
  const { fast, slow, ...info } = details[item.id] || { label: item.description }
  if (!fast) return { ...item, ...info, fields: [], presets: [] }
  const primary = def => Object.hasOwn(fast, def.id)
  const fields = [...item.inputs.filter(primary), ...item.inputs.filter(def => !primary(def))]
  const defaults = Object.fromEntries(fields.filter(primary).map(d => [d.id, d.default]))
  return { ...item, ...info, fields, presets: [defaults, fast, slow] }
}

export function countOnChart(studies, id) {
  return studies.filter(s => s.libraryId === id || (s.kind === 'pine' ? s.exampleId : s.builtin) === id).length
}

export function createIndicatorIndex(catalog, getStorage = () => localStorage) {
  const defaults = new Map(catalog.map(item => [item.id, describe(item)]))
  const library = personalIndicators(defaults, getStorage)
  let items
  function reload() {
    const saved = library.list()
    items = new Map(defaults)
    for (const item of saved) items.set(item.id, item)
  }
  try { reload() } catch { items = new Map(defaults) }
  let stored
  try { stored = JSON.parse(getStorage().getItem(key)) } catch { /* Storage is optional. */ }
  const known = ids => new Set(Array.isArray(ids) ? ids.filter(id => items.has(id)) : [])
  const favorites = known(stored?.favorites)
  let recent = [...known(stored?.recent)]
  function save() {
    try { getStorage().setItem(key, JSON.stringify({ favorites: [...favorites], recent })) }
    catch { /* Keep the current selection usable even with storage disabled. */ }
  }
  return {
    refresh() {
      try { reload() } catch { /* Built-ins and the previous list stay usable. */ }
    },
    savePreset(name, item, params) {
      const saved = library.save(name, item, params)
      items.set(saved.id, saved)
      return saved
    },
    removePreset(id) {
      library.remove(id)
      items.delete(id)
      favorites.delete(id)
      recent = recent.filter(other => other !== id)
      save()
    },
    isFavorite: id => favorites.has(id),
    toggleFavorite(id) {
      if (!favorites.delete(id)) favorites.add(id)
      save()
    },
    record(id) {
      if (!items.has(id)) return
      recent = [id, ...recent.filter(other => other !== id)]
      save()
    },
    filter(category, query = '') {
      const term = normalize(query)
      const entries = category === '最近使用' ? recent.map(id => items.get(id)).filter(Boolean) : [...items.values()]
      return entries.filter(item => {
        if (category === '我的指标' && !item.savedParams) return false
        if (category === '收藏' && !favorites.has(item.id)) return false
        if (category === 'Pine' && !item.source) return false
        if (!['全部', '最近使用', '收藏', 'Pine', '我的指标'].includes(category) && category !== item.category) return false
        return [item.name, item.savedParams ? item.baseId : item.id, item.label, item.description, item.category, item.purpose, item.group,
          item.overlay ? '主图' : '副图'].some(text => text && normalize(text).includes(term))
      })
    },
  }
}
