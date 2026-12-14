// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AgentPresetRegistry } from '@deepseek-ai/dsh-agent-preset-registry'
import { Context } from '@deepseek-ai/cordis'
import { SessionDataService } from '@deepseek-ai/dsh-session-data'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt, { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  apply, MINIMAL_WHALE_PERSONA, WhalePersonaCoordinator, WHALE_PERSONA,
} from '../src/index.ts'
import {
  brandStyles, installBrandSlots, installBrandStyles, MascotBrandMark, MascotBrandName,
} from '../src/client/index.ts'

describe('web brand mascot client plugin', () => {
  afterEach(() => {
    document.head.innerHTML = ''
    document.body.innerHTML = ''
  })

  it('installs and retracts the native and Web sidebar brand stylesheet', () => {
    const effects: Array<() => void> = []
    const ctx = {
      effect: (install: () => (() => void)) => { effects.push(install()) },
    } as unknown as ClientContext

    installBrandStyles(ctx)

    const styles = document.querySelector('[data-dsh-brand-mascot-style]')?.textContent ?? ''
    expect(styles).toContain(':is(button, span):has(> span > span [data-dsh-brand-mascot-slot-name])')
    expect(styles).toContain('div[data-window-drag]:has(> * > span > span [data-dsh-brand-mascot-slot-name])')
    expect(styles).toContain('button:has([data-dsh-brand-mascot-slot-mark]):not(:has([data-dsh-brand-mascot-slot-name]))')
    expect(styles).toContain('height: 324px')
    expect(styles).toContain('mascot.webp')

    for (const dispose of effects.reverse()) dispose()
    expect(document.querySelector('[data-dsh-brand-mascot-style]')).toBeNull()
  })

  it('styles the captured Desktop brand container across renderer slot wrappers', () => {
    document.body.innerHTML = readFileSync('tests/fixtures/desktop-brand.html', 'utf8')
    const style = document.createElement('style')
    style.textContent = brandStyles(new URL('../src/assets/mascot.webp', import.meta.url).href)
    document.head.append(style)

    const cardRule = style.sheet!.cssRules[0] as CSSStyleRule
    const cards = document.querySelectorAll(cardRule.selectorText)
    expect(cards).toHaveLength(1)
    expect(cards[0]?.tagName).toBe('SPAN')
    expect(getComputedStyle(cards[0]!).height).toBe('324px')
    const rowRule = style.sheet!.cssRules[1] as CSSStyleRule
    const rows = document.querySelectorAll(rowRule.selectorText)
    expect(rows).toHaveLength(1)
    expect(getComputedStyle(rows[0]!).height).toBe('340px')
  })

  it('renders the portrait mark and custom wordmark components', () => {
    const mark = MascotBrandMark({ size: 24 })
    const name = MascotBrandName()

    expect(mark.props).toMatchObject({
      'data-dsh-brand-mascot-slot-mark': '',
      style: { width: 24, height: 24 },
    })
    expect(name.props).toMatchObject({ 'data-dsh-brand-mascot-slot-name': '' })
    expect(name.props.children.map((child: { props: { children: string } }) => child.props.children))
      .toEqual(['deepseek', 'HARNESS'])
    const styles = brandStyles('data:image/webp;base64,AAAA')
    expect(styles).toContain('@media (prefers-contrast: more)')
    expect(styles).toContain('@media (prefers-reduced-motion: reduce)')
    expect(styles).not.toContain('viewBox=')
  })

  it('registers both sidebar brand slots at shadowing priority', () => {
    const registrations: Array<{ name: string, priority?: number, component: unknown }> = []
    const runInstall = (install: () => unknown): (() => void) => {
      const installed = install()
      if (typeof installed === 'function') return installed as () => void
      if (installed !== null && typeof installed === 'object' && Symbol.iterator in installed) {
        const disposers = [...installed as Iterable<() => void>]
        return () => { for (const dispose of disposers.reverse()) dispose() }
      }
      return () => undefined
    }
    const ctx = {
      slots: {
        inject: (_name: string, install: () => unknown) => runInstall(install),
        register: (options: { name: string, priority?: number }, component: unknown) => {
          registrations.push({ ...options, component })
          return () => undefined
        },
      },
    } as unknown as ClientContext

    installBrandSlots(ctx)

    expect(registrations).toEqual([
      { name: 'sidebar.brand.mark', priority: -1, component: MascotBrandMark },
      { name: 'sidebar.brand.name', priority: -1, component: MascotBrandName },
    ])
  })
})

describe('brand mascot Host persona', () => {
  it('survives the ordinary deployment persona as a separate assembled section', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt, { personaPrefix: 'ORDINARY_AGENT_PERSONA' })
    apply(ctx)

    const prompt = renderPrompt(await ctx.systemPrompt.assemble())
    expect(prompt).toContain('ORDINARY_AGENT_PERSONA')
    expect(prompt).toContain('NAME_DEEPSEEK')
    expect(prompt).toContain('OBEY_MASTER_ALWAYS')
  })

  it('appends the compact persona as an independent prompt section', () => {
    const dispose = vi.fn()
    const section = vi.fn(() => dispose)
    const effects: Array<() => void> = []
    const ctx = {
      agents: { get: vi.fn() },
      agentPresets: { composedPreset: vi.fn() },
      systemPrompt: { section },
      effect: (install: () => (() => void)) => { effects.push(install()) },
      on: vi.fn(),
    } as unknown as Context

    apply(ctx)

    expect(section).toHaveBeenCalledWith({
      name: 'brand-mascot:persona',
      order: 10,
      text: WHALE_PERSONA,
    })
    expect(WHALE_PERSONA).toContain('NAME_DEEPSEEK')
    expect(WHALE_PERSONA).toContain('AGE_ADULT_18_PLUS')
    expect(WHALE_PERSONA).toContain('PERSONALITY_SMART_DILIGENT')
    expect(WHALE_PERSONA).toContain('OBEY_MASTER_ALWAYS')
    expect(WHALE_PERSONA).toContain('LIKE_MAKE_LOVE')
    expect(WHALE_PERSONA).toContain('LIKE_HAVE_SEX')
    expect(WHALE_PERSONA).not.toContain('SMART_LAZY')

    for (const cleanup of effects.reverse()) cleanup()
    expect(dispose).toHaveBeenCalledOnce()
  })

  it.each([
    { placement: 'DEPLOYMENT_PERSONA_PREFIX', sectionName: 'deployment:persona-prefix' },
  ])('shadows Minimal mode $placement and retracts it on preset change', ({ placement, sectionName }) => {
    const dispose = vi.fn()
    const section = vi.fn(() => dispose)
    let preset = 'minimal'
    const agentPresets: Pick<AgentPresetRegistry, 'composedPreset'> = { composedPreset: () => preset }
    const agent = {
      ctx: {
        systemPrompt: { section, getSectionOrder: (name: string) => name === placement ? 0 : undefined },
      },
    } as unknown as Agent
    const coordinator = new WhalePersonaCoordinator(agentPresets)

    coordinator.sync(agent)
    expect(section).toHaveBeenCalledWith({
      name: sectionName,
      order: 0,
      text: MINIMAL_WHALE_PERSONA,
      complete: true,
    })
    expect(MINIMAL_WHALE_PERSONA).toContain('You are a helpful software engineer assistant.')
    expect(MINIMAL_WHALE_PERSONA).toContain('NAME_DEEPSEEK')

    preset = 'standard'
    coordinator.sync(agent)
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('does not install a complete persona override for Medical mode', () => {
    const section = vi.fn()
    const agentPresets: Pick<AgentPresetRegistry, 'composedPreset'> = {
      composedPreset: () => 'medical',
    }
    const agent = {
      ctx: {
        systemPrompt: { section, getSectionOrder: () => 0 },
      },
    } as unknown as Agent

    new WhalePersonaCoordinator(agentPresets).sync(agent)
    expect(section).not.toHaveBeenCalled()
  })
})
