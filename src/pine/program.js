import { aliases, builtinArgs, constants, sources } from './builtins.js'
import { parsePine } from './parser.js'

const argumentAliases = new Map([
  ['ta.bb', { series: 'source' }],
  ['ta.stoch', { peak: 'high', valley: 'low', period: 'length' }],
])

export function prepare(source) {
  const program = parsePine(source)
  const functions = new Map(),
    globals = new Map(),
    offsets = new Map(),
    inputIds = new Set()
  const market = new Set([
    ...sources,
    'time',
    'bar_index',
    'syminfo.ticker',
    'syminfo.prefix',
    'syminfo.tickerid',
    'timeframe.period',
  ])
  const drawing = new Set([
    'plot',
    'plotshape',
    'fill',
    'barcolor',
    'hline',
    'alertcondition',
    'indicator',
    'study',
  ])
  const reassigned = new Set()
  function findUpdates(body) {
    for (const stmt of body) {
      if (stmt.update) for (const name of stmt.names) reassigned.add(name)
      if (stmt.body) findUpdates(stmt.body)
      for (const branch of stmt.branches ?? []) findUpdates(branch.body)
    }
  }
  findUpdates(program.body)
  let declarations = 0
  for (const s of program.body)
    if (s.kind === 'function') {
      if (
        functions.has(s.name) ||
        builtinArgs.has(s.name) ||
        new Map(s.params.map((k) => [k, null])).size !== s.params.length
      )
        throw Error('重复或冲突的函数定义 ' + s.name)
      functions.set(s.name, s)
    }
  function expr(n, scope, line, inputId, top = false) {
    const fail = (msg) => {
      throw Error(`Pine 第 ${line} 行：${msg}`)
    }
    if (
      n.kind === 'name' &&
      !scope.has(n.name) &&
      !globals.has(n.name) &&
      !market.has(n.name) &&
      !constants.has(n.name)
    )
      fail('未声明或不支持的标识符 ' + n.name)
    if (n.kind === 'literal')
      n.constType = n.colorLiteral
        ? 'color'
        : typeof n.value === 'number'
          ? n.decimal
            ? 'float'
            : 'int'
          : typeof n.value
    if (n.kind === 'name')
      n.constType = scope.has(n.name)
        ? scope.get(n.name)
        : (globals.get(n.name) ??
          (constants.has(n.name) ? (n.name.startsWith('color.') ? 'color' : 'constant') : null))
    if (n.kind === 'call') {
      const fn = functions.get(n.name)
      // Legacy aliases are fallbacks. Adding one must not displace a script's own function.
      if (!fn && program.version === 4 && aliases.has(n.name)) n.name = aliases.get(n.name)
      if (!fn && !builtinArgs.has(n.name)) fail('不支持的函数 ' + n.name)
      if (drawing.has(n.name) && !top) fail(n.name + ' 仅支持全局绘图或声明')
      if (n.name === 'indicator' || n.name === 'study') declarations++
      for (const [alias, key] of Object.entries(argumentAliases.get(n.name) ?? {})) {
        if (!n.named.has(alias)) continue
        if (n.named.has(key)) fail('重复参数 ' + alias)
        n.named.set(key, n.named.get(alias))
        n.named.delete(alias)
      }
      if (
        (n.name === 'ta.highest' || n.name === 'ta.lowest') &&
        n.args.length + n.named.size === 1 &&
        !n.named.has('source')
      )
        n.args.unshift({ kind: 'name', name: n.name === 'ta.highest' ? 'high' : 'low' })
      let positional, allowed
      if (fn) positional = allowed = fn.params
      else {
        const parts = builtinArgs.get(n.name).split(' | ')
        positional = parts[0].split(' ')
        allowed = parts.join(' ').split(' ')
      }
      if (n.args.length > positional.length) fail(n.name + ' 的位置参数过多，部分可选参数须具名')
      n.args.forEach((arg, i) => {
        if (n.named.has(positional[i])) fail('重复参数 ' + positional[i])
        n.named.set(positional[i], arg)
      })
      for (const [key, arg] of n.named) {
        if (!allowed.includes(key)) fail(n.name + ' 不支持参数 ' + key)
        expr(arg, scope, line)
      }
      const required = fn
        ? fn.params
        : ({
            plot: ['series'],
            fill: ['plot1', 'plot2', 'color'],
            hline: ['price'],
            plotshape: ['series'],
            barcolor: ['color'],
            alertcondition: ['condition'],
            indicator: ['title'],
            study: ['title'],
            nz: ['source'],
            'ta.stdev': ['source', 'length'],
            'ta.change': ['source'],
            security: ['symbol', 'resolution', 'expression'],
            'request.security': ['symbol', 'timeframe', 'expression'],
          }[n.name] ?? (n.name.startsWith('input') ? ['defval'] : positional))
      const missing = required.filter((k) => !n.named.has(k))
      if (missing.length) fail(`函数实参不完整 ${n.name}，缺少 ${missing.join('、')}`)
      if (n.name === 'input' || n.name.startsWith('input.')) {
        if (!inputId || inputIds.has(inputId) || !top) fail('input 必须直接赋给唯一的全局变量')
        for (const [key, arg] of n.named) {
          const marketDefault = key === 'defval' && arg.kind === 'name' && sources.includes(arg.name)
          if (!arg.constType && !marketDefault) fail('input 参数仅支持常量和内建行情源：' + key)
        }
        n.id = inputId
        inputIds.add(n.id)
      }
      if (['int', 'float', 'bool'].includes(n.name) && n.named.get('x')?.constType) n.constType = n.name
      if (n.name === 'color.new' && [...n.named.values()].every((arg) => arg.constType)) n.constType = 'color'
      if (n.name === 'request.security' || n.name === 'security') {
        const a = n.named
        const symbol = a.get('symbol')
        if (n.name === 'request.security' || symbol.name !== 'heikinashi') {
          if (scope !== globals) fail('请在全局作用域调用 request.security')
          if (n.name === 'security') {
            a.set('timeframe', a.get('resolution'))
            a.delete('resolution')
          }
          n.request = true
          return
        }
        if (
          symbol?.kind !== 'call' ||
          symbol.name !== 'heikinashi' ||
          symbol.named.get('symbol')?.name !== 'syminfo.tickerid' ||
          a.get('resolution')?.name !== 'timeframe.period' ||
          a.get('expression')?.name !== 'close' ||
          a.has('gaps') || (a.has('lookahead') && a.get('lookahead').value !== false)
        )
          fail('security 仅支持当前品种同周期的 Heikin Ashi 收盘价')
      }
      return
    }
    if (n.kind === 'history') {
      if (['history', 'literal', 'tuple'].includes(n.a.kind)) fail('不支持该历史引用')
      if (n.a.kind === 'name') offsets.set(n.a.name, Math.max(offsets.get(n.a.name) ?? 0, n.offset))
    }
    for (const key of ['a', 'b', 'test', 'yes', 'no']) if (n[key]) expr(n[key], scope, line)
    for (const item of n.items ?? []) expr(item, scope, line)
    if (n.kind === 'tuple' && n.items.every((item) => item.constType)) n.constType = 'tuple'
    if (n.kind === 'unary' && n.a.constType) n.constType = n.op === 'not' ? 'boolean' : n.a.constType
    if (n.kind === 'binary' && n.a.constType && n.b.constType) {
      if (['+', '-', '*', '/', '%'].includes(n.op)) {
        const integer =
          n.a.constType === 'int' && n.b.constType === 'int' && (n.op !== '/' || program.version < 6)
        n.constType = integer ? 'int' : n.a.constType === 'string' ? 'string' : 'float'
      } else n.constType = 'boolean'
    }
    if (n.kind === 'choose' && n.test.constType && n.yes.constType && n.yes.constType === n.no.constType)
      n.constType = n.yes.constType
  }
  function block(stmts, scope, top) {
    for (const s of stmts) {
      if (s.kind === 'function') {
        block(s.body, new Map(s.params.map((k) => [k, null])), false)
        continue
      }
      if (s.kind === 'if') {
        for (const b of s.branches) {
          if (b.test) expr(b.test, scope, s.line)
          // Branch-local declarations require a distinct historical frame.
          if (b.body.some((st) => st.kind === 'assign' && !st.update))
            throw Error(`Pine 第 ${s.line} 行：暂不支持分支局部变量声明`)
          block(b.body, new Map(scope), false)
        }
      } else {
        if (s.kind === 'assign' && s.names.length > 1 && (s.persistent || s.dataType || s.update))
          throw Error(`Pine 第 ${s.line} 行：元组只支持用 = 声明新变量`)
        expr(
          s.value,
          scope,
          s.line,
          s.kind === 'assign' && !s.update && s.names.length === 1 ? s.names[0] : null,
          top,
        )
        if (s.value.request) s.value.width = s.names?.length ?? 1
        if (s.kind === 'assign')
          for (const name of s.names) {
            if (name === '_' && !s.update) continue
            if (market.has(name)) throw Error('暂不支持覆盖内建行情变量 ' + name)
            if (s.update && !scope.has(name)) throw Error('找不到可重赋值变量 ' + name)
            if (!s.update && scope.has(name)) throw Error('重复声明变量 ' + name)
            scope.set(
              name,
              reassigned.has(name) || s.persistent
                ? null
                : s.value.constType
                  ? (s.dataType ?? s.value.constType)
                  : null,
            )
          }
      }
    }
  }
  block(program.body, globals, true)
  if (declarations !== 1) throw Error('脚本需要且只能包含一个 indicator() 或 study() 声明')
  return { ...program, functions, offsets, inputIds }
}
