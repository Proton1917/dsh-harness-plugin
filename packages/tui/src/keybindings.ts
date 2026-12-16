import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { getKeybindings, Key, KeybindingsManager, setKeybindings, TUI_KEYBINDINGS,
  type KeybindingsConfig, type KeyId } from '@earendil-works/pi-tui'
import { z } from 'zod'
import { editFile } from './terminal-actions.ts'

const shortcuts = {
  'app:toggleTranscript': 'ctrl+o', 'app:toggleTodos': 'ctrl+t', 'app:suspend': 'ctrl+z',
  'chat:clearScreen': 'ctrl+l', 'chat:cycleMode': 'shift+tab', 'chat:modelPicker': 'alt+p',
  'chat:fastMode': 'alt+o',
  'chat:agents': 'left',
  'chat:increaseEffort': 'shift+up', 'chat:decreaseEffort': 'shift+down',
  'chat:externalEditor': 'ctrl+g', 'chat:stash': 'ctrl+s', 'chat:imagePaste': 'ctrl+v',
  'history:search': 'ctrl+r', 'task:background': 'ctrl+b',
  'app:diffFileListUp': 'alt+up', 'app:diffFileListDown': 'alt+down',
} satisfies Record<string, KeyId>

type Action = keyof typeof shortcuts
type AppKeys = Record<Action, true>
declare module '@earendil-works/pi-tui/dist/keybindings.js' {
  interface Keybindings extends AppKeys {}
}

const definitions = {
  ...TUI_KEYBINDINGS,
  'tui.altScreen.pageUp': { defaultKeys: [] },
  'tui.altScreen.pageDown': { defaultKeys: [] },
  'tui.altScreen.halfPageUp': { defaultKeys: Key.pageUp },
  'tui.altScreen.halfPageDown': { defaultKeys: Key.pageDown },
  ...Object.fromEntries(Object.entries(shortcuts).map(([id, defaultKeys]) => [id, { defaultKeys }])),
}

const special = new Set<string>(Object.values(Key).filter(value => typeof value === 'string'))
const key = z.custom<KeyId>(value => {
  if (typeof value !== 'string') return false
  const base = value.replace(/^(?:(?:ctrl|shift|alt|super)\+)+/u, '')
  return /^[a-z0-9]$/u.test(base) || special.has(base)
}, '请使用终端按键名称，例如 ctrl+g')
const bindings = z.record(z.string().refine(name => Object.hasOwn(definitions, name), '快捷键名称无效'), z.union([key, key.array()]))

export function pressed(data: string, action: Action) {
  return getKeybindings().matches(data, action)
}

// 传统终端的 LF 同时匹配 Enter 和 Ctrl+J，按编辑器约定优先换行。
export function submits(data: string): boolean {
  const bindings = getKeybindings()
  return data !== '\n' && !bindings.matches(data, 'tui.input.newLine') && bindings.matches(data, 'tui.input.submit')
}

export function label(action: Action): string {
  const name = getKeybindings().getKeys(action)[0]
  return name?.replace(/^alt\+/u, '⌥').replace('shift+', 'Shift+').replace('ctrl+', 'Ctrl+')
    .replace('tab', 'Tab').replace('up', '↑').replace('down', '↓').replace('left', '←').replace('right', '→')
    .replace(/(?<=[+⌥])[a-z]$/u, last => last.toUpperCase()) ?? ''
}

export class Shortcuts {
  private readonly previous = getKeybindings()
  private readonly manager = new KeybindingsManager(definitions)

  constructor(private readonly file: string) {}

  async load(): Promise<void> {
    setKeybindings(this.manager)
    let raw: string
    try {
      raw = await readFile(this.file, 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return
      throw error
    }
    const values: KeybindingsConfig = bindings.parse(JSON.parse(raw))
    this.manager.setUserBindings(values)
  }

  async edit(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
    try {
      await writeFile(this.file, JSON.stringify(this.manager.getResolvedBindings(), null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
    }
    await editFile(this.file)
    await this.load()
  }

  dispose(): void {
    setKeybindings(this.previous)
  }
}
