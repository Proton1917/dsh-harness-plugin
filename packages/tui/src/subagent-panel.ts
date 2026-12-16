import type { Context } from '@deepseek-ai/cordis'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import type { SubagentDelivery } from '@deepseek-ai/dsh-subagent'
import { CURSOR_MARKER, matchesKey, type TUI, type TuiMouseEvent } from '@earendil-works/pi-tui'
import { compactCount, compactionLine, elapsedLabel } from './activity.ts'
import { canMessage, childName, childRunning, childStatus, type Child, type Children } from './agent-sessions.ts'
import { label as keyLabel, pressed, submits } from './keybindings.ts'
import { pickModel } from './pickers.ts'
import { isFast } from './model-routes.ts'
import type { Quotas } from './quota.ts'
import { accent, bad, fit, line, modelTag, muted, plain } from './style.ts'
import { imagePrefix, promptParts, type ClipboardImage } from './prompt.ts'
import { PromptEditor } from './prompt-editor.ts'
import { readImage } from './terminal-actions.ts'

export function childDescription(child: Child): string {
  const { entry, summary } = child
  const mode = entry.kind === 'diagnostic' ? '' :
    { 'one-shot': '单次', continuable: '可继续', external: '外部' }[entry.mode]
  return [childStatus(child), mode, summary.model && modelTag(summary.model), child.error || child.requests.values().next().value || summary.detail]
    .filter(Boolean).join(' · ')
}

export class SubagentPanel {
  private editor: PromptEditor<ClipboardImage>
  private delivery: SubagentDelivery = 'queue'
  private sending = false
  private notice = ''
  private top = 0

  constructor(private readonly ctx: Context, private readonly ui: TUI,
    readonly children: Children, readonly child: Child, private readonly quotas: Quotas, private readonly signal: AbortSignal) {
    this.editor = new PromptEditor(ui)
  }

  private get model(): ModelSelection {
    return this.child.summary.model ?? this.children.root.model.current()!
  }

  private async choose(target = ''): Promise<void> {
    const child = this.child
    const choice = await pickModel(this.ctx, this.model, child.dialogs, this.quotas, target, childName(child))
    if (!choice || this.signal.aborted) return
    const { selected } = await this.ctx.subagents.selectModelByUser({
      childSessionId: child.entry.id, ...choice.selection,
    }, this.signal)
    child.summary.model = selected
    this.notice = '子代理已切换到 ' + choice.label
  }

  private async perform(action: () => Promise<void>): Promise<void> {
    if (this.sending || !canMessage(this.child)) return
    this.sending = true
    try {
      await action()
    } catch (error) {
      this.notice = bad(plain(error instanceof Error ? error.message : String(error)))
    } finally {
      this.sending = false
      this.ui.requestRender()
    }
  }

  private async send(text: string): Promise<void> {
    if (text.startsWith('/model ') || text === '/model') await this.choose(text.slice(6).trim())
    else await this.children.send(this.child, promptParts(text, this.editor.images), this.delivery, this.signal)
    this.editor = new PromptEditor(this.ui)
  }

  handleInput(key: string, back: () => void, list: () => void): void {
    if (this.sending) return
    this.notice = ''
    const text = this.editor.getExpandedText()
    if (matchesKey(key, 'escape') || matchesKey(key, 'ctrl+c') || (!text && matchesKey(key, 'left'))) return back()
    if (!text && matchesKey(key, 'down')) return list()
    if (matchesKey(key, 'ctrl+x')) {
      if (childRunning(this.child)) {
        this.children.interrupt(this.child)
      }
      return
    }
    if (!canMessage(this.child)) return
    if (pressed(key, 'chat:imagePaste')) return void this.perform(async () => this.editor.insertImage(await readImage()))
    if (pressed(key, 'chat:modelPicker')) return void this.perform(() => this.choose())
    if (matchesKey(key, 'tab')) {
      this.delivery = this.delivery === 'queue' ? 'steer' : 'queue'
      return
    }
    const cursor = this.editor.getCursor()
    if (submits(key) && this.editor.getLines()[cursor.line]![cursor.col - 1] !== '\\') {
      if (text.trim()) void this.perform(() => this.send(text))
      return
    }
    this.editor.handleInput(key)
  }

  handleMouse(event: TuiMouseEvent) {
    if (event.y === this.top - 1 && event.type === 'click' && event.button === 'left') {
      void this.perform(() => this.choose())
      return { handled: true, render: true }
    }
    if (event.y < this.top || !canMessage(this.child)) return
    return this.editor.handleMouse({ ...event, x: event.x - 2, y: event.y - this.top, width: event.width - 2 })
  }

  render(width: number, height: number): string[] {
    const { child } = this
    const { summary, transcript } = child
    const busy = childRunning(child)
    const name = '@' + childName(child)
    const timing = !summary.started || busy ? '' : elapsedLabel(summary.updated - summary.started)
    const status = [name, childStatus(child), isFast(this.model) && '↯ Fast', modelTag(this.model), this.quotas.get(this.model)?.summary, this.model.reasoningEffort,
      timing, transcript.usage && compactCount(transcript.usage) + ' tokens'].filter(Boolean).join(' · ')
    const rows = [accent('  ' + status)]
    if (summary.compacting !== undefined) rows.unshift(compactionLine(summary.compacting, width))
    else if (busy) rows.unshift(transcript.activityLine(width, this.model.reasoningEffort))
    const inbox = this.ctx.agents.get(child.entry.id)?.inbox
    if (inbox) {
      const pending = [
        ...inbox.nextStep.filter(m => m.source.kind === 'user').map(() => '等待插入'),
        ...inbox.nextTurn.filter(m => m.source.kind === 'user').map(() => '已排队'),
      ]
      if (pending.length) rows.unshift(muted('  ' + pending.join(' · ')))
    }
    if (this.notice) rows.unshift('  ' + this.notice)
    if (canMessage(child)) {
      const mark = line('─'.repeat(width))
      const input = this.editor.render(Math.max(1, width - 2)).slice(1, -1)
      const mode = this.delivery === 'queue' ? '排队' : '插入'
      if (!this.editor.getText()) input[0] = CURSOR_MARKER + muted('给 ' + name + ' 发消息')
      rows.push(mark, ...input.map((s, i) => (i ? '  ' : '❯ ') + s.replaceAll(imagePrefix, '')), mark)
      rows.push(muted('  Esc 返回 · ' + (busy ? 'Ctrl+X 中断 · ' : '') + 'Enter ' + (busy ? mode : '发送')
        + ' · Tab ' + (this.delivery === 'queue' ? '插入' : '排队') + ' · ' + keyLabel('chat:modelPicker') + ' 模型 · ↓ 切换'))
      this.top = Math.min(rows.length, height) - input.length - 3
    } else {
      rows.push(muted('  Esc 返回 · ↓ 切换 · ' + (busy ? 'Ctrl+X 中断' : '仅查看记录')))
      this.top = rows.length
    }
    return rows.slice(-height).map(row => fit(row, width))
  }
}
