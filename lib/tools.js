/**
 * The three agent tools: mark, list, resolve.
 *
 * They are thin adapters over `createRegistry` so the browser panel and the
 * model act on exactly the same records through exactly the same rules.
 */

import { pathKey, projectName, resolveMarkPath } from './registry.js'
import { workingDirectoryOf } from './workspace.js'

/** One text content block. */
function text(value) {
  return [{ type: 'text', text: value }]
}

/** Shorten a path for a sentence without losing what it points at. */
function brief(target, max = 160) {
  const value = String(target ?? '')
  return value.length <= max ? value : `…${value.slice(value.length - max + 1)}`
}

/** Group rows by their project directory. */
function groupByProject(rows) {
  const groups = new Map()
  for (const row of rows) {
    const group = groups.get(row.project) ?? { project: row.project, rows: [] }
    group.rows.push(row)
    groups.set(row.project, group)
  }
  return [...groups.values()]
}

/**
 * Build the tool definitions.
 * @param {ReturnType<import('./registry.js').createRegistry>} registry
 * @param {any} ctx - Host context, used to read the requested session's directory.
 */
export function createTools(registry, ctx) {
  const tools = []

  tools.push({
    name: 'temp_files_mark',
    description: '把大概率不会再复用的临时文件登记为「临时文件」：一次性脚本、调试输出、截图、中间产物、导出的样本等。标记不会移动或删除任何文件；用户可以用输入框下方的「临时文件」按钮打开浮层看到它们，并且每轮对话收尾时会提醒 AI 询问是否清理。只标记文件，不标记目录，也不要标记项目源码、用户要求保留的文件或最终交付物。路径可以是绝对路径，也可以相对于当前会话工作目录。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['paths'],
      properties: {
        paths: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description: '要标记的文件路径列表。',
        },
        note: {
          type: 'string',
          description: '一句话说明为什么它是临时的，例如「调试用的一次性脚本」。省略则沿用已有说明。',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          project: { type: 'string' },
          marked: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string' },
                path: { type: 'string' },
                note: { type: 'string' },
                updated: { type: 'boolean' },
              },
              required: ['id', 'path'],
            },
          },
          skipped: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                path: { type: 'string' },
                reason: { type: 'string' },
              },
              required: ['path', 'reason'],
            },
          },
        },
        required: ['marked', 'skipped'],
      },
      render(_args, value) {
        const lines = []
        const marked = value.marked ?? []
        const fresh = marked.filter(item => item.updated !== true)
        const refreshed = marked.filter(item => item.updated === true)
        if (fresh.length > 0) {
          lines.push(`已标记 ${fresh.length} 个临时文件：`)
          for (const item of fresh) lines.push(`- ${item.path}${item.note === '' ? '' : `（${item.note}）`}`)
        }
        if (refreshed.length > 0) {
          lines.push(`已更新 ${refreshed.length} 个已有标记：`)
          for (const item of refreshed) lines.push(`- ${item.path}`)
        }
        const skipped = value.skipped ?? []
        if (skipped.length > 0) {
          lines.push('没有标记：')
          for (const item of skipped) lines.push(`- ${item.path}：${item.reason}`)
        }
        if (fresh.length === 0 && refreshed.length === 0) {
          return text(lines.length === 0 ? '没有标记任何文件。' : lines.join('\n'))
        }
        lines.push('', '标记不会自动删除文件；收尾时问一句用户要不要清理，再用 temp_files_resolve 处理。')
        return text(lines.join('\n'))
      },
    },
    presentCall(args) {
      const count = Array.isArray(args?.paths) ? args.paths.length : 0
      return { card: 'generic', title: `标记 ${count} 个临时文件`, kind: 'execute' }
    },
    async execute(args, exec) {
      const session = exec?.agent?.session
      const cwd = workingDirectoryOf(ctx, session)
      const result = await registry.markMany({
        paths: Array.isArray(args?.paths) ? args.paths : [],
        note: typeof args?.note === 'string' ? args.note : '',
        project: cwd,
        cwd,
        sessionId: session?.id,
        source: 'ai',
      })
      return {
        project: cwd ?? '',
        marked: result.marked.map(item => ({
          id: item.id,
          path: item.path,
          note: item.note,
          updated: item.updated === true,
        })),
        skipped: result.skipped,
      }
    },
  })

  tools.push({
    name: 'temp_files_list',
    description: '列出已标记、还没处理的临时文件。默认只看当前会话所在项目；设置 all 可以看所有项目。收尾提醒或用户询问「还有哪些临时文件」时用它。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        all: {
          type: 'boolean',
          description: '列出所有项目里的标记。省略时只看当前会话所在项目。',
        },
        project: {
          type: 'string',
          description: '只看这个项目目录（绝对路径或相对于当前工作目录）。省略时用当前会话所在项目。',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          scopedTo: { type: 'string' },
          files: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string' },
                path: { type: 'string' },
                display: { type: 'string' },
                project: { type: 'string' },
                note: { type: 'string' },
                source: { type: 'string' },
                exists: { type: 'boolean' },
              },
              required: ['id', 'path', 'project'],
            },
          },
          totals: {
            type: 'object',
            additionalProperties: false,
            properties: {
              files: { type: 'integer' },
              projects: { type: 'integer' },
            },
            required: ['files', 'projects'],
          },
          otherProjects: {
            type: 'object',
            additionalProperties: false,
            properties: { files: { type: 'integer' }, projects: { type: 'integer' } },
            required: ['files', 'projects'],
          },
        },
        required: ['files', 'totals'],
      },
      render(_args, value) {
        const files = value.files ?? []
        const other = value.otherProjects
        if (files.length === 0) {
          const suffix = other !== undefined && other.files > 0
            ? `其他项目里还有 ${other.files} 个标记（用 temp_files_list all=true 查看）。`
            : ''
          const scope = value.scopedTo === undefined || value.scopedTo === ''
            ? '所有项目里都'
            : `项目 ${value.scopedTo} 里`
          return text(`${scope}没有未处理的临时文件。${suffix}`)
        }
        const lines = []
        for (const group of groupByProject(files)) {
          lines.push(`${group.project}（${projectName(group.project)}）：${group.rows.length} 个`)
          for (const row of group.rows) {
            const parts = []
            if (row.note !== '' && row.note !== undefined) parts.push(row.note)
            parts.push(row.source === 'user' ? '手动标记' : 'AI 标记')
            if (row.exists === false) parts.push('文件已不存在')
            lines.push(`- ${row.display ?? brief(row.path)} — ${parts.join('，')}`)
          }
        }
        if (other !== undefined && other.files > 0) {
          lines.push('', `其他项目还有 ${other.files} 个标记（${other.projects} 个项目），用 temp_files_list all=true 查看。`)
        }
        lines.push('', '处理方式：调用 temp_files_resolve（action=delete 删除文件 / action=keep 只清除标记）。')
        return text(lines.join('\n'))
      },
    },
    presentCall() {
      return { card: 'generic', title: '查看临时文件标记', kind: 'read' }
    },
    async execute(args, exec) {
      const cwd = workingDirectoryOf(ctx, exec?.agent?.session)
      const all = args?.all === true
      const requested = typeof args?.project === 'string' && args.project.trim() !== ''
        ? resolveMarkPath(args.project, cwd)
        : undefined
      const snapshot = await registry.snapshot()
      const wanted = all ? undefined : pathKey(requested ?? cwd ?? '')
      const files = (wanted === undefined ? snapshot.files : snapshot.files.filter(row => pathKey(row.project) === wanted))
        .map(row => ({
          id: row.id,
          path: row.path,
          display: row.display,
          project: row.project,
          note: row.note,
          source: row.source,
          exists: row.exists,
        }))
      const shown = new Set(files.map(row => row.id))
      const rest = snapshot.files.filter(row => !shown.has(row.id))
      return {
        ...(all ? {} : { scopedTo: requested ?? cwd ?? '' }),
        files,
        totals: { files: files.length, projects: new Set(files.map(row => row.project)).size },
        ...(rest.length === 0
          ? {}
          : { otherProjects: { files: rest.length, projects: new Set(rest.map(row => row.project)).size } }),
      }
    },
  })

  tools.push({
    name: 'temp_files_resolve',
    description: '处理用户已经明确同意处理的临时文件。action=delete 会真的删除磁盘上的文件并从标记里移除，不可恢复；action=keep 只清除标记、保留文件（用户还要继续用，或不想再被提醒）。必须用 ids 或 paths 指定要处理的文件（先用 temp_files_list 或 temp_files_mark 拿到 id），只处理用户同意的那几个；确实要处理本会话全部标记时才传 all=true。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['delete', 'keep'],
          description: 'delete 删除文件；keep 只移除标记、文件保留。',
        },
        ids: {
          type: 'array',
          items: { type: 'string' },
          description: '要处理的标记 id（temp_files_mark / temp_files_list 返回过）。',
        },
        paths: {
          type: 'array',
          items: { type: 'string' },
          description: '按文件路径处理；可以是绝对路径，也可以相对于当前工作目录。',
        },
        all: {
          type: 'boolean',
          description: '处理本会话标记的全部文件（不只是 ids/paths 指定的那些）。省略时只处理 ids / paths 指定的标记。',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string' },
          deleted: { type: 'array', items: { type: 'object', additionalProperties: true } },
          kept: { type: 'array', items: { type: 'object', additionalProperties: true } },
          missing: { type: 'array', items: { type: 'object', additionalProperties: true } },
          failed: { type: 'array', items: { type: 'object', additionalProperties: true } },
          remaining: { type: 'integer' },
        },
        required: ['action', 'deleted', 'kept', 'failed', 'remaining'],
      },
      render(_args, value) {
        const lines = []
        const action = value.action === 'delete' ? '删除' : '保留'
        if (value.deleted.length > 0) {
          lines.push(`已删除 ${value.deleted.length} 个文件：`)
          for (const item of value.deleted) lines.push(`- ${item.path}`)
        }
        if (value.kept.length > 0) {
          lines.push(`已清除 ${value.kept.length} 个标记（文件保留）：`)
          for (const item of value.kept) lines.push(`- ${item.path}`)
        }
        if (value.missing.length > 0) {
          lines.push(`${value.missing.length} 个标记指向的文件已经不在了，标记一并清除：`)
          for (const item of value.missing) lines.push(`- ${item.path}`)
        }
        if (value.failed.length > 0) {
          lines.push(`有 ${value.failed.length} 个没有处理成功：`)
          for (const item of value.failed) lines.push(`- ${item.path}：${item.reason}`)
        }
        if (lines.length === 0) lines.push(`没有匹配到要${action}的标记。`)
        lines.push('', `剩余未处理的标记：${value.remaining} 个。`)
        return text(lines.join('\n'))
      },
    },
    presentCall(args) {
      const label = args?.action === 'delete' ? '删除临时文件' : '清除临时文件标记'
      return { card: 'generic', title: label, kind: args?.action === 'delete' ? 'delete' : 'other' }
    },
    async execute(args, exec) {
      const session = exec?.agent?.session
      const cwd = workingDirectoryOf(ctx, session)
      const action = args?.action === 'delete' ? 'delete' : 'keep'
      const ids = Array.isArray(args?.ids) ? args.ids : []
      const paths = Array.isArray(args?.paths) ? args.paths : []
      let entries
      if (ids.length > 0 || paths.length > 0) {
        entries = [...ids.map(id => `tf:${id}`), ...paths]
      } else if (args?.all === true) {
        entries = registry.pendingForSession(session?.id).map(record => `tf:${record.id}`)
      } else {
        throw new Error('请用 ids 或 paths 指定要处理的临时文件（先用 temp_files_list 查看），只处理用户同意的那几个；确实要处理本会话全部标记时才传 all=true。')
      }
      const result = await registry.resolveMany({ entries, action, cwd, session })
      return {
        action,
        deleted: result.deleted,
        kept: result.kept,
        missing: result.missing,
        failed: result.failed,
        remaining: registry.list().length,
      }
    },
  })

  return tools
}
