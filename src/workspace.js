import { builtinCatalog } from './chart/builtins.js'
import { pineExamples } from './pine/index.js'
import { createTemplateLibrary } from './templates.js'
import { $, notify } from './ui.js'
import { createWorkspaceStore, uid, validStudy } from './workspace-store.js'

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
const templates = createTemplateLibrary([
  { id: 'momentum', name: '短线动量', studies: ['volume', 'kdj', 'macd'].map(makeBuiltin) },
  { id: 'bands', name: '布林通道', studies: ['boll', 'volume', 'rsi'].map(makeBuiltin) },
  { id: 'community', name: '社区信号', studies: [
    { ...makeExample(exampleById.get('range')), candleColor: false },
    makeExample(exampleById.get('qqe')), makeBuiltin('volume'),
  ] },
], validStudy)
const firstExample = exampleById.get('range') || pineExamples[0]
export const profiles = createWorkspaceStore(() => localStorage, [
  { ...makeBuiltin('boll'), id: 'initial-boll' },
  ...(firstExample ? [{ ...makeExample(firstExample), id: 'initial-range', candleColor: false }] : []),
  { ...makeBuiltin('volume'), id: 'initial-volume' },
  { ...makeBuiltin('rsi'), id: 'initial-rsi' },
])
const { workspace } = profiles
function persist() {
  try {
    profiles.save()
    $('save-state').lastChild.textContent = '已保存到本机'
  } catch (error) {
    $('save-state').lastChild.textContent = '仅本次会话'
    notify(error.message)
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
        nwe: 'Nadaraya-Watson Envelope [LuxAlgo] · NWE 核回归包络通道',
        qqe: '双 QQE 动量柱 · Pine v6 示例',
        htf: '跨周期 EMA · 只使用已收盘的大周期 K 线',
        supertrend: '超级趋势 · ATR 趋势跟踪',
      }[item.id] || item.author,
  })),
]

export { workspace, persist, templates, catalog, builtins, uid, makeBuiltin }
