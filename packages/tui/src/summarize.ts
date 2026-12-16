import type { Context } from '@deepseek-ai/cordis'
import type { CommandDefinition, CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import { ManualCompactionError } from '@deepseek-ai/dsh-compaction'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { resolveTargetPolicy } from '@deepseek-ai/dsh-compaction-basic/src/config.ts'
import { compactSurfaceRegion } from '@deepseek-ai/dsh-compaction-basic/src/region.ts'
import { summarizeWithLlm } from '@deepseek-ai/dsh-compaction-basic/src/summarizer.ts'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session'

// 空闲时调用 DSH 的手动压缩事务。提问位置和补充说明由命令服务记录在同一次会话中。
export function rewindCommand(ctx: Context): CommandDefinition {
  return {
    name: 'rewind',
    description: '回到一条提问之前，或为指定范围生成摘要',
    handler: request => summarize(ctx, request),
  }
}

async function summarize(ctx: Context, request: CommandInvocation): Promise<CommandResult> {
  const { agent, commandId, signal } = request
  const { session } = agent
  const selection = /^(before|from) (\d+)(?: ([\s\S]*))?$/u.exec(request.rawInput.trim())
  if (!selection) return { kind: 'error', text: '请在回退菜单中选择一条提问' }
  const engine = ctx.agentPresets.serviceFor(agent, 'compaction')
  if (!(engine instanceof BasicCompactionEngine)) return { kind: 'error', text: '当前模式未启用分段摘要' }
  const events = await session.readEvents()
  const nodes = session.surface.nodes
  const at = nodes.indexOf(SessionSeq(Number(selection[2])))
  if (at < 0) return { kind: 'error', text: '这条提问已压缩，请选择其他提问' }
  const first = events[nodes[0]!]!.type === 'system/message' ? 1 : 0
  const before = selection[1] === 'before'
  if (before && at <= first) return { kind: 'error', text: '这条提问之前暂无可摘要的对话' }
  const start = nodes[before ? first : at]!
  const end = nodes[before ? at - 1 : nodes.length - 1]!
  const previous = events.findLast(e => e.type === 'assistant/message')
  const target = previous?.data.message.source ?? agent.model.current()!
  const policy = resolveTargetPolicy(engine.config, target)
  const instructions = selection[3]
  try {
    const result = await agent.runMaintenance(maintenance => compactSurfaceRegion({
      meter: ctx.tokenMeter,
      summarize(input, owner, abort) {
        if (instructions) {
          const message = createUserMessage({
            content: [{ type: 'text', text: '生成本段摘要时请遵循这些补充说明。\n' + instructions }],
            source: { kind: 'user' },
          })
          input = { ...input, messages: [...input.messages, message] }
        }
        return summarizeWithLlm(ctx, policy, input, owner, target, abort)
      },
      recover: (error, owner, sourceEventSeqs, abort) => ctx.waterfall('compaction/summary-error', {
        error, session: owner.session, sourceEventSeqs, ...(abort && { signal: abort }),
      }, () => false),
    }, session, start, end, agent, {
      owner: null, stability: 'selected-span', sourceCommandId: commandId,
      flush: async () => { await ctx.sessions.flush(session) },
    }, AbortSignal.any([signal, maintenance])))
    return { kind: 'success', sourceEventSeq: result.summarySeq, text: '已生成摘要，原始对话保留在会话记录中' }
  } catch (error) {
    if (signal.aborted) return { kind: 'error', text: '已取消生成摘要' }
    if (!(error instanceof ManualCompactionError)) throw error
    const reason = error.cause instanceof Error ? error.cause.message : error.message
    return { kind: 'error', text: '生成摘要失败 · ' + reason }
  }
}
