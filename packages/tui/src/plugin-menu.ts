import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { BundleInfo, PluginInfo } from '@deepseek-ai/dsh-plugin-manager'
import type { Dialogs } from './dialog.ts'
import { plain } from './style.ts'

interface Item {
  label: string
  description: string
  lines: string[]
  bundle?: BundleInfo
}

function phase(plugin: PluginInfo): string {
  if (!plugin.enabled) return '已禁用'
  if (!plugin.fiberPhase) return '未加载'
  return { active: '运行中', failed: '启动失败', pending: '等待依赖', loading: '加载中', unloading: '正在卸载' }[plugin.fiberPhase]
}

function extension(plugin: PluginInfo): Item {
  return {
    label: plugin.moduleName, description: phase(plugin) + ' · ' + plugin.entryId,
    lines: [phase(plugin), '条目 ID  ' + plugin.entryId, ...(plugin.diagnostic ? [plugin.diagnostic] : [])],
  }
}

function bundleRow(bundle: BundleInfo, plugins: Map<string, PluginInfo>, started: readonly string[]): Item {
  const status = bundle.error ? '配置异常' : bundle.availability === 'missing' ? '按需安装' :
    bundle.enabled ? '已启用' : '未启用'
  const rows = bundle.rows.map(row => {
    const plugin = row.entryId && plugins.get(row.entryId)
    return (plugin ? phase(plugin) : '未加载') + '  ' + row.moduleName + ' · ' + row.rowId
  })
  const pendingRestart = started.includes(bundle.name) !== bundle.enabled
  const toggle = (bundle.optional || bundle.removable) && !bundle.readOnlyReason && !bundle.error &&
    bundle.availability !== 'missing' && !bundle.rows.some(row => row.moduleName === '@proton1917/dsh-tui')
  return {
    label: bundle.name, description: [status, pendingRestart && '待重启', bundle.version].filter(Boolean).join(' · '),
    ...(toggle && { bundle }),
    lines: [bundle.description ?? '', 'Profile  ' + status, '包版本  ' + (bundle.version ?? bundle.installTarget?.version ?? '未知'),
      ...(pendingRestart ? ['本次启动使用变更前的设置。'] : []),
      ...(bundle.error ? [bundle.error.code] : []), '', ...rows],
  }
}

async function browse(dialogs: Dialogs, title: string, sections: { name: string; items: Item[]; empty: string }[],
  signal: AbortSignal): Promise<BundleInfo | undefined> {
  let tab = 0
  let initial: { initial: number; initialText: string } | undefined
  while (!signal.aborted) {
    let toggle = false
    const result = await dialogs.open({
      title, ...initial,
      ...(sections.length > 1 && {
        tabBar: { labels: sections.map(page => page.name), get index() { return tab }, select: i => { tab = i } },
      }),
      get items() { return sections[tab]!.items },
      get search() { return sections[tab]!.items.length ? '搜索名称或状态' : undefined },
      searchFirst: 'submit', searchOnType: true, pageSize: 15,
      description: () => sections[tab]!.items.length ? [] : ['', sections[tab]!.empty],
      action(key, index, searching) {
        if (key !== ' ' || searching || !sections[tab]!.items[index]?.bundle) return false
        toggle = true
        return 'submit'
      },
      footer: (i, searching) => (sections.length > 1 ? 'Tab 切换 · ' : '') + (sections[tab]!.items.length ? '↑/↓ 选择 · Enter 详情 · ' : '')
        + (sections[tab]!.items[i]?.bundle && !searching ? '空格切换 · ' : '') + 'Esc 关闭',
    }, signal)
    if (!result) return
    const entry = sections[tab]!.items[result.index]!
    initial = { initial: result.index, initialText: result.query }
    const { bundle } = entry
    const change = bundle?.enabled ? '停用' : '启用'
    if (!toggle) {
      const detail = await dialogs.open({
        title: plain(entry.label), items: bundle ? [{ label: '返回列表' }, { label: change + '插件包…' }] : [], confirmEmpty: true,
        description: () => ['', ...entry.lines.map(plain)],
        footer: () => bundle ? '↑/↓ 选择 · PgUp/PgDn 滚动 · Enter 确认 · Esc 返回' : '↑/↓ 滚动 · Enter 或 Esc 返回',
      }, signal)
      if (detail?.index !== 1) continue
    }
    if (bundle) {
      const confirm = await dialogs.open({
        title: '在当前 Profile 中' + change + '插件包？',
        description: () => ['', plain(bundle.name), plain(bundle.description ?? ''), '', 'DSH 将保存选择，终端重启后按新配置加载。'],
        items: [{ label: '取消' }, { label: change + '插件包' }],
      }, signal)
      if (confirm?.index === 1) return bundle
    }
  }
}

export async function pluginMenu(ctx: Context, agent: Agent, dialogs: Dialogs, page: 'plugin' | 'mcp' | 'hooks', signal: AbortSignal) {
  const manager = ctx.get('pluginManager')
  const entries = manager ? await manager.listPlugins() : []
  if (page === 'mcp') {
    const tools = ctx.tools.getAll(agent).filter(tool => tool.name.startsWith('mcp__')).map(tool => ({
      label: tool.name, description: tool.description, lines: [tool.description],
    }))
    const clients = entries.filter(e => e.moduleName === '@deepseek-ai/dsh-mcp-client')
    await browse(dialogs, 'MCP', [
      { name: '工具', items: tools, empty: '当前模式暂无 MCP 工具' },
      { name: '客户端', items: clients.map(extension), empty: '当前 Profile 暂无 MCP 客户端条目' },
    ], signal)
    return
  }
  if (!manager) throw new Error('当前 Profile 未启用插件管理服务')
  if (page === 'hooks') {
    const hooks = entries.filter(e => e.moduleName.startsWith('@deepseek-ai/dsh-hooks-'))
    await browse(dialogs, 'Hooks', [
      { name: '事件桥接', items: hooks.map(extension), empty: '当前 Profile 暂无 Claude Code 或 Codex 事件桥接插件' },
    ], signal)
    return
  }
  const plugins = new Map(entries.map(e => [e.entryId, e]))
  const bundles = await manager.listBundles()
  const available = bundles.filter(b => b.official && !b.enabled && b.listedByDefault !== false)
  const installed = bundles.filter(b => b.enabled || b.installed)
  const failed = entries.filter(e => e.fiberPhase === 'failed')
  const active = ctx.agentPresets.inspectCompositions(agent.ctx).flatMap(preset => preset.modules.map(module => ({
    label: module.moduleName, description: preset.id, lines: ['运行中 · ' + preset.id, module.moduleName],
  })))
  const describe = (bundle: BundleInfo) => bundleRow(bundle, plugins, ctx.profileContext.startedBundles)
  const target = await browse(dialogs, '插件', [
    { name: '已安装', items: installed.map(describe), empty: '当前 Profile 暂无插件包' },
    { name: '官方目录', items: available.map(describe), empty: '暂无其他官方插件包' },
    { name: 'Profile', items: entries.map(extension), empty: '暂无插件条目' },
    { name: '当前模式', items: active, empty: '当前模式暂无运行中的插件' },
    { name: '错误', items: [...failed.map(extension), ...bundles.filter(b => b.error).map(describe)],
      empty: '当前 Profile 暂无插件加载错误' },
  ], signal)
  if (!target || signal.aborted) return
  const result = await manager.setBundleEnabled(target.name, !target.enabled)
  const label = plain(target.name)
  const status = target.enabled ? '停用' : '启用'
  switch (result.application) {
    case 'applied': return label + ' 已' + status
    case 'restart-required': return '已保存 · 重启终端后' + status + ' ' + label
    case 'overridden': return '已保存 ' + label + ' 的选择，当前配置被其他设置覆盖'
    case 'failed': throw new Error(label + ' ' + status + '失败 · ' + (result.error?.diagnostic ?? result.error?.code ?? result.stage))
    case 'cancelled': return '已取消' + status + ' ' + label
  }
}
