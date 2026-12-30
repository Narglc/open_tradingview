import { uid } from './workspace-store.js'

const key = 'openchart.personal-indicators.v1'
const normalize = name => name.trim().normalize('NFKC').toLowerCase()
const storageError = '无法保存我的指标，请检查浏览器本地存储权限和剩余空间。'

function valid(entry, catalog) {
  return typeof entry?.id === 'string' && entry.id.startsWith('saved:') &&
    typeof entry.name === 'string' && entry.name.trim() && entry.name.length <= 60 &&
    typeof entry.title === 'string' && typeof entry.overlay === 'boolean' &&
    (entry.source != null
      ? typeof entry.source === 'string' && entry.source.trim() && entry.source.length <= 100000
      : catalog.has(entry.baseId) && !catalog.get(entry.baseId).source) &&
    entry.params && typeof entry.params === 'object' && !Array.isArray(entry.params) &&
    Object.values(entry.params).every(v => Number.isFinite(v) || typeof v === 'boolean' || typeof v === 'string')
}

// Read again before every write so opening two workspaces does not restore a
// stale copy of the library. Keep it separate from optional UI preferences.
export function personalIndicators(catalog, getStorage) {
  function read() {
    let raw
    try { raw = getStorage().getItem(key) } catch { throw Error(storageError) }
    if (raw == null) return []
    try {
      const entries = JSON.parse(raw)
      if (Array.isArray(entries) && entries.every(e => valid(e, catalog))) return entries
    } catch { /* Never overwrite an unreadable library. */ }
    throw Error('我的指标存储格式异常，已保留原数据。')
  }

  function write(entries) {
    try { getStorage().setItem(key, JSON.stringify(entries)) }
    catch { throw Error(storageError) }
  }

  function expand(entry) {
    const base = catalog.get(entry.baseId)
    const info = entry.source
      ? { group: 'Pine 指标', source: entry.source, category: 'Pine', fields: [], presets: [],
          purpose: '本机保存的 Pine 脚本。调整参数后可另外保存一份。' }
      : base
    return {
      ...info, id: entry.id, name: entry.name, baseId: entry.baseId,
      label: entry.title, overlay: entry.overlay, savedParams: { ...entry.params },
      description: '我的指标 · ' + entry.title,
    }
  }

  function save(name, item, params) {
    name = name.trim()
    if (!name || name.length > 60) throw Error('请输入 1 至 60 个字符的指标名称')
    const entries = read()
    if ([...catalog.values(), ...entries].some(e => normalize(e.name) === normalize(name)))
      throw Error('名称已存在，请换一个名称')
    const entry = {
      id: 'saved:' + uid(), name, baseId: item.savedParams ? item.baseId : item.id,
      title: item.savedParams ? item.label : item.name, overlay: item.overlay,
      source: item.source, params: { ...params },
    }
    if (!valid(entry, catalog)) throw Error('指标参数或脚本无效，请检查预览')
    entries.unshift(entry)
    write(entries)
    return expand(entry)
  }

  function remove(id) {
    const entries = read()
    if (!entries.some(e => e.id === id)) throw Error('找不到已保存的指标，请重新打开指标中心')
    write(entries.filter(e => e.id !== id))
  }
  return { list: () => read().map(expand), save, remove }
}
