import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import schema from '@deepseek-ai/schemastery'
import { format, parseArgs } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { getDshRuntimeVersion } from '@deepseek-ai/dsh-app-boot'
import type {} from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-cmdline'
import { parseCommand } from '@deepseek-ai/dsh-commands'
import type { JobId, JobSettledData } from '@deepseek-ai/dsh-jobs'
import { createUserMessage, type LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-plan-mode'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-data'
import type {} from '@deepseek-ai/dsh-session-projection'
import { foldSessionTitle } from '@deepseek-ai/dsh-session-title'
import type { ShellExecution } from '@deepseek-ai/dsh-shell'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-token-meter'
import type {} from '@deepseek-ai/dsh-user-questions'
import {
  getNativeClipboard, HStack, Input, matchesKey, TuiAltScreen, visibleWidth, VStack,
  type Component, type TuiMouseEvent,
} from '@earendil-works/pi-tui'
import { Composer, type ComposerActions } from './composer.ts'
import { InputQueue, type ForegroundShell } from './input-queue.ts'
import { messagePrompt, type DraftImage, type Prompt } from './prompt.ts'
import type { Choice, Dialogs } from './dialog.ts'
import { approve, ask, availableModels, chooseEffort, chooseModel, chooseTurn, help } from './pickers.ts'
import { chooseSession, inputHistory, projectAt, projects, recentInputs, replay, resumable, sessionList, type ProjectStore, type Receipt } from './session-menu.ts'
import { ChatTerminal, copyReply, editFile, openEditor, readImage } from './terminal-actions.ts'
import { addDirectory, chooseInstructions, permissions } from './workspace-menu.ts'
import { modeAlias, modeChoice, selectMode } from './mode-menu.ts'
import { presetName, presetSetup } from './presets.ts'
import { accent, bad, barColors, bold, expandedBackground, fit, good, header, line, modelTag, muted, pad, plain, prompt, selectTheme, white, wrap } from './style.ts'
import { TranscriptSearch } from './transcript-search.ts'
import { rewindCommand } from './summarize.ts'
import { copyResponse, exportSession, sideQuestion, SideAnswer, terminalHistoryStats, usageRows } from './session-actions.ts'
import { compactionLine, elapsedLabel, setMotion } from './activity.ts'
import { chooseTheme, configHelp, configure, display, scrollSpeed, settingsDialog, type DisplayStore, type SettingsTab } from './preferences.ts'
import { DiffPanel } from './diff-panel.ts'
import { background, jobSummary, live, shellDetail, tasks, waitForShell, type TaskLink } from './tasks.ts'
import { Children, SessionSummary, childName, childRunning, childStatus, conversation, type Child, type Conversation } from './agent-sessions.ts'
import { AgentsView, type SessionRow } from './agents-view.ts'
import { SubagentPanel, childDescription } from './subagent-panel.ts'
import { pluginMenu } from './plugin-menu.ts'
import { Workflows } from './workflows.ts'
import { fastMode, registerFast, type FastRoute } from './fast.ts'
import { baseProvider, fastProvider, isFast } from './model-routes.ts'
import { modelsSchema, registerTiers, type TerminalConfig } from './service-tiers.ts'
import { Quotas } from './quota.ts'
import { initSkill } from './init.ts'
import { label as keyLabel, pressed, Shortcuts } from './keybindings.ts'
import { TranscriptViewport, type Transcript, type TurnPoint } from './transcript.ts'

export const name = 'tui'
export const Config = schema.object({
  grokModels: modelsSchema,
  astraModels: modelsSchema,
  fast: schema.object({
    baseURL: schema.string().pattern(/^http:\/\/127\.0\.0\.1:\d+$/u).required(),
    apiKeyEnv: schema.string().role('credential-ref').required(),
    model: schema.string().required(),
    provider: schema.string().required(),
    contextWindow: schema.number().step(1).min(1).required(),
  }).required(),
})
export const inject = [
  'agents', 'sessions', 'agentDefaultModel', 'sessionQuery', 'llm', 'tools', 'commands',
  'shell', 'sandboxPolicy', 'permissionPresets', 'agentPresets', 'approval', 'userQuestions',
  'attachments', 'jobs', 'skills', 'sessionTitle', 'subagents', 'tokenMeter',
  'storageDomain', 'workingDirectory', 'sessionProjections',
  'credentials', 'piAiProviders', 'deepseekAuth', 'deepseekAccount',
]

const localCommands: Choice[] = [
  { label: '/help', hint: '[命令]', description: '查看快捷键和命令' },
  { label: '/keybindings', description: '编辑终端快捷键' },
  { label: '/config', description: '打开或修改终端设置', hint: '[键=值]' },
  { label: '/theme', description: '选择终端主题' },
  { label: '/color', hint: '[' + barColors.join('|') + ']', description: '设置本次会话的输入框颜色' },
  { label: '/scroll-speed', description: '调整鼠标和触控板的滚动速度' },
  { label: '/focus', description: '在专注视图中收起工具详情' },
  { label: '/cd', hint: '<目录>', description: '切换当前会话的工作目录' },
  { label: '/reload-skills', description: '重新加载工作目录中的技能' },
  { label: '/model', hint: '[模型]', description: '选择模型与推理强度' },
  { label: '/fast', hint: '[on|off]', description: '切换当前模型的 Fast mode' },
  { label: '/init', description: initSkill.description },
  { label: '/mode', hint: '[模式]', description: '切换标准、聊天、PTC、极简或创造模式' },
  { label: '/tools', description: '查看当前模式向模型开放的工具' },
  { label: '/plugin', description: '查看已安装的插件、官方目录和实际加载状态' },
  { label: '/mcp', description: '查看当前模式的 MCP 工具和 Profile 客户端' },
  { label: '/hooks', description: '查看当前 Profile 的事件桥接插件' },
  { label: '/context', hint: '[all]', description: '查看上下文用量、工具和技能' },
  { label: '/background', description: '打开 Agents 视图，管理并行会话' },
  { label: '/agents', description: '查看子代理进度、发送消息或调整模型' },
  { label: '/list-agents', description: '查看本次会话的子代理和其他终端会话' },
  { label: '/subtask', description: '让子代理带着当前上下文处理任务', hint: '<任务>' },
  { label: '/fork', description: '复制当前对话，作为后台会话运行', hint: '[任务]' },
  { label: '/stop', description: '停止当前会话的运行并返回 Agents 视图' },
  { label: '/rename', hint: '[会话标题]', description: '重命名本次会话' },
  { label: '/effort', hint: '[强度]', description: '调整模型推理强度' },
  { label: '/resume', hint: '[会话名称或 ID]', description: '搜索或恢复终端会话' },
  { label: '/branch', hint: '[名称]', description: '从这里创建会话分支' },
  { label: '/export', hint: '[文件名]', description: '导出本次对话到文件或剪贴板' },
  { label: '/usage', description: '查看本次会话的模型用量和活动统计' },
  { label: '/clear', description: '新建会话，可先为原会话命名', hint: '[原会话名称]' },
  { label: '/copy', hint: '[倒数第几条]', description: '复制助手回复' },
  { label: '/diff', description: '查看本次会话、未提交和分支改动' },
  { label: '/tasks', description: '管理后台任务和查看输出' },
  { label: '/workflows', description: '查看当前会话的工作流及子代理' },
  { label: '/permissions', description: '管理当前会话的权限和工作区目录' },
  { label: '/sandbox', description: '查看沙箱配置或切换权限模式' },
  { label: '/add-dir', hint: '[目录]', description: '为本次会话添加写入目录' },
  { label: '/memory', description: '编辑用户指令和项目指令' },
  { label: '/skills', description: '查看可用技能' },
  { label: '/status', description: '查看当前模型、模式和会话' },
  { label: '/exit', description: '退出终端界面' },
]
const commandAliases = new Map([
  ['new', 'clear'], ['reset', 'clear'], ['name', 'rename'], ['continue', 'resume'],
  ['cost', 'usage'], ['stats', 'usage'], ['quit', 'exit'], ['allowed-tools', 'permissions'],
  ['checkpoint', 'rewind'], ['undo', 'rewind'], ['bashes', 'tasks'], ['peers', 'list-agents'], ['bg', 'background'],
])

const descriptions: Record<string, string> = {
  plan: '进入计划模式 · /plan off 退出', permission: '查看或选择权限模式',
  compact: '压缩对话上下文', goal: '管理当前会话目标', feedback: '提交反馈',
}

interface RootSession extends Conversation {
  handle: AgentHandle
  children: Children
  composer: Composer
  diff: DiffPanel
  queue: InputQueue
  settled: Map<JobId, JobSettledData>
  workflows: Workflows
}

class TerminalApp implements Component {
  private readonly terminal = new ChatTerminal()
  private readonly ui = new TuiAltScreen(this.terminal, true, undefined, {
    copyOnSelect: true,
    scrollToEndIndicator: width => this.verbose ? '' :
      width >= 26 ? '      点击回到底部 ↓      ' : width >= 16 ? ' 点击回到底部 ↓ ' : '回到底部 ↓',
    scrollControlStyle: (text, hovered) => (hovered ? expandedBackground : prompt)(white(plain(text))),
    ...(getNativeClipboard()?.setText ? { copySelection: (text: string) => this.copySelection(text) } : {}),
  })
  private readonly version = getDshRuntimeVersion()
  private readonly roots = new Map<SessionId, RootSession>()
  private readonly saved = new Map<SessionId, SessionRow>()
  private board: AgentsView | undefined
  private enteringBoard: string[] | undefined
  private readonly lifetime = new AbortController()
  private current!: RootSession
  private child: Child | undefined
  private readonly panels = new WeakMap<Child, SubagentPanel>()
  private refreshTasks: (() => void) | undefined

  private get handle(): AgentHandle | undefined {
    return this.current?.handle
  }

  private get dialogs(): Dialogs {
    return (this.child ?? this.current).dialogs
  }

  private get transcript(): Transcript {
    return (this.child ?? this.current).transcript
  }

  private get composer(): Composer {
    return this.current.composer
  }

  private readonly editorActions: ComposerActions = {
    cwd: () => this.cwd,
    ignore: () => this.display.global.get().ignore,
    commands: query => this.commands(query),
    arguments: command => this.arguments(command),
    submit: (input, shell) => this.perform(() => this.submit(input, shell)),
    recallQueued: () => this.recallQueued(),
    runningTasks: () => this.operation ? 0 : this.ctx.jobs.list(this.agent.session.id).filter(live).length
      + this.relatedTasks().filter(t => t.running).length,
    tasks: () => this.perform(() => this.submit({ label: '/tasks' }, false)),
    interrupt: () => this.interrupt(),
    exit: () => this.requestExit(),
    history: query => this.perform(() => this.history(query)),
    rewind: () => this.perform(() => this.submit({ label: '/rewind' }, false)),
    image: () => this.pasteImage(),
    edit: text => this.perform(() => this.edit(text)),
    cycle: () => this.perform(() => this.cycleMode()),
    effort: delta => this.adjustEffort(delta),
    models: () => this.perform(() => this.models()),
  }
  private readonly viewport = new TranscriptViewport({
    render: width => this.conversation(width),
    invalidate: () => { this.lines = [] },
    handleMouse: event => {
      if (this.verbose || this.dialogs.active) return
      if (event.type !== 'move' && !(event.type === 'click' && event.button === 'left')) return
      if (this.transcript.pointer(event.type, event.x, event.y - this.headerRows)) return { handled: true, render: true }
    },
  }, { primary: true, follow: 'end' })
  private get diff(): DiffPanel {
    return this.current.diff
  }

  private showConversation(): void {
    const history = new HStack([
      { component: this.viewport, basis: 0, grow: 55, minSize: 1 },
      { component: this.diff.component, basis: 0, grow: 45, minSize: 1,
        visible: v => !this.child && this.diff.open && v.width >= 110 },
    ])
    this.ui.setLayoutRoot(new VStack([
      { component: history, basis: 0, grow: 1, minSize: 1 },
      { component: this, basis: 'auto', shrink: 1, minSize: 1 },
    ], { gap: 1 }))
  }

  private projects!: ProjectStore
  private display!: DisplayStore
  private scheme: 'light' | 'dark' = 'dark'
  private focusMode = false
  private shortcuts!: Shortcuts
  private modelInfo: LlmResolvedModelInfo | undefined
  private pressure: { revision: number; tokens: number; capacity: number | undefined } | undefined
  private verbose = false
  private printed = false
  private transcriptKeys = false
  private searching: { field: Input; previous: TranscriptSearch | undefined; offset: number } | undefined
  private search: TranscriptSearch | undefined
  private lines: string[] = []
  private headerRows = 0
  private skills: Choice[] = []
  private modes: Choice[] = []
  private showTasks = false
  private prefixTime = 0
  private readonly backgroundWrites = new Set<Promise<void>>()
  private editorOffset = 0
  private timer: NodeJS.Timeout | undefined
  private operation: AbortController | undefined
  private sideAnswer: SideAnswer | undefined
  private active = false
  private disposed = false
  private readonly quotas: Quotas

  constructor(private readonly ctx: Context, private readonly requestExit: () => void,
    private readonly fast: FastRoute) {
    this.quotas = new Quotas(ctx, this.lifetime.signal, () => this.redraw())
  }

  private get agent(): Agent {
    return this.handle!.agent
  }

  private get currentMode(): string {
    return this.ctx.agentPresets.composedPreset(this.agent.ctx)!
  }

  private get cwd(): string {
    return this.ctx.workingDirectory.get(this.agent.session)
  }

  private get planning() {
    return this.ctx.agentPresets.serviceFor(this.agent, 'planMode')
  }

  private owner(id: SessionId) {
    const root = this.roots.get(id)
    if (root) return { root, child: undefined }
    for (const parent of this.roots.values()) {
      const child = parent.children.members.get(id)
      if (child) return { root: parent, child }
    }
  }

  private request<T>(view: Conversation, request: object, kind: '等待审批' | '等待回答', text: string, open: () => Promise<T>): Promise<T> {
    if (this.active) this.terminal.notify(this.display.global.get().notifChannel, kind)
    view.requests.set(request, kind + ' · ' + plain(text))
    this.refreshTasks?.()
    return open().finally(() => {
      view.requests.delete(request)
      this.refreshTasks?.()
      this.redraw()
    })
  }

  async start(resume?: string, latest = false, fork = false): Promise<void> {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('请在交互式终端中启动 dsh')
    const ctx = this.ctx
    this.projects = await ctx.storageDomain.open(projects)
    this.display = await ctx.storageDomain.open(display)
    this.modes = (await this.ctx.agentPresets.list()).map(modeChoice)
    let id: SessionId | undefined
    if (latest) {
      const project = await projectAt(process.cwd())
      id = (await sessionList(ctx, this.projects)).find(e => e.project.common === project.common)?.id
      if (!id) throw new Error('当前项目暂无可继续的终端会话')
    } else if (resume?.startsWith('tui-')) id = SessionId(resume)
    await this.attach(id)
    if (this.disposed) return
    this.applyPreferences()
    this.shortcuts = new Shortcuts(join(ctx.get('dshHomePath')!('tui'), 'keybindings.json'))
    try {
      await this.shortcuts.load()
    } catch (error) {
      this.transcript.note('快捷键加载失败 · /keybindings 可修改 · ' + String(error), true)
    }
    ctx.effect(() => () => this.shortcuts.dispose())
    ctx.effect(() => ctx.commands.register(rewindCommand(ctx)))
    ctx.effect(() => ctx.commands.register(sideQuestion(ctx, delta => this.sideAnswer?.append(delta))))
    ctx.effect(() => ctx.jobs.attachController('tui'))
    ctx.on('session/event', (session, event) => {
      if (event.type === 'session/title') this.saved.delete(session.id)
      const owner = this.owner(session.id)
      if (!owner) return
      const { root, child } = owner
      if (event.type === 'subagent/catalog') root.children.catalog(child, event)
      if (child) root.children.push(child, event)
      else {
        root.transcript.push(event)
        root.summary.record(event)
        root.workflows.record(event)
      }
      if (event.type === 'turn/start' || event.type === 'turn/end' || event.type === 'subagent/catalog'
        || event.type === 'model/selection' || event.type === 'session/title' || event.type === 'tool/call'
        || event.type === 'assistant/message') this.refreshTasks?.()
      if (event.type === 'compaction/start' || event.type === 'compaction/end' || event.type === 'subagent/catalog') this.animate()
      if (event.type === 'turn/end' && this.active && !['aborted', 'interrupted'].includes(event.data.reason.kind)) {
        this.terminal.notify(this.display.global.get().notifChannel, '本轮已结束')
      }
      if (root === this.current && child === this.child && (event.type === 'turn/start' || this.timer)) this.holdReadingPosition()
      if (event.type === 'turn/end' || event.type === 'job/settled') {
        if (!child && event.type === 'job/settled' && event.data.owner === session.id) root.settled.set(event.data.jobId, event.data)
        if (root === this.current) this.refreshFiles()
        else root.composer.refreshPaths()
      }
      this.redraw()
      if (child) return
      if (event.type === 'workspace-root/change') {
        root.composer.changeDirectory()
        const shown = root.diff.open
        const cwd = this.ctx.workingDirectory.get(session)
        root.diff.begin(cwd, event.time)
        if (shown) this.perform(() => root.diff.refresh(cwd))
        if (root === this.current) {
          this.perform(() => this.refreshSkills())
        }
      }
      if (event.type === 'session/title' || event.type === 'turn/start' || event.type === 'workspace-root/change') {
        const cwd = this.ctx.workingDirectory.get(session)
        this.perform(async () => {
          await this.projects.table('sessions').put(session.id, await projectAt(cwd))
        })
      }
    })
    ctx.on('agent/assistant-stream', ({ agent, frame }) => {
      const owner = this.owner(agent.session.id)
      if (!owner) return
      const view = owner.child ?? owner.root
      if (view === (this.child ?? this.current)) this.holdReadingPosition()
      view.transcript.stream(frame)
      this.redraw()
    })
    ctx.on('agent/status', ({ agent, status }) => {
      const owner = this.owner(agent.session.id)
      if (!owner) return
      if (!owner.child && status === 'idle' && !this.disposed) owner.root.queue.dispatch()
      this.animate()
    })
    ctx.on('subagent/start', info => {
      const child = this.owner(info.id)?.child
      if (!child) return
      child.summary.state = '运行中'
      this.refreshTasks?.()
      this.animate()
    })
    ctx.on('subagent/end', info => {
      const owner = this.owner(info.id)
      if (!owner?.child) return
      owner.root.children.settled(owner.child, info)
      this.refreshTasks?.()
      this.animate()
    })
    ctx.on('approval/request', (req, next) => {
      const owner = this.owner(req.agent.session.id)
      if (!owner) return next()
      const view = owner.child ?? owner.root
      return this.request(view, req, '等待审批', req.toolName, () => approve(view.dialogs, req, view.transcript))
    })
    ctx.on('user-questions/request', (req, next) => {
      if (!req.agent) return next()
      const owner = this.owner(req.agent.session.id)
      if (!owner) return next()
      const view = owner.child ?? owner.root
      return this.request(view, req, '等待回答', req.questions[0]!.question, () =>
        ask(view.dialogs, req, input => this.perform(() => this.edit(input.getValue(), false, input)),
          text => owner.root.composer.recover({ label: text }, '已保留自填内容，按 ↑ 取回')))
    })
    // 分屏缩放会裁掉输入区，尺寸恢复时 Node 也可能合并 resize。收到信号后立即重排整屏。
    if (process.platform !== 'win32') ctx.effect(() => {
      const onResize = () => {
        if (this.active) this.ui.requestRender(true)
      }
      process.on('SIGWINCH', onResize)
      return () => {
        process.off('SIGWINCH', onResize)
      }
    })
    // DSH 的模型目录直接写 stderr。全屏期间让诊断内容随会话绘制，保持光标位置。
    if (process.stderr.isTTY) ctx.effect(() => {
      const { error, warn } = console
      const log = (...args: unknown[]) => {
        if (!this.active) return error(...args)
        this.transcript.diagnostic(format(...args))
        this.redraw()
      }
      const warning = (...args: unknown[]) => {
        if (!this.active) return warn(...args)
        this.transcript.note(format(...args), true)
        this.redraw()
      }
      console.error = log
      console.warn = warning
      return () => {
        if (console.error === log) console.error = error
        if (console.warn === warning) console.warn = warn
      }
    })
    this.ui.setFocus(this)
    this.ui.setSuspendSignalHandler(() => this.suspend())
    ctx.effect(() => this.ui.onTerminalColorSchemeChange(scheme => this.updateScheme(scheme)))
    this.ui.setTerminalColorSchemeNotifications(true)
    this.active = true
    this.ui.start()
    void this.ui.queryTerminalColors({ timeoutMs: 200 }).then(({ background }) => {
      if (background && this.active) {
        const brightness = 0.2126 * background.r + 0.7152 * background.g + 0.0722 * background.b
        this.updateScheme(brightness > 150 ? 'light' : 'dark')
      }
    })
    this.animate()
    if (resume !== undefined && !id) {
      const selected = await chooseSession(ctx, this.agent, this.dialogs, this.projects, this.display.global.get(), resume)
      if (!selected) return
      await this.attach(selected)
    }
    if (fork) await this.branch()
    if (resume === undefined && !latest && this.display.global.get().defaultToAgentsView) await this.openBoard(true)
    this.redraw()
  }

  private async openSession(id?: SessionId, point?: Pick<TurnPoint, 'at'>, mode?: string,
    cwd = this.handle ? this.cwd : process.cwd()): Promise<RootSession> {
    const existing = id && this.roots.get(id)
    if (existing) return existing
    const agentOptions = (point || mode ? this.handle?.agent.model.current() : undefined) ?? this.ctx.agentDefaultModel.currentSelection()
    const setup = presetSetup(this.ctx)
    if (id) {
      const record = (await this.ctx.sessionQuery.listSessions()).find(row => row.header.id === id)
      if (!record || !resumable(record.header)) {
        throw new Error('找不到这个终端会话')
      }
    }
    const sessionId = id ?? SessionId('tui-' + randomUUID())
    let next: AgentHandle
    if (id) {
      next = await this.ctx.agents.resume({ resumeSessionId: id, agentOptions, setup })
    } else if (point?.at !== undefined) {
      const child = await this.agent.session.readonlyView().fork(sessionId, { at: point.at, meta: { cwd, agentPreset: this.currentMode } })
      next = await this.ctx.agents.createFromData(child, { mode: 'create', agentOptions, setup })
      next.agent.inbox.clear()
    } else {
      const preset = await this.ctx.agentPresets.resolve(point ? this.currentMode : mode)
      if (preset.broken) throw new Error(preset.broken)
      next = await this.ctx.agents.create({ sessionId, meta: { cwd, agentPreset: preset.id }, agentOptions, setup })
    }
    const root: RootSession = {
      ...conversation(this.ctx, next.agent, this.display, () => this.redraw()),
      handle: next, composer: new Composer(this.ui, this.editorActions), settled: new Map(), workflows: new Workflows(),
      diff: new DiffPanel(() => this.terminal.rows, () => root.transcript, () => root.composer.patches,
        () => this.redraw(), error => root.transcript.note(plain(String(error)), true)),
      queue: new InputQueue(next.agent, shell => this.shell(root, shell).catch((error: unknown) => {
        root.transcript.note(error instanceof Error ? error.message : String(error), true)
      }), () => this.animate()),
      children: new Children(this.ctx, next.agent, this.display, () => this.redraw()),
    }
    try {
      if (id) await this.ctx.workingDirectory.ensure(next.agent)
      root.diff.begin(this.ctx.workingDirectory.get(next.agent.session), next.agent.session.header.createdAt)
      if (id || point) {
        const events = await next.agent.session.readEvents()
        root.settled = replay(root.transcript, this.projects, sessionId, events)
        const forked = this.projects.table('agents').get(sessionId)?.forkOf
        for (const event of events) {
          if (!forked || next.agent.session.isOwnSeq(event.seq)) root.summary.record(event)
          if (next.agent.session.isOwnSeq(event.seq)) root.workflows.record(event, true)
        }
        const shell = this.projects.table('receipts').get(sessionId)?.findLast(item => item.label.startsWith('!'))
        if (shell) root.summary.local(shell)
        root.composer.resetHistory(inputHistory(events, this.projects.table('commands').get(sessionId)))
        if (id && events.some(event => event.type === 'subagent/catalog')) {
          await root.children.restore(this.lifetime.signal)
        }
      }
      this.lifetime.signal.throwIfAborted()
    } catch (error) {
      root.diff.dispose()
      root.composer.dispose()
      await next.dispose()
      throw error
    }
    this.roots.set(sessionId, root)
    this.saved.delete(sessionId)
    return root
  }

  private async closeSession(root: RootSession, replace = false): Promise<void> {
    this.roots.delete(root.handle.agent.session.id)
    // 整组停止时先关闭子代理入口。DSH 会记录结束通知，保持主代理休眠。
    const draining = this.ctx.subagents.drainDescendants([root.handle.agent])
    try {
      root.dialogs.closeAll()
      root.children.dispose()
      root.composer.dispose()
      root.diff.dispose()
      const closing = [draining, root.queue.close()]
      if (replace) closing.push(this.replaceCurrent(root))
      await Promise.all(closing)
    } finally {
      await root.handle.dispose()
    }
    this.animate()
  }

  private async attach(id?: SessionId, point?: Pick<TurnPoint, 'at'>, mode?: string): Promise<void> {
    if (this.current && (this.agent.status === 'running' || this.current.queue.foreground)) throw new Error('请等本轮结束，或按 Esc 中断')
    const next = await this.openSession(id, point, mode)
    await this.switchSession(next)
  }

  private async switchSession(next: RootSession, child?: Child): Promise<void> {
    const previous = this.current
    this.focusSession(next, child)
    if (previous && previous !== next && !this.projects.table('agents').get(previous.handle.agent.session.id)) {
      await this.closeSession(previous)
    }
  }

  private focusSession(next: RootSession, child?: Child): void {
    if (this.current) {
      const previous = this.child ?? this.current
      previous.offset = this.viewport.isFollowingEnd ? undefined : this.viewport.scrollTop
    }
    this.current = next
    this.board = undefined
    this.child = child
    if (child && !this.panels.has(child)) {
      this.panels.set(child, new SubagentPanel(this.ctx, this.ui, next.children, child, this.quotas, this.lifetime.signal))
    }
    this.pressure = undefined
    this.transcript.configure(this.display.global.get(), this.focusMode)
    this.showConversation()
    this.showTasks = false
    this.prefixTime = 0
    this.composer.setVim(this.display.global.get().editor === 'vim')
    const { offset } = child ?? next
    if (offset === undefined) this.viewport.scrollToEnd()
    else {
      this.viewport.scrollTo(offset, { disableFollow: true })
      this.viewport.reflowTop = offset
    }
    this.ui.resetTextSelection()
    this.animate()
    this.updateModel()
    this.perform(() => this.refreshSkills())
  }

  private async branch(title?: string): Promise<void> {
    const source = this.agent.session
    const original = await this.ctx.sessionQuery.readTitle(source.id)
    await this.attach(undefined, { at: SessionSeq(source.seq - 1) })
    const name = this.ctx.sessionTitle.rename(this.agent.session, title || (original?.title ?? '当前对话') + ' · 分支')
    this.transcript.note('已创建会话分支「' + name.title + '」· /resume 返回原会话')
  }

  private relatedTasks(peers = false): TaskLink[] {
    const root = this.current
    const links = [...root.children.members.values()].map((child): TaskLink => ({
      id: child.entry.id,
      label: '@' + childName(child) + (child.entry.kind === 'child' && child.entry.label ? '  ' + plain(child.entry.label) : ''),
      description: childDescription(child),
      running: childRunning(child),
      preview: width => child.transcript.render(width, false),
      open: () => this.focusSession(root, child),
      ...(childRunning(child) && { stop: () => root.children.interrupt(child) }),
    }))
    for (const other of this.roots.values()) {
      if (other === root) continue
      const { agent } = other.handle
      const id = agent.session.id
      const fork = this.projects.table('agents').get(id)?.forkOf === root.handle.agent.session.id
      if (!fork && !peers) continue
      links.push({
        id, label: (fork ? '⑂ ' : '会话 · ') + this.sessionName(other),
        description: other.requests.values().next().value ?? other.summary.state + ' · ' + other.summary.detail,
        running: agent.status === 'running' || other.summary.state === '等待输入',
        preview: width => other.transcript.render(width, false),
        open: () => this.focusSession(other),
        ...(agent.status === 'running' && { stop: () => agent.cancel({ kind: 'user' }, { keepInbox: true }) }),
      })
    }
    return links
  }

  private sessionName(root: RootSession): string {
    return plain(this.ctx.sessionTitle.get(root.handle.agent.session)?.title || root.summary.first || '新会话')
  }

  private newSessionPolicy(session: Agent['session']): void {
    const policy = this.ctx.permissionPresets
    const inherited = policy.current(this.agent.session)
    if (inherited === 'read-only' || (inherited !== 'danger-full-access' && policy.current(session) === 'danger-full-access')) {
      policy.set(session, inherited)
    }
  }

  private async remember(root: RootSession, forkOf?: SessionId): Promise<void> {
    const table = this.projects.table('agents')
    const id = root.handle.agent.session.id
    if (!table.get(id)) await table.put(id, { pinned: false, ...(forkOf && { forkOf }) })
  }

  private async loadBoard(): Promise<void> {
    const table = this.projects.table('agents')
    const archived = this.projects.table('archived')
    const pending = [...table.keys()].filter(id => !this.roots.has(id) && !this.saved.has(id) && !archived.get(id))
    if (!pending.length) return
    const available = new Set((await this.ctx.sessionQuery.listSessions())
      .filter(row => resumable(row.header) && row.formatStatus !== 'migration-required').map(row => row.header.id))
    for (const id of pending) {
      if (!available.has(id)) continue
      const { session: header, events, inheritedEventCount } = await this.ctx.sessionQuery.readSession(id)
      const summary = new SessionSummary()
      for (let i = table.get(id)?.forkOf ? inheritedEventCount : 0; i < events.length; i++) summary.record(events[i]!)
      const title = foldSessionTitle(events)?.title
      const shell = this.projects.table('receipts').get(id)?.findLast(item => item.label.startsWith('!'))
      if (shell) summary.local(shell)
      if (!title && !summary.first && !shell && !table.get(id)?.pinned && !events.some(e => e.type === 'subagent/catalog')) continue
      const move = events.findLast(e => e.type === 'workspace-root/change')
      this.saved.set(id, {
        id, label: plain(title || summary.first || shell?.label || '新会话'), cwd: move?.data.cwd ?? header.cwd!,
        status: summary.state, detail: summary.detail, started: summary.started, updated: summary.updated || header.createdAt,
      })
    }
  }

  private pendingView(root: RootSession): Conversation | undefined {
    if (root.requests.size) return root
    return [...root.children.members.values()].find(c => c.requests.size)
  }

  private boardRows(): SessionRow[] {
    const rows = [...this.saved.values()].filter(row => !this.projects.table('archived').get(row.id))
    for (const root of this.roots.values()) {
      const { agent } = root.handle
      const { session } = agent
      if (!this.projects.table('agents').get(session.id)) continue
      const pending = this.pendingView(root)
      const children = [...root.children.members.values()].filter(childRunning)
      const job = this.ctx.jobs.list(session.id).find(live)
      const busy = agent.status === 'running' || children.length || job || root.queue.foreground
      const { summary } = root
      const message = pending?.requests.values().next().value
      const activity = root.queue.foreground?.command ?? (children.length ? children.length + ' 个子代理运行中' : job ? plain(job.label) : '')
      rows.push({
        id: session.id, label: this.sessionName(root), cwd: this.ctx.workingDirectory.get(session),
        status: pending ? '等待输入' : busy ? '运行中' : summary.state,
        detail: message || activity || summary.detail, started: summary.started, updated: summary.updated || session.header.createdAt,
        pending: pending?.dialogs,
      })
    }
    return rows.sort((a, b) => b.updated - a.updated)
  }

  private async replaceCurrent(root: RootSession): Promise<void> {
    if (root !== this.current) return
    const next = await this.openSession(undefined, undefined, this.currentMode)
    this.newSessionPolicy(next.handle.agent.session)
    this.current = next
  }

  private async stopSession(id: SessionId): Promise<void> {
    const root = this.roots.get(id)
    if (!root) return
    const agent = root.handle.agent
    const children = this.ctx.subagents.capacityOf(agent).running
    root.queue.stop()
    if (agent.status === 'running') agent.cancel({ kind: 'user' }, { keepInbox: true })
    for (const job of this.ctx.jobs.list(id)) {
      if (job.status === 'running') this.ctx.jobs.kill(job.id, id, '用户停止')
    }
    if (children) {
      const row: SessionRow = {
        id, label: this.sessionName(root), cwd: this.ctx.workingDirectory.get(agent.session),
        status: '已中断', detail: '', started: root.summary.started, updated: Date.now(),
      }
      // drainDescendants 在此实例的剩余生命周期内拒绝新委派。再次打开时用原会话 ID 恢复。
      await this.closeSession(root, true)
      this.saved.set(id, row)
    }
  }

  private async sendTo(root: RootSession, input: Prompt): Promise<void> {
    if (input.parts) {
      const { provider, model } = root.handle.agent.model.current()!
      const info = await this.ctx.llm.resolveModelInfo(provider, model, this.lifetime.signal)
      if (!info.inputModalities?.includes('image')) throw new Error('请先选择支持图片的模型')
    }
    const content = input.parts ? await this.ctx.attachments.admitPromptContent(input.parts) : [{ type: 'text' as const, text: input.label }]
    root.composer.addHistory(messagePrompt(content))
    root.queue.submit(createUserMessage({ content, source: { kind: 'user' } }))
  }

  private async backgroundSession(input: Prompt | undefined, fork: boolean, cwd = this.cwd): Promise<RootSession> {
    const parent = this.agent
    const at = fork ? (await parent.session.readEvents()).findLast(e => e.type === 'turn/end')?.seq : undefined
    if (fork && at === undefined) throw new Error('请先完成一轮对话')
    const next = await this.openSession(undefined, at === undefined ? undefined : { at }, this.currentMode, cwd)
    try {
      const { session } = next.handle.agent
      if (fork) {
        this.ctx.sessionTitle.rename(session, this.sessionName(this.current) + ' ⑂')
        next.summary.state = '等待输入'
        next.summary.started = 0
        next.summary.updated = session.header.createdAt
        next.summary.detail = ''
      }
      this.newSessionPolicy(session)
      await this.remember(next, fork ? parent.session.id : undefined)
      if (input) await this.sendTo(next, input)
      return next
    } catch (error) {
      await this.closeSession(next)
      throw error
    }
  }

  private async openBoard(initial = false): Promise<void> {
    const current = this.current
    const id = this.agent.session.id
    const keys: string[] = []
    this.enteringBoard = keys
    try {
      if (!initial) await this.remember(current)
      await this.loadBoard()
    } finally {
      this.enteringBoard = undefined
    }
    if (this.disposed || current !== this.current) return
    this.board = new AgentsView(this.ui, this.projects, this.display, {
      rows: () => this.boardRows(),
      forward: key => {
        if (!this.disposed && (this.board || !this.dialogs.active)) this.handleInput(key)
      },
      commands: query => this.commands(query),
      isCommand: text => !!this.resolveCommand(text),
      open: async target => {
        const root = target ? await this.openSession(target) : this.current
        const child = [...root.children.members.values()].find(c => c.requests.size)
        await this.switchSession(root, root.requests.size ? undefined : child)
      },
      newSession: async (input, cwd) => (await this.backgroundSession(input, false, cwd)).handle.agent.session.id,
      reply: async (target, input) => this.sendTo(await this.openSession(target), input),
      rename: async (target, name) => {
        const { session } = (await this.openSession(target)).handle.agent
        this.ctx.sessionTitle.rename(session, name)
        await this.ctx.sessions.flush(session)
      },
      command: async text => {
        this.focusSession(this.current)
        await this.submit({ label: text }, false)
      },
      remove: async target => {
        const root = this.roots.get(target)
        await this.projects.table('agents').delete(target)
        this.saved.delete(target)
        if (root) await this.closeSession(root, true)
      },
      stop: target => this.stopSession(target),
      exit: this.requestExit,
    }, id, { version: this.version, model: modelTag(this.agent.model.current()!), cwd: this.cwd })
    this.ui.resetTextSelection()
    this.ui.setLayoutRoot(this)
    for (const key of keys) this.handleInput(key)
    this.ui.requestRender(true)
  }

  private async agents(peers: boolean, signal: AbortSignal): Promise<void> {
    let choices = this.relatedTasks(peers)
    const active = this.child?.entry.id
    const list = this.dialogs.open({
      title: (peers ? '代理和会话' : '子代理') + ' · ' + this.sessionName(this.current),
      initial: Math.max(0, choices.findIndex(c => c.id === active)),
      get items() { return choices },
      get search() { return choices.length ? '搜索名称、任务或状态' : undefined },
      searchOnType: true, stacked: true,
      description: () => choices.length ? [] : ['当前会话暂无子代理。', this.ctx.tools.get('subagent_fork', this.agent)
        ? '用 /subtask <任务> 委派，或用 /background 管理并行会话。' : '切换到标准模式后可用 /subtask 委派任务。'],
      action(key, i, searching) {
        if (searching) return false
        if (key === 'x' && choices[i]?.stop) {
          choices[i].stop()
          return true
        }
        return key === 'f' || key === ' ' ? 'submit' : false
      },
      footer: (i, searching) => searching ? '↑/↓ 选择 · Enter 打开 · Esc 取消搜索' :
        (choices.length ? '↑/↓ 选择 · Enter 查看和回复 · ' + (choices[i]?.stop ? 'x 中断 · ' : '') + '/ 搜索 · ' : '') + 'Esc 返回',
    }, signal)
    const picker = this.dialogs.active!
    this.refreshTasks = () => {
      const id = choices[picker.index]?.id
      choices = this.relatedTasks(peers)
      picker.refreshChoices(true, choices.findIndex(c => c.id === id))
    }
    const answer = await list.finally(() => { this.refreshTasks = undefined })
    if (answer) choices[answer.index]?.open()
  }

  private async refreshSkills(): Promise<void> {
    const owner = this.agent
    const mode = this.currentMode
    this.skills = []
    if (mode === 'minimal' || mode === 'chat') return
    const cwd = this.cwd
    const skills = await this.ctx.skills.list({ scope: owner, cwd })
    if (this.handle?.agent !== owner || this.currentMode !== mode || cwd !== this.cwd) return
    this.skills = skills.filter(s => s.invocation.userInvocable).map(s => ({
      label: '/' + s.name, description: s.description, hint: '[说明]',
    }))
  }

  private refreshFiles(): void {
    this.composer.refreshPaths()
    if (this.diff.open) this.perform(() => this.diff.refresh(this.cwd))
  }

  private updateModel(): void {
    const { model, provider } = this.agent.model.current()!
    this.modelInfo = undefined
    void this.ctx.llm.resolveModelInfo(provider, model).then(info => {
      const selected = this.handle?.agent.model.current()
      if (selected?.model === model && selected.provider === provider) this.modelInfo = info
      this.redraw()
    }).catch(error => this.failure(error))
  }

  private redraw(): void {
    if (this.active) this.ui.requestRender()
  }

  private failure(error: unknown): void {
    if (this.disposed) return
    this.transcript.note(error instanceof Error ? error.message : String(error), true)
    this.redraw()
  }

  private animate(): void {
    if (this.disposed) return
    const busy = [...this.roots.values()].some(root => root.handle.agent.status === 'running' || root.queue.foreground || root.summary.compacting !== undefined
      || [...root.children.members.values()].some(childRunning))
    if (this.active) this.terminal.setProgress(this.display.global.get().terminalProgress && busy)
    if (busy && !this.timer) this.timer = setInterval(() => this.redraw(), 100)
    if (!busy && this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    this.redraw()
  }

  private usage() {
    const session = this.agent.session
    if (this.pressure?.revision !== session.seq) {
      const { contextPressure } = this.ctx.sessionProjections.getProjections(session, ['contextPressure']).values
      this.pressure = { revision: session.seq, tokens: contextPressure?.projectedTokens ?? contextPressure?.pressureTokens ?? this.transcript.usage,
        capacity: contextPressure?.contextWindow }
    }
    return { used: this.pressure.tokens, capacity: this.modelInfo?.context?.contextWindow ?? this.pressure.capacity }
  }

  private status() {
    const current = this.agent.model.current()!
    const info = this.modelInfo
    const effort = current.reasoningEffort ?? info?.reasoning?.defaultEffort
    const { used, capacity } = this.usage()
    const remaining = capacity && used
      ? 'ctx ' + Math.max(0, Math.floor(100 - used * 100 / capacity)) + '%' : ''
    const model = current.provider === fastProvider
      ? accent('↯ Fast') + ' · ' + plain(this.fast.provider + ' · ' + current.model.split('/').at(-1))
      : (isFast(current) ? accent('↯ Fast') + ' · ' : '') + plain(modelTag(current))
    const preset = this.ctx.permissionPresets.current(this.agent.session)
    const plan = this.planning?.get(this.agent)
    const permission = (plan?.pending ?? plan?.active) ? accent('⏸ 计划模式') :
      preset === 'workspace-write' ? good('⏵ 工作区写入') : preset === 'read-only' ? accent('⏸ 只读') :
      preset === 'danger-full-access' ? bad('⚠ 完全访问') : plain(preset)
    const mode = accent(presetName(this.currentMode)) + muted(' /mode') + ' · ' + permission
    return { model, remaining, mode, effort, quota: this.quotas.get(current),
      busy: this.agent.status === 'running' || !!this.current.queue.foreground || !!this.operation }
  }

  private commands(query = ''): Choice[] {
    const alias = modeAlias(query, this.modes)
    if (alias) return [{ label: '/' + query, description: '切换到' + alias.label, value: '/mode ' + alias.value }]
    if (query === '模式') return [{ label: '/模式', description: '选择 Agent 模式', value: '/mode' }]
    const commands = [...localCommands, ...this.ctx.commands.list(this.agent).map(item => ({
      label: '/' + item.name, description: descriptions[item.name] ?? item.description, hint: item.input?.hint,
    }))]
    const names = new Set(commands.map(c => c.label))
    const matches: Choice[] = []
    if (query) {
      for (const [name, target] of commandAliases) {
        if (!name.startsWith(query)) continue
        const item = commands.find(c => c.label === '/' + target)!
        const match = { ...item, label: item.label + ' (' + name + ')', value: '/' + name }
        if (query === name) return [match]
        matches.push(match)
      }
    }
    return [...commands, ...matches, ...this.skills.filter(s => !names.has(s.label) && !commandAliases.has(s.label.slice(1)))]
  }

  private async arguments(command: string): Promise<Choice[]> {
    if (command === '/color') return barColors.map(label => ({ label }))
    if (command === '/mode') return this.modes
    if (command === '/effort') return this.modelInfo?.reasoning?.efforts.map(e => ({ label: e.id, description: e.name })) ?? []
    if (command === '/permission') return this.ctx.permissionPresets.catalog().options.map(p => ({ label: p.value, description: p.description }))
    const models = await availableModels(this.ctx, this.agent.model.current()!)
    return models.map(m => {
      const label = modelTag(m)
      return { label, value: m.provider + '/' + label, description: m.name + ' · ' + m.provider }
    })
  }

  private async rewind(signal: AbortSignal): Promise<void> {
    if (this.agent.status === 'running') return this.composer.flash('请先按 Esc 中断当前回复')
    const choice = await chooseTurn(this.dialogs, this.transcript.points)
    if (!choice) return
    if (choice.summary) {
      const command = ['/rewind', choice.summary, choice.point.seq, choice.instructions].filter(v => v !== undefined).join(' ')
      await this.ctx.commands.execute(this.agent, command, [], signal)
      return
    }
    if (choice.fork) await this.attach(undefined, choice.point)
    this.composer.recall(choice.point.prompt)
  }

  private async pasteImage(): Promise<DraftImage> {
    if (!this.modelInfo?.inputModalities?.includes('image')) throw new Error('请先选择支持图片的模型')
    return readImage()
  }

  private async copySelection(text: string): Promise<true | string> {
    try {
      await copyReply(text)
    } catch (error) {
      return '复制失败 · ' + plain(error instanceof Error ? error.message : String(error))
    }
    if (!this.active) return true
    const lines = text.split('\n').length
    const amount = lines > 1 ? lines + ' 行' : Array.from(text).length + ' 个字符'
    const notice = '已复制到剪贴板 · ' + amount
    if (this.verbose || this.dialogs.active) this.ui.flash(notice)
    else this.composer.flash(notice, 1800, 'above')
    return true
  }

  private async edit(text: string, transcript = false, answer?: Input): Promise<void> {
    await this.externalEditor(async () => {
      const home = this.ctx.get('dshHomePath')!
      const context = !transcript && !answer && this.display.global.get().externalEditorContext ? this.transcript.responses.at(-1) : undefined
      const edited = await openEditor(text, home('cache'), transcript, context)
      if (transcript) return
      const result = plain(edited).replace(/\n$/u, '')
      if (answer) answer.setValue(result.replaceAll('\n', ' '))
      else this.composer.setText(result)
    })
  }

  private async externalEditor(open: () => Promise<void>): Promise<void> {
    this.ui.stop({ preserveScreen: true })
    this.active = false
    try {
      await open()
    } finally {
      this.restoreTerminal()
    }
  }

  private restoreTerminal(): void {
    if (this.disposed) return
    this.active = true
    this.ui.start()
    this.animate()
    this.ui.requestRender(true)
  }

  private suspend(): void {
    if (process.platform === 'win32') return
    this.ui.stop({ preserveScreen: true })
    this.active = false
    process.once('SIGCONT', () => this.restoreTerminal())
    process.kill(process.pid, 'SIGTSTP')
  }

  private async history(query: string): Promise<void> {
    const recent = recentInputs(this.composer.entries)
    const all = [...recent]
    const project = [...recent]
    const scopes = [
      { name: '全部终端会话', entries: all },
      { name: '本次会话', entries: recent },
      { name: '当前项目', entries: project },
    ]
    let scope = 0
    const result = this.dialogs.open({
      get title() { return '搜索输入记录 · ' + scopes[scope]!.name },
      get items() { return scopes[scope]!.entries },
      nextScope: () => { scope = (scope + 1) % scopes.length },
      search: '搜索历史输入', initialText: query, pageSize: 8,
      footer: () => '↑/↓ 选择 · Ctrl+S 切换范围 · Enter 使用 · Esc 返回',
    })
    const dialog = this.dialogs.active!
    if (query) dialog.refreshChoices()
    const current = this.agent.session.id
    // 先显示当前输入。读取其他终端会话时只提取用户本人发出的消息。
    this.perform(async () => {
      const root = await projectAt(this.cwd)
      const sessions = this.projects.table('sessions')
      const commands = this.projects.table('commands')
      for (const { header, formatStatus } of await this.ctx.sessionQuery.listSessions()) {
        if (this.dialogs.active !== dialog) return
        if (header.id === current || !resumable(header) || formatStatus === 'migration-required') continue
        const { events, inheritedEventCount } = await this.ctx.sessionQuery.readSession(header.id)
        const items = inputHistory(events.slice(inheritedEventCount), commands.get(header.id))
        all.push(...items)
        if (header.cwd === this.cwd || sessions.get(header.id)?.common === root.common) project.push(...items)
      }
      if (this.dialogs.active !== dialog) return
      scopes[0]!.entries = recentInputs(all)
      scopes[2]!.entries = recentInputs(project)
      dialog.refreshChoices()
    })
    const answer = await result
    if (answer) this.composer.recall(scopes[scope]!.entries[answer.index]!)
  }

  private updateScheme(scheme: 'light' | 'dark'): void {
    if (scheme === this.scheme) return
    this.scheme = scheme
    if (this.display.global.get().theme === 'auto') {
      selectTheme('auto', scheme, this.display.global.get().syntax)
      this.ui.requestRender(true)
    }
  }

  private holdReadingPosition(): void {
    if (this.viewport.isFollowingEnd && !this.display.global.get().autoScroll) {
      this.viewport.scrollTo(this.viewport.scrollTop, { disableFollow: true })
    }
  }

  private applyPreferences(previousAutoScroll = true): void {
    const prefs = this.display.global.get()
    if (!previousAutoScroll && prefs.autoScroll) this.viewport.scrollToEnd()
    this.ui.setWheelScrollLines(prefs.speed)
    this.composer.setVim(prefs.editor === 'vim')
    this.ui.setCopyOnSelect(prefs.copy)
    selectTheme(prefs.theme, this.scheme, prefs.syntax)
    setMotion(prefs.motion)
    if (this.active) {
      this.animate()
      this.composer.refreshPaths()
      this.transcript.configure(prefs, this.focusMode)
      this.ui.requestRender(true)
    }
  }

  private async displayPicker(setting: 'theme' | 'speed'): Promise<void> {
    const prefs = this.display.global.get()
    const next = setting === 'speed'
      ? { ...prefs, speed: await scrollSpeed(this.dialogs, this.ui, prefs.speed) }
      : { ...prefs, ...await chooseTheme(this.dialogs, prefs, (theme, syntax) => selectTheme(theme, this.scheme, syntax)) }
    try {
      if (next[setting] !== prefs[setting] || next.syntax !== prefs.syntax) await this.display.global.set(next)
    } finally {
      if (!this.disposed) this.applyPreferences()
    }
  }

  private async settings(tab: SettingsTab, signal: AbortSignal): Promise<void> {
    let selection: { index: number; query: string } | undefined
    const close = new AbortController()
    const active = AbortSignal.any([signal, close.signal])
    let currentUsage: Promise<Awaited<ReturnType<typeof usageRows>>> | undefined
    const usage = () => currentUsage ??= usageRows(this.agent)
    const loadRows = (label: string, read: () => Promise<string[]>) => {
      let rows = [muted('正在读取' + label + '…')]
      let requested = false
      return () => {
        if (!requested) {
          requested = true
          void read().then(result => { rows = result }, (error: unknown) => {
            rows = [bad('读取' + label + '失败'), plain(error instanceof Error ? error.message : String(error))]
          }).finally(() => { if (!active.aborted) this.redraw() })
        }
        return rows
      }
    }
    const sessionUsage = loadRows('用量', async () => (await usage()).usage)
    const pages = {
      status: () => {
        const { model, remaining, mode, effort, quota } = this.status()
        const { session } = this.agent
        const { provider } = this.agent.model.current()!
        const title = this.ctx.sessionTitle.get(session)
        return [
          '版本        DeepSeek Harness ' + this.version,
          '会话名称    ' + (title ? plain(title.title) : muted('/rename 设置名称')),
          '会话 ID     ' + session.id,
          '工作目录    ' + plain(this.cwd),
          '',
          '模型        ' + model + (remaining ? ' | ' + remaining : ''),
          '提供方      ' + plain(provider === fastProvider ? this.fast.provider : baseProvider(provider)),
          ...(quota ? ['额度        ' + quota.summary] : []),
          '推理强度    ' + plain(effort ?? '由模型决定'),
          '模式与权限  ' + mode,
        ]
      },
      usage: () => {
        const quota = this.quotas.get(this.agent.model.current()!)
        return quota ? [bold('账户额度'), ...quota.details, '', ...sessionUsage()] : sessionUsage()
      },
      stats: loadRows('统计', async () => {
        const { counts } = await usage()
        return [...counts, '', ...await terminalHistoryStats(this.ctx, this.projects, active)]
      }),
    }
    try {
      while (!active.aborted) {
        const prefs = this.display.global.get()
        const { answer, changes, next } = await settingsDialog(this.dialogs, tab, selection, prefs, pages, active)
        if (active.aborted) return
        if (changes.length) {
          await this.display.global.set(next)
          this.applyPreferences(prefs.autoScroll)
          await this.command('/config', changes.join('\n'))
        }
        if (!answer) return
        selection = answer
        tab = 'config'
        const key = answer.setting
        if (key === 'speed' || key === 'theme') await this.displayPicker(key)
        else if (key === 'model') await this.models()
        else if (key === 'effort') await chooseEffort(this.ctx, this.agent, this.dialogs)
        else if (key === 'permissions') await this.permissions(active)
        else if (key === 'keybindings') await this.externalEditor(() => this.shortcuts.edit())
      }
    } finally {
      close.abort()
    }
  }

  private async permissions(signal: AbortSignal, sandbox = false): Promise<void> {
    const root = this.current
    const result = await permissions(this.ctx, this.agent, this.dialogs, signal, sandbox)
    if (result) await this.command(sandbox ? '/sandbox' : '/permissions', result, undefined, root)
  }

  private async models(target?: string): Promise<void> {
    const owner = this.agent
    const result = await chooseModel(this.ctx, owner, this.dialogs, this.quotas, target)
    if (this.disposed || owner !== this.agent) return
    this.updateModel()
    await this.command('/model', result)
  }

  private async toggleFast(signal: AbortSignal, arg?: string, shortcut = false): Promise<void> {
    const result = await fastMode(this.ctx, this.agent, this.dialogs, this.fast, signal, arg)
    if (signal.aborted || this.disposed) return
    this.updateModel()
    if (shortcut) this.composer.flash(result, 1850, 'above')
    else await this.command('/fast' + (arg ? ' ' + arg : ''), result)
  }

  private adjustEffort(delta: number): void {
    const levels = this.modelInfo?.reasoning?.efforts
    if (!levels?.length) return this.composer.flash('当前模型采用默认推理强度')
    const current = this.agent.model.current()!
    const index = levels.findIndex(e => e.id === (current.reasoningEffort ?? this.modelInfo?.reasoning?.defaultEffort))
    const next = levels[Math.max(0, Math.min(levels.length - 1, index + delta))]!
    this.agent.model.select({ ...current, reasoningEffort: next.id })
    this.composer.flash('本次会话推理强度 · ' + next.name)
  }

  private async cycleMode(): Promise<void> {
    const planning = this.planning
    const plan = planning?.get(this.agent)
    if (planning && (plan?.pending ?? plan?.active)) {
      planning.set(this.agent, false)
      this.ctx.permissionPresets.set(this.agent.session, 'read-only')
    } else if (this.ctx.permissionPresets.current(this.agent.session) === 'read-only') {
      this.ctx.permissionPresets.set(this.agent.session, 'workspace-write')
    } else if (planning) planning.set(this.agent, true)
    else this.ctx.permissionPresets.set(this.agent.session, 'read-only')
  }

  private perform(action: () => Promise<void>): Promise<void> {
    return action().catch(error => this.failure(error)).finally(() => this.redraw())
  }

  private interrupt(): boolean {
    if (this.operation) {
      this.operation.abort()
      return true
    }
    if (this.current.queue.foreground) {
      this.current.queue.foreground.controller.abort()
      return true
    }
    if (this.agent.status !== 'running') return false
    this.agent.cancel({ kind: 'user' }, { keepInbox: true })
    return true
  }

  private async command(label: string, result: Receipt['result'], shell?: Pick<Receipt, 'output' | 'failed' | 'jobId'>,
    root = this.current): Promise<void> {
    if (this.disposed && !shell) return
    const { session } = root.handle.agent
    const { id, seq } = session
    const item = { label, result, ...shell, seq, time: Date.now() }
    if (!this.disposed) {
      root.transcript.receipt(item, !!item.jobId)
      if (shell) root.summary.local(item)
    }
    const receipts = this.projects.table('receipts')
    const sessions = this.projects.table('sessions')
    const cwd = shell && !sessions.get(id) ? this.ctx.workingDirectory.get(session) : undefined
    if (receipts.get(id)) await receipts.update(id, items => [...items, item])
    else await receipts.put(id, [item])
    if (cwd) {
      const project = await projectAt(cwd)
      if (!sessions.get(id)) await sessions.put(id, project)
    }
  }

  private async shell(root: RootSession, foreground: ForegroundShell): Promise<void> {
    const { session } = root.handle.agent
    const { command, controller: { signal } } = foreground
    const sandboxPolicy = this.ctx.sandboxPolicy.resolve({ session })
    const spec = this.ctx.shell.resolve({ command, workdir: this.ctx.workingDirectory.get(session), signal, sandboxPolicy })
    let execution: ShellExecution
    try {
      execution = await this.ctx.shell.execute(spec)
    } catch (error) {
      // 在沙箱准备期间中断时，执行器直接返回取消原因，进程还未启动。
      if (signal.aborted && error === signal.reason) return this.command('!' + command, '已中断', { failed: true }, root)
      throw error
    }
    const detached = Promise.withResolvers<JobId>()
    foreground.detach = () => {
      if (execution.status !== 'running' || signal.aborted) return
      const job = background(this.ctx, session.id, command, execution)
      delete foreground.detach
      detached.resolve(job)
    }
    const preview = setInterval(() => {
      const { delta, lossy } = execution.readOutput()
      foreground.lossy ||= lossy
      if (delta) {
        const text = plain(foreground.tail + delta)
        const start = Math.max(0, text.length - 4096)
        for (let i = 0; i < start; i++) {
          if (text[i] === '\n') foreground.omitted++
        }
        foreground.tail = text.slice(start)
      }
      this.redraw()
    }, 250)
    this.redraw()
    const result = await Promise.race([execution.result(), detached.promise]).finally(() => {
      clearInterval(preview)
      delete foreground.detach
    })
    if (typeof result === 'string') {
      const owner = session.id
      const registered = this.command('!' + command, '已转到后台 · /tasks 查看进度', { jobId: result }, root)
      const save = this.perform(async () => {
        const note = await waitForShell(this.ctx, owner, result, spec.timeoutMs)
        if (this.roots.has(owner) && !this.disposed) {
          root.transcript.settleJob(result, '!' + command, '后台任务 · ' + note.summary, note.output, note.failed)
          root.composer.flash(note.text, 2600, 'above')
        }
        // 快速结束的任务可能比初始记录先返回。按原会话和任务 ID 回填，避免影响后续命令。
        await registered
        if (note.output) await this.projects.table('receipts').update(owner, rows =>
          rows.map(row => row.jobId === result ? { ...row, output: note.output } : row))
      })
      this.backgroundWrites.add(save)
      void save.finally(() => this.backgroundWrites.delete(save))
      return registered
    }
    if (root === this.current && !this.disposed) this.refreshFiles()
    else root.composer.refreshPaths()
    const output = plain(result.stdout.text + result.stderr.text).trimEnd()
    const failed = result.aborted || result.timedOut || result.exitCode !== 0
    await this.command('!' + command, shellDetail(result), { output, failed }, root)
  }

  private recallQueued(): boolean {
    const input = this.current.queue.take()
    if (!input) return false
    this.composer.recall(input)
    return true
  }

  private resolveCommand(text: string) {
    if (!text.startsWith('/')) return
    const alias = modeAlias(text.slice(1), this.modes)
    if (alias) text = '/mode ' + alias.value
    else if (text === '/模式') text = '/mode'
    const parsed = parseCommand(text)
    if (!parsed) return
    const target = commandAliases.get(parsed.name)
    const label = '/' + parsed.name
    let kind: 'local' | 'native' | 'skill'
    if (parsed.name === initSkill.name) kind = 'skill'
    else if (target || localCommands.some(c => c.label === label)) kind = 'local'
    else if (this.ctx.commands.find(this.agent, parsed.name)) kind = 'native'
    else if (this.skills.some(s => s.label === label)) kind = 'skill'
    else return
    return { text, parsed, name: target ?? parsed.name, kind }
  }

  private async submit(input: Prompt, shell: boolean): Promise<void> {
    if (this.display.global.get().autoScroll) this.viewport.scrollToEnd()
    const command = this.resolveCommand(input.label)
    const text = command?.text ?? input.label
    if (shell || (!input.parts && command?.kind === 'local')) {
      const commands = this.projects.table('commands')
      const { id, seq } = this.agent.session
      const entries = commands.get(id) ?? []
      if (entries.at(-1)?.label !== input.label) {
        this.perform(() => commands.put(id, [...entries, { label: input.label, time: Date.now(), seq }]))
      }
    }
    if (command?.name === 'exit' && !command.parsed.rawInput) return this.requestExit()
    if (command?.name === initSkill.name && (this.currentMode === 'chat' || this.currentMode === 'minimal')) {
      return this.command(text, '当前模式未加载项目技能。请先用 /mode 切换到标准、PTC 或创造模式。')
    }
    if (input.parts && (shell || (command && command.kind !== 'skill'))) {
      this.composer.recall(input)
      return this.composer.flash('请把图片随对话消息发送')
    }
    // 技能和未命中命令的输入都由 DSH 按用户消息处理，保留路径、附件和排队顺序。
    if (!shell && (!command || command.kind === 'skill')) {
      const owner = this.agent
      if (input.parts && !this.modelInfo?.inputModalities?.includes('image')) {
        this.composer.recall(input)
        return this.composer.flash('请先选择支持图片的模型')
      }
      const selection = this.composer.patches
      const patches = this.diff.patches
      const content = input.parts ? await this.ctx.attachments.admitPromptContent(input.parts).catch((error: unknown) => {
        if (owner === this.handle?.agent && !this.disposed) this.composer.recover(input, '图片未发送，按 ↑ 恢复')
        throw error
      }) : [{ type: 'text' as const, text }]
      if (owner !== this.handle?.agent || this.disposed) return
      if (input.parts) this.composer.addHistory(messagePrompt(content))
      if (patches) content.push({ type: 'text', text: patches })
      this.current.queue.submit(createUserMessage({ content, source: { kind: 'user' } }))
      if (patches) selection.clear()
      return
    }
    if (this.operation) {
      this.composer.setText(text)
      return this.composer.flash('已有命令正在执行')
    }
    const operation = this.operation = new AbortController()
    try {
      if (shell) return this.current.queue.submit(text.slice(1))
      const { name, parsed } = command!
      const arg = parsed.rawInput.trim()
      switch (name) {
        case 'fast':
          return await this.toggleFast(operation.signal, arg)
        case 'keybindings':
          await this.externalEditor(() => this.shortcuts.edit())
          return this.composer.flash('已重新加载快捷键')
        case 'help': {
          const commands = this.commands()
          const key = arg?.replace(/^\//u, '')
          const exact = key && commands.find(item => item.label === '/' + (commandAliases.get(key) ?? key))
          if (exact) {
            const usage = [exact.label, exact.hint].filter(Boolean).join(' ')
            const aliases = [...commandAliases].filter(([, target]) => '/' + target === exact.label).map(([name]) => '/' + name)
            const details = [usage, exact.description, aliases.length && '别名 ' + aliases.join('、')]
            if (exact.label === '/config') details.push(configHelp())
            return await this.command(text, details.filter(Boolean).join('\n'))
          }
          const selected = await help(this.dialogs, commands, this.skills, arg)
          if (selected) this.composer.setCommand(selected)
          return
        }
        case 'config': {
          if (!arg) return await this.settings('config', operation.signal)
          const prefs = this.display.global.get()
          const { next, messages, changed } = configure(prefs, arg)
          if (changed) {
            await this.display.global.set(next)
            this.applyPreferences(prefs.autoScroll)
          }
          return await this.command(text, messages.join('\n'))
        }
        case 'status':
        case 'usage':
          return await this.settings(parsed.name === 'stats' ? 'stats' : name, operation.signal)
        case 'scroll-speed':
        case 'theme':
          return await this.displayPicker(name === 'theme' ? 'theme' : 'speed')
        case 'focus':
          this.focusMode = !this.focusMode
          this.transcript.collapseAll()
          this.transcript.configure(this.display.global.get(), this.focusMode)
          return await this.command(text, this.focusMode ? '已开启专注视图' : '已关闭专注视图')
        case 'color': {
          const color = arg ? barColors.find(name => name === arg) : barColors[Math.floor(Math.random() * (barColors.length - 1))]
          if (!color) throw new Error('可选颜色为 ' + barColors.join('、'))
          const table = this.display.table('bar')
          if (color === 'default') await table.delete(this.agent.session.id)
          else await table.put(this.agent.session.id, color)
          return await this.command(text, color === 'default' ? '已恢复默认颜色' : '输入框颜色 · ' + color)
        }
        case 'cd': {
          if (this.agent.status === 'running' || this.current.queue.foreground) throw new Error('请在本轮结束后切换工作目录')
          if (!arg) return await this.command(text, this.cwd)
          const path = arg === '~' || arg.startsWith('~/') ? join(homedir(), arg.slice(1)) : arg
          const current = await this.ctx.workingDirectory.set(this.agent, path, operation.signal)
          return await this.command(text, '工作目录 · ' + current)
        }
        case 'reload-skills':
          await this.refreshSkills()
          return await this.command(text, '已加载 ' + this.skills.length + ' 项可用技能')
        case 'mode': {
          const previous = this.handle
          const selected = await selectMode(this.ctx, this.agent, this.dialogs, arg, id => this.attach(undefined, undefined, id))
          if (selected && previous === this.handle) await this.refreshSkills()
          return await this.command(text, selected ? '当前使用「' + presetName(this.currentMode) + '」' : '已取消切换')
        }
        case 'plugin':
        case 'mcp':
        case 'hooks': {
          const notice = await pluginMenu(this.ctx, this.agent, this.dialogs, name, operation.signal)
          if (notice) await this.command(text, notice)
          return
        }
        case 'tools': {
          const tools = this.ctx.tools.getAll(this.agent)
          const choice = await this.dialogs.open({
            title: presetName(this.currentMode) + ' · ' + tools.length + ' 个工具',
            search: '搜索工具', items: tools.map(t => ({ label: t.name, description: t.description })),
            footer: () => '↑/↓ 选择 · Enter 查看说明 · Esc 关闭',
          })
          if (choice) {
            const tool = tools[choice.index]!
            await this.dialogs.open({ title: tool.name, items: [], description: () => [plain(tool.description)], footer: () => 'Esc 关闭' })
          }
          return
        }
        case 'context': {
          const { used, capacity } = this.usage()
          const { contextBreakdown } = this.ctx.sessionProjections.getProjections(this.agent.session, ['contextBreakdown']).values
          const tools = this.ctx.tools.getAll(this.agent).map(t => t.name)
          const skills = this.skills.map(skill => skill.label)
          return await this.command(text, { model: modelTag(this.agent.model.current()!), count: used, capacity, composition: contextBreakdown, tools, skills })
        }
        case 'export':
          return await this.command(text, await exportSession(this.agent.session, this.cwd, this.dialogs, arg))
        case 'rename': {
          const entered = arg || (await this.dialogs.open({ title: '重命名会话', items: [], freeText: true }))?.text
          if (entered) await this.command(text, this.ctx.sessionTitle.rename(this.agent.session, entered).title)
          return
        }
        case 'agents':
        case 'list-agents':
          return await this.agents(name === 'list-agents', operation.signal)
        case 'stop': {
          const id = this.agent.session.id
          await this.openBoard()
          return await this.stopSession(id)
        }
        case 'background':
          return await this.openBoard()
        case 'fork': {
          const fork = await this.backgroundSession(arg ? { label: arg } : undefined, true)
          return await this.command(text, '⑂ ' + this.sessionName(fork) + ' · ' + (arg ? '已在后台启动' : '等待输入') + ' · /background 查看')
        }
        case 'subtask': {
          if (!arg) return await this.command(text, '用法为 /subtask <任务>')
          const child = await this.current.children.start(arg, operation.signal)
          return await this.command(text, '⑂ 已委派给 @' + child + ' · /agents 查看进度')
        }
        case 'clear':
          if (arg) {
            if (this.agent.status === 'running') throw new Error('请等本轮结束，或按 Esc 中断')
            this.ctx.sessionTitle.rename(this.agent.session, arg)
          }
          return await this.attach()
        case 'branch':
          if (!this.transcript.points.length) return this.composer.flash('请先开始对话')
          return await this.branch(arg)
        case 'btw': {
          if (!arg) return await this.command(text, '用法为 /btw <问题>')
          const popup = this.sideAnswer = new SideAnswer(() => this.redraw())
          const answer = await popup.open(this.ctx, this.agent, this.dialogs, text, operation.signal)
          this.sideAnswer = undefined
          if (!answer) return
          await this.branch(arg)
          // 临时问答属于新分支的历史。关掉终端后，待发送队列会由 Agent 清空。
          const session = this.agent.session
          const sourceEventSeqs = (await session.readEvents()).filter(event =>
            (event.type === 'command/run' || event.type === 'command/done') && event.data.commandId === answer.commandId)
            .map(event => event.seq)
          session.append('user/message', createUserMessage({
            content: [{ type: 'text', text: '临时提问\n' + arg }, { type: 'text', text: '答复\n' + answer.text }],
            source: { kind: 'tui-side-question', form: 'recall' },
          }), { surfaceOp: 'append', sourceEventSeqs })
          await this.ctx.sessions.flush(session)
          return
        }
        case 'resume': {
          const id = arg?.startsWith('tui-') ? SessionId(arg)
            : await chooseSession(this.ctx, this.agent, this.dialogs, this.projects, this.display.global.get(), arg)
          if (id) await this.attach(id)
          else await this.command(text, '已取消恢复')
          return
        }
        case 'model':
          return await this.models(arg)
        case 'effort':
          return await this.command(text, await chooseEffort(this.ctx, this.agent, this.dialogs, arg))
        case 'rewind':
          return await this.rewind(operation.signal)
        case 'skills': {
          const skills = this.skills
          const choice = await this.dialogs.open({
            title: '技能 · ' + skills.length + ' 项',
            items: skills, search: skills.length ? '搜索技能' : undefined,
            searchFirst: 'submit',
            description: (_, i) => {
              if (!skills.length) return ['当前 Agent 模式暂无可用技能']
              const skill = skills[i]
              return skill?.description ? [plain(skill.description)] : []
            },
            footer: () => skills.length ? '↑/↓ 选择 · / 搜索 · Enter 放入输入框 · Esc 关闭' : 'Esc 关闭',
          }, operation.signal)
          if (choice) this.composer.setCommand(skills[choice.index]!.label)
          return
        }
        case 'copy': {
          const n = Number(arg || 1)
          if (!Number.isSafeInteger(n) || n < 1) throw new Error('请指定要复制的倒数第几条回复')
          const reply = this.transcript.responses.at(-n)
          if (!reply) throw new Error('找不到这条回复')
          const notice = await copyResponse(this.dialogs, reply, this.cwd, this.display.global)
          if (notice) this.composer.flash(notice)
          return
        }
        case 'memory': {
          const file = await chooseInstructions(this.ctx, this.agent, this.dialogs, operation.signal)
          if (!file) return
          await this.externalEditor(() => editFile(file.absolutePath))
          return await this.command(text, '已打开 ' + file.displayPath)
        }
        case 'add-dir': {
          const root = this.current
          const result = await addDirectory(this.ctx, this.agent, this.dialogs, operation.signal, arg)
          return await this.command(text, result, undefined, root)
        }
        case 'sandbox':
        case 'permissions':
          return await this.permissions(operation.signal, name === 'sandbox')
        case 'workflows': {
          const id = await this.current.workflows.browse(this.dialogs, operation.signal)
          if (!id) return
          const child = this.current.children.members.get(id)
          if (child) this.focusSession(this.current, child)
          else this.composer.flash('该成员的记录未列入本次会话的子代理目录')
          return
        }
        case 'tasks':
          return await tasks(this.ctx, this.agent.session.id, this.dialogs, operation.signal, this.projects, this.current.settled, {
            list: () => this.relatedTasks(),
            subscribe: refresh => {
              this.refreshTasks = refresh
              return () => { this.refreshTasks = undefined }
            },
          })
        case 'diff':
          if (this.diff.open) this.diff.close()
          else if (this.terminal.columns < 110) return await this.command(text, '请把终端加宽到至少 110 列')
          else await this.diff.refresh(this.cwd)
          return await this.command(text, this.diff.open ? '已显示文件改动' : '已收起文件改动')
        case 'exit':
          return await this.command(text, '用法为 /exit')
        default:
          await this.ctx.commands.execute(this.agent, text, [], operation.signal)
      }
    } finally {
      this.operation = undefined
    }
  }

  private conversation(width: number): string[] {
    const model = this.child?.summary.model ?? this.agent.model.current()!
    const info = this.child ? undefined : this.modelInfo
    const effort = model.reasoningEffort ?? info?.reasoning?.defaultEffort
    const label = (info?.name ?? modelTag(model)) + (effort ? ' · ' + effort : '')
    const provider = model.provider === fastProvider ? 'CCOR Fast' : baseProvider(model.provider) + (isFast(model) ? ' · Fast' : '')
    const heading = header(width, this.version, label, provider, this.cwd)
    if (this.child) {
      const { entry, error } = this.child
      heading.push(accent(fit('⑂ @' + childName(this.child) + ' · ' + childStatus(this.child), width)))
      if (entry.kind === 'child' && entry.label) heading.push(fit(plain(entry.label), width))
      if (error) heading.push(bad(fit(error, width)))
      heading.push('')
    }
    const top = this.viewport.scrollTop
    const restore = this.viewport.isFollowingEnd ? undefined : this.transcript.readingPosition(width, top - this.headerRows)
    const cancel = this.searching && this.transcript.readingPosition(width, this.searching.offset - this.headerRows)
    const match = this.search?.row
    this.headerRows = heading.length
    this.lines = heading.concat(this.transcript.render(width, this.verbose))
    if (restore) this.viewport.reflowTop = this.headerRows + restore()
    if (this.searching && cancel) this.searching.offset = this.headerRows + cancel()
    // 输入区与历史的间距由布局保留，滚动时不让正文占用这一行。
    if (this.lines.at(-1) === '') this.lines.pop()
    if (this.search) {
      this.search.update(this.lines, this.headerRows, width, this.transcript.commandBreaks)
      if (match !== undefined && match >= top && match < top + this.viewport.viewportHeight) {
        this.viewport.activeMatch = this.search.row
      }
      return this.search.render()
    }
    return this.lines
  }

  private find(delta: number): void {
    const row = this.search?.move(delta)
    if (row !== undefined) this.viewport.scrollTo(row - Math.floor(this.viewport.viewportHeight / 3))
  }

  private printTranscript(): void {
    this.active = false
    this.printed = true
    this.ui.stop({ preserveScreen: true })
    this.terminal.write(this.lines.map(row => plain(row).trimEnd()).join('\r\n') + '\r\n'
      + muted('  已输出到终端回滚区 · q 或 Ctrl+O 返回') + '\r\n')
    this.terminal.start(data => {
      if (data !== 'q' && !matchesKey(data, 'escape') && !pressed(data, 'app:toggleTranscript') && !matchesKey(data, 'ctrl+c')) return
      this.terminal.stop()
      this.printed = false
      this.leaveTranscript()
      this.restoreTerminal()
    }, () => this.ui.invalidate())
  }

  private leaveTranscript(): void {
    this.verbose = false
    this.transcriptKeys = false
    this.search = undefined
    this.transcript.collapseAll()
    this.viewport.scrollToEnd()
  }

  private showTranscript(data: string): void {
    if (this.searching) {
      const { field, previous, offset } = this.searching
      if (matchesKey(data, 'escape') || matchesKey(data, 'ctrl+c')) {
        this.search = previous
        this.viewport.scrollTo(offset)
        this.searching = undefined
      } else if (matchesKey(data, 'enter')) {
        if (!this.search?.found) this.search = undefined
        this.searching = undefined
      } else {
        field.handleInput(data)
        const query = field.getValue()
        if (query === this.search?.query) return
        this.search = query ? new TranscriptSearch(query) : undefined
        this.search?.update(this.lines, this.headerRows, this.terminal.columns, this.transcript.commandBreaks)
        if (this.search?.found) this.find(0)
        else this.viewport.scrollTo(offset)
      }
    } else if (data === 'q' || matchesKey(data, 'escape') || pressed(data, 'app:toggleTranscript') || matchesKey(data, 'ctrl+c')) {
      this.leaveTranscript()
    } else if (data === '[') this.printTranscript()
    else if (data === 'v') {
      const text = this.lines.map(s => plain(s).trimEnd()).join('\n')
      this.perform(() => this.edit(text, true))
    } else if (data === '/') {
      const field = new Input({ prompt: '  ⌕ ', placeholder: '搜索详细记录', placeholderStyle: muted })
      field.focused = true
      this.transcriptKeys = false
      this.searching = { field, previous: this.search, offset: this.viewport.scrollTop }
      this.search = undefined
    } else if (data === 'n' || data === 'N') this.find(data === 'n' ? 1 : -1)
    else if (data === '?') this.transcriptKeys = !this.transcriptKeys
    else if (matchesKey(data, 'ctrl+u') || matchesKey(data, 'ctrl+d')) {
      this.viewport.scrollBy((matchesKey(data, 'ctrl+u') ? -1 : 1) * Math.floor(this.viewport.viewportHeight / 2))
    }
    else if (data === '{' || data === '}') {
      const offset = this.viewport.scrollTop
      const positions = this.lines.flatMap((s, i) => s.startsWith('\x1b]133;A\x07') ? [i - 1] : [])
      const row = data === '{' ? positions.findLast(i => i < offset) : positions.find(i => i > offset)
      if (row !== undefined) this.viewport.scrollTo(row)
    }
    else if (data === 'g') this.viewport.scrollToStart()
    else if (data === 'G') this.viewport.scrollToEnd()
    else if (data === 'j' || matchesKey(data, 'down')) this.viewport.scrollBy(1)
    else if (data === 'k' || matchesKey(data, 'up')) this.viewport.scrollBy(-1)
    else if (data === ' ' || data === 'b') this.viewport.scrollBy((data === ' ' ? 1 : -1) * this.viewport.viewportHeight)
  }

  get capturesViewportInput(): boolean {
    return !!this.enteringBoard || !!this.board || !!this.dialogs.active
  }

  handleInput(data: string): void {
    if (this.enteringBoard) {
      this.enteringBoard.push(data)
      return
    }
    this.transcript.hover()
    const prefixed = Date.now() - this.prefixTime < 1600
    this.prefixTime = 0
    if (matchesKey(data, 'ctrl+c') && this.ui.hasActiveSelection()) {
      void this.ui.copyActiveSelectionToClipboard()
      this.ui.resetTextSelection()
      return
    }
    if (!matchesKey(data, 'escape')) this.ui.resetTextSelection()
    if (pressed(data, 'chat:clearScreen')) return this.ui.requestRender(true)
    if (pressed(data, 'app:suspend')) return this.suspend()
    if (this.board) return this.board.handleInput(data)
    if (this.dialogs.active) return this.dialogs.active.handleInput(data)
    if (this.verbose) return this.showTranscript(data)
    if (this.child && !pressed(data, 'app:toggleTranscript')) {
      return this.panels.get(this.child)!.handleInput(data, () => this.focusSession(this.current),
        () => void this.perform(() => this.agents(false, this.lifetime.signal)))
    }
    if (this.composer.empty && this.display.global.get().leftArrowOpensAgents && pressed(data, 'chat:agents') && !this.operation) {
      return void this.perform(() => this.openBoard())
    }
    if (pressed(data, 'chat:fastMode')) {
      if (this.operation) return this.composer.flash('已有命令正在执行')
      const operation = this.operation = new AbortController()
      this.perform(async () => {
        try {
          await this.toggleFast(operation.signal, undefined, true)
        } finally {
          this.operation = undefined
        }
      })
      return
    }
    const queue = this.current.queue
    if (queue.foreground && pressed(data, 'task:background')) {
      try {
        queue.foreground.detach?.()
      } catch (error) {
        this.failure(error)
      }
      return
    }
    const showingDiff = this.diff.open && this.terminal.columns >= 110
    if (showingDiff && (pressed(data, 'app:diffFileListUp') || pressed(data, 'app:diffFileListDown'))) {
      return this.diff.scroll(pressed(data, 'app:diffFileListUp') ? -1 : 1)
    }
    if (prefixed && showingDiff && data === 'b') return void this.perform(() => this.diff.cycle(this.cwd))
    if (prefixed && matchesKey(data, 'ctrl+s') && queue.pending) return queue.sendNow()
    if (matchesKey(data, 'ctrl+x') && (showingDiff || queue.pending)) {
      this.prefixTime = Date.now()
      return
    }
    if (pressed(data, 'app:toggleTodos')) {
      this.showTasks = !this.showTasks
      return
    }
    if (pressed(data, 'app:toggleTranscript')) {
      this.verbose = true
      this.viewport.scrollToEnd()
    } else this.composer.handleInput(data)
  }

  handleMouse(event: TuiMouseEvent) {
    if (this.board) return this.board.handleMouse(event)
    if (event.type === 'move' && this.transcript.hover()) return { handled: true, render: true }
    if (this.dialogs.active) return this.dialogs.active.handleMouse(event)
    if (this.child && !this.verbose) return this.panels.get(this.child)!.handleMouse(event)
    if (!this.verbose) return this.composer.handleMouse({ ...event, y: event.y - this.editorOffset })
    return undefined
  }

  render(width: number): string[] {
    const rows = this.terminal.rows
    if (this.board) return this.board.render(width, rows)
    if (this.dialogs.active) return this.dialogs.active.render(width, Math.max(4, rows - 2))
    if (this.verbose) {
      const rule = line('─'.repeat(width))
      const count = this.search ? '  ' + this.search.count : ''
      if (this.transcriptKeys) {
        const keys = [
          'q/Ctrl+O 返回', '? 收起快捷键', '↑/↓/j/k 滚动', 'Ctrl+U/D 翻半页',
          '空格/b 翻页', 'g/G 到顶部或底部', '{/} 切换提问', '/ 搜索',
          'n/N 切换匹配项', '[ 输出到终端回滚区', 'v 在编辑器中查看',
        ]
        const columns = Math.min(3, Math.max(1, Math.floor((width - 2) / 23)))
        const height = Math.ceil(keys.length / columns)
        const size = Math.floor((width - 2) / columns)
        const help = Array.from({ length: height }, (_, row) => Array.from({ length: columns }, (_, col) =>
          pad(keys[row + height * col] ?? '', size)).join(''))
        return [rule, ...help.map(s => muted(fit('  ' + s.trimEnd(), width)))]
      }
      if (this.searching) {
        const { field } = this.searching
        const help = count + (this.search?.found ? ' · Enter 保留' : '') + (count ? ' · ' : '') + 'Esc 取消'
        const room = width - visibleWidth(field.getValue()) - 5
        const hint = visibleWidth(help) <= room ? help : count
        return [rule, fit(field.render(Math.max(5, width - visibleWidth(hint)))[0]! + muted(hint), width)]
      }
      const detail = '  详细记录 · ' + keyLabel('app:toggleTranscript') + ' 返回 · / 搜索' + count + (this.search ? ' · n/N 切换' : ' · ? 快捷键')
      const compact = this.search ? count + ' · n/N 切换 · q 返回' : '  q 返回 · / 搜索 · ? 快捷键'
      return [rule, fit(muted(visibleWidth(detail) <= width ? detail : compact), width)]
    }
    if (this.child) return this.panels.get(this.child)!.render(width, Math.max(1, rows - 2))
    const state = this.status()
    const pending = this.current.queue.labels
    const title = this.ctx.sessionTitle.get(this.agent.session)
    const editor = this.composer.render(width, { ...state, title: title?.source.kind === 'user' ? title.title : undefined, queued: pending.length > 0,
      agentsHint: this.display.global.get().leftArrowOpensAgents && keyLabel('chat:agents') ? keyLabel('chat:agents') + ' Agents' : '',
      tips: this.display.global.get().tips, color: this.display.table('bar').get(this.agent.session.id) ?? 'default' })
    const fixedRows = editor.length
    const attached = this.diff.attachedNames
    if (attached.length) editor.unshift(fit(accent('  随下条提问发送改动 · ' + attached.join('、') + ' · 点击已附上取消'), width))
    const children = [...this.current.children.members.values()]
    if (this.showTasks) {
      const todos = this.transcript.todos.map(t => (t.status === 'completed' ? good('✓ ') : t.status === 'in_progress' ? accent('◉ ') : '○ ') + plain(t.content))
      const jobs = this.ctx.jobs.list(this.agent.session.id).map(j => jobSummary(j) + ' · ' + plain(j.label))
      jobs.unshift(...children.map(c => '@' + childName(c) + ' · ' + childDescription(c)))
      editor.unshift(...[...todos, ...jobs].slice(0, Math.max(1, Math.floor(rows / 4))).map(s => fit('  ' + s, width)))
    } else {
      const active = children.filter(childRunning).sort((a, b) => b.requests.size - a.requests.size)
      editor.unshift(...active.slice(0, Math.min(3, Math.floor(rows / 10))).map(c =>
        fit('  ' + accent('@' + childName(c)) + '  ' + (c.requests.values().next().value || c.summary.detail
          || (c.entry.kind === 'child' && c.entry.label) || '运行中'), width)))
    }
    if (this.current.summary.compacting !== undefined) editor.unshift(compactionLine(this.current.summary.compacting, width), '')
    else if (this.agent.status === 'running') editor.unshift(this.transcript.activityLine(width, state.effort), '')
    if (this.current.queue.foreground) {
      const { command, started, tail, omitted, lossy } = this.current.queue.foreground
      const elapsed = elapsedLabel(Date.now() - started)
      const output = tail ? tail.replace(/\n$/u, '').split('\n') : []
      const room = rows - 2 - editor.length
      const title = wrap(plain(command), width - 2).slice(0, Math.max(1, room - 2))
      const capacity = Math.max(1, Math.min(5, room - title.length - 1))
      const lines = output.slice(-capacity)
      const hidden = omitted + output.length - lines.length
      const status = lossy || hidden
        ? (lossy ? '… 已省略较早输出' : '… 另有 ' + hidden + ' 行') + ' (' + elapsed + ')'
        : '正在执行 ' + elapsed
      const key = keyLabel('task:background')
      // 矮分屏先合并提示并让出间隔行，保留命令和最新输出。
      if (room - title.length - lines.length < 3) lines.push(status + ' · ' + key)
      else lines.push(status, key + ' 转到后台', '')
      editor.unshift(...title.map((row, i) => (i ? '  ' : '! ') + row),
        ...lines.map((row, i) => muted(fit((i ? '     ' : '  ⎿  ') + row, width))))
    }
    if (pending.length) {
      const summary = pending.length === 1 ? '已排队' : pending.length + ' 条消息已排队'
      editor.unshift(...pending.slice(0, 3).map(label => prompt(pad(plain(label), width))),
        muted(fit('  ⎿  ' + summary + ' · Ctrl+X Ctrl+S 立即发送', width)), '')
    }
    const visible = editor.slice(-Math.max(1, rows - 2))
    this.editorOffset = visible.length - fixedRows
    return visible
  }

  invalidate(): void {
    this.composer.invalidate()
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.lifetime.abort()
    if (this.timer) clearInterval(this.timer)
    for (const root of this.roots.values()) root.queue.stop()
    this.operation?.abort()
    if (this.printed) this.terminal.stop()
    if (this.active) {
      this.active = false
      await this.terminal.drainInput()
      this.ui.stop({ preserveScreen: true })
      if (this.transcript.points.length) {
        process.stdout.write('继续此会话  dsh --resume ' + this.agent.session.id + '\n')
      }
    }
    try {
      // 每个会话先写完前台命令，再释放 Agent 并等待后台输出保存。
      await Promise.all([...this.roots.values()].map(root => this.closeSession(root)))
      await Promise.all(this.backgroundWrites)
    } finally {
      // 最后一帧可能在 drainInput 期间绘制，终端停止后再关闭界面使用的存储。
      await Promise.all([this.display?.close(), this.projects?.close()])
    }
  }
}

export function apply(ctx: Context, config: TerminalConfig): void {
  const exit = ctx.get('appExit')
  const ready = ctx.get('appReady')
  if (!exit || !ready) throw new Error('请通过 dsh Profile 启动终端插件')
  const args = [...(ctx.get('cmdlineArgs')?.get() ?? [])]
  const resume = args.findIndex(arg => arg === '--resume' || arg === '-r')
  if (resume !== -1 && (!args[resume + 1] || args[resume + 1]!.startsWith('-'))) args.splice(resume + 1, 0, '')
  const { values } = parseArgs({ args, options: {
    resume: { type: 'string', short: 'r' }, continue: { type: 'boolean', short: 'c' },
    'fork-session': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  } })
  if (values.help) {
    process.stdout.write('dsh [-c | -r [会话名称或 ID]] [--fork-session]\n')
    exit(0)
    return
  }
  if (values.continue && values.resume !== undefined) throw new Error('请选择 -c 或 -r')
  if (values['fork-session'] && !values.continue && values.resume === undefined) throw new Error('创建分支时请用 -c 或 -r 选择会话')
  ctx.effect(() => registerFast(ctx, config.fast))
  ctx.effect(() => registerTiers(ctx, config))
  ctx.effect(() => ctx.skills.register(initSkill))
  const fail = (error: unknown) => {
    process.stderr.write('dsh: ' + plain(String(error)) + '\n')
    exit(1)
  }
  // 先由会话停止后台命令并写完历史，再交还 Host。Host 退出时会同时释放任务和存储服务。
  let closing: Promise<void> | undefined
  const close = (): Promise<void> => closing ??= app.dispose()
  const app = new TerminalApp(ctx, () => { void close().then(() => exit(0), fail) }, config.fast)
  ctx.effect(() => {
    const cancel = ready.onReady(() => {
      void app.start(values.resume, values.continue, values['fork-session']).catch(fail)
    })
    return async () => {
      cancel()
      await close()
    }
  })
}
