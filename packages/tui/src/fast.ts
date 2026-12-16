import type { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-llm-pi-ai'
import { matchesKey } from '@earendil-works/pi-tui'
import { z } from 'zod'
import type { Dialogs } from './dialog.ts'
import { modelTag, muted, plain } from './style.ts'

export interface FastRoute {
  baseURL: string
  apiKeyEnv: string
  model: string
  provider: string
  contextWindow: number
}

export const fastProvider = 'tui-ccor-fast'
const clientHeaders = { 'x-router-client': 'dsh' }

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

// Router 的 dsh 客户端默认使用 Fast。预览与 pi-ai 发送相同的模型和客户端标记，
// 省略速度字段，核实实际目标，防止共享入口改为标准线路后仍显示 Fast。
async function checkFast(ctx: Context, route: FastRoute, signal: AbortSignal) {
  const credential = await ctx.credentials.resolve(credentialRef(route.apiKeyEnv))
  if (!credential?.value) throw new Error('Fast mode 需要本机 Router 的 ' + route.apiKeyEnv + ' 凭据')
  const res = await fetch(new URL('/v1/messages', route.baseURL), {
    method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
    headers: {
      'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': credential.value.trim(),
      ...clientHeaders, 'x-cc-router-dry-run': '1',
    },
    body: JSON.stringify({ model: route.model, messages: [], max_tokens: 1 }),
  })
  if (!res.ok) throw new Error('Router 路由预览失败 · HTTP ' + res.status)
  const expected = z.object({
    target: z.literal('openrouter'),
    outgoing_provider: z.object({ only: z.tuple([z.literal(route.provider)]), allow_fallbacks: z.literal(false) }),
  })
  if (!expected.safeParse(await res.json()).success) {
    throw new Error('Router 的当前线路与 ' + route.provider + ' 不符，已保留原模型')
  }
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
  const enabled = current.provider === fastProvider
  let next = enabled
  if (!arg) {
    const answer = await dialogs.open({
      title: '↯ Fast mode', clickKey: ' ',
      items: [{
        get label() { return 'Fast mode  ' + (next ? 'ON' : 'OFF') },
        description: route.provider,
      }],
      action(key) {
        if (key !== ' ' && !matchesKey(key, 'up') && !matchesKey(key, 'down')
          && !matchesKey(key, 'left') && !matchesKey(key, 'right')) return false
        next = !next
        return true
      },
      description: () => ['通过 CCOR 使用 OpenRouter 的快速线路，费用按供应商费率计算。'],
      extra: (_, width) => ['', muted(plain((width <= 42 ? route.provider + ' · ' : '') + route.model))],
      footer: () => '↑/↓、空格或点击切换 · Enter 确认 · Esc 取消',
    }, signal)
    if (!answer) next = enabled
  } else if (arg === 'on' || arg === 'off') next = arg === 'on'
  else throw new Error('用法为 /fast [on|off]')
  if (next === enabled) return 'Fast mode 保持' + (enabled ? '开启' : '关闭')
  if (!next) {
    const original = await previousSelection(ctx, agent)
    signal.throwIfAborted()
    agent.model.select(original)
    return 'Fast mode 已关闭 · ' + modelTag(original)
  }
  await checkFast(ctx, route, signal)
  const info = await ctx.llm.resolveModelInfo(fastProvider, route.model, signal)
  const effort = info.reasoning?.efforts.find(e => e.id === current.reasoningEffort)?.id ?? info.reasoning?.defaultEffort
  signal.throwIfAborted()
  // 首次提问前，默认路由只存在于进程选项中。把它记入同一条会话日志，恢复时可精确切回。
  agent.model.select(current)
  agent.model.select({ provider: fastProvider, model: route.model, ...(effort && { reasoningEffort: effort }) })
  return '↯ Fast mode 已开启 · ' + route.provider
}
