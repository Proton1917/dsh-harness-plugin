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

async function terminal(t) {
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
  const wait = async (text, cursor, hint) => {
    const deadline = Date.now() + 5000
    let row
    while (!stopped && Date.now() < deadline) {
      const buffer = term.buffer.active
      row = buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(true).trimEnd()
      const matched = cursor === undefined ? row?.includes(text) : row === text && buffer.cursorX === cursor
      if (matched && (!hint || buffer.getLine(buffer.baseY + term.rows - 1)?.translateToString(true).includes(hint))) return
      await delay(20)
    }
    assert.fail('编辑行应为 ' + text + '，实际为 ' + row + '，光标列为 ' + term.buffer.active.cursorX)
  }

  while (!stopped && !t.signal.aborted && term.buffer.active.type !== 'alternate') await delay(20)
  return { child, wait }
}

test('恢复草稿后在原光标处整块删除多行粘贴，保留两侧文字', { timeout: 20000 }, async t => {
  const { child, wait } = await terminal(t)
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

test('Agents 输入框按 Ctrl+J 保留第一行并在下一行继续编辑', { timeout: 20000 }, async t => {
  const { child, wait } = await terminal(t)
  child.write('\x1b[D甲')
  await wait('❯ 甲', 4, 'Enter 新建会话')
  child.write('\x0a')
  await wait('', 2)
  child.write('乙')
  await wait('  乙', 4)
  child.write('\x1b[A')
  await wait('❯ 甲', 4)
})

test('Fast mode 方向键可来回切换预选值，Esc 保留原选择', { timeout: 20000 }, async t => {
  const { child, wait } = await terminal(t)
  child.write('/fast')
  await wait('❯ /fast', 7)
  child.write('\r')
  await wait('Fast mode  OFF')
  child.write('\x1b[A')
  await wait('Fast mode  ON')
  child.write('\x1b[B')
  await wait('Fast mode  OFF')
  child.write('\x1b[A')
  await wait('Fast mode  ON')
  child.write('\x1b')
  await wait('❯', 2)
  child.write('/fast')
  await wait('❯ /fast', 7)
  child.write('\r')
  await wait('Fast mode  OFF')
})
