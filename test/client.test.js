// The browser half (docs/03 §9, docs/11): the module loads in the Client's loader form, registers its
// slots and the right-Sidebar tab type, and registers the packaged dictionaries that
// `npm run locale:gen` writes. The panel's presenter is exercised over synthetic session windows.
// No browser is needed for this: the client scripts are classic scripts over a fake
// `window.__ModuleLoader__`.
//
// The loader entry and its chunks are read as one `SOURCE`: the entry carries the registration and
// the chunk requests, the chunks carry the dock, the settings card, the panel and the presenter.

import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { test } from 'node:test'

const MODULE = readFileSync(new URL('../client/module.js', import.meta.url), 'utf8')
const DOCK = readFileSync(new URL('../client/client.dock.js', import.meta.url), 'utf8')
const SETTINGS = readFileSync(new URL('../client/client.settings-card.js', import.meta.url), 'utf8')
const PANEL = readFileSync(new URL('../client/client.task-panel.js', import.meta.url), 'utf8')
const SPAN = readFileSync(new URL('../client/client.span-view.js', import.meta.url), 'utf8')
const SOURCE = [MODULE, DOCK, SETTINGS, PANEL, SPAN].join('\n')
const GENERATED = readFileSync(new URL('../client/client.locale.generated.js', import.meta.url), 'utf8')
const LOCALE = JSON.parse(readFileSync(new URL('../locale/en.json', import.meta.url), 'utf8'))
const RUSSIAN = JSON.parse(readFileSync(new URL('../locale/ru.json', import.meta.url), 'utf8'))
const MANIFEST = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

/** The chunk name `client/module.js` requests and the host's chunk route accepts. */
const CHUNK = 'client.locale.generated.js'
/** The panel page and its presenter chunks. */
const PANEL_CHUNK = 'client.task-panel.js'
const SPAN_CHUNK = 'client.span-view.js'

/** A React stand-in: enough for the module to define components and for the panel to render empty states. */
const React = {
  /**
   * A minimal renderer: a function component is invoked so the tree's own elements can be read,
   * and a host element keeps its type and merged props.
   *
   * @param {any} type @param {any} [props] @param {...any} children
   */
  createElement: (type, props, ...children) => {
    const merged = { ...(props === null || props === undefined ? {} : props) }
    if (children.length === 1) merged.children = children[0]
    else if (children.length > 1) merged.children = children
    if (typeof type === 'function') return type(merged)
    return { args: [type, merged] }
  },
  Fragment: 'Fragment',
  /** @param {() => any} fn */
  useMemo: (fn) => fn(),
  /** @param {any} initial */
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
  /** @param {any} value */
  useRef: (value) => ({ current: value }),
  /** @param {any} fn */
  useCallback: (fn) => fn,
  /** @param {any} _subscribe @param {() => any} read */
  useSyncExternalStore: (_subscribe, read) => read(),
  useId: () => 'id',
}

/**
 * Execute one classic client script the way the browser's loader does, and return everything it
 * registered (the bundle registers itself with `id`; a package-local chunk adds `chunk`).
 *
 * @param {string} source
 * @returns {any[]}
 */
function registrationsOf(source) {
  /** @type {any[]} */
  const registrations = []
  const window = { __ModuleLoader__: { load: (/** @type {any} */ entry) => registrations.push(entry) } }
  new Function('window', source)(window)
  return registrations
}

/**
 * The generated dictionary chunk, registered the way the host's on-demand chunk route makes the
 * loader execute it.
 *
 * @returns {any}
 */
function generatedChunk() {
  const chunk = registrationsOf(GENERATED).find((entry) => entry.chunk === CHUNK)
  assert.ok(chunk, `the generated locale must register the ${CHUNK} chunk`)
  return chunk
}

/**
 * The exports of the pure presenter chunk, with a `require` that fails if it asks for anything: the
 * presenter must not need React or the DOM.
 *
 * @returns {any}
 */
function presenter() {
  const chunk = registrationsOf(SPAN).find((entry) => entry.chunk === SPAN_CHUNK)
  assert.ok(chunk, `the presenter must register the ${SPAN_CHUNK} chunk`)
  return chunk.factory(() => {
    throw new Error('the presenter chunk must request no module')
  })
}

/**
 * Load the client scripts the way the browser's loader does: the chunks arrive through
 * `require.async`, and the module's factory receives the same `require`.
 *
 * @param {{ withoutSidebarRightTabs?: boolean }} [options]
 * @returns {Promise<any>}
 */
async function loadClient(options = {}) {
  const { withoutSidebarRightTabs = false } = options
  // Every package-local chunk the entry (and the panel chunk) may fetch.
  const chunks = [
    ...registrationsOf(GENERATED),
    ...registrationsOf(DOCK),
    ...registrationsOf(SETTINGS),
    ...registrationsOf(PANEL),
    ...registrationsOf(SPAN),
  ]
  /** @type {any} */
  const require = (/** @type {string} */ name) => {
    if (name === 'react') return React
    throw new Error(`the client module must not require ${name}`)
  }
  require.async = async (/** @type {string} */ spec) => {
    const chunk = chunks.find((entry) => `./${entry.chunk}` === spec)
    if (chunk === undefined) throw new Error(`the client module must not load ${spec}`)
    return chunk.factory(require)
  }
  const captured = registrationsOf(SOURCE).find(
    (entry) => entry.id === MANIFEST.name && entry.chunk === undefined,
  )
  assert.ok(captured, 'the client bundle must register itself under the package name')
  const plugin = captured.factory(require)
  /** @type {any[]} */
  const registered = []
  /** @type {[string, any][]} */
  const locales = []
  /** @type {any[]} */
  const tabTypes = []
  /** @type {string[]} */
  const debugLines = []
  const sessions = { binding: () => undefined }
  const locale = {
    /** @param {string} ns @param {any} dictionary */
    register: (ns, dictionary) => {
      locales.push([ns, dictionary])
      return () => {}
    },
    /** @param {string} _ns */
    bind: (_ns) => /** @param {string} key */ (key) => key,
    /** @param {string} key */
    t: (key) => key,
  }
  /** @type {Record<string, any>} */
  const services = {
    sessions,
    sidebarRightTabs: {
      /** @param {any} definition */
      register: (definition) => {
        tabTypes.push(definition)
        return () => {}
      },
    },
    locale,
  }
  if (withoutSidebarRightTabs) delete services.sidebarRightTabs
  /** @type {any} */
  const ctx = {
    slots: {
      /** @param {string} _slot @param {() => any} fn */
      inject: (_slot, fn) => fn(),
      /** @param {any} meta @param {any} component */
      register: (meta, component) => {
        registered.push({ meta, component })
        return () => {}
      },
    },
    /** @param {() => any} fn */
    effect: (fn) => fn(),
    on: () => () => {},
    locale,
    /** @param {string[]} deps @param {(scope: any) => void} callback */
    inject: (deps, callback) => {
      const resolved = deps.every((dep) => services[dep] !== undefined)
      if (!resolved) return
      const scope = { ...ctx }
      for (const dep of deps) scope[dep] = services[dep]
      callback(scope)
    },
    /** @param {string} name */
    get: (name) => services[name],
    logger: {
      /** @param {...any} _args */
      debug: (..._args) => {
        debugLines.push('debug')
      },
    },
  }
  await plugin.apply(ctx)
  return { id: captured.id, plugin, registered, locales, tabTypes, sessions, debugLines }
}

/** @param {number} seq @param {string} type @param {any} [extra] */
function evt(seq, type, extra = {}) {
  return { type, seq, ...extra }
}

/** A synthetic `PanelTask` with only the fields the presenter reads. */
function panelTask(overrides = {}) {
  return {
    id: 'T1',
    title: 'First',
    parent: null,
    depth: 0,
    status: 'folded',
    active: false,
    outcome: 'done',
    verdict: 'below-floor',
    span: { beginCut: 10, spanStart: 11, endCut: 15 },
    endMsgSeq: null,
    endCallId: null,
    fold: null,
    estTokens: 0,
    spanNodes: 0,
    openedAt: 0,
    reported: true,
    ...overrides,
  }
}

/** @param {string} text */
function toolCallMessage(text) {
  return {
    data: {
      message: {
        role: 'assistant',
        content: [{ type: 'tool-call', id: 'call-1', name: 'task_end', arguments: text }],
      },
    },
  }
}

test('the client module loads with the package id and registers the dock, the card and the panel', async () => {
  const client = await loadClient()
  assert.equal(client.id, MANIFEST.name, 'the loader id must be the package name')
  assert.deepEqual(client.plugin.inject, ['slots', 'locale'])
  const names = client.registered.map((/** @type {any} */ entry) => entry.meta.name)
  assert.deepEqual(names, ['conversation.input.dock', 'plugins.bundle.config', 'sidebar.right.pane.tab'])
  const dock = client.registered[0].meta
  assert.equal(dock.id, 'task-folding')
  assert.equal(typeof dock.order, 'number')
  assert.equal(client.registered[1].meta.key, MANIFEST.name, 'the config slot is keyed by the bundle')
  const panel = client.registered[2].meta
  assert.equal(panel.name, 'sidebar.right.pane.tab')
  assert.equal(panel.key, 'dsh-task-folding:panel')
  assert.equal(panel.locale, 'taskFolding')
  assert.equal(typeof panel.inject, 'function')
  assert.deepEqual(panel.inject(), { sessions: client.sessions }, 'the body receives the session service')
  for (const entry of client.registered) assert.equal(typeof entry.component, 'function')
})

test('the client module declares the right-Sidebar tab type and its guide entry', async () => {
  const client = await loadClient()
  assert.equal(client.tabTypes.length, 1, 'one tab type is declared')
  const definition = client.tabTypes[0]
  assert.equal(definition.id, 'dsh-task-folding:panel', 'the type id is the body slot key')
  assert.equal(definition.kind, 'task-folding')
  assert.equal(typeof definition.title, 'function')
  assert.equal(definition.title('dsh-task-folding:panel'), 'panel.title')
  assert.equal(definition.guide.length, 1)
  const entry = definition.guide[0]
  assert.equal(entry.id, 'tasks')
  assert.equal(entry.order, 40)
  assert.equal(entry.title(), 'panel.guide.title')
  assert.equal(entry.description(), 'panel.guide.description')
  assert.equal(typeof entry.icon, 'function')
  // The icon is the package's own SVG: no Host icon package is imported for it.
  const icon = entry.icon({ size: 16, className: 'glyph' })
  assert.equal(icon.args[0], 'svg')
  assert.equal(SOURCE.includes('dsh-client-ui-primitives'), false)
})

test('the panel registration is skipped when the right Sidebar registry is absent', async () => {
  const client = await loadClient({ withoutSidebarRightTabs: true })
  const names = client.registered.map((/** @type {any} */ entry) => entry.meta.name)
  assert.deepEqual(names, ['conversation.input.dock', 'plugins.bundle.config'])
  assert.deepEqual(client.tabTypes, [])
  assert.equal(client.debugLines.length, 1, 'docs/11 §6 asks for one debug line when the panel is skipped')
})

test('the panel chunk registers its factory and fetches the presenter chunk', async () => {
  const chunk = registrationsOf(PANEL).find((entry) => entry.chunk === PANEL_CHUNK)
  assert.ok(chunk, `the panel must register the ${PANEL_CHUNK} chunk`)
  assert.equal(chunk.id, MANIFEST.name)
  assert.match(PANEL, /require\.async\('\.\/client\.span-view\.js'\)/)
  /** @type {string[]} */
  const requested = []
  /** @type {any} */
  const require = (/** @type {string} */ name) => {
    if (name === 'react') return React
    throw new Error(`the panel must not require ${name}`)
  }
  require.async = async (/** @type {string} */ spec) => {
    requested.push(spec)
    const span = registrationsOf(SPAN).find((entry) => `./${entry.chunk}` === spec)
    if (span === undefined) throw new Error(`the panel must not load ${spec}`)
    return span.factory(() => {
      throw new Error('the presenter chunk must request no module')
    })
  }
  const panel = await chunk.factory(require)
  assert.deepEqual(requested, ['./client.span-view.js'])
  assert.equal(typeof panel.TaskFoldingPanel, 'function')
})

test('the panel renders the empty, no-session and task-tree states', async () => {
  const client = await loadClient()
  const { TaskFoldingPanel } = await loadPanel()
  const t = (/** @type {string} */ key) => key
  const empty = TaskFoldingPanel({
    useProjection: () => undefined,
    sessionId: 's1',
    sessions: { binding: () => undefined },
    t,
  })
  assert.match(JSON.stringify(empty), /panel\.empty/)
  const noSession = TaskFoldingPanel({
    useProjection: () => undefined,
    sessionId: undefined,
    sessions: undefined,
    t,
  })
  assert.match(JSON.stringify(noSession), /panel\.noSession/)
  // One active and one folded task: the tree is rendered parent-first, without opening any detail.
  const view = {
    tasks: [
      panelTask({ id: 'T1', title: 'First', status: 'open', active: true, verdict: null }),
      panelTask({ id: 'T2', title: 'Second', depth: 1, status: 'folded' }),
    ],
    counts: { active: 1, done: 1, hidden: 0 },
    truncated: false,
  }
  const tree = TaskFoldingPanel({
    useProjection: (/** @type {string} */ key) => (key === 'taskFolding' ? view : undefined),
    sessionId: 's1',
    sessions: { binding: () => ({ eventSource: {}, session: {} }) },
    t,
  })
  const rendered = JSON.stringify(tree)
  assert.match(rendered, /T1 · First/)
  assert.match(rendered, /T2 · Second/)
  assert.match(rendered, /panel\.status\.active/)
  assert.match(rendered, /panel\.badge\.folded/)
  assert.match(rendered, /panel\.counts/)
  assert.equal(client.registered.length, 3, 'the harness stays the same three registrations')
})

/** The panel component exported by the panel chunk, with the real presenter underneath. */
async function loadPanel() {
  const spanChunk = registrationsOf(SPAN).find((entry) => entry.chunk === SPAN_CHUNK)
  assert.ok(spanChunk)
  /** @type {any} */
  const require = (/** @type {string} */ name) => {
    if (name === 'react') return React
    throw new Error(`the panel must not require ${name}`)
  }
  require.async = async (/** @type {string} */ spec) => {
    if (spec !== './client.span-view.js') throw new Error(`unexpected chunk ${spec}`)
    return spanChunk.factory(() => {
      throw new Error('the presenter chunk must request no module')
    })
  }
  const chunk = registrationsOf(PANEL).find((entry) => entry.chunk === PANEL_CHUNK)
  assert.ok(chunk)
  return chunk.factory(require)
}

test('the generated locale equals the packaged en and ru sections', () => {
  assert.equal(LOCALE.meta.title, 'Task folding')
  assert.ok(LOCALE.meta.description.length > 0)
  assert.ok(RUSSIAN.meta.title.length > 0, 'the Russian locale carries its own display metadata')
  assert.ok(RUSSIAN.meta.description.length > 0)
  const chunk = generatedChunk()
  assert.equal(chunk.id, MANIFEST.name, 'the chunk must register under the owning package')
  assert.equal(chunk.chunk, CHUNK)
  const exports = chunk.factory(() => {
    throw new Error('the generated dictionary requests no module')
  })
  assert.deepEqual(exports, { en: LOCALE.client, ru: RUSSIAN.client })
  // Both dictionaries carry the same keys and only string values, so a language switch never falls
  // back to a missing string.
  assert.deepEqual(Object.keys(RUSSIAN.client).sort(), Object.keys(LOCALE.client).sort())
  for (const [key, value] of Object.entries(RUSSIAN.client)) {
    assert.equal(typeof value, 'string', `locale/ru.json client.${key} must be a string`)
  }
  assert.ok(Object.keys(LOCALE.client).length >= 40, 'the client section is the whole dictionary')
  for (const key of ['panel.title', 'panel.guide.title', 'panel.guide.description', 'panel.empty']) {
    assert.ok(Object.hasOwn(LOCALE.client, key), `locale/en.json must carry ${key}`)
  }
})

test('the client module registers the packaged dictionaries and keeps no copy of its own', async () => {
  const client = await loadClient()
  assert.equal(client.locales.length, 1, 'one locale namespace registration')
  const locale = client.locales[0]
  assert.ok(locale, 'the module registers one locale namespace')
  const [ns, dictionary] = locale
  assert.equal(ns, 'taskFolding')
  assert.deepEqual(dictionary.en, LOCALE.client)
  assert.deepEqual(dictionary.ru, RUSSIAN.client)
  // The old inline copy is gone: the bundle only requests the generated chunk, so the packaged JSON
  // and the browser dictionary cannot drift apart (docs/10 §11).
  assert.match(SOURCE, /require\.async\('\.\/client\.locale\.generated\.js'\)/)
  assert.equal(
    SOURCE.includes("'settings.fields.minSpanTokens.description':"),
    false,
    'client.js must not carry its own dictionary',
  )
})

test('the presenter resolves the summary from the task_end arguments', () => {
  const { summaryOf } = presenter()
  const events = [
    evt(11, 'assistant/message', toolCallMessage(JSON.stringify({ summary: 'Did the thing.' }))),
  ]
  const task = panelTask({ endMsgSeq: 11, endCallId: 'call-1' })
  assert.deepEqual(summaryOf(task, events), { kind: 'text', text: 'Did the thing.' })
  // The delegate verdict names the generated fold instead of reading a summary that does not exist.
  const delegated = panelTask({
    verdict: 'delegate',
    fold: { index: 3, nodeSeq: 20, shadowedCount: 2, shadowedTokens: 9 },
  })
  assert.deepEqual(summaryOf(delegated, events), { kind: 'delegate', fold: 3 })
  assert.deepEqual(summaryOf(panelTask({ verdict: 'delegate' }), events), { kind: 'delegate', fold: null })
  // An open task has no summary yet, even when a task_end already sits in its span.
  assert.deepEqual(summaryOf(panelTask({ active: true }), events), { kind: 'missing' })
  // Absent event, unparseable arguments and an empty summary are all missing — never thrown.
  assert.deepEqual(summaryOf(panelTask({ endMsgSeq: 99, endCallId: 'call-1' }), events), { kind: 'missing' })
  assert.deepEqual(
    summaryOf(panelTask({ endMsgSeq: 11, endCallId: 'call-1' }), [
      evt(11, 'assistant/message', toolCallMessage('{not json')),
    ]),
    { kind: 'missing' },
  )
  assert.deepEqual(
    summaryOf(panelTask({ endMsgSeq: 11, endCallId: 'call-1' }), [
      evt(11, 'assistant/message', toolCallMessage(JSON.stringify({ summary: '   ' }))),
    ]),
    { kind: 'missing' },
  )
  // A tool-call block with a different id is not the end call.
  assert.deepEqual(
    summaryOf(panelTask({ endMsgSeq: 11, endCallId: 'other' }), [
      evt(11, 'assistant/message', toolCallMessage(JSON.stringify({ summary: 'x' }))),
    ]),
    { kind: 'missing' },
  )
})

test('the presenter indexes exactly the steps inside (beginCut, endCut]', () => {
  const { indexSpan } = presenter()
  const events = [
    evt(10, 'user/message'),
    evt(11, 'assistant/message'),
    evt(12, 'tool/call', { data: { callId: 'call-1', name: 'read' } }),
    evt(13, 'tool/result', { sourceEventSeqs: [12] }),
    evt(14, 'compaction/summary', { data: { summary: 'fold' } }),
    evt(15, 'user/message', { surfaceOp: { op: 'replace', startSeq: 10, endSeq: 14 } }),
    evt(16, 'user/message'),
  ]
  const task = panelTask({ span: { beginCut: 10, spanStart: 11, endCut: 15 } })
  const { rows, truncated } = indexSpan(task, events)
  assert.deepEqual(
    rows.map((/** @type {any} */ row) => [row.seq, row.kind]),
    [
      [11, 'assistant'],
      [12, 'tool-call'],
      [13, 'tool-result'],
      [15, 'compaction'],
    ],
  )
  assert.equal(truncated, false)
  assert.equal(rows[1].toolName, 'read', 'a tool call carries the name from the structured field')
  assert.equal(rows[2].toolName, 'read', 'a tool result resolves the name from its tool/call source')
  // After an absorption `beginCut` is -1 and `spanStart` is the first inclusive node.
  const fallback = indexSpan(panelTask({ span: { beginCut: -1, spanStart: 11, endCut: 13 } }), events)
  assert.deepEqual(
    fallback.rows.map((/** @type {any} */ row) => row.seq),
    [11, 12, 13],
  )
  // An open task reaches the window tail.
  const open = indexSpan(panelTask({ span: { beginCut: 10, spanStart: 11, endCut: null } }), events)
  assert.deepEqual(
    open.rows.map((/** @type {any} */ row) => row.seq),
    [11, 12, 13, 15, 16],
  )
  // A task with no known boundary has nothing to index.
  assert.deepEqual(
    indexSpan(panelTask({ span: { beginCut: null, spanStart: null, endCut: null } }), events),
    {
      rows: [],
      truncated: false,
    },
  )
})

test('the presenter names a nested fold node by the task the view lists for it', () => {
  const { indexSpan } = presenter()
  const events = [
    evt(11, 'assistant/message'),
    evt(15, 'user/message', { surfaceOp: { op: 'replace', startSeq: 10, endSeq: 14 } }),
  ]
  const child = panelTask({
    id: 'T2',
    title: 'Child',
    parent: 'T1',
    depth: 1,
    fold: { index: 2, nodeSeq: 15, shadowedCount: 3, shadowedTokens: 40 },
  })
  const { rows } = indexSpan(panelTask(), events, [panelTask(), child])
  const foldRow = rows.find((/** @type {any} */ row) => row.seq === 15)
  assert.ok(foldRow)
  assert.equal(foldRow.kind, 'fold')
  assert.equal(foldRow.label, 'T2 · Child')
  // Without the listed task the same node is a host compaction, not a task fold.
  const plain = indexSpan(panelTask(), events).rows.find((/** @type {any} */ row) => row.seq === 15)
  assert.equal(plain.kind, 'compaction')
})

test('the presenter caps a task at 400 step rows', () => {
  const { indexSpan, ROW_LIMIT } = presenter()
  assert.equal(ROW_LIMIT, 400)
  /** @type {any[]} */
  const events = []
  for (let seq = 1; seq <= 401; seq += 1) events.push(evt(seq, 'user/message'))
  const { rows, truncated } = indexSpan(
    panelTask({ span: { beginCut: 0, spanStart: 1, endCut: 401 } }),
    events,
  )
  assert.equal(rows.length, 400)
  assert.equal(rows[0].seq, 1)
  assert.equal(rows[399].seq, 400)
  assert.equal(truncated, true)
})

test('the presenter decides coverage from the contiguous window edges', () => {
  const { coverage } = presenter()
  /** @type {any[]} */
  const window = []
  for (let seq = 1; seq <= 20; seq += 1) window.push(evt(seq, 'user/message'))
  assert.equal(coverage(window, panelTask({ span: { beginCut: 5, spanStart: 6, endCut: 10 } })), true)
  assert.equal(coverage(window.slice(11), panelTask()), false, 'the window starts after the span begins')
  assert.equal(coverage([], panelTask()), false)
  assert.equal(coverage(window, panelTask({ span: { beginCut: null, spanStart: 3, endCut: 5 } })), true)
  assert.equal(coverage(window.slice(0, 5), panelTask()), false, 'the window ends before the span does')
  assert.equal(coverage(window, panelTask({ span: { beginCut: null, spanStart: null, endCut: null } })), true)
})

test('the presenter reports the seq paging must reach and strips transient entries', () => {
  const { pageSeqOf, eventsOf } = presenter()
  assert.equal(pageSeqOf(panelTask({ span: { beginCut: 5, spanStart: 6, endCut: 9 } })), 5)
  assert.equal(pageSeqOf(panelTask({ span: { beginCut: -1, spanStart: 7, endCut: 9 } })), 7)
  assert.equal(pageSeqOf(panelTask({ span: { beginCut: null, spanStart: null, endCut: null } })), null)
  const entries = [
    { type: 'event', event: evt(1, 'user/message') },
    { type: 'transient', event: { type: 'assistant/live-chunk', seq: 2 } },
    { type: 'event', event: evt(3, 'assistant/message') },
  ]
  assert.deepEqual(
    eventsOf(entries).map((/** @type {any} */ event) => event.seq),
    [1, 3],
    'live chunks are presentation-only and carry no durable seq the panel reads',
  )
})

test('the manifest declares the client entry point, platform and injected clients', () => {
  const clientPath = MANIFEST.exports['./client']
  assert.equal(typeof clientPath, 'string')
  // The Host resolves this path and silently drops the module when the file is missing, so the
  // export must point at the real file (a wrong path shows up as "our dock never appears").
  assert.ok(statSync(new URL(`../${clientPath.replace('./', '')}`, import.meta.url)).isFile())
  assert.ok(MANIFEST.files.includes('client'))
  assert.equal(MANIFEST.dsh.client.platform, 'web')
  assert.equal(MANIFEST.dsh.client.immediately, true)
  // Activation order only: the panel's tab registry ships with these two clients, and this package
  // never imports either (docs/02 §10, docs/11 §2).
  assert.deepEqual(MANIFEST.dsh.client.inject, [
    '@deepseek-ai/dsh-client-ui-conversation',
    '@deepseek-ai/dsh-client-ui-sidebar-right',
  ])
  assert.equal(MANIFEST.peerDependenciesMeta['@deepseek-ai/dsh-client-ui-sidebar-right'].optional, true)
  assert.equal(MANIFEST.dsh.bundle.patch, './cordis.patch.yml', 'the host bundle entry survives')
})

test('the client styles use only host theme tokens', () => {
  const styles = [...SOURCE.matchAll(/const [A-Z_]+_CSS = `([\s\S]*?)`/gu)].map((match) => match[1] ?? '')
  assert.ok(styles.length >= 3, 'the dock, the card and the panel each carry their own styles')
  for (const css of styles) {
    assert.match(css, /var\(--dsw-alias-/u, 'every surface references the host theme')
    // A literal colour or a private radius would stop the panel following the host theme.
    const literal = css.match(/#[0-9a-fA-F]{3,6}\b|rgb\(|hsl\(/gu) ?? []
    assert.deepEqual(literal, [], 'no literal colours in the client styles')
  }
})
