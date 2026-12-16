import { basename } from 'node:path'
import { git, unavailable } from './git.ts'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { JobId, type JobSettledData } from '@deepseek-ai/dsh-jobs'
import type { SessionEvent, SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-query'
import { foldSessionTitle } from '@deepseek-ai/dsh-session-title'
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain'
import type {} from '@deepseek-ai/dsh-working-directory'
import { matchesKey } from '@earendil-works/pi-tui'
import { z } from 'zod'
import type { Dialogs } from './dialog.ts'
import type { Preferences } from './preferences.ts'
import { presetSetup } from './presets.ts'
import { muted, plain } from './style.ts'
import { Transcript } from './transcript.ts'
import { messagePrompt, type Prompt } from './prompt.ts'
import { jobFailed, jobSummary } from './tasks.ts'

const checkout = z.object({ root: z.string(), common: z.string(), branch: z.string().optional() })
type Checkout = z.infer<typeof checkout>
const historyItem = z.object({ label: z.string(), time: z.number(), seq: z.int().nonnegative().optional() })
const contextUsage = z.object({
  model: z.string(), count: z.number(), capacity: z.number().optional(),
  composition: z.object({ systemTokens: z.number(), toolsTokens: z.number(), messageTokens: z.number() }).optional(),
  tools: z.string().array(), skills: z.string().array(),
})
export type ContextUsage = z.infer<typeof contextUsage>
const receipt = historyItem.required().extend({
  result: z.union([z.string(), contextUsage]),
  output: z.string().optional(),
  failed: z.boolean().optional(),
  jobId: z.string().optional(),
})
export type Receipt = z.infer<typeof receipt>
export type HistoryItem = Prompt & { time: number }
export const projects = defineDomain({
  name: 'tui_projects', version: 1, layout: 'per-record',
  tables: {
    sessions: domainTable<SessionId, Checkout>(checkout),
    archived: domainTable<SessionId, boolean>(z.boolean()),
    agents: domainTable<SessionId, { pinned: boolean; forkOf?: string | undefined }>(z.object({
      pinned: z.boolean(), forkOf: z.string().optional(),
    })),
    commands: domainTable<SessionId, z.infer<typeof historyItem>[]>(historyItem.array()),
    receipts: domainTable<SessionId, Receipt[]>(receipt.array()),
  },
})
export type ProjectStore = Domain<typeof projects>

function localHistory(store: ProjectStore, id: SessionId, events: readonly SessionEvent[]): Receipt[] {
  // 旧版只保存输入和时间。按时间定位旧 Shell 输入，保留当时实际记录的内容。
  const legacy: Receipt[] = []
  let seq = 0
  for (const item of store.table('commands').get(id) ?? []) {
    if (item.seq !== undefined || !item.label.startsWith('!')) continue
    while (seq < events.length && events[seq]!.time <= item.time) seq++
    legacy.push({ ...item, seq, result: '旧记录只保存了命令' })
  }
  const receipts = store.table('receipts').get(id) ?? []
  return legacy.length ? legacy.concat(receipts) : receipts
}

export function replay(transcript: Transcript, store: ProjectStore, id: SessionId, events: readonly SessionEvent[]) {
  const settled = new Map<JobId, JobSettledData>()
  for (const event of events) {
    if (event.type === 'job/settled' && event.data.owner === id) settled.set(event.data.jobId, event.data)
  }
  let index = 0
  for (const item of localHistory(store, id, events)) {
    while (index < item.seq && index < events.length) transcript.push(events[index++]!)
    const job = item.jobId && settled.get(JobId(item.jobId))
    if (job) transcript.receipt({ ...item, result: '后台任务 · ' + jobSummary(job), failed: jobFailed(job) })
    else if (item.jobId) transcript.receipt({ ...item, result: '已转到后台 · 最终状态未知' })
    else transcript.receipt(item)
  }
  while (index < events.length) transcript.push(events[index++]!)
  return settled
}

export function inputHistory(events: readonly SessionEvent[], local: HistoryItem[] = []): HistoryItem[] {
  const entries = [...local]
  for (const event of events) {
    if (event.type === 'user/message' && event.data.source.kind === 'user' && event.surfaceOp === 'append') {
      const prompt = messagePrompt(event.data.content)
      if (prompt.label) entries.push({ ...prompt, time: event.time })
    } else if (event.type === 'command/run') {
      const label = '/' + event.data.name + (event.data.name === 'rewind' ? '' : event.data.args ?? '')
      entries.push({ label, time: event.time })
    }
  }
  return entries.sort((a, b) => a.time - b.time)
}

export function recentInputs(entries: readonly HistoryItem[]): HistoryItem[] {
  const latest = new Map<string | HistoryItem, HistoryItem>()
  for (const entry of entries) {
    // 不同消息的第一张图使用同一编号，按文字去重会丢图。
    const key = entry.parts ? entry : entry.label
    if ((latest.get(key)?.time ?? -1) < entry.time) latest.set(key, entry)
  }
  return [...latest.values()].sort((a, b) => b.time - a.time)
}

export function resumable(header: SessionHeader): boolean {
  return header.id.startsWith('tui-') && !!header.cwd && (!header.origin || header.origin === 'rewind')
}

export async function projectAt(cwd: string, signal?: AbortSignal): Promise<Checkout> {
  try {
    // 新仓库在首次提交前也有分支名，此时 rev-parse HEAD 会报错。
    const [paths, branch] = await Promise.all([
      git(cwd, ['rev-parse', '--show-toplevel', '--path-format=absolute', '--git-common-dir'], signal),
      git(cwd, ['branch', '--show-current'], signal),
    ])
    const [root, common] = paths.trimEnd().split('\n')
    return { root: root!, common: common!, branch: branch.trimEnd() || 'HEAD' }
  } catch (error) {
    if (unavailable(error)) return { root: cwd, common: cwd }
    throw error
  }
}

interface Entry {
  id: SessionId
  label: string
  cwd: string
  updated: number
  project: Checkout
}

export function relativeTime(time: number): string {
  const minutes = Math.max(0, Math.floor((Date.now() - time) / 60000))
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes + ' 分钟前'
  if (minutes < 1440) return Math.floor(minutes / 60) + ' 小时前'
  return new Date(time).toLocaleDateString('zh-CN')
}

export async function sessionList(ctx: Context, store: ProjectStore, current?: SessionId): Promise<Entry[]> {
  const sessions: Entry[] = []
  const locations = new Map<string, Checkout>()
  for (const { header, formatStatus } of await ctx.sessionQuery.listSessions()) {
    if (header.id === current || !resumable(header) || formatStatus === 'migration-required') continue
    if (!current && store.table('archived').get(header.id)) continue
    const { events } = await ctx.sessionQuery.readSession(header.id)
    const first = events.find(e => e.type === 'user/message' && e.data.source.kind === 'user')
    const local = localHistory(store, header.id, events)
    const label = foldSessionTitle(events)?.title ?? (first?.type === 'user/message' ? messagePrompt(first.data.content).label
      : local.find(item => item.label.startsWith('!') || item.label.startsWith('/subtask '))?.label)
    if (label === undefined) continue
    const lastMove = events.findLast(e => e.type === 'workspace-root/change')
    const cwd = lastMove?.data.cwd ?? header.cwd!
    const saved = store.table('sessions').get(header.id)
    let project = saved?.branch ? saved : locations.get(cwd)
    if (!project) {
      // 旧记录只知道工作目录，当前分支无法说明当时所在的分支。
      const { root, common } = await projectAt(cwd)
      project = { root, common }
      locations.set(cwd, project)
    }
    const updated = Math.max(events.at(-1)?.time ?? header.createdAt, local.at(-1)?.time ?? 0)
    sessions.push({ id: header.id, label: label || header.id, cwd, project, updated })
  }
  return sessions.sort((a, b) => b.updated - a.updated)
}

async function rename(ctx: Context, dialogs: Dialogs, entry: Entry): Promise<boolean> {
  const answer = await dialogs.open({
    title: '新会话名称', items: [], freeText: true, initialText: entry.label,
    footer: () => 'Enter 保存 · Esc 取消',
  })
  if (!answer?.text || entry.label === answer.text) return false
  const live = ctx.agents.get(entry.id)
  if (live) {
    entry.label = ctx.sessionTitle.rename(live.session, answer.text).title
    await ctx.sessions.flush(live.session)
    return true
  }
  const owner = await ctx.agents.resume({ resumeSessionId: entry.id, setup: presetSetup(ctx), agentOptions: ctx.agentDefaultModel.currentSelection() })
  try {
    const result = ctx.sessionTitle.rename(owner.agent.session, answer.text)
    await ctx.sessions.flush(owner.agent.session)
    entry.label = result.title
    return true
  } finally {
    await owner.dispose()
  }
}

export async function chooseSession(
  ctx: Context, agent: Agent, dialogs: Dialogs, store: ProjectStore, prefs: Preferences, query = '',
): Promise<SessionId | undefined> {
  const cwd = ctx.workingDirectory.get(agent.session)
  const current = await projectAt(cwd)
  const entries = await sessionList(ctx, store, agent.session.id)
  let all = false
  let branch = false
  let worktree = false
  const archived = store.table('archived')
  let showArchived = false
  let updating = false
  const multiple = entries.some(e => e.project.common === current.common && e.project.root !== current.root)
  const filter = () => entries.filter(({ project, id }) =>
    (showArchived || !archived.get(id)) && (all || project.common === current.common) && (!branch || project.branch === current.branch)
      && (!worktree || project.root === current.root))
  let visible = filter()
  if (query) {
    const exact = visible.filter(entry => entry.label === query)
    if (exact.length === 1) return exact[0]!.id
  }
  const result = dialogs.open({
    title: '恢复会话', search: '输入关键词搜索', initialText: query, stacked: true,
    get scope() {
      return plain([all ? '所有项目' : basename(current.root), branch && current.branch, worktree && '当前工作树',
        showArchived && '含归档'].filter(Boolean).join(' · '))
    },
    get items() {
      return visible.map(e => ({
        label: e.label,
        description: [archived.get(e.id) && '已归档', relativeTime(e.updated), e.project.branch, (all || e.cwd !== cwd) && e.cwd].filter(Boolean).join(' · '),
      }))
    },
    action(data, index) {
      if (updating) return true
      if (matchesKey(data, 'ctrl+s')) showArchived = !showArchived
      else if (index >= 0 && matchesKey(data, 'ctrl+e')) {
        const id = visible[index]!.id
        updating = true
        const write = archived.get(id) ? archived.delete(id) : archived.put(id, true)
        void write.then(() => {
          visible = filter()
          menu.refreshChoices(true)
        }).catch((error: unknown) => {
          if (dialogs.active === menu) void dialogs.open({ title: '更新归档失败', items: [], description: () => [plain(String(error))], footer: () => 'Esc 返回' })
        }).finally(() => { updating = false })
        return true
      } else if (matchesKey(data, 'ctrl+a')) { all = !all; worktree = false }
      else if (current.branch && matchesKey(data, 'ctrl+b')) branch = !branch
      else if (multiple && !all && matchesKey(data, 'ctrl+w')) worktree = !worktree
      else if (index >= 0 && matchesKey(data, 'ctrl+r')) {
        updating = true
        void rename(ctx, dialogs, visible[index]!).then(changed => {
          if (changed) menu.clearSearch()
        }).catch((error: unknown) => {
          if (dialogs.active === menu) void dialogs.open({ title: '重命名失败', items: [], description: () => [plain(String(error))], footer: () => 'Esc 返回' })
        }).finally(() => { updating = false })
        return true
      } else return false
      visible = filter()
      menu.refreshChoices()
      return true
    },
    preview: async i => {
      const entry = visible[i]!
      const { events } = await ctx.sessionQuery.readSession(entry.id)
      const preview = new Transcript(() => agent, ctx.tools)
      preview.configure(prefs, false)
      replay(preview, store, entry.id, events)
      const info = [entry.label, relativeTime(entry.updated), entry.project.branch, entry.cwd].filter(Boolean).join(' · ')
      return width => [muted(plain(info)), '', ...preview.render(width, false)]
    },
    footer: (i, searching) => searching ? '↓ 选择后按空格预览 · Enter 恢复 · Esc 清除搜索' : [
      '空格 预览', 'Enter 恢复', 'Ctrl+E ' + (i >= 0 && archived.get(visible[i]!.id) ? '取消归档' : '归档'),
      'Ctrl+S ' + (showArchived ? '隐藏归档' : '显示归档'), 'Ctrl+A ' + (all ? '当前项目' : '所有项目'),
      current.branch && 'Ctrl+B ' + (branch ? '所有分支' : '当前分支'),
      multiple && !all && 'Ctrl+W ' + (worktree ? '所有工作树' : '当前工作树'), 'Ctrl+R 改名', 'Esc 关闭',
    ].filter(Boolean).join(' · '),
  })
  const menu = dialogs.active!
  if (query) menu.refreshChoices()
  const answer = await result
  return answer && visible[answer.index]!.id
}
