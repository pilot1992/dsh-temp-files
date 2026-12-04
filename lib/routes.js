/**
 * HTTP routes that let the browser panel read and write the same registry the
 * agent tools use.
 *
 * Authentication is not invented here: `connection.requestRejection()` is the
 * Host's single authority on origin and credential checks, exactly as the other
 * management pages treat it.
 */

import path from 'node:path'
import { projectName } from './registry.js'
import { sessionOf, workingDirectoryOf } from './workspace.js'

/** Request body ceiling: a panel request carries one path or an id list. */
const MAX_BODY_BYTES = 256 * 1024

/** Rejection status for a request the Host connection does not trust, if any. */
function rejectionOf(ctx, request) {
  try {
    const connection = ctx.get('connection')
    if (connection === undefined || typeof connection.requestRejection !== 'function') return undefined
    return connection.requestRejection(request)
  } catch {
    return undefined
  }
}

/** Write a small JSON response. */
function sendJson(response, status, value) {
  response.statusCode = status
  response.setHeader('content-type', 'application/json; charset=utf-8')
  response.setHeader('cache-control', 'no-store')
  response.setHeader('x-content-type-options', 'nosniff')
  response.end(`${JSON.stringify(value)}\n`)
}

/** Reject a request whose method the route does not serve. */
function methodNotAllowed(response, allowed) {
  response.statusCode = 405
  response.setHeader('allow', allowed.join(', '))
  response.setHeader('content-type', 'text/plain; charset=utf-8')
  response.end(`只接受 ${allowed.join(' / ')}。`)
}

/** Resolve one request URL against a local base; undefined when malformed. */
function urlOf(request) {
  try {
    return new URL(String(request.url ?? '/'), 'http://localhost')
  } catch {
    return undefined
  }
}

/** Collect and parse a bounded JSON request body. */
async function readJsonBody(request) {
  const chunks = []
  let bytes = 0
  const buffer = await new Promise((resolve, reject) => {
    request.on('data', (chunk) => {
      bytes += chunk.length
      if (bytes > MAX_BODY_BYTES) {
        request.destroy()
        reject(new Error('请求体过大。'))
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks)))
    request.on('error', reject)
    request.on('aborted', () => reject(new Error('请求被中断。')))
  })
  const text = buffer.toString('utf8').trim()
  if (text === '') return {}
  try {
    const parsed = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : {}
  } catch {
    throw new Error('请求体不是合法的 JSON。')
  }
}

/** Project directory the UI is acting for: the live session wins. */
function projectOf(ctx, sessionId, fallback) {
  const session = sessionOf(ctx, sessionId)
  if (session !== undefined) {
    const directory = workingDirectoryOf(ctx, session)
    if (directory !== undefined) return directory
  }
  if (typeof fallback === 'string' && fallback.trim() !== '') return path.normalize(path.resolve(fallback.trim()))
  return undefined
}

/** Order projects so the open session's project comes first, then recent activity. */
function orderProjects(projects, current) {
  return [...projects].sort((left, right) => {
    const leftCurrent = current !== undefined && left.project === current ? 0 : 1
    const rightCurrent = current !== undefined && right.project === current ? 0 : 1
    if (leftCurrent !== rightCurrent) return leftCurrent - rightCurrent
    const leftRecent = Math.max(...left.files.map(file => file.updatedAt), 0)
    const rightRecent = Math.max(...right.files.map(file => file.updatedAt), 0)
    return rightRecent - leftRecent
  }).map(group => ({
    ...group,
    files: [...group.files].sort((left, right) => right.updatedAt - left.updatedAt),
  }))
}

/** Build the state frame the panel renders. */
async function stateOf(registry, ctx, url, config) {
  const sessionId = url.searchParams.get('sessionId') ?? undefined
  const session = sessionOf(ctx, sessionId)
  const current = session === undefined ? undefined : workingDirectoryOf(ctx, session)
  const snapshot = await registry.snapshot()
  return {
    ok: true,
    environment: {
      storePath: registry.filePath,
      maxFiles: config.maxFiles,
      remind: config.remind !== false,
    },
    currentProject: current === undefined
      ? null
      : { path: current, name: projectName(current), active: true },
    files: snapshot.files,
    projects: orderProjects(snapshot.projects, current),
    totals: snapshot.totals,
  }
}

/**
 * Build every route for one registry.
 * @param {{ registry: ReturnType<import('./registry.js').createRegistry>, ctx: any, config: any }} options
 */
export function createRoutes(options) {
  const { registry, ctx, config } = options

  /** Shared guard for every route: trust, method, and error reporting. */
  function handle(methods, work) {
    return (request, response) => {
      const rejected = rejectionOf(ctx, request)
      if (rejected !== undefined) {
        response.statusCode = rejected
        response.end()
        return
      }
      if (!methods.includes(request.method)) {
        methodNotAllowed(response, methods)
        return
      }
      Promise.resolve()
        .then(() => work(request, response))
        .catch(error => {
          sendJson(response, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
        })
    }
  }

  return [
    {
      kind: 'exact',
      path: '/dsh-temp-files/state',
      handler: handle(['GET', 'HEAD'], async (request, response) => {
        const url = urlOf(request) ?? new URL('http://localhost/')
        const state = await stateOf(registry, ctx, url, config)
        if (request.method === 'HEAD') {
          response.statusCode = 200
          response.setHeader('content-type', 'application/json; charset=utf-8')
          response.end()
          return
        }
        sendJson(response, 200, state)
      }),
    },
    {
      kind: 'exact',
      path: '/dsh-temp-files/mark',
      handler: handle(['POST'], async (request, response) => {
        const body = await readJsonBody(request)
        const rawPath = typeof body.path === 'string' ? body.path.trim() : ''
        if (rawPath === '') {
          sendJson(response, 400, { ok: false, code: 'empty-path' })
          return
        }
        const project = projectOf(ctx, typeof body.sessionId === 'string' ? body.sessionId : undefined, body.project)
        if (project === undefined) {
          sendJson(response, 409, { ok: false, code: 'no-project' })
          return
        }
        const result = await registry.markMany({
          paths: [rawPath],
          note: typeof body.note === 'string' ? body.note : '',
          project,
          cwd: project,
          sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
          source: 'user',
        })
        if (result.marked.length === 0) {
          sendJson(response, 422, { ok: false, code: result.skipped[0]?.code ?? 'unknown' })
          return
        }
        sendJson(response, 200, { ok: true, project, ...result })
      }),
    },
    {
      kind: 'exact',
      path: '/dsh-temp-files/resolve',
      handler: handle(['POST'], async (request, response) => {
        const body = await readJsonBody(request)
        const action = body.action === 'delete' ? 'delete' : 'keep'
        const ids = Array.isArray(body.ids) ? body.ids.filter(id => typeof id === 'string' && id !== '') : []
        if (ids.length === 0) {
          sendJson(response, 400, { ok: false, code: 'no-ids' })
          return
        }
        // The panel acts for one session: its policy is what authorizes a delete,
        // and its working directory is the fallback when no policy is mounted.
        const session = sessionOf(ctx, typeof body.sessionId === 'string' ? body.sessionId : undefined)
        const cwd = session === undefined ? undefined : workingDirectoryOf(ctx, session)
        const result = await registry.resolveMany({ entries: ids.map(id => `tf:${id}`), action, cwd, session })
        sendJson(response, 200, { ok: true, action, ...result, remaining: registry.list().length })
      }),
    },
  ]
}
