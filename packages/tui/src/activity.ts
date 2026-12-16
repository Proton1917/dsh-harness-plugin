import type { AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { estimateContent } from '@deepseek-ai/dsh-token-meter/estimate'
import { brand, fit, muted, pulseBlue, selected } from './style.ts'

const tokensFormat = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })

export function compactCount(count: number): string {
  return tokensFormat.format(count).toLowerCase()
}

export function tokenLabel(count: number): string {
  return '↓ ' + compactCount(count) + ' tokens'
}

// 展开和收拢各有一次停顿，图案与文字亮度使用同一时钟。
const phases = [
  [0, '·'], [350, '✢'], [500, '✳'], [650, '✶'], [800, '✻'], [950, '✽'],
  [1350, '✻'], [1500, '✶'], [1650, '✳'], [1800, '✢'], [1950, '·'],
] as const

export function elapsedLabel(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return (seconds >= 60 ? Math.floor(seconds / 60) + 'm ' : '') + seconds % 60 + 's'
}

function spinner(ms: number, label: string): string {
  const time = ms % 2000
  const glyph = phases.findLast(([at]) => time >= at)![1]
  const glow = (1 + Math.sin(Math.PI * time / 1000)) / 2
  const bright = pulseBlue(glow)
  const left = label.length - Math.floor(time / 180)
  const text = [...label].map((letter, index) =>
    index >= left - 1 && index <= left + 1 ? selected(letter) : bright(letter)).join('')
  return brand(glyph + ' ') + text
}

export function compactionLine(started: number, width: number): string {
  const ms = Date.now() - started
  const text = '正在压缩对话…'
  return fit((motion ? spinner(ms, text) : brand('✻ ' + text)) + muted(' (' + elapsedLabel(ms) + ')'), width)
}

export function pendingDot(started: number): string {
  return motion && Math.floor((Date.now() - started) / 600) % 2 ? ' ' : muted('⏺')
}

let motion = true
export function setMotion(enabled: boolean): void {
  motion = enabled
}

export class Activity {
  private waits = 0
  private pauseStart = 0
  private paused = 0
  private activeUsage: number | undefined
  private settled = 0
  private output = ''
  private thinking = false
  private thoughtMs = 0
  private started = 0

  start(time: number): void {
    this.started = time
    this.waits = this.paused = this.settled = this.thoughtMs = 0
    this.resetStream()
  }

  wait(time: number): void {
    if (this.waits++ === 0) this.pauseStart = time
  }

  resume(time: number): void {
    if (this.waits && --this.waits === 0) this.paused += time - this.pauseStart
  }

  elapsed(time: number): number {
    if (!this.started) return 0
    return Math.max(0, (this.waits ? this.pauseStart : time) - this.started - this.paused)
  }

  private resetStream(): void {
    this.output = ''
    this.activeUsage = undefined
    this.thinking = false
  }

  stream(frame: AssistantStreamFrame): void {
    if (frame.type === 'start') this.resetStream()
    if (frame.type !== 'chunk') return
    const { chunk } = frame
    if (chunk.type === 'reasoning-delta' || chunk.type === 'text-delta') {
      this.thinking = chunk.type === 'reasoning-delta'
      this.output += chunk.text
    } else if (chunk.type === 'tool-call-delta') {
      this.thinking = false
      this.output += chunk.argumentsDelta
    } else if (chunk.type === 'usage') this.activeUsage = chunk.usage.outputTokens
  }

  commit(message: SessionEvent<'assistant/message'>['data']): number {
    const tokens = message.usage?.outputTokens ?? this.activeUsage
    this.settled += tokens ?? estimateContent(message.message.content)
    let thinkingMs = 0
    for (const record of message.stream) {
      if (record.type === 'reasoning-chunks') {
        for (const delta of record.dt) thinkingMs += delta
      }
    }
    this.thoughtMs += thinkingMs
    this.resetStream()
    return thinkingMs
  }

  line(width: number, effort: string | undefined): string {
    const ms = this.elapsed(Date.now())
    const partial = this.activeUsage ?? (this.output ? estimateContent([{ type: 'text', text: this.output }]) : 0)
    const tokens = this.settled + partial
    const facts: string[] = []
    if (ms >= 1000 || this.thinking || tokens) facts.push(elapsedLabel(ms))
    if (tokens) facts.push(tokenLabel(tokens))
    if (this.thinking) facts.push(effort ? '思考中 · ' + effort : '思考中')
    else if (this.thoughtMs >= 1000) facts.push('思考用时 ' + elapsedLabel(this.thoughtMs))
    const status = motion ? spinner(ms, '正在处理…') : brand('✻ 正在处理…')
    return fit(status + (facts.length ? muted(' (' + facts.join(' · ') + ')') : ''), width)
  }
}
