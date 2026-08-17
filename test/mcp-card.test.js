import test from 'node:test'
import assert from 'node:assert/strict'

import { createMcpCommandDefinition } from '../lib/mcp-command.js'

/**
 * Executing the bundle must only REGISTER a factory. The ESM loader caches the
 * import, so capture that registration once and re-materialize the factory per
 * test — materialization is the part that must stay repeatable.
 */
let cachedDefinition
async function bundleDefinition() {
  if (cachedDefinition !== undefined) return cachedDefinition
  let registered
  globalThis.window = { __ModuleLoader__: { load: (definition) => { registered = definition } } }
  await import(new URL('../lib/client.js', import.meta.url).href)
  delete globalThis.window

  assert.equal(registered?.id, '@why913/dshx', 'bundle must register under the package id')
  assert.equal(typeof registered.factory, 'function')
  cachedDefinition = registered
  return registered
}

/**
 * Materialize the shipped client bundle through the module loader's contract:
 * the factory receives `require` and returns the plugin's exports. Loading it
 * this way tests the real artifact, wrapper included, not a copy of its innards.
 */
async function loadClient() {
  const definition = await bundleDefinition()
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
    useState: (initial) => [initial, () => {}],
  }
  const require = (specifier) => {
    if (specifier === 'react') return React
    throw new Error(`unexpected require(${specifier})`)
  }
  return definition.factory(require)
}

/** Flatten a stub element tree into its rendered strings. */
function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return []
  if (typeof node !== 'object') return [String(node)]
  return node.children.flatMap(textOf)
}

/** Collect every element whose type is `type`. */
function findAll(node, type) {
  if (node === null || typeof node !== 'object') return []
  const here = node.type === type ? [node] : []
  return [...here, ...node.children.flatMap((child) => findAll(child, type))]
}

/** Run the real /mcp handler so the parser is fed the real text format. */
async function report(rawInput, servers, results) {
  const definition = createMcpCommandDefinition({ profile: 'web' }, {
    listServers: async () => ({ servers }),
    testServer: async (server) => results[server.serverName],
  })
  const result = await definition.handler({ rawInput })
  return result.text
}

const TWO_SERVERS = [
  { serverName: 'codex', transport: 'stdio' },
  { serverName: 'node_repl', transport: 'stdio' },
]
const TWO_RESULTS = {
  codex: { ok: true, elapsedMs: 342, tools: ['read', 'write'] },
  node_repl: { ok: false, elapsedMs: 60, error: 'MCP error -32000: Connection closed' },
}

test('client parses the all-servers text the command actually writes', async () => {
  const { parseReport } = await loadClient()

  const parsed = parseReport(await report('', TWO_SERVERS, TWO_RESULTS))

  assert.deepEqual(parsed.header, { connected: 1, total: 2 })
  assert.deepEqual(parsed.rows, [
    { glyph: '✓', name: 'codex', meta: '2 tools · 342ms' },
    { glyph: '✗', name: 'node_repl', meta: '连接失败 · 60ms', error: 'MCP error -32000: Connection closed' },
  ])
  assert.deepEqual(parsed.tools, [])
})

test('client parses the single-server text and its tool names', async () => {
  const { parseReport } = await loadClient()
  const servers = [{ serverName: 'codegraph', transport: 'stdio' }]
  const results = { codegraph: { ok: true, elapsedMs: 275, tools: ['codegraph_explore'] } }

  const parsed = parseReport(await report('codegraph', servers, results))

  assert.deepEqual(parsed.rows, [{ glyph: '✓', name: 'codegraph', meta: '1 tool · 275ms' }])
  assert.deepEqual(parsed.tools, ['codegraph_explore'])
  assert.equal(parsed.header, null)
})

test('client flags an empty-tool server without calling it a failure', async () => {
  const { parseReport } = await loadClient()
  const servers = [{ serverName: 'empty', transport: 'stdio' }]
  const results = { empty: { ok: true, elapsedMs: 12, tools: [] } }

  const parsed = parseReport(await report('', servers, results))

  assert.deepEqual(parsed.rows, [{ glyph: '⚠', name: 'empty', meta: '0 tools · 12ms' }])
})

test('client declines to parse help output', async () => {
  const { parseReport } = await loadClient()
  const definition = createMcpCommandDefinition({ profile: 'web' }, { listServers: async () => ({ servers: [] }), testServer: async () => ({}) })

  const help = await definition.handler({ rawInput: 'help' })

  assert.equal(parseReport(help.text), null, 'help text must fall through to verbatim rendering')
})

test('client registers the mcp command-row seat and names its services', async () => {
  const { apply, inject } = await loadClient()
  assert.deepEqual(inject, ['slots', 'remote', 'remote.commands'])

  const registered = []
  const executed = []
  apply({
    slots: {
      inject: (_name, run) => run(),
      register: (spec, component) => registered.push({ spec, component }),
    },
    remote: { commands: { execute: (sessionId, line) => { executed.push({ sessionId, line }); return { ok: true } } } },
  })

  assert.equal(registered.length, 1)
  assert.equal(registered[0].spec.name, 'conversation.chat.commandview')
  assert.equal(registered[0].spec.key, 'mcp')

  // The injected face is the component's only route to the host.
  registered[0].spec.inject('session-1').rerun('/mcp codex')
  assert.deepEqual(executed, [{ sessionId: 'session-1', line: '/mcp codex' }])
})

test('command row renders a button per server plus a recheck-all button', async () => {
  const client = await loadClient()
  const { apply } = client
  let component
  apply({
    slots: { inject: (_name, run) => run(), register: (_spec, view) => { component = view } },
    remote: { commands: { execute: () => ({ ok: true }) } },
  })

  const text = await report('', TWO_SERVERS, TWO_RESULTS)
  const tree = component({ node: { outcome: { kind: 'success', text } }, rerun: () => ({ ok: true }) })
  const rendered = textOf(tree).join(' ')
  const buttons = findAll(tree, 'button')

  assert.match(rendered, /MCP 服务器 · 1\/2 连通/)
  assert.match(rendered, /codex/)
  assert.match(rendered, /Connection closed/)
  assert.deepEqual(buttons.map((button) => textOf(button).join('')), ['全部重测', '重测', '重测'])
  assert.ok(buttons.every((button) => button.props.disabled === false))
})

test('command row shows progress while the command is still running', async () => {
  const { apply } = await loadClient()
  let component
  apply({
    slots: { inject: (_name, run) => run(), register: (_spec, view) => { component = view } },
    remote: { commands: { execute: () => ({ ok: true }) } },
  })

  assert.deepEqual(textOf(component({ node: { outcome: null } })), ['巡检中…'])
})

test('command row draws the card for a one-server check that failed', async () => {
  const { apply } = await loadClient()
  let component
  apply({
    slots: { inject: (_name, run) => run(), register: (_spec, view) => { component = view } },
    remote: { commands: { execute: () => ({ ok: true }) } },
  })

  // A failing single-server check settles as kind 'error', but its text is a
  // row — the row a user clicking 重测 on a broken server most wants drawn.
  const servers = [{ serverName: 'node_repl', transport: 'stdio' }]
  const results = { node_repl: { ok: false, elapsedMs: 35, error: 'MCP error -32000: Connection closed' } }
  const text = await report('node_repl', servers, results)
  const tree = component({ node: { outcome: { kind: 'error', text } } })

  assert.equal(tree.props.className, 'dshx_card', 'must render the card, not verbatim text')
  const rendered = textOf(tree).join(' ')
  assert.match(rendered, /node_repl/)
  assert.match(rendered, /连接失败 · 35ms/)
  assert.match(rendered, /Connection closed/)
  assert.deepEqual(findAll(tree, 'button').map((button) => textOf(button).join('')), ['重测'])
})

test('command row renders a failed outcome verbatim', async () => {
  const { apply } = await loadClient()
  let component
  apply({
    slots: { inject: (_name, run) => run(), register: (_spec, view) => { component = view } },
    remote: { commands: { execute: () => ({ ok: true }) } },
  })

  const node = { outcome: { kind: 'error', text: 'Unknown MCP server "nope".' } }

  assert.deepEqual(textOf(component({ node })), ['Unknown MCP server "nope".'])
})
