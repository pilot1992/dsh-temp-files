/**
 * Deletion-policy tests.
 *
 * The destructive half of this plugin used to be `lstat` → `unlink` with no
 * check at all, so a mark was a way around the sandbox. These tests pin down
 * the replacement: the pure decision matrix in `lib/policy.js`, the wiring that
 * reads the calling session's policy, and the registry refusing to touch a file
 * it may not delete (while keeping the mark so nothing is lost).
 */

import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { assessDelete, policyForSession, withinAllowedRoots } from '../lib/policy.js'
import { createRegistry } from '../lib/registry.js'
import { createRoutes } from '../lib/routes.js'
import { createTools } from '../lib/tools.js'

const failures = []
async function test(name, body) {
  try {
    await body()
    console.log(`ok - ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`not ok - ${name}`)
    console.log(error instanceof Error ? error.stack : error)
  }
}

/** Cleanup list: every temporary tree this file creates. */
const roots = []
async function tempRoot(prefix = 'dsh-temp-files-policy-') {
  const root = await mkdtemp(path.join(tmpdir(), prefix))
  roots.push(root)
  return root
}

/**
 * A directory that is outside both the workspace and the platform temporary
 * directory (a sibling of `tmpdir()`), which is how an `outside-policy` target
 * has to look for a `workspace-write` policy.
 */
async function outsideTmpdir() {
  const root = await mkdtemp(path.join(path.dirname(tmpdir()), 'dsh-temp-files-outside-'))
  roots.push(root)
  return root
}

/** Fake `ctx` exposing only `sandboxPolicy`. */
function ctxWithPolicy(resolve) {
  return { get: name => (name === 'sandboxPolicy' ? { resolve } : undefined) }
}

/** Seed a registry file directly, for records `markMany` cannot create (symlinks). */
async function seedRegistry(filePath, records) {
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, `${JSON.stringify({ version: 1, files: records }, null, 2)}\n`, 'utf8')
}

/** One registry record pointing at an existing path. */
function record(id, target, project) {
  return {
    id,
    path: target,
    project,
    note: '',
    source: 'ai',
    sessionId: 'session-a',
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
  }
}

// ---------------------------------------------------------------- pure matrix

await test('workspace-write allows its workspace, extra roots, and the temp directory', async () => {
  // A base outside tmpdir(), so "allowed" cannot be explained by the implicit
  // temporary-directory root.
  const base = await outsideTmpdir()
  const workspace = path.join(base, 'workspace')
  const extra = path.join(base, 'extra')
  const policy = { mode: 'workspace-write', workspaceRoot: workspace, additionalWritableRoots: [extra] }

  assert.equal(withinAllowedRoots(policy, path.join(workspace, 'a.txt')), true)
  assert.equal(withinAllowedRoots(policy, path.join(extra, 'nested', 'b.txt')), true, 'an extra writable root counts')
  assert.equal(withinAllowedRoots(policy, path.join(tmpdir(), 'c.txt')), true)

  // The workspace root itself is writable, a lookalike sibling is not.
  assert.equal(withinAllowedRoots(policy, workspace), true)
  const sibling = `${workspace}-other`
  assert.equal(withinAllowedRoots(policy, path.join(sibling, 'a.txt')), false)

  const verdict = assessDelete({ policy, target: path.join(workspace, 'a.txt') })
  assert.equal(verdict.allowed, true)
})

await test('workspace-write refuses a target outside every writable root', async () => {
  const outside = await outsideTmpdir()
  const target = path.join(outside, 'secret.txt')
  await writeFile(target, 'still here')
  const policy = { mode: 'workspace-write', workspaceRoot: path.join(tmpdir(), 'dsh-ws-fixture') }

  assert.equal(withinAllowedRoots(policy, target), false)
  const verdict = assessDelete({ policy, target })
  assert.equal(verdict.allowed, false)
  assert.equal(verdict.code, 'outside-policy')
  assert.match(verdict.reason, /workspace-write/)
  assert.match(verdict.reason, /工作区外/)
})

await test('read-only refuses a deletion even inside the workspace', async () => {
  const workspace = path.join(tmpdir(), 'dsh-ws-fixture')
  const policy = { mode: 'read-only', workspaceRoot: workspace }
  const verdict = assessDelete({ policy, target: path.join(workspace, 'a.txt') })
  assert.equal(verdict.allowed, false)
  assert.equal(verdict.code, 'read-only')
  assert.match(verdict.reason, /read-only/)
})

await test('danger-full-access restricts nothing', async () => {
  const outside = await outsideTmpdir()
  const verdict = assessDelete({
    policy: { mode: 'danger-full-access', workspaceRoot: path.join(tmpdir(), 'dsh-ws-fixture') },
    target: path.join(outside, 'anywhere.txt'),
  })
  assert.equal(verdict.allowed, true)
})

await test('a missing policy trusts only the session working directory', async () => {
  const cwd = path.join(tmpdir(), 'dsh-cwd-fixture')
  const inside = assessDelete({ target: path.join(cwd, 'scratch.log'), cwd })
  assert.equal(inside.allowed, true, 'a target inside the session directory is the one case a missing policy allows')

  const outsideTarget = path.join(path.dirname(tmpdir()), 'dsh-elsewhere', 'x.log')
  const outside = assessDelete({ target: outsideTarget, cwd })
  assert.equal(outside.allowed, false)
  assert.equal(outside.code, 'policy-unavailable')
  assert.match(outside.reason, /工作目录/)

  const noCwd = assessDelete({ target: path.join(cwd, 'scratch.log') })
  assert.equal(noCwd.allowed, false)
  assert.equal(noCwd.code, 'policy-unavailable')

  // An object without a mode cannot be interpreted: fail closed, do not guess.
  const shapeless = assessDelete({ policy: {}, target: path.join(cwd, 'scratch.log') })
  assert.equal(shapeless.allowed, false)
  assert.equal(shapeless.code, 'policy-unavailable')
})

await test('directories and symbolic links are refused before the policy is consulted', async () => {
  const workspace = path.join(tmpdir(), 'dsh-ws-fixture')
  const permissive = { mode: 'danger-full-access' }
  const plain = assessDelete({ policy: permissive, target: path.join(workspace, 'plain.txt') })
  assert.equal(plain.allowed, true, 'an unrestricted policy allows a plain file')

  const directory = assessDelete({ policy: permissive, target: path.join(workspace, 'folder'), directory: true })
  assert.equal(directory.allowed, false)
  assert.equal(directory.code, 'directory')

  const symlinkVerdict = assessDelete({ policy: permissive, target: path.join(workspace, 'link'), symlink: true })
  assert.equal(symlinkVerdict.allowed, false)
  assert.equal(symlinkVerdict.code, 'symlink')

  // Precedence: the shape of the target wins over the policy, so the reason
  // always names the real reason a user can act on.
  const both = assessDelete({ policy: { mode: 'read-only' }, target: path.join(workspace, 'folder'), directory: true })
  assert.equal(both.code, 'directory')
})

await test('a linked parent cannot smuggle a target out of the workspace', async () => {
  const workspace = await tempRoot('dsh-temp-files-ws-')
  const outside = await outsideTmpdir()
  const link = path.join(workspace, 'gateway')
  let linked = true
  try {
    await symlink(outside, link, 'junction')
  } catch {
    linked = false
  }
  if (!linked) {
    console.log('  (skipped: this platform cannot create a directory link)')
    return
  }
  const policy = { mode: 'workspace-write', workspaceRoot: workspace }
  const throughLink = path.join(link, 'hidden.txt')
  assert.equal(withinAllowedRoots(policy, throughLink), false, 'containment must be physical, not lexical')
  assert.equal(assessDelete({ policy, target: throughLink }).code, 'outside-policy')
})

// ------------------------------------------------------- policy service read

await test('the policy is read from the Host service when it is mounted', async () => {
  const expected = { mode: 'workspace-write', workspaceRoot: path.join(tmpdir(), 'ws') }
  const ctx = ctxWithPolicy(() => expected)
  assert.deepEqual(policyForSession(ctx, { id: 's1' }), expected)

  assert.equal(policyForSession({ get: () => undefined }, { id: 's1' }), undefined)
  assert.equal(policyForSession(ctxWithPolicy(() => undefined), { id: 's1' }), undefined)
  assert.equal(policyForSession(ctxWithPolicy(() => null), { id: 's1' }), undefined)
  assert.equal(policyForSession(ctxWithPolicy(() => { throw new Error('boom') }), { id: 's1' }), undefined)
  assert.equal(policyForSession(undefined, undefined), undefined)
})

// -------------------------------------------------------- registry integration

await test('resolve delete refuses an outside-policy target and keeps its mark', async () => {
  const root = await tempRoot()
  const workspace = path.join(root, 'workspace')
  const outside = await outsideTmpdir()
  await mkdir(workspace, { recursive: true })
  const safe = path.join(workspace, 'scratch.py')
  const guarded = path.join(outside, 'notes.txt')
  await writeFile(safe, 'print(1)\n')
  await writeFile(guarded, 'private')

  const registry = createRegistry({
    filePath: path.join(root, 'state', 'registry.json'),
    policyOf: () => ({ mode: 'workspace-write', workspaceRoot: workspace }),
  })
  await registry.markMany({ paths: [safe, guarded], project: workspace, cwd: workspace, sessionId: 's1', source: 'ai' })
  assert.equal(registry.list().length, 2, 'marking itself never depends on the policy')

  const result = await registry.resolveMany({
    entries: registry.list().map(item => `tf:${item.id}`),
    action: 'delete',
    cwd: workspace,
    session: { id: 's1' },
  })
  assert.equal(result.deleted.length, 1)
  assert.equal(result.deleted[0].path, safe)
  assert.equal(result.failed.length, 1)
  assert.equal(result.failed[0].path, guarded)
  assert.equal(result.failed[0].code, 'outside-policy')
  assert.equal(typeof result.failed[0].reason, 'string')
  assert.ok(result.failed[0].reason.length > 0)

  assert.equal(await readFile(guarded, 'utf8'), 'private', 'the file must still exist')
  assert.equal(registry.list().length, 1, 'the refused mark stays visible')
  assert.equal(registry.list()[0].path, guarded)
})

await test('resolve delete refuses everything under read-only', async () => {
  const root = await tempRoot()
  const target = path.join(root, 'scratch.py')
  await writeFile(target, 'print(1)\n')
  const registry = createRegistry({
    filePath: path.join(root, 'state', 'registry.json'),
    policyOf: () => ({ mode: 'read-only', workspaceRoot: root }),
  })
  await registry.markMany({ paths: [target], project: root, cwd: root, sessionId: 's1', source: 'ai' })

  const result = await registry.resolveMany({ entries: registry.list().map(item => `tf:${item.id}`), action: 'delete', cwd: root })
  assert.equal(result.deleted.length, 0)
  assert.equal(result.failed.length, 1)
  assert.equal(result.failed[0].code, 'read-only')
  assert.equal(await readFile(target, 'utf8'), 'print(1)\n')
  assert.equal(registry.list().length, 1)
})

await test('resolve delete refuses a symbolic link and leaves link and target alone', async () => {
  const root = await tempRoot()
  const real = path.join(root, 'real')
  await mkdir(real, { recursive: true })
  await writeFile(path.join(real, 'payload.txt'), 'payload')
  const link = path.join(root, 'gateway')
  let linked = true
  try {
    await symlink(real, link, 'junction')
  } catch {
    linked = false
  }
  if (!linked) {
    console.log('  (skipped: this platform cannot create a directory link)')
    return
  }

  const registryPath = path.join(root, 'state', 'registry.json')
  await seedRegistry(registryPath, [record('tf-link', link, root)])
  const registry = createRegistry({
    filePath: registryPath,
    policyOf: () => ({ mode: 'danger-full-access' }),
  })
  assert.equal(registry.list().length, 1)

  const result = await registry.resolveMany({ entries: ['tf:tf-link'], action: 'delete', cwd: root })
  assert.equal(result.deleted.length, 0)
  assert.equal(result.failed.length, 1)
  assert.equal(result.failed[0].code, 'symlink')
  assert.ok((await lstat(link)).isSymbolicLink(), 'the link itself must survive')
  assert.equal(await readFile(path.join(real, 'payload.txt'), 'utf8'), 'payload', 'the target must survive')
  assert.equal(registry.list().length, 1)
})

await test('the registry re-reads the policy for the session that is deleting', async () => {
  const root = await tempRoot()
  const target = path.join(root, 'scratch.py')
  const registry = createRegistry({
    filePath: path.join(root, 'state', 'registry.json'),
    policyOf: session => (session?.id === 'readonly' ? { mode: 'read-only' } : { mode: 'danger-full-access' }),
  })
  await writeFile(target, 'one-off')
  await registry.markMany({ paths: [target], project: root, cwd: root, sessionId: 's1', source: 'ai' })

  const refused = await registry.resolveMany({
    entries: registry.list().map(item => `tf:${item.id}`),
    action: 'delete',
    cwd: root,
    session: { id: 'readonly' },
  })
  assert.equal(refused.failed[0]?.code, 'read-only')
  assert.equal(await readFile(target, 'utf8'), 'one-off')

  const allowed = await registry.resolveMany({
    entries: registry.list().map(item => `tf:${item.id}`),
    action: 'delete',
    cwd: root,
    session: { id: 'full' },
  })
  assert.equal(allowed.deleted.length, 1)
  assert.equal(registry.list().length, 0)
  await assert.rejects(readFile(target, 'utf8'))
})

await test('keep never consults the policy', async () => {
  const root = await tempRoot()
  const target = path.join(root, 'scratch.py')
  await writeFile(target, 'x')
  let consulted = 0
  const registry = createRegistry({
    filePath: path.join(root, 'state', 'registry.json'),
    policyOf: () => { consulted += 1; return { mode: 'read-only' } },
  })
  await registry.markMany({ paths: [target], project: root, cwd: root, sessionId: 's1', source: 'ai' })
  const kept = await registry.resolveMany({ entries: registry.list().map(item => `tf:${item.id}`), action: 'keep' })
  assert.equal(kept.kept.length, 1)
  assert.equal(consulted, 0, 'dropping a mark touches no file, so no policy is needed')
  assert.equal(await readFile(target, 'utf8'), 'x')
})

await test('the resolve tool forwards the calling session to the policy', async () => {
  const root = await tempRoot()
  const target = path.join(root, 'scratch.py')
  await writeFile(target, 'one-off')
  const ctx = {
    get: name => (name === 'workingDirectory' ? { get: () => root } : undefined),
    logger: { warn() {} },
  }
  const registry = createRegistry({
    filePath: path.join(root, 'state', 'registry.json'),
    policyOf: session => (session?.id === 'ro' ? { mode: 'read-only' } : { mode: 'danger-full-access' }),
  })
  const tools = new Map(createTools(registry, ctx).map(tool => [tool.name, tool]))
  const exec = { agent: { session: { id: 'ro', header: { id: 'ro', cwd: root } } } }

  await tools.get('temp_files_mark').execute({ paths: [target] }, exec)
  const listed = await tools.get('temp_files_list').execute({}, exec)
  const result = await tools.get('temp_files_resolve').execute(
    { action: 'delete', ids: listed.files.map(row => row.id) },
    exec,
  )
  assert.equal(result.deleted.length, 0)
  assert.equal(result.failed.length, 1)
  assert.equal(result.failed[0].code, 'read-only')
  assert.equal(result.remaining, 1)
  assert.equal(await readFile(target, 'utf8'), 'one-off')
})

// ------------------------------------------------------------------- routes

await test('the panel route refuses a read-only delete but still answers 200', async () => {
  const root = await tempRoot()
  const target = path.join(root, 'scratch.py')
  await writeFile(target, 'x')
  const session = { id: 'session-ro', header: { id: 'session-ro', cwd: root } }
  const ctx = {
    get: name => {
      if (name === 'sandboxPolicy') {
        // Session-aware on purpose: if the route forgot to pass the session id,
        // the fallback would be danger-full-access and the delete would succeed.
        return {
          resolve: ({ session: target }) => (target?.id === session.id
            ? { mode: 'read-only', workspaceRoot: root }
            : { mode: 'danger-full-access' }),
        }
      }
      if (name === 'sessions') return { get: id => (id === session.id ? session : undefined) }
      if (name === 'connection') return { requestRejection: () => undefined }
      return undefined
    },
    logger: { warn() {} },
  }
  const registry = createRegistry({
    filePath: path.join(root, 'state', 'registry.json'),
    // The same wiring index.js uses: the route must supply the session for this
    // to resolve, which is exactly what the test is checking.
    policyOf: s => policyForSession(ctx, s),
  })
  await registry.markMany({ paths: [target], project: root, cwd: root, sessionId: session.id, source: 'ai' })
  const route = createRoutes({ registry, ctx, config: { maxFiles: 500, remind: true } })
    .find(candidate => candidate.path === '/dsh-temp-files/resolve')

  const response = {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(name, value) { this.headers[name] = value },
    end(chunk) { if (chunk !== undefined) this.body += String(chunk); this.done() },
    on() {},
  }
  const finished = new Promise(resolve => { response.done = resolve })
  route.handler({
    method: 'POST',
    url: '/dsh-temp-files/resolve',
    destroy() {},
    on(event, listener) {
      if (event === 'data') setImmediate(() => listener(Buffer.from(JSON.stringify({
        ids: [registry.list()[0].id],
        action: 'delete',
        sessionId: session.id,
      }))))
      if (event === 'end') setImmediate(() => listener())
      return this
    },
  }, response)
  await finished
  const value = JSON.parse(response.body)
  assert.equal(response.statusCode, 200)
  assert.equal(value.deleted.length, 0)
  assert.equal(value.failed.length, 1)
  assert.equal(value.failed[0].code, 'read-only')
  assert.equal(value.remaining, 1)
  assert.equal(await readFile(target, 'utf8'), 'x')
})

for (const root of roots) {
  await rm(root, { recursive: true, force: true }).catch(() => {})
}

if (failures.length > 0) {
  console.error(`\n${failures.length} policy test(s) failed`)
  process.exitCode = 1
} else {
  console.log('\nall policy tests passed')
}
