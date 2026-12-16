import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import { getDshRuntimeVersion } from '@deepseek-ai/dsh-app-boot'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-deepseek-account'
import type {} from '@deepseek-ai/dsh-deepseek-auth'
import type { LlmModelInfo } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import { fastProvider } from './fast.ts'
import { modelTag, plain } from './style.ts'

const subscription = z.object({
  updated_at: z.number().nullable(),
  ttl_seconds: z.number().min(15).max(3600),
  stale: z.boolean(),
  error: z.string().nullish(),
  data: z.object({
    groups: z.array(z.object({
      label: z.string(),
      windows: z.array(z.object({
        label: z.string(),
        remaining_percent: z.number().min(0).max(100).nullable(),
        reset_at: z.string().datetime({ offset: true }).nullable(),
        disabled: z.boolean(),
      })),
    })),
    details: z.array(z.object({ label: z.string(), value: z.string() })),
  }),
})

const credits = z.object({ data: z.object({ total_credits: z.number(), total_usage: z.number() }) })
const amount = z.string().trim().min(1).transform(Number).pipe(z.number().finite())
const balance = z.object({
  is_available: z.boolean(),
  balance_infos: z.array(z.object({
    currency: z.enum(['CNY', 'USD']), total_balance: amount, granted_balance: amount, topped_up_balance: amount,
  })).min(1),
})
const time = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

interface Reading {
  summary: string
  extra?: string
  details: string[]
  updated: number
  ttl: number
  stale?: boolean
}

const walletAmount = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false, roundingMode: 'trunc',
})

function money(currency: string, value: number): string {
  const symbol = currency === 'CNY' ? '¥' : '$'
  if (value > 0 && value < 0.01) return '<' + symbol + '0.01'
  if (value < 0 && value > -0.01) return '-' + symbol + '0.01'
  return symbol + walletAmount.format(value)
}

interface Wallet {
  currency: string
  recharge: number
  bonus: number
  total: number
}

function wallets(label: string, values: Wallet[]): Reading {
  const format = (part: 'total' | 'bonus' | 'recharge') => values.map(w => money(w.currency, w[part])).join(' / ')
  const summary = label + '余额 ' + format('total')
  const bonus = '赠送 ' + format('bonus')
  return { summary, extra: '含' + bonus, details: [summary, '充值 ' + format('recharge') + ' · ' + bonus], updated: Date.now(), ttl: 60 }
}

async function deepSeekApi(ctx: Context, signal: AbortSignal): Promise<Reading> {
  const auth = await ctx.deepseekAuth.authorize({
    consumer: 'tui', accepts: ['api-key'], billing: 'api-key', destination: { url: 'https://api.deepseek.com/user/balance' },
  }, signal)
  if (!auth) throw new Error('当前线路未提供 DeepSeek 官方 API 凭据')
  const response = await fetch(auth.endpoint, { headers: auth.headers, signal, redirect: 'error' })
  if (!response.ok) throw new Error('DeepSeek HTTP ' + response.status)
  const result = balance.parse(await response.json())
  const reading = wallets('API ', result.balance_infos.map(info => ({
    currency: info.currency, recharge: info.topped_up_balance, bonus: info.granted_balance, total: info.total_balance,
  })))
  if (!result.is_available) reading.details.push('当前 API 账户不可用')
  return reading
}

async function deepSeekAccount(ctx: Context): Promise<Reading> {
  const result = await ctx.deepseekAccount.getBalance({
    version: getDshRuntimeVersion(), locale: 'zh-CN', timezoneOffsetSeconds: -60 * new Date().getTimezoneOffset(),
  })
  if (result?.status !== 'ready') throw new Error('无法读取 DeepSeek 账号余额')
  const currencies = new Set([...result.value, ...result.bonusWallets].map(w => w.currency))
  if (!currencies.size) throw new Error('账号暂无钱包记录')
  return wallets('账号', [...currencies].map(currency => {
    const recharge = Number(result.value.find(w => w.currency === currency)?.balance ?? 0)
    const bonus = Number(result.bonusWallets.find(w => w.currency === currency)?.balance ?? 0)
    return { currency, recharge, bonus, total: recharge + bonus }
  }))
}

async function grokQuota(signal: AbortSignal): Promise<Reading> {
  // 控制令牌只用于固定的本机只读接口。模型请求仍用各自的推理凭据。
  const token = await readFile(join(homedir(), '.config/router/control-token'), { encoding: 'utf8', signal })
  const response = await fetch('http://127.0.0.1:43182/api/quotas/read', {
    method: 'POST', signal, redirect: 'error',
    headers: { authorization: 'Bearer ' + token.trim(), 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'grok', refresh: false }),
  })
  if (!response.ok) throw new Error('Router HTTP ' + response.status)
  const result = subscription.parse(await response.json())
  const windows = result.data.groups.flatMap(group => group.windows.filter(w => !w.disabled).map(w => {
    const reset = w.reset_at ? Date.parse(w.reset_at) : undefined
    const value = reset !== undefined && reset <= Date.now() ? '等待重置更新' :
      w.remaining_percent === null ? '未提供' : '剩余 ' + w.remaining_percent + '%'
    const summary = plain(w.label) + value
    const extra = reset ? time.format(reset) + ' 重置' : ''
    return { summary, extra, detail: plain(group.label) + ' · ' + summary + (extra ? ' · ' + extra : '') }
  }))
  if (!windows.length || !result.updated_at) throw new Error('Router 暂无额度记录')
  return {
    summary: windows[0]!.summary, extra: windows[0]!.extra,
    details: [...windows.map(w => w.detail), ...result.data.details.map(d => plain(d.label + '  ' + d.value))],
    updated: result.updated_at * 1000, ttl: result.ttl_seconds, stale: result.stale || !!result.error,
  }
}

async function openRouterQuota(ctx: Context, signal: AbortSignal): Promise<Reading> {
  const key = await ctx.credentials.resolve(credentialRef('OPENROUTER_API_KEY'))
  if (!key?.value) throw new Error('缺少 OpenRouter 凭据')
  const response = await fetch('https://openrouter.ai/api/v1/credits', {
    signal, redirect: 'error', headers: { authorization: 'Bearer ' + key.value.trim() },
  })
  if (!response.ok) throw new Error('OpenRouter HTTP ' + response.status)
  const { data } = credits.parse(await response.json())
  const summary = 'OpenRouter 余额 $' + (data.total_credits - data.total_usage).toFixed(2)
  return { summary, updated: Date.now(), ttl: 60, details: [summary] }
}

type Source = 'grok' | 'openrouter' | 'deepseek-official' | 'deepseek-account'

function quotaSource(model: ModelSelection | LlmModelInfo): Source | undefined {
  switch (model.provider) {
    case 'deepseek-official':
    case 'deepseek-account': return model.provider
    case 'local-router': return ('model' in model ? model.model : model.id) === 'cc/grok-4.7' ? 'grok' : undefined
    case 'openrouter':
    case fastProvider: return 'openrouter'
  }
}

interface Entry {
  reading?: Reading
  failed?: boolean
  timer?: NodeJS.Timeout
  loading?: boolean
}

/** 同一终端的会话共用查询。计时器只触发重绘，仍在显示的额度才会再次读取。 */
export class Quotas {
  private readonly entries = new Map<Source, Entry>()

  constructor(private readonly ctx: Context, private readonly lifetime: AbortSignal, private readonly redraw: () => void) {
    lifetime.addEventListener('abort', () => {
      for (const entry of this.entries.values()) clearTimeout(entry.timer)
    }, { once: true })
  }

  private async refresh(source: Source, entry: Entry): Promise<void> {
    entry.loading = true
    const signal = AbortSignal.any([this.lifetime, AbortSignal.timeout(12_000)])
    try {
      switch (source) {
        case 'deepseek-account': entry.reading = await deepSeekAccount(this.ctx); break
        case 'deepseek-official': entry.reading = await deepSeekApi(this.ctx, signal); break
        case 'grok': entry.reading = await grokQuota(signal); break
        case 'openrouter': entry.reading = await openRouterQuota(this.ctx, signal); break
      }
      entry.failed = false
    } catch {
      // 额度接口故障只影响展示，保留上次读数，避免将凭据路径或响应正文显示在终端。
      entry.failed = true
    } finally {
      entry.loading = false
    }
    if (this.lifetime.aborted) return
    const ttl = entry.reading?.ttl ?? 60
    entry.timer = setTimeout(() => {
      delete entry.timer
      this.redraw()
    }, ttl * 1000)
    this.redraw()
  }

  get(model: ModelSelection | LlmModelInfo) {
    const source = quotaSource(model)
    if (!source) return
    let entry = this.entries.get(source)
    if (!entry) {
      entry = {}
      this.entries.set(source, entry)
    }
    if (!entry.timer && !entry.loading && !this.lifetime.aborted) void this.refresh(source, entry)
    const value = entry.reading
    if (!value) {
      const summary = entry.failed ? '额度读取失败' : '正在读取额度…'
      return { summary, extra: '', details: [summary] }
    }
    const stale = entry.failed || value.stale
    const details = [...value.details]
    if (model.provider === 'openrouter' && modelTag(model).startsWith('openai/gpt-')) {
      details.push('OpenRouter 未提供 OpenAI 赠送额度。使用自带密钥时，请以 OpenAI 账单为准。')
    }
    details.push((stale ? '刷新失败 · 上次记录 ' : '更新时间 ') + time.format(value.updated))
    return {
      summary: (stale ? '上次记录 · ' : '') + value.summary,
      extra: stale ? '' : value.extra ?? '',
      details,
    }
  }
}
