import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AgentPreset } from '@deepseek-ai/dsh-agent-preset-registry'
import type { Choice, Dialogs } from './dialog.ts'
import { presetName } from './presets.ts'
import { muted, plain } from './style.ts'

const uses: Record<string, string> = {
  standard: '处理代码和文件，使用终端、检索和编辑工具',
  chat: '专注对话，按配置使用网页检索和链接阅读',
  ptc: '用程序批量调用工具，筛选、汇总结果',
  minimal: '使用终端和图片读取工具，支持上下文压缩',
  cordis: '定制 DeepSeek Harness，开发插件或组合新模式',
}

export function modeChoice(preset: AgentPreset): Choice {
  const name = preset.name ?? presetName(preset.id)
  return {
    label: name,
    value: preset.id,
    description: preset.broken ? '加载失败 · ' + preset.broken : preset.description ?? uses[preset.id] ?? preset.id,
  }
}

export function modeAlias(input: string, modes: Choice[]): Choice | undefined {
  const key = input.toLowerCase().replace(/\s+/gu, '').replace(/模式$/u, '')
  if (!key) return
  return modes.find(m => m.value === key || (key === 'creator' && m.value === 'cordis')
    || m.label.toLowerCase().replace(/\s+/gu, '').replace(/模式$/u, '') === key)
}

export async function selectMode(
  ctx: Context, agent: Agent, dialogs: Dialogs, target: string | undefined,
  newSession: (id: string) => Promise<void>,
): Promise<string | undefined> {
  const registry = ctx.agentPresets
  const current = registry.composedPreset(agent.ctx)
  const presets = await registry.list()
  const choices = presets.map(p => ({ ...modeChoice(p), current: current === p.id }))
  let id: string | undefined
  if (target) {
    id = modeAlias(target, choices)?.value
    if (!id) throw new Error('可选模式有 ' + choices.map(c => c.label).join('、'))
  } else {
    const answer = await dialogs.open({
      title: '选择模式', numbered: true, initial: Math.max(0, choices.findIndex(c => c.current)),
      items: choices,
      description: () => [muted('模式决定 Agent 可以使用的工具。已开始的对话会保留原模式。')],
      extra: (index, width) => width > 68 ? [] : ['', muted(plain(choices[index]?.description ?? ''))],
      footer: () => '↑/↓ 选择 · Enter 切换 · Esc 取消',
    })
    if (!answer) return
    id = choices[answer.index]!.value!
  }
  if (id === current) return id
  if (agent.status === 'running') throw new Error('请等本轮结束，或按 Esc 中断')
  try {
    await registry.select(agent, id)
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'agent-preset/locked')) throw error
    const answer = await dialogs.open({
      title: '以「' + presetName(id) + '」新建会话？',
      description: () => ['当前对话已经开始，原记录可用 /resume 恢复。'],
      items: [{ label: '新建会话' }, { label: '留在当前会话' }],
    })
    if (answer?.index !== 0) return
    await newSession(id)
  }
  return id
}
