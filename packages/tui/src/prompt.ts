import type { AttachmentAdmissionPart } from '@deepseek-ai/dsh-attachment'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'

export type DraftImage = Extract<AttachmentAdmissionPart, { type: 'image' }>
export type ClipboardImage = Extract<DraftImage, { data: string }>
export type PromptPart = DraftImage | { type: 'text'; text: string }
export interface Prompt {
  label: string
  parts?: PromptPart[]
}

// 只有编辑器插入的标签带分隔符。显示、搜索、导出和模型请求都使用原文或附件引用。
export const imagePrefix = '\u2063'
export const imageLabel = (n: number) => imagePrefix + '[Image #' + n + ']'

export function promptText(parts: readonly PromptPart[], editing = false): string {
  let n = 0
  let text = ''
  for (const [i, part] of parts.entries()) {
    if (i && parts[i - 1]!.type === 'image') text += ' '
    else if (i && part.type === 'text') text += '\n'
    text += part.type === 'image' ? imageLabel(++n) : part.text
  }
  return editing ? text : text.replaceAll(imagePrefix, '')
}

export function messagePrompt(blocks: readonly ContentBlock[]): Prompt {
  const parts: PromptPart[] = []
  let images = false
  for (const block of blocks) {
    if (block.type === 'text') parts.push({ type: 'text', text: block.text })
    if (block.type === 'image') {
      images = true
      parts.push({ type: 'image', attachment: block.attachment, encodedBytes: block.attachment.bytes })
    }
  }
  const label = promptText(parts)
  return images ? { label, parts } : { label }
}

export function promptParts<I extends DraftImage>(text: string, images: readonly I[]) {
  const parts: (I | { type: 'text'; text: string })[] = []
  let start = 0
  for (const match of text.matchAll(/\u2063\[Image #(\d+)\] ?/gu)) {
    const image = images[Number(match[1]) - 1]
    if (!image) continue
    if (match.index > start) parts.push({ type: 'text', text: text.slice(start, match.index) })
    parts.push(image)
    start = match.index + match[0].length
  }
  if (text.length > start) parts.push({ type: 'text', text: text.slice(start) })
  return parts
}

export function readPrompt(text: string, images: readonly DraftImage[]): Prompt {
  if (!images.length || !text.includes(imagePrefix)) return { label: text }
  const parts = promptParts(text, images)
  return { label: promptText(parts), parts }
}
