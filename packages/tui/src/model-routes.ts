import type { ModelSelection } from '@deepseek-ai/dsh-agent'

export const fastProvider = 'tui-ccor-fast'
export const grokStandard = 'tui-grok-standard'
export const astraPriority = 'tui-astra-priority'
export const grokModel = 'cc/grok-4.7'
export const astraModel = 'openai/gpt-6.3-astra'

// 速度档随 DSH 的会话模型选择保存。菜单、额度和用量按实际提供方归类。
export function baseProvider(provider: string): string {
  if (provider === grokStandard) return 'local-router'
  if (provider === astraPriority) return 'openrouter'
  return provider
}

export function isGrok(model: ModelSelection | { provider: string; id: string }): boolean {
  return baseProvider(model.provider) === 'local-router' && ('model' in model ? model.model : model.id) === grokModel
}

export function isFast(model: ModelSelection): boolean {
  return model.provider === fastProvider || model.provider === astraPriority || (isGrok(model) && model.provider !== grokStandard)
}
