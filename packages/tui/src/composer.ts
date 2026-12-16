import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { CURSOR_MARKER, decodePrintableKey, fuzzyFilter, getKeybindings, matchesKey, visibleWidth, type TUI, type TuiMouseEvent } from '@earendil-works/pi-tui'
import { glob } from 'tinyglobby'
import type { StructuredPatch } from 'diff'
import { imagePrefix, promptText, readPrompt, type DraftImage, type Prompt } from './prompt.ts'
import { PromptEditor } from './prompt-editor.ts'
import { accent, barColor, brand, fit, muted, pad, plain, selected, shortcutRows, wrap, type BarColor } from './style.ts'
import type { Choice } from './dialog.ts'
import type { HistoryItem } from './session-menu.ts'
import { configChoices } from './preferences.ts'
import { Vim } from './vim.ts'
import { label as keyLabel, pressed, submits } from './keybindings.ts'
import { git, unavailable } from './git.ts'

interface Completion {
  kind: 'file' | 'directory' | 'command' | 'inline' | 'argument' | 'config'
  prefix: string
  items: Choice[]
  focus: number
}

function referencePath(prefix: string): string {
  return prefix.startsWith('@"') ? prefix.slice(2).replace(/\\(["\\])/gu, '$1') : prefix.slice(1)
}

async function projectFiles(cwd: string, ignore: boolean): Promise<Choice[]> {
  let paths: string[] | undefined
  if (ignore) {
    try {
      const stdout = await git(cwd, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.'])
      paths = stdout.split('\0').filter(Boolean)
    } catch (error) {
      if (!unavailable(error)) throw error
    }
  }
  paths ??= await glob('**/*', { cwd, dot: true, followSymbolicLinks: false, ignore: ['**/.git/**', '**/node_modules/**'] })
  const names = new Set<string>()
  for (const path of paths) {
    if (plain(path) !== path || path.includes('\n')) continue
    names.add(path)
    for (let end = path.indexOf('/'); end >= 0; end = path.indexOf('/', end + 1)) names.add(path.slice(0, end + 1))
  }
  return [...names].sort().map(label => ({ label }))
}

async function directoryEntries(cwd: string, prefix: string, directories: boolean): Promise<Choice[]> {
  const path = prefix.startsWith('~/') ? resolve(homedir(), prefix.slice(2)) : resolve(cwd, prefix)
  try {
    const entries = await readdir(path, { withFileTypes: true })
    const items = entries.filter(e => (!directories || e.isDirectory()) && e.name !== '.git'
      && plain(e.name) === e.name && !e.name.includes('\n'))
      .map(e => ({ label: prefix + e.name + (e.isDirectory() ? '/' : '') }))
    if (prefix && !directories) items.unshift({ label: prefix })
    return items
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return []
    throw error
  }
}

interface Draft {
  editor: PromptEditor<DraftImage>
  vim: Vim | undefined
  shell: boolean
  patches: Map<string, StructuredPatch>
}

type EditKind = 'typing' | 'backspace' | 'delete'

export interface ComposerActions {
  cwd(): string
  ignore(): boolean
  commands(query: string): Choice[]
  submit(input: Prompt, shell: boolean): Promise<void>
  recallQueued(): boolean
  runningTasks(): number
  tasks(): void
  arguments(command: string): Promise<Choice[]>
  rewind(): void
  edit(text: string): void
  image(): Promise<DraftImage>
  interrupt(): boolean
  exit(): void
  history(query: string): void
  cycle(): void
  effort(delta: number): void
  models(): void
}

interface Status {
  model: string
  remaining: string
  quota: { summary: string; extra: string } | undefined
  agentsHint?: string
  title?: string | undefined
  mode: string
  busy: boolean
  queued: boolean
  tips: boolean
  color: BarColor
  effort: string | undefined
}

export class Composer {
  private editor: PromptEditor<DraftImage>
  private vim: Vim | undefined
  private shortcuts = false
  private shell = false
  private suggestions: Completion | undefined
  private files: Promise<Choice[]> | undefined
  patches = new Map<string, StructuredPatch>()
  private waiting: string[] | undefined
  private stash: Draft | undefined
  private argumentHint = ''
  private hint: { text: string; position: 'above' | 'footer' } | undefined
  private hintTimer: NodeJS.Timeout | undefined
  private escapeTime = 0
  private exitTime = 0
  private exitKey: 'Ctrl+C' | 'Ctrl+D' = 'Ctrl+C'
  private exitTimer: NodeJS.Timeout | undefined
  private editGroup: { kind: EditKind; at: number } | undefined
  private readonly history: HistoryItem[] = []
  private historyAt = 0
  private beforeHistory: Draft | undefined
  private top = 0
  private readonly choiceRows: number[] = []

  constructor(private readonly ui: TUI, private readonly actions: ComposerActions) {
    this.editor = this.createEditor()
  }

  setVim(enabled: boolean): void {
    if (enabled === !!this.vim) return
    this.finishUndoGroup()
    this.vim = enabled ? new Vim(this.editor) : undefined
    for (const draft of [this.stash, this.beforeHistory]) {
      if (!draft) continue
      draft.editor.groupUndo(false)
      draft.vim = enabled ? new Vim(draft.editor) : undefined
    }
  }

  private createEditor(previous?: Vim): PromptEditor<DraftImage> {
    const editor = new PromptEditor<DraftImage>(this.ui)
    if (this.vim) this.vim = new Vim(editor, previous)
    editor.onChange = () => this.suggest()
    editor.onSubmit = async text => {
      if (this.vim) {
        editor.groupUndo(false)
        this.vim = new Vim(editor)
      }
      if (!text.trim()) return
      const shell = this.shell
      const input = readPrompt(shell ? '!' + text : text, editor.images)
      this.shell = false
      if (!input.parts) this.addHistory(input)
      if (editor.images.length) {
        // 清空这一条的剪切记录，防止下一条粘回旧的图片编号。
        this.editor = this.createEditor()
      }
      const stash = this.stash
      await this.actions.submit(input, shell)
      // 菜单可能填入新命令或切换会话，保留用户在此期间新建的草稿。
      if (stash && this.stash === stash && !this.editor.getText() && !this.shell && !this.patches.size) {
        this.toggleStash()
        this.ui.requestRender()
      }
    }
    return editor
  }

  dispose(): void {
    this.waiting = undefined
    if (this.hintTimer) clearTimeout(this.hintTimer)
    if (this.exitTimer) clearTimeout(this.exitTimer)
  }

  invalidate(): void {
    this.editor.invalidate()
  }

  refreshPaths(): void {
    this.files = undefined
  }

  changeDirectory(): void {
    this.refreshPaths()
    this.patches.clear()
    this.stash?.patches.clear()
    this.beforeHistory?.patches.clear()
  }

  resetHistory(entries: HistoryItem[]): void {
    this.refreshPaths()
    this.stash = undefined
    this.beforeHistory = undefined
    this.waiting = undefined
    this.patches.clear()
    this.editor = this.createEditor()
    this.history.length = 0
    for (const entry of entries) this.addHistory(entry, entry.time)
    this.setText('')
  }

  get entries(): readonly HistoryItem[] {
    return this.history
  }

  get empty(): boolean {
    return !this.editor.getText() && !this.shell && !this.waiting && !this.suggestions && !this.shortcuts
      && !this.patches.size && this.vim?.inserting !== false
  }

  addHistory(input: Prompt, time = Date.now()): void {
    const previous = this.history.at(-1)
    if (!input.parts && !previous?.parts && previous?.label === input.label) this.history.pop()
    this.history.push({ ...input, time })
    this.historyAt = this.history.length
  }

  private draft(): string {
    return (this.shell ? '!' : '') + this.editor.getExpandedText()
  }

  setText(value: string): void {
    this.finishUndoGroup()
    this.shell = !value.includes(imagePrefix) && value.startsWith('!')
    this.editor.setText(this.shell ? value.slice(1) : value)
    this.suggestions = undefined
    this.argumentHint = ''
    this.shortcuts = false
    this.historyAt = this.history.length
  }

  private async pasteImage(): Promise<void> {
    // 剪贴板读取期间按输入顺序处理后续按键，避免图片落进下一条草稿。
    const waiting: string[] = []
    this.waiting = waiting
    let failed = false
    try {
      const image = await this.actions.image()
      if (this.waiting !== waiting) return
      this.editor.insertImage(image)
    } catch (error) {
      if (this.waiting !== waiting) return
      failed = true
      this.flash(plain(error instanceof Error ? error.message : String(error)))
    }
    this.waiting = undefined
    for (const key of waiting) {
      if (!failed || !matchesKey(key, 'enter')) this.handleInput(key)
    }
    this.ui.requestRender()
  }

  setCommand(label: string): void {
    this.recall({ label: label + ' ' })
  }

  recall(input: Prompt): void {
    this.waiting = undefined
    this.finishUndoGroup()
    this.editor = this.createEditor()
    this.editor.images = input.parts?.filter(p => p.type === 'image') ?? []
    this.setText(input.parts ? promptText(input.parts, true) : input.label)
    this.suggest()
  }

  recover(input: Prompt, hint: string): void {
    if (!this.editor.getText() && !this.waiting) return this.recall(input)
    this.addHistory(input)
    this.flash(hint)
  }

  private browse(delta: number): void {
    const next = Math.max(0, Math.min(this.history.length, this.historyAt + delta))
    if (next === this.historyAt) return
    if (this.historyAt === this.history.length) this.beforeHistory = this.takeDraft()
    if (next === this.history.length) {
      this.restoreDraft(this.beforeHistory!)
      this.beforeHistory = undefined
    } else {
      this.recall(this.history[next]!)
      this.suggestions = undefined
    }
    this.historyAt = next
  }

  flash(text: string, ms = 1850, position: 'above' | 'footer' = 'footer'): void {
    clearTimeout(this.hintTimer)
    this.hint = { text, position }
    this.hintTimer = setTimeout(() => {
      this.hint = undefined
      this.ui.requestRender()
    }, ms)
    this.ui.requestRender()
  }

  private suggest(): void {
    this.suggestions = undefined
    this.argumentHint = ''
    if (this.shell || this.vim?.inserting === false) return
    const text = this.editor.getText()
    const cursor = this.editor.getCursor()
    const lines = this.editor.getLines()
    const line = lines[cursor.line]!
    const before = line.slice(0, cursor.col)
    const atEnd = cursor.line === lines.length - 1 && cursor.col === line.length
    if (lines.length === 1 && before.startsWith('/cd ')) {
      this.argumentHint = text === '/cd ' ? '<目录>' : ''
      return this.suggestFiles(before.slice(4), true)
    }
    const reference = before.match(/(?:^|\s)(@(?:"(?:\\.|[^"\\])*\\?|[^"\s@]*))$/u)?.[1]
    const slash = before.match(/(?:^|\s)(\/\S*)$/u)?.[1]
    if (slash && !reference) {
      const kind = atEnd && slash === text ? 'command' : 'inline'
      const query = slash.slice(1)
      const matches = fuzzyFilter(this.actions.commands(query), query, item => item.label.slice(1))
      if (matches.length) {
        const first = matches[0]!
        const prefix = first.label.startsWith(slash) || first.value === slash
        this.suggestions = { kind, prefix: slash, items: matches, focus: kind === 'command' && prefix ? 0 : -1 }
      }
      return
    }
    const command = atEnd && text.match(/^(\/[\w-]+) (.*)$/u)
    if (command) {
      const prefix = command[1]!
      const query = command[2]!
      if (!query) this.argumentHint = this.actions.commands(prefix.slice(1)).find(c => (c.value ?? c.label) === prefix)?.hint ?? ''
      if (prefix === '/config') {
        const items = configChoices(query)
        const word = query.split(/\s/u).at(-1)!
        if (items.length) this.suggestions = { kind: 'config', prefix: word, items, focus: -1 }
        return
      }
      if (['/mode', '/model', '/effort', '/permission', '/color'].includes(prefix)) {
        const menu: Completion = { kind: 'argument', prefix, items: [], focus: -1 }
        this.suggestions = menu
        void this.actions.arguments(prefix).then(items => {
          if (this.suggestions !== menu) return
          menu.items = fuzzyFilter(items, query, item => item.label + ' ' + (item.value ?? ''))
          if (!menu.items.length) this.suggestions = undefined
          this.ui.requestRender()
        }).catch((error: unknown) => {
          if (this.suggestions === menu) this.flash(plain(String(error)))
        })
        return
      }
    }
    if (reference) this.suggestFiles(reference, false)
  }

  private suggestFiles(prefix: string, directories: boolean) {
    const completion: Completion = { kind: directories ? 'directory' : 'file', prefix, items: [], focus: -1 }
    this.suggestions = completion
    const query = directories ? prefix : referencePath(prefix)
    const folder = query.slice(0, query.lastIndexOf('/') + 1)
    const cwd = this.actions.cwd()
    const targeted = directories || cwd === homedir() || cwd === dirname(cwd) || /^(?:~?\/|\.\.?\/)/u.test(query)
    const choices = targeted ? directoryEntries(cwd, folder, directories)
      : (this.files ??= projectFiles(cwd, this.actions.ignore()))
    void choices.then(items => {
      if (this.suggestions !== completion) return
      const candidates = folder ? items.filter(i => i.label.startsWith(folder)) : items
      completion.items = fuzzyFilter(candidates, query.slice(folder.length), item => item.label.slice(folder.length)).slice(0, 100)
      if (!completion.items.length) this.suggestions = undefined
      this.ui.requestRender()
    }).catch((error: unknown) => {
      this.files = undefined
      if (this.suggestions === completion) this.flash(plain(String(error)))
    })
  }

  private complete(menu: Completion, run: boolean): void {
    this.finishUndoGroup()
    const item = menu.items[Math.max(0, menu.focus)]!
    const label = item.value ?? item.label
    this.suggestions = undefined
    if (menu.kind === 'config') {
      this.editor.insertTextAtCursor(label, menu.prefix.length)
      if (run && !label.endsWith('=')) this.editor.handleInput('\r')
      return
    }
    if (menu.kind === 'file' || menu.kind === 'directory') {
      this.completePath(menu, label)
    } else if (menu.kind === 'inline') {
      const { line, col } = this.editor.getCursor()
      const suffix = this.editor.getLines()[line]!.slice(col)
      this.editor.insertTextAtCursor(item.label + (suffix ? '' : ' '), menu.prefix.length)
      this.suggestions = undefined
    } else {
      this.editor.setText(menu.kind === 'argument' ? menu.prefix + ' ' + label : label + (run ? '' : ' '))
      if (run) this.editor.handleInput('\r')
      else if (menu.kind === 'argument') this.suggestions = undefined
    }
  }

  private completePath(menu: Completion, label: string): void {
    const { line, col } = this.editor.getCursor()
    const lines = this.editor.getLines()
    const current = lines[line]!
    const left = current.slice(0, col - menu.prefix.length)
    const right = current.slice(col)
    const file = menu.kind === 'file'
    const quoted = menu.prefix.startsWith('@"')
    const tail = file ? right.match(quoted ? /^(?:\\.|[^"\\])*\\?"?/u : /^[^"\s@]*/u)![0] : right
    const suffix = right.slice(tail.length)
    const quote = file && (quoted || /[\s"@]/u.test(label))
    const descend = label.endsWith('/') && (!file || referencePath(menu.prefix) !== label)
    const value = (file ? '@' : '') + (quote ? JSON.stringify(label) : label)
    const inserted = value + (file && !descend && !suffix ? ' ' : '')
    lines[line] = left + inserted + suffix
    const offset = lines.slice(0, line).reduce((total, text) => total + text.length + 1, 0)
    // 光标留在引号内，目录后的提示词保留在引号外。
    this.editor.editAt(lines.join('\n'), offset + left.length + inserted.length - (descend && quote ? 1 : 0))
    if (descend && !this.suggestions) this.suggest()
    else if (!descend) this.suggestions = undefined
  }

  private takeDraft(): Draft {
    this.finishUndoGroup()
    // 保留整份编辑状态，光标、粘贴块和撤销历史随草稿恢复。
    const draft = { editor: this.editor, vim: this.vim, shell: this.shell, patches: this.patches }
    this.editor = this.createEditor(this.vim)
    this.patches = new Map()
    this.shell = false
    this.suggestions = undefined
    this.argumentHint = ''
    return draft
  }

  private restoreDraft(draft: Draft): void {
    this.editor = draft.editor
    this.vim = draft.vim
    this.shell = draft.shell
    this.patches = draft.patches
    this.suggest()
  }

  private toggleStash(): void {
    if (this.editor.getText() || this.shell || this.patches.size) {
      this.stash = this.takeDraft()
    } else if (this.stash) {
      this.restoreDraft(this.stash)
      this.stash = undefined
    }
    this.historyAt = this.history.length
  }

  private clearDraft(): void {
    this.patches.clear()
    this.vim?.cancel()
    this.editor.editAt('', 0)
    this.shortcuts = false
    this.historyAt = this.history.length
    this.beforeHistory = undefined
  }

  private confirmExit(key: typeof this.exitKey, now: number): boolean {
    if (key === this.exitKey && now < this.exitTime) {
      this.actions.exit()
      return true
    }
    this.exitKey = key
    this.exitTime = now + 1600
    clearTimeout(this.exitTimer)
    this.exitTimer = setTimeout(() => this.ui.requestRender(), this.exitTime - now)
    return false
  }

  private finishUndoGroup(): void {
    if (!this.editGroup) return
    this.editor.groupUndo(false)
    this.editGroup = undefined
  }

  private editKind(data: string): EditKind | undefined {
    if (this.vim?.inserting === false) return
    const bindings = getKeybindings()
    if (bindings.matches(data, 'tui.editor.deleteCharBackward')) return 'backspace'
    if (bindings.matches(data, 'tui.editor.deleteCharForward')) return 'delete'
    if (data.charCodeAt(0) >= 32 && data !== '\x7f' || decodePrintableKey(data) !== undefined) return 'typing'
  }

  handleInput(data: string): void {
    if (this.waiting && !matchesKey(data, 'ctrl+c')) {
      this.waiting.push(data)
      return
    }
    this.hint = undefined
    const text = this.editor.getText()
    const now = Date.now()
    const escape = matchesKey(data, 'escape')
    const editing = this.editKind(data)
    if (this.editGroup && (editing !== this.editGroup.kind || now - this.editGroup.at >= 1000)) this.finishUndoGroup()
    if (matchesKey(data, 'ctrl+c')) {
      this.waiting = undefined
      if (this.actions.interrupt()) return
      if (!this.confirmExit('Ctrl+C', now)) this.clearDraft()
      return
    }
    if (matchesKey(data, 'ctrl+d') && !text) {
      this.confirmExit('Ctrl+D', now)
      return
    }
    if (this.vim?.handle(data)) {
      this.suggestions = undefined
      this.argumentHint = ''
      if (text !== this.editor.getText()) {
        this.historyAt = this.history.length
        this.beforeHistory = undefined
      }
      return
    }
    if (data === '?' && !text && !this.shell) {
      this.shortcuts = !this.shortcuts
      return
    }
    if (this.shortcuts && escape) {
      this.shortcuts = false
      return
    }
    this.shortcuts = false
    const menu = this.suggestions
    if (menu && escape) {
      this.suggestions = undefined
      this.argumentHint = ''
      return
    }
    if (menu?.items.length) {
      const up = matchesKey(data, 'up') || matchesKey(data, 'ctrl+p')
      if (up || matchesKey(data, 'down') || matchesKey(data, 'ctrl+n')) {
        menu.focus = menu.focus < 0 ? (up ? menu.items.length - 1 : 0)
          : (menu.focus + (up ? -1 : 1) + menu.items.length) % menu.items.length
        return
      }
      if (matchesKey(data, 'tab') || (menu.focus >= 0 && submits(data))) return this.complete(menu, submits(data))
    }
    if (escape) {
      if (this.actions.interrupt()) return
      if (this.shell && !text) {
        this.shell = false
        this.escapeTime = 0
        return
      }
      if (this.vim) return this.vim.escape()
      if (now - this.escapeTime < 420) {
        this.escapeTime = 0
        if (text || this.shell || this.patches.size) this.clearDraft()
        else this.actions.rewind()
      } else {
        this.escapeTime = now
        if (text || this.shell || this.patches.size) this.flash('再按 Esc 清空输入', 420, 'above')
      }
      return
    }
    this.escapeTime = 0
    if (pressed(data, 'chat:externalEditor')) return this.actions.edit(this.draft())
    if (pressed(data, 'chat:imagePaste') && !this.shell) return void this.pasteImage()
    if (pressed(data, 'history:search')) return this.actions.history(this.draft().replaceAll(imagePrefix, ''))
    if (pressed(data, 'chat:modelPicker')) return this.actions.models()
    if (pressed(data, 'chat:cycleMode')) return this.actions.cycle()
    if (pressed(data, 'chat:increaseEffort')) return this.actions.effort(1)
    if (pressed(data, 'chat:decreaseEffort')) return this.actions.effort(-1)
    if (pressed(data, 'chat:stash')) return this.toggleStash()
    const cursor = this.editor.getCursor()
    const atStart = cursor.line === 0 && cursor.col === 0
    const paste = data.startsWith('\x1b[200~') && data.endsWith('\x1b[201~')
    if (atStart && !this.shell && !text.includes(imagePrefix) && (data === '!' || (paste && data.startsWith('\x1b[200~!')))) {
      this.shell = true
      this.suggest()
      if (!paste) return
      data = data.replace('\x1b[200~!', '\x1b[200~')
    }
    if (this.shell && atStart && matchesKey(data, 'backspace')) {
      this.shell = false
      this.suggest()
      return
    }
    const previous = matchesKey(data, 'ctrl+p')
    const next = matchesKey(data, 'ctrl+n')
    if (matchesKey(data, 'up') && !text && !this.shell && this.actions.recallQueued()) return
    if ((previous || matchesKey(data, 'up')) && this.history.length && this.editor.isOnFirstVisualLine()) return this.browse(-1)
    if ((next || matchesKey(data, 'down')) && this.historyAt < this.history.length && this.editor.isOnLastVisualLine()) return this.browse(1)
    if (matchesKey(data, 'down') && !text && !this.shell && this.actions.runningTasks()) return this.actions.tasks()
    if (editing) {
      if (!this.editGroup) this.editor.groupUndo(true)
      this.editGroup = { kind: editing, at: now }
    }
    if (previous) data = '\x1b[A'
    else if (next) data = '\x1b[B'
    else if (matchesKey(data, 'shift+left')) data = '\x1b[D'
    else if (matchesKey(data, 'shift+right')) data = '\x1b[C'
    else if (matchesKey(data, 'shift+home')) data = '\x1b[H'
    else if (matchesKey(data, 'shift+end')) data = '\x1b[F'
    else if (matchesKey(data, 'ctrl+shift+left') || matchesKey(data, 'alt+shift+left')) data = '\x1b[1;5D'
    else if (matchesKey(data, 'ctrl+shift+right') || matchesKey(data, 'alt+shift+right')) data = '\x1b[1;5C'
    else if (matchesKey(data, 'ctrl+shift+_')) data = '\x1f'
    this.editor.handleInput(data)
    const updated = this.editor.getText()
    if (text !== updated) {
      this.historyAt = this.history.length
      this.beforeHistory = undefined
    } else {
      const next = this.editor.getCursor()
      if (next.line !== cursor.line || next.col !== cursor.col) this.suggest()
    }
    if (paste && updated !== this.editor.getExpandedText()) this.flash('再次粘贴可展开')
    if (updated !== text && (matchesKey(data, 'ctrl+u') || matchesKey(data, 'ctrl+k') || matchesKey(data, 'ctrl+w'))) {
      this.flash('按 Ctrl+Y 粘回删去的文字', 1850, 'above')
    }
  }

  private choices(width: number): string[] {
    this.choiceRows.length = 0
    const menu = this.suggestions
    if (!menu || !menu.items.length) return []
    const limit = Math.max(1, Math.min(5, this.ui.terminal.rows - 8))
    const column = Math.min(26, Math.floor(width * 0.36))
    const descriptionWidth = width - column - 6
    const rows: string[] = []
    for (let i = Math.max(0, menu.focus - limit + 1); i < menu.items.length; i++) {
      const item = menu.items[i]!
      const active = i === menu.focus
      const label = (menu.kind === 'file' ? '+ ' : '') + plain(item.label)
      const desc = item.description && width > 43 ? (menu.kind === 'config'
        ? [fit(item.description, descriptionWidth)] : wrap(plain(item.description), descriptionWidth)) : []
      const count = Math.min(limit, Math.max(1, Math.min(2, desc.length)))
      if (i > menu.focus && rows.length + count > limit) break
      while (rows.length + count > limit) {
        const first = this.choiceRows[0]
        while (this.choiceRows[0] === first) {
          this.choiceRows.shift()
          rows.shift()
        }
      }
      for (let j = 0; j < count; j++) {
        const prefix = j === 0 && active ? '  ❯ ' : '    '
        const text = desc.length > count && j === count - 1 ? fit(desc.slice(j).join(' '), descriptionWidth) : desc[j]
        const row = prefix + (desc.length ? pad(j ? '' : label, column) + '  ' + text : label)
        rows.push(fit(active ? selected(row) : muted(row), width))
        this.choiceRows.push(i)
      }
    }
    return rows
  }

  render(width: number, state: Status): string[] {
    const rule = '─'.repeat(width)
    const border = this.shell ? brand : barColor(state.color)
    const content = this.editor.render(Math.max(1, width - 2)).slice(1, -1)
    this.vim?.highlightSelection(content)
    const empty = !this.editor.getText() && !this.shell
    if (empty && state.queued) {
      content[0] = CURSOR_MARKER + muted(fit('按 ↑ 编辑排队中的消息', width - 2))
    } else if (empty && state.tips && !this.history.length && !this.stash) {
      content[0] = CURSOR_MARKER + muted(fit('试试「解释这个项目的结构」', width - 2))
    }
    if (this.argumentHint && content.length === 1) {
      content[0] = fit(content[0]!.trimEnd() + muted(this.argumentHint), width - 2)
    }
    const top = this.choices(width)
    if (!top.length && (this.hint?.position === 'above' || (!this.shell && !state.busy))) {
      const notice = this.hint?.position === 'above' ? this.hint.text : this.stash ? '草稿已暂存 · ' + keyLabel('chat:stash') + ' 恢复' :
        state.tips && content.length > 1 && keyLabel('chat:externalEditor') ? '按 ' + keyLabel('chat:externalEditor') + ' 在外部编辑器中编辑' :
        width >= 50 && state.effort && !this.editor.getText() && !this.history.length ? '● ' + state.effort + ' · /effort' : ''
      if (notice) top.push(muted(' '.repeat(Math.max(0, width - visibleWidth(notice))) + fit(notice, width)))
    }
    const label = this.historyAt < this.history.length ? '─── 历史 ' + (this.historyAt + 1) + '/' + this.history.length + ' ' : ''
    const remaining = width - visibleWidth(label)
    const title = state.title && remaining >= 6 ? ' ' + fit(plain(state.title), remaining - 4) + ' ─' : ''
    top.push(border(fit(label, width) + '─'.repeat(Math.max(0, remaining - visibleWidth(title))) + title))
    this.top = top.length - 1
    const cycle = keyLabel('chat:cycleMode')
    const running = empty && this.historyAt === this.history.length ? this.actions.runningTasks() : 0
    const guide = running ? ' · ' + running + ' 个后台任务 · ↓ 管理' + (state.busy ? ' · Esc 中断' : '') :
      !empty ? '' : state.busy ? ' · Esc 中断' :
      (width >= 50 && cycle && state.tips ? ' · ' + cycle + ' 切换' : '') + (width >= 58 && state.tips && !this.suggestions ? ' · ? 快捷键' : '')
    const mode = this.vim?.mode
    const exiting = Date.now() < this.exitTime
    const quota = state.quota?.summary ?? ''
    const room = width - 2 - (quota ? visibleWidth(quota) + 3 : 0)
    const context = state.remaining ? ' | ' + state.remaining : ''
    const modelRoom = room - visibleWidth(context)
    const model = modelRoom >= 4 ? fit(state.model, modelRoom) + context
      : visibleWidth(state.remaining) <= room ? state.remaining : ''
    let status = '  ' + [model, quota].filter(Boolean).join(' · ')
    const extra = state.quota?.extra
    const hint = state.agentsHint && this.empty && state.tips ? state.agentsHint : ''
    for (const part of [extra, hint]) {
      if (part && visibleWidth(status + ' · ' + part) <= width) status += ' · ' + part
    }
    const footer = this.shortcuts && !exiting ? shortcutRows(width) : [
      muted(status),
      '  ' + (exiting ? accent('再按一次 ' + this.exitKey + ' 退出') : this.hint?.position === 'footer' ? accent(this.hint.text) : this.shell ? accent('! Shell 模式') :
        (mode ? accent('-- ' + mode + ' -- ') : '') + state.mode + muted(guide)),
    ]
    const prefix = this.shell ? brand('! ') : '❯ '
    return [...top, ...content.map((s, i) => (i ? '  ' : prefix) + s.replaceAll(imagePrefix, '')), border(rule), ...footer.map(s => fit(s, width))]
  }

  handleMouse(event: TuiMouseEvent) {
    if (this.waiting) return { handled: true }
    const index = this.choiceRows[event.y]
    if (this.suggestions && index !== undefined && (event.type === 'move' || event.type === 'wheel')) {
      const current = this.suggestions.focus
      const next = event.type === 'move' ? index : Math.max(0, Math.min(this.suggestions.items.length - 1,
        current + Math.sign(event.wheelDelta ?? 0)))
      this.suggestions.focus = next
      return { handled: true, render: current !== next }
    }
    if (this.suggestions && index !== undefined && event.type === 'click' && event.button === 'left') {
      this.suggestions.focus = index
      this.complete(this.suggestions, false)
      return { handled: true, render: true }
    }
    if (event.y < this.top || event.x < 2) return undefined
    const result = this.editor.handleMouse({ ...event, x: event.x - 2, y: event.y - this.top, width: event.width - 2 })
    if (result?.handled) {
      this.finishUndoGroup()
      this.suggest()
    }
    return result
  }
}
