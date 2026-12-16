import { lstatSync } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { discoverBaselineInstructionFiles } from '@deepseek-ai/dsh-agent-instructions'
import type { Choice, Dialogs } from './dialog.ts'
import { bad, muted, plain } from './style.ts'

export async function chooseInstructions(ctx: Context, agent: Agent, dialogs: Dialogs, signal: AbortSignal) {
  const name = '@deepseek-ai/dsh-agent-instructions'
  const active = ctx.agentPresets.inspectCompositions(agent.ctx).some(p => p.modules.some(m => m.moduleName === name))
  if (!active) throw new Error('请切换到加载项目指令的模式，如标准模式')
  if (ctx.workingDirectory.host(agent.session)) throw new Error('请在本机工作区编辑项目指令')
  const cwd = ctx.workingDirectory.get(agent.session)
  const found = await discoverBaselineInstructionFiles({ cwd, signal })
  const user = ctx.get('dshHomePath')!('AGENTS.md')
  const project = join(cwd, 'AGENTS.md')
  const files = [
    { absolutePath: user, displayPath: found.find(file => file.absolutePath === user)?.displayPath ?? '$DSH_HOME/AGENTS.md' },
    { absolutePath: project, displayPath: './AGENTS.md' },
    ...found.filter(file => file.absolutePath !== user && file.absolutePath !== project),
  ]
  const choice = await dialogs.open({
    title: '指令文件',
    items: files.map(({ displayPath }, index) => ({
      label: index === 0 ? '用户指令' : index === 1 ? '项目指令' : displayPath,
      description: index < 2 ? displayPath : undefined,
    })),
    description: (_, index) => ['', plain(files[index]!.absolutePath)],
    footer: () => '↑/↓ 选择 · Enter 用编辑器打开 · Esc 关闭',
  }, signal)
  if (!choice) return
  const file = files[choice.index]!
  if (lstatSync(file.absolutePath, { throwIfNoEntry: false })?.isSymbolicLink()) {
    const target = await realpath(file.absolutePath)
    const answer = await dialogs.open({
      title: '打开指令文件指向的目标？',
      description: () => ['', plain(file.absolutePath), '→ ' + plain(target)],
      items: [{ label: '取消' }, { label: '打开目标文件' }],
    }, signal)
    if (answer?.index !== 1) return
    return { absolutePath: target, displayPath: target }
  }
  return file
}

const grants = new WeakMap<Agent, Map<string, () => Promise<void>>>()

export async function addDirectory(ctx: Context, agent: Agent, dialogs: Dialogs, signal: AbortSignal, path?: string): Promise<string> {
  const { session } = agent
  const policy = ctx.sandboxPolicy.resolve({ session })
  if (ctx.workingDirectory.host(session)) return '请在本机工作区添加目录'
  if (policy.mode !== 'workspace-write') return '当前沙箱模式为 ' + policy.mode + '，添加目录适用于工作区写入模式'
  const cancelled = '已取消添加目录'
  let error = ''
  let input = path ?? ''
  while (!signal.aborted) {
    if (!path) {
      const answer = await dialogs.open({
        title: '向工作区添加目录', items: [], freeText: true, search: '../other-project',
        initialText: input,
        description: () => ['', '本次会话的后续操作可以写入该目录及其子目录。', '', '目录路径'],
        extra: () => error ? [bad(error)] : [],
        footer: () => 'Enter 继续 · Esc 取消',
      }, signal)
      if (!answer) return cancelled
      input = answer.text
    }
    const requested = input === '~' || input.startsWith('~/') ? join(homedir(), input.slice(1)) : input
    let directory: string | undefined
    try {
      directory = await realpath(resolve(policy.workspaceRoot, requested))
      if (!(await stat(directory)).isDirectory()) error = '请选择目录'
      else if (directory === policy.workspaceRoot) error = '这里已是当前工作目录'
      else if (policy.additionalWritableRoots?.includes(directory)) error = '工作区已添加该目录'
      else error = ''
    } catch (reason) {
      error = plain(String(reason))
    }
    if (error || !directory) {
      if (path) return error
      continue
    }
    const confirm = await dialogs.open({
      title: '允许本次会话写入此目录？',
      description: () => ['', JSON.stringify(directory), '',
        '后续操作可写入此目录及其子目录。切换工作目录后授权仍然有效，恢复会话或创建分支时需重新添加。',
        ...(process.platform === 'win32' ? ['Windows 上仅 DSH 文件工具使用这项授权。'] : [])],
      items: [{ label: '取消' }, { label: '添加目录' }],
    }, signal)
    if (confirm?.index !== 1) return cancelled
    const current = ctx.sandboxPolicy.resolve({ session })
    if (current.mode !== policy.mode || current.workspaceRoot !== policy.workspaceRoot || ctx.workingDirectory.host(session)) {
      return '工作区已变更，请重新添加目录'
    }
    const registered = grants.get(agent) ?? new Map<string, () => Promise<void>>()
    const dispose = agent.ctx.effect(() => ctx.sandboxPolicy.registerWritableRoot(session, directory))
    registered.set(directory, dispose)
    grants.set(agent, registered)
    return '本次会话已添加写入目录 · ' + directory
  }
  return cancelled
}

export async function permissions(ctx: Context, agent: Agent, dialogs: Dialogs, signal: AbortSignal, sandbox: boolean) {
  const { session } = agent
  const policy = ctx.sandboxPolicy.resolve({ session })
  const mode = ctx.permissionPresets.current(session)
  const approval = ctx.approval.overrideOf(session) ?? ctx.approval.config.policy ?? 'ask'
  const modes = ctx.permissionPresets.catalog().options.map(m => ({
    label: m.value, current: m.value === mode,
    description: m.description ?? (m.name === m.value ? undefined : m.name),
  }))
  const registered = grants.get(agent)
  const workspace: Choice[] = [{ label: '添加目录…' }]
  for (const directory of registered?.keys() ?? []) workspace.push({ label: '撤销授权', description: directory, value: directory })
  const pages = [modes, workspace, []]
  let tab = 0
  const select = await dialogs.open({
    title: sandbox ? '沙箱' : '权限',
    tabBar: {
      labels: ['模式', '工作区', '配置'],
      get index() { return tab },
      select(index) { tab = index },
    },
    get initial() { return tab === 0 ? Math.max(0, modes.findIndex(m => m.current)) : 0 },
    get items() { return pages[tab]! },
    pick: () => tab !== 2,
    description: (_, index) => {
      if (tab === 0) return ['', '当前沙箱 · ' + policy.mode + '    审批 · ' + (approval === 'never' ? '拒绝审批请求' : '询问用户')]
      if (tab === 1) return ['', '工作目录 · ' + plain(policy.workspaceRoot),
        ...(index ? ['', plain(workspace[index]!.value!)] : [])]
      return ['', '权限模式 · ' + plain(mode), '沙箱模式 · ' + policy.mode, '审批策略 · ' + approval,
        '工作目录 · ' + plain(policy.workspaceRoot), '', '工作区写入模式下的额外目录',
        ...(policy.additionalWritableRoots?.map(path => plain(path)) ?? [muted('暂无额外目录')])]
    },
    footer: () => tab === 2 ? '←/→ 切换 · Esc 关闭' : '↑/↓ 选择 · ←/→ 切换 · Enter 确认 · Esc 关闭',
  }, signal)
  if (!select) return
  if (tab === 1) {
    const directory = workspace[select.index]!.value
    if (!directory) return addDirectory(ctx, agent, dialogs, signal)
    const answer = await dialogs.open({
      title: '撤销此目录的写入授权？',
      description: () => ['', plain(directory), '已启动的进程继续沿用原权限。'],
      items: [{ label: '保留授权' }, { label: '撤销授权' }],
    }, signal)
    if (answer?.index !== 1) return
    await registered!.get(directory)!()
    registered!.delete(directory)
    return '已撤销目录授权 · ' + directory
  }
  const next = modes[select.index]!.label
  if (ctx.permissionPresets.resolve(next).sandbox === 'danger-full-access' && mode !== next) {
    const consent = await dialogs.open({
      title: '本次会话切换为完全访问？',
      items: [{ label: '保留当前权限' }, { label: '切换为完全访问' }],
      description: () => ['此模式允许在工作区之外读写文件及执行命令，并会跳过常规工具审批。'],
    }, signal)
    if (consent?.index !== 1) return
  }
  ctx.permissionPresets.set(session, next)
}
