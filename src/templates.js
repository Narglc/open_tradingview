const storageKey = 'openchart.indicator-templates.v1'

export function snapshotStudies(studies) {
  return studies.map(study => {
    const copy = structuredClone(study)
    delete copy.id
    return copy
  })
}

export function createTemplateLibrary(defaults, validStudy, storage) {
  function customTemplates() {
    try {
      const entries = JSON.parse((storage ?? localStorage).getItem(storageKey) || '[]')
      return Array.isArray(entries) ? entries.filter(t =>
        typeof t?.name === 'string' && t.id === 'user:' + t.name && t.custom === true &&
        Array.isArray(t.studies) && t.studies.every(validStudy),
      ) : []
    } catch {
      return []
    }
  }
  function write(entries) {
    try {
      const target = storage ?? localStorage
      target.setItem(storageKey, JSON.stringify(entries))
    } catch {
      throw Error('模板未保存。请检查浏览器本地存储是否可用或已满。')
    }
  }
  return {
    list: () => [...defaults, ...customTemplates()],
    save(name, studies) {
      const title = name.trim()
      if (!title) throw Error('请输入模板名称')
      if (defaults.some(t => t.name === title)) throw Error('内置模板已使用这个名称，请换一个')
      const entries = customTemplates()
      const id = 'user:' + title
      const entry = { id, name: title, custom: true, studies: snapshotStudies(studies) }
      const index = entries.findIndex(t => t.id === id)
      if (index === -1) entries.push(entry)
      else entries[index] = entry
      write(entries)
      return entry
    },
    remove(id) {
      write(customTemplates().filter(t => t.id !== id))
    },
  }
}
