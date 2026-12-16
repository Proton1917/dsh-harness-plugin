import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getNativeClipboard, ProcessTerminal } from '@earendil-works/pi-tui'
import type { Preferences } from './preferences.ts'
import type { ClipboardImage } from './prompt.ts'

export class ChatTerminal extends ProcessTerminal {
  private away = false
  private progress = false

  override start(input: (data: string) => void, resize: () => void): void {
    this.away = false
    super.start(data => {
      if (data === '\x1b[O' || data === '\x1b[I') this.away = data === '\x1b[O'
      input(data)
    }, resize)
  }

  override setProgress(active: boolean): void {
    if (active === this.progress) return
    this.progress = active
    super.setProgress(active)
  }

  override stop(): void {
    this.progress = false
    super.stop()
  }

  notify(channel: Preferences['notifChannel'], message: '等待审批' | '等待回答' | '本轮已结束'): void {
    if (!this.away || channel === 'notifications_disabled') return
    if (channel === 'auto') {
      const { TERM_PROGRAM, KITTY_WINDOW_ID, GHOSTTY_RESOURCES_DIR } = process.env
      channel = TERM_PROGRAM === 'iTerm.app' ? 'iterm2' : KITTY_WINDOW_ID ? 'kitty'
        : GHOSTTY_RESOURCES_DIR || TERM_PROGRAM === 'ghostty' ? 'ghostty' : 'terminal_bell'
    }
    const end = '\x1b\\'
    if (channel === 'terminal_bell') this.write('\x07')
    else if (channel === 'kitty') this.write('\x1b]99;;DSH · ' + message + end)
    else if (channel === 'ghostty') this.write('\x1b]777;notify;DSH;' + message + end)
    else this.write('\x1b]9;DSH · ' + message + end + (channel === 'iterm2_with_bell' ? '\x07' : ''))
  }
}

export async function editFile(filename: string, transcript = false): Promise<void> {
  const editor = process.env.VISUAL || process.env.EDITOR || (transcript ? 'code --wait' : 'vi')
  const { HOME, PATH, TERM, LANG, COLORTERM, USER, SHELL, LC_ALL } = process.env
  const child = spawn('/bin/sh', ['-c', 'exec ' + editor + ' "$1"', 'editor', filename], {
    stdio: 'inherit', env: { HOME, PATH, TERM, LANG, COLORTERM, USER, SHELL, LC_ALL, TMPDIR: dirname(filename) },
  })
  const [status, signal] = await once(child, 'close')
  if (status !== 0) throw new Error('编辑器已退出（' + (signal ?? status) + '）')
}

export async function openEditor(text: string, cache: string, transcript: boolean, context?: string): Promise<string> {
  await mkdir(cache, { recursive: true, mode: 0o700 })
  const directory = await mkdtemp(join(cache, 'tui-'))
  const filename = join(directory, transcript ? 'transcript.txt' : 'prompt.md')
  try {
    const divider = '<!-- DSH · 上一条回复，以下内容仅供参考，请保留此行 -->'
    const initial = context ? text + '\n\n' + divider + '\n' + context + '\n' : text + '\n'
    await writeFile(filename, initial, { mode: 0o600, flag: 'wx' })
    await editFile(filename, transcript)
    if (transcript) return text
    const edited = await readFile(filename, 'utf8')
    if (!context) return edited
    const at = edited.indexOf(divider)
    if (at < 0) throw new Error('上一条回复的分隔线已删除，保留原草稿')
    return edited.slice(0, at).replace(/\r?\n$/u, '')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

export async function readImage(): Promise<ClipboardImage> {
  const png = await getNativeClipboard()?.getImage()
  if (!png?.length) throw new Error('请先复制一张图片')
  return { type: 'image', mediaType: 'image/png', data: Buffer.from(png).toString('base64') }
}

export async function copyReply(text: string): Promise<void> {
  const clipboard = getNativeClipboard()
  if (!clipboard?.setText) throw new Error('当前终端缺少系统剪贴板支持')
  await clipboard.setText(text)
}
