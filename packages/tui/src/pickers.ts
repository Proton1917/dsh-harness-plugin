import { Input, matchesKey } from '@earendil-works/pi-tui'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { boundContextSummary, createUserMessage, type LlmModelInfo, type LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type { ApprovalRequestEvent } from '@deepseek-ai/dsh-user-approval/types'
import { UserQuestionError } from '@deepseek-ai/dsh-user-questions'
import type { AskUserQuestionAnswer, AskUserQuestionRequestEvent } from '@deepseek-ai/dsh-user-questions/types'
import type { Choice, Dialogs } from './dialog.ts'
import { baseProvider, fastProvider } from './model-routes.ts'
import type { Quotas } from './quota.ts'
import { label as keyLabel, pressed } from './keybindings.ts'
import { accent, modelTag, muted, plain, shortcutRows } from './style.ts'
import { Transcript, type TurnPoint } from './transcript.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'tui-feedback': { kind: 'tui-feedback'; form: 'notice'; summary: string }
  }
}

function feedback(agent: Agent, summary: string, text: string) {
  agent.inject(createUserMessage({
    source: { kind: 'tui-feedback', form: 'notice', summary: boundContextSummary(summary) },
    content: [{ type: 'text', text: summary + ' · ' + text }],
  }))
}

export async function ask(dialogs: Dialogs, req: AskUserQuestionRequestEvent,
  edit: (input: Input) => void, recover: (text: string) => void): Promise<AskUserQuestionAnswer> {
  const multiple = req.questions.length > 1
  let page = 0
  const questions = req.questions.map((question, position) => {
    const options = question.options ?? []
    const selected = new Set<number>()
    const approval = question.intent?.kind === 'approval' ? question.intent : undefined
    const heading = plain(question.header ?? (approval ? '权限确认' : multiple ? '问题 ' + (position + 1) : '请确认'))
    const custom = question.intent ? undefined : new Input({ prompt: '  ', placeholder: '输入回答', placeholderStyle: muted })
    const customText = () => custom?.getValue().trim()
    const note = () => !question.multiSelect && selected.size ? customText() : undefined
    const items: Choice[] = options.map((option, i) => ({
      ...option, get checked() { return question.multiSelect ? selected.has(i) : undefined },
      get current() { return !question.multiSelect && selected.has(i) },
    }))
    if (custom) items.push({
      label: options.length ? '其他回答' : '', input: custom,
      get checked() { return question.multiSelect ? !!custom.getValue().trim() : undefined },
    })
    if (question.multiSelect) items.push({ label: multiple ? '下一步' : '提交答案', next: true })
    return {
      question, items, heading, selected, custom, note,
      initial: approval ? options.findIndex(o => o.label === approval.reject) : 0,
      answered: () => selected.size > 0 || !!customText(),
      value: () => {
        const text = note() ? undefined : customText()
        const labels = options.filter((_, i) => selected.has(i)).map(o => o.label)
        return { id: question.id, selected: labels, ...(text ? { custom: text } : {}) }
      },
    }
  })
  const review = [{ label: '提交答案' }, { label: '取消' }]
  const result = await dialogs.open({
    get title() {
      if (!multiple) return questions[0]!.heading
      const names = questions.map(q => q.heading + (q.answered() ? ' ✔' : ''))
      names.push('提交')
      return '提问  ' + names.map((name, i) => i === page ? accent(name) : muted(name)).join('   ')
    },
    get items() { return questions[page]?.items ?? review },
    get initial() { return questions[page]?.initial ?? 0 },
    stacked: true, numbered: true, tabs: multiple,
    adjust: (_, delta) => { if (multiple) page = (page + delta + questions.length + 1) % (questions.length + 1) },
    description: () => {
      const question = questions[page]?.question
      if (question) return ['', plain(question.question), ...(question.detail ? [plain(question.detail)] : [])]
      return questions.flatMap(q => {
        const value = q.value()
        const line = q.heading + '  ' + (plain([...value.selected, value.custom].filter(Boolean).join('、')) || muted('待回答'))
        const note = q.note()
        return note ? [line, muted('  备注 · ' + plain(note))] : [line]
      })
    },
    action(key, i) {
      const input = questions[page]?.items[i]?.input
      if (!input || !pressed(key, 'chat:externalEditor')) return false
      edit(input)
      return true
    },
    onBack() {
      const drafts = questions.map(q => q.custom?.getValue().trim()).filter(Boolean)
      if (drafts.length) recover(drafts.join('\n'))
    },
    pick(index) {
      const q = questions[page]
      if (!q) {
        const missing = questions.findIndex(item => !item.answered())
        if (index === 1 || missing < 0) return true
        page = missing
        return false
      }
      const item = q.items[index]!
      if (item.input) {
        if (!item.input.getValue().trim()) return false
        if (q.question.multiSelect) return 'next'
        q.selected.clear()
      } else if (!item.next) {
        if (q.question.multiSelect) {
          if (!q.selected.delete(index)) q.selected.add(index)
          return false
        }
        q.custom?.setValue('')
        q.selected.clear()
        q.selected.add(index)
      }
      if (!q.answered()) return false
      if (!multiple) return true
      page++
      return false
    },
    footer: i => {
      if (questions[page]?.items[i]?.input) {
        return '↑/↓ 选择 · ←/→ 移动光标 · Enter 确认 · ' + keyLabel('chat:externalEditor') + ' 编辑 · Esc 取消'
      }
      return '↑/↓ 选择 · ' + (multiple ? '←/→ 切题 · ' : '') +
        (questions[page]?.question.multiSelect ? '空格或 Enter 勾选 · ' : 'Enter 确认 · ') + 'Esc 取消'
    },
  }, req.signal)
  if (!result || (page === questions.length && result.index === 1)) throw new UserQuestionError('用户已取消回答', 'ASK_ABORTED')
  const notes = questions.filter(q => q.note()).map(q => q.heading + ' · ' + q.note())
  if (notes.length && req.agent && !req.signal?.aborted) feedback(req.agent, '回答备注', notes.join('\n'))
  return { answers: questions.map(q => q.value()) }
}

export async function approve(dialogs: Dialogs, req: ApprovalRequestEvent, transcript: Transcript): Promise<ApprovalOutcome> {
  const reason = req.displayReason?.['zh-CN'] ?? req.displayReason?.zh ?? req.reason ?? req.displayReason?.en
  const reject: Choice = { label: '拒绝' }
  const answer = await dialogs.open({
    title: '允许执行 ' + plain(req.toolName) + '？',
    items: [{ label: '仅允许这一次' }, reject],
    numbered: true,
    action(key, index) {
      if (index !== 1 || !matchesKey(key, 'tab')) return false
      reject.input ??= new Input({ prompt: '  ', placeholder: '拒绝理由', placeholderStyle: muted })
      return true
    },
    footer: i => i === 1 && reject.input ? 'Enter 拒绝并发送理由 · Esc 取消' : '↑/↓ 选择 · 选中拒绝后按 Tab 补充理由 · Enter 确认 · Esc 取消',
    description: width => [...transcript.preview(req.callId, width), ...(reason ? [plain(reason)] : [])],
  }, req.signal)
  const note = reject.input?.getValue().trim()
  if (answer?.index === 1 && note && !req.signal?.aborted) feedback(req.agent, '用户拒绝执行 ' + req.toolName, note)
  return answer === undefined ? 'cancelled' : answer.index === 0 ? 'allowed-once' : 'rejected'
}

export async function help(dialogs: Dialogs, commands: Choice[], skills: Choice[], query = '') {
  let tab = query ? 1 : 0
  const skillLabels = new Set(skills.map(skill => skill.label))
  const pages = [[], commands.filter(c => !skillLabels.has(c.label)).sort((a, b) => a.label.localeCompare(b.label)), skills]
  const result = await dialogs.open({
    title: '帮助',
    tabBar: {
      labels: ['常规', '命令', '技能'],
      get index() { return tab },
      select(index) { tab = index },
    },
    get items() { return pages[tab]! },
    get search() { return tab === 0 ? undefined : '输入关键词搜索' },
    pageSize: 22, searchFirst: 'submit', searchOnType: true, initialText: query,
    description: width => tab === 0 ? [
      '', '点击工具摘要展开，再点详情收起。Ctrl+O 查看整段对话的详细记录。', '', '快捷键', ...shortcutRows(width),
    ] : [],
    footer: (_, __, focus) => {
      if (focus === 'search') return '↓ 选择 · ↑ 返回页签 · Enter 放入输入框 · Esc 清除搜索或关闭'
      if (focus === 'list') return '↑/↓ 选择 · / 搜索 · Enter 放入输入框 · Esc 关闭'
      return (tab ? '↓ 搜索 · ' : '') + '←/→ 切换 · Esc 关闭'
    },
  })
  return result && pages[tab]![result.index]?.label
}

export async function availableModels(ctx: Context, current: ModelSelection): Promise<LlmResolvedModelInfo[]> {
  const visible = ctx.llm.listProviders().filter(p => p.id !== fastProvider && baseProvider(p.id) === p.id)
  const providers = await Promise.allSettled(visible.map(p => ctx.llm.listModels(p.id)))
  const models = providers.flatMap(p => p.status === 'fulfilled' ? p.value : [])
  // DSH 允许当前模型在提供方的发现列表之外，仍按实际路由显示。
  const resolved = await Promise.all(models.map(m => ctx.llm.resolveModelInfo(m.provider, m.id)))
  const provider = baseProvider(current.provider)
  if (!models.some(m => m.id === current.model && m.provider === provider)) {
    resolved.unshift(await ctx.llm.resolveModelInfo(provider, current.model))
  }
  return resolved
}

export async function chooseModel(ctx: Context, agent: Agent, dialogs: Dialogs, quotas: Quotas, target = ''): Promise<string> {
  const current = agent.model.current()!
  const picked = await pickModel(ctx, current, dialogs, quotas, target)
  if (!picked) return '保留当前模型 ' + modelTag(current)
  if (!picked.sessionOnly) await ctx.agentDefaultModel.saveSelection({ ...picked.selection, provider: baseProvider(picked.selection.provider) })
  agent.model.select(picked.selection)
  return picked.label + (picked.sessionOnly ? ' · 本次会话' : ' · 已设为终端默认模型')
}

export async function pickModel(ctx: Context, current: ModelSelection, dialogs: Dialogs, quotas: Quotas, target: string, child?: string) {
  const models = await availableModels(ctx, current)
  const same = (m: LlmModelInfo) => m.id === current.model && m.provider === baseProvider(current.provider)
  const positions = models.map(m => {
    const effort = (same(m) && current.reasoningEffort) || m.reasoning?.defaultEffort
    return Math.max(0, m.reasoning?.efforts.findIndex(e => e.id === effort) ?? 0)
  })
  const selectedLevel = (i: number) => models[i]?.reasoning?.efforts[positions[i]!]
  let index: number
  let sessionOnly = true
  if (target) {
    const matches = models.filter(m => [m.id, modelTag(m)].some(id => id === target || m.provider + '/' + id === target))
    if (matches.length !== 1) throw new Error('请从 /model 列表选择模型，或指定提供方和模型全名')
    index = models.indexOf(matches[0]!)
  } else {
    const answer = await dialogs.open({
      title: child ? '子代理模型 · ' + child : '选择模型',
      initial: Math.max(0, models.findIndex(same)), numbered: true, sessionOnly: !child,
      search: '搜索模型或提供方', searchOnType: true,
      items: models.map(m => ({ label: m.name || modelTag(m), description: m.provider + ' · ' + modelTag(m), current: same(m) })),
      description: () => [muted(child ? '本次选择仅影响这个子代理。' : current.provider === fastProvider
        ? 'Fast mode 随会话保存。选择其他模型会退出 Fast mode。'
        : '回车将选择保存为终端默认模型，按 s 只用于本次会话。')],
      adjust(i, delta) {
        const count = models[i]?.reasoning?.efforts.length ?? 0
        if (count) positions[i] = Math.min(count - 1, Math.max(0, positions[i]! + delta))
      },
      extra: i => {
        const level = selectedLevel(i)
        if (!level) return []
        const icon = ['○', '◔', '◐', '●'][Math.min(3, positions[i]! + 1)]
        const hint = models[i]?.reasoning?.defaultEffort === level.id ? '（默认）' : ''
        const quota = quotas.get(models[i]!)
        return ['', accent(icon + ' ' + level.name + hint) + muted('  ←/→ 调整推理强度'),
          ...(quota ? [muted(quota.summary + ' · /usage 详情')] : [])]
      },
      footer: (i, searching) => child ? '↑/↓ 选择 · / 搜索 · Enter 确认 · Esc 返回' : searching
        ? '↑/↓ 选择 · Ctrl+S 本次使用 · Enter 确认 · Esc 返回列表'
        : '↑/↓ 选择 · / 搜索 · ' + (models[i]?.provider === fastProvider
          ? 'Enter 本次使用 · Esc 取消' : 's 本次使用 · Enter 保存 · Esc 取消'),
    })
    if (!answer) return
    index = answer.index
    sessionOnly = answer.sessionOnly
  }
  const entry = models[index]!
  const effort = selectedLevel(index)
  const provider = same(entry) ? current.provider : entry.provider
  const selection: ModelSelection = { provider, model: entry.id, ...(effort ? { reasoningEffort: effort.id } : {}) }
  return { selection, label: entry.name + (effort ? ' · ' + effort.name : ''), sessionOnly: !!child || sessionOnly || entry.provider === fastProvider }
}

interface TurnChoice {
  point: TurnPoint
  fork: boolean
  summary?: 'before' | 'from'
  instructions?: string
}

export async function chooseTurn(dialogs: Dialogs, points: TurnPoint[]): Promise<TurnChoice | undefined> {
  const items: Choice[] = points.map(point => ({
    label: point.prompt.label, description: [...point.paths].join(' · ') || '本轮无文件改动',
  }))
  items.push({ label: '（当前位置）' })
  let initial = points.length
  for (;;) {
    const answer = await dialogs.open({
      title: '回到之前的对话', initial, stacked: true, items,
      description: () => ['选择要返回的提问。原会话与磁盘文件都会保留。'],
      footer: () => '↑/↓ 选择 · Enter 继续 · Esc 取消',
    })
    if (!answer) return
    initial = answer.index
    const point = points[initial]
    if (!point) return
    let back = false
    const choice = await confirmTurn(dialogs, point, () => { back = true })
    if (!back) return choice
  }
}

async function confirmTurn(dialogs: Dialogs, point: TurnPoint, onBack: () => void): Promise<TurnChoice | undefined> {
  const context = () => new Input({ prompt: '  ', placeholder: '补充说明（可选）', placeholderStyle: muted })
  const from = context()
  const before = context()
  const effects = [
    '从这条提问之前创建会话分支，保留当前文件。',
    '从这条提问开始，将后面的对话整理成摘要。',
    '将之前的对话整理成摘要，保留这条提问和后续对话。',
    '保留当前对话和文件。',
  ]
  let edit = false
  const decision = await dialogs.open({
    title: '回到这条提问之前', numbered: true, onBack, onEdit: () => { edit = true },
    footer: i => '↑/↓ 选择 · Enter 确认 · ' + (i === 0 || i === 3 ? 'e 只放回输入框 · ' : '') + 'Esc 返回',
    description: (_, i) => [plain(point.prompt.label), '', effects[i]!],
    items: [
      { label: '从这里继续对话' },
      { label: '从这里开始摘要', input: from },
      { label: '摘要到这里', input: before },
      { label: '取消' },
    ],
  })
  if (edit) return { point, fork: false }
  if (!decision || decision.index === 3) return
  if (decision.index === 0) return { point, fork: true }
  const summary = decision.index === 1 ? 'from' : 'before'
  const instructions = (summary === 'from' ? from : before).getValue().trim()
  return { point, fork: false, summary, ...(instructions ? { instructions } : {}) }
}

export async function chooseEffort(ctx: Context, agent: Agent, dialogs: Dialogs, target?: string) {
  const current = agent.model.current()!
  const fast = current.provider === fastProvider || current.provider !== baseProvider(current.provider)
  const { reasoning } = await ctx.llm.resolveModelInfo(current.provider, current.model)
  if (!reasoning?.efforts.length) return '当前模型采用默认推理强度'
  const levels = reasoning.efforts
  let index = Math.max(0, levels.findIndex(e => e.id === (current.reasoningEffort ?? reasoning.defaultEffort)))
  let sessionOnly = true
  if (target) {
    index = levels.findIndex(e => e.id === target)
    if (index < 0) throw new Error('可选强度为 ' + levels.map(e => e.id).join('、'))
  } else {
    const answer = await dialogs.open({
      title: '推理强度', sessionOnly: true, items: [{ label: '使用当前选择' }],
      adjust: (_, delta) => { index = Math.max(0, Math.min(levels.length - 1, index + delta)) },
      description: () => ['', '  更快                              更深入', '',
        '  ' + levels.map((level, i) => i === index ? accent('▲ ' + level.name) : muted(level.name)).join('    ')],
      footer: () => fast ? '←/→ 调整 · Enter 本次使用 · Esc 取消' : '←/→ 调整 · s 本次使用 · Enter 保存 · Esc 取消',
    })
    if (!answer) return '已取消'
    sessionOnly = fast || answer.sessionOnly
  }
  const selection = { ...current, reasoningEffort: levels[index]!.id }
  if (!sessionOnly) await ctx.agentDefaultModel.saveSelection(selection)
  agent.model.select(selection)
  return levels[index]!.name + (sessionOnly ? ' · 本次会话' : ' · 已设为终端默认强度')
}
