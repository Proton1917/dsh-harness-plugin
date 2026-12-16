import { Editor, decodePrintableKey, type TUI } from '@earendil-works/pi-tui'
import { imageLabel, imagePrefix, type DraftImage } from './prompt.ts'
import { editorTheme } from './style.ts'

export class PromptEditor<I extends DraftImage> extends Editor {
  images: I[] = []

  constructor(ui: TUI) {
    super(ui, editorTheme)
    this.focused = true
  }

  insertImage(image: I): void {
    this.insertTextAtCursor(imageLabel(this.images.push(image)))
  }

  override handleInput(data: string): void {
    // 空格属于后续输入的文字，让退格和撤销始终整块处理图片。
    if (this.images.length && /^[^\s\x00-\x1f\x7f]/u.test(decodePrintableKey(data) ?? data)) {
      const { line, col } = this.getCursor()
      if (/\u2063\[Image #\d+\]$/u.test(this.getLines()[line]!.slice(0, col))) this.insertTextAtCursor(' ')
    }
    super.handleInput(data.replaceAll(imagePrefix, ''))
  }
}
