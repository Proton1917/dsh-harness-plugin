import { writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { marked, type Token, type Tokens } from 'marked'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CommandDefinition, CommandExecution } from '@deepseek-ai/dsh-commands'
import { toolPairingBalancedAfter } from '@deepseek-ai/dsh-compaction'
import { BlockAssembler, type TokenUsage } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { foldSessionTitle } from '@deepseek-ai/dsh-session-title'
import { compactCount, elapsedLabel } from './activity.ts'
import { baseProvider } from './model-routes.ts'
import type { Dialogs } from './dialog.ts'
import type { DisplayStore } from './preferences.ts'
import { messagePrompt } from './prompt.ts'
import { resumable, type ProjectStore } from './session-menu.ts'
import { bad, bold, markdown, modelTag, muted, plain } from './style.ts'
import { copyReply } from './terminal-actions.ts'
import { content } from './transcript.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'tui-side-question': true
  }
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'tui-side-question': { kind: 'tui-side-question'; form: 'recall' }
  }
}

// 命令服务单独记录旁问和回复。正在运行的工具必须连同结果一起进入旁问上下文。
export function sideQuestion(ctx: Context, stream: (delta: string) => void): CommandDefinition {
  return {
    name: 'btw', description: '临时提问，保留正在进行的任务', input: { hint: '[问题]' },
    async handler({ agent, rawInput, signal }) {
      const question = rawInput.trim()
      if (!question) return { kind: 'error', text: '用法为 /btw <问题>' }
      const { session } = agent
      const nodes = session.surface.nodes.slice()
      const end = nodes.findLastIndex(seq => toolPairingBalancedAfter(session, seq))
      const messages = session.deriveMessages()
      if (end + 1 < nodes.length) {
        const events = await session.readEvents()
        messages.length = nodes.slice(0, end + 1).filter(seq => session.deriveEventMessage(events[seq]!)).length
      }
      const answer = new BlockAssembler()
      for await (const chunk of ctx.llm.stream({
        ...agent.model.current()!, signal, sessionId: session.id, purpose: 'tui-side-question',
        messages: [...messages, { role: 'user', content: [{ type: 'text', text: '请简短回答这个临时问题。\n' + question }] }],
      })) {
        answer.push(chunk)
        if (chunk.type === 'text-delta' && !signal.aborted) stream(chunk.text)
      }
      const finish = answer.finish
      if (finish.kind === 'error' || finish.kind === 'aborted') return { kind: 'error', text: finish.failure.message }
      const text = content(answer.blocks())
      return text ? { kind: 'success', text } : { kind: 'error', text: '模型未返回文字回复' }
    },
  }
}

export class SideAnswer {
  private draft = ''
  private response: CommandExecution | undefined
  private error: string | undefined
  private get result() { return this.response?.result }
  private feedback = ''

  constructor(private readonly redraw: () => void) {}

  append(text: string): void {
    this.draft += text
    this.redraw()
  }

  async open(ctx: Context, agent: Agent, dialogs: Dialogs, command: string, signal: AbortSignal) {
    const controller = new AbortController()
    const control = AbortSignal.any([signal, controller.signal])
    const view = markdown('', this.redraw)
    let fork = false
    const dialog = dialogs.open({
      title: plain(command), items: [],
      description: width => {
        if (this.error) return ['', bad(plain(this.error))]
        if (this.result?.kind === 'error') return ['', bad(plain(this.result.text))]
        const text = this.result?.text ?? this.draft
        return ['', ...(text ? view.render(width, text) : [muted('  ✻ 正在回答…')])]
      },
      footer: () => this.feedback || (this.result?.kind === 'success' ? 'c 复制 · f 创建分支 · Esc 关闭' : 'Esc 关闭'),
      action: key => {
        if (this.result?.kind !== 'success' || !this.result.text) return false
        if (key === 'f') {
          if (agent.status === 'running') this.feedback = '当前回复结束后按 f 创建分支 · Esc 关闭'
          else {
            fork = true
            controller.abort()
          }
        } else if (key === 'c') {
          void copyReply(this.result.text).then(() => { this.feedback = '已复制 · Esc 关闭' })
            .catch((error: unknown) => { this.feedback = plain(String(error)) }).finally(this.redraw)
        } else return false
        return true
      },
    }, control)
    const run = ctx.commands.execute(agent, command, [], control).then(response => {
      this.response = response
    }).catch((error: unknown) => {
      if (!control.aborted) this.error = String(error)
    }).finally(this.redraw)
    await dialog
    controller.abort()
    await run
    if (fork && this.response && this.result?.text) return { commandId: this.response.commandId, text: this.result.text }
    return undefined
  }
}

async function writeCopy(cwd: string, text: string, language: string) {
  const name = language.toLowerCase().split(/\s/u, 1)[0]!
  const extensions = new Map([['javascript', 'js'], ['typescript', 'ts'], ['python', 'py'], ['rust', 'rs'],
    ['markdown', 'md'], ['bash', 'sh'], ['shell', 'sh'], ['c++', 'cpp'], ['c#', 'cs']])
  const ext = extensions.get(name) ?? (/^[a-z0-9]{1,12}$/u.test(name) ? name : 'txt')
  for (let i = 1; ; i++) {
    const path = join(cwd, (i === 1 ? 'copy' : 'copy-' + i) + '.' + ext)
    try {
      await writeFile(path, text, { flag: 'wx', mode: 0o600 })
      return '已保存到当前目录 · ' + basename(path)
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
    }
  }
}

export async function copyResponse(dialogs: Dialogs, text: string, cwd: string, prefs: DisplayStore['global']) {
  const blocks: Tokens.Code[] = []
  if (!prefs.get().skipCopyPicker) marked.walkTokens(marked.lexer(text), token => {
    if (isCodeBlock(token)) blocks.push(token)
  })
  let selected: Tokens.Code | undefined
  let always = false
  if (blocks.length) {
    const items = [{ label: '完整回复', description: Array.from(text).length + ' 个字符 · ' + text.split('\n').length + ' 行' },
      ...blocks.map((block, i) => ({ label: block.text.split('\n', 1)[0] || '代码块 ' + (i + 1), description: block.lang ?? '纯文本' })),
      { label: '始终复制完整回复', description: '可在 /config 改回' }]
    let write = false
    const choice = await dialogs.open({
      title: '复制回复', items, numbered: true,
      action: key => {
        if (key !== 'w') return false
        write = true
        return 'submit'
      },
      footer: () => '↑/↓ 选择 · w 保存到当前目录 · Enter 复制 · Esc 取消',
    })
    if (!choice) return
    selected = blocks[choice.index - 1]
    if (write) return writeCopy(cwd, selected?.text ?? text, selected ? selected.lang ?? '' : 'md')
    always = choice.index === items.length - 1
  }
  await copyReply(selected?.text ?? text)
  if (always) await prefs.set({ ...prefs.get(), skipCopyPicker: true })
  return selected ? '已复制代码块' : '已复制回复'
}

function isCodeBlock(token: Token): token is Tokens.Code {
  return token.type === 'code' && typeof token.text === 'string'
}

function conversationText(events: readonly SessionEvent[]): string {
  const rows: string[] = []
  for (const event of events) {
    if (event.type === 'user/message' && (event.data.source.kind === 'user' || event.data.source.kind === 'tui-feedback') && event.surfaceOp === 'append') {
      rows.push('❯ ' + (messagePrompt(event.data.content).label || '[附件]'))
    } else if (event.type === 'assistant/message') {
      const text = content(event.data.message.content)
      if (text) rows.push('⏺ ' + text)
    } else if (event.type === 'tool/call') rows.push('⏺ ' + event.data.name + '(' + event.data.arguments + ')')
    else if (event.type === 'tool/result') rows.push('  ⎿  ' + content(event.data.message.content))
    else if (event.type === 'command/run') rows.push('❯ /' + event.data.name + (event.data.args ?? ''))
    else if (event.type === 'command/done' && event.data.text) rows.push('  ⎿  ' + event.data.text)
  }
  return plain(rows.join('\n\n')) + '\n'
}

export async function exportSession(session: Session, cwd: string, dialogs: Dialogs, filename?: string): Promise<string> {
  const events = await session.readEvents()
  const text = conversationText(events)
  if (!text.trim()) return '当前会话暂无可导出的内容'
  while (!filename) {
    const answer = await dialogs.open({
      title: '导出对话', items: [
        { label: '复制到剪贴板', description: '复制本次对话到系统剪贴板' },
        { label: '保存到文件', description: '保存到当前工作目录' },
      ],
    })
    if (!answer) return '已取消导出'
    if (answer.index === 0) {
      await copyReply(text)
      return '已复制本次对话'
    }
    const title = foldSessionTitle(events)?.title.replace(/[^\p{L}\p{N}._-]+/gu, '-') || 'dsh'
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/gu, '-')
    const named = await dialogs.open({
      title: '导出对话', items: [], freeText: true, initialText: stamp + '-' + title + '.txt',
      description: () => ['文件名'], footer: () => 'Enter 保存 · Esc 返回',
    })
    filename = named?.text
  }
  if (basename(filename) !== filename || filename === '.' || filename === '..') throw new Error('请填写当前目录下的文件名')
  const file = join(cwd, filename)
  await writeFile(file, text, { mode: 0o600, flag: 'wx' })
  return '已导出到 ' + file
}

function recordUsage(byModel: Map<string, TokenUsage>, event: Extract<SessionEvent, { type: 'assistant/message' | 'compaction/summary' }>): void {
  const { usage } = event.data
  if (!usage) return
  const source = event.type === 'assistant/message' ? event.data.message.source : event.data
  const key = plain(baseProvider(source.provider) + '/' + modelTag(source))
  const total = byModel.get(key) ?? { inputTokens: 0, outputTokens: 0 }
  total.inputTokens += usage.inputTokens
  total.outputTokens += usage.outputTokens
  total.cacheReadTokens = (total.cacheReadTokens ?? 0) + (usage.cacheReadTokens ?? 0)
  total.cacheWriteTokens = (total.cacheWriteTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
  byModel.set(key, total)
}

function usageByModel(byModel: Map<string, TokenUsage>): string[] {
  if (!byModel.size) return ['暂无用量记录']
  return [...byModel].flatMap(([model, total]) => [
    model,
    '  输入 ' + compactCount(total.inputTokens) + ' · 输出 ' + compactCount(total.outputTokens)
      + ' · 缓存读取 ' + compactCount(total.cacheReadTokens ?? 0) + ' · 缓存写入 ' + compactCount(total.cacheWriteTokens ?? 0),
  ])
}

export async function usageRows(agent: Agent) {
  const session = agent.session
  const byModel = new Map<string, TokenUsage>()
  let turns = 0
  let requests = 0
  let tools = 0
  let apiTime = 0
  let started = 0
  const events = await session.readEvents()
  for (const e of events) {
    if (e.type === 'turn/start') turns++
    if (e.type === 'step/start') started = e.time
    if (e.type === 'tool/call') tools++
    if (e.type !== 'assistant/message' && e.type !== 'compaction/summary') continue
    if (e.type === 'assistant/message' && started) apiTime += e.time - started
    requests++
    recordUsage(byModel, e)
  }
  const usage = [bold('本次会话'), '模型用时    ' + elapsedLabel(apiTime),
    '会话时长    ' + elapsedLabel(Date.now() - session.header.createdAt), '', bold('各模型用量'),
    ...usageByModel(byModel), '', muted('用量来自模型回复和摘要记录，费用以提供方账单为准。')]
  const counts = [bold('本次会话'), '对话轮次    ' + turns, '回复与摘要  ' + requests, '工具调用    ' + tools,
    '会话时长    ' + elapsedLabel(Date.now() - session.header.createdAt)]
  return { usage, counts }
}

export async function terminalHistoryStats(ctx: Context, store: ProjectStore, signal: AbortSignal): Promise<string[]> {
  const daily = new Map<string, { turns: number; commands: number; receipts: number }>()
  const models = new Map<string, TokenUsage>()
  const date = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
  let sessions = 0
  let turns = 0
  let commands = 0
  let receipts = 0
  let unread = 0
  const dayAt = (time: number) => {
    const key = date.format(time)
    const day = daily.get(key) ?? { turns: 0, commands: 0, receipts: 0 }
    daily.set(key, day)
    return day
  }
  for (const { header, formatStatus } of await ctx.sessionQuery.listSessions(signal)) {
    if (!resumable(header)) continue
    signal.throwIfAborted()
    if (formatStatus === 'migration-required') {
      unread++
      continue
    }
    const { events, inheritedEventCount } = await ctx.sessionQuery.readSession(header.id)
    let activity = false
    for (let i = inheritedEventCount; i < events.length; i++) {
      const event = events[i]!
      if (event.type === 'turn/start') {
        activity = true
        dayAt(event.time).turns++
        turns++
      } else if (event.type === 'assistant/message' || event.type === 'compaction/summary') {
        recordUsage(models, event)
      } else if (event.type === 'command/run') {
        activity = true
        dayAt(event.time).commands++
        commands++
      }
    }
    for (const { time } of store.table('receipts').get(header.id) ?? []) {
      activity = true
      dayAt(time).receipts++
      receipts++
    }
    if (activity) sessions++
  }
  const rows = [bold('终端会话历史')]
  if (sessions) {
    rows.push('会话 ' + sessions + ' · 活跃天数 ' + daily.size + ' · 对话轮次 ' + turns,
      'DSH 命令 ' + commands + ' · 终端回执 ' + receipts, '', bold('最近 7 天'))
    const now = new Date()
    for (let ago = 6; ago >= 0; ago--) {
      const label = date.format(new Date(now.getFullYear(), now.getMonth(), now.getDate() - ago))
      const day = daily.get(label)
      rows.push(label + '    对话 ' + (day?.turns ?? 0) + ' · DSH 命令 ' + (day?.commands ?? 0) + ' · 终端回执 ' + (day?.receipts ?? 0))
    }
    rows.push('', bold('历史模型用量'), ...usageByModel(models))
  } else rows.push('暂无终端会话活动')
  if (unread) rows.push('', muted(unread + ' 个会话使用待迁移的格式'))
  return rows
}
