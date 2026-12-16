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
import type { JobId } from '@deepseek-ai/dsh-jobs'
import { createUserMessage, type LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-plan-mode'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-data'
import type {} from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-session-title'
import type { ShellExecution } from '@deepseek-ai/dsh-shell'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-token-meter'
import type {} from '@deepseek-ai/dsh-user-questions'
import {
  getNativeClipboard, HStack, Input, matchesKey, TuiAltScreen, visibleWidth, VStack,
  type Component, type TuiMouseEvent,
} from '@earendil-works/pi-tui'
import { Composer } from './composer.ts'
import { messagePrompt, type DraftImage, type Prompt } from './prompt.ts'
import { Dialogs, type Choice } from './dialog.ts'
import { approve, ask, availableModels, chooseEffort, chooseModel, chooseTurn, help } from './pickers.ts'
import { chooseSession, inputHistory, projectAt, projects, recentInputs, replay, resumable, sessionList, type HistoryItem, type ProjectStore, type Receipt } from './session-menu.ts'
import { ChatTerminal, copyReply, openEditor, readImage } from './terminal-actions.ts'
import { modeAlias, modeChoice, selectMode } from './mode-menu.ts'
import { presetName, presetSetup } from './presets.ts'
import { accent, bad, barColors, expandedBackground, fit, good, header, line, muted, pad, plain, prompt, selectTheme, white } from './style.ts'
import { TranscriptSearch } from './transcript-search.ts'
import { rewindCommand } from './summarize.ts'
import { copyResponse, exportSession, sideQuestion, SideAnswer, usageRows } from './session-actions.ts'
import { elapsedLabel, setMotion } from './activity.ts'
import { chooseTheme, configHelp, configure, display, scrollSpeed, settingsDialog, type DisplayStore, type SettingsTab } from './preferences.ts'
import { DiffPanel } from './diff-panel.ts'
import { background, jobSummary, live, shellDetail, tasks, waitForShell } from './tasks.ts'
import { fastMode, fastProvider, registerFast, type FastRoute } from './fast.ts'
import { initSkill } from './init.ts'
import { label as keyLabel, pressed, Shortcuts } from './keybindings.ts'
import { Transcript, TranscriptViewport, type TurnPoint } from './transcript.ts'

export const name = 'tui'
export const Config = schema.object({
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
  'credentials', 'piAiProviders',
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
  { label: '/fast', hint: '[on|off]', description: '切换 Fast mode · CCOR 快速线路' },
  { label: '/init', description: initSkill.description },
  { label: '/mode', hint: '[模式]', description: '切换标准、聊天、PTC、极简或创造模式' },
  { label: '/tools', description: '查看当前模式向模型开放的工具' },
  { label: '/context', hint: '[all]', description: '查看上下文用量、工具和技能' },
  { label: '/agents', description: '查看当前会话的子代理' },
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
  { label: '/permissions', description: '选择当前会话的权限模式' },
  { label: '/skills', description: '查看可用技能' },
  { label: '/status', description: '查看当前模型、模式和会话' },
  { label: '/exit', description: '退出终端界面' },
]
const commandAliases = new Map([
  ['new', 'clear'], ['reset', 'clear'], ['name', 'rename'], ['continue', 'resume'],
  ['cost', 'usage'], ['stats', 'usage'], ['quit', 'exit'], ['allowed-tools', 'permissions'],
  ['checkpoint', 'rewind'], ['undo', 'rewind'], ['bashes', 'tasks'], ['list-agents', 'agents'], ['peers', 'agents'],
])

const descriptions: Record<string, string> = {
  plan: '进入计划模式 · /plan off 退出', permission: '查看或选择权限模式',
  compact: '压缩对话上下文', goal: '管理当前会话目标', feedback: '提交反馈',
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
  private readonly dialogs = new Dialogs(() => this.redraw())
  private readonly version = getDshRuntimeVersion()
  private readonly composer = new Composer(this.ui, {
    cwd: () => this.cwd,
    ignore: () => this.display.global.get().ignore,
    commands: query => this.commands(query),
    arguments: command => this.arguments(command),
    submit: (input, shell) => this.perform(() => this.submit(input, shell)),
    recallQueued: () => this.recallQueued(),
    runningTasks: () => this.operation ? 0 : this.ctx.jobs.list(this.agent.session.id).filter(live).length,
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
  })
  private readonly viewport = new TranscriptViewport({
    render: width => this.conversation(width),
    invalidate: () => { this.lines = [] },
    handleMouse: event => {
      if (this.verbose || this.dialogs.active) return
      if (event.type !== 'move' && !(event.type === 'click' && event.button === 'left')) return
      if (this.transcript.pointer(event.type, event.x, event.y - this.headerRows)) return { handled: true, render: true }
    },
  }, { primary: true, follow: 'end' })
  private readonly diff = new DiffPanel(() => this.terminal.rows, () => this.transcript, () => this.composer.patches,
    () => this.redraw(), error => this.failure(error))

  private handle: AgentHandle | undefined
  private projects!: ProjectStore
  private display!: DisplayStore
  private scheme: 'light' | 'dark' = 'dark'
  private focused = false
  private shortcuts!: Shortcuts
  private transcript!: Transcript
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
  private foreground: { command: string; detach: () => void; started: number; tail: string } | undefined
  private foregroundWrite: Promise<void> | undefined
  private readonly backgroundWrites = new Set<Promise<void>>()
  private editorOffset = 0
  private timer: NodeJS.Timeout | undefined
  private operation: AbortController | undefined
  private sideAnswer: SideAnswer | undefined
  private active = false
  private disposed = false

  constructor(private readonly ctx: Context, private readonly requestExit: () => void,
    private readonly fast: FastRoute) {}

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

  async start(resume?: string, latest = false, fork = false): Promise<void> {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('请在交互式终端中启动 dsh')
    const ctx = this.ctx
    this.projects = await ctx.storageDomain.open(projects)
    this.display = await ctx.storageDomain.open(display)
    this.applyPreferences()
    this.modes = (await this.ctx.agentPresets.list()).map(modeChoice)
    let id: SessionId | undefined
    if (latest) {
      const project = await projectAt(process.cwd())
      id = (await sessionList(ctx, this.projects)).find(e => e.project.common === project.common)?.id
      if (!id) throw new Error('当前项目暂无可继续的终端会话')
    } else if (resume?.startsWith('tui-')) id = SessionId(resume)
    await this.attach(id)
    if (this.disposed) return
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
      if (session !== this.handle?.agent.session) return
      this.transcript.push(event)
      if (event.type === 'turn/end' && this.active && !['aborted', 'interrupted'].includes(event.data.reason.kind)) {
        this.terminal.notify(this.display.global.get().notifChannel, '本轮已结束')
      }
      if (event.type === 'turn/start' || this.timer) this.holdReadingPosition()
      if (event.type === 'turn/end' || event.type === 'job/settled') this.refreshFiles()
      if (event.type === 'workspace-root/change') {
        const shown = this.diff.open
        this.diff.begin(this.cwd, event.time)
        if (shown) this.perform(() => this.diff.refresh(this.cwd))
        this.composer.changeDirectory()
        this.perform(() => this.refreshSkills())
      }
      if (event.type === 'session/title' || event.type === 'turn/start' || event.type === 'workspace-root/change') {
        const cwd = this.cwd
        this.perform(async () => {
          await this.projects.table('sessions').put(session.id, await projectAt(cwd))
        })
      }
      this.redraw()
    })
    ctx.on('agent/assistant-stream', ({ agent, frame }) => {
      if (agent !== this.handle?.agent) return
      this.holdReadingPosition()
      this.transcript.stream(frame)
      this.redraw()
    })
    ctx.on('agent/status', ({ agent, status }) => {
      if (agent === this.handle?.agent) this.animate(status === 'running')
    })
    ctx.on('approval/request', (req, next) => {
      if (req.agent !== this.handle?.agent) return next()
      if (this.active) this.terminal.notify(this.display.global.get().notifChannel, '等待审批')
      return approve(this.dialogs, req, this.transcript)
    })
    ctx.on('user-questions/request', (req, next) => {
      if (req.agent !== this.handle?.agent) return next()
      if (this.active) this.terminal.notify(this.display.global.get().notifChannel, '等待回答')
      return ask(this.dialogs, req, input => this.perform(() => this.edit(input.getValue(), false, input)),
        text => this.composer.recover({ label: text }, '已保留自填内容，按 ↑ 取回'))
    })
    // 分屏时终端可能先缩小再恢复原尺寸，Node 合并信号后不会触发 stdout.resize。
    // pi-tui 在拖动时照常排版，分屏动画结束后丢弃旧帧，补画一次整个可见区。
    if (process.platform !== 'win32') ctx.effect(() => {
      let repaint: NodeJS.Timeout | undefined
      const onResize = () => {
        clearTimeout(repaint)
        if (!this.active) return
        repaint = setTimeout(() => {
          if (this.active) this.ui.requestRender(true)
        }, 160)
      }
      process.on('SIGWINCH', onResize)
      return () => {
        clearTimeout(repaint)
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
    const history = new HStack([
      { component: this.viewport, basis: 0, grow: 55, minSize: 1 },
      { component: this.diff.component, basis: 0, grow: 45, minSize: 1, visible: v => this.diff.open && v.width >= 110 },
    ])
    this.ui.setLayoutRoot(new VStack([
      { component: history, basis: 0, grow: 1, minSize: 1 },
      { component: this, basis: 'auto', shrink: 1, minSize: 1 },
    ], { gap: 1 }))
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
    this.animate(this.agent.status === 'running')
    if (resume !== undefined && !id) {
      const selected = await chooseSession(ctx, this.agent, this.dialogs, this.projects, this.display.global.get(), resume)
      if (!selected) return
      await this.attach(selected)
    }
    if (fork) await this.branch()
    this.redraw()
  }

  private async attach(id?: SessionId, point?: Pick<TurnPoint, 'at'>, mode?: string): Promise<void> {
    if (this.handle && this.agent.status === 'running') throw new Error('请等本轮结束，或按 Esc 中断')
    const cwd = this.handle ? this.cwd : process.cwd()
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
    const transcript = new Transcript(next.agent, this.ctx.tools, () => this.redraw())
    let history: HistoryItem[] = []
    try {
      if (id) await this.ctx.workingDirectory.ensure(next.agent)
      if (id || point) {
        const events = await next.agent.session.readEvents()
        replay(transcript, this.projects, sessionId, events)
        history = inputHistory(events, this.projects.table('commands').get(sessionId))
      }
      if (this.disposed) return await next.dispose()
      await this.handle?.dispose()
    } catch (error) {
      await next.dispose()
      throw error
    }
    this.handle = next
    this.pressure = undefined
    this.transcript = transcript
    this.transcript.configure(this.display.global.get(), this.focused)
    this.diff.begin(this.cwd, next.agent.session.header.createdAt)
    this.showTasks = false
    this.prefixTime = 0
    this.composer.resetHistory(history)
    this.viewport.scrollToEnd()
    this.ui.resetTextSelection()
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

  private animate(busy: boolean): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = busy ? setInterval(() => this.redraw(), 100) : undefined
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
      ? ' | ctx ' + Math.max(0, Math.floor(100 - used * 100 / capacity)) + '%' : ''
    const model = current.provider === fastProvider
      ? accent('↯ Fast') + ' · ' + plain(this.fast.provider + ' · ' + current.model.split('/').at(-1) + remaining)
      : plain(current.model + remaining)
    const preset = this.ctx.permissionPresets.current(this.agent.session)
    const plan = this.planning?.get(this.agent)
    const permission = (plan?.pending ?? plan?.active) ? accent('⏸ 计划模式') :
      preset === 'workspace-write' ? good('⏵ 工作区写入') : preset === 'read-only' ? accent('⏸ 只读') :
      preset === 'danger-full-access' ? bad('⚠ 完全访问') : plain(preset)
    const mode = accent(presetName(this.currentMode)) + muted(' /mode') + ' · ' + permission
    return { model, mode, effort, busy: !!this.timer || !!this.operation }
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
    return models.map(m => ({ label: m.id, value: m.provider + '/' + m.id, description: m.name + ' · ' + m.provider }))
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
    const image = await readImage()
    return { type: 'image', mediaType: 'image/png', data: Buffer.from(image).toString('base64') }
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
      this.composer.refreshPaths()
      this.transcript.configure(prefs, this.focused)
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
    const { usage, counts } = await usageRows(this.agent)
    while (!signal.aborted) {
      const state = this.status()
      const prefs = this.display.global.get()
      const info = [state.model, state.mode, this.agent.session.id, plain(this.cwd)]
      const { answer, changes, next } = await settingsDialog(this.dialogs, tab, selection, prefs, info, usage, counts)
      if (signal.aborted) return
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
      else if (key === 'permissions') await this.permissions()
      else if (key === 'keybindings') await this.externalEditor(() => this.shortcuts.edit())
    }
  }

  private async permissions(): Promise<void> {
    const modes = this.ctx.permissionPresets.catalog().options
    const mode = this.ctx.permissionPresets.current(this.agent.session)
    const select = await this.dialogs.open({
      title: '权限模式', initial: Math.max(0, modes.findIndex(m => m.value === mode)),
      items: modes.map(m => ({ label: m.value, description: m.description ?? (m.name === m.value ? undefined : m.name), current: m.value === mode })),
    })
    if (!select) return
    const next = modes[select.index]!.value
    if (next === 'danger-full-access' && mode !== next) {
      const consent = await this.dialogs.open({
        title: '本次会话切换为完全访问？',
        items: [{ label: '保留当前权限' }, { label: '切换为完全访问' }],
        description: () => ['此模式允许在工作区之外读写文件及执行命令，并会跳过常规工具审批。'],
      })
      if (consent?.index !== 1) return
    }
    this.ctx.permissionPresets.set(this.agent.session, next)
  }

  private async models(target?: string): Promise<void> {
    const owner = this.agent
    const result = await chooseModel(this.ctx, owner, this.dialogs, target)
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
    if (this.agent.status !== 'running') return false
    this.agent.cancel({ kind: 'user' }, { keepInbox: true })
    return true
  }

  private async command(label: string, result: Receipt['result'], shell?: Pick<Receipt, 'output' | 'failed' | 'jobId'>): Promise<void> {
    if (this.disposed && !shell) return
    const { id, seq } = this.agent.session
    const item = { label, result, ...shell, seq, time: Date.now() }
    if (!this.disposed) this.transcript.receipt(item)
    const receipts = this.projects.table('receipts')
    const sessions = this.projects.table('sessions')
    const cwd = shell && !sessions.get(id) ? this.cwd : undefined
    if (receipts.get(id)) await receipts.update(id, items => [...items, item])
    else await receipts.put(id, [item])
    if (cwd) {
      const project = await projectAt(cwd)
      if (!sessions.get(id)) await sessions.put(id, project)
    }
  }

  private async shell(command: string, signal: AbortSignal): Promise<void> {
    const sandboxPolicy = this.ctx.sandboxPolicy.resolve({ session: this.agent.session })
    const spec = this.ctx.shell.resolve({ command, workdir: this.cwd, signal, sandboxPolicy })
    let execution: ShellExecution
    try {
      execution = await this.ctx.shell.execute(spec)
    } catch (error) {
      // 在沙箱准备期间中断时，执行器直接返回取消原因，进程还未启动。
      if (signal.aborted && error === signal.reason) return this.command('!' + command, '已中断', { failed: true })
      throw error
    }
    const detached = Promise.withResolvers<JobId>()
    const detach = () => {
      if (execution.status !== 'running' || signal.aborted) return
      const owner = this.agent.session.id
      const job = background(this.ctx, owner, command, execution)
      this.foreground = undefined
      detached.resolve(job)
    }
    const foreground = this.foreground = { command, detach, started: Date.now(), tail: '' }
    const preview = setInterval(() => {
      const { delta } = execution.readOutput()
      if (delta) foreground.tail = plain((foreground.tail + delta).slice(-4096))
      this.redraw()
    }, 250)
    this.redraw()
    const result = await Promise.race([execution.result(), detached.promise]).finally(() => {
      clearInterval(preview)
      this.foreground = undefined
    })
    if (typeof result === 'string') {
      const owner = this.agent.session.id
      const registered = this.command('!' + command, '已转到后台 · /tasks 查看进度', { jobId: result })
      const save = this.perform(async () => {
        const note = await waitForShell(this.ctx, owner, result, spec.timeoutMs)
        if (this.handle?.agent.session.id === owner && !this.disposed) this.transcript.note(note.text, note.failed)
        // 快速结束的任务可能比初始记录先返回。按原会话和任务 ID 回填，避免影响后续命令。
        await registered
        if (note.output) await this.projects.table('receipts').update(owner, rows =>
          rows.map(row => row.jobId === result ? { ...row, output: note.output } : row))
      })
      this.backgroundWrites.add(save)
      void save.finally(() => this.backgroundWrites.delete(save))
      return registered
    }
    if (!this.disposed) this.refreshFiles()
    const output = plain(result.stdout.text + result.stderr.text).trimEnd()
    const failed = result.aborted || result.timedOut || result.exitCode !== 0
    await this.command('!' + command, shellDetail(result), { output, failed })
  }

  private get queued() {
    const { nextStep, nextTurn } = this.agent.inbox
    return [...nextStep, ...nextTurn].filter(m => m.source.kind === 'user')
  }

  private recallQueued(): boolean {
    const messages = this.queued
    if (!messages.length) return false
    const blocks = messages.flatMap(message => this.agent.inbox.remove(message.id) ? message.content : [])
    this.composer.recall(messagePrompt(blocks))
    return true
  }

  private sendQueued(): void {
    // 保留队首顺序。重新提交最后一条可唤醒结束中断后的 Agent，系统注入消息仍由 DSH 处理。
    const last = this.queued.at(-1)
    if (!last || !this.agent.inbox.remove(last.id)) return
    if (this.agent.status === 'running') this.agent.cancel({ kind: 'user' }, { keepInbox: true })
    this.agent.followup(last)
  }

  private async submit(input: Prompt, shell: boolean): Promise<void> {
    let text = input.label
    if (this.display.global.get().autoScroll) this.viewport.scrollToEnd()
    const typed = text.split(/\s/u, 1)[0]!
    const target = typed.startsWith('/') ? commandAliases.get(typed.slice(1)) : undefined
    const local = !!target || localCommands.some(c => c.label !== '/init' && typed === c.label)
    if (shell || (!input.parts && local)) {
      const commands = this.projects.table('commands')
      const { id, seq } = this.agent.session
      const entries = commands.get(id) ?? []
      if (entries.at(-1)?.label !== text) {
        this.perform(() => commands.put(id, [...entries, { label: text, time: Date.now(), seq }]))
      }
    }
    if (text === '/exit' || (target === 'exit' && text === typed)) return this.requestExit()
    const alias = text.startsWith('/') ? modeAlias(text.slice(1), this.modes) : undefined
    if (alias) text = '/mode ' + alias.value
    if (text === '/模式') text = '/mode'
    const parsed = parseCommand(text)
    const prefix = text.split(/\s/u, 1)[0]
    const command = text.startsWith('/') ? this.commands().find(c => c.label === prefix) : undefined
    const init = !shell && parsed?.name === initSkill.name
    if (init && (this.currentMode === 'chat' || this.currentMode === 'minimal')) {
      return this.command(text, '当前模式未加载项目技能。请先用 /mode 切换到标准、PTC 或创造模式。')
    }
    const skill = init || (command && this.skills.includes(command))
    if (input.parts && (shell || (text.startsWith('/') && !skill))) {
      this.composer.recall(input)
      return this.composer.flash('请把图片随对话消息发送')
    }
    if ((!text.startsWith('/') && !shell) || skill) {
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
      owner.followup(createUserMessage({ content, source: { kind: 'user' } }))
      if (patches) selection.clear()
      return
    }
    if (this.operation) {
      this.composer.setText(text)
      return this.composer.flash('已有命令正在执行')
    }
    const operation = this.operation = new AbortController()
    try {
      const arg = parsed?.rawInput.trim()
      if (shell) {
        this.foregroundWrite = this.shell(text.slice(1), operation.signal)
        return await this.foregroundWrite
      }
      const name = target ?? parsed?.name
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
          return await this.settings(parsed?.name === 'stats' ? 'stats' : name, operation.signal)
        case 'scroll-speed':
        case 'theme':
          return await this.displayPicker(name === 'theme' ? 'theme' : 'speed')
        case 'focus':
          this.focused = !this.focused
          this.transcript.collapseAll()
          this.transcript.configure(this.display.global.get(), this.focused)
          return await this.command(text, this.focused ? '已开启专注视图' : '已关闭专注视图')
        case 'color': {
          const color = arg ? barColors.find(name => name === arg) : barColors[Math.floor(Math.random() * (barColors.length - 1))]
          if (!color) throw new Error('可选颜色为 ' + barColors.join('、'))
          const table = this.display.table('bar')
          if (color === 'default') await table.delete(this.agent.session.id)
          else await table.put(this.agent.session.id, color)
          return await this.command(text, color === 'default' ? '已恢复默认颜色' : '输入框颜色 · ' + color)
        }
        case 'cd': {
          if (this.agent.status === 'running') throw new Error('请在本轮结束后切换工作目录')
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
          return await this.command(text, { model: this.agent.model.current()!.model, count: used, capacity, composition: contextBreakdown, tools, skills })
        }
        case 'export':
          return await this.command(text, await exportSession(this.agent.session, this.cwd, this.dialogs, arg))
        case 'rename': {
          const entered = arg || (await this.dialogs.open({ title: '重命名会话', items: [], freeText: true }))?.text
          if (entered) await this.command(text, this.ctx.sessionTitle.rename(this.agent.session, entered).title)
          return
        }
        case 'agents': {
          const children = await this.ctx.subagents.listDescendants(this.agent.session.id, operation.signal)
          const items = children.map(c => ({
            label: c.kind === 'child' ? c.path ?? c.label ?? c.id : c.id,
            description: c.kind === 'child' ? c.activity + ' · ' + c.mode : c.reason,
          }))
          await this.dialogs.open({
            title: '子代理', items,
            description: () => items.length ? [] : ['当前会话暂无子代理'],
            footer: () => '↑/↓ 浏览 · Esc 关闭',
          })
          return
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
          const choice = await this.dialogs.open({ title: '技能', search: '搜索技能', items: this.skills })
          if (choice) this.composer.setCommand(this.skills[choice.index]!.label)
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
        case 'permissions':
          return await this.permissions()
        case 'tasks':
          return await tasks(this.ctx, this.agent.session.id, this.dialogs, operation.signal)
        case 'diff':
          if (this.diff.open) this.diff.close()
          else if (this.terminal.columns < 110) return await this.command(text, '请把终端加宽到至少 110 列')
          else await this.diff.refresh(this.cwd)
          return await this.command(text, this.diff.open ? '已显示文件改动' : '已收起文件改动')
        default:
          if (!await this.ctx.commands.execute(this.agent, text, [], operation.signal)) {
            this.transcript.note('找不到命令 ' + text + '，输入 /help 查看命令', true)
          }
      }
    } finally {
      this.foregroundWrite = undefined
      this.operation = undefined
    }
  }

  private conversation(width: number): string[] {
    const model = this.agent.model.current()!
    const effort = model.reasoningEffort ?? this.modelInfo?.reasoning?.defaultEffort
    const label = (this.modelInfo?.name ?? model.model) + (effort ? ' · ' + effort : '')
    const heading = header(width, this.version, label, model.provider === fastProvider ? 'CCOR Fast' : model.provider, this.cwd)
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
      this.search.update(this.lines, this.headerRows)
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
        this.search?.update(this.lines, this.headerRows)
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
    return !!this.dialogs.active
  }

  handleInput(data: string): void {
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
    if (this.dialogs.active) return this.dialogs.active.handleInput(data)
    if (this.verbose) return this.showTranscript(data)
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
    if (this.foreground && pressed(data, 'task:background')) {
      try {
        this.foreground.detach()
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
    if (prefixed && matchesKey(data, 'ctrl+s') && this.queued.length) return this.sendQueued()
    if (matchesKey(data, 'ctrl+x') && (showingDiff || this.queued.length)) {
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
    if (event.type === 'move' && this.transcript.hover()) return { handled: true, render: true }
    if (this.dialogs.active) return this.dialogs.active.handleMouse(event)
    if (!this.verbose) return this.composer.handleMouse({ ...event, y: event.y - this.editorOffset })
    return undefined
  }

  render(width: number): string[] {
    const rows = this.terminal.rows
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
    const state = this.status()
    const pending = this.queued
    const title = this.ctx.sessionTitle.get(this.agent.session)
    const editor = this.composer.render(width, { ...state, title: title?.source.kind === 'user' ? title.title : undefined, queued: pending.length > 0,
      tips: this.display.global.get().tips, color: this.display.table('bar').get(this.agent.session.id) ?? 'default' })
    const fixedRows = editor.length
    const attached = this.diff.attachedNames
    if (attached.length) editor.unshift(fit(accent('  随下条提问发送改动 · ' + attached.join('、') + ' · 点击已附上取消'), width))
    if (this.showTasks) {
      const todos = this.transcript.todos.map(t => (t.status === 'completed' ? good('✓ ') : t.status === 'in_progress' ? accent('◉ ') : '○ ') + plain(t.content))
      const jobs = this.ctx.jobs.list(this.agent.session.id).map(j => jobSummary(j) + ' · ' + plain(j.label))
      editor.unshift(...[...todos, ...jobs].slice(0, Math.max(1, Math.floor(rows / 4))).map(s => fit('  ' + s, width)))
    }
    if (this.timer) editor.unshift(this.transcript.activity.line(width, state.effort), '')
    if (this.foreground) {
      const { command, started, tail } = this.foreground
      const elapsed = elapsedLabel(Date.now() - started)
      const output = tail.trimEnd()
      const lines = output ? output.split('\n').slice(-3) : []
      lines.push('正在执行 ' + elapsed + ' · ' + keyLabel('task:background') + ' 转到后台')
      editor.unshift(fit('! ' + plain(command), width),
        ...lines.map((row, i) => muted(fit((i ? '     ' : '  ⎿  ') + row, width))), '')
    }
    if (pending.length) {
      const summary = pending.length === 1 ? '已排队' : pending.length + ' 条消息已排队'
      editor.unshift(...pending.slice(0, 3).map(m => prompt(pad('❯ ' + plain(messagePrompt(m.content).label), width))),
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
    this.diff.dispose()
    this.composer.dispose()
    if (this.timer) clearInterval(this.timer)
    this.dialogs.closeAll()
    const foregroundWrite = this.foregroundWrite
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
      // 前台命令写入退出结果时还要读取会话。后台命令则由会话释放时停止。
      try {
        await foregroundWrite
      } finally {
        await this.handle?.dispose()
        await Promise.all(this.backgroundWrites)
      }
    } finally {
      // 最后一帧可能在 drainInput 期间绘制，终端停止后再关闭界面使用的存储。
      await Promise.all([this.display?.close(), this.projects?.close()])
    }
  }
}

export function apply(ctx: Context, config: { fast: FastRoute }): void {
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
