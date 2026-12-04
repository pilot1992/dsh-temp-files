/**
 * Temporary-file marks for DeepSeek Harness.
 *
 * One Host row contributes four pieces, all of them over one durable registry:
 *
 * - three agent tools (`temp_files_mark`, `temp_files_list`,
 *   `temp_files_resolve`) so a model can register throwaway files and settle
 *   them with the user;
 * - a model-facing policy section that says when marking is appropriate;
 * - an end-of-turn reminder: while the turn is closing, one plugin-sourced
 *   message asks the model to confirm cleanup with the user, once per distinct
 *   set of marks;
 * - routes that the composer's 「临时文件」 panel reads and writes, so the user
 *   can mark, reference, and clean files by hand.
 *
 * The panel itself is the Client half (client.js), loaded through `dsh.client`.
 */

import path from 'node:path'
import { createRegistry, defaultRegistryPath } from './lib/registry.js'
import { policyForSession } from './lib/policy.js'
import { createTools } from './lib/tools.js'
import { createRoutes } from './lib/routes.js'
import { createReminder } from './lib/reminder.js'

/** Stable Cordis plugin name. */
export const name = 'temp-files'

/** Model-facing section name. */
const SECTION_NAME = 'temp-files:policy'

/** Longest configured registry path accepted. */
const PATH_MAX_CHARS = 4096

/** Validate the row's raw config into the resolved shape used by every piece. */
function resolveConfig(raw) {
  const input = typeof raw === 'object' && raw !== null ? raw : {}
  const configured = typeof input.storePath === 'string' ? input.storePath.trim() : ''
  return {
    /** Remind the model when a turn is closing while its marks are pending. */
    remind: input.remind !== false,
    /** Publish the model-facing guidance section. */
    guidance: input.guidance !== false,
    /** Where marks are stored; defaults under DSH_HOME. */
    storePath: configured !== '' && configured.length <= PATH_MAX_CHARS
      ? path.resolve(configured)
      : defaultRegistryPath(),
    /** Cap on pending marks. */
    maxFiles: Number.isFinite(input.maxFiles) && input.maxFiles > 0 ? Math.floor(input.maxFiles) : 500,
  }
}

/** The guidance text: when to mark, and that marking never deletes. */
const GUIDANCE = `## 临时文件标记
文件写好后，如果它是一次性、大概率不会再复用的（临时脚本、调试输出、截图、中间产物、导出的样本等），用 temp_files_mark 标记它并写一句用途。
- 标记不会移动或删除文件：用户能在输入框下方的「临时文件」按钮打开的面板里看到这些文件，也能手动标记，不需要你代替用户决定。
- 对话收尾时，如果本会话还有标记过、尚未处理的临时文件，系统会提醒你问用户要不要清理；用户答复后，只把用户同意处理的那些文件的 id 或路径传给 temp_files_resolve（action=delete）；用户要保留的，同样传 id 或路径，action=keep 只清除标记。
- 不要标记项目源码、用户明确要求保留的文件和最终交付物；也不要删除用户没有确认过的文件。`

/**
 * Install the tools, the reminder, the guidance, and the panel routes.
 * @param {any} ctx - Host plugin context.
 * @param {any} rawConfig - the bundle row's config.
 */
export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig)
  const registry = createRegistry({
    filePath: config.storePath,
    maxFiles: config.maxFiles,
    logger: ctx.logger,
    // A deletion is judged under the calling session's live policy, not the one
    // that happened to be active when the file was marked.
    policyOf: session => policyForSession(ctx, session),
  })
  const reminder = createReminder({ registry, config, ctx, logger: ctx.logger })

  ctx.effect(
    () => ctx.on('agent/turn-stopping', payload => reminder.onTurnStopping(payload)),
    'temp-files: end-of-turn reminder',
  )

  // The guidance describes the tools, so it exists only where they do.
  ctx.inject(['tools', 'systemPrompt'], (toolCtx) => {
    for (const tool of createTools(registry, ctx)) {
      toolCtx.effect(() => toolCtx.tools.register(tool), `temp-files: tool ${tool.name}`)
    }
    if (!config.guidance) return
    toolCtx.effect(
      () => toolCtx.systemPrompt.section({
        name: SECTION_NAME,
        order: toolCtx.systemPrompt.getSectionOrder('PLAN_POLICY'),
        interpolate: false,
        text: GUIDANCE,
      }),
      'temp-files: model guidance',
    )
  })

  ctx.inject(['webServer'], (webCtx) => {
    for (const route of createRoutes({ registry, ctx, config })) {
      webCtx.effect(() => webCtx.webServer.register(route), `temp-files: route ${route.path}`)
    }
  })
}
