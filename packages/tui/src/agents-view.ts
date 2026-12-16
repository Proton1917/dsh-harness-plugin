import { basename } from 'node:path'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { CURSOR_MARKER, Input, fuzzyFilter, matchesKey, visibleWidth, type TUI, type TuiMouseEvent } from '@earendil-works/pi-tui'
import { elapsedLabel } from './activity.ts'
import type { Outcome } from './agent-sessions.ts'
import type { Choice, Dialogs } from './dialog.ts'
import { pressed, submits } from './keybindings.ts'
import { imagePrefix, readPrompt, type ClipboardImage, type Prompt } from './prompt.ts'
import { PromptEditor } from './prompt-editor.ts'
import { readImage } from './terminal-actions.ts'
import type { DisplayStore } from './preferences.ts'
import type { ProjectStore } from './session-menu.ts'
import { accent, bad, bold, fit, good, header, line, muted, pad, plain, selected, wrap } from './style.ts'

export interface SessionRow {
  id: SessionId
  label: string
  cwd: string
  status: Outcome
  detail: string
  started: number
  updated: number
  pending?: Dialogs | undefined
}

interface Actions {
  rows(): SessionRow[]
  forward(key: string): void
  commands(query: string): Choice[]
  isCommand(text: string): boolean
  open(id?: SessionId): Promise<void>
  newSession(input: Prompt, cwd: string): Promise<SessionId>
  reply(id: SessionId, input: Prompt): Promise<void>
  command(text: string): Promise<void>
  rename(id: SessionId, name: string): Promise<void>
  stop(id: SessionId): Promise<void>
  remove(id: SessionId): Promise<void>
  exit(): void
}

const groups = ['需要输入', '工作中', '已结束'] as const
function group(row: SessionRow) {
  if (row.pending || row.status === '等待输入') return groups[0]
  return row.status === '运行中' ? groups[1] : groups[2]
}

function icon(row: SessionRow) {
  if (row.pending) return accent('◆')
  if (row.status === '已完成') return good('✔')
  if (row.status === '运行中') return accent('✻')
  if (row.status === '等待输入' || row.status === '已中断') return muted('∙')
  return bad('✘')
}

export class AgentsView {
  private task: PromptEditor<ClipboardImage>
  private readonly replies = new Map<SessionId, PromptEditor<ClipboardImage>>()
  private field: Input | undefined
  private mode: 'new' | 'search' | 'rename' | 'reply' = 'new'
  private help = false
  private selected: SessionId | undefined
  private visible: SessionRow[] = []
  private choice = 0
  private hits = new Map<number, SessionId>()
  private choiceTop = 0
  private choiceStart = 0
  private inputTop = 0
  private hint = ''
  private pending: string[] | undefined
  private confirm: { id?: SessionId; until: number } | undefined
  private escapeTime = 0
  private cleared = ''
  private readonly directories = new Map<string, string>()

  constructor(private readonly ui: TUI, private readonly projects: ProjectStore, private readonly display: DisplayStore,
    private readonly actions: Actions, private readonly current: SessionId, private readonly heading: { version: string; model: string; cwd: string }) {
    this.selected = current
    this.task = new PromptEditor(ui)
    this.order(this.actions.rows())
  }

  private get input() {
    if (this.mode !== 'reply' || !this.selected) return this.task
    let editor = this.replies.get(this.selected)
    if (!editor) {
      editor = new PromptEditor<ClipboardImage>(this.ui)
      this.replies.set(this.selected, editor)
    }
    return editor
  }

  private get row() {
    return this.visible.find(row => row.id === this.selected)
  }

  private action(work: () => Promise<void>): void {
    const keys: string[] = []
    this.pending = keys
    void work().catch((error: unknown) => {
      this.hint = bad(plain(error instanceof Error ? error.message : String(error)))
    }).finally(() => {
      this.pending = undefined
      for (const key of keys) this.actions.forward(key)
      this.ui.requestRender()
    })
  }

  private edit(mode: 'search' | 'rename'): void {
    this.mode = mode
    this.field = new Input({ prompt: mode === 'search' ? '⌕ ' : '改名 ❯ ', placeholder: '搜索会话或目录', placeholderStyle: muted })
    this.field.focused = true
    if (mode === 'rename' && this.row!.label !== '新会话') this.field.setValue(this.row!.label)
  }

  private reset(): void {
    this.mode = 'new'
    this.field = undefined
    this.help = false
    this.choice = 0
  }

  private groupKey(row: SessionRow): string {
    if (this.projects.table('agents').get(row.id)?.pinned) return '置顶'
    return this.display.global.get().groupAgentsByProject ? row.cwd : group(row)
  }

  private move(delta: number, jump = false): void {
    if (!this.visible.length) return
    const start = this.visible.findIndex(row => row.id === this.selected)
    let index = start
    do {
      index = (index + delta + this.visible.length) % this.visible.length
      if (!jump || start < 0 || this.groupKey(this.visible[index]!) !== this.groupKey(this.visible[start]!)) break
    } while (index !== start)
    this.selected = this.visible[index]?.id
  }

  private suggestions(): Choice[] {
    const text = this.task.getText()
    if (this.mode !== 'new' || !/^[/@]\S*$/u.test(text)) return []
    const query = text.slice(1)
    const items = text.startsWith('@') ? [...this.directories].map(([label, description]) => ({ label, description }))
      : this.actions.commands(query)
    return fuzzyFilter(items, query, item => item.label.slice(1))
  }

  private choose(item: Choice | undefined, submit: boolean): void {
    if (!item) return
    const value = item.value ?? item.label
    if (!submit || value.startsWith('@')) this.input.setText(value + ' ')
    else this.action(() => this.actions.command(value))
  }

  private send(): void {
    const row = this.row
    if (this.mode === 'rename' && row) {
      const name = this.field!.getValue().trim()
      if (name) this.action(async () => {
        await this.actions.rename(row.id, name)
        this.reset()
      })
      return
    }
    const editor = this.input
    const text = editor.getExpandedText().trim()
    if (this.mode === 'search' || !text) {
      if (row) this.action(() => this.actions.open(row.id))
      return
    }
    const choice = this.suggestions()[this.choice]
    if (choice) return this.choose(choice, true)
    if (this.mode === 'new' && this.actions.isCommand(text)) {
      if (text.includes(imagePrefix)) {
        this.hint = '请把图片随对话消息发送'
        return
      }
      return this.action(() => this.actions.command(text))
    }
    const mention = this.mode === 'new' && text.startsWith('@') ?
      [...this.directories.keys()].find(key => text === key || text.startsWith(key + ' ')) : undefined
    const task = mention ? text.slice(mention.length).trim() : text
    if (!task) {
      this.hint = '请在目录名后输入任务'
      return
    }
    this.action(async () => {
      const input = readPrompt(task, editor.images)
      if (this.mode === 'reply' && row) {
        await this.actions.reply(row.id, input)
        this.replies.delete(row.id)
      } else {
        this.selected = await this.actions.newSession(input, mention ? this.directories.get(mention)! : this.heading.cwd)
        this.task = new PromptEditor(this.ui)
      }
      this.cleared = ''
    })
  }

  handleInput(key: string): void {
    if (this.pending) {
      this.pending.push(key)
      return
    }
    const now = Date.now()
    const row = this.row
    const last = this.confirm
    this.confirm = undefined
    this.hint = ''
    if (matchesKey(key, 'escape')) {
      if (this.mode !== 'new' || this.help) return this.reset()
      if (this.task.getText()) {
        if (now - this.escapeTime < 500) {
          this.cleared = this.task.getExpandedText()
          this.task.setText('')
          this.hint = '已清空 · Ctrl+Y 恢复'
        }
        else this.hint = '再按 Esc 清空输入'
        this.escapeTime = now
        return
      }
      return this.action(() => this.actions.open())
    }
    if (matchesKey(key, 'ctrl+c')) {
      if (last && !last.id && last.until > now) return this.actions.exit()
      this.confirm = { until: now + 1600 }
      this.hint = '再按 Ctrl+C 退出终端并停止运行中的任务'
      return
    }
    if (this.mode === 'reply' && row?.pending?.active) return row.pending.active.handleInput(key)
    if (!this.field && pressed(key, 'chat:imagePaste')) {
      const input = this.input
      return this.action(async () => input.insertImage(await readImage()))
    }
    if (!this.field && matchesKey(key, 'ctrl+f')) return this.edit('search')
    const up = matchesKey(key, 'up') || matchesKey(key, 'ctrl+p')
    const down = matchesKey(key, 'down') || matchesKey(key, 'ctrl+n')
    if (up || down || matchesKey(key, 'tab')) {
      const choices = this.suggestions()
      if (choices.length) {
        if (!up && !down) return this.choose(choices[this.choice], false)
        this.choice = (this.choice + (up ? -1 : 1) + choices.length) % choices.length
        return
      }
    }
    if (this.field) {
      if (matchesKey(key, 'enter')) return this.send()
      if (this.mode === 'search' && (up || down)) return this.move(up ? -1 : 1)
      this.field.handleInput(key)
      if (this.mode === 'search') this.order(this.actions.rows())
      return
    }
    const cursor = this.input.getCursor()
    if (submits(key) && this.input.getLines()[cursor.line]![cursor.col - 1] !== '\\') return this.send()
    if (!this.input.getText()) {
      if (this.cleared && this.mode === 'new' && matchesKey(key, 'ctrl+y')) {
        this.task.setText(this.cleared)
        this.cleared = ''
        return
      }
      if (key === '?') {
        this.help = !this.help
        return
      }
      if (key === ' ' && row) {
        this.mode = this.mode === 'reply' ? 'new' : 'reply'
        this.help = false
        return
      }
      if (up || down) return this.move(up ? -1 : 1)
      if (matchesKey(key, 'alt+up') || matchesKey(key, 'alt+down')) return this.move(matchesKey(key, 'alt+up') ? -1 : 1, true)
      if (matchesKey(key, 'ctrl+r') && row) return this.edit('rename')
      if (matchesKey(key, 'ctrl+s')) {
        const settings = this.display.global.get()
        return this.action(() => this.display.global.set({ ...settings, groupAgentsByProject: !settings.groupAgentsByProject }))
      }
      if (row && matchesKey(key, 'ctrl+t')) {
        const entries = this.projects.table('agents')
        const entry = entries.get(row.id)
        return this.action(() => entries.put(row.id, { ...entry, pinned: !entry?.pinned }))
      }
      if (row && matchesKey(key, 'ctrl+x')) {
        if (row.status === '运行中' || row.pending) {
          this.action(async () => {
            await this.actions.stop(row.id)
            this.selected = row.id
            this.hint = '已请求停止 · 再按 Ctrl+X 从列表移除'
          })
        } else if (last?.id === row.id && last.until > now) {
          return this.action(async () => {
            await this.actions.remove(row.id)
            this.replies.delete(row.id)
            this.reset()
          })
        } else this.hint = '再按 Ctrl+X 从列表移除 · 历史仍可从 /resume 恢复'
        this.confirm = { id: row.id, until: now + 2200 }
        return
      }
      if (/^\x1b[1-9]$/u.test(key)) {
        const item = this.visible[Number(key[1]) - 1]
        if (item) this.action(() => this.actions.open(item.id))
        return
      }
    }
    this.choice = 0
    this.help = false
    this.input.handleInput(key)
  }

  handleMouse(event: TuiMouseEvent) {
    if (this.pending) return { handled: true }
    if (event.type === 'wheel') {
      this.move((event.wheelDelta ?? 0) > 0 ? 1 : -1)
      return { handled: true, render: true }
    }
    const id = this.hits.get(event.y)
    if (event.type === 'click' && event.button === 'left') {
      if (id) {
        this.selected = id
        this.action(() => this.actions.open(id))
        return { handled: true, render: true }
      }
      const index = event.y - this.choiceTop
      const choice = index >= this.choiceStart && event.y < this.inputTop ? this.suggestions()[index] : undefined
      if (choice) {
        this.choose(choice, false)
        return { handled: true, render: true }
      }
    }
    if (event.y < this.inputTop) return
    const local = { ...event, y: event.y - this.inputTop }
    if (this.mode === 'reply' && this.row?.pending?.active) return this.row.pending.active.handleMouse(local)
    if (this.field) return this.field.handleMouse(local)
    return this.input.handleMouse({ ...local, x: event.x - 2, width: event.width - 2 })
  }

  private bottom(width: number, height: number): string[] {
    const row = this.row
    const reply = this.mode === 'reply' && row
    const rule = line('─'.repeat(width))
    if (reply && row.pending?.active) {
      const request = row.pending.active.render(width, Math.max(5, height - 4))
      this.inputTop = height - request.length
      return request
    }
    const input = this.input
    const text = input.getText()
    const lead: string[] = []
    if (reply) {
      const snippet = wrap(plain(row.detail || '发送消息开始对话'), width - 6).slice(0, Math.min(4, Math.floor(height / 5)))
      lead.push(...snippet.map(s => muted('│ ') + s))
    }
    let hint = this.field ? (this.mode === 'search' ? 'Enter 打开 · Esc 清除搜索' : 'Enter 保存 · Esc 取消')
      : text ? (reply ? 'Enter 发送 · Esc 收起' : 'Enter 新建会话 · Ctrl+J 换行 · Esc 连按两次清空')
        : (row ? 'Enter 打开 · 空格' + (reply ? '收起' : '回复') + ' · Ctrl+X ' + (row.pending || row.status === '运行中' ? '停止' : '移除') + ' · ' : '') + '? 快捷键'
    if (this.help) {
      hint = row ? 'Ctrl+F 搜索 · Ctrl+R 改名 · Ctrl+T 置顶 · Ctrl+S 切换分组\n⌥↑/↓ 切换分组 · ⌥1–9 打开 · Ctrl+J 换行 · @ 选择目录\nCtrl+X 停止或移除 · Esc 返回对话 · ? 收起'
        : 'Ctrl+F 搜索 · Ctrl+J 换行 · @ 选择目录 · Ctrl+S 切换分组\nEsc 返回对话 · ? 收起'
    }
    const footer = wrap(this.hint || hint, width - 4).slice(0, Math.max(1, Math.floor(height / 4))).map(s => muted('  ' + s))
    const rows = this.field ? this.field.render(width) : input.render(Math.max(1, width - 2)).slice(1, -1)
    if (!this.field && !text) rows[0] = CURSOR_MARKER + muted(reply ? '回复 ' + row.label : '输入任务，新建会话')
    const box = this.field ? rows : rows.map((s, i) => (i ? '  ' : '❯ ') + s.replaceAll(imagePrefix, ''))
    const tail = [rule, ...box, rule, ...footer]
    this.inputTop = height - tail.length + (this.field ? 1 : 0)
    const choices = this.suggestions()
    if (choices.length) {
      this.choice = Math.min(this.choice, choices.length - 1)
      const size = Math.max(1, Math.min(10, height - tail.length - 3))
      const start = Math.max(0, Math.min(this.choice - Math.floor(size / 2), choices.length - size))
      choices.slice(start, start + size).forEach((item, i) => {
        const active = start + i === this.choice
        const label = (active ? '❯ ' : '  ') + pad(item.label, Math.min(26, Math.floor(width / 3)))
        lead.push('  ' + (active ? selected(label) : label) + ' ' + muted(plain(item.description ?? '')))
      })
      this.choiceTop = this.inputTop - lead.length - start
      this.choiceStart = start
    }
    return [...lead, ...tail].slice(-Math.max(2, height - 2))
  }

  private order(rows: SessionRow[]): void {
    const paths = new Set([this.heading.cwd, ...rows.map(row => row.cwd)])
    this.directories.clear()
    for (const path of paths) {
      const short = basename(path)
      const label = short && !this.directories.has('@' + short) ? short : path
      this.directories.set('@' + (/\s/u.test(label) ? JSON.stringify(label) : label), path)
    }
    const byProject = this.display.global.get().groupAgentsByProject
    const names: string[] = ['置顶', ...(byProject ? new Set(rows.map(r => r.cwd)) : groups)]
    const filter = this.mode === 'search' ? this.field!.getValue() : ''
    const matches = filter ? fuzzyFilter(rows, filter, row => row.label + ' ' + row.cwd + ' ' + row.detail) : rows
    this.visible = names.flatMap(name => matches.filter(r => this.groupKey(r) === name))
    if (!this.row) this.selected = this.visible[0]?.id
  }

  render(width: number, height: number): string[] {
    const rows = this.actions.rows()
    this.order(rows)
    const counts = groups.map(k => rows.filter(r => group(r) === k).length)
    const stats = counts.map((n, i) => n ? n + ' ' + groups[i] : '').filter(Boolean).join(' · ')
    const top = height >= 20 && width >= 56 ?
      header(width, this.heading.version, this.heading.model, 'Agents', this.heading.cwd).slice(0, -2) : []
    top.push(muted('  ' + (stats || 'Agents · 暂无会话')))
    const byProject = this.display.global.get().groupAgentsByProject
    const filter = this.mode === 'search' ? this.field!.getValue() : ''
    const bottom = this.bottom(width, height)
    const available = Math.max(1, height - top.length - bottom.length)
    const list: string[] = []
    const positions = new Map<number, SessionId>()
    let target = 0
    let lastGroup = ''
    for (const row of this.visible) {
      const name = this.groupKey(row)
      if (name !== lastGroup) {
        if (available >= 7) list.push('')
        if (available >= 3) list.push(bold('  ' + plain(name)))
        lastGroup = name
      }
      const active = this.selected === row.id && (!this.task.getText() || this.mode !== 'new')
      if (active) target = list.length
      positions.set(list.length, row.id)
      const duration = row.started ? elapsedLabel((row.pending || row.status === '运行中' ? Date.now() : row.updated) - row.started) : ''
      const labelWidth = Math.max(8, Math.min(28, Math.floor(width * 0.32)))
      const title = pad(row.label + (row.id === this.current ? ' · 当前' : ''), labelWidth)
      const description = ((byProject || group(row) === '已结束' && row.status !== '已完成') ? row.status + ' · ' : '')
        + (row.detail || (row.status === '等待输入' ? '发送消息开始对话' : basename(row.cwd)))
      const rest = pad(description, width - labelWidth - visibleWidth(duration) - 7)
      list.push((active ? accent('❯ ') : '  ') + icon(row) + ' ' + (active ? selected(bold(title)) : title) + muted('  ' + rest + ' ' + duration))
    }
    if (filter && !this.visible.length) list.push(muted('  找不到匹配的会话'))
    if (!rows.length && !filter && available >= 9) {
      list.push('', bold('  需要输入'), muted('  等待你审批或回答问题的会话'), '',
        bold('  工作中'), muted('  在此终端并行处理任务的会话'), '',
        bold('  已结束'), muted('  查看回复、失败原因或继续之前的对话'))
    }
    const start = Math.max(0, Math.min(target - Math.floor(available / 2), list.length - available))
    const body = list.slice(start, start + available)
    this.hits.clear()
    positions.forEach((id, line) => {
      if (line >= start && line < start + available) this.hits.set(top.length + line - start, id)
    })
    const gap = Array<string>(Math.max(0, height - top.length - body.length - bottom.length)).fill('')
    return [...top, ...body, ...gap, ...bottom].slice(-height).map(s => fit(s, width))
  }
}
