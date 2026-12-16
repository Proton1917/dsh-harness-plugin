import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import type { PromptContentPart } from '@deepseek-ai/dsh-attachment/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type {
  SubagentDelivery, SubagentDescendantListEntry, SubagentPromptRequestId, SubagentRunEndInfo,
} from '@deepseek-ai/dsh-subagent'
import { Dialogs } from './dialog.ts'
import type { DisplayStore } from './preferences.ts'
import type { Receipt } from './session-menu.ts'
import { plain } from './style.ts'
import { jobFailed } from './tasks.ts'
import { content, Transcript } from './transcript.ts'

export type Outcome = '等待输入' | '运行中' | '已完成' | '已中断' | '执行失败' | '已拒绝' | '达到输出上限'

function outcome(reason: string): Outcome {
  switch (reason) {
    case 'completed': return '已完成'
    case 'interrupted':
    case 'aborted': return '已中断'
    case 'refusal':
    case 'blocked': return '已拒绝'
    case 'max-tokens': return '达到输出上限'
    default: return '执行失败'
  }
}

// 列表只保留最近一轮的摘要。常驻的 Agent 也可以处于空闲状态，结束原因以会话事件为准。
export class SessionSummary {
  state: Outcome = '等待输入'
  first = ''
  detail = ''
  model: ModelSelection | undefined
  started = 0
  updated = 0
  compacting: number | undefined

  local(item: Receipt): void {
    if (item.jobId || !item.label.startsWith('!') || item.time < this.updated || this.state === '运行中') return
    this.state = typeof item.result === 'string' && item.result.startsWith('已中断') ? '已中断' : item.failed ? '执行失败' : '已完成'
    this.updated = item.time
    this.started = 0
    this.detail = plain(item.label)
  }

  record(event: SessionEvent): void {
    switch (event.type) {
      case 'turn/start':
        this.state = '运行中'
        this.started = this.updated = event.time
        this.detail = ''
        break
      case 'user/message':
        if (event.surfaceOp === 'append' && event.data.source.kind === 'user') {
          this.detail = plain(content(event.data.content)).slice(0, 400)
          if (!this.first) this.first = this.detail
        }
        break
      case 'assistant/message':
        if (event.surfaceOp === 'append') {
          const text = plain(content(event.data.message.content)).trim()
          if (text) this.detail = text.slice(0, 400)
        }
        break
      case 'tool/call':
        this.detail = '正在使用 ' + plain(event.data.name)
        break
      case 'turn/end':
        this.updated = event.time
        this.state = outcome(event.data.reason.kind)
        if (event.data.reason.kind === 'error') this.detail = plain(event.data.reason.error.message)
        else if (this.state !== '已完成') this.detail = ''
        break
      case 'model/selection':
        this.model = event.data
        break
      case 'agent/inbox/spliced':
        // 整组停止时，主会话保留结束通知，下一轮由用户发起。
        if (this.state !== '运行中' && event.data.inserted.some(message =>
          message.source.kind === 'subagent-settled' && message.source.stopReason === 'aborted')) {
          this.state = '已中断'
          this.started = 0
          this.updated = event.time
          this.detail = ''
        }
        break
      case 'job/settled':
        if (this.state === '运行中' || event.data.toolCall) break
        this.state = event.data.status === 'killed' ? '已中断' : jobFailed(event.data) ? '执行失败' : '已完成'
        this.started = event.data.startedAt
        this.updated = event.data.finishedAt
        this.detail = '! ' + plain(event.data.label)
        break
      case 'compaction/start':
        this.compacting = event.time
        break
      case 'compaction/end':
        this.compacting = undefined
        break
    }
  }
}

export interface Conversation {
  readonly transcript: Transcript
  readonly summary: SessionSummary
  readonly dialogs: Dialogs
  readonly requests: Map<object, string>
  offset?: number | undefined
}

export function conversation(ctx: Context, agent: Agent, display: DisplayStore, redraw: () => void, childId?: SessionId): Conversation {
  const transcript = new Transcript(() => childId ? ctx.agents.get(childId) ?? agent : agent, ctx.tools, redraw)
  transcript.configure(display.global.get(), false)
  return { transcript, summary: new SessionSummary(), dialogs: new Dialogs(redraw), requests: new Map() }
}

export type Child = Conversation & {
  entry: SubagentDescendantListEntry
  error?: string
  lastSeq: number
}

export function childName({ entry }: Child): string {
  return plain(entry.path ?? (entry.kind === 'child' ? entry.label : undefined) ?? entry.id)
}

export function childStatus(child: Child): string {
  const { entry, summary, requests } = child
  if (entry.kind === 'diagnostic') return { corrupt: '记录损坏', unavailable: '读取失败', unsupported: '未知类型' }[entry.reason]
  if (child.error) return '读取失败'
  if (requests.size) return '等待确认'
  return summary.state
}

export function childRunning(child: Child): boolean {
  return child.summary.state === '运行中'
}

export function canMessage(child: Child): boolean {
  return child.entry.kind === 'child' && child.entry.mode === 'continuable' && !child.error
}

export class Children {
  readonly members = new Map<SessionId, Child>()

  constructor(private readonly ctx: Context, readonly root: Agent, private readonly display: DisplayStore,
    private readonly redraw: () => void) {}

  private add(entry: SubagentDescendantListEntry): Child {
    const child = {
      ...conversation(this.ctx, this.root, this.display, this.redraw, entry.id),
      entry, lastSeq: -1,
    }
    this.members.set(entry.id, child)
    return child
  }

  // 从目录枚举成员，避免把普通会话分支或外部输入的会话 ID 当作控制目标。
  async restore(signal: AbortSignal): Promise<void> {
    const entries = await this.ctx.subagents.listDescendants(this.root.session.id, signal)
    for (const entry of entries) {
      signal.throwIfAborted()
      const child = this.add(entry)
      if (entry.kind !== 'child' || entry.mode === 'external') continue
      try {
        const { events, inheritedEventCount } = await this.ctx.sessionQuery.readSession(entry.id)
        for (let i = inheritedEventCount; i < events.length; i++) this.push(child, events[i]!)
      } catch (error) {
        child.error = plain(String(error))
      }
    }
  }

  catalog(parent: Child | undefined, event: SessionEvent<'subagent/catalog'>): void {
    const data = event.data
    const id = data.childId
    if (this.members.has(id)) return
    const name = 'name' in data && data.name
    const path = name && (parent ? parent.entry.path && parent.entry.path + '/' + name : name)
    const address = {
      id, parentId: parent?.entry.id ?? this.root.session.id, depth: (parent?.entry.depth ?? 0) + 1,
      ...(path && { path }),
    }
    if (data.mode === 'unknown') {
      this.add({ ...address, kind: 'diagnostic', reason: 'unsupported' })
      return
    }
    const child = this.add({ ...address, ...data, kind: 'child', activity: 'running', hasChildren: false })
    child.summary.model = this.ctx.agents.get(id)?.model.current()
    child.summary.state = '运行中'
    child.summary.started = data.childCreatedAt
    // DSH 可在父目录写入前就开始子代理的第一轮。
    child.transcript.activity.start(data.childCreatedAt)
  }

  push(child: Child, event: SessionEvent): void {
    if (event.seq <= child.lastSeq) return
    child.lastSeq = event.seq
    child.summary.record(event)
    child.transcript.push(event)
  }

  settled(child: Child, info: SubagentRunEndInfo): void {
    const state = child.summary
    state.state = outcome(info.stopReason)
    if (info.lastAssistantMessage) state.detail = plain(content(info.lastAssistantMessage)).slice(0, 400)
    if (!state.updated || state.updated <= state.started) state.updated = Date.now()
  }

  async start(text: string, signal: AbortSignal): Promise<string> {
    if (!this.ctx.tools.get('subagent_fork', this.root)) throw new Error('当前模式未启用子代理分支，请用 /mode 选择标准模式')
    const maxDepth = this.ctx.subagents.resolveMaxDepth()
    const run = await this.ctx.subagents.startActivation({
      provider: 'fork', parent: this.root, signal, delivery: 'parent',
      ...(maxDepth !== undefined && { maxDepth }),
      label: text.slice(0, 120), prompt: [{ type: 'text', text }],
    })
    void run.result.catch((error: unknown) => {
      this.members.get(run.childId)?.transcript.note(plain(String(error)), true)
      this.redraw()
    })
    return run.name
  }

  async send(child: Child, content: PromptContentPart[], delivery: SubagentDelivery, signal: AbortSignal): Promise<void> {
    if (!canMessage(child)) throw new Error('此子代理仅支持查看记录')
    await this.ctx.subagents.prompt({
      requestId: brandString<SubagentPromptRequestId>(randomUUID()),
      childSessionId: child.entry.id, delivery, content,
    }, signal)
  }

  interrupt(child: Child): void {
    if (!childRunning(child)) return
    this.ctx.subagents.interruptByUser(child.entry.id)
  }

  dispose(): void {
    for (const child of this.members.values()) child.dialogs.closeAll()
  }
}
