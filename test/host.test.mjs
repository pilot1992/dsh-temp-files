/**
 * Host-half tests: the registry, the three tools, the end-of-turn reminder, and
 * the browser routes.
 *
 * These run against real files in a temporary directory; nothing here touches
 * the profile or the user's DSH_HOME.
 */

import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createRegistry, defaultRegistryPath, displayPath, pathKey } from '../lib/registry.js'
import { createTools } from '../lib/tools.js'
import { createReminder, renderReminder } from '../lib/reminder.js'
import { createRoutes } from '../lib/routes.js'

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

/** Fresh working tree: one project directory with a few files. */
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-temp-files-'))
  const project = path.join(root, 'demo project')
  const other = path.join(root, 'other project')
  await mkdir(project, { recursive: true })
  await mkdir(other, { recursive: true })
  await writeFile(path.join(project, 'scratch.py'), 'print(1)\n')
  await writeFile(path.join(project, 'shot.png'), 'png')
  await writeFile(path.join(project, 'keep.txt'), 'keep')
  await writeFile(path.join(other, 'tmp.log'), 'log')
  await mkdir(path.join(project, 'sub'), { recursive: true })
  const registryPath = path.join(root, 'state', 'registry.json')
  return { root, project, other, registryPath, registry: createRegistry({ filePath: registryPath }) }
}

/** Fake ctx carrying only the services a caller reads. */
function fakeCtx(services = {}) {
  return {
    get: name => services[name],
    logger: { warn() {} },
    services,
  }
}

/** Fake live session. */
function fakeSession(id, cwd) {
  return { id, header: { id, cwd } }
}

/** Fake live agent with a followup sink. */
function fakeAgent({ id = 'session-a', cwd = 'C:\\work\\demo', nextTurn = [] } = {}) {
  const delivered = []
  const agent = {
    id,
    session: fakeSession(id, cwd),
    inbox: { nextTurn },
    followup(message) { delivered.push(message) },
    delivered,
  }
  return agent
}

/** Minimal panic-free HTTP response that settles when it ends. */
function fakeResponse() {
  const response = {
    statusCode: 200,
    headers: {},
    body: '',
    ended: false,
    setHeader(name, value) { this.headers[name] = value },
    end(chunk) {
      if (chunk !== undefined) this.body += String(chunk)
      this.ended = true
      this.resolveDone()
    },
    on() {},
  }
  response.done = new Promise((resolve) => { response.resolveDone = resolve })
  return response
}

/** One in-memory HTTP request; POST bodies stream on the next tick. */
function fakeRequest({ method = 'GET', url = '/', body } = {}) {
  const listeners = new Map()
  const request = {
    method,
    url,
    destroy() {},
    on(event, listener) {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return request
    },
  }
  if (body !== undefined) {
    setImmediate(() => {
      for (const listener of listeners.get('data') ?? []) listener(Buffer.from(JSON.stringify(body)))
      for (const listener of listeners.get('end') ?? []) listener()
    })
  }
  return request
}

/** Call one route handler and wait for its response to end. */
async function callRoute(route, request) {
  const response = fakeResponse()
  route.handler(request, response)
  await response.done
  return {
    status: response.statusCode,
    headers: response.headers,
    value: response.body === '' ? null : JSON.parse(response.body),
  }
}

const fixtureRoots = []
async function withFixture(body) {
  const value = await fixture()
  fixtureRoots.push(value.root)
  try {
    return await body(value)
  } finally {
    await rm(value.root, { recursive: true, force: true })
  }
}

await test('default registry path lives under DSH_HOME', async () => {
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = path.join(tmpdir(), 'dsh-home-fixture')
  try {
    assert.equal(defaultRegistryPath(), path.join(process.env.DSH_HOME, 'temp-files', 'registry.json'))
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
})

await test('mark records existing files, refreshes duplicates, and skips the rest', async () => {
  await withFixture(async ({ project, registry }) => {
    const first = await registry.markMany({
      paths: ['scratch.py', path.join(project, 'shot.png')],
      note: 'one-off debug output',
      project,
      cwd: project,
      sessionId: 'session-a',
      source: 'ai',
    })
    assert.equal(first.marked.length, 2)
    assert.equal(first.skipped.length, 0)
    assert.equal(registry.list().length, 2)
    assert.equal(first.marked[0].path, path.join(project, 'scratch.py'))

    const again = await registry.markMany({
      paths: [path.join(project, 'scratch.py')],
      note: 'still one-off',
      project,
      cwd: project,
      sessionId: 'session-a',
      source: 'user',
    })
    assert.equal(again.marked.length, 1)
    assert.equal(again.marked[0].updated, true)
    assert.equal(registry.list().length, 2)
    const refreshed = registry.list().find(record => record.path === path.join(project, 'scratch.py'))
    assert.equal(refreshed.note, 'still one-off')
    assert.equal(refreshed.source, 'user')

    const skipped = await registry.markMany({
      paths: ['missing.txt', 'sub'],
      project,
      cwd: project,
      sessionId: 'session-a',
      source: 'ai',
    })
    assert.equal(skipped.marked.length, 0)
    assert.equal(skipped.skipped.length, 2)
    assert.equal(skipped.skipped[0].code, 'missing')
    assert.match(skipped.skipped[0].reason, /不存在/)
    assert.equal(skipped.skipped[1].code, 'directory')
    assert.match(skipped.skipped[1].reason, /目录/)
    assert.equal(registry.list().length, 2)
  })
})

await test('marks survive reopening the registry and stay grouped by project', async () => {
  await withFixture(async ({ project, other, registry, registryPath }) => {
    await registry.markMany({ paths: ['scratch.py'], project, cwd: project, sessionId: 's1', source: 'ai' })
    await registry.markMany({ paths: ['tmp.log'], project: other, cwd: other, sessionId: 's2', source: 'user' })
    const reopened = createRegistry({ filePath: registryPath })
    assert.equal(reopened.list().length, 2)
    const snapshot = await reopened.snapshot()
    assert.equal(snapshot.totals.files, 2)
    assert.equal(snapshot.totals.projects, 2)
    const demo = snapshot.projects.find(group => group.project === project)
    assert.equal(demo.name, 'demo project')
    assert.equal(demo.files[0].display, 'scratch.py')
    assert.equal(snapshot.files.find(row => row.project === other).display, 'tmp.log')

    const dump = JSON.parse(await readFile(registryPath, 'utf8'))
    assert.equal(dump.version, 1)
    assert.equal(dump.files.length, 2)
  })
})

await test('a corrupt registry is quarantined instead of trusted', async () => {  await withFixture(async ({ registryPath }) => {
    await mkdir(path.dirname(registryPath), { recursive: true })
    await writeFile(registryPath, '{not json')
    const warnings = []
    const registry = createRegistry({
      filePath: registryPath,
      logger: { warn: message => warnings.push(message) },
    })
    assert.equal(registry.list().length, 0)
    assert.equal(warnings.length, 1)
    const directory = path.dirname(registryPath)
    const files = await import('node:fs/promises').then(fs => fs.readdir(directory))
    assert.ok(files.some(name => name.includes('.corrupt-')), `quarantined copy expected, got ${files.join(',')}`)
  })
})

await test('resolve keep drops marks, resolve delete removes files only when asked', async () => {
  await withFixture(async ({ project, registry }) => {
    await registry.markMany({
      paths: ['scratch.py', 'shot.png'],
      project,
      cwd: project,
      sessionId: 's1',
      source: 'ai',
    })
    const ids = registry.list().map(record => record.id)
    const kept = await registry.resolveMany({ entries: [`tf:${ids[0]}`], action: 'keep' })
    assert.equal(kept.kept.length, 1)
    assert.equal(registry.list().length, 1)
    assert.equal(await readFile(path.join(project, 'scratch.py'), 'utf8'), 'print(1)\n')

    const deleted = await registry.resolveMany({ entries: [`tf:${ids[1]}`], action: 'delete', cwd: project })
    assert.equal(deleted.deleted.length, 1)
    assert.equal(registry.list().length, 0)
    await assert.rejects(readFile(path.join(project, 'shot.png'), 'utf8'))

    // A mark whose file vanished clears itself instead of failing forever.
    await registry.markMany({ paths: ['keep.txt'], project, cwd: project, sessionId: 's1', source: 'ai' })
    await rm(path.join(project, 'keep.txt'))
    const gone = await registry.resolveMany({ entries: registry.list().map(record => `tf:${record.id}`), action: 'delete', cwd: project })
    assert.equal(gone.missing.length, 1)
    assert.equal(registry.list().length, 0)
  })
})

await test('a failed durable write rolls memory back instead of diverging', async () => {
  await withFixture(async ({ project, root }) => {
    // A file where the registry's parent directory should be makes mkdir fail.
    const blocker = path.join(root, 'blocker')
    await writeFile(blocker, 'x')
    const registry = createRegistry({ filePath: path.join(blocker, 'registry.json') })
    await assert.rejects(
      () => registry.markMany({ paths: ['scratch.py'], project, cwd: project, sessionId: 's1', source: 'ai' }),
      /ENOTDIR|not a directory|EEXIST|EPERM|ENOENT/i,
    )
    assert.equal(registry.list().length, 0, 'memory must not keep a mark the disk never got')
  })
})

await test('path helpers compare case-insensitively on Windows', async () => {
  const project = 'C:\\Work\\Demo'
  assert.equal(displayPath('C:\\Work\\Demo\\src\\a.ts', project), 'src/a.ts')
  assert.equal(displayPath('C:\\Other\\b.ts', project), 'C:\\Other\\b.ts')
  assert.equal(pathKey('C:\\X'), process.platform === 'win32' ? 'c:\\x' : 'C:\\X')
})

await test('the tools mark, list, and resolve for one session', async () => {
  await withFixture(async ({ project, registry }) => {
    const ctx = fakeCtx({ workingDirectory: { get: () => project } })
    const tools = new Map(createTools(registry, ctx).map(tool => [tool.name, tool]))
    const agent = fakeAgent({ id: 'session-tools', cwd: project })
    const exec = { agent }

    const marked = await tools.get('temp_files_mark').execute({
      paths: ['scratch.py', 'nope.txt'],
      note: 'debug throwaway',
    }, exec)
    assert.equal(marked.marked.length, 1)
    assert.equal(marked.skipped.length, 1)
    assert.equal(marked.project, project)

    const listed = await tools.get('temp_files_list').execute({}, exec)
    assert.equal(listed.files.length, 1)
    assert.equal(listed.scopedTo, project)
    assert.equal(listed.files[0].display, 'scratch.py')
    const rendered = tools.get('temp_files_list').output.render({}, listed)
    assert.match(rendered[0].text, /scratch\.py/)

    // No selection is refused: deleting everything by accident must be explicit.
    await assert.rejects(
      async () => await tools.get('temp_files_resolve').execute({ action: 'delete' }, exec),
      /ids 或 paths/,
    )

    const kept = await tools.get('temp_files_resolve').execute(
      { action: 'keep', ids: listed.files.map(row => row.id) },
      exec,
    )
    assert.equal(kept.kept.length, 1)
    assert.equal(kept.remaining, 0)
    assert.equal(await readFile(path.join(project, 'scratch.py'), 'utf8'), 'print(1)\n')

    // Re-mark and delete through the tool, which is the only irreversible path.
    await tools.get('temp_files_mark').execute({ paths: [path.join(project, 'shot.png')] }, exec)
    const again = await tools.get('temp_files_list').execute({}, exec)
    const deleted = await tools.get('temp_files_resolve').execute(
      { action: 'delete', ids: again.files.map(row => row.id) },
      exec,
    )
    assert.equal(deleted.deleted.length, 1)
    await assert.rejects(readFile(path.join(project, 'shot.png'), 'utf8'))
  })
})

await test('the end-of-turn reminder fires once per mark set and skips queued input', async () => {
  await withFixture(async ({ project, registry }) => {
    const agent = fakeAgent({ id: 'session-remind', cwd: project })
    const ctx = fakeCtx({
      agents: { get: id => (id === agent.id ? agent : undefined) },
    })
    const reminder = createReminder({ registry, config: { remind: true }, ctx, logger: { warn() {} } })
    await registry.markMany({ paths: ['scratch.py'], project, cwd: project, sessionId: agent.id, source: 'ai' })

    reminder.onTurnStopping({ agent })
    assert.equal(agent.delivered.length, 1)
    const message = agent.delivered[0]
    assert.equal(message.role, 'user')
    assert.equal(message.source.kind, 'temp-files')
    assert.equal(message.source.form, 'notice')
    assert.equal(typeof message.source.summary, 'string')
    assert.ok(message.source.summary.length > 0 && message.source.summary.length <= 120)
    assert.match(message.content[0].text, /临时文件/)
    assert.match(message.content[0].text, /scratch\.py/)
    assert.match(message.content[0].text, /temp_files_resolve/)

    // Same set again: silence.
    reminder.onTurnStopping({ agent })
    assert.equal(agent.delivered.length, 1)

    // A new mark is a new set, so it reminds again.
    await registry.markMany({ paths: ['shot.png'], project, cwd: project, sessionId: agent.id, source: 'ai' })
    reminder.onTurnStopping({ agent })
    assert.equal(agent.delivered.length, 2)

    // Queued user input wins: the reminder waits for a later quiet turn.
    const queued = fakeAgent({ id: 'session-remind', cwd: project, nextTurn: [{ id: 'u1' }] })
    await registry.markMany({ paths: ['keep.txt'], project, cwd: project, sessionId: queued.id, source: 'ai' })
    reminder.onTurnStopping({ agent: queued })
    assert.equal(queued.delivered.length, 0)
  })
})

await test('the reminder never fires for another session, a delegated agent, or disabled config', async () => {
  await withFixture(async ({ project, registry }) => {
    const agent = fakeAgent({ id: 'session-x', cwd: project })
    const ctx = fakeCtx({ agents: { get: () => undefined } })
    const reminder = createReminder({ registry, config: { remind: true }, ctx, logger: { warn() {} } })
    await registry.markMany({ paths: ['scratch.py'], project, cwd: project, sessionId: agent.id, source: 'ai' })
    reminder.onTurnStopping({ agent })
    assert.equal(agent.delivered.length, 0)

    const live = fakeAgent({ id: 'session-y', cwd: project })
    const delegatedCtx = fakeCtx({
      agents: { get: id => (id === live.id ? live : undefined) },
      subagents: { rootOf: () => ({ id: 'root' }) },
    })
    const delegatedReminder = createReminder({ registry, config: { remind: true }, ctx: delegatedCtx, logger: { warn() {} } })
    await registry.markMany({ paths: ['scratch.py'], project, cwd: project, sessionId: live.id, source: 'ai' })
    delegatedReminder.onTurnStopping({ agent: live })
    assert.equal(live.delivered.length, 0)

    const quiet = fakeAgent({ id: 'session-z', cwd: project })
    const quietCtx = fakeCtx({ agents: { get: id => (id === quiet.id ? quiet : undefined) } })
    const quietReminder = createReminder({ registry, config: { remind: false }, ctx: quietCtx, logger: { warn() {} } })
    await registry.markMany({ paths: ['scratch.py'], project, cwd: project, sessionId: quiet.id, source: 'ai' })
    quietReminder.onTurnStopping({ agent: quiet })
    assert.equal(quiet.delivered.length, 0)
  })
})

await test('reminder text caps the listed paths and names the resolver tool', async () => {
  const records = Array.from({ length: 15 }, (_, index) => ({ path: `C:\\tmp\\f${index}.bin`, note: '' }))
  const text = renderReminder(records)
  assert.match(text, /15 个/)
  assert.match(text, /另外 3 个/)
  assert.match(text, /temp_files_resolve/)
  assert.match(text, /ids 或路径/)
})

await test('reminder text separates AI marks from manual ones', async () => {
  const text = renderReminder([
    { path: 'C:\\tmp\\a.bin', note: '', source: 'ai' },
    { path: 'C:\\tmp\\b.bin', note: '', source: 'user' },
  ])
  assert.match(text, /AI 标记 1 个/)
  assert.match(text, /手动标记 1 个/)
  const manualOnly = renderReminder([{ path: 'C:\\tmp\\b.bin', note: '', source: 'user' }])
  assert.match(manualOnly, /本会话手动标记了 1 个临时文件/)
})

await test('routes serve state, mark, and resolve over the shared registry', async () => {
  await withFixture(async ({ project, registry }) => {
    const ctx = fakeCtx({
      sessions: { get: id => (id === 'session-r' ? fakeSession('session-r', project) : undefined) },
      connection: { requestRejection: () => undefined },
    })
    const routes = new Map(createRoutes({ registry, ctx, config: { maxFiles: 500, remind: true } })
      .map(route => [route.path, route]))

    const empty = await callRoute(routes.get('/dsh-temp-files/state'), fakeRequest({ url: '/dsh-temp-files/state?sessionId=session-r' }))
    assert.equal(empty.status, 200)
    assert.equal(empty.value.ok, true)
    assert.equal(empty.value.currentProject.path, project)
    assert.equal(empty.value.totals.files, 0)

    const marked = await callRoute(routes.get('/dsh-temp-files/mark'), fakeRequest({
      method: 'POST',
      url: '/dsh-temp-files/mark',
      body: { path: 'scratch.py', note: 'manual scratch', sessionId: 'session-r' },
    }))
    assert.equal(marked.status, 200)
    assert.equal(marked.value.ok, true)
    assert.equal(marked.value.marked.length, 1)

    const missing = await callRoute(routes.get('/dsh-temp-files/mark'), fakeRequest({
      method: 'POST',
      url: '/dsh-temp-files/mark',
      body: { path: 'nope.bin', sessionId: 'session-r' },
    }))
    assert.equal(missing.status, 422)
    assert.equal(missing.value.code, 'missing')

    const state = await callRoute(routes.get('/dsh-temp-files/state'), fakeRequest({ url: '/dsh-temp-files/state?sessionId=session-r' }))
    assert.equal(state.value.totals.files, 1)
    assert.equal(state.value.projects[0].files[0].source, 'user')
    assert.equal(state.value.environment.storePath, registry.filePath)

    const noSelection = await callRoute(routes.get('/dsh-temp-files/resolve'), fakeRequest({
      method: 'POST',
      url: '/dsh-temp-files/resolve',
      body: { ids: [], action: 'delete' },
    }))
    assert.equal(noSelection.status, 400)
    assert.equal(noSelection.value.code, 'no-ids')

    const ids = state.value.files.map(row => row.id)
    const resolved = await callRoute(routes.get('/dsh-temp-files/resolve'), fakeRequest({
      method: 'POST',
      url: '/dsh-temp-files/resolve',
      body: { ids, action: 'delete', sessionId: 'session-r' },
    }))
    assert.equal(resolved.status, 200)
    assert.equal(resolved.value.deleted.length, 1)
    assert.equal(resolved.value.remaining, 0)
    await assert.rejects(readFile(path.join(project, 'scratch.py'), 'utf8'))
  })
})

await test('routes refuse a request the connection rejects', async () => {
  await withFixture(async ({ registry }) => {
    const ctx = fakeCtx({ connection: { requestRejection: () => 403 } })
    const routes = new Map(createRoutes({ registry, ctx, config: { maxFiles: 500, remind: true } })
      .map(route => [route.path, route]))
    const rejected = await callRoute(routes.get('/dsh-temp-files/state'), fakeRequest({ url: '/dsh-temp-files/state' }))
    assert.equal(rejected.status, 403)
  })
})

for (const root of fixtureRoots) {
  await rm(root, { recursive: true, force: true }).catch(() => {})
}

if (failures.length > 0) {
  console.error(`\n${failures.length} host test(s) failed`)
  process.exitCode = 1
} else {
  console.log('\nall host tests passed')
}
