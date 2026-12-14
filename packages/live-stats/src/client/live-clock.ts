import { useEffect, useState } from 'react'

/**
 * 在有模型请求或工具运行时刷新计时，并在结束及卸载时释放定时器。
 * @param active - 当前是否存在未结束计时。
 * @param intervalMs - 已验证的刷新间隔。
 * @returns Client 当前时间，单位为毫秒。
 */
export function useLiveClock(active: boolean, intervalMs: number): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => { setNow(Date.now()) }, intervalMs)
    return () => { window.clearInterval(timer) }
  }, [active, intervalMs])
  return active ? Math.max(now, Date.now()) : now
}
