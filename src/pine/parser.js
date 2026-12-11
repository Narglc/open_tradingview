// Parse a closed Pine grammar into data. No source is translated into JavaScript.
const tokenPattern =
  /\s+|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|#[\da-fA-F]+\b|(?:\d*\.\d+|\d+\.?\d*)(?:[Ee][+-]?\d+)?|[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*|=>|:=|==|!=|<=|>=|[()[\],?:+*\/%<>=-]/gy
const identifier = /^[A-Za-z_]\w*$/
const precedence = new Map([
  ['or', 1],
  ['and', 2],
  ['==', 3],
  ['!=', 3],
  ['<', 4],
  ['>', 4],
  ['<=', 4],
  ['>=', 4],
  ['+', 5],
  ['-', 5],
  ['*', 6],
  ['/', 6],
  ['%', 6],
])
const endsInOperator = new Set([...precedence.keys(), '?', ':', ',', '='])
const fail = (line, msg) => {
  throw new Error(`Pine 第 ${line} 行：${msg}`)
}

function linesOf(source) {
  const rows = []
  let pending,
    depth = 0
  for (const [i, raw] of source.replace(/\r\n?/g, '\n').split('\n').entries()) {
    const tokens = []
    tokenPattern.lastIndex = 0
    while (tokenPattern.lastIndex < raw.length) {
      const pos = tokenPattern.lastIndex
      const match = tokenPattern.exec(raw)
      if (!match) fail(i + 1, `不支持的字符 ${raw[pos]}`)
      const word = match[0]
      if (word.startsWith('//')) break
      if (word.trim()) tokens.push(word)
    }
    if (!tokens.length) continue
    if (!pending)
      pending = { line: i + 1, indent: raw.match(/^\s*/)[0].replace(/\t/g, '    ').length, tokens: [] }
    for (const token of tokens) {
      if (token === '(' || token === '[') depth++
      if (token === ')' || token === ']') depth--
      if (depth < 0 || depth > 80) fail(i + 1, '括号嵌套无效或过深')
      pending.tokens.push(token)
    }
    if (!depth && !endsInOperator.has(tokens.at(-1))) {
      rows.push(pending)
      pending = null
    }
  }
  if (pending) fail(pending.line, '表达式尚未结束')
  return rows
}

class Expression {
  constructor(tokens, line) {
    this.tokens = tokens
    this.line = line
    this.pos = 0
  }
  get next() {
    return this.tokens[this.pos]
  }
  take(word) {
    if (this.next !== word) return false
    this.pos++
    return true
  }
  expect(word) {
    if (!this.take(word)) fail(this.line, `需要 ${word}`)
  }
  parse(min = 0) {
    const token = this.tokens[this.pos++]
    let n
    if (!token) fail(this.line, '缺少表达式')
    if (['not', '+', '-'].includes(token)) n = { kind: 'unary', op: token, a: this.parse(7) }
    else if (token === '(') {
      n = this.parse()
      this.expect(')')
    } else if (token === '[') {
      const items = [this.parse()]
      while (this.take(',')) items.push(this.parse())
      this.expect(']')
      n = { kind: 'tuple', items }
    } else if (/^["']/.test(token)) {
      n = {
        kind: 'literal',
        value: token.slice(1, -1).replace(/\\(.)/g, (_, c) => {
          if (!['n', 't', '"', "'", '\\'].includes(c)) fail(this.line, '不支持的转义字符')
          return c === 'n' ? '\n' : c === 't' ? '\t' : c
        }),
      }
    } else if (/^#/.test(token)) {
      if (!/^#(?:[\da-f]{6}|[\da-f]{8})$/i.test(token)) fail(this.line, '无效颜色')
      n = { kind: 'literal', value: token, colorLiteral: true }
    } else if (/^[\d.]/.test(token))
      n = { kind: 'literal', value: Number(token), decimal: /[.e]/i.test(token) }
    else if (token === 'true' || token === 'false') n = { kind: 'literal', value: token === 'true' }
    else if (/^[A-Za-z_]/.test(token)) {
      if (this.take('(')) {
        const args = [],
          named = new Map()
        if (!this.take(')')) {
          do {
            if (identifier.test(this.next) && this.tokens[this.pos + 1] === '=') {
              const key = this.next
              this.pos += 2
              if (named.has(key)) fail(this.line, `重复参数 ${key}`)
              named.set(key, this.parse())
            } else {
              if (named.size) fail(this.line, '位置参数必须在命名参数前')
              args.push(this.parse())
            }
          } while (this.take(','))
          this.expect(')')
        }
        n = { kind: 'call', name: token, args, named }
      } else n = { kind: 'name', name: token }
    } else fail(this.line, `不支持的表达式 ${token}`)
    while (this.take('[')) {
      const offset = Number(this.tokens[this.pos++])
      if (!Number.isInteger(offset) || offset < 0 || offset > 5000)
        fail(this.line, '历史偏移仅支持 0 至 5000 的整数常量')
      this.expect(']')
      n = { kind: 'history', a: n, offset }
    }
    while ((precedence.get(this.next) ?? -1) >= min) {
      const op = this.tokens[this.pos++]
      n = { kind: 'binary', op, a: n, b: this.parse(precedence.get(op) + 1) }
    }
    if (min === 0 && this.take('?')) {
      const yes = this.parse()
      this.expect(':')
      n = { kind: 'choose', test: n, yes, no: this.parse() }
    }
    return n
  }
  all() {
    const node = this.parse()
    if (this.pos !== this.tokens.length) fail(this.line, `不支持的语法 ${this.next}`)
    return node
  }
}

export function parsePine(source) {
  if (typeof source !== 'string' || source.length > 100000)
    throw new Error('Pine 源码应为不超过 100000 字符的文本')
  const match = source.match(/^\s*\/\/@version\s*=\s*(\d+)\s*$/m)
  if (!match || !['4', '5', '6'].includes(match[1])) throw new Error('需要 //@version=4、5 或 6')
  const rows = linesOf(source)
  let cursor = 0
  function block(indent) {
    const list = []
    while (cursor < rows.length && rows[cursor].indent >= indent) {
      const { line, indent: actual, tokens: t } = rows[cursor]
      if (actual !== indent) fail(line, '意外的缩进')
      if (t[0] === 'else') break
      cursor++
      const expr = (tokens) => new Expression(tokens, line).all()
      const nested = () => {
        if (!(rows[cursor]?.indent > indent)) fail(line, '缺少缩进代码块')
        return block(rows[cursor].indent)
      }
      if (t[0] === 'if') {
        const branches = [{ test: expr(t.slice(1)), body: nested() }]
        while (rows[cursor]?.indent === indent && rows[cursor].tokens[0] === 'else') {
          const next = rows[cursor++].tokens
          if (next.length > 1 && next[1] !== 'if') fail(line, '无效的 else')
          branches.push({ test: next.length === 1 ? null : expr(next.slice(2)), body: nested() })
          if (next.length === 1) break
        }
        list.push({ kind: 'if', line, branches })
        continue
      }
      const arrow = t.indexOf('=>')
      if (arrow !== -1) {
        const sig = expr(t.slice(0, arrow))
        if (
          indent ||
          sig.kind !== 'call' ||
          sig.named.size ||
          !identifier.test(sig.name) ||
          sig.args.some((a) => a.kind !== 'name' || !identifier.test(a.name))
        )
          fail(line, '不支持的函数定义')
        const body =
          arrow === t.length - 1 ? nested() : [{ kind: 'expr', line, value: expr(t.slice(arrow + 1)) }]
        list.push({ kind: 'function', line, name: sig.name, params: sig.args.map((a) => a.name), body })
        continue
      }
      const assignment = t.indexOf(':=') >= 0 ? t.indexOf(':=') : t.indexOf('=')
      const lhs = t.slice(0, assignment)
      const persistent = lhs[0] === 'var'
      if (persistent) lhs.shift()
      const dataType = ['int', 'float', 'bool', 'string', 'color'].includes(lhs[0]) ? lhs.shift() : null
      if (assignment > 0 && !lhs.includes('(')) {
        const target = expr(lhs)
        const names = target.kind === 'tuple' ? target.items : [target]
        if (names.some((n) => n.kind !== 'name' || !identifier.test(n.name))) fail(line, '不支持的赋值目标')
        list.push({
          kind: 'assign',
          line,
          names: names.map((n) => n.name),
          persistent,
          dataType,
          update: t[assignment] === ':=',
          value: expr(t.slice(assignment + 1)),
        })
      } else list.push({ kind: 'expr', line, value: expr(t) })
    }
    return list
  }
  const body = block(0)
  if (cursor !== rows.length) fail(rows[cursor].line, '意外的 else')
  return { version: Number(match[1]), body }
}
