/**
 * The file-policy gate in front of every deletion.
 *
 * Marks are durable, but a deletion happens now, under the policy the calling
 * session runs with — the same `sandboxPolicy` service the Host uses to confine
 * its own tools. A mark created in one policy preset must not become a way to
 * remove files another preset forbids, so `temp_files_resolve` re-reads the
 * policy at deletion time instead of trusting that "the user marked it once".
 *
 * The module is split so the whole refusal matrix can be unit-tested without a
 * Host:
 *
 * - {@link policyForSession} only reads the policy (the same read
 *   `dsh-archive-manager` and `dsh-git-manager` perform before a write);
 * - {@link withinAllowedRoots} answers the one question a `workspace-write`
 *   policy asks: is this path inside a writable root?
 * - {@link assessDelete} turns already-known facts (policy, target, session
 *   directory, the `lstat` flags) into one verdict. It never touches disk.
 *
 * An absent policy is *not* "allow". The fallback trusts only the session
 * working directory, and refuses when even that is unknown.
 */

import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

/** Refusal verdict. */
function refuse(code, reason) {
  return { allowed: false, code, reason }
}

/** Accepted verdict. */
function allow() {
  return { allowed: true, code: '', reason: '' }
}

/**
 * The per-session file policy, or `undefined` when this composition does not
 * mount `sandboxPolicy` (or the service is broken).
 *
 * `sandboxPolicy.resolve({ session })` is the Host's single authority: the same
 * call a built-in file tool makes, so a session whose policy was rewritten
 * (for example by `dsh-accept-mode`, which moves `workspaceRoot` into a
 * per-session temporary directory) is judged exactly as the rest of the session
 * is judged.
 *
 * @param {any} ctx
 * @param {any} session
 * @returns {{ mode?: string, workspaceRoot?: string, additionalWritableRoots?: string[] } | undefined}
 */
export function policyForSession(ctx, session) {
  try {
    const service = ctx?.get?.('sandboxPolicy')
    if (service === undefined || service === null || typeof service.resolve !== 'function') return undefined
    const policy = service.resolve({ session })
    if (policy === null || typeof policy !== 'object') return undefined
    return policy
  } catch {
    /* an unavailable policy is handled by the caller, never ignored */
    return undefined
  }
}

/**
 * {@link policyForSession} for a tool call's `exec` context.
 * @param {any} ctx
 * @param {{ agent?: { session?: any } } | undefined} exec
 */
export function policyFor(ctx, exec) {
  return policyForSession(ctx, exec?.agent?.session)
}

/**
 * The physical spelling of a path: symlinks and short Windows names resolved
 * through the nearest existing ancestor. Comparing physical paths means a
 * junction inside the workspace cannot be used to reach outside it.
 * @param {string} target
 * @returns {string}
 */
export function physicalPath(target) {
  let current = path.resolve(target)
  const missing = []
  for (;;) {
    try {
      const real = realpathSync.native(current)
      return missing.length === 0 ? real : path.join(real, ...missing.reverse())
    } catch {
      const parent = path.dirname(current)
      if (parent === current) return path.resolve(target)
      missing.push(path.basename(current))
      current = parent
    }
  }
}

/** Normalize a path for containment comparison. */
function comparable(target) {
  const physical = physicalPath(target)
  return process.platform === 'win32' ? physical.toLowerCase() : physical
}

/** Whether `target` is `root` or lies below it, physically. */
export function isWithin(root, target) {
  if (typeof root !== 'string' || root === '' || typeof target !== 'string' || target === '') return false
  const base = comparable(root)
  const candidate = comparable(target)
  return candidate === base || candidate.startsWith(base.endsWith(path.sep) ? base : `${base}${path.sep}`)
}

/**
 * The roots a `workspace-write` policy may write: its workspace, any extra
 * writable root, and the platform temporary directory (which `sandbox` itself
 * grants in that mode, and where most throwaway files are produced).
 * @param {{ workspaceRoot?: string, additionalWritableRoots?: string[] }} policy
 * @returns {string[]}
 */
export function writableRoots(policy) {
  const roots = []
  if (typeof policy?.workspaceRoot === 'string' && policy.workspaceRoot !== '') roots.push(policy.workspaceRoot)
  for (const root of Array.isArray(policy?.additionalWritableRoots) ? policy.additionalWritableRoots : []) {
    if (typeof root === 'string' && root !== '') roots.push(root)
  }
  roots.push(tmpdir())
  return roots
}

/**
 * Whether a `workspace-write` policy's writable roots contain `target`.
 * Meaningful only for that mode; other modes are decided by {@link assessDelete}.
 * @param {{ workspaceRoot?: string, additionalWritableRoots?: string[] }} policy
 * @param {string} target
 * @returns {boolean}
 */
export function withinAllowedRoots(policy, target) {
  return writableRoots(policy).some(root => isWithin(root, target))
}

/**
 * Decide one deletion.
 *
 * Matrix (first match wins):
 *
 * | facts | verdict |
 * |---|---|
 * | `directory` | `directory` — directories are never auto-deleted |
 * | `symlink` | `symlink` — `unlink` would remove the link, and a future `rm -r` would walk it |
 * | policy missing / mode missing | `policy-unavailable` unless the target is inside `cwd` |
 * | `mode: read-only` | `read-only` |
 * | `mode: workspace-write`, target outside the writable roots | `outside-policy` |
 * | otherwise | allowed |
 *
 * @param {{ policy?: any, target: string, cwd?: string, directory?: boolean, symlink?: boolean }} facts
 * @returns {{ allowed: boolean, code: string, reason: string }}
 */
export function assessDelete(facts) {
  const { policy, target, cwd, directory = false, symlink = false } = facts ?? {}

  if (directory) return refuse('directory', '已经是目录，不再自动删除。')
  if (symlink) {
    return refuse('symlink', '这是一个符号链接；删除会移除链接本身，而它可能指向别处，请自行处理。')
  }

  const mode = typeof policy?.mode === 'string' ? policy.mode : ''
  if (mode === '') {
    // Fail closed: without a policy the only region we can vouch for is the
    // directory this session is actually working in.
    if (typeof cwd !== 'string' || cwd === '') {
      return refuse(
        'policy-unavailable',
        '取不到当前会话的文件策略，也取不到会话工作目录，无法确认这个路径是否允许删除，已拒绝。',
      )
    }
    if (!isWithin(cwd, target)) {
      return refuse(
        'policy-unavailable',
        `取不到当前会话的文件策略，只允许删除会话工作目录「${cwd}」内的文件；目标 ${target} 在工作目录外，已拒绝。`,
      )
    }
    return allow()
  }

  if (mode === 'read-only') {
    return refuse(
      'read-only',
      '当前会话的文件策略是 read-only，删除会改动磁盘，已拒绝。先切换权限预设，或只清除标记（action=keep）。',
    )
  }

  if (mode === 'workspace-write' && !withinAllowedRoots(policy, target)) {
    const root = typeof policy.workspaceRoot === 'string' && policy.workspaceRoot !== ''
      ? policy.workspaceRoot
      : '（未记录）'
    return refuse(
      'outside-policy',
      `当前会话的文件策略是 workspace-write，只允许删除工作区「${root}」和临时目录内的文件；目标 ${target} 在工作区外，已拒绝。把文件放进工作区，或提高权限预设。`,
    )
  }

  // danger-full-access (and any mode this version does not know) restricts nothing.
  return allow()
}
