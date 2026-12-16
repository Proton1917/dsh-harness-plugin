import { CURSOR_MARKER, decodePrintableKey, matchesKey, visibleWidth, type Editor } from '@earendil-works/pi-tui'
import { highlight } from './style.ts'

interface Range {
  from: number
  to: number
  line: boolean
}

interface Edit {
  keys: string
  selection?: { count: number; line: boolean }
}

const pairs = ['()', '[]', '{}', '<>', '""', "''", '``']

function toggleCase(value: string) {
  if (value.startsWith('[Pasted text #') || value.startsWith('\u2063[Image #')) return value
  return value.toLowerCase() === value ? value.toUpperCase() : value.toLowerCase()
}

function cursorOffset(editor: Editor): number {
  const { line, col } = editor.getCursor()
  return editor.getLines().slice(0, line).reduce((n, s) => n + s.length + 1, col)
}

// 移动和删除按字素计算，写回 pi-tui 时才转换为 UTF-16 偏移。
class BufferView {
  readonly offsets: number[] = []
  readonly chars: string[] = []
  readonly at: number
  readonly start: number
  readonly end: number

  constructor(private readonly editor: Editor) {
    const text = editor.getText()
    for (const { index, segment } of editor.segment(text, 'grapheme')) {
      this.offsets.push(index)
      this.chars.push(segment)
    }
    this.offsets.push(text.length)
    const offset = cursorOffset(editor)
    this.at = this.offsets.findIndex(i => i >= offset)
    this.start = this.lineStart(this.at)
    this.end = this.lineEnd(this.at)
  }

  lineStart(i: number) {
    return i === 0 ? 0 : this.chars.lastIndexOf('\n', i - 1) + 1
  }

  lineEnd(i: number) {
    const end = this.chars.indexOf('\n', i)
    return end < 0 ? this.chars.length : end
  }

  vertical(at: number, delta: number, column = 0) {
    let start = this.lineStart(at)
    for (let i = 0; i < Math.abs(delta); i++) {
      if (delta < 0) {
        if (!start) break
        start = this.lineStart(start - 1)
      } else {
        const end = this.lineEnd(start)
        if (end === this.chars.length) break
        start = end + 1
      }
    }
    while (column > 0 && start < this.chars.length && this.chars[start] !== '\n') {
      column -= visibleWidth(this.chars[start]!)
      if (column < 0) break
      start++
    }
    return start
  }

  kind(at: number, wide: boolean) {
    const value = this.chars[at]
    if (!value) return 'end'
    if (/^\s$/u.test(value)) return 'space'
    if (value.startsWith('\u2063[Image #') || value.startsWith('[Pasted text #')) return at
    if (wide || /^[\p{L}\p{N}_]/u.test(value)) return 'word'
    return 'punctuation'
  }

  word(key: string, count: number) {
    let i = this.at
    const wide = key === key.toUpperCase()
    const move = key.toLowerCase()
    for (let n = 0; n < count; n++) {
      if (move === 'b') {
        if (!i) break
        i--
        while (i && this.kind(i, wide) === 'space') i--
        while (i && this.kind(i - 1, wide) === this.kind(i, wide)) i--
      } else if (move === 'w') {
        if (i === this.chars.length) break
        const kind = this.kind(i, wide)
        while (this.kind(i, wide) === kind) i++
        while (this.kind(i, wide) === 'space') i++
      } else {
        if (i + 1 >= this.chars.length) break
        i++
        while (this.kind(i, wide) === 'space') i++
        if (i >= this.chars.length) break
        while (this.kind(i + 1, wide) === this.kind(i, wide)) i++
      }
    }
    return i
  }

  find(key: string, count: number) {
    const step = key[0] === 'f' || key[0] === 't' ? 1 : -1
    const char = key.slice(1)
    for (let i = this.at + step; i >= this.start && i < this.end; i += step) {
      if (this.chars[i] === char && --count === 0) return /^[tT]/u.test(key) ? i - step : i
    }
    return undefined
  }

  object(key: string): Range | undefined {
    const around = key[0] === 'a'
    const token = key.slice(1)
    let from = this.at
    let to = this.at
    if (token === 'w' || token === 'W') {
      const wide = token === 'W'
      const kind = this.kind(this.at, wide)
      while (from > this.start && this.kind(from - 1, wide) === kind) from--
      while (to < this.end && this.kind(to, wide) === kind) to++
    } else {
      const pair = pairs.find(pair => pair.includes(token === 'b' ? '(' : token === 'B' ? '{' : token))
      if (!pair) return
      const [left, right] = pair
      if (left === right) {
        const quotes: number[] = []
        for (let i = this.start; i < this.end; i++) {
          if (this.chars[i] === left && this.chars[i - 1] !== '\\') quotes.push(i)
        }
        const index = quotes.findIndex((pos, i) => i % 2 === 1 && pos >= this.at)
        if (index < 0) return
        from = quotes[index - 1]!
        to = quotes[index]!
      } else {
        let depth = 0
        for (; from >= 0; from--) {
          if (this.chars[from] === left && depth-- === 0) break
          if (this.chars[from] === right && from !== this.at) depth++
        }
        if (from < 0) return
        depth = 0
        for (to = from + 1; to < this.chars.length; to++) {
          if (this.chars[to] === right && depth-- === 0) break
          if (this.chars[to] === left) depth++
        }
        if (to === this.chars.length) return
      }
      if (!around) return { from: from + 1, to, line: false }
      to++
      if (left !== right) return { from, to, line: false }
    }
    if (around) {
      const end = this.lineEnd(to)
      while (to < end && this.kind(to, false) === 'space') to++
    }
    return { from, to, line: false }
  }

  range(anchor: number, line: boolean): Range {
    const first = Math.min(this.at, anchor)
    const last = Math.max(this.at, anchor)
    return line ? { from: this.lineStart(first), to: this.lineEnd(last), line } :
      { from: first, to: Math.min(this.chars.length, last + 1), line }
  }

  motion(key: string, count: number, numbered: boolean) {
    switch (key) {
      case 'h': return Math.max(this.start, this.at - count)
      case 'l': return Math.min(this.end, this.at + count)
      case '0': return this.start
      case '^': {
        let i = this.start
        while (i < this.end && this.kind(i, false) === 'space') i++
        return i
      }
      case '$': return Math.max(this.start, this.end - 1)
      case 'gg': case 'G':
        if (numbered) return this.vertical(0, count - 1)
        return key === 'gg' ? 0 : this.lineStart(this.chars.length)
      default: return /^[wWbBeE]$/u.test(key) ? this.word(key, count) : undefined
    }
  }

  move(pos: number, insert = false): void {
    if (!insert && pos > 0 && pos === this.lineEnd(pos) && this.chars[pos - 1] !== '\n') pos--
    this.editor.editAt(this.editor.getText(), this.offsets[pos]!)
  }

  replace(start: number, end: number, value: string, insert = false, cursor = 0) {
    const text = this.editor.getText()
    const prefix = text.slice(0, this.offsets[start])
    const result = prefix + value + text.slice(this.offsets[end])
    let offset = prefix.length + (insert ? value.length : cursor)
    if (!insert && start > 0 && (!result[offset] || result[offset] === '\n') && this.chars[start - 1] !== '\n') {
      offset = this.offsets[start - 1]!
    }
    this.editor.editAt(result, offset)
  }
}

export class Vim {
  inserting = true
  private pending = ''
  private search = ''
  private column: number | undefined
  private visual: { anchor: number; line: boolean } | undefined
  private last: (Edit & { value?: string }) | undefined
  private change: (Edit & { start: number }) | undefined
  private register: { text: string; line: boolean } | undefined

  constructor(private readonly editor: Editor, previous?: Vim) {
    if (previous) {
      this.inserting = previous.inserting
      if (previous.visual) this.visual = { anchor: 0, line: previous.visual.line }
    }
  }

  get mode() {
    if (this.inserting) return 'INSERT'
    if (this.visual) return this.visual.line ? 'VISUAL LINE' : 'VISUAL'
    return undefined
  }

  highlightSelection(rows: string[]) {
    if (!this.visual) return
    const buffer = new BufferView(this.editor)
    const { from, to } = buffer.range(this.visual.anchor, this.visual.line)
    const lines = this.editor.getLines()
    const starts: number[] = []
    let offset = 0
    for (const line of lines) {
      starts.push(offset)
      offset += line.length + 1
    }
    for (const [i, chunk] of this.editor.getVisibleLines().entries()) {
      const { logicalLine, startCol, length } = chunk
      const start = starts[logicalLine]! + startCol
      const left = Math.max(0, buffer.offsets[from]! - start)
      const right = Math.min(length, buffer.offsets[to]! - start)
      if (left >= right) continue
      const text = lines[logicalLine]!.slice(startCol, startCol + length)
      let selected = text.slice(left, right)
      if (rows[i]!.includes(CURSOR_MARKER)) {
        const col = buffer.offsets[buffer.at]! - start - left
        selected = selected.slice(0, col) + CURSOR_MARKER + selected.slice(col)
      }
      rows[i] = text.slice(0, left) + highlight(selected) + text.slice(right)
    }
  }

  cancel(): void {
    this.pending = ''
    this.column = undefined
    this.visual = undefined
    this.change = undefined
  }

  escape(): void {
    this.pending = ''
    this.column = undefined
    if (this.visual) {
      const buffer = new BufferView(this.editor)
      buffer.move(buffer.at)
    }
    this.visual = undefined
    if (!this.inserting) return
    this.inserting = false
    this.editor.groupUndo(false)
    if (this.change) {
      const { start, ...edit } = this.change
      const value = this.editor.getText().slice(start, cursorOffset(this.editor))
      if (value || !/^[iIaA]$/u.test(edit.keys)) this.last = { ...edit, value }
      this.change = undefined
    }
    if (this.editor.getCursor().col) this.editor.handleInput('\x1b[D')
  }

  handle(data: string): boolean {
    if (this.inserting) return false
    const key = matchesKey(data, 'left') ? 'h' : matchesKey(data, 'right') ? 'l'
      : matchesKey(data, 'up') ? 'k' : matchesKey(data, 'down') ? 'j'
        : decodePrintableKey(data) ?? (/^[^\p{Cc}]$/u.test(data) ? data : undefined)
    if (!key) return false
    if (!/^[jk0-9]$/u.test(key)) this.column = undefined
    if (!this.pending && !this.visual && key === 'u') {
      this.editor.handleInput('\x1f')
      return true
    }
    if (!this.pending && !this.visual && key === '.') {
      const last = this.last
      if (last) {
        this.editor.groupUndo(true)
        this.execute(last.keys, last.selection)
        if (this.inserting) {
          if (last.value) this.editor.insertTextAtCursor(last.value)
          this.escape()
        }
        this.editor.groupUndo(false)
      }
      return true
    }
    const keys = this.pending + key
    const operator = this.visual ? /^[ia]$/u.test(keys) : /^(?:[1-9]\d*)?[dcy](?:[1-9]\d*)?[iagfFtT]?$/u.test(keys)
    if (operator || /^(?:[1-9]\d*|(?:[1-9]\d*)?[grfFtT<>])$/u.test(keys) && !(this.visual && /^[<>]$/u.test(key))) {
      this.pending = keys
      return true
    }
    this.pending = ''
    this.execute(keys)
    return true
  }

  private execute(keys: string, selection?: Edit['selection']): void {
    const match = keys.match(/^([1-9]\d*)?(?:([dcy])([1-9]\d*)?)?(.+)$/u)
    if (!match) return
    const buffer = new BufferView(this.editor)
    const { at, start, end, chars } = buffer
    const count = Math.min(chars.length + 1, Number(match[1] ?? 1) * Number(match[3] ?? 1))
    let op = match[2]
    let key = match[4]!
    if (selection) {
      const distance = selection.count - 1
      const anchor = selection.line ? buffer.vertical(at, distance) : Math.min(at + distance, chars.length)
      this.visual = { anchor, line: selection.line }
    }
    if (key === 'v' || key === 'V') {
      const line = key === 'V'
      this.visual = this.visual?.line === line ? undefined : { anchor: this.visual?.anchor ?? at, line }
      return
    }
    if (this.visual) {
      const range = buffer.range(this.visual.anchor, this.visual.line)
      if (key === 'o') {
        const anchor = this.visual.anchor
        this.visual.anchor = at
        return buffer.move(anchor)
      }
      if (/^[ia]./u.test(key)) {
        const object = buffer.object(key)
        if (object) {
          this.visual = { anchor: object.from, line: false }
          buffer.move(Math.max(object.from, object.to - 1))
        }
        return
      }
      if (/^[dcyxXs~<>pP]$/u.test(key)) {
        this.visual = undefined
        const selected = chars.slice(range.from, range.to)
        const count = range.line ? 1 + selected.filter(s => s === '\n').length : Math.max(1, selected.length)
        const edit = { keys, selection: { count, line: range.line } }
        if (key === '<' || key === '>') {
          this.last = edit
          return this.indent(buffer, range, key)
        }
        if (key === '~') {
          this.last = edit
          return buffer.replace(range.from, range.to, selected.map(toggleCase).join(''))
        }
        if (key === 'p' || key === 'P') {
          if (this.register) {
            this.last = edit
            buffer.replace(range.from, range.to, this.register.text)
          }
          return
        }
        return this.operate(buffer, range, key === 's' ? 'c' : key === 'x' || key === 'X' ? 'd' : key, edit)
      }
      if (key === 'i' || key === 'a' || key === 'I' || key === 'A' || key === 'O') return
    }
    if (!op && (key === '>>' || key === '<<')) {
      const range = buffer.range(buffer.vertical(at, count - 1), true)
      this.last = { keys }
      return this.indent(buffer, range, key[0]!)
    }
    if (!op && key === '~' && at < end) {
      const to = Math.min(end, at + count)
      const value = chars.slice(at, to).map(toggleCase)
      const cursor = to === end ? value.slice(0, -1).join('').length : value.join('').length
      buffer.replace(at, to, value.join(''), false, cursor)
      this.last = { keys }
      return
    }
    if (!op && key === 'J' && end < chars.length) {
      const last = buffer.vertical(at, Math.max(1, count - 1))
      const to = buffer.lineEnd(last)
      const joined = chars.slice(end + 1, to).join('').split('\n').map(s => s.trimStart()).join(' ')
      buffer.replace(end, to, ' ' + joined)
      this.last = { keys }
      return
    }
    if (!op && /^[iIaAoO]$/u.test(key)) {
      if (key === 'o') buffer.replace(end, end, '\n', true)
      else if (key === 'O') {
        buffer.replace(start, start, '\n', true)
        buffer.move(start, true)
      } else {
        const target = key === 'I' ? buffer.motion('^', 1, false)! : key === 'A' ? end : key === 'a' ? Math.min(end, at + 1) : at
        buffer.move(target, true)
      }
      return this.beginInsert({ keys })
    }
    if (!op && (key === 'p' || key === 'P') && this.register) {
      const { text, line } = this.register
      const pos = line ? (key === 'p' ? end : start) : key === 'p' ? Math.min(end, at + 1) : at
      const value = line ? (key === 'p' ? '\n' + text : text + '\n') : text
      const pasted = value.repeat(count)
      const tail = [...this.editor.segment(text, 'grapheme')].at(-1)?.segment ?? ''
      const cursor = line ? Number(key === 'p') : pasted.length - tail.length
      buffer.replace(pos, pos, pasted, false, cursor)
      this.last = { keys }
      return
    }
    if (!op && key.startsWith('r') && key.length > 1 && at + count <= end) {
      buffer.replace(at, at + count, key.slice(1).repeat(count))
      this.last = { keys }
      return
    }
    if (!op && /^[xXsSCD]$/u.test(key)) {
      op = /^[sSC]$/u.test(key) ? 'c' : 'd'
      key = key === 'S' ? 'c' : key === 'X' ? 'h' : key === 'D' || key === 'C' ? '$' : 'l'
    }
    if (key === ';' || key === ',') {
      if (!this.search) return
      key = key === ';' ? this.search : toggleCase(this.search[0]!) + this.search.slice(1)
    } else if (/^[fFtT]./u.test(key)) this.search = key
    let target: number | undefined
    if (key === 'j' || key === 'k') {
      this.column ??= visibleWidth(chars.slice(start, at).join(''))
      target = buffer.vertical(at, key === 'j' ? count : -count, this.column)
    } else if (key === '$' && this.visual) target = end
    else if (/^[fFtT]./u.test(key)) target = buffer.find(key, count)
    else target = buffer.motion(key, count, !!match[1])
    if (!op) {
      if (key === '0') this.column = undefined
      if (target !== undefined) buffer.move(target, !!this.visual)
      return
    }
    let from = at
    let to = at
    const line = key === op || ['G', 'gg', 'j', 'k'].includes(key)
    if (line) {
      const other = key === op ? buffer.vertical(at, count - 1) : target!
      from = Math.min(start, buffer.lineStart(other))
      to = Math.max(end, buffer.lineEnd(other))
    } else if (/^[ia]./u.test(key)) {
      const object = buffer.object(key)
      if (object) this.operate(buffer, object, op, { keys })
      return
    } else if (op === 'c' && /^[wW]$/u.test(key) && count === 1 && buffer.kind(at, false) !== 'space') {
      const wide = key.endsWith('W')
      const kind = buffer.kind(at, wide)
      while (to < end && buffer.kind(to, wide) === kind) to++
    } else if (target !== undefined) {
      from = Math.min(at, target)
      to = Math.max(at, target) + Number(/^[eE$ft]/u.test(key) && target < chars.length)
    } else return
    this.operate(buffer, { from, to, line }, op, { keys })
  }

  private indent(buffer: BufferView, range: Range, direction: string) {
    const from = buffer.lineStart(range.from)
    const to = buffer.lineEnd(range.to)
    const lines = buffer.chars.slice(from, to).join('').split('\n')
    const shifted = lines.map(line => direction === '>' ? '  ' + line : line.replace(/^ {1,2}/u, ''))
    buffer.replace(from, to, shifted.join('\n'), false, shifted[0]!.length - shifted[0]!.trimStart().length)
  }

  private operate(buffer: BufferView, { from, to, line }: Range, op: string, edit: Edit) {
    const { chars } = buffer
    this.register = { text: chars.slice(from, to).join(''), line }
    if (op === 'y') return buffer.move(from)
    if (line && op === 'd') {
      if (to < chars.length) to++
      else if (from > 0) from--
    }
    buffer.replace(from, to, '', op === 'c')
    if (line && op === 'd' && to === chars.length && from > 0) buffer.move(buffer.lineStart(from))
    if (op === 'c') this.beginInsert(edit)
    else this.last = edit
  }

  private beginInsert(edit: Edit): void {
    this.change = { ...edit, start: cursorOffset(this.editor) }
    this.inserting = true
  }
}
