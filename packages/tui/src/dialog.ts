import { CURSOR_MARKER, Input, fuzzyFilter, matchesKey, visibleWidth, type TuiMouseEvent } from '@earendil-works/pi-tui'
import { accent, bold, fit, line, muted, pad, plain, selected, wrap } from './style.ts'
import { relativeTime } from './session-menu.ts'

export interface Choice {
  label: string
  description?: string | undefined
  current?: boolean
  hint?: string | undefined
  value?: string
  time?: number
  input?: Input
  checked?: boolean | undefined
  next?: boolean
}

type DialogFocus = 'tabs' | 'search' | 'list'

export interface DialogSpec {
  title: string
  items: Choice[]
  initial?: number
  search?: string | undefined
  searchOnType?: boolean
  searchFirst?: 'select' | 'submit'
  pageSize?: number
  scope?: string
  nextScope?: () => void
  stacked?: boolean
  extra?: (index: number, width: number) => string[]
  numbered?: boolean
  pick?: (index: number) => boolean | 'next'
  freeText?: boolean
  initialText?: string
  action?: (key: string, index: number, filtering: boolean) => boolean | 'submit' | 'close'
  wheel?: (delta: number) => void
  confirmEmpty?: boolean
  clickKey?: ' '
  sessionOnly?: boolean
  description?: (width: number, index: number) => string[]
  followOutput?: boolean
  adjust?: (index: number, delta: number) => void
  tabs?: boolean
  tabBar?: {
    labels: readonly string[]
    index: number
    select: (index: number) => void
  }
  onBack?: () => void
  onEdit?: () => void
  preview?: (index: number) => Promise<(width: number) => string[]>
  footer?: (index: number, filtering: boolean, focus: DialogFocus) => string
}

export interface Answer {
  index: number
  text: string
  query: string
  sessionOnly: boolean
}

export class Dialog {
  private field: Input
  private rows: number[]
  private focus: number
  private editing = false
  private filtering = false
  private preview: ((width: number) => string[]) | undefined
  private scroll = 0
  private outputEnd = 0
  private page = 5
  private optionTop = 0
  private readonly optionRows: number[] = []
  private canScroll = false
  private tabFocused = false
  private tabRanges: { start: number; end: number }[] = []
  private searchRow: number | undefined

  constructor(private readonly spec: DialogSpec, private readonly finish: (answer?: Answer) => void,
    private readonly redraw: () => void) {
    this.rows = spec.items.map((_, i) => i)
    this.focus = spec.initial ?? 0
    this.field = this.makeField()
    if (spec.initialText) {
      this.field.setValue(spec.initialText)
      if (spec.searchFirst) this.refreshChoices(true)
    }
    this.filtering = !!spec.searchFirst && !!spec.search && spec.initial === undefined
    this.editing = !spec.items.length && !!spec.freeText
    this.tabFocused = !!spec.tabBar && !spec.search
  }

  private makeField(): Input {
    const field = new Input({ prompt: this.spec.search ? '⌕ ' : '❯ ', placeholder: this.spec.search ?? '输入回答', placeholderStyle: muted })
    field.focused = true
    return field
  }

  get index(): number {
    return this.rows[this.focus] ?? -1
  }

  clearSearch(): void {
    this.filtering = false
    this.field = this.makeField()
    this.refreshChoices(true)
  }

  refreshChoices(keepSelection = false, previous = this.index): void {
    const items = this.spec.items
    this.rows = fuzzyFilter(items.map((_, i) => i), this.field.getValue(), i => {
      const item = items[i]!
      if (this.spec.searchFirst === 'select' && item.hint) return item.hint + ' ' + item.label
      return this.spec.searchOnType ? item.label + ' ' + (item.description ?? '') : item.label
    })
    this.focus = keepSelection ? Math.max(0, this.rows.indexOf(previous)) : 0
    this.redraw()
  }

  private changePage(previous: Choice[]): void {
    if (previous === this.spec.items) return
    this.rows = this.spec.items.map((_, i) => i)
    this.focus = this.spec.pick ? this.spec.initial ?? 0 : 0
    this.filtering = !!this.spec.searchFirst && !!this.spec.search
    this.field = this.makeField()
    this.scroll = 0
  }

  private selectTab(index: number): void {
    const bar = this.spec.tabBar!
    this.tabFocused = true
    if (index === bar.index) return
    const previous = this.spec.items
    bar.select(index)
    this.changePage(previous)
    this.scroll = 0
  }

  private handleTabInput(data: string): boolean {
    const { tabBar, search } = this.spec
    if (!tabBar) return false
    const tab = matchesKey(data, 'tab')
    const shiftTab = matchesKey(data, 'shift+tab')
    if (tab || shiftTab) {
      const count = tabBar.labels.length
      this.selectTab((tabBar.index + (shiftTab ? -1 : 1) + count) % count)
      return true
    }
    if (this.tabFocused && (matchesKey(data, 'left') || matchesKey(data, 'right'))) {
      const delta = matchesKey(data, 'left') ? -1 : 1
      this.selectTab(Math.max(0, Math.min(tabBar.labels.length - 1, tabBar.index + delta)))
      return true
    }
    if (!search) return false
    const down = matchesKey(data, 'down') || matchesKey(data, 'ctrl+n')
    const up = matchesKey(data, 'up') || matchesKey(data, 'ctrl+p')
    if (this.tabFocused) {
      if (down || data === '/') {
        this.tabFocused = false
        this.filtering = true
      }
      return true
    }
    if (up && this.filtering) {
      this.tabFocused = true
      return true
    }
    if (up && this.focus === 0) {
      this.filtering = true
      return true
    }
    if (down && !this.filtering && this.focus === this.rows.length - 1) return true
    return false
  }

  private submit(sessionOnly = false, index = this.index): void {
    const text = this.editing ? this.field.getValue().trim() : ''
    if (this.editing && !text) return
    if (!this.editing && index < 0 && !this.spec.confirmEmpty) return
    const items = this.spec.items
    const picked = this.spec.pick?.(index)
    if (picked === 'next') {
      this.focus = Math.min(this.focus + 1, this.rows.length - 1)
      return
    }
    if (picked === false) return this.changePage(items)
    this.finish({ index, text, sessionOnly, query: this.spec.search ? this.field.getValue() : '' })
  }

  handleInput(data: string): void {
    const { spec } = this
    const escape = matchesKey(data, 'escape')
    if (matchesKey(data, 'ctrl+c')) return this.finish()
    const pageUp = matchesKey(data, 'pageUp')
    const pageDown = matchesKey(data, 'pageDown')
    if (this.preview) {
      if (escape || data === ' ') this.preview = undefined
      else if (matchesKey(data, 'down')) this.scroll++
      else if (matchesKey(data, 'up')) this.scroll--
      else if (pageUp || pageDown) this.scroll += pageUp ? -this.page : this.page
      else if (matchesKey(data, 'home')) this.scroll = 0
      else if (matchesKey(data, 'end')) this.scroll = Number.MAX_SAFE_INTEGER
      else if (matchesKey(data, 'enter')) this.submit()
      return
    }
    if (escape) {
      if (spec.tabBar && !this.tabFocused && this.filtering && this.field.getValue()) {
        this.clearSearch()
        this.filtering = true
        return
      }
      if (!spec.tabBar && this.filtering && (spec.searchOnType || this.field.getValue())) return this.clearSearch()
      if (this.editing && spec.items.length) this.editing = false
      else {
        spec.onBack?.()
        this.finish()
      }
      return
    }
    if (this.handleTabInput(data)) return
    if (this.editing) {
      if (matchesKey(data, 'enter')) this.submit()
      else this.field.handleInput(data)
      return
    }
    if (spec.search && (spec.searchFirst || spec.preview)) {
      if (this.filtering && (matchesKey(data, 'down') || matchesKey(data, 'ctrl+n') ||
        (spec.searchFirst === 'select' && matchesKey(data, 'enter')))) {
        if (this.rows.length) this.filtering = false
        return
      }
      if (this.filtering && (data === ' ' || matchesKey(data, 'home') || matchesKey(data, 'end') ||
        (this.field.getValue() && (matchesKey(data, 'left') || matchesKey(data, 'right'))))) {
        return this.searchInput(data)
      }
      if (!this.filtering && data === '/' && spec.searchFirst) {
        this.filtering = true
        return
      }
      if (!this.filtering && this.focus === 0 && matchesKey(data, 'up')) {
        this.filtering = true
        return
      }
    }
    const action = spec.action?.(data, this.index, this.filtering)
    if (action === 'close') return this.finish()
    if (action === 'submit') return this.submit()
    if (action) return
    if (spec.searchOnType && !this.filtering && (data === '/' || matchesKey(data, 'ctrl+f'))) {
      this.filtering = true
      return
    }
    if (spec.nextScope && matchesKey(data, 'ctrl+s')) {
      spec.nextScope()
      return this.refreshChoices()
    }
    const input = spec.items[this.index]?.input
    const previous = matchesKey(data, 'left') || (spec.tabs && matchesKey(data, 'shift+tab'))
    const next = matchesKey(data, 'right') || (spec.tabs && matchesKey(data, 'tab'))
    if (input && (previous || next)) return input.handleInput(data)
    if (spec.adjust && (previous || next)) {
      const items = spec.items
      spec.adjust(this.index, previous ? -1 : 1)
      this.changePage(items)
      this.scroll = 0
      return
    }
    const count = this.rows.length + Number(!!spec.freeText)
    if (spec.nextScope && matchesKey(data, 'tab')) return this.submit()
    const up = matchesKey(data, 'up') || matchesKey(data, 'ctrl+p') || (spec.nextScope && matchesKey(data, 'ctrl+r'))
    if (up || matchesKey(data, 'down') || matchesKey(data, 'ctrl+n')) {
      const delta = (up ? -1 : 1) * (spec.nextScope ? -1 : 1)
      if (count) this.focus = (this.focus + delta + count) % count
      else this.scroll += up ? -1 : 1
      return
    }
    if (pageUp || pageDown) {
      if (this.canScroll) this.scroll += pageUp ? -this.page : this.page
      else if (count) this.focus = Math.max(0, Math.min(count - 1, this.focus + (pageUp ? -this.page : this.page) * (spec.nextScope ? -1 : 1)))
      return
    }
    if (input && !matchesKey(data, 'enter')) return input.handleInput(data)
    if (data === 'e' && spec.onEdit) {
      spec.onEdit()
      return this.finish()
    }
    if (count && (matchesKey(data, 'home') || matchesKey(data, 'end'))) {
      if (spec.followOutput) {
        this.scroll = matchesKey(data, 'home') ? 0 : this.outputEnd
        return
      }
      this.focus = matchesKey(data, 'home') ? 0 : count - 1
      return
    }
    if (data === ' ' && spec.preview && this.index >= 0) {
      this.scroll = 0
      this.preview = () => ['正在读取会话…']
      const pending = this.preview
      void spec.preview(this.index).then(lines => {
        if (this.preview === pending) this.preview = lines
      }).catch((error: unknown) => {
        if (this.preview === pending) this.preview = () => [plain(String(error))]
      }).finally(this.redraw)
      return
    }
    if (data === ' ' && spec.items[this.index]?.checked !== undefined) return this.submit()
    if (spec.sessionOnly && (this.filtering ? matchesKey(data, 'ctrl+s') : data === 's')) return this.submit(true)
    if (!this.filtering && spec.numbered && /^[1-9]$/u.test(data) && Number(data) <= count) {
      const n = Number(data) - 1
      if (spec.items[n]?.checked !== undefined && !spec.items[n]?.input) return this.submit(false, n)
      this.focus = n
      if (spec.items[n]?.input && spec.pick) return
    } else if (!matchesKey(data, 'enter')) {
      if (spec.search) this.searchInput(data)
      return
    }
    if (this.index === -1 && spec.freeText) this.editing = true
    else this.submit()
  }

  private searchInput(data: string): void {
    const previousText = this.field.getValue()
    this.field.handleInput(data)
    if (previousText === this.field.getValue()) return
    const { spec } = this
    if (spec.searchOnType || spec.searchFirst || spec.preview) this.filtering = true
    this.refreshChoices()
  }

  handleMouse(event: TuiMouseEvent) {
    if (event.type === 'wheel') {
      if (this.spec.wheel) this.spec.wheel(event.wheelDelta ?? 0)
      else if (this.preview || this.canScroll) this.scroll += Math.sign(event.wheelDelta ?? 0) * 3
      else this.handleInput((event.wheelDelta ?? 0) > 0 ? '\x1b[B' : '\x1b[A')
      return { handled: true, render: true }
    }
    if (event.type !== 'click' || event.button !== 'left') return undefined
    if (event.y === 1 && this.spec.tabBar) {
      const tab = this.tabRanges.findIndex(({ start, end }) => event.x >= start && event.x < end)
      if (tab < 0) return undefined
      this.selectTab(tab)
      return { handled: true, render: true }
    }
    if (event.y === this.searchRow && this.spec.tabBar) {
      this.tabFocused = false
      this.filtering = true
      return { handled: true, render: true }
    }
    const focus = this.optionRows[event.y - this.optionTop]
    if (focus === undefined) return undefined
    if (this.spec.nextScope && event.x > this.listWidth + 1) return undefined
    this.focus = focus
    this.tabFocused = false
    if (this.spec.searchFirst || this.spec.preview) this.filtering = false
    this.handleInput(this.spec.clickKey ?? '\r')
    return { handled: true, render: true }
  }

  private listWidth = 0

  private historyRows(width: number, height: number, field: string[], footer: string[]): string[] {
    const { spec, rows, focus } = this
    const inner = Math.max(1, width - 4)
    const side = width >= 80
    const space = height - 3 - field.length - footer.length
    const previewHeight = side ? Math.min(8, space) : Math.min(5, Math.max(0, space - 3))
    const size = this.page = Math.max(1, Math.min(spec.pageSize!, space - (side ? 0 : previewHeight)))
    const start = Math.max(0, Math.min(rows.length - size, focus - Math.floor(size / 2)))
    const page = rows.slice(start, start + size)
    const values = page.map(index => spec.items[index]!)
    const widest = Math.max(0, ...values.map(v => visibleWidth(plain(v.label))))
    this.listWidth = side ? Math.min(Math.floor(inner / 2), widest + 15) : inner
    const lines: string[] = []
    this.optionTop = 2
    this.optionRows.length = 0
    for (let i = size - 1; i >= 0; i--) {
      const item = values[i]
      const index = start + i
      if (item) this.optionRows[lines.length] = index
      const active = focus === index
      const clock = item?.time ? pad(relativeTime(item.time), 11) : ''
      const label = item ? (active ? '❯ ' : '  ') + clock + plain(item.label) : rows.length === 0 && i === 0 ? '  找不到匹配项' : ''
      const text = pad(label, this.listWidth)
      lines.push(active && item ? selected(text) : muted(text))
    }
    if (previewHeight >= 3 && width >= 24) {
      const boxWidth = inner - (side ? this.listWidth + 1 : 0)
      const text = wrap(plain(spec.items[this.index]?.label ?? ''), boxWidth - 4)
      const border = '─'.repeat(boxWidth - 2)
      const body = Array.from({ length: previewHeight - 2 }, (_, i) =>
        muted('│ ') + pad(text[i] ?? '', boxWidth - 4) + muted(' │'))
      const preview = [muted('╭' + border + '╮'), ...body, muted('╰' + border + '╯')]
      if (side) preview.forEach((row, i) => { lines[i] += ' ' + row })
      else lines.push(...preview)
    }
    return [line('─'.repeat(width)), '  ' + accent(bold(spec.title)), ...lines.map(row => '  ' + row),
      ...field, '', ...footer].map(row => fit(row, width))
  }

  render(width: number, height: number): string[] {
    const { spec } = this
    const inner = Math.max(1, width - 4)
    const title = ['  ' + accent(bold(spec.title))]
    const { tabBar } = spec
    this.tabRanges = []
    if (tabBar) {
      let start = visibleWidth(title[0]!) + 2
      const labels = tabBar.labels.map((label, i) => {
        const end = start + visibleWidth(label)
        this.tabRanges.push({ start, end })
        start = end + 3
        if (i !== tabBar.index) return muted(label)
        return this.tabFocused ? CURSOR_MARKER + selected(label) : accent(label)
      })
      title[0] += '  ' + labels.join('   ')
    }
    const rows: string[] = []
    const preview = this.preview
    const choices = spec.items
    const items = this.rows.map(i => choices[i]!)
    if (spec.freeText) items.push({ label: '其他回答' })
    const fieldFocused = !this.tabFocused && (this.filtering || !(spec.searchFirst || spec.preview))
    const guide = preview ? '↑/↓ 滚动 · Enter 恢复 · Esc 返回' :
      spec.footer?.(this.index, this.filtering, this.tabFocused ? 'tabs' : this.filtering ? 'search' : 'list') ??
      (this.editing ? 'Enter 提交 · Esc 返回' : '↑/↓ 选择 · Enter 确认 · Esc 取消')
    const footer = wrap(guide, inner).slice(0, 2).map(s => muted('  ' + s))
    const searching = spec.search && (!!tabBar || !spec.searchOnType || this.filtering)
    const field: string[] = []
    if (!preview && (searching || this.editing)) {
      if (fieldFocused) field.push(...this.field.render(inner).map(s => '  ' + s))
      else field.push('  ' + muted('⌕ ' + plain(this.field.getValue() || spec.search!)))
    }
    if (spec.nextScope) return this.historyRows(width, height, field, footer)
    if (spec.scope && !preview) field.push('    ' + muted(spec.scope), '')
    const extra = preview ? [] : spec.extra?.(this.index, inner).map(s => '  ' + s) ?? []
    const room = height - 7 - field.length - footer.length - extra.length
    const stride = spec.preview ? 3 : spec.stacked ? 2 : 1
    const maxRows = Math.min(spec.pageSize ?? 8, items.length, Math.max(1, Math.floor((room + 1) / stride)))
    this.optionRows.length = 0
    if (!preview && !this.editing && items.length) {
      const start = Math.max(0, Math.min(items.length - maxRows, this.focus - Math.floor(maxRows / 2)))
      const visible = items.slice(start, start + maxRows)
      if ((spec.searchFirst || spec.preview) && items.length > maxRows) {
        title[0] += muted('   ' + (this.focus + 1) + '/' + items.length)
      }
      const longest = Math.max(...visible.map(item => visibleWidth(item.label) + (item.current ? 2 : 0)))
      const labelWidth = Math.min(longest, Math.floor(inner * 0.47))
      visible.forEach((item, n) => {
        const number = start + n
        const active = this.focus === number
        const prefix = (active ? '❯ ' : '  ') + (item.next ? '   ' : spec.numbered ? (number + 1) + '. ' : '')
          + (item.checked === undefined ? '' : item.checked ? '[✔] ' : '[ ] ')
        const text = plain(item.label) + (item.current ? ' ✔' : '')
        const summary = item.description && !spec.stacked && inner > 42 ? muted('  ' + plain(item.description)) : ''
        const label = prefix + (summary ? pad(text, labelWidth) : text)
        if (item.input && active) {
          item.input.focused = true
          const room = Math.max(1, inner - visibleWidth(label))
          rows.push('  ' + selected(label) + item.input.render(room)[0])
        } else {
          const draft = item.input?.getValue()
          rows.push('  ' + (active ? (this.tabFocused || (searching && fieldFocused) ? '' : CURSOR_MARKER) + selected(label) : label) + summary
            + (draft ? '  ' + plain(draft) : ''))
        }
        this.optionRows.push(number)
        if (spec.stacked && item.description) {
          rows.push('  ' + ' '.repeat(visibleWidth(prefix)) + muted(plain(item.description)))
          this.optionRows.push(number)
        }
        if (spec.preview && n + 1 < visible.length) {
          rows.push('')
          this.optionRows.length++
        }
      })
    } else if (!preview && spec.search && !items.length) rows.push('  ' + muted('找不到匹配项'))
    const detail = preview ? preview(inner) : (spec.description?.(inner, this.index) ?? []).flatMap(s => wrap(s, inner))
    const available = Math.max(1, height - 4 - rows.length - field.length - footer.length - extra.length)
    this.canScroll = detail.length > available
    const space = Math.max(1, available - Number(this.canScroll))
    this.page = this.canScroll ? space : maxRows
    const end = Math.max(0, detail.length - space)
    if (spec.followOutput && this.scroll >= this.outputEnd) this.scroll = end
    this.outputEnd = end
    this.scroll = Math.max(0, Math.min(this.scroll, end))
    if (detail.length) title.push(...detail.slice(this.scroll, this.scroll + space).map(s => '  ' + s))
    if (detail.length > space) title.push(muted('  PgUp/PgDn 滚动 · ' + (this.scroll + space) + '/' + detail.length))
    this.optionTop = 2 + title.length + field.length
    this.searchRow = searching && !preview ? 2 + title.length : undefined
    return [line('▔'.repeat(width)), ...title, '', ...field, ...rows, ...extra, '', ...footer].map(s => fit(s, width))
  }
}

export class Dialogs {
  private readonly stack: Dialog[] = []
  constructor(private readonly redraw: () => void) {}

  get active(): Dialog | undefined {
    return this.stack.at(-1)
  }

  open(spec: DialogSpec, signal?: AbortSignal): Promise<Answer | undefined> {
    if (signal?.aborted) return Promise.resolve(undefined)
    return new Promise(resolve => {
      const abort = () => finish()
      const finish = (answer?: Answer) => {
        signal?.removeEventListener('abort', abort)
        this.stack.splice(this.stack.indexOf(dialog), 1)
        resolve(answer)
        this.redraw()
      }
      const dialog = new Dialog(spec, finish, this.redraw)
      this.stack.push(dialog)
      signal?.addEventListener('abort', abort, { once: true })
      this.redraw()
    })
  }

  closeAll(): void {
    while (this.active) this.active.handleInput('\x03')
  }
}
