/**
 * Browser-half render test without a browser.
 *
 * `client.js` is a plain-JavaScript module body: it registers a factory with
 * `window.__ModuleLoader__` and receives React (and react-dom) through the
 * factory's `require`. This file feeds that factory minimal React/react-dom
 * shims, drives `apply()` against a fake client context, and renders the two
 * surfaces — the composer popover and the global page — from seeded display
 * cache frames.
 *
 * It cannot prove pixels, but it proves both slots register, the popover is
 * portaled with a pinned head and a scrolling group area, the scope switch and
 * per-project collapse work, the global page lists everything and can mark by
 * hand, and the destructive action still needs a second click.
 */

import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

/** Fixture project directories: neither points at a real checkout. */
const DEMO_PROJECT = join(tmpdir(), 'dsh-temp-files-demo')
const OTHER_PROJECT = join(tmpdir(), 'dsh-temp-files-other')
const WORK_PROJECT = join(tmpdir(), 'dsh-temp-files-work')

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

/** Minimal React shim: element objects plus array-based hooks. */
function createReact(initial = {}) {
  let hooks = []
  let cursor = 0
  const reset = () => { cursor = 0 }
  const React = {
    createElement(type, props, ...children) {
      const merged = props === null || props === undefined ? {} : { ...props }
      merged.children = children.length <= 1 ? children[0] : children
      return { type, props: merged }
    },
    useState(value) {
      const index = cursor++
      if (!(index in hooks)) hooks[index] = index in initial ? initial[index] : (typeof value === 'function' ? value() : value)
      return [hooks[index], next => { hooks[index] = typeof next === 'function' ? next(hooks[index]) : next }]
    },
    useCallback(callback) {
      // Not memoized: identity is irrelevant for one render cycle.
      return callback
    },
    useRef(value) {
      const index = cursor++
      if (!(index in hooks)) hooks[index] = index in initial ? initial[index] : { current: value }
      return hooks[index]
    },
    useEffect() {
      // Effects are skipped: the rendered tree is the subject here.
    },
  }
  return { React, reset }
}

/** Collect every string in a rendered tree, portals included. */
function strings(node, out = []) {
  if (node === null || node === undefined || node === false) return out
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node))
    return out
  }
  if (Array.isArray(node)) {
    for (const child of node) strings(child, out)
    return out
  }
  if (typeof node === 'object' && node.props !== undefined) strings(node.props.children, out)
  return out
}

/** Depth-first search for the first element matching a predicate. */
function find(node, predicate) {
  if (node === null || node === undefined || typeof node !== 'object') return undefined
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = find(child, predicate)
      if (hit !== undefined) return hit
    }
    return undefined
  }
  if (predicate(node)) return node
  return find(node.props?.children, predicate)
}

/** Every element matching a predicate. */
function findAll(node, predicate, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, out)
    return out
  }
  if (predicate(node)) out.push(node)
  findAll(node.props?.children, predicate, out)
  return out
}

/** A button whose visible text equals `label`. */
function buttonWithText(node, label) {
  return find(node, element => element.type === 'button' && strings(element.props?.children).join('').trim() === label)
}

/** An input addressed by its accessible name. */
function inputWithLabel(node, label) {
  return find(node, element => element.type === 'input' && element.props?.['aria-label'] === label)
}

// Load the browser half: module scope needs `window.__ModuleLoader__`.
const captured = { definition: null }
globalThis.window = {
  __ModuleLoader__: {
    load(definition) { captured.definition = definition },
  },
}
// Both surfaces portal to `document.body`; remember which container was used.
const PORTAL_CONTAINER = { id: 'document.body' }
globalThis.document = {
  body: PORTAL_CONTAINER,
  addEventListener() {},
  removeEventListener() {},
}
await import(pathToFileURL(join(process.cwd(), 'client.js')).href)
assert.notEqual(captured.definition, null, 'client.js must register a module loader factory')

/** Minimal react-dom shim: createPortal keeps the child findable in the tree. */
function createReactDOM() {
  return {
    createPortal(child, container) {
      return { type: 'portal', props: { children: child }, container }
    },
  }
}

/** Mount the browser plugin with a fake context; return its registrations. */
function mount(options = {}) {
  const { React, reset } = createReact(options.initial)
  const ReactDOM = createReactDOM()
  const registrations = []
  const panelCalls = []
  const layout = { selectPanel: id => { panelCalls.push(id) } }
  const locale = {
    register: () => () => {},
    bind: () => key => (options.translator === undefined ? key : options.translator(key)),
  }
  const ctx = {
    get: name => {
      if (name === 'locale') return locale
      if (name === 'layout') return layout
      return undefined
    },
    effect(callback) { callback(); return () => {} },
    slots: {
      inject: (_name, callback) => { callback(); return () => {} },
      register: (registration, component) => { registrations.push({ registration, component }); return () => {} },
    },
  }
  const plugin = captured.definition.factory(name => {
    if (name === 'react') return React
    if (name === 'react-dom') return ReactDOM
    throw new Error(`unexpected require(${name})`)
  })
  assert.deepEqual(plugin.inject, ['slots', 'locale'])
  plugin.apply(ctx)
  const of = slotName => registrations.filter(entry => entry.registration.name === slotName)
  return {
    plugin,
    reset,
    registrations,
    panelCalls,
    dock: of('conversation.composer.dock')[0]?.component,
    page: of('main')[0]?.component,
    icon: of('sidebar.panellist')[0]?.component,
  }
}

/** Slot props the composer dock passes to an entry. */
function dockProps(overrides = {}) {
  return { sessionId: 'session-a', defaultOpen: true, ...overrides }
}

/** One state frame shaped exactly like the Host route's response. */
function frame(overrides = {}) {
  const project = DEMO_PROJECT
  const files = overrides.files ?? [
    {
      id: 'tf-1', path: join(project, 'scratch.py'), display: 'scratch.py', project, projectName: 'demo',
      note: 'one-off debug script', source: 'ai', sessionId: 'session-a',
      createdAt: 1700000000000, updatedAt: 1700000120000, exists: true, directory: false,
    },
    {
      id: 'tf-2', path: join(project, 'out', 'step1.png'), display: 'out/step1.png', project, projectName: 'demo',
      note: 'intermediate render', source: 'user', sessionId: 'session-a',
      createdAt: 1700000000000, updatedAt: 1700000240000, exists: false, directory: false,
    },
    {
      id: 'tf-3', path: join(OTHER_PROJECT, 'cache.bin'), display: join(OTHER_PROJECT, 'cache.bin'), project: OTHER_PROJECT, projectName: 'dsh-temp-files-other',
      note: '', source: 'ai', sessionId: 'session-b',
      createdAt: 1700000000000, updatedAt: 1700000300000, exists: true, directory: false,
    },
  ]
  const projects = []
  for (const file of files) {
    const group = projects.find(candidate => candidate.project === file.project)
    if (group === undefined) projects.push({ project: file.project, name: file.projectName, files: [file] })
    else group.files.push(file)
  }
  return {
    ok: true,
    environment: { storePath: '<DSH_HOME>/temp-files/registry.json', maxFiles: 500, remind: true },
    currentProject: { path: project, name: 'demo', active: true },
    files,
    projects,
    totals: { files: files.length, projects: projects.length },
    ...overrides.frame,
  }
}

/** Render the popover or the page from a seeded frame. */
function renderSurface(surface, seededFrame, options = {}) {
  const view = mount(options)
  view.plugin.__cache.set(surface === 'page' ? '' : 'session-a', seededFrame)
  const tree = surface === 'page' ? view.page() : view.dock(dockProps(options.props))
  return { view, tree }
}

/** Re-render after a handler mutated hook state. */
function rerender(view, surface, options = {}) {
  view.reset()
  return surface === 'page' ? view.page() : view.dock(dockProps(options.props))
}

/** Stub fetch with a queue of JSON answers; returns the recorded calls. */
function stubFetch(answers) {
  const calls = []
  const previous = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init, body: init.body === undefined ? undefined : JSON.parse(init.body) })
    const next = answers.length > 1 ? answers.shift() : answers[0]
    return { ok: next?.ok !== false, status: next?.status ?? 200, json: async () => next?.value ?? { ok: true } }
  }
  return {
    calls,
    restore() { globalThis.fetch = previous },
  }
}

/** Route answers: state reads after a mutation, then a success payload for it. */
function answersFor(mutation) {
  return [
    { value: mutation },
    { value: frame() },
  ]
}

await test('both surfaces register: composer popover, sidebar entry, global page', async () => {
  const view = mount()
  const names = view.registrations.map(entry => entry.registration.name).sort()
  assert.deepEqual(names, ['conversation.composer.dock', 'main', 'sidebar.panellist'])

  const dock = view.registrations.find(entry => entry.registration.name === 'conversation.composer.dock').registration
  assert.equal(dock.id, 'temp-files')
  assert.equal(dock.order, 20)
  assert.equal(typeof dock.label, 'function')
  assert.equal(dock.label(), 'Temp files')

  const panel = view.registrations.find(entry => entry.registration.name === 'sidebar.panellist').registration
  assert.equal(panel.id, 'temp-files')
  assert.equal(panel.order, 10)

  const page = view.registrations.find(entry => entry.registration.name === 'main').registration
  assert.equal(page.key, 'temp-files')
  assert.equal(typeof view.icon, 'function')
})

await test('collapsed popover is one native-style pill with the pending count', async () => {
  const { view, tree } = renderSurface('dock', frame(), { props: { defaultOpen: false } })
  const text = strings(tree).join('\n')
  assert.ok(text.includes('Temp files'), `trigger label missing:\n${text}`)
  const root = find(tree, element => element.props?.className === 'dtf-root')
  assert.equal(typeof root.props.style?.anchorName, 'string', 'entry must be a CSS anchor')
  assert.match(root.props.style.anchorName, /^--dtf-anchor-\d+$/)
  const trigger = find(tree, element => element.type === 'button')
  assert.equal(trigger.props.className, 'dtf-trigger')
  assert.equal(trigger.props['aria-expanded'], 'false')
  assert.equal(trigger.props['aria-haspopup'], 'dialog')
  assert.equal(find(tree, element => element.type === 'portal'), undefined, 'no popover while collapsed')
  assert.equal(strings(find(tree, element => element.props?.className === 'dtf-count')).join(''), '· 3')
  assert.ok(view.panelCalls.length === 0)
})

await test('open popover portals out, pins its head and scrolls only the groups', async () => {
  const { tree } = renderSurface('dock', frame())
  const portal = find(tree, element => element.type === 'portal')
  assert.ok(portal !== undefined, 'open popover must portal out of the composer')
  assert.equal(portal.container, PORTAL_CONTAINER, 'portal target is document.body')

  const panel = find(tree, element => element.type === 'section')
  assert.equal(panel.props['aria-label'], 'Temporary files')
  const children = Array.isArray(panel.props.children) ? panel.props.children : [panel.props.children]
  assert.deepEqual(children.map(child => child.props?.className), ['dtf-pin', 'dtf-scroll', 'dtf-foot'])

  const pin = children[0]
  const pinText = strings(pin).join('\n')
  assert.ok(pinText.includes('Temporary files'), 'title must be pinned')
  assert.ok(pinText.includes('Mark by hand'), 'manual marking must be pinned')
  assert.ok(pinText.includes('This project') && pinText.includes('All projects'), 'scope switch must be pinned')
  const scroll = children[1]
  assert.equal(findAll(scroll, element => element.props?.className === 'dtf-group').length, 1, 'default scope is the open project')
  assert.ok(strings(scroll).join('\n').includes('scratch.py'))
  assert.ok(strings(children[2]).join('\n').includes('Open the full page'), 'footer link missing')
})

await test('the scope switch filters between the open project and every project', async () => {
  const { view, tree } = renderSurface('dock', frame())
  const summary = tree => strings(find(tree, element => element.props?.className === 'dtf-head-text')).join('\n')
  assert.ok(summary(tree).includes('2 files · 1 project'), `default scope should be the open project:\n${summary(tree)}`)

  const allButton = findAll(tree, element => element.props?.className === 'dtf-scope-btn')[1]
  assert.equal(allButton.props['aria-pressed'], 'false')
  allButton.props.onClick()
  const wide = rerender(view, 'dock')
  assert.ok(summary(wide).includes('3 files · 2 projects'), `all-projects scope missing:\n${summary(wide)}`)
  assert.equal(findAll(wide, element => element.props?.className === 'dtf-group').length, 2)
  assert.equal(findAll(wide, element => element.type === 'li').length, 3)
})

await test('every project group collapses and expands on its own', async () => {
  const { view, tree } = renderSurface('dock', frame())
  const header = find(tree, element => element.props?.className === 'dtf-group-head')
  assert.equal(header.props['aria-expanded'], 'true')
  assert.ok(header.props.title.includes(DEMO_PROJECT), 'group header names its project')
  header.props.onClick()
  const collapsed = rerender(view, 'dock')
  const afterHeader = find(collapsed, element => element.props?.className === 'dtf-group-head')
  assert.equal(afterHeader.props['aria-expanded'], 'false')
  assert.equal(findAll(collapsed, element => element.type === 'li').length, 0, 'collapsed group renders no rows')
  afterHeader.props.onClick()
  const expanded = rerender(view, 'dock')
  assert.equal(findAll(expanded, element => element.type === 'li').length, 2)
})

await test('the popover opens the global page through the layout service', async () => {
  const { view, tree } = renderSurface('dock', frame())
  const link = buttonWithText(tree, 'Open the full page')
  assert.ok(link !== undefined, 'footer link missing')
  link.props.onClick()
  assert.deepEqual(view.panelCalls, ['temp-files'])
})

await test('the popover marks a path by hand into the open project', async () => {
  const stub = stubFetch(answersFor({ ok: true, marked: [{ id: 'new', path: join(DEMO_PROJECT, 'logs', 'x.log') }], skipped: [] }))
  try {
    const { view, tree } = renderSurface('dock', frame())
    const pathInput = inputWithLabel(tree, 'File path, absolute or relative to this project')
    pathInput.props.onChange({ target: { value: 'logs/x.log' } })
    const typed = rerender(view, 'dock')
    buttonWithText(typed, 'Mark').props.onClick()
    await new Promise(resolve => setTimeout(resolve, 20))
    const post = stub.calls.find(call => call.url.includes('/mark'))
    assert.ok(post !== undefined, 'mark POST missing')
    assert.deepEqual(post.body, { path: 'logs/x.log', note: '', sessionId: 'session-a' })
  } finally {
    stub.restore()
  }
})

await test('the popover references a path and confirms a delete in the row', async () => {
  const inserted = []
  const inputActions = {
    captureInsertion: () => ({ start: 2, end: 2, draftRev: 5 }),
    insertText: (value, span) => { inserted.push({ value, span }); return true },
  }
  const { view, tree } = renderSurface('dock', frame(), { props: { inputActions } })
  buttonWithText(tree, 'Reference').props.onClick()
  const afterReference = rerender(view, 'dock', { props: { inputActions } })
  assert.deepEqual(inserted, [{ value: `${join(DEMO_PROJECT, 'scratch.py')} `, span: { start: 2, end: 2, draftRev: 5 } }])
  assert.ok(strings(afterReference).join('\n').includes('Path inserted into the composer.'))

  buttonWithText(afterReference, 'Delete').props.onClick()
  const asking = rerender(view, 'dock', { props: { inputActions } })
  const askingText = strings(asking).join('\n')
  assert.ok(askingText.includes('Confirm delete'), 'second-click confirmation missing')
  assert.ok(askingText.includes('Deletes the file from disk. This cannot be undone.'), 'delete warning missing')
  assert.ok(!askingText.includes('Delete the file'), 'no second notice area needed')
})

await test('a confirmed delete carries the session so the Host can apply its policy', async () => {
  const stub = stubFetch(answersFor({
    ok: true,
    deleted: [{ id: 'tf-1', path: join(DEMO_PROJECT, 'scratch.py') }],
    kept: [],
    missing: [],
    failed: [],
    remaining: 2,
  }))
  try {
    const { view, tree } = renderSurface('dock', frame())
    buttonWithText(tree, 'Delete').props.onClick()
    const asking = rerender(view, 'dock')
    buttonWithText(asking, 'Confirm delete').props.onClick()
    await new Promise(resolve => setTimeout(resolve, 20))
    const post = stub.calls.find(call => call.url.includes('/resolve'))
    assert.ok(post !== undefined, 'resolve POST missing')
    assert.deepEqual(post.body, { ids: ['tf-1'], action: 'delete', sessionId: 'session-a' })
  } finally {
    stub.restore()
  }
})

await test('the global page lists every project and can mark by hand', async () => {
  const { tree } = renderSurface('page', frame())
  const text = strings(tree).join('\n')
  assert.ok(text.includes('Temporary files'), 'page title missing')
  assert.ok(text.includes('Every mark on this machine'), 'page summary missing')
  assert.ok(text.includes('Mark by hand'), 'manual card missing')
  assert.ok(text.includes('Project directory'), 'project field missing')
  assert.ok(text.includes('scratch.py') && text.includes(join(OTHER_PROJECT, 'cache.bin')), 'marks missing')
  assert.equal(findAll(tree, element => element.props?.className === 'dtf-group').length, 2)
  assert.equal(findAll(tree, element => element.props?.className === 'dtf-page').length, 1)
  const options = findAll(tree, element => element.type === 'option')
  assert.equal(options.length, 2, 'project suggestions come from the frame')
  assert.ok(text.includes('Marks are stored at'), 'storage hint missing')
  // Fixture directories live under the OS temp directory, whose spelling is
  // machine-specific; strip them so this checks the UI's prose, not the disk.
  const prose = text
    .split(DEMO_PROJECT).join('<project>')
    .split(OTHER_PROJECT).join('<other>')
    .split(WORK_PROJECT).join('<work>')
  assert.ok(!/[\u4e00-\u9fff]/.test(prose), `English page must not contain Chinese prose:\n${prose}`)
})

await test('the global page refuses a mark without a project directory', async () => {
  const { view, tree } = renderSurface('page', frame())
  const pathInput = inputWithLabel(tree, 'File path, absolute or relative to this project')
  pathInput.props.onChange({ target: { value: join(DEMO_PROJECT, 'a.log') } })
  const typed = rerender(view, 'page')
  buttonWithText(typed, 'Mark').props.onClick()
  const after = rerender(view, 'page')
  assert.ok(strings(after).join('\n').includes('Enter the project directory first.'), 'project validation missing')
})

await test('the global page marks into the chosen project', async () => {
  const stub = stubFetch(answersFor({ ok: true, marked: [{ id: 'new', path: join(WORK_PROJECT, 'out', 'b.log') }], skipped: [] }))
  try {
    const { view, tree } = renderSurface('page', frame())
    inputWithLabel(tree, 'File path, absolute or relative to this project').props.onChange({ target: { value: join(WORK_PROJECT, 'out', 'b.log') } })
    inputWithLabel(tree, 'Project directory').props.onChange({ target: { value: WORK_PROJECT } })
    const typed = rerender(view, 'page')
    buttonWithText(typed, 'Mark').props.onClick()
    await new Promise(resolve => setTimeout(resolve, 20))
    const post = stub.calls.find(call => call.url.includes('/mark'))
    assert.ok(post !== undefined, 'mark POST missing')
    assert.deepEqual(post.body, { path: join(WORK_PROJECT, 'out', 'b.log'), note: '', project: WORK_PROJECT })
  } finally {
    stub.restore()
  }
})

await test('the global page can copy a path and collapse one project', async () => {
  const copied = []
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: value => { copied.push(value); return Promise.resolve() } } },
  })
  try {
    const { view, tree } = renderSurface('page', frame())
    buttonWithText(tree, 'Copy').props.onClick()
    assert.deepEqual(copied, [join(DEMO_PROJECT, 'scratch.py')])

    const header = find(tree, element => element.props?.className === 'dtf-group-head')
    header.props.onClick()
    const collapsed = rerender(view, 'page')
    const headers = findAll(collapsed, element => element.props?.className === 'dtf-group-head')
    assert.equal(headers[0].props['aria-expanded'], 'false')
    assert.equal(headers[1].props['aria-expanded'], 'true', 'the other project stays open')
    assert.equal(findAll(collapsed, element => element.type === 'li').length, 1)
  } finally {
    if (previous === undefined) delete globalThis.navigator
    else Object.defineProperty(globalThis, 'navigator', previous)
  }
})

await test('both surfaces localize through the injected translator', async () => {
  const zh = {
    trigger: '临时文件', title: '临时文件', panelLabel: '临时文件', pageTitle: '临时文件',
    intro: '这些是很可能不再复用的文件。', pageIntro: '本机所有临时文件标记。', pageSummary: '本机所有临时文件标记',
    manualLabel: '手动标注', scopeLabel: '显示范围', scopeCurrent: '当前项目', scopeAll: '全部项目',
    markButton: '标注', refresh: '刷新', collapse: '收起', reference: '引用', keep: '保留', delete: '删除',
    copy: '复制', openPage: '打开全局页面', projectField: '项目目录',
    summary: '{files} 个 · {projects} 个项目', groupCount: '{count} 个', currentProject: '当前项目',
    sourceAi: 'AI', sourceUser: '手动', missing: '文件已不存在', storeHint: '标记保存在 {path}。', storeHintShort: '标记只保存在本机。',
    emptyAll: '本机还没有任何临时文件标记。', emptyAllHint: '标注后会出现在这里。',
    pathPlaceholder: '文件路径', pagePathPlaceholder: '文件路径', notePlaceholder: '为什么是临时的（可选）',
    projectPlaceholder: '项目目录', groupToggle: '展开或收起 {project}',
    copyAria: '复制 {path}', keepAria: '保留 {path}', deleteAria: '删除 {path}', deleteConfirmAria: '确认删除 {path}', referenceAria: '引用 {path}',
    pathRequired: '请先填写文件路径。', projectRequired: '请先填写项目目录。', copied: '已复制。', copyFailed: '复制失败。',
    deleted: '已删除 {count} 个文件。', kept: '已清除 {count} 个标记。', missingCleared: '已清除标记。', deletedWithMissing: '已删除。',
    deleteFailed: '删除失败：{message}', resolveFailed: '处理失败：{message}', keepFailed: '处理失败：{message}', markFailed: '标注失败：{message}',
  }
  const dock = renderSurface('dock', frame(), { translator: key => zh[key] ?? key })
  const dockText = strings(dock.tree).join('\n')
  assert.ok(dockText.includes('临时文件'), 'localized trigger missing')
  assert.ok(dockText.includes('当前项目') && dockText.includes('全部项目'), 'localized scope missing')
  assert.ok(dockText.includes('手动标注'), 'localized manual label missing')

  const page = renderSurface('page', frame(), { translator: key => zh[key] ?? key })
  assert.ok(strings(page.tree).join('\n').includes('临时文件'), 'localized page title missing')
})

await test('styles keep the popover a pinned anchored overlay and the page a scrolling column', async () => {
  const { tree } = renderSurface('dock', frame())
  const style = find(tree, element => element.type === 'style')
  const css = strings(style).join('')
  const withoutTokens = css.replace(/var\([^)]*\)/g, '')
  assert.ok(!/#[0-9a-fA-F]{3,6}\b/.test(withoutTokens), `literal colors outside token fallbacks:\n${withoutTokens}`)
  assert.match(css, /position:\s*fixed/, 'the popover is a fixed overlay')
  assert.match(css, /anchor\(top\)/, 'the popover is anchored above the trigger')
  assert.match(css, /anchor\(right\)/, 'the popover stays on the conversation side')
  assert.match(css, /--dsw-specific-menu/, 'the popover uses the composer menu surface')
  assert.match(css, /\.dtf-pin\s*\{[^}]*flex:\s*none/s, 'the head must not scroll')
  assert.match(css, /\.dtf-scroll\s*\{[^}]*overflow-y:\s*auto/s, 'only the groups scroll')
  assert.match(css, /\.dtf-page\s*\{[^}]*height:\s*100%/s, 'the page fills the main panel')
  assert.match(css, /\.dtf-page-body\s*\{[^}]*overflow-y:\s*auto/s, 'the page body scrolls')
  assert.match(css, /max-width:\s*960px/, 'the page content column is bounded')
  assert.match(css, /\.dtf-chevron-open\s*\{\s*transform:\s*rotate\(90deg\)/, 'collapsed groups animate their chevron')
})

if (failures.length > 0) {
  console.error(`\n${failures.length} client render test(s) failed`)
  process.exitCode = 1
} else {
  console.log('\nall client render tests passed')
}
