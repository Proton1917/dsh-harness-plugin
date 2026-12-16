import type { Context } from '@deepseek-ai/cordis'
import type { JobId, JobOutcome, JobSettledData, JobStatus, JobView } from '@deepseek-ai/dsh-jobs'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ShellExecution, ShellRunResult } from '@deepseek-ai/dsh-shell'
import { matchesKey } from '@earendil-works/pi-tui'
import type { Dialogs } from './dialog.ts'
import type { ProjectStore } from './session-menu.ts'
import { plain } from './style.ts'

const states: Record<JobStatus, string> = {
  running: '运行中', stopping: '正在停止', completed: '已完成', killed: '已停止', failed: '执行失败',
}
const exitPrefix = '退出码 '
type JobState = Pick<JobView, 'status' | 'exitCode' | 'detail' | 'progress'>

export function shellDetail(result: ShellRunResult): string {
  const reason = result.timedOut ? '执行超时' : result.aborted ? '已中断' : ''
  const exit = result.signal ?? (result.exitCode === null ? '' : exitPrefix + result.exitCode)
  return [reason, exit].filter(Boolean).join(' · ')
}

// JobView 有数值退出码，job/settled 只保留这个终端写入的 detail。
export function jobFailed(job: JobState) {
  if (job.status !== 'completed') return job.status === 'failed'
  if (job.exitCode !== undefined) return job.exitCode !== 0
  return job.detail?.startsWith(exitPrefix) === true && Number.parseInt(job.detail.slice(exitPrefix.length), 10) > 0
}

export function jobSummary(job: JobState): string {
  const state = jobFailed(job) ? states.failed : states[job.status]
  const detail = job.detail ?? job.progress
  return detail ? state + ' · ' + plain(detail) : state
}

export function background(ctx: Context, owner: SessionId, label: string, execution: ShellExecution): JobId {
  return ctx.jobs.start({
    owner, label, kind: 'bash',
    output: (['stdout', 'stderr'] as const).map(channel => ({
      channel, read: from => execution.observed[channel].readFrom(from),
    })),
    run: () => ({
      cancel: () => { execution.kill() },
      done: execution.result().then((result): JobOutcome => ({
        status: result.timedOut ? 'failed' : execution.status === 'killed' ? 'killed' : 'completed',
        detail: shellDetail(result),
        ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
      }), (error: unknown): JobOutcome => ({ status: 'failed', detail: String(error) })),
    }),
  })
}

export function live(job: JobView) {
  return job.status === 'running' || job.status === 'stopping'
}

function taskOutput(ctx: Context, owner: SessionId, id: JobId): string {
  const read = ctx.jobs.readAt(id, 0, owner)
  const text = plain(read.chunks.map(c => c.text).join('')).trimEnd()
  return read.lossy ? '已省略较早的输出\n' + text : text
}

// 用户启动的 Shell 由终端接收完成通知，DSH 会把无人接收的任务通知发给模型。
export async function waitForShell(ctx: Context, owner: SessionId, id: JobId, timeoutMs: number) {
  // 切换会话时，任务注册表会在 wait 恢复前移除已结束任务。趁 settled 回调仍能读取时取出输出。
  let output: string | undefined
  const off = ctx.jobs.events.subscribe({ owner }, event => {
    if (event.type === 'settled' && event.job.id === id) output = taskOutput(ctx, owner, id)
  })
  try {
    let job = await ctx.jobs.wait(id, timeoutMs, owner)
    while (live(job)) job = await ctx.jobs.wait(id, timeoutMs, owner)
    return {
      text: jobSummary(job) + ' · ' + plain(job.label) + ' · /tasks 查看输出',
      summary: jobSummary(job),
      failed: jobFailed(job), output: output ?? taskOutput(ctx, owner, id),
    }
  } finally {
    off()
  }
}

export interface TaskLink {
  id: SessionId
  label: string
  description: string
  running: boolean
  open(): void
  preview(width: number): string[]
  stop?(): void
}

export interface RelatedTasks {
  list(): TaskLink[]
  subscribe(refresh: () => void): () => void
}

type TaskRow = Pick<TaskLink, 'label' | 'description' | 'running' | 'preview' | 'stop'> & {
  id: SessionId | JobId
  open?: () => void
}

async function taskDetails(task: TaskRow, rows: () => TaskRow[], dialogs: Dialogs, signal: AbortSignal,
  subscribe: (refresh: () => void) => () => void) {
  let current: TaskRow | undefined = task
  let back = false
  const menu = dialogs.open({
    title: plain(task.label), followOutput: true,
    get items() {
      return [
        { label: '关闭详情' }, { label: '返回列表' },
        ...(current?.open ? [{ label: '进入对话' }] : []),
        ...(current?.stop ? [{ label: '停止任务' }] : []),
      ]
    },
    pick(i) {
      if (i === 1) back = true
      else if (i === 2 && current?.open) current.open()
      else if (i >= 2) current?.stop?.()
      return true
    },
    action(key) {
      if (matchesKey(key, 'left')) back = true
      else if (key === 'x' && current?.stop) current.stop()
      else if (key === 'f' && current?.open) current.open()
      else if (key !== ' ') return false
      return 'close'
    },
    description: width => current ? [current.description, '', ...current.preview(width)] : ['任务记录已移除'],
    footer: () => '← 返回列表 · ' + (current?.stop ? 'x 停止 · ' : '') + (current?.open ? 'f 进入对话 · ' : '')
      + 'Home/End 首尾 · 空格或 Esc 关闭',
  }, signal)
  const detail = dialogs.active!
  const off = subscribe(() => {
    current = rows().find(row => row.id === task.id)
    detail.refreshChoices(true)
  })
  await menu.finally(off)
  return back
}

export async function tasks(ctx: Context, owner: SessionId, dialogs: Dialogs, signal: AbortSignal,
  store: ProjectStore, settled: ReadonlyMap<JobId, JobSettledData>, related: RelatedTasks) {
  const entries = (): TaskRow[] => {
    const jobs = ctx.jobs.list(owner)
    const visible = new Set(jobs.map(job => job.id))
    const rows: TaskRow[] = jobs.map(job => ({
      id: job.id, label: job.label, description: jobSummary(job) + ' · ' + job.id, running: live(job),
      preview: () => [taskOutput(ctx, owner, job.id) || '暂无输出'],
      ...(job.status === 'running' && { stop: () => ctx.jobs.kill(job.id, owner, '用户停止') }),
    }))
    for (const job of settled.values()) {
      if (visible.has(job.jobId)) continue
      rows.push({
        id: job.jobId, label: job.label, description: jobSummary(job) + ' · ' + job.jobId, running: false,
        preview: () => [store.table('receipts').get(owner)?.find(item => item.jobId === job.jobId)?.output || '本地记录仅保留任务状态'],
      })
    }
    return rows.concat(related.list())
  }
  const subscribe = (refresh: () => void, id?: TaskRow['id']) => {
    const off = related.subscribe(refresh)
    const unsubscribe = ctx.jobs.events.subscribe({ owner }, event => {
      if (event.type !== 'output' || event.id === id) refresh()
    })
    return () => {
      off()
      unsubscribe()
    }
  }
  const details = (task: TaskRow) => taskDetails(task, entries, dialogs, signal, refresh => subscribe(refresh, task.id))
  let earlier = false
  let selected: JobId | SessionId | undefined
  const active = entries().filter(entry => entry.running)
  if (active.length === 1) {
    const only = active[0]!
    if (!await details(only)) return
    selected = only.id
  }
  while (!signal.aborted) {
    let jobs = entries()
    let shown = jobs.filter(entry => entry.running !== earlier)
    let back = false
    const list = dialogs.open({
      title: earlier ? '已结束的任务' : '后台任务',
      initial: Math.max(0, shown.findIndex(job => job.id === selected)),
      get items() {
        const items = shown.map(({ label, description }) => ({ label, description }))
        if (!earlier && jobs.length) items.push({ label: '本次会话中已结束的任务 (' + (jobs.length - shown.length) + ')', description: '' })
        return items
      },
      action(key, i) {
        if (earlier && matchesKey(key, 'left')) {
          back = true
          return 'close'
        }
        const stop = shown[i]?.stop
        if (key !== 'x' || !stop) return false
        stop()
        return true
      },
      description: () => shown.length ? [] : [earlier ? '暂无已结束的任务' : '当前暂无运行中的任务'],
      footer: i => (jobs.length ? '↑/↓ 选择 · Enter 查看 · ' : '') + (shown[i]?.stop ? 'x 停止 · ' : '') + (earlier ? 'Esc 返回' : 'Esc 关闭'),
    }, signal)
    const picker = dialogs.active!
    const refresh = () => {
      const focused = shown[picker.index]
      jobs = entries()
      shown = jobs.filter(entry => entry.running !== earlier)
      const index = focused ? shown.findIndex(j => j.id === focused.id) : shown.length
      picker.refreshChoices(true, index < 0 ? Math.min(picker.index, shown.length - 1) : index)
    }
    const answer = await list.finally(subscribe(refresh))
    if (!answer || back) {
      if (!earlier) return
      earlier = false
      selected = undefined
      continue
    }
    const job = shown[answer.index]
    if (!job) {
      if (!jobs.length) continue
      earlier = true
      selected = undefined
      continue
    }
    selected = job.id
    if (!await details(job)) return
  }
}
