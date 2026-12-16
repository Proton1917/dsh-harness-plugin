import { sliceByColumn, stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { highlight } from './style.ts'

interface Segment {
  row: number
  startCol: number
  endCol: number
}

function matches(lines: string[], headerRows: number, width: number, query: string, commandBreaks: ReadonlySet<number>): Segment[][] {
  if (!query.trim()) return []
  // 中文和长单词可能从中间折行，词间的空格也可能被换行替代。
  const words = query.trim().split(/\s+/u)
  const pattern = words.map(word => Array.from(word, char => char.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('\\n?')).join('\\s+')
  const rows = lines.slice(headerRows).map(stripTerminalSequences)
  const text = rows.map(row => row.trim())
  // 行末剩余列足以放下下一个字符时，换行只匹配搜索词间的空白。
  const searchable = rows.map((row, i) => {
    const first = text[i + 1]?.codePointAt(0)
    const wraps = first !== undefined && !commandBreaks.has(i)
      && visibleWidth(row.trimEnd()) + visibleWidth(String.fromCodePoint(first)) > width
    return text[i] + (wraps ? '\n' : '\r')
  }).join('')
  const hits: Segment[][] = []
  let row = 0
  let base = 0
  for (const match of searchable.matchAll(new RegExp(pattern, 'giu'))) {
    while (base + text[row]!.length <= match.index) {
      base += text[row]!.length + 1
      row++
    }
    const segments: Segment[] = []
    const parts = match[0].split(/[\r\n]/u)
    for (const [i, part] of parts.entries()) {
      if (!part) continue
      const source = rows[row + i]!
      const indent = source.length - source.trimStart().length
      const startCol = indent + (i ? 0 : visibleWidth(text[row]!.slice(0, match.index - base)))
      segments.push({ row: headerRows + row + i, startCol, endCol: startCol + visibleWidth(part) })
    }
    hits.push(segments)
  }
  return hits
}

export class TranscriptSearch {
  private hits: Segment[][] = []
  private index = -1
  private source: string[] = []
  private width = 0
  private rendered: string[] | undefined

  constructor(readonly query: string) {}

  get count(): string {
    return this.hits.length ? (this.index + 1) + '/' + this.hits.length : '无匹配项'
  }

  get found(): boolean {
    return this.hits.length > 0
  }

  get row(): number | undefined {
    return this.hits[this.index]?.[0]?.row
  }

  update(lines: string[], headerRows: number, width: number, commandBreaks: ReadonlySet<number>): void {
    if (this.width === width && this.source.length === lines.length && lines.every((s, i) => s === this.source[i])) return
    this.width = width
    this.rendered = undefined
    this.source = lines
    this.hits = matches(lines, headerRows, width, this.query, commandBreaks)
    const last = this.hits.length - 1
    this.index = this.index < 0 ? last : Math.min(this.index, last)
  }

  move(delta: number): number | undefined {
    if (!this.hits.length) return
    this.rendered = undefined
    this.index = (this.index + delta + this.hits.length) % this.hits.length
    return this.row
  }

  render(): string[] {
    if (this.rendered) return this.rendered
    const result = this.source.slice()
    let previousRow = -1
    let column = 0
    for (const [i, hit] of this.hits.entries()) {
      for (const { row, startCol, endCol } of hit) {
        if (row !== previousRow) {
          if (previousRow >= 0) result[previousRow] += sliceByColumn(this.source[previousRow]!, column, Infinity)
          result[row] = ''
          previousRow = row
          column = 0
        }
        const line = this.source[row]!
        const text = sliceByColumn(line, startCol, endCol - startCol)
        const marked = i === this.index ? '\x1b[4m' + highlight(text) + '\x1b[24m' : highlight(text)
        result[row] += sliceByColumn(line, column, startCol - column) + marked
        column = endCol
      }
    }
    if (previousRow >= 0) result[previousRow] += sliceByColumn(this.source[previousRow]!, column, Infinity)
    this.rendered = result
    return result
  }
}
