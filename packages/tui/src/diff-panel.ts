import { lstat } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { formatPatch, parsePatch, type StructuredPatch } from 'diff'
import { ScrollView, VStack, visibleWidth, type TuiMouseEvent } from '@earendil-works/pi-tui'
import { git } from './git.ts'
import { projectAt } from './session-menu.ts'
import { accent, bad, fit, good, line, muted, pad, plain } from './style.ts'
import { patchCounts, patchRows, type Transcript } from './transcript.ts'

const diff = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/']

interface FileChange {
  path: string
  patch?: StructuredPatch
  added: number
  removed: number
}

type Base = 'session' | 'head' | 'branch'

async function hasHead(cwd: string, signal: AbortSignal): Promise<boolean> {
  try {
    await git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'], signal)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 1) return false
    throw error
  }
}

async function comparisonBranch(cwd: string, current: string, signal: AbortSignal) {
  const refs = await git(cwd, ['for-each-ref', '--format=%(refname:short) %(symref:short)',
    'refs/remotes/origin/HEAD', 'refs/heads/main', 'refs/heads/master', 'refs/remotes/origin/main', 'refs/remotes/origin/master'], signal)
  const names = refs.trimEnd().split('\n').map(line => line.trim().split(' '))
  const upstream = names.find(([, target]) => target && target !== 'origin/' + current)?.[1]
  const ref = upstream ?? ['main', 'master', 'origin/main', 'origin/master'].find(ref => names.some(([name]) => name === ref))
  return ref?.replace(/^origin\//u, '') === current ? undefined : ref
}

async function readChanges(cwd: string, base: Base, branch: string | undefined, signal: AbortSignal) {
  const revision = base === 'branch' && branch ? (await git(cwd, ['merge-base', 'HEAD', branch], signal)).trim() : 'HEAD'
  const [tracked, others] = await Promise.all([
    git(cwd, [...diff, revision, '--'], signal),
    git(cwd, ['ls-files', '--others', '--exclude-standard', '-z'], signal),
  ])
  const files: FileChange[] = []
  for (const patch of parsePatch(tracked)) {
    const path = patch.newFileName === '/dev/null' ? patch.oldFileName : patch.newFileName
    if (path) files.push({ path: path.replace(/^[ab]\//u, ''), patch, ...patchCounts(patch.hunks) })
  }
  for (const path of others.split('\0')) if (path) files.push({ path, added: 0, removed: 0 })
  return files
}

async function changedSince(root: string, path: string, since: number): Promise<boolean> {
  try {
    const info = await lstat(join(root, path))
    return info.ctimeMs >= since || info.mtimeMs >= since
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
    throw error
  }
}

async function fileStatus(root: string, signal: AbortSignal) {
  const rows = await git(root, ['status', '--porcelain=v1', '--no-renames', '--untracked-files=all', '-z'], signal)
  const files = new Map<string, string>()
  for (const row of rows.split('\0')) if (row) files.set(row.slice(3), row.slice(0, 2))
  return files
}

async function initialFiles(cwd: string, signal: AbortSignal) {
  const project = await projectAt(cwd, signal)
  return project.branch ? fileStatus(project.root, signal) : new Map<string, string>()
}

// 首次提交前，按工作区现状与空目录比较。已暂存后又编辑的文件按最终内容显示一次。
async function firstChanges(root: string, signal: AbortSignal): Promise<FileChange[]> {
  const files: FileChange[] = []
  for (const [path, status] of await fileStatus(root, signal)) {
    if (status[1] !== 'D') files.push({ path, added: 0, removed: 0 })
  }
  return files
}

// 新文件在用户点选后再读取。git diff --no-index 以 1 表示有差异。
async function newFile(cwd: string, path: string, signal: AbortSignal): Promise<StructuredPatch | undefined> {
  try {
    await git(cwd, [...diff, '--no-index', '--', '/dev/null', path], signal)
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 1 && 'stdout' in error && typeof error.stdout === 'string')) throw error
    return parsePatch(error.stdout)[0]
  }
  return undefined
}

function counts(added: number, removed: number): string {
  return [added && good('+' + added), removed && bad('−' + removed)].filter(Boolean).join(' ')
}

export class DiffPanel {
  private request: AbortController | undefined
  private session: AbortController | undefined
  private initial: Promise<Map<string, string> | { error: unknown }> | undefined
  private since = 0
  private base: Base = 'session'
  private branch: string | undefined
  private earlier: FileChange[] = []
  private showEarlier = false
  private files: FileChange[] = []
  private filtered: FileChange[] = []
  private showAll = false
  private selected: FileChange | undefined
  private get attached() { return this.selection() }
  private offset = 0
  private root = ''
  private status = ''
  private sessionOnly = false
  private unborn = false
  private rows: ((column: number) => void)[] = []
  private cache: { width: number; lines: string[] } | undefined
  private readonly body = new ScrollView({
    invalidate: () => { this.cache = undefined },
    render: width => {
      if (this.cache?.width === width) return this.cache.lines
      const patch = this.selected?.patch
      const rows = patch ? patchRows(patch.hunks, width - 2, true)
        : this.sessionOnly ? this.transcript().renderChanges(width - 2) : []
      if (!rows.length && this.selected) rows.push(muted('暂无文本差异'))
      const lines = Array.from({ length: Math.max(rows.length, this.height()) }, (_, i) => line('│') + fit(rows[i] ?? '', width - 1))
      this.cache = { width, lines }
      return lines
    },
  }, { scrollbar: 'auto', overscroll: 'contain' })

  readonly component = new VStack([
    { component: {
      render: width => this.renderList(width),
      invalidate: () => { this.cache = undefined },
      handleMouse: event => this.mouse(event),
    }, basis: 'auto', shrink: 1 },
    { component: this.body, basis: 0, grow: 1, minSize: 2 },
  ])

  constructor(private readonly height: () => number, private readonly transcript: () => Transcript,
    private readonly selection: () => Map<string, StructuredPatch>,
    private readonly redraw: () => void, private readonly failed: (error: unknown) => void) {}

  get open() { return this.request !== undefined }
  get attachedNames() { return [...this.attached.keys()].map(plain) }

  get patches(): string {
    return this.attached.size ? formatPatch([...this.attached.values()]) : ''
  }

  clearAttachments(): void {
    this.attached.clear()
  }

  begin(cwd: string, since: number): void {
    this.dispose()
    this.base = 'session'
    this.branch = undefined
    this.since = since
    this.session = new AbortController()
    this.initial = initialFiles(cwd, this.session.signal).catch((error: unknown) => ({ error }))
  }

  dispose(): void {
    this.close()
    this.session?.abort()
    this.initial = undefined
  }

  async cycle(cwd: string): Promise<void> {
    if (!this.open || this.sessionOnly) return
    this.base = this.base === 'session' ? 'head' : this.base === 'head' && this.branch ? 'branch' : 'session'
    this.showEarlier = false
    this.offset = 0
    await this.refresh(cwd)
  }

  close(): void {
    this.request?.abort()
    this.request = undefined
    this.files = this.filtered = []
    this.earlier = []
    this.showEarlier = false
    this.attached.clear()
    this.selected = this.cache = undefined
    this.offset = 0
    this.body.scrollToStart()
  }

  async refresh(cwd: string): Promise<void> {
    this.request?.abort()
    const { signal } = this.request = new AbortController()
    this.status = '读取文件改动…'
    try {
      const project = await projectAt(cwd, signal)
      if (signal.aborted) return
      if (this.root !== project.root) this.clearAttachments()
      this.root = project.root
      this.sessionOnly = !project.branch
      const unborn = !!project.branch && !await hasHead(this.root, signal)
      const branch = project.branch && !unborn ? await comparisonBranch(this.root, project.branch, signal) : undefined
      if (signal.aborted) return
      this.unborn = unborn
      this.branch = branch
      if (this.base === 'branch' && !this.branch) this.base = 'session'
      const changes = unborn ? await firstChanges(this.root, signal)
        : project.branch ? await readChanges(this.root, this.base, this.branch, signal) : []
      const initial = await this.initial
      if (signal.aborted) return
      if (initial && 'error' in initial) throw initial.error
      const touched = new Set(this.transcript().diffs.map(file => relative(this.root, resolve(cwd, file.path))))
      const files: FileChange[] = []
      const earlier: FileChange[] = []
      const existed = async (file: FileChange) => {
        if (this.base !== 'session' && (file.patch || unborn)) return false
        const status = initial?.get(file.path)
        if (!status || touched.has(file.path)) return false
        if (file.patch?.newFileName === '/dev/null') return status.includes('D')
        return !await changedSince(this.root, file.path, this.since)
      }
      for (let at = 0; at < changes.length; at += 32) {
        const batch = changes.slice(at, at + 32)
        const existedBefore = await Promise.all(batch.map(existed))
        if (signal.aborted) return
        for (const [i, file] of batch.entries()) {
          if (existedBefore[i] && this.base === 'session') earlier.push(file)
          else if (!existedBefore[i]) files.push(file)
        }
      }
      this.earlier = earlier
      this.files = files
      this.filtered = files.filter(f => !/(^|\/)(tests?|__tests__|generated)\/|\.(test|spec)\.|(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock)$/u.test(f.path))
      if (!this.filtered.length) this.showAll = true
      this.status = this.sessionOnly ? '当前会话的改动' : this.base === 'session' ? '本次会话暂无改动' : '暂无改动'
      const file = this.list.find(f => f.path === this.selected?.path) ?? this.list[0]
      this.selected = this.cache = undefined
      if (file) await this.select(file)
    } catch (error) {
      if (signal.aborted) return
      this.close()
      throw error
    }
  }

  private get list() {
    const files = this.showAll ? this.files : this.filtered
    return this.showEarlier ? files.concat(this.earlier) : files
  }

  private async select(file: FileChange): Promise<void> {
    this.selected = file
    this.cache = undefined
    this.body.scrollToStart()
    if (file.patch) return
    const signal = this.request!.signal
    try {
      const patch = await newFile(this.root, file.path, signal)
      if (!patch || signal.aborted) return
      file.patch = patch
      if (file === this.selected) this.cache = undefined
      this.redraw()
    } catch (error) {
      if (!signal.aborted) this.failed(error)
    }
  }

  scroll(by: number): void {
    this.offset = Math.max(0, this.offset + by)
  }

  private mouse(event: TuiMouseEvent) {
    if (event.type === 'wheel') this.scroll(Math.sign(event.wheelDelta ?? 0))
    else if (event.type === 'click' && event.button === 'left') {
      if (event.y === 0 && event.x >= event.width - 3) this.close()
      else this.rows[event.y]?.(event.x)
    } else return
    return { handled: true, render: true }
  }

  private renderList(width: number): string[] {
    const room = width - 1
    const list = this.list
    const limit = Math.min(8, Math.max(1, Math.floor((this.height() - 10) / 2)))
    this.offset = Math.min(this.offset, Math.max(0, list.length - limit))
    const title = this.files.length ? this.files.length + ' 个文件改动 ' + counts(
      this.files.reduce((n, file) => n + file.added, 0), this.files.reduce((n, file) => n + file.removed, 0)) : this.status
    const rows = [' '.repeat(room - 2) + '✕', pad(title, room - 13) + muted(' /diff 关闭')]
    this.rows = []
    if (!this.sessionOnly) {
      const basis = this.base === 'session' ? '本次会话' : this.base === 'branch' ? '分支 · 对比 ' + this.branch
        : this.unborn ? '未提交 · 首次提交前' : '未提交 · 对比 HEAD'
      rows.push(muted(pad(basis, room - 17) + 'Ctrl+X b 切换'))
    }
    rows.push('')
    if (this.earlier.length) {
      this.rows[rows.length] = () => {
        this.showEarlier = !this.showEarlier
        this.offset = 0
        if (!this.selected || !this.list.includes(this.selected)) {
          this.selected = this.cache = undefined
          if (this.list[0]) void this.select(this.list[0])
        }
      }
      rows.push(muted('+' + this.earlier.length + ' 个文件在会话前已修改（' + (this.showEarlier ? '收起' : '展开') + '）'))
    }
    if (this.offset) rows.push(muted('↑ 上方还有 ' + this.offset + ' 个文件'))
    for (const file of list.slice(this.offset, this.offset + limit)) {
      const stat = file.added || file.removed ? counts(file.added, file.removed)
        : muted(!file.patch || file.patch.oldFileName === '/dev/null' ? '新增' : '变更')
      this.rows[rows.length] = () => { void this.select(file) }
      const name = pad(plain(file.path), room - visibleWidth(stat) - 1)
      rows.push((file === this.selected ? accent(name) : name) + ' ' + stat)
    }
    const rest = list.length - this.offset - limit
    if (rest > 0) rows.push(muted('↓ 下方还有 ' + rest + ' 个文件 · ⌥↓ 滚动'))
    if (this.files.length > this.filtered.length) {
      this.rows[rows.length] = () => {
        this.showAll = !this.showAll
        this.offset = 0
        if (this.list.length && !this.list.includes(this.selected!)) void this.select(this.list[0]!)
      }
      rows.push(muted((this.files.length - this.filtered.length) + ' 个测试或生成文件 · ' + (this.showAll ? '收起' : '展开')))
    }
    const file = this.selected
    if (file) {
      const rule = line('─'.repeat(room))
      rows.push('', rule)
      const label = this.attached.has(file.path) ? '[ 已附上 ✓ ]' : '[ 提问 ]'
      this.rows[rows.length] = column => {
        if (column < width - visibleWidth(label)) return
        if (!this.attached.delete(file.path) && file.patch) this.attached.set(file.path, file.patch)
      }
      rows.push(pad(plain(file.path), room - visibleWidth(label)) + accent(label), rule)
    }
    return rows.map(row => line('│') + fit(row, room))
  }
}
