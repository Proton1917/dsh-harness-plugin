import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { FileDiff, ReadResultView, ToolCallView, ToolDefinition, ToolResultView } from '@deepseek-ai/dsh-tools'
import type { TodoItem } from '@deepseek-ai/dsh-tool-todo'
import type {} from '@deepseek-ai/dsh-commands'
import { ScrollView, stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui'
import { structuredPatch, type StructuredPatchHunk } from 'diff'
import { Activity, compactCount, elapsedLabel, pendingDot } from './activity.ts'
import { messagePrompt, type Prompt } from './prompt.ts'
import type { Preferences } from './preferences.ts'
import type { ContextUsage, Receipt } from './session-menu.ts'
import { accent, bad, bold, brighten, expandedBackground, fit, good, markdown, minus, muted, pad, plain, plus, prompt, selected, styleRevision, white, wrap } from './style.ts'

type Detail = 'summary' | 'expanded' | 'full'
type Block = (width: number, detail: Detail) => string[]
const outputPreview = 4
const shellPreview = 3
const diffPreview = 12

function responseRows(rows: readonly string[]): string[] {
  // 隐藏代码围栏后，将圆点与第一行正文排在同一行。
  const start = rows.findIndex(row => row.trim())
  const end = rows.findLastIndex(row => row.trim())
  return rows.slice(start, end + 1).map((s, i) => (i ? '  ' : white('⏺ ')) + s)
}

// 按当前列宽保留各视图的排版。输入、滚动、状态动画都不重新折行和填充历史输出。
function cachedBlock(render: Block): Block {
  let columns = -1
  let revision = -1
  let cache: Partial<Record<Detail, string[]>> = {}
  return (width, detail) => {
    if (columns !== width || revision !== styleRevision) {
      revision = styleRevision
      columns = width
      cache = {}
    }
    const known = cache[detail]
    if (known) return known
    const rows = render(width, detail)
    if (detail === 'expanded') {
      for (let i = 0; i < rows.length; i++) rows[i] = expandedBackground(pad(rows[i]!, width))
    }
    cache[detail] = rows
    return rows
  }
}

type ToolActivity = 'read' | 'search' | 'command' | 'skill'
const activities = new Map<string, ToolActivity>([
  ['read', 'read'], ['read_image', 'read'], ['glob', 'search'], ['grep', 'search'],
  ['web_search', 'search'], ['web_fetch', 'search'], ['bash', 'command'], ['pwsh', 'command'], ['skill', 'skill'],
])

export interface TurnPoint {
  prompt: Prompt
  seq: SessionSeq
  at: SessionSeq | undefined
  paths: Set<string>
}

interface ToolCall {
  name: string
  started: number
  activity: ToolActivity | undefined
  position: number
  title: string
  args: unknown
  definition: ToolDefinition | undefined
  pending: ToolCallView | undefined
  render: Block
  numbered?: boolean
  result?: { output: string; failed: boolean; view: ToolResultView | undefined; code: string | undefined }
}

interface ToolGroup {
  position: number
  parts: (Block | ToolCall)[]
  thoughtMs: number
}

export function content(blocks: readonly ContentBlock[]): string {
  return blocks.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n')
}

function concise(text: string): string {
  return plain(text).replaceAll(process.cwd() + '/', '')
}

function payload(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch (error) {
    // 部分历史记录只保存了截断后的文本。
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

function questionItems(args: unknown) {
  return args && typeof args === 'object' && 'questions' in args && Array.isArray(args.questions) ? args.questions : []
}

function answerText(raw: string, args: unknown): string {
  const value = payload(raw)
  if (!value || typeof value !== 'object' || !('answers' in value) || !Array.isArray(value.answers)) return raw
  const questions = questionItems(args)
  return value.answers.map(answer => {
    const question = questions.find(q => q.id === answer?.id)
    const labels = Array.isArray(answer?.selected) ? answer.selected : []
    const reply = [...labels, answer?.custom].filter(Boolean).join('、')
    return question?.question ? '· ' + question.question + ' → ' + reply : reply
  }).join('\n') || raw
}

function replyLines(text: string, width: number, detailed: boolean): string[] {
  return formatReply(wrap(plain(text).trimEnd(), width - 5), width, detailed, outputPreview)
}

function formatReply(lines: string[], width: number, detailed: boolean, preview: number): string[] {
  const shown = detailed ? lines : lines.slice(0, preview)
  if (shown.length < lines.length) shown.push(fit('… 另有 ' + (lines.length - shown.length) + ' 行 · 点击展开', width - 5))
  return shown.map((value, i) => {
    const prefix = i === 0 ? '  ⎿  ' : '     '
    return detailed ? muted(prefix) + value : muted(prefix + value)
  })
}

export function patchCounts(hunks: StructuredPatchHunk[]) {
  let added = 0
  let removed = 0
  for (const hunk of hunks) {
    for (const row of hunk.lines) {
      if (row.startsWith('+')) added++
      if (row.startsWith('-')) removed++
    }
  }
  return { added, removed }
}

export function patchRows(hunks: StructuredPatchHunk[], width: number, numbered: boolean): string[] {
  const lines: string[] = []
  for (const hunk of hunks) {
    if (lines.length) lines.push(muted('…'))
    let oldLine = hunk.oldStart
    let newLine = hunk.newStart
    for (const line of hunk.lines) {
      if (line.startsWith('\\')) continue
      const mark = line[0]
      const number = mark === '-' ? oldLine : newLine
      if (mark !== '+') oldLine++
      if (mark !== '-') newLine++
      const paint = mark === '+' ? plus : mark === '-' ? minus : muted
      const gutter = numbered ? String(number).padStart(4) + ' ' : ''
      const parts = wrap(plain(line.slice(1)), width - 2 - gutter.length)
      for (const [index, part] of parts.entries()) {
        const prefix = index === 0 ? gutter : ' '.repeat(gutter.length)
        lines.push(paint(prefix + mark + ' ' + part))
      }
    }
  }
  return lines
}

function changes(files: FileDiff[], applied: boolean, width: number, numbered = false): string[] {
  return files.flatMap(file => {
    const before = file.oldText ?? ''
    const patch = structuredPatch(file.path, file.path, before, file.newText, '', '', {
      context: 3, maxEditLength: 3000,
    })
    if (!patch) return [muted('改动较多，请查看文件 ' + plain(file.path))]
    const { added, removed } = patchCounts(patch.hunks)
    const summary = (applied ? '' : '预览  ') + good('+' + added) + ' ' + bad('−' + removed) + '  ' + concise(file.path)
    return ['  ⎿  ' + summary, ...patchRows(patch.hunks, width - 5, numbered).map(row => '     ' + row)]
  })
}

function toolBlock(call: ToolCall, width: number, detail: Detail): string[] {
  const detailed = detail !== 'summary'
  const result = call.result
  const view = result?.view
  if (!detailed && call.name === 'ask_user_question' && result?.code === 'ASK_ABORTED') {
    const questions = questionItems(call.args).map(q => '· ' + q.question).join('\n')
    return [muted('⏺ 已取消回答'), ...replyLines(questions, width, false)]
  }
  if (!detailed && result?.code === 'SANDBOX_ESCALATION_REJECTED') {
    return [muted('⏺ 已拒绝执行'), ...replyLines('$ ' + concise(call.title), width, false)]
  }
  const answered = !detailed && call.name === 'ask_user_question' && result && !result.failed
  const title = fit(answered ? '已回答问题' : concise(view?.title ?? call.title), width - 2)
  const bullet = result ? result.failed ? bad('⏺') : good('⏺') : pendingDot(call.started)
  if (detailed && result && !result.failed && (view?.card === 'read' || view?.card === 'terminal' || call.activity === 'skill')) {
    const action = view?.card === 'read' ? 'Read' : call.activity === 'skill' ? 'Skill' : call.name === 'pwsh' ? 'PowerShell' : 'Bash'
    const target = view?.card === 'read' ? view.path : call.pending?.card === 'generic' && typeof call.pending.rawInput === 'string'
      ? call.pending.rawInput : call.title
    const parts = wrap('(' + plain(target) + ')', width - 2 - action.length)
    const rows = [bullet + ' ' + bold(action) + parts[0], ...parts.slice(1).map(s => ' '.repeat(action.length + 2) + s)]
    const output = view?.card === 'read' ? '读取了 ' + view.lines.length + ' 行' :
      view?.card === 'terminal' ? view.output ?? result.output : detail === 'full' ? result.output : '已加载技能'
    return [...rows, ...replyLines(output, width, true)]
  }
  const rows = [bullet + ' ' + bold(title)]
  if (view?.card === 'diff' && result && !result.failed) {
    const diff = changes(view.diffs, true, width, call.numbered)
    const visible = detailed ? diff : diff.slice(0, diffPreview)
    rows.push(...visible.map(s => fit(s, width)))
    if (visible.length < diff.length) rows.push(muted(fit('     … 另有 ' + (diff.length - visible.length) + ' 行 · 点击展开', width)))
  } else if (result) {
    const output = answered ? answerText(result.output, call.args) :
      result.view?.card === 'terminal' ? result.view.output ?? result.output : result.output
    if (output) rows.push(...replyLines(output, width, detailed))
  }
  return rows
}

function runningTool(call: ToolCall, width: number): string[] {
  const elapsed = Date.now() - call.started
  const time = !call.result && elapsed >= 2000 ? muted(' · ' + elapsedLabel(elapsed)) : ''
  const target = concise(call.title)
  const path = call.pending?.card === 'generic' ? call.pending.locations?.[0]?.path : undefined
  const title = call.pending?.card === 'terminal' ? call.pending.description || '执行命令' :
    call.activity === 'read' ? '正在读取文件' : call.activity === 'skill' ? '正在加载技能' : target
  const detail = call.pending?.card === 'terminal' ? '$ ' + target :
    call.activity === 'read' ? concise(path ?? target) : call.activity === 'skill' ? target.replace(/^Load skill /u, '') : ''
  const rows = [fit(pendingDot(call.started) + ' ' + plain(title) + time, width)]
  if (detail) rows.push(fit(muted('  ⎿  ' + detail), width))
  return rows
}

function groupedRows(group: ToolGroup, width: number, detail: Detail, live: boolean): string[] {
  if (detail !== 'summary') {
    const rows: string[] = []
    const blank = detail === 'expanded' ? expandedBackground(' '.repeat(width)) : ''
    for (const part of group.parts) {
      if (rows.length) rows.push(blank)
      const lines = typeof part === 'function' ? part(width, detail) : part.render(width, detail)
      for (const row of lines) rows.push(row)
    }
    return rows
  }
  const calls = group.parts.filter((p): p is ToolCall => typeof p !== 'function')
  const errors = calls.filter(c => c.result?.failed).flatMap(c => c.render(width, 'summary'))
  const active = calls.findLast(c => !c.result) ?? calls.at(-1)
  if (live && active && !active.result?.failed) return [...errors, ...runningTool(active, width)]
  const parts: string[] = []
  const successes = calls.filter(c => c.result && !c.result.failed)
  if (group.thoughtMs > 0) parts.push('思考 ' + bold(group.thoughtMs < 1000 ? '<1s' : elapsedLabel(group.thoughtMs)))
  for (const [kind, verb, unit] of [
    ['read', '读取', '个文件'], ['search', '检索', '次'], ['command', '运行', '条命令'], ['skill', '加载', '项技能'],
  ] as const) {
    const count = successes.filter(c => c.activity === kind).length
    if (count) parts.push(verb + ' ' + bold(String(count)) + ' ' + unit)
  }
  if (!calls.length && !parts.length && group.parts.length) parts.push('已思考')
  let summary = ''
  for (const part of parts) {
    const next = summary ? summary + '，' + part : part
    if (summary && visibleWidth(next) > width - 3) {
      errors.push(...wrap(muted('  ' + summary), width - 1))
      summary = part
    } else summary = next
  }
  if (summary) errors.push(...wrap(muted('  ' + summary), width - 1))
  return errors
}

export class TranscriptViewport extends ScrollView {
  reflowTop: number | undefined
  activeMatch: number | undefined

  override updateLayout(contentHeight: number, viewportHeight: number, requestRender: () => void): void {
    const match = this.activeMatch
    const resized = this.reflowTop !== undefined || viewportHeight !== this.viewportHeight
    super.updateLayout(contentHeight, viewportHeight, requestRender)
    // 新高度确定后再定位，避免旧视口的末行截断目标行号。
    if (resized && match !== undefined) this.scrollTo(match - Math.floor(viewportHeight / 3))
    else if (this.reflowTop !== undefined) this.scrollTo(this.reflowTop)
    this.reflowTop = undefined
    this.activeMatch = undefined
  }
}

export class Transcript {
  private readonly blocks: Block[] = []
  private readonly starts: number[] = []
  private lastWidth = 0
  private lastRows: string[] = []
  private readonly folds = new Map<number, { open: boolean; preview: number; shell?: boolean; breaks?: number[] }>()
  readonly commandBreaks = new Set<number>()
  private readonly targets: { start: number; end: number; position: number; labels?: string[] }[] = []
  private history: { width: number; detailed: boolean; revision: number; lines: string[] } | undefined
  private clock: Intl.DateTimeFormat | undefined
  private verboseOutput = false
  private utc = false
  private focus = false
  private readonly toolCards = new Set<number>()
  private hovered: number | undefined
  private group: ToolGroup | undefined
  private readonly tools = new Map<string, ToolCall>()
  private readonly sideCommands = new Set<string>()
  private readonly agentNames = new Map<SessionId, string>()
  private readonly pendingJobs = new Map<string, number>()
  readonly activity = new Activity()
  private liveText = ''
  private liveView: ReturnType<typeof markdown> | undefined
  private reasoning = ''
  private previousEnd: SessionSeq | undefined
  private firstPrompt = true
  private readonly files = new Map<string, ReadResultView>()
  readonly points: TurnPoint[] = []
  readonly diffs: FileDiff[] = []
  readonly responses: string[] = []
  todos: TodoItem[] = []
  usage = 0

  constructor(private readonly scope: () => Agent, private readonly registry: Context['tools'], private readonly redraw?: () => void) {}

  configure({ duration, timeFormat, verbose }: Preferences, focus: boolean): void {
    this.verboseOutput = verbose
    this.utc = timeFormat === '24-hour-utc'
    this.clock = duration ? new Intl.DateTimeFormat('zh-CN', {
      hour: '2-digit', minute: '2-digit',
      ...(timeFormat !== 'auto' && { hourCycle: timeFormat === '12-hour' ? 'h12' : 'h23' }),
      ...(this.utc && { timeZone: 'UTC' }),
    }) : undefined
    this.focus = focus
    this.history = undefined
  }

  private currentGroup(): ToolGroup {
    if (!this.group) {
      const group: ToolGroup = { parts: [], position: this.blocks.length, thoughtMs: 0 }
      this.group = group
      this.folds.set(group.position, { open: false, preview: 0 })
      this.blocks.push((width, detail) => groupedRows(group, width, detail, this.group === group && !this.liveText))
    }
    return this.group
  }

  private finishGroup(): void {
    this.group = undefined
  }

  pointer(type: 'move' | 'click', column: number, row: number): boolean {
    const hit = this.targets.findLast(item => item.start <= row && row < item.end)
    let position = hit?.position
    // 折叠时只响应文字范围，展开后整块底色都能点击。
    if (hit?.labels) {
      const text = plain(hit.labels[row - hit.start]!)
      if (column < text.length - text.trimStart().length || column >= visibleWidth(text.trimEnd())) position = undefined
    }
    if (type === 'move') return this.hover(hit?.labels ? position : undefined)
    if (position === undefined) return false
    this.hovered = undefined
    this.history = undefined
    const fold = this.folds.get(position)!
    fold.open = !fold.open
    return true
  }

  hover(position?: number): boolean {
    if (this.hovered === position) return false
    this.hovered = position
    this.history = undefined
    return true
  }

  collapseAll(): void {
    for (const fold of this.folds.values()) fold.open = false
    this.history = undefined
  }

  private add(render: Block): void {
    this.history = undefined
    this.blocks.push(cachedBlock(render))
  }

  note(text: string, error = false): void {
    const message = plain(text)
    this.add(width => wrap(message, width - 2).map((value, i) => (error ? bad : muted)((i ? '  ' : '∷ ') + value)))
  }

  diagnostic(text: string): void {
    const message = plain(text)
    this.add((width, detail) => detail === 'full' ? wrap(message, width).map(muted) : [])
  }

  receipt({ label, result, output, failed, jobId }: Receipt, pending = false): void {
    if (typeof result !== 'string') return this.context(label, result)
    if (pending && jobId) this.pendingJobs.set(jobId, this.blocks.length)
    if (!output) return this.command(label, result, failed)
    const body = jobId ? result + '\n' + output : failed ? output + '\n' + result : output
    this.command(label, body, failed)
  }

  settleJob(id: string, label: string, result: string, output: string, failed: boolean): void {
    const index = this.pendingJobs.get(id)
    if (index === undefined) return
    this.pendingJobs.delete(id)
    this.command(label, output ? result + '\n' + output : result, failed, index)
  }

  private command(command: string, result: string, failed = false, index = this.blocks.length): void {
    const shell = command.startsWith('!')
    const preview = shell ? shellPreview : outputPreview
    const fold = { open: false, preview: 0, shell, breaks: [] as number[] }
    this.folds.set(index, fold)
    const label = plain(shell ? command.slice(1) : command)
    const body = plain(result).trimEnd()
    this.history = undefined
    this.blocks[index] = cachedBlock((width, detail) => {
      // 保留原文换行的位置，行尾刚好填满终端时也能区分折行。
      let offset = 0
      if (detail === 'full') fold.breaks.length = 0
      function commandLines(text: string, columns: number) {
        if (detail !== 'full') return wrap(text, columns)
        return text.split('\n').flatMap(line => {
          const rows = wrap(line, columns)
          offset += rows.length
          fold.breaks.push(offset - 1)
          return rows
        })
      }
      const title = commandLines(label, width - 2).map((row, i) => (i ? '  ' : shell ? '! ' : '❯ ') + row)
      fold.preview = title.length + preview
      const output = formatReply(commandLines(body, width - 5), width, detail !== 'summary', preview)
      return title.concat(failed ? output.map(row => bad(plain(row))) : output)
    })
  }

  private context(command: string, { model, count, capacity, composition, tools, skills }: ContextUsage): void {
    const full = command.trim().endsWith(' all')
    const categories = [
      { label: '系统提示', count: composition?.systemTokens ?? 0, paint: accent },
      { label: '工具定义', count: composition?.toolsTokens ?? 0, paint: selected },
      { label: '对话与结果', count: composition?.messageTokens ?? 0, paint: good },
    ]
    const fraction = (value: number) => capacity ? ' (' + Number((value / capacity * 100).toFixed(1)) + '%)' : ''
    const list = [plain(model), compactCount(count) + (capacity ? '/' + compactCount(capacity) : '') + ' tokens' + fraction(count),
      '', muted('各项用量估算'), ...categories.map(c => c.paint('⛁ ') + c.label + '  ' + compactCount(c.count) + fraction(c.count))]
    if (capacity) list.push(muted('⛶ ') + '可用空间  ' + compactCount(Math.max(0, capacity - count)) + fraction(Math.max(0, capacity - count)))
    if (!full) this.folds.set(this.blocks.length, { open: false, preview: 0 })
    this.add((width, detail) => {
      const cols = capacity && width >= 68 ? width >= 91 ? 20 : 10 : 0
      const occupied = capacity ? Math.round(count * cols * list.length / capacity) : 0
      const total = categories.reduce((sum, c) => sum + c.count, 0)
      const cells: string[] = []
      let end = 0
      for (const category of categories) {
        end += category.count
        const limit = Math.min(cols * list.length, Math.round(occupied * end / Math.max(total, 1)))
        while (cells.length < limit) cells.push(category.paint('⛁ '))
      }
      const lines = ['❯ ' + plain(command), '  ⎿  ' + bold('上下文用量'), '']
      for (const [i, label] of list.entries()) {
        const grid = Array.from({ length: cols }, (_, j) => cells[i * cols + j] ?? muted('⛶ ')).join('')
        lines.push(fit('     ' + grid + (cols ? '  ' : '') + label, width))
      }
      lines.push('', '     ' + tools.length + ' 个工具 · ' + skills.length + ' 项技能')
      if (!full && detail === 'summary') lines.push(muted('     /context all 或点击展开'))
      else for (const group of [tools, skills]) {
        if (group.length) lines.push('', ...wrap(plain(group.join(' · ')), width - 5).map(row => '     ' + row))
      }
      return lines.map(row => fit(row, width))
    })
  }

  private user(input: Prompt, seq: SessionSeq): void {
    this.finishGroup()
    if (this.firstPrompt) {
      this.firstPrompt = false
      this.points.push({ prompt: input, seq, at: this.previousEnd, paths: new Set() })
    }
    this.add(width => wrap(plain(input.label), width - 2).map((s, i) =>
      (i ? '' : '\x1b]133;A\x07') + prompt((i ? '  ' : muted('❯ ')) + white(pad(s, width - 2)))))
  }

  private response(text: string): void {
    this.finishGroup()
    this.responses.push(text)
    const position = this.blocks.length
    const rendered = markdown(text, this.redraw && (() => {
      this.blocks[position] = cachedBlock(render)
      this.history = undefined
      this.redraw?.()
    }))
    const render: Block = width => responseRows(rendered.render(Math.max(1, width - 2)))
    this.add(render)
  }

  private clearStream(): void {
    this.liveText = this.reasoning = ''
    this.liveView = undefined
  }

  activityLine(width: number, effort: string | undefined): string {
    return this.activity.line(width, effort, this.tools.size ? 'tool' : this.liveText ? 'writing' : 'waiting')
  }

  stream(frame: AssistantStreamFrame): void {
    this.activity.stream(frame)
    if (frame.type === 'start') {
      this.clearStream()
    } else if (frame.type === 'chunk') {
      if (frame.chunk.type === 'text-delta') this.liveText += frame.chunk.text
      if (frame.chunk.type === 'reasoning-delta') this.reasoning += frame.chunk.text
    }
  }

  push(event: SessionEvent): void {
    this.history = undefined
    switch (event.type) {
      case 'turn/start':
        this.activity.start(event.time)
        this.firstPrompt = true
        break
      case 'approval/asked':
        this.activity.wait(event.time)
        break
      case 'approval/decided':
        this.activity.resume(event.time)
        break
      case 'todo/write':
        this.todos = event.data.todos
        break
      case 'subagent/catalog': {
        const data = event.data
        const label = ('name' in data && data.name) || data.label || data.childId
        this.agentNames.set(data.childId, plain(label))
        break
      }
      case 'user/message':
        if (event.surfaceOp === 'append' && event.data.source.kind === 'user') this.user(messagePrompt(event.data.content), event.seq)
        if (event.surfaceOp === 'append' && event.data.source.kind === 'agent-message') {
          const blocks = event.data.content
          const from = this.agentNames.get(event.data.source.senderSessionId)
          const label = (from ? '@' + from : '代理消息') + ' · ' + plain(content(blocks.slice(1, 2)))
          this.folds.set(this.blocks.length, { open: false, preview: 0 })
          this.add((width, detail) => detail === 'summary' ? [fit(muted('⑂ ' + label), width)]
            : wrap(muted('⑂ ' + plain(content(blocks))), width))
        }
        if (event.surfaceOp === 'append' && event.data.source.kind === 'subagent-settled') {
          const source = event.data.source
          const name = this.agentNames.get(source.senderSessionId)
          const body = plain(content(event.data.content.slice(2)))
          const title = source.stopReason === 'completed' ? good('已完成') :
            source.stopReason === 'aborted' ? muted('已中断') : source.stopReason ? bad('提前结束') : '通知'
          const label = '⑂ ' + (name ? '@' + name : '子代理') + ' ' + title
          this.folds.set(this.blocks.length, { open: false, preview: 0 })
          this.add((width, detail) => detail === 'summary' ? [fit(label + (body ? muted(' · ' + body) : ''), width)]
            : [label, ...replyLines(body || plain(source.summary), width, true)])
        }
        if (event.surfaceOp === 'append' && event.data.source.kind === 'tui-feedback') this.note(content(event.data.content))
        if (event.surfaceOp === 'append' && event.data.source.kind === 'tui-side-question') {
          const [question, answer] = event.data.content
          if (question?.type === 'text' && answer?.type === 'text') {
            this.command('/btw ' + question.text.replace(/^临时提问\n/u, ''), answer.text.replace(/^答复\n/u, ''))
          }
        }
        break
      case 'compaction/summary':
        this.folds.set(this.blocks.length, { open: false, preview: 0 })
        this.add((width, detail) => {
          const count = event.data.shadowedSeqs.length
          const tokens = compactCount(event.data.shadowedTokenCount)
          const label = fit(good('✻ 已压缩 ' + count + ' 条记录') + muted(' · 约 ' + tokens + ' tokens · 点击查看摘要'), width)
          return detail === 'summary' ? [label] : [label, ...replyLines(plain(content(event.data.summary)), width, true)]
        })
        if (event.data.sourceCommandId) this.sideCommands.add(event.data.sourceCommandId)
        break
      case 'assistant/message': {
        this.clearStream()
        if (event.surfaceOp !== 'append') break
        const usage = event.data.usage
        let duration = this.activity.commit(event.data)
        if (usage) this.usage = usage.totalTokens ?? usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0) + usage.outputTokens
        for (const block of event.data.message.content) {
          if (block.type === 'text' && block.text) this.response(block.text)
          if (block.type === 'reasoning' && block.text) {
            const group = this.currentGroup()
            group.parts.push(cachedBlock(width =>
              wrap(plain(block.text), width - 2).map((s, i) => (i ? '  ' : muted('∴ ')) + s)))
            group.thoughtMs += duration
            duration = 0
          }
        }
        break
      }
      case 'tool/call': {
        const { callId, name, arguments: raw } = event.data
        const args = payload(raw)
        const definition = this.registry.get(name, this.scope())
        const pending = args === undefined ? undefined : definition?.presentCall?.(args)
        const activity = activities.get(name)
        if (!activity) this.finishGroup()
        const call: ToolCall = {
          position: this.blocks.length, title: pending?.title ?? name, name, started: event.time,
          activity, args, definition, pending,
          render: (width, detail) => toolBlock(call, width, detail),
        }
        this.tools.set(callId, call)
        if (name === 'ask_user_question') this.activity.wait(event.time)
        if (activity) this.currentGroup().parts.push(call)
        else this.blocks.push(call.render)
        break
      }
      case 'tool/result': {
        if (event.surfaceOp !== 'append') break
        const { message, meta } = event.data
        const call = this.tools.get(message.toolCallId)
        if (!call) break
        if (call.name === 'ask_user_question') this.activity.resume(event.time)
        const view = message.isError || call.args === undefined ? undefined : call.definition?.presentResult?.(call.args, {
          content: [...message.content], isError: false, ...(meta === undefined ? {} : { meta }),
        })
        const failed = message.isError === true || (view?.card === 'terminal' && (view.signal !== undefined || (view.exitCode ?? 0) !== 0))
        call.result = { failed, view, output: content(message.content), code: event.data.error?.code }
        if (view?.card === 'read') this.files.set(view.path, view)
        if (view?.card === 'diff') {
          // 结果只带上下文片段。完整读过的文件与旧文本完全相同时才显示绝对行号。
          const file = view.diffs[0]
          const read = file && this.files.get(file.path)
          if (file && read && view.diffs.length === 1 && read.lines.length === read.totalLines) {
            call.numbered = read.lines.map(row => row.text).join('\n') === file.oldText?.replace(/\n$/u, '')
          }
          for (const diff of view.diffs) {
            this.files.delete(diff.path)
            this.points.at(-1)?.paths.add(concise(diff.path))
            this.diffs.push(diff)
          }
        }
        call.render = cachedBlock(call.render)
        if (!call.activity) {
          if (!failed && call.name !== 'ask_user_question') this.toolCards.add(call.position)
          const preview = view?.card === 'diff' ? diffPreview + 1 : call.name === 'ask_user_question' ? 0 : outputPreview + 1
          this.folds.set(call.position, { open: false, preview })
          this.blocks[call.position] = call.render
        }
        this.tools.delete(message.toolCallId)
        break
      }
      case 'command/run': {
        const { name, commandId, args } = event.data
        if (name === 'btw') this.sideCommands.add(commandId)
        else {
          const label = name === 'rewind' ? '/rewind' : '/' + name + plain(args ?? '')
          this.add(width => [fit('❯ ' + label, width)])
        }
        break
      }
      case 'command/done':
        if (this.sideCommands.delete(event.data.commandId)) break
        if (event.data.text) {
          this.folds.set(this.blocks.length, { open: false, preview: outputPreview })
          this.add((width, detail) => replyLines(event.data.text!, width, detail !== 'summary'))
        }
        break
      case 'turn/end': {
        this.finishGroup()
        this.previousEnd = event.seq
        this.clearStream()
        const reason = event.data.reason
        if (reason.kind === 'aborted' || reason.kind === 'interrupted') this.note('已中断 · 可以继续输入')
        else if (reason.kind === 'error') this.note(reason.error.message, true)
        else if (reason.kind === 'blocked') this.note('本轮已由策略停止')
        else {
          const duration = elapsedLabel(this.activity.elapsed(event.time))
          const completed = event.time
          this.blocks.push(() => this.clock ? [muted('✻ 用时 ' + duration + ' · ' + this.clock.format(completed)
            + (this.utc ? ' UTC' : '') + ' 完成')] : [])
        }
        break
      }
    }
  }

  preview(id: string | undefined, width: number): string[] {
    const call = id && this.tools.get(id)
    if (!call) return []
    if (call.pending?.card === 'diff') return changes(call.pending.diffs, false, width)
    return wrap(concise(call.title), width)
  }

  renderChanges(width: number): string[] {
    return changes(this.diffs, true, width)
  }

  // 按消息内的正文字符定位。缩放会改变缩进、行尾填充和折行处的空格。
  readingPosition(width: number, row: number): (() => number) | undefined {
    if (width === this.lastWidth || row < 0) return
    const block = this.starts.findLastIndex(start => start <= row)
    if (block < 0) return
    const length = (line: string) => stripTerminalSequences(line).replace(/\s/gu, '').length
    let offset = 0
    for (let i = this.starts[block]!; i < row; i++) offset += length(this.lastRows[i]!)
    return () => {
      const end = this.starts[block + 1] ?? this.lastRows.length
      let index = this.starts[block]!
      let remaining = offset
      while (remaining > 0 && index < end - 1) {
        remaining -= length(this.lastRows[index]!)
        if (remaining < 0) break
        index++
      }
      return index
    }
  }

  private historyLines(width: number, detailed: boolean): string[] {
    if (this.history?.width === width && this.history.detailed === detailed && this.history.revision === styleRevision) return this.history.lines
    const lines: string[] = []
    this.targets.length = 0
    this.commandBreaks.clear()
    this.starts.length = this.blocks.length
    const full = detailed || this.verboseOutput
    for (const [index, block] of this.blocks.entries()) {
      this.starts[index] = lines.length
      if (this.focus && !detailed && this.toolCards.has(index)) continue
      const item = this.folds.get(index)
      // 最新一条 Shell 命令直接展示结果，后续消息到达时再收起。
      const showFull = full || (item?.shell && index === this.blocks.length - 1)
      const fold = showFull ? undefined : item
      const rows = block(width, showFull ? 'full' : fold?.open ? 'expanded' : 'summary')
      if (detailed && item?.breaks) {
        for (const row of item.breaks) this.commandBreaks.add(lines.length + row)
      }
      if (!rows.length) continue
      if (fold?.open) {
        const start = Math.max(0, lines.length - 1)
        const blank = expandedBackground(' '.repeat(width))
        if (lines.length) lines[lines.length - 1] = blank
        for (const row of rows) lines.push(row)
        lines.push(blank)
        this.targets.push({ start, end: lines.length, position: index })
      } else if (fold && rows.length > fold.preview) {
        this.targets.push({ start: lines.length, end: lines.length + rows.length, position: index, labels: rows })
        for (const row of rows) {
          lines.push(this.hovered === index ? brighten(row) : row)
        }
      } else {
        for (const row of rows) lines.push(row)
      }
      lines.push('')
    }
    if (!this.tools.size && !this.group) this.history = { width, detailed, revision: styleRevision, lines }
    return lines
  }

  render(width: number, detailed: boolean): string[] {
    const history = this.historyLines(width, detailed)
    this.lastWidth = width
    const showReasoning = (detailed || (this.verboseOutput && !this.focus)) && this.reasoning
    if (!this.liveText && !showReasoning) {
      this.lastRows = history
      return history
    }
    const lines = history.slice()
    this.starts[this.blocks.length] = lines.length
    if (showReasoning) lines.push(...wrap(plain(this.reasoning), width - 2).map(s => muted('  ' + s)), '')
    if (this.liveText) {
      const view = this.liveView ??= markdown('', this.redraw)
      lines.push(...responseRows(view.render(Math.max(1, width - 2), this.liveText)), '')
    }
    this.lastRows = lines
    return lines
  }
}
