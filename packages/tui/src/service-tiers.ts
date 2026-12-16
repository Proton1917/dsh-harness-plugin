import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-fs'
import { normalizeApiKey } from '@deepseek-ai/dsh-credentials'
import { LlmError, resolveImageAttachmentAccess } from '@deepseek-ai/dsh-llm'
import { Config, PiAiAdapter, type PiAiModelProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { authContextFrom, credentialStoreFrom } from '@deepseek-ai/dsh-llm-pi-ai/src/auth.ts'
import { resolveProfiles } from '@deepseek-ai/dsh-llm-pi-ai/src/config.ts'
import type { FastRoute } from './fast.ts'
import { astraPriority, grokStandard } from './model-routes.ts'

export const modelsSchema = Config.dict!.providers!.inner!.dict!.models!
export const clientHeaders = { 'x-router-client': 'dsh' }
export const standardSpeed = { speed: 'standard' }
const priority = { service_tier: 'priority', provider: { only: ['openai/fast'], allow_fallbacks: false } }

export interface TerminalConfig {
  fast: FastRoute
  astraModels: PiAiModelProfile[]
  grokModels: PiAiModelProfile[]
}

// DSH 的普通提供方配置只能定制请求头。速度是请求体字段，仅在对应档位的 pi-ai 调用中设置。
export function registerTiers(ctx: Context, config: TerminalConfig) {
  const profiles = resolveProfiles({
    [grokStandard]: {
      api: 'anthropic-messages', baseURL: config.fast.baseURL, apiKeyEnv: config.fast.apiKeyEnv,
      headers: clientHeaders, models: config.grokModels,
    },
    [astraPriority]: {
      api: 'openai-responses', baseURL: 'https://openrouter.ai/api/v1', apiKeyEnv: 'OPENROUTER_API_KEY',
      reasoning: 'medium', models: config.astraModels,
    },
  })
  for (const [id, profile] of profiles) {
    const provider = profile.piProvider!
    const fields = id === grokStandard ? standardSpeed : priority
    profile.piProvider = {
      ...provider,
      streamSimple(model, context, options) {
        return provider.streamSimple(model, context, {
          ...options,
          onPayload(payload) {
            if (!payload || typeof payload !== 'object') throw new Error('模型请求体格式错误')
            return { ...payload, ...fields }
          },
        })
      },
    }
  }
  const adapter = new PiAiAdapter({
    profiles: () => profiles,
    auth: { credentials: credentialStoreFrom(ctx), authContext: authContextFrom(ctx) },
    async resolveApiKey(_, profile) {
      const key = await ctx.credentials.resolve(profile.apiKeyEnv!)
      if (!key?.value) throw new LlmError('缺少 ' + profile.apiKeyEnv, 'MISSING_CREDENTIAL')
      const checked = normalizeApiKey(key.value)
      if (!checked.ok) throw new LlmError('请检查 ' + profile.apiKeyEnv + ' 的格式', 'INVALID_CREDENTIAL')
      return checked.value
    },
    prepareHeaders: (request, headers) => ctx.waterfall('llm-pi-ai/request-headers', request, headers, () => headers),
    resolveAttachments: () => ctx.attachments,
    resolveImageAccess: (store, ref) => resolveImageAttachmentAccess(store, path => ctx.get('fs')?.processPathFromHostPath(path), ref),
  })
  return ctx.llm.registerAdapter([...profiles.keys()], adapter)
}
