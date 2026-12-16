import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { z } from 'zod'
import { matchesKey, visibleWidth, type TuiAltScreen } from '@earendil-works/pi-tui'
import type { Choice, Dialogs } from './dialog.ts'
import { accent, barColors, minus, muted, plus, themes, type BarColor, type Theme } from './style.ts'

const speeds = [0.25, 0.5, 0.75, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const
const editors = ['normal', 'vim'] as const
const timeFormats = ['auto', '12-hour', '24-hour', '24-hour-utc'] as const
const timeFormatNames = { auto: '自动', '12-hour': '12 小时制', '24-hour': '24 小时制', '24-hour-utc': '24 小时制（UTC）' }
const channels = ['auto', 'iterm2', 'terminal_bell', 'iterm2_with_bell', 'kitty', 'ghostty', 'notifications_disabled'] as const
const schema = z.object({
  editor: z.enum(editors).default('normal'),
  notifChannel: z.enum(channels).default('auto'),
  autoScroll: z.boolean().default(true),
  defaultToAgentsView: z.boolean().default(false),
  leftArrowOpensAgents: z.boolean().default(true),
  groupAgentsByProject: z.boolean().default(false),
  externalEditorContext: z.boolean().default(false),
  copy: z.boolean().default(true),
  skipCopyPicker: z.boolean().default(false),
  motion: z.boolean().default(true),
  duration: z.boolean().default(true),
  verbose: z.boolean().default(false),
  terminalProgress: z.boolean().default(true),
  timeFormat: z.enum(timeFormats).default('auto'),
  ignore: z.boolean().default(true),
  tips: z.boolean().default(true),
  syntax: z.boolean().default(true),
  speed: z.union([z.literal('auto'), z.literal(speeds)]).default('auto'),
  theme: z.enum(themes).default('auto'),
})
export type Preferences = z.infer<typeof schema>
export const display = defineDomain({
  name: 'tui_display', version: 1, layout: 'per-record',
  global: { schema, initial: schema.parse({}) },
  tables: { bar: domainTable<SessionId, BarColor>(z.enum(barColors)) },
})
export type DisplayStore = Domain<typeof display>

const themeNames = ['自动跟随终端', '深色', '浅色', '深色（色觉友好）', '浅色（色觉友好）', '深色（ANSI）', '浅色（ANSI）']

export async function chooseTheme(dialogs: Dialogs, prefs: Preferences, preview: (theme: Theme, syntax: boolean) => void) {
  const initial = themes.indexOf(prefs.theme)
  let showing = prefs.theme
  let syntax = prefs.syntax
  const choice = await dialogs.open({
    title: '主题', initial, items: themeNames.map((label, i) => ({ label, current: i === initial })),
    description: () => ['选择适合当前终端的文字和代码差异配色。'],
    extra: (index, width) => {
      const theme = themes[index]!
      if (theme !== showing) {
        showing = theme
        preview(theme, syntax)
      }
      const rule = muted('╌'.repeat(width))
      return ['', rule, minus('  − 删除行'), plus('  + 新增行'), rule, '语法高亮 · ' + (syntax ? '开启' : '关闭') + ' · Ctrl+T 切换']
    },
    action: key => {
      if (key !== '\x14') return false
      syntax = !syntax
      preview(showing, syntax)
      return true
    },
  })
  return choice ? { theme: themes[choice.index]!, syntax } : { theme: prefs.theme, syntax: prefs.syntax }
}

export async function scrollSpeed(dialogs: Dialogs, ui: TuiAltScreen, current: Preferences['speed']): Promise<Preferences['speed']> {
  let speed = current
  const value = () => speed === 'auto' ? 1 : speed
  const set = (next: Preferences['speed']) => {
    speed = next
    ui.setWheelScrollLines(speed)
  }
  const choice = await dialogs.open({
    title: '滚轮速度', items: [], confirmEmpty: true,
    adjust: (_, delta) => set(speeds[Math.max(0, Math.min(speeds.length - 1, speeds.indexOf(value()) + delta))]!),
    action: key => {
      if (key !== 'r') return false
      set('auto')
      return true
    },
    wheel: delta => ui.scrollBy(delta),
    description: width => {
      const space = Math.min(6, Math.floor(width / speeds.length))
      const labels = speeds.map(n => String(n).padEnd(space))
      const tick = labels.slice(0, speeds.indexOf(value())).join('').length
      const track = labels.join('').trimEnd()
      return ['', '每格滚动 ' + value() + ' 行' + (speed === 'auto' ? '（自动）' : ''),
        ...(visibleWidth(track) > width ? [] : [muted('─'.repeat(tick)) + accent('▲') + muted('─'.repeat(track.length - tick - 1)), track]),
        '', '滚动鼠标或触控板可预览速度。']
    },
    footer: () => '←/→ 调整 · r 恢复自动 · Enter 保存 · Esc 取消',
  })
  if (!choice) set(current)
  return speed
}

export type SettingsTab = 'status' | 'config' | 'usage' | 'stats'
type Setting = keyof Preferences | 'keybindings' | 'model' | 'effort' | 'permissions'
const channelNames = ['自动', 'iTerm2', '终端响铃', 'iTerm2 和响铃', 'Kitty', 'Ghostty', '关闭']
const options = [
  { key: 'tips', label: '快捷键提示', name: 'tips' },
  { key: 'motion', label: '减少动态效果', name: 'reduceMotion' },
  { key: 'verbose', label: '显示详细输出', name: 'verbose' },
  { key: 'terminalProgress', label: '终端进度条', name: 'terminalProgress' },
  { key: 'duration', label: '显示对话用时', name: 'turnDuration' },
  { key: 'timeFormat', label: '时间格式', name: 'timeFormat', values: timeFormats },
  { key: 'ignore', label: '文件选择遵循 .gitignore', name: 'gitignore' },
  { key: 'skipCopyPicker', label: '/copy 直接复制完整回复', name: 'copyFullResponse' },
  { key: 'copy', label: '选中后自动复制', name: 'copyOnSelect' },
  { key: 'autoScroll', label: '自动滚动', name: 'autoScroll' },
  { key: 'defaultToAgentsView', label: '启动时打开 Agents 视图', name: 'defaultToAgentsView' },
  { key: 'leftArrowOpensAgents', label: '空输入框按 ← 打开 Agents', name: 'leftArrowOpensAgents' },
  { key: 'theme', label: '主题', name: 'theme', values: themes },
  { key: 'notifChannel', label: '本地通知', name: 'notifChannel', values: channels },
  { key: 'editor', label: '编辑模式', name: 'editor', values: editors },
  { key: 'externalEditorContext', label: '在外部编辑器显示上一条回复', name: 'externalEditorContext' },
] as const
type Option = (typeof options)[number]

function valueText(prefs: Preferences, { key }: Option): string {
  if (key === 'theme') return themeNames[themes.indexOf(prefs.theme)]!
  if (key === 'timeFormat') return timeFormatNames[prefs.timeFormat]
  if (key === 'notifChannel') return channelNames[channels.indexOf(prefs.notifChannel)]!
  if (key === 'editor') return prefs.editor
  return (key === 'motion' ? !prefs.motion : prefs[key]) ? '开启' : '关闭'
}

export function configHelp(): string {
  return options.map(o => o.name + '=' + ('values' in o ? o.values.join('|') : 'true|false')).sort().join('\n')
}

export function configChoices(query: string): Choice[] {
  const word = query.split(/\s/u).at(-1)!.toLowerCase()
  const [key, value] = word.split('=')
  if (value === undefined) {
    return options.filter(o => o.name.toLowerCase().startsWith(word)).map(o => ({
      label: o.name + '=', description: 'values' in o ? o.values.join(' | ') : 'true | false',
    })).sort((a, b) => a.label.localeCompare(b.label))
  }
  const option = options.find(o => o.name.toLowerCase() === key)
  if (!option) return []
  const values = 'values' in option ? option.values : ['true', 'false']
  return values.filter(v => v.startsWith(value) && v !== value).map(v => ({
    label: v, value: option.name + '=' + v, description: option.label,
  }))
}

export function configure(prefs: Preferences, args: string) {
  const next = { ...prefs }
  const messages: string[] = []
  for (const pair of args.split(/\s+/u)) {
    const [key, value] = pair.toLowerCase().split('=')
    const option = options.find(o => o.name.toLowerCase() === key)
    if (!key || value === undefined || pair.indexOf('=') !== pair.lastIndexOf('=')) {
      messages.push('请按「键=值」填写 · ' + pair)
    } else if (!option) messages.push('找不到设置 ' + key + ' · /config 查看可选项')
    else {
      if ('values' in option) {
        const found = option.values.find(v => v === value)
        if (!found) {
          messages.push(option.label + ' 可选 ' + option.values.join('、'))
          continue
        }
        Object.assign(next, { [option.key]: found })
      } else {
        const enabled = ['true', 'on', '1', 'yes'].includes(value)
        if (!enabled && !['false', 'off', '0', 'no'].includes(value)) {
          messages.push(option.label + ' 请填写 true 或 false')
          continue
        }
        next[option.key] = option.key === 'motion' ? !enabled : enabled
      }
      messages.push(option.label + ' · ' + valueText(next, option))
    }
  }
  return { next, messages, changed: options.some(o => next[o.key] !== prefs[o.key]) }
}

function settingsItems(prefs: Preferences): (Choice & { value: Setting })[] {
  return [
    ...options.map(option => ({
      label: option.label, value: option.key, hint: option.name,
      get description() {
        const text = valueText(prefs, option)
        return option.key === 'theme' || option.key === 'timeFormat' ? text + ' ›' : 'values' in option ? '‹ ' + text + ' ›' : text
      },
    })),
    { label: '滚轮速度', value: 'speed', description: (prefs.speed === 'auto' ? '自动' : prefs.speed + ' 行') + ' ›' },
    { label: '自定义快捷键', value: 'keybindings', description: '$EDITOR ›' },
    { label: '模型', value: 'model', description: '/model ›' },
    { label: '推理强度', value: 'effort', description: '/effort ›' },
    { label: '访问权限', value: 'permissions', description: '/permissions ›' },
  ]
}

export async function settingsDialog(dialogs: Dialogs, start: SettingsTab, selection: { index: number; query: string } | undefined,
  prefs: Preferences, data: Record<Exclude<SettingsTab, 'config'>, () => string[]>, signal: AbortSignal) {
  const tabs = ['status', 'config', 'usage', 'stats'] as const
  const next = { ...prefs }
  const items = settingsItems(next)
  const noItems: Choice[] = []
  let tab = tabs.indexOf(start)
  const answer = await dialogs.open({
    title: '设置',
    tabBar: {
      labels: ['状态', '配置', '用量', '统计'],
      get index() { return tab },
      select(index) { tab = index },
    },
    ...(selection && { initial: selection.index, initialText: selection.query }),
    pageSize: items.length, searchFirst: 'select',
    get items() { return tab === 1 ? items : noItems },
    get search() { return tab === 1 ? '搜索设置' : undefined },
    action(key, i, searching) {
      const option = options[i]
      if (tab !== 1 || !option || option.key === 'theme' || option.key === 'timeFormat') return false
      const enter = matchesKey(key, 'enter') || key === ' '
      const previous = matchesKey(key, 'left')
      if (!enter && (searching || (!previous && !matchesKey(key, 'right')))) return false
      if ('values' in option) {
        const choices = option.values
        const position = choices.findIndex(v => v === next[option.key])
        Object.assign(next, { [option.key]: choices[(position + (previous ? -1 : 1) + choices.length) % choices.length] })
      } else {
        next[option.key] = !next[option.key]
      }
      return true
    },
    description: () => {
      const page = tabs[tab]!
      return page === 'config' ? [] : ['', ...data[page]()]
    },
    footer: (i, _, focus) => {
      if (tab !== 1) return '←/→ 切换 · Esc 关闭'
      if (focus === 'tabs') return '↓ 搜索设置 · ←/→ 切换 · Esc 关闭'
      if (focus === 'search') return '↓ 选择设置 · ↑ 返回页签 · Esc 清除搜索或关闭'
      const key = items[i]?.value
      const choice = options[i]
      const action = key === 'editor' || key === 'notifChannel' ? '←/→ 调整' :
        choice && !('values' in choice) ? '空格切换' : 'Enter 修改'
      return '↑/↓ 选择 · ' + action + ' · / 搜索 · Tab 切换页面 · Esc 关闭'
    },
  }, signal)
  if (answer && items[answer.index]!.value === 'timeFormat') {
    const choice = await dialogs.open({
      title: '时间格式', initial: timeFormats.indexOf(next.timeFormat),
      items: timeFormats.map(value => ({ label: timeFormatNames[value], current: value === next.timeFormat })),
    }, signal)
    if (choice) next.timeFormat = timeFormats[choice.index]!
  }
  const changes = options.filter(o => prefs[o.key] !== next[o.key]).map(o => o.label + ' · ' + valueText(next, o))
  return { next, changes, answer: answer && { index: answer.index, query: answer.query, setting: items[answer.index]!.value } }
}
