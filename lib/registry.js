/**
 * The durable temporary-file registry.
 *
 * Marks are plugin-owned application data, so they live in one small JSON file
 * under `<DSH_HOME>/temp-files/registry.json` rather than in a session log: they
 * outlive one session, they are grouped by project directory, and the user can
 * read or delete the file by hand. Writes are serialized and published with an
 * atomic rename, so a crash cannot leave a half-written registry behind.
 *
 * Every operation here is the single implementation behind both callers: the
 * agent tools (lib/tools.js) and the browser panel's routes (lib/routes.js).
 * Deleting is not a plain `unlink`: the target is judged by lib/policy.js under
 * the calling session's file policy first, because a mark must never become a
 * way around the sandbox.
 */

import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, readFileSync, renameSync } from 'node:fs'
import { lstat, mkdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { assessDelete } from './policy.js'

/** Registry document version; bump only with a migration in {@link load}. */
export const REGISTRY_VERSION = 1

/** Longest accepted note; a note is a hint, not a document. */
const NOTE_MAX_CHARS = 240

/** Longest accepted single path. */
const PATH_MAX_CHARS = 4096

/** Default registry location under the Harness home directory. */
export function defaultRegistryPath() {
  const home = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME !== ''
    ? process.env.DSH_HOME
    : path.join(homedir(), '.dsh')
  return path.join(home, 'temp-files', 'registry.json')
}

/** Absolute, normalized host path for a mark or lookup. */
export function resolveMarkPath(input, base) {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (raw === '') return undefined
  if (raw.length > PATH_MAX_CHARS) return undefined
  return path.normalize(path.resolve(base ?? process.cwd(), raw))
}

/** Case-insensitive comparison key on Windows, exact elsewhere. */
export function pathKey(target) {
  return process.platform === 'win32' ? target.toLowerCase() : target
}

/** Whether `child` is `parent` itself or lies inside it. */
export function isInside(parent, child) {
  const rel = path.relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/** Project-relative display path when the file lives under its project. */
export function displayPath(target, project) {
  if (typeof project !== 'string' || project === '') return target
  if (!isInside(project, target)) return target
  const rel = path.relative(project, target)
  return rel === '' ? target : rel.split(path.sep).join('/')
}

/** Display name for a project directory. */
export function projectName(project) {
  const base = path.basename(project)
  return base === '' ? project : base
}

/** One-line text safe to print in a tool result or a panel row. */
function shorten(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

/** New registry record. */
function createRecord(target, input) {
  const now = Date.now()
  return {
    id: randomUUID(),
    path: target,
    project: input.project,
    note: shorten(input.note, NOTE_MAX_CHARS),
    source: input.source === 'user' ? 'user' : 'ai',
    sessionId: typeof input.sessionId === 'string' && input.sessionId !== '' ? input.sessionId : null,
    createdAt: now,
    updatedAt: now,
  }
}

/** Validate one stored record read back from disk; drop anything malformed. */
function acceptStoredRecord(value) {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value
  if (typeof record.id !== 'string' || record.id === '') return undefined
  if (typeof record.path !== 'string' || record.path === '') return undefined
  return {
    id: record.id,
    path: record.path,
    project: typeof record.project === 'string' && record.project !== ''
      ? record.project
      : path.dirname(record.path),
    note: typeof record.note === 'string' ? shorten(record.note, NOTE_MAX_CHARS) : '',
    source: record.source === 'user' ? 'user' : 'ai',
    sessionId: typeof record.sessionId === 'string' && record.sessionId !== '' ? record.sessionId : null,
    createdAt: Number.isFinite(record.createdAt) ? record.createdAt : Date.now(),
    updatedAt: Number.isFinite(record.updatedAt) ? record.updatedAt : Date.now(),
  }
}

/**
 * Open the registry, reading the durable file once.
 *
 * `policyOf` is how this module stays free of Host context while still being
 * the one place a deletion is decided: the Host row injects
 * `session => policyForSession(ctx, session)`, and a test injects a fixed
 * policy. Omitting it means "no policy is available", which
 * {@link assessDelete} handles by refusing everything outside the session
 * working directory.
 *
 * @param {{
 *   filePath?: string,
 *   maxFiles?: number,
 *   logger?: { warn: (message: string) => void },
 *   policyOf?: (session: any) => any,
 * }} options
 */
export function createRegistry(options = {}) {
  const filePath = options.filePath ?? defaultRegistryPath()
  const maxFiles = Number.isFinite(options.maxFiles) && options.maxFiles > 0 ? Math.floor(options.maxFiles) : 500
  const logger = options.logger ?? console
  const policyOf = typeof options.policyOf === 'function' ? options.policyOf : () => undefined

  /** @type {Map<string, any>} keyed by {@link pathKey} so one file has one mark. */
  const records = new Map()

  /** Move an unreadable registry aside instead of overwriting the user's data silently. */
  function quarantine(reason) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const aside = `${filePath}.corrupt-${stamp}`
    try {
      renameSync(filePath, aside)
      logger.warn(`temp-files: registry is unreadable (${reason}); moved it to ${aside}`)
    } catch (error) {
      logger.warn(`temp-files: registry is unreadable (${reason}); starting empty: ${String(error)}`)
    }
  }

  function load() {
    records.clear()
    if (!existsSync(filePath)) return
    let parsed
    try {
      parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    } catch (error) {
      quarantine(error instanceof Error ? error.message : String(error))
      return
    }
    const stored = Array.isArray(parsed) ? parsed : parsed?.files
    if (!Array.isArray(stored)) {
      quarantine('missing files array')
      return
    }
    for (const value of stored) {
      const record = acceptStoredRecord(value)
      if (record === undefined || records.has(pathKey(record.path))) continue
      records.set(pathKey(record.path), record)
    }
  }

  load()

  let writing = Promise.resolve()

  /** Serialize the current registry and publish it atomically. */
  function persist() {
    const document = JSON.stringify({ version: REGISTRY_VERSION, files: [...records.values()] }, null, 2)
    const job = async () => {
      await mkdir(path.dirname(filePath), { recursive: true })
      try {
        // The registry lists user file paths; keep it private where the platform allows it.
        chmodSync(path.dirname(filePath), 0o700)
      } catch {
        /* best effort on platforms without POSIX modes */
      }
      const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`
      await writeFile(temporary, `${document}\n`, 'utf8')
      await rename(temporary, filePath)
    }
    writing = writing.then(job, job)
    return writing
  }

  /**
   * Publish the current registry, resynchronizing from disk when the write fails
   * so memory never silently disagrees with the durable file.
   */
  async function commit() {
    try {
      await persist()
    } catch (error) {
      load()
      throw error
    }
  }

  /** Every pending mark, newest activity first. */
  function list() {
    return [...records.values()].sort((left, right) => right.updatedAt - left.updatedAt)
  }

  /** Pending marks created by one session. */
  function pendingForSession(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return []
    return list().filter(record => record.sessionId === sessionId)
  }

  /** Find one stored record by id or by an already resolved path. */
  function find(entry) {
    if (typeof entry === 'string' && entry.startsWith('tf:')) {
      for (const record of records.values()) {
        if (record.id === entry.slice(3)) return record
      }
      return undefined
    }
    return records.get(pathKey(entry))
  }

  /**
   * Mark files as temporary. Existing marks are refreshed instead of duplicated.
   * @param {{ paths: string[], note?: string, project?: string, cwd?: string, sessionId?: string, source?: string }} input
   * @returns {Promise<{ marked: Array<{ id: string, path: string, note: string, updated: boolean }>, skipped: Array<{ path: string, reason: string }> }>}
   */
  async function markMany(input) {
    const note = typeof input.note === 'string' ? shorten(input.note, NOTE_MAX_CHARS) : ''
    const project = typeof input.project === 'string' && input.project !== ''
      ? path.normalize(path.resolve(input.project))
      : (typeof input.cwd === 'string' && input.cwd !== '' ? path.normalize(path.resolve(input.cwd)) : process.cwd())
    const base = typeof input.cwd === 'string' && input.cwd !== '' ? input.cwd : project
    const marked = []
    const skipped = []
    let changed = false
    for (const raw of Array.isArray(input.paths) ? input.paths : []) {
      const target = resolveMarkPath(raw, base)
      if (target === undefined) {
        skipped.push({ path: shorten(raw, 300), reason: '路径为空或过长。' })
        continue
      }
      const key = pathKey(target)
      const existing = records.get(key)
      if (existing !== undefined) {
        existing.note = note === '' ? existing.note : note
        existing.source = input.source === 'user' ? 'user' : 'ai'
        if (typeof input.sessionId === 'string' && input.sessionId !== '') existing.sessionId = input.sessionId
        existing.updatedAt = Date.now()
        changed = true
        marked.push({ id: existing.id, path: existing.path, note: existing.note, updated: true })
        continue
      }
      if (records.size >= maxFiles) {
        skipped.push({ path: target, code: 'limit', reason: `标记数量已达上限（${maxFiles} 个），先清理一些再标记。` })
        continue
      }
      let info
      try {
        info = await stat(target)
      } catch {
        skipped.push({ path: target, code: 'missing', reason: '文件不存在或无法访问。' })
        continue
      }
      if (info.isDirectory()) {
        skipped.push({ path: target, code: 'directory', reason: '这是一个目录；只能标记文件（目录请自行删除或标记其中的文件）。' })
        continue
      }
      const record = createRecord(target, { note, project, sessionId: input.sessionId, source: input.source })
      records.set(key, record)
      changed = true
      marked.push({ id: record.id, path: record.path, note: record.note, updated: false })
    }
    if (changed) await commit()
    return { marked, skipped }
  }

  /** Drop marks without touching the files. */
  async function unmarkMany(entries) {
    const kept = []
    let changed = false
    for (const entry of entries) {
      const record = find(entry)
      if (record === undefined) continue
      records.delete(pathKey(record.path))
      kept.push({ id: record.id, path: record.path })
      changed = true
    }
    if (changed) await commit()
    return kept
  }

  /**
   * Resolve marks: delete the files, or only drop the marks.
   *
   * A deletion is re-checked against the calling session's file policy here,
   * for every target, even though the mark itself was accepted earlier: the
   * policy can change between marking and settling, and a mark must never
   * become a way around the sandbox. Refused entries stay marked — the user
   * still sees them and can decide what to do — and land in `failed` with a
   * machine-readable `code`.
   *
   * @param {{
   *   entries: string[],
   *   action: 'delete' | 'keep',
   *   project?: string,
   *   cwd?: string,
   *   session?: any,
   * }} input
   * @returns {Promise<{ deleted: Array<{ id: string, path: string }>, kept: Array<{ id: string, path: string }>, missing: Array<{ id: string, path: string }>, failed: Array<{ id: string, path: string, code: string, reason: string }> }>}
   */
  async function resolveMany(input) {
    const action = input.action === 'delete' ? 'delete' : 'keep'
    // Session working directory: the base for relative entries, and the only
    // region a deletion may trust when no policy service is mounted.
    const cwd = typeof input.cwd === 'string' && input.cwd !== '' ? input.cwd : undefined
    // Read once per call: one policy decision covers every target in this batch.
    // A resolver that throws is "no policy", never "allow": the fallback below
    // is narrower than any real policy, so a broken service cannot widen access.
    let policy
    if (action === 'delete') {
      try {
        policy = policyOf(input.session)
      } catch {
        policy = undefined
      }
    }
    const selected = []
    for (const entry of Array.isArray(input.entries) ? input.entries : []) {
      const record = typeof entry === 'string' && !entry.startsWith('tf:')
        ? records.get(pathKey(resolveMarkPath(entry, cwd) ?? entry))
        : find(entry)
      if (record !== undefined && !selected.some(candidate => candidate.id === record.id)) selected.push(record)
    }
    const deleted = []
    const kept = []
    const missing = []
    const failed = []
    let changed = false
    for (const record of selected) {
      if (action === 'keep') {
        records.delete(pathKey(record.path))
        kept.push({ id: record.id, path: record.path })
        changed = true
        continue
      }
      let info
      try {
        info = await lstat(record.path)
      } catch {
        records.delete(pathKey(record.path))
        missing.push({ id: record.id, path: record.path })
        changed = true
        continue
      }
      const verdict = assessDelete({
        policy,
        target: record.path,
        cwd,
        directory: info.isDirectory(),
        symlink: info.isSymbolicLink(),
      })
      if (verdict.allowed !== true) {
        // Keep the mark: the file still exists and the user may still want it gone.
        failed.push({ id: record.id, path: record.path, code: verdict.code, reason: verdict.reason })
        continue
      }
      try {
        await unlink(record.path)
      } catch (error) {
        failed.push({
          id: record.id,
          path: record.path,
          code: 'unlink-failed',
          reason: error instanceof Error ? error.message : String(error),
        })
        continue
      }
      records.delete(pathKey(record.path))
      deleted.push({ id: record.id, path: record.path })
      changed = true
    }
    if (changed) await commit()
    return { deleted, kept, missing, failed }
  }

  /** Whether a marked path still exists on disk, and whether it is a file. */
  async function probe(target) {
    try {
      const info = await lstat(target)
      return { exists: true, directory: info.isDirectory() }
    } catch {
      return { exists: false, directory: false }
    }
  }

  /**
   * The panel/tool view of every pending mark, decorated for display.
   * @param {{ sessionId?: string, checkExists?: boolean }} [options]
   */
  async function snapshot(options = {}) {
    const checkExists = options.checkExists !== false
    const files = list()
    const rows = await Promise.all(files.map(async (record) => {
      const probeResult = checkExists ? await probe(record.path) : { exists: true, directory: false }
      return {
        id: record.id,
        path: record.path,
        display: displayPath(record.path, record.project),
        project: record.project,
        projectName: projectName(record.project),
        note: record.note,
        source: record.source,
        sessionId: record.sessionId,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        exists: probeResult.exists,
        directory: probeResult.directory,
      }
    }))
    const groups = new Map()
    for (const row of rows) {
      const group = groups.get(row.project) ?? { project: row.project, name: row.projectName, files: [] }
      group.files.push(row)
      groups.set(row.project, group)
    }
    return {
      files: rows,
      projects: [...groups.values()],
      totals: { files: rows.length, projects: groups.size },
    }
  }

  return {
    filePath,
    list,
    pendingForSession,
    markMany,
    unmarkMany,
    resolveMany,
    snapshot,
    reload: load,
    flush: () => writing,
  }
}
