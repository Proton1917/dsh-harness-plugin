import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import xterm from '@xterm/headless'
import pty from 'node-pty'

const cli = fileURLToPath(import.meta.resolve('@deepseek-ai/dsh/lib/bin.js'))
const plugin = fileURLToPath(new URL('../', import.meta.url))

test('恢复草稿后在原光标处整块删除多行粘贴，保留两侧文字', { timeout: 20000 }, async t => {
  const work = join(plugin, '.work')
  mkdirSync(work, { recursive: true })
  const cwd = mkdtempSync(join(work, 'terminal-'))
  const env = {
    PATH: process.env.PATH, HOME: cwd, DSH_HOME: join(cwd, 'dsh'), TMPDIR: cwd,
    XDG_CACHE_HOME: join(cwd, 'cache'), npm_config_offline: 'true', TERM: 'xterm-256color',
  }
  let close
  t.after(async () => {
    await close?.()
    rmSync(cwd, { recursive: true, force: true })
  })
  execFileSync(process.execPath, [cli, 'plugin', '--profile', 'tui', 'add', plugin], {
    cwd, env, timeout: 10000, stdio: 'pipe',
  })
  const term = new xterm.Terminal({ rows: 25, cols: 82, allowProposedApi: true })
  const child = pty.spawn(process.execPath, [cli, 'tui'], { cwd, env, rows: term.rows, cols: term.cols })
  let stopped = false
  const done = new Promise(resolve => child.onExit(event => {
    stopped = true
    resolve(event)
  }))
  child.onData(data => term.write(data))
  term.onData(data => { if (!stopped) child.write(data) })
  close = async () => {
    if (!stopped) child.kill()
    await done
    term.dispose()
  }
  const wait = async (text, cursor) => {
    const deadline = Date.now() + 5000
    let row
    while (!stopped && Date.now() < deadline) {
      const buffer = term.buffer.active
      row = buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(true).trimEnd()
      if (row === text && buffer.cursorX === cursor) return
      await delay(20)
    }
    assert.fail('编辑行应为 ' + text + '，实际为 ' + row + '，光标列为 ' + term.buffer.active.cursorX)
  }

  while (!stopped && !t.signal.aborted && term.buffer.active.type !== 'alternate') await delay(20)
  child.write('a\x1b[200~one\ntwo\nthree\nfour\x1b[201~b')
  const marker = '❯ a[Pasted text #1 +3 lines]b'
  await wait(marker, 29)
  child.write('\x1b[D')
  await wait(marker, 28)
  child.write('\x13')
  await wait('❯', 2)
  child.write('\x13')
  await wait(marker, 28)
  child.write('\x7f')
  await wait('❯ ab', 3)
})
