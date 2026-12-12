import { builtinCatalog } from './chart/builtins.js'
import { pineExamples } from './pine/index.js'
import { createTemplateLibrary } from './templates.js'
import { $, assets, intervals, notify } from './ui.js'

const key = 'openchart.workspace.v1'
const uid = () =>
  globalThis.crypto?.randomUUID?.() || 'study-' + Date.now() + '-' + Math.random().toString(36).slice(2)
const builtins = new Map(builtinCatalog.map((item) => [item.id, item]))
const exampleById = new Map(pineExamples.map((item) => [item.id, item]))
const makeBuiltin = (id) => ({
  id: uid(),
  kind: 'builtin',
  builtin: id,
  name: builtins.get(id).name,
  params: {},
  visible: true,
})
const makeExample = (item) => ({
  id: uid(),
  kind: 'pine',
  name: item.name,
  source: item.source,
  exampleId: item.id,
  params: {},
  visible: true,
})
const validStudy = s => s && (s.kind === 'pine'
  ? typeof s.source === 'string'
  : s.kind === 'builtin' && builtins.has(s.builtin))
const templates = createTemplateLibrary([
  { id: 'momentum', name: '短线动量', studies: ['volume', 'kdj', 'macd'].map(makeBuiltin) },
  { id: 'bands', name: '布林通道', studies: ['boll', 'volume', 'rsi'].map(makeBuiltin) },
  { id: 'community', name: '社区信号', studies: [
    { ...makeExample(exampleById.get('range')), candleColor: false },
    makeExample(exampleById.get('qqe')), makeBuiltin('volume'),
  ] },
], validStudy)
function loadWorkspace() {
  let value
  try {
    value = JSON.parse(localStorage.getItem(key))
  } catch {
    /* Start with the default workspace. */
  }
  const ids = new Set()
  const studies = Array.isArray(value?.studies) ? value.studies.filter(validStudy).map(study => {
    if (typeof study.id !== 'string' || !study.id || ids.has(study.id)) study.id = uid()
    ids.add(study.id)
    return study
  }) : null
  const firstExample = exampleById.get('range') || pineExamples[0]
  return {
    symbol: Object.hasOwn(assets, value?.symbol) ? value.symbol : 'BTC',
    interval: Object.hasOwn(intervals, value?.interval) ? value.interval : '5m',
    mode: ['candles', 'line', 'area', 'bars'].includes(value?.mode) ? value.mode : 'candles',
    detailTab: value?.detailTab === 'quote' ? 'quote' : 'readings',
    previousStudies: Array.isArray(value?.previousStudies) && value.previousStudies.every(validStudy)
      ? value.previousStudies : null,
    favorites: Array.isArray(value?.favorites)
      ? [...new Set(value.favorites.filter((s) => Object.hasOwn(assets, s)))]
      : Object.keys(assets),
    studies: studies ?? [
      { ...makeBuiltin('boll'), id: 'initial-boll' },
      ...(firstExample ? [{ ...makeExample(firstExample), id: 'initial-range', candleColor: false }] : []),
      { ...makeBuiltin('volume'), id: 'initial-volume' },
      { ...makeBuiltin('rsi'), id: 'initial-rsi' },
    ],
  }
}
const workspace = loadWorkspace()
function persist() {
  try {
    localStorage.setItem(key, JSON.stringify(workspace))
    $('save-state').lastChild.textContent = '已保存到本机'
  } catch {
    $('save-state').lastChild.textContent = '仅本次会话'
    notify('当前浏览器无法保存工作区')
  }
}

const catalog = [
  ...builtinCatalog.map((item) => ({ ...item, group: '内置指标' })),
  ...pineExamples.map((item) => ({
    ...item,
    group: 'Pine 指标',
    description:
      {
        range: '区间过滤通道 · Pine v5 示例',
        ut: 'ATR 跟踪信号 · Pine v4 示例',
        qqe: '双 QQE 动量柱 · Pine v6 示例',
      }[item.id] || item.author,
  })),
]

export { workspace, persist, templates, catalog, builtins, uid, makeBuiltin }
