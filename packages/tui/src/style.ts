import { homedir } from 'node:os'
import { stripVTControlCharacters } from 'node:util'
import { label as keyLabel } from './keybindings.ts'
import {
  Markdown, truncateToWidth, visibleWidth, wrapTextWithAnsi,
  type EditorTheme, type MarkdownTheme,
} from '@earendil-works/pi-tui'

const styled = (code: string, reset = '39') => (text: string) =>
  process.env.NO_COLOR ? text : '\x1b[' + code + 'm' + text + '\x1b[' + reset + 'm'

export const themes = ['auto', 'dark', 'light', 'dark-daltonized', 'light-daltonized', 'dark-ansi', 'light-ansi'] as const
export type Theme = typeof themes[number]
export const barColors = ['red', 'blue', 'green', 'yellow', 'purple', 'orange', 'pink', 'cyan', 'default'] as const
export type BarColor = typeof barColors[number]
const barCodes = ['31', '34', '32', '33', '35', '38;2;224;133;57', '38;2;233;97;157', '36']
export function barColor(color: BarColor) {
  if (color === 'default') return line
  if (color === 'blue') return brand
  return styled(barCodes[barColors.indexOf(color)]!)
}

let light = false
let ansi = false
let colorblind = false
let syntax = true
export let styleRevision = 0

export function selectTheme(theme: Theme, system: 'dark' | 'light', highlightCode: boolean): void {
  light = theme === 'auto' ? system === 'light' : theme.startsWith('light')
  ansi = theme.endsWith('-ansi')
  colorblind = theme.endsWith('-daltonized')
  syntax = highlightCode
  styleRevision++
}

const themed = (dark: string, day: string, basic: string, reset = '39') => {
  const styles = [styled(dark, reset), styled(day, reset), styled(basic, reset)]
  return (text: string) => styles[ansi ? 2 : light ? 1 : 0]!(text)
}
export const bold = styled('1', '22')
export const highlight = styled('7', '27')
export const muted = themed('38;2;153;153;153', '38;2;92;92;97', '90')
export const brighten = (row: string) => row.replaceAll(muted('').split('\x1b[39m')[0]!, '')
export const line = themed('38;2;136;136;136', '38;2;116;116;120', '90')
// DSH 深色主题的 deepseek-450、400 和 300。
const mainBlue = [86, 134, 254]
const lightBlue = [122, 170, 255]
export const brand = themed('38;2;' + mainBlue.join(';'), '38;2;38;90;213', '34')
export const accent = themed('38;2;' + lightBlue.join(';'), '38;2;32;86;201', '94')
export const selected = themed('38;2;183;200;254', '38;2;20;66;170', '96')
export const white = themed('38;2;255;255;255', '38;2;26;26;30', '39')
const green = themed('38;2;78;186;101', '38;2;20;119;61', '32')
const red = themed('38;2;255;107;128', '38;2;187;32;63', '31')
const orange = themed('38;2;255;187;106', '38;2;154;82;0', '33')
const insertion = themed('48;2;23;64;32', '48;2;205;244;212', '42', '49')
const deletion = themed('48;2;77;32;34', '48;2;255;215;219', '41', '49')
const blueRow = themed('48;2;24;57;89', '48;2;202;229;255', '44', '49')
const amberRow = themed('48;2;91;55;26', '48;2;255;229;196', '43', '49')
export const good = (text: string) => (colorblind ? accent : green)(text)
export const bad = (text: string) => (colorblind ? orange : red)(text)
export const plus = (text: string) => (colorblind ? blueRow : insertion)(text)
export const minus = (text: string) => (colorblind ? amberRow : deletion)(text)
export const prompt = themed('48;2;55;55;55', '48;2;230;232;237', '49', '49')
export const expandedBackground = themed('48;2;70;70;70', '48;2;214;220;233', '49', '49')

export function pulseBlue(intensity: number) {
  if (ansi || light) return accent
  const color = mainBlue.map((channel, i) => Math.round(channel + intensity * (lightBlue[i]! - channel)))
  return styled('38;2;' + color.join(';'))
}

export const editorTheme: EditorTheme = {
  borderColor: line,
  selectList: { selectedPrefix: accent, selectedText: accent, description: muted, scrollInfo: muted, noMatch: muted },
}

const theme: MarkdownTheme = {
  heading: bold, code: accent, codeBlock: text => text, codeBlockBorder: () => '', codeBlockIndent: '',
  link: accent, linkUrl: muted, hr: line, quote: muted, quoteBorder: accent, listBullet: accent,
  bold, italic: styled('3', '23'), strikethrough: styled('9', '29'), underline: styled('4', '24'),
}

export function plain(text: string): string {
  return stripVTControlCharacters(text).replace(/\r\n?/gu, '\n').replaceAll('\t', '  ')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/gu, '')
}

export function fit(text: string, width: number): string {
  return truncateToWidth(text.replaceAll('\n', ' '), Math.max(1, width), '…')
}

export function pad(text: string, width: number): string {
  const value = fit(text, width)
  return value + ' '.repeat(Math.max(0, width - visibleWidth(value)))
}

export function wrap(text: string, width: number): string[] {
  return wrapTextWithAnsi(text, Math.max(1, width))
}

async function colorCode(code: string, language: string, day: boolean) {
  const { bundledLanguages, codeToTokens } = await import('shiki')
  const bundled = (name: string): name is keyof typeof bundledLanguages => Object.hasOwn(bundledLanguages, name)
  if (!bundled(language)) return
  const { tokens } = await codeToTokens(code, { lang: language, theme: day ? 'github-light' : 'monokai' })
  return tokens.map(row => row.map(token => {
    if (!token.color) return token.content
    const rgb = parseInt(token.color.slice(1, 7), 16)
    return styled('38;2;' + (rgb >> 16) + ';' + ((rgb >> 8) & 255) + ';' + (rgb & 255))(token.content)
  }).join(''))
}

export function markdown(text = '', changed?: () => void) {
  const colors = new Map<string, string[]>()
  const used = new Set<string>()
  let revision = styleRevision
  const view = new Markdown(plain(text), 0, 0, {
    ...theme,
    highlightCode(code, language) {
      if (!changed || !language || !syntax || ansi || process.env.NO_COLOR) return code.split('\n')
      const name = language.split(/\s/u, 1)[0]!.toLowerCase()
      const key = name + '\0' + code
      used.add(key)
      const cached = colors.get(key)
      if (cached) return cached
      const rows = code.split('\n')
      colors.set(key, rows)
      const requested = revision
      void colorCode(code, name, light).then(lines => {
        if (!lines || requested !== revision || colors.get(key) !== rows) return
        colors.set(key, lines)
        view.invalidate()
        changed()
      }).catch((error: unknown) => console.warn('代码高亮失败 · ' + String(error)))
      return rows
    },
  })
  return {
    render(width: number, source = text) {
      const updated = source !== text
      if (updated) {
        text = source
        view.setText(plain(source))
        used.clear()
      }
      if (revision !== styleRevision) {
        colors.clear()
        revision = styleRevision
        view.invalidate()
      }
      const rows = view.render(width)
      // 流式代码块每次增长都会产生新的高亮请求，释放已被替代的片段。
      if (updated) for (const key of colors.keys()) if (!used.has(key)) colors.delete(key)
      return rows
    },
  }
}

function shortPath(path: string, width: number): string {
  const home = homedir()
  const text = plain(path === home ? '~' : path.startsWith(home + '/') ? '~' + path.slice(home.length) : path)
  if (visibleWidth(text) <= width) return text
  const parts = text.split('/')
  const prefix = parts.shift() + '/…/'
  let tail = parts.pop() ?? text
  while (parts.length) {
    const longer = parts.pop() + '/' + tail
    if (visibleWidth(prefix + longer) > width) break
    tail = longer
  }
  return fit(prefix + tail, width)
}

// 模型菜单和命令共用短名。DSH 的模型选择与会话记录仍使用 Router 目录中的 ID。
export function modelTag(model: { provider: string } & ({ model: string } | { id: string })): string {
  const id = 'model' in model ? model.model : model.id
  return model.provider === 'local-router' && id === 'cc/grok-4.7' ? 'grok4.7' : id
}

export function header(width: number, version: string, model: string, provider: string, cwd: string): string[] {
  const heading = bold(accent('DeepSeek Harness')) + muted(' v' + version)
  const logo = ['   ▖▗    ▗', ' ▟█████▙▛ ', ' ▝▀▀▀▀▀▘  ']
  const indent = width < 34 ? 1 : 11
  const room = Math.max(1, width - indent - 4)
  const combined = plain(model + ' · ' + provider)
  const info = visibleWidth(combined) <= room ? [combined] : [plain(model), plain(provider)]
  const labels = [heading, ...info.map(muted), muted(shortPath(cwd, room))]
  const rows = labels.map((label, i) => {
    const mark = logo[i - labels.length + logo.length]
    const left = mark && indent > 1 ? brand(mark) + ' ' : ' '.repeat(indent)
    return left + fit(label, i === 0 ? width - indent : room)
  })
  return ['', ...rows, '', '']
}

export function shortcutRows(width: number): string[] {
  const shortcuts = [
    ['! 运行 Shell 命令', '/ 查看命令', '@ 补全文件路径', '/btw 临时提问', keyLabel('history:search') + ' 搜索输入历史',
      '/background 会话视图', '/agents 管理子代理', '/tasks 后台任务'],
    ['Esc 连按两次清空或回退', keyLabel('chat:cycleMode') + ' 切换模式', keyLabel('chat:increaseEffort') + '/↓ 调整推理强度',
      keyLabel('app:toggleTranscript') + ' 查看详细记录', keyLabel('app:toggleTodos') + ' 切换任务列表', '\\ 加回车换行'],
    ['Ctrl+Shift+_ 撤销', keyLabel('app:suspend') + ' 挂起', keyLabel('chat:imagePaste') + ' 粘贴图片',
      keyLabel('chat:modelPicker') + ' 选择模型', keyLabel('chat:fastMode') + ' 切换 Fast mode', keyLabel('chat:stash') + ' 暂存或恢复草稿',
      keyLabel('chat:externalEditor') + ' 用 $EDITOR 编辑', '/keybindings 自定义快捷键'],
  ]
  const groups = width >= 58 ? shortcuts : [shortcuts.flat().slice(0, 9), shortcuts.flat().slice(9)]
  const column = Math.max(5, Math.floor((width - 2) / groups.length))
  const columns = groups.map(group => group.flatMap(label => {
    if (visibleWidth(label) <= column - 2) return [label]
    const space = label.indexOf(' ')
    return [label.slice(0, space), ...wrap(label.slice(space + 1), column - 2)]
  }))
  return Array.from({ length: Math.max(...columns.map(c => c.length)) }, (_, row) =>
    muted('  ' + columns.map(c => pad(c[row] ?? '', column)).join('').trimEnd()))
}
