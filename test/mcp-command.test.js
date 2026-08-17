import test from 'node:test'
import assert from 'node:assert/strict'

import { createMcpCommandDefinition } from '../lib/mcp-command.js'

const servers = [
  { serverName: 'github', transport: 'streamable-http', url: 'https://example.test/mcp' },
  { serverName: 'empty', transport: 'stdio', command: 'empty-server', args: [] },
  { serverName: 'broken', transport: 'stdio', command: 'broken-server', args: [] },
]

function dependencies() {
  return {
    listServers: async () => ({ file: 'cordis.patch.yml', servers }),
    testServer: async (server) => {
      if (server.serverName === 'github') return { ok: true, elapsedMs: 42, tools: ['issues_list', 'pulls_get'] }
      if (server.serverName === 'empty') return { ok: true, elapsedMs: 7, tools: [] }
      return { ok: false, elapsedMs: 19, error: 'spawn ENOENT' }
    },
  }
}

test('bare /mcp reports every server status and tool count', async () => {
  const command = createMcpCommandDefinition({ profile: 'web' }, dependencies())

  const result = await command.handler({ rawInput: '', signal: AbortSignal.timeout(1000) })

  assert.equal(result.kind, 'success')
  assert.match(result.text, /github.*connected.*2 tools/i)
  assert.match(result.text, /empty.*connected.*0 tools/i)
  assert.match(result.text, /broken.*failed.*spawn ENOENT/i)
})

test('/mcp <server> reports the server tools', async () => {
  const command = createMcpCommandDefinition({ profile: 'web' }, dependencies())

  const result = await command.handler({ rawInput: 'github', signal: AbortSignal.timeout(1000) })

  assert.equal(result.kind, 'success')
  assert.match(result.text, /github.*connected/i)
  assert.match(result.text, /issues_list/)
  assert.match(result.text, /pulls_get/)
})

test('/mcp <unknown> returns a command error', async () => {
  const command = createMcpCommandDefinition({ profile: 'web' }, dependencies())

  const result = await command.handler({ rawInput: 'missing', signal: AbortSignal.timeout(1000) })

  assert.equal(result.kind, 'error')
  assert.match(result.text, /unknown MCP server "missing"/i)
})

test('/mcp <unknown> remains an unknown-server error when no servers are configured', async () => {
  const command = createMcpCommandDefinition({ profile: 'web' }, {
    ...dependencies(),
    listServers: async () => ({ file: 'cordis.patch.yml', servers: [] }),
  })

  const result = await command.handler({ rawInput: 'missing', signal: AbortSignal.timeout(1000) })

  assert.equal(result.kind, 'error')
  assert.match(result.text, /unknown MCP server "missing"/i)
})

test('bare /mcp isolates one rejected diagnostic and reports every server', async () => {
  const command = createMcpCommandDefinition({ profile: 'web' }, {
    listServers: async () => ({
      file: 'cordis.patch.yml',
      servers: [servers[0], servers[2]],
    }),
    testServer: async (server) => {
      if (server.serverName === 'broken') throw new Error('diagnostic exploded')
      return { ok: true, elapsedMs: 42, tools: ['issues_list'] }
    },
  })

  const result = await command.handler({ rawInput: '', signal: AbortSignal.timeout(1000) })

  assert.equal(result.kind, 'success')
  assert.match(result.text, /github.*connected/i)
  assert.match(result.text, /broken.*failed.*diagnostic exploded/i)
  assert.match(result.text, /1\/2 connected/i)
})

test('/mcp help points configuration changes to the existing CLI', async () => {
  const command = createMcpCommandDefinition({ profile: 'web' }, dependencies())

  const result = await command.handler({ rawInput: 'help', signal: AbortSignal.timeout(1000) })

  assert.equal(result.kind, 'success')
  assert.match(result.text, /dshx mcp add/)
  assert.match(result.text, /dshx mcp import/)
})
