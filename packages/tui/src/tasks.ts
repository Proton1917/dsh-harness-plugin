import type { Context } from '@deepseek-ai/cordis'
import type { JobId, JobOutcome, JobStatus, JobView } from '@deepseek-ai/dsh-jobs'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ShellExecution, ShellRunResult } from '@deepseek-ai/dsh-shell'
import type { Dialogs } from './dialog.ts'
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
      failed: jobFailed(job), output: output ?? taskOutput(ctx, owner, id),
    }
  } finally {
    off()
  }
}

export async function tasks(ctx: Context, owner: SessionId, dialogs: Dialogs, signal: AbortSignal) {
  let earlier = false
  let selected: JobId | undefined
  while (!signal.aborted) {
    let jobs = ctx.jobs.list(owner)
    let shown = jobs.filter(j => live(j) !== earlier)
    const list = dialogs.open({
      title: earlier ? '已结束的任务' : '后台任务',
      initial: Math.max(0, shown.findIndex(job => job.id === selected)),
      get items() {
        const items = shown.map(j => ({ label: j.label, description: jobSummary(j) + ' · ' + j.id }))
        if (!earlier) items.push({ label: '本次会话中已结束的任务 (' + (jobs.length - shown.length) + ')', description: '' })
        return items
      },
      description: () => shown.length ? [] : [earlier ? '暂无已结束的任务' : '当前暂无运行中的任务'],
      footer: () => (jobs.length ? '↑/↓ 选择 · Enter 查看 · ' : '') + (earlier ? 'Esc 返回' : 'Esc 关闭'),
    }, signal)
    const picker = dialogs.active!
    const unsubscribe = ctx.jobs.events.subscribe({ owner }, event => {
      if (event.type === 'output') return
      const focused = shown[picker.index]
      jobs = ctx.jobs.list(owner)
      shown = jobs.filter(j => live(j) !== earlier)
      const index = focused ? shown.findIndex(j => j.id === focused.id) : shown.length
      picker.refreshChoices(true, index < 0 ? Math.min(picker.index, shown.length - 1) : index)
    })
    const answer = await list.finally(unsubscribe)
    if (!answer) {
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
    let current = job
    let removed = false
    const menu = dialogs.open({
      get title() { return jobSummary(current) + ' · ' + plain(job.label) },
      followOutput: true,
      get items() { return [{ label: '返回列表' }, ...(current.status === 'running' ? [{ label: '停止任务' }] : [])] },
      description: () => {
        if (removed) return ['任务记录已移除']
        return [taskOutput(ctx, owner, job.id) || '暂无输出']
      },
      footer: () => 'Home/End 首尾 · Enter 确认 · Esc 返回',
    }, signal)
    const detail = dialogs.active!
    const off = ctx.jobs.events.subscribe({ owner }, event => {
      if ((event.type === 'output' ? event.id : event.job.id) !== job.id) return
      removed = event.type === 'removed'
      if (event.type !== 'output') current = event.job
      detail.refreshChoices(true)
    })
    const result = await menu.finally(off)
    if (result?.index === 1 && current.status === 'running') ctx.jobs.kill(job.id, owner, '用户停止')
  }
}
