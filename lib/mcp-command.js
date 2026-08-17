/**
 * Human-facing `/mcp` command for DeepSeek Harness.
 *
 * This is deliberately a thin adapter over the same list/test functions used
 * by the CLI and model-facing tools. It owns no MCP transport or config logic.
 */
import { listServers } from './core.js'
import { testServer } from './connect-test.js'

const HELP = `Usage:
  /mcp                 Check every configured MCP server
  /mcp <server>        Recheck one server and list its tools
  /mcp help            Show this help

Configure servers with the existing CLI:
  dshx mcp add ...
  dshx mcp rm <server>
  dshx mcp import`

function connectionLine(serverName, result) {
  if (!result.ok) {
    return `✗ ${serverName} — failed · ${result.elapsedMs}ms · ${result.error}`
  }
  const marker = result.tools.length === 0 ? '⚠' : '✓'
  const noun = result.tools.length === 1 ? 'tool' : 'tools'
  return `${marker} ${serverName} — connected · ${result.tools.length} ${noun} · ${result.elapsedMs}ms`
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Build the public DSH command definition. Dependencies are injectable only
 * so the command adapter can be tested without launching real MCP processes.
 */
export function createMcpCommandDefinition(
  scope,
  dependencies = { listServers, testServer },
) {
  return {
    name: 'mcp',
    description: 'Inspect MCP server connections and tool counts',
    input: { hint: '[server|help]' },
    async handler({ rawInput = '', signal }) {
      const input = rawInput.trim()
      if (input === 'help' || input === '--help' || input === '-h') {
        return { kind: 'success', text: HELP }
      }

      try {
        const { servers } = await dependencies.listServers(scope)
        const diagnose = async (server) => {
          const started = Date.now()
          try {
            return await dependencies.testServer(server, { signal })
          } catch (error) {
            return { ok: false, elapsedMs: Date.now() - started, error: errorText(error) }
          }
        }

        if (input !== '') {
          if (/\s/.test(input)) {
            return { kind: 'error', text: `Unexpected input ${JSON.stringify(input)}.\n\n${HELP}` }
          }
          const server = servers.find((entry) => entry.serverName === input)
          if (!server) {
            return { kind: 'error', text: `Unknown MCP server "${input}". Run /mcp to list configured servers.` }
          }
          const result = await diagnose(server)
          const line = connectionLine(server.serverName, result)
          if (!result.ok || result.tools.length === 0) {
            return { kind: result.ok ? 'success' : 'error', text: line }
          }
          return {
            kind: 'success',
            text: `${line}\n\nTools:\n${result.tools.map((tool) => `- ${tool}`).join('\n')}`,
          }
        }

        if (servers.length === 0) {
          return {
            kind: 'success',
            text: 'No MCP servers configured. Add one with `dshx mcp add`, or migrate with `dshx mcp import`.',
          }
        }

        const results = await Promise.all(
          servers.map(async (server) => ({
            server,
            result: await diagnose(server),
          })),
        )
        const connected = results.filter(({ result }) => result.ok).length
        const lines = results.map(({ server, result }) => connectionLine(server.serverName, result))
        return {
          kind: 'success',
          text: `MCP servers · ${connected}/${servers.length} connected\n\n${lines.join('\n')}`,
        }
      } catch (error) {
        return { kind: 'error', text: `MCP check failed: ${errorText(error)}` }
      }
    },
  }
}
