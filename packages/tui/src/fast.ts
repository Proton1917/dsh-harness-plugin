import type { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-llm-pi-ai'
import { matchesKey } from '@earendil-works/pi-tui'
import { z } from 'zod'
import type { Dialogs } from './dialog.ts'
import { astraModel, astraPriority, baseProvider, fastProvider, grokModel, grokStandard, isFast, isGrok } from './model-routes.ts'
import { clientHeaders, standardSpeed } from './service-tiers.ts'
import { modelTag, muted, plain } from './style.ts'

export interface FastRoute {
  baseURL: string
  apiKeyEnv: string
  model: string
  provider: string
  contextWindow: number
}

export function registerFast(ctx: Context, route: FastRoute) {
  return ctx.piAiProviders.register(fastProvider, {
    displayName: 'CCOR Fast', api: 'anthropic-messages', baseURL: route.baseURL, apiKeyEnv: route.apiKeyEnv,
    headers: clientHeaders,
    models: [{
      id: route.model, name: route.model.split('/').at(-1) + ' · ' + route.provider,
      contextWindow: route.contextWindow, input: ['text', 'image'],
      reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
      compat: { forceAdaptiveThinking: true, allowEmptySignature: true },
    }],
    reasoning: 'high',
  })
}

// DSH 的 Router 入口默认使用 Fast，Grok 标准档显式覆盖速度。预览使用与正式请求相同的字段。
async function checkRoute(ctx: Context, route: FastRoute, signal: AbortSignal, target: 'deepseek' | 'grok' | 'grok-fast') {
  const credential = await ctx.credentials.resolve(credentialRef(route.apiKeyEnv))
  if (!credential?.value) throw new Error('Fast mode 需要本机 Router 的 ' + route.apiKeyEnv + ' 凭据')
  const res = await fetch(new URL('/v1/messages', route.baseURL), {
    method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
    headers: {
      'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': credential.value.trim(),
      ...clientHeaders, 'x-cc-router-dry-run': '1',
    },
    body: JSON.stringify({ model: target === 'deepseek' ? route.model : grokModel, messages: [], max_tokens: 1,
      ...(target === 'grok' && standardSpeed) }),
  })
  if (!res.ok) throw new Error('Router 路由预览失败 · HTTP ' + res.status)
  if (target !== 'deepseek') {
    const fast = target === 'grok-fast'
    const result = z.object({
      target: z.literal(fast ? 'xai-build' : 'xai-oauth'),
      outgoing_model: z.literal(fast ? 'grok-4.7-build-fast' : 'grok-4.7'),
    })
    if (!result.safeParse(await res.json()).success) throw new Error('Router 的 Grok 线路与所选速度不符，已保留原设置')
    return
  }
  const expected = z.object({
    target: z.literal('openrouter'),
    outgoing_provider: z.object({ only: z.tuple([z.literal(route.provider)]), allow_fallbacks: z.literal(false) }),
  })
  if (!expected.safeParse(await res.json()).success) {
    throw new Error('Router 的当前线路与 ' + route.provider + ' 不符，已保留原模型')
  }
}

const rate = z.object({
  prompt: z.coerce.number().positive(), completion: z.coerce.number().positive(),
  input_cache_read: z.coerce.number().positive().optional(),
})
const endpoint = z.object({
  tag: z.literal('openai/fast'), service_tier: z.literal('priority'),
  pricing: rate.extend({ overrides: z.array(rate.extend({ min_prompt_tokens: z.number().int() })).optional() }),
})

async function priorityPrice(signal: AbortSignal) {
  const response = await fetch('https://openrouter.ai/api/v1/models/' + astraModel + '/endpoints', {
    signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]), redirect: 'error',
  })
  if (!response.ok) throw new Error('OpenRouter 费率查询失败 · HTTP ' + response.status)
  const { data } = z.object({ data: z.object({ endpoints: z.array(z.unknown()) }) }).parse(await response.json())
  const fast = data.endpoints.map(e => endpoint.safeParse(e)).find(e => e.success)
  if (!fast) throw new Error('OpenRouter 暂无可核实的 GPT-6.3 Astra Priority 费率')
  const { pricing } = fast.data
  const perMillion = (value: number) => '$' + Number((value * 1e6).toFixed(4))
  const prices = (p: z.infer<typeof rate>) => '输入 ' + perMillion(p.prompt) + '，输出 ' + perMillion(p.completion)
    + (p.input_cache_read ? '，缓存读取 ' + perMillion(p.input_cache_read) : '')
  return ['Priority 每百万 tokens · ' + prices(pricing),
    ...(pricing.overrides ?? []).map(p => '输入达到 ' + p.min_prompt_tokens.toLocaleString('en-US') + ' tokens 时，' + prices(p))]
}

// 从会话原有的选择和请求记录恢复。切换推理强度产生的 Fast 记录也会被跳过。
async function previousSelection(ctx: Context, agent: Agent): Promise<ModelSelection> {
  const events = await agent.session.readEvents()
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!
    if (event.type === 'model/selection' && event.data.provider !== fastProvider) return event.data
    if (event.type === 'request/header') {
      const { config, adapterDefaults } = event.data.header
      if (config.provider === fastProvider) continue
      const { provider, model, reasoningEffort } = config
      return { provider, model, ...(reasoningEffort && !adapterDefaults?.reasoningEffort && { reasoningEffort }) }
    }
  }
  return ctx.agentDefaultModel.currentSelection()
}

export async function fastMode(ctx: Context, agent: Agent, dialogs: Dialogs, route: FastRoute, signal: AbortSignal, arg = '') {
  const current = agent.model.current()!
  const grok = isGrok(current)
  const astra = baseProvider(current.provider) === 'openrouter' && current.model === astraModel
  const enabled = isFast(current)
  if (!grok && !astra && ![fastProvider, 'deepseek-official', 'deepseek-account'].includes(current.provider)) {
    return '当前模型未配置 Fast mode，已保留原模型'
  }
  let fees: string[] = []
  let feeStatus = '正在读取 OpenRouter 费率…'
  let next = enabled
  if (!arg) {
    const close = new AbortController()
    const pending = dialogs.open({
      title: '↯ Fast mode' + (grok ? ' · Grok 4.7' : astra ? ' · GPT-6.3 Astra' : ''), clickKey: ' ',
      items: [{
        get label() { return 'Fast mode  ' + (next ? 'ON' : 'OFF') },
        get description() { return grok ? (next ? 'Build Fast' : 'Standard') : astra ? (next ? 'Priority' : 'Standard') : route.provider },
      }],
      action(key) {
        if (key !== ' ' && !matchesKey(key, 'up') && !matchesKey(key, 'down')
          && !matchesKey(key, 'left') && !matchesKey(key, 'right')) return false
        next = !next
        return true
      },
      pick: () => !astra || enabled || !next || fees.length > 0,
      description: () => grok ? ['本机 Router · 标准和 Build Fast 共用 Grok 订阅额度。']
        : astra ? [...(fees.length ? fees : [feeStatus]), 'Priority 费率高于标准档，按实际用量计费。关闭后恢复标准档。']
          : ['通过 CCOR 使用 OpenRouter 的快速线路，费用按供应商费率计算。'],
      extra: (_, width) => grok || astra ? [] : ['', muted(plain((width <= 42 ? route.provider + ' · ' : '') + route.model))],
      footer: () => astra && !enabled && next && !fees.length ? '确认费率后可开启 · Esc 取消'
        : '↑/↓、空格或点击切换 · Enter 确认 · Esc 取消',
    }, signal)
    if (astra && !signal.aborted) {
      const dialog = dialogs.active!
      void priorityPrice(AbortSignal.any([signal, close.signal])).then(prices => {
        fees = prices
      }, () => {
        feeStatus = '无法取得 Priority 费率，请稍后重新打开。'
      }).finally(() => {
        if (!close.signal.aborted) dialog.refreshChoices(true)
      })
    }
    const answer = await pending
    close.abort()
    if (!answer) next = enabled
  } else if (arg === 'on' || arg === 'off') next = arg === 'on'
  else throw new Error('用法为 /fast [on|off]')
  if (next === enabled) return 'Fast mode 保持' + (enabled ? '开启' : '关闭')
  if (grok || astra) {
    if (grok) await checkRoute(ctx, route, signal, next ? 'grok-fast' : 'grok')
    if (astra && next && arg) fees = await priorityPrice(signal)
    const provider = grok ? (next ? 'local-router' : grokStandard) : (next ? astraPriority : 'openrouter')
    const info = await ctx.llm.resolveModelInfo(provider, current.model, signal)
    signal.throwIfAborted()
    agent.model.select({ ...current, provider })
    const label = grok ? (next ? 'Build Fast' : 'Standard') : (next ? 'Priority' : 'Standard')
    return [info.name + ' · ' + label + ' · 本次会话', ...(next && arg ? fees : [])].join('\n')
  }
  if (!next) {
    const original = await previousSelection(ctx, agent)
    signal.throwIfAborted()
    agent.model.select(original)
    return 'Fast mode 已关闭 · ' + modelTag(original)
  }
  await checkRoute(ctx, route, signal, 'deepseek')
  const info = await ctx.llm.resolveModelInfo(fastProvider, route.model, signal)
  const effort = info.reasoning?.efforts.find(e => e.id === current.reasoningEffort)?.id ?? info.reasoning?.defaultEffort
  signal.throwIfAborted()
  // 首次提问前，默认路由只存在于进程选项中。把它记入同一条会话日志，恢复时可精确切回。
  agent.model.select(current)
  agent.model.select({ provider: fastProvider, model: route.model, ...(effort && { reasoningEffort: effort }) })
  return '↯ Fast mode 已开启 · ' + route.provider
}
