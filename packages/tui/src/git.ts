import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

// 文件列表、分支和差异都只做本地查询。Git 子进程只继承路径和区域设置。
export async function git(cwd: string, args: string[], signal?: AbortSignal) {
  const { HOME, PATH, LANG, LC_ALL, SystemRoot } = process.env
  const { stdout } = await run('git', ['--no-optional-locks', '-c', 'core.quotePath=false', ...args], {
    cwd, env: { HOME, PATH, LANG, LC_ALL, SystemRoot }, ...(signal && { signal }), maxBuffer: 16 * 1024 * 1024,
  })
  return stdout
}

export function unavailable(error: unknown): boolean {
  return error instanceof Error && 'code' in error && (error.code === 128 || error.code === 'ENOENT')
}
