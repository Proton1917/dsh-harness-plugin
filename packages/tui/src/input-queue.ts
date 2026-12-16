import type { Agent } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { messagePrompt, type Prompt } from './prompt.ts'

export interface ForegroundShell {
  command: string
  started: number
  tail: string
  omitted: number
  lossy: boolean
  controller: AbortController
  detach?: () => void
}

// DSH 的收件箱负责普通消息。Shell 命令和排在它后面的输入留在所属终端会话，按提交顺序分派。
export class InputQueue {
  private readonly waiting: (string | UserMessage)[] = []
  private done: Promise<void> | undefined
  foreground: ForegroundShell | undefined

  constructor(private readonly agent: Agent, private readonly run: (shell: ForegroundShell) => Promise<void>,
    private readonly changed: () => void) {}

  private get inbox() {
    const { nextStep, nextTurn } = this.agent.inbox
    return [...nextStep, ...nextTurn].filter(m => m.source.kind === 'user')
  }

  get pending(): boolean {
    return !!this.waiting.length || !!this.inbox.length
  }

  get labels(): string[] {
    return [...this.inbox, ...this.waiting].map(item =>
      typeof item === 'string' ? '! ' + item : '❯ ' + messagePrompt(item.content).label)
  }

  submit(item: string | UserMessage): void {
    this.waiting.push(item)
    this.dispatch()
  }

  dispatch(): void {
    if (this.foreground) return
    while (this.waiting.length) {
      const item = this.waiting[0]!
      if (typeof item !== 'string') {
        this.waiting.shift()
        this.agent.followup(item)
        continue
      }
      if (this.agent.status === 'running' || this.inbox.length) return
      this.waiting.shift()
      this.foreground = {
        command: item, controller: new AbortController(), started: Date.now(), tail: '', omitted: 0, lossy: false,
      }
      this.done = this.run(this.foreground).finally(() => {
        this.foreground = undefined
        this.done = undefined
        this.dispatch()
        this.changed()
      })
      this.changed()
      return
    }
  }

  take(): Prompt | undefined {
    if (this.waiting.length) {
      const shell = typeof this.waiting.at(-1) === 'string'
      const start = this.waiting.findLastIndex(item => (typeof item === 'string') !== shell) + 1
      const items = this.waiting.splice(start)
      if (shell) return { label: '!' + items.join('\n') }
      return messagePrompt(items.flatMap(item => typeof item === 'string' ? [] : item.content))
    }
    const messages = this.inbox
    if (!messages.length) return
    return messagePrompt(messages.flatMap(message => this.agent.inbox.remove(message.id) ? message.content : []))
  }

  sendNow(): void {
    if (this.foreground) return this.foreground.controller.abort()
    // 取消后由最后一条消息唤醒收件箱，排在它前面的输入和系统注入消息仍由 DSH 处理。
    const last = this.inbox.at(-1)
    if (this.agent.status === 'running') this.agent.cancel({ kind: 'user' }, { keepInbox: true })
    if (last && this.agent.inbox.remove(last.id)) this.agent.followup(last)
  }

  stop(): void {
    this.waiting.length = 0
    this.foreground?.controller.abort()
  }

  async close(): Promise<void> {
    this.stop()
    await this.done
  }
}
