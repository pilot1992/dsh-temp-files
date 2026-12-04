/**
 * The end-of-turn reminder.
 *
 * A session has no "the user is done" event that the model can still act on, so
 * the reminder hangs on `agent/turn-stopping`: the turn is about to close and
 * the model still owns a turn. When this session has temporary-file marks that
 * were never handled, the plugin queues one plugin-sourced user message asking
 * the model to settle the ones the user agrees to. Chat renders it as an
 * injected notice, not as a message the user typed.
 *
 * It reminds at most once per distinct set of marks in one agent lifetime, so a
 * model that ignores a reminder — or a user who keeps the files — is not nagged
 * on every turn.
 */

import { randomUUID } from 'node:crypto'

/** Most paths spelled out in one reminder message. */
const MAX_LISTED = 12

/** Model-facing summary bound; mirrors the harness's own notice summary cap. */
const SUMMARY_MAX_CHARS = 120

/** Shorten one summary to the documented notice bound. */
function boundSummary(text) {
  return text.length <= SUMMARY_MAX_CHARS ? text : `${text.slice(0, SUMMARY_MAX_CHARS - 1)}…`
}

/** Build one model-facing reminder text for a set of pending marks. */
export function renderReminder(records) {
  const aiCount = records.filter(record => record.source !== 'user').length
  const userCount = records.length - aiCount
  const who = userCount === 0
    ? `你在本会话用 temp_files_mark 标记了 ${records.length} 个临时文件`
    : aiCount === 0
      ? `本会话手动标记了 ${records.length} 个临时文件`
      : `本会话还有 ${records.length} 个临时文件标记（AI 标记 ${aiCount} 个，手动标记 ${userCount} 个）`
  const lines = [
    '[临时文件 · 收尾提醒]',
    `${who}，现在还没有处理：`,
  ]
  for (const record of records.slice(0, MAX_LISTED)) {
    lines.push(`- ${record.path}${record.note === '' ? '' : `（${record.note}）`}`)
  }
  if (records.length > MAX_LISTED) {
    lines.push(`- 另外 ${records.length - MAX_LISTED} 个见输入框下方的「临时文件」按钮打开的面板`)
  }
  lines.push(
    '',
    '请先问用户要不要清理这些文件，不要自己删。用户答复后：',
    '- 只把用户同意处理的那些文件（用 ids 或路径）传给 temp_files_resolve，action=delete；',
    '- 用户还要继续用的，同样传 ids 或路径，action=keep 只清除标记。',
    '（这条是插件在对话收尾时自动发的提醒，不是用户说的话。）',
  )
  return lines.join('\n')
}

/** One immutable plugin-sourced user message; Chat renders it as an injected notice. */
function createReminderMessage(text) {
  const summary = boundSummary(`临时文件收尾提醒：${text.split('\n')[1] ?? ''}`)
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze({ kind: 'temp-files', form: 'notice', summary }),
  })
}

/**
 * Build the turn-stopping listener.
 * @param {{ registry: ReturnType<import('./registry.js').createRegistry>, config: { remind: boolean }, ctx: any, logger: any }} options
 */
export function createReminder(options) {
  const { registry, config, ctx, logger } = options
  /** Last reminded mark set per agent; a distinct set is a new reminder. */
  const states = new WeakMap()

  /** Whether this agent is the root of its own tree instead of a delegated child. */
  function isDelegated(agent) {
    const subagents = ctx.get('subagents')
    if (subagents === undefined || typeof subagents.rootOf !== 'function') return false
    try {
      return subagents.rootOf(agent) !== agent
    } catch {
      return false
    }
  }

  /** Fire the reminder when this turn's marks changed since the last reminder. */
  function onTurnStopping(payload) {
    if (config.remind !== true) return
    const agent = payload?.agent
    if (agent === undefined || agent === null) return
    try {
      const agents = ctx.get('agents')
      if (agents !== undefined && agents.get(agent.id) !== agent) return
      // A delegated child reports to its parent, not to the user: stay quiet.
      if (isDelegated(agent)) return
      // Never queue a reminder in front of user input the user just sent.
      if ((agent.inbox?.nextTurn?.length ?? 0) > 0) return
      const records = registry.pendingForSession(agent.session?.id)
      if (records.length === 0) return
      const fingerprint = records.map(record => record.id).sort().join(',')
      const state = states.get(agent)
      if (state !== undefined && state.fingerprint === fingerprint) return
      agent.followup(createReminderMessage(renderReminder(records)))
      // Recorded only after the queue accepted the message: a throw stays retryable.
      states.set(agent, { fingerprint })
    } catch (error) {
      logger.warn(`temp-files: could not queue the end-of-turn reminder: ${String(error)}`)
    }
  }

  return { onTurnStopping }
}
