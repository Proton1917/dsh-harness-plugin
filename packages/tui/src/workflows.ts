import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type { ToolWorkflowAgentStartData, ToolWorkflowRunStartData } from '@deepseek-ai/dsh-tool-workflow/types'
import type { Dialogs } from './dialog.ts'
import { elapsedLabel } from './activity.ts'
import { plain } from './style.ts'

interface Member extends ToolWorkflowAgentStartData {
  status: string
}

interface Run extends ToolWorkflowRunStartData {
  started: number
  finished?: number
  status: string
  members: Map<number, Member>
}

function describe(run: Run): string {
  return [run.status, run.members.size + ' 个子代理', run.finished && elapsedLabel(run.finished - run.started)].filter(Boolean).join(' · ')
}

// 前台和后台工作流都记录 runId，后台进度与中断另由 /tasks 的 JobId 管理。
export class Workflows {
  private readonly runs = new Map<Run['runId'], Run>()
  private refresh: (() => void) | undefined

  record(event: SessionEvent, replay = false): void {
    switch (event.type) {
      case 'tool-workflow/run-start':
        this.runs.set(event.data.runId, {
          ...event.data, started: event.time, status: replay ? '结束状态未知' : '运行中', members: new Map(),
        })
        break
      case 'tool-workflow/agent-start':
        this.runs.get(event.data.runId)?.members.set(event.data.seq, {
          ...event.data, status: replay ? '结束状态未知' : '运行中',
        })
        break
      case 'tool-workflow/agent-end': {
        const member = this.runs.get(event.data.runId)?.members.get(event.data.seq)
        if (member) member.status = { completed: '已完成', cancelled: '已取消', failed: '执行失败' }[event.data.outcome]
        break
      }
      case 'tool-workflow/run-end': {
        const run = this.runs.get(event.data.runId)
        if (run) {
          run.finished = event.time
          run.status = { completed: '已完成', cancelled: '已取消', error: '执行失败' }[event.data.stopReason]
        }
        break
      }
      default: return
    }
    this.refresh?.()
  }

  async browse(dialogs: Dialogs, signal: AbortSignal): Promise<SessionId | undefined> {
    let selected: Run | undefined
    while (!signal.aborted) {
      const runs = () => [...this.runs.values()]
      const list = dialogs.open({
        title: '工作流', initial: selected ? runs().indexOf(selected) : 0,
        get items() { return runs().map(run => ({ label: run.name, description: describe(run) })) },
        description: () => this.runs.size ? [] : ['', '本次会话暂无工作流'],
        footer: () => this.runs.size ? '↑/↓ 选择 · Enter 查看 · /tasks 管理后台进度 · Esc 关闭' : 'Esc 关闭',
      }, signal)
      const picker = dialogs.active!
      this.refresh = () => picker.refreshChoices(true)
      const chosen = await list.finally(() => { this.refresh = undefined })
      if (!chosen) return
      const run = selected = runs()[chosen.index]!
      const members = () => [...run.members.values()]
      const detail = dialogs.open({
        title: plain(run.name), description: () => ['', describe(run), plain(run.runId)],
        get items() {
          return members().map(m => ({ label: m.label, description: [m.phase, m.status].filter(Boolean).join(' · ') }))
        },
        footer: () => run.members.size ? '↑/↓ 选择 · Enter 查看子代理 · Esc 返回' : 'Esc 返回',
      }, signal)
      const view = dialogs.active!
      this.refresh = () => view.refreshChoices(true)
      const answer = await detail.finally(() => { this.refresh = undefined })
      if (answer) return members()[answer.index]!.childId
    }
  }
}
