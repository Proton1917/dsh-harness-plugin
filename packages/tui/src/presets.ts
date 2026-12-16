import type { Context } from '@deepseek-ai/cordis'
import { installModelSelection, type AgentSetup } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'

const names = new Map([
  ['standard', '标准模式'],
  ['chat', '聊天模式'],
  ['ptc', 'PTC 模式'],
  ['minimal', '极简模式'],
  ['cordis', '创造模式'],
])

export function presetName(id: string): string {
  return names.get(id) ?? id
}

export function presetSetup(ctx: Context): AgentSetup {
  return async (agentCtx, agent) => {
    // 空会话切换模式后，日志中的选择优先于创建时的会话头。旧会话沿用当前默认模式。
    const preset = ctx.agentPresets.presetForSession(agent.session)
    await ctx.agentPresets.mount(agentCtx, preset ?? undefined)
    installModelSelection(agentCtx)
  }
}
