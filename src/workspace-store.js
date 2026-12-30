import { appearance } from './chart/appearance.js'
import { builtinCatalog } from './chart/builtins.js'
import { assets, intervals } from './ui.js'
import { layoutSettings } from './multichart-model.js'

const key = 'openchart.workspace.v1'
const legacyLayout = 'openchart.multichart.v1'
const prefix = 'openchart.profile.v1.'
const activeKey = 'openchart.active-workspace.v1'
const builtins = new Set(builtinCatalog.map(s => s.id))
const modes = ['candles', 'line', 'area', 'bars']
const owns = (values, value) => typeof value === 'string' && Object.hasOwn(values, value)
export const uid = () => globalThis.crypto?.randomUUID?.() || 'study-' + Date.now() + '-' + Math.random().toString(36).slice(2)
export const validStudy = s => s && (s.kind === 'pine'
  ? typeof s.source === 'string'
  : s.kind === 'builtin' && builtins.has(s.builtin))

function readWorkspace(value, defaults, layout) {
  const ids = new Set()
  const studies = Array.isArray(value?.studies) ? value.studies.filter(validStudy) : structuredClone(defaults)
  studies.forEach((s, index) => {
    let id = typeof s.id === 'string' && s.id ? s.id : 'restored-' + index
    while (ids.has(id)) id += '-' + index
    ids.add(id)
    s.id = id
  })
  const symbol = owns(assets, value?.symbol) ? value.symbol : 'BTC'
  const interval = owns(intervals, value?.interval) ? value.interval : '5m'
  return {
    symbol, interval,
    appearance: appearance(value?.appearance),
    mode: modes.includes(value?.mode) ? value.mode : 'candles',
    detailTab: value?.detailTab === 'quote' ? 'quote' : 'readings',
    previousStudies: Array.isArray(value?.previousStudies) && value.previousStudies.every(validStudy)
      ? value.previousStudies : null,
    favorites: Array.isArray(value?.favorites)
      ? [...new Set(value.favorites.filter(s => owns(assets, s)))] : Object.keys(assets),
    studies,
    layout: layoutSettings(value?.layout ?? layout, { symbol, interval }),
  }
}

const fileType = 'openchart.workspace'
const nameOf = name => {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 40) throw Error('工作区名称需为 1 至 40 个字符')
  return name.trim()
}
const record = value => value != null && typeof value === 'object' && !Array.isArray(value)
function check(ok) {
  if (!ok) throw Error('工作区备份格式错误或包含不支持的设置')
}

// Construct a new study from portable fields only. Local study IDs also identify
// editor drafts and alert sources, so they must not travel with a copied study.
function portableStudy(s) {
  check(validStudy(s) && typeof s.name === 'string')
  const params = s.params ?? {}
  check(record(params) && Object.values(params).every(v => typeof v === 'boolean' || typeof v === 'string' || Number.isFinite(v)))
  const copy = { kind: s.kind, name: s.name, visible: s.visible !== false, params: { ...params } }
  if (s.kind === 'pine') {
    check(s.source.trim() && s.source.length <= 100000)
    copy.source = s.source
    if (typeof s.exampleId === 'string') copy.exampleId = s.exampleId
  } else copy.builtin = s.builtin
  if (typeof s.candleColor === 'boolean') copy.candleColor = s.candleColor
  if (s.plotStyles != null) {
    check(Array.isArray(s.plotStyles))
    copy.plotStyles = s.plotStyles.map(style => {
      if (style === null) return null
      check(record(style) && (style.width === undefined || [1, 2, 3, 4].includes(style.width)) &&
        (style.color === undefined || (typeof style.color === 'string' && /^#[a-f\d]{6}$/i.test(style.color))))
      const { width, color } = style
      return { width, color }
    })
  }
  return copy
}

function portable(value) {
  check(owns(assets, value?.symbol) && owns(intervals, value.interval) && modes.includes(value.mode) &&
    ['quote', 'readings'].includes(value.detailTab) && Array.isArray(value.favorites) &&
    value.favorites.every(s => owns(assets, s)) && Array.isArray(value.studies))
  const { symbol, interval, mode, detailTab, favorites, layout } = value
  const normalized = layoutSettings(layout, value)
  check(layout?.layout === normalized.layout && normalized.syncInterval === layout.syncInterval &&
    normalized.syncCursor === layout.syncCursor && Array.isArray(layout.panes) && layout.panes.length === 3 &&
    normalized.panes.every((p, i) => p.symbol === layout.panes[i]?.symbol && p.interval === layout.panes[i].interval &&
      p.average === layout.panes[i].average))
  return { symbol, interval, mode, detailTab, appearance: appearance(value.appearance), favorites: [...new Set(favorites)], layout: normalized,
    studies: value.studies.map(portableStudy) }
}

export function createWorkspaceStore(getStorage, defaults) {
  function read(key) {
    try { return JSON.parse(getStorage().getItem(key)) } catch { return null }
  }
  function get(id) {
    if (id === 'default') return {
      id, name: '默认工作区', workspace: readWorkspace(read(key), defaults, read(legacyLayout)),
    }
    const saved = read(prefix + id)
    if (saved?.id !== id || typeof saved.name !== 'string' || !record(saved.workspace)) return null
    return { ...saved, workspace: readWorkspace(saved.workspace, defaults) }
  }
  const last = read(activeKey)
  let current = typeof last === 'string' ? get(last) : null
  if (!current || current.deleted) current = get('default')
  // Controllers keep this object for their entire lifetime.
  const workspace = current.workspace
  function list() {
    const storage = getStorage()
    const entries = [get('default')]
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (!key?.startsWith(prefix)) continue
      const item = get(key.slice(prefix.length))
      if (item) entries.push(item)
    }
    return entries
  }
  function write(key, value) {
    try { getStorage().setItem(key, JSON.stringify(value)) }
    catch { throw Error('无法保存工作区，请检查本机存储空间和浏览器权限') }
  }
  function ensureName(name, id) {
    const title = nameOf(name)
    if (list().some(e => e.name === title && e.id !== id)) throw Error('名称已使用，请换一个名称或查看回收站')
    return title
  }
  function requireNamed(id) {
    const item = get(id)
    if (!item || id === 'default') throw Error('工作区不存在或受保护')
    return item
  }
  function create(name, workspace) {
    const item = { name: ensureName(name), id: uid(), workspace: { ...workspace, previousStudies: null } }
    for (const study of item.workspace.studies) study.id = uid()
    write(prefix + item.id, item)
    return item
  }
  return {
    workspace, list, get current() { return current },
    save() {
      if (current.id === 'default') return write(key, workspace)
      const item = requireNamed(current.id)
      if (item.deleted) throw Error('工作区已在其他页面删除，请导出备份或另存副本')
      current.name = item.name
      write(prefix + current.id, { ...item, workspace })
    },
    activate(id) {
      const item = get(id)
      if (!item || item.deleted) throw Error('工作区已移除')
      write(activeKey, id)
      Object.assign(workspace, item.workspace)
      current = { ...item, workspace }
    },
    duplicate: name => create(name, portable(workspace)),
    rename(id, name) {
      const item = requireNamed(id)
      item.name = ensureName(name, id)
      write(prefix + id, item)
      if (current.id === id) current.name = item.name
    },
    trash(id) {
      if (current.id === id) throw Error('请先切换到其他工作区')
      write(prefix + id, { ...requireNamed(id), deleted: true })
    },
    restore(id) {
      write(prefix + id, { ...requireNamed(id), deleted: false })
    },
    purge(id) {
      if (current.id === id || !requireNamed(id).deleted) throw Error('只能彻底删除回收站中的工作区')
      getStorage().removeItem(prefix + id)
    },
    exportCurrent() {
      return JSON.stringify({ format: fileType, version: 1, name: current.name, workspace: portable(workspace) }, null, 2)
    },
    importCopy(text) {
      let file
      try { file = JSON.parse(text) } catch { throw Error('无法解析备份，请选择 OpenChart 工作区 JSON 文件') }
      check(file?.format === fileType && file.version === 1)
      const original = nameOf(file.name)
      const names = new Set(list().map(e => e.name))
      let name = original
      for (let i = 2; names.has(name); i++) {
        const suffix = ' (' + i + ')'
        name = original.slice(0, 40 - suffix.length) + suffix
      }
      return create(name, portable(file.workspace))
    },
  }
}
