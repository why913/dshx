/**
 * Human-facing `/mcp` command for DeepSeek Harness.
 *
 * This is deliberately a thin adapter over the same functions used by the CLI
 * and the model-facing tools. It owns no MCP transport or config logic.
 *
 * Output format is a contract: lib/client.js parses these lines to draw the
 * interactive card, and test/mcp-card.test.js feeds this handler's real output
 * to that real parser so the two cannot drift apart.
 */
import { listServers, addServer } from './core.js'
import { testServer } from './connect-test.js'
import { importAll } from './import.js'

const HELP = `Usage:
  /mcp                    Check every configured MCP server
  /mcp <server>           Recheck one server and list its tools
  /mcp import             List servers importable from Claude Code / Codex
  /mcp import <server>    Import one of them (connection-tested first)
  /mcp import all         Import every candidate
  /mcp help               Show this help

Add and remove servers with the CLI:
  dshx mcp add ...
  dshx mcp rm <server>`

const NOTE = '配置已写入；重启 dsh 或重载 profile 后生效。'

function connectionLine(serverName, result) {
  if (!result.ok) {
    return `✗ ${serverName} — failed · ${result.elapsedMs}ms · ${result.error}`
  }
  const marker = result.tools.length === 0 ? '⚠' : '✓'
  const noun = result.tools.length === 1 ? 'tool' : 'tools'
  return `${marker} ${serverName} — connected · ${result.tools.length} ${noun} · ${result.elapsedMs}ms`
}

/** What a candidate row shows as its launch target. */
function describeTarget(server) {
  return server.transport === 'stdio'
    ? [server.command, ...(server.args ?? [])].join(' ')
    : server.url
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Build the public DSH command definition. Dependencies are injectable only
 * so the command adapter can be tested without launching real MCP processes
 * or touching a real config file.
 */
export function createMcpCommandDefinition(
  scope,
  dependencies = { listServers, testServer, importAll, addServer },
) {
  const diagnose = async (server, signal) => {
    const started = Date.now()
    try {
      return await dependencies.testServer(server, { signal })
    } catch (error) {
      return { ok: false, elapsedMs: Date.now() - started, error: errorText(error) }
    }
  }

  /** Connection-test one candidate, then write it only if it answered. */
  const writeOne = async (server, signal) => {
    const result = await diagnose(server, signal)
    if (!result.ok) return { written: false, line: connectionLine(server.serverName, result) }
    try {
      await dependencies.addServer(server, scope)
      return { written: true, line: connectionLine(server.serverName, result) }
    } catch (error) {
      return { written: false, line: `✗ ${server.serverName} — failed · ${result.elapsedMs}ms · ${errorText(error)}` }
    }
  }

  /** `/mcp import [<server>|all]`: preview candidates, or write one/all. */
  const runImport = async (args, signal) => {
    if (args.length > 1) {
      return { kind: 'error', text: `Unexpected input after import: ${JSON.stringify(args.join(' '))}.\n\n${HELP}` }
    }
    const [{ merged }, { servers }] = await Promise.all([
      dependencies.importAll(),
      dependencies.listServers(scope),
    ])
    const managed = new Set(servers.map((entry) => entry.serverName))
    const candidates = merged.filter((server) => !managed.has(server.serverName))
    const target = args[0]

    if (target === undefined) {
      if (merged.length === 0) {
        return {
          kind: 'success',
          text: 'No importable MCP configs found in ~/.claude.json, ./.mcp.json or ~/.codex/config.toml.',
        }
      }
      const lines = [
        `MCP import · ${candidates.length} available · ${merged.length - candidates.length} already managed`,
        '',
        ...candidates.map((server) =>
          `+ ${server.serverName} — ${server.source} · ${server.transport} · ${describeTarget(server)}`),
        ...merged.filter((server) => managed.has(server.serverName))
          .map((server) => `= ${server.serverName} — already managed`),
        '',
        // Trailing usage line for the plain-text reader. The card leaves it out
        // on purpose: its buttons already carry both actions.
        'Run `/mcp import <server>` or `/mcp import all`. Each candidate is connection-tested first; only reachable servers are written.',
      ]
      return { kind: 'success', text: lines.join('\n') }
    }

    if (target !== 'all' && !merged.some((server) => server.serverName === target)) {
      return {
        kind: 'error',
        text: `Unknown importable server "${target}". Run /mcp import to list candidates.`,
      }
    }
    if (target !== 'all' && managed.has(target)) {
      return {
        kind: 'error',
        text: `"${target}" is already managed. Replace it with \`dshx mcp add ${target} --force ...\` or remove it first.`,
      }
    }
    if (candidates.length === 0) {
      return { kind: 'success', text: 'Nothing left to import — every discovered server is already managed.' }
    }

    const chosen = target === 'all'
      ? candidates
      : candidates.filter((server) => server.serverName === target)
    const outcomes = await Promise.all(chosen.map((server) => writeOne(server, signal)))
    const written = outcomes.filter((outcome) => outcome.written).length
    const lines = [
      `MCP import · ${written} written · ${outcomes.length - written} skipped`,
      '',
      ...outcomes.map((outcome) => outcome.line),
    ]
    if (written > 0) lines.push('', `! ${NOTE}`)
    return { kind: written > 0 ? 'success' : 'error', text: lines.join('\n') }
  }

  return {
    name: 'mcp',
    description: 'Inspect MCP server connections, and import servers from Claude Code / Codex',
    input: { hint: '[server|import|help]' },
    async handler({ rawInput = '', signal }) {
      const input = rawInput.trim()
      if (input === 'help' || input === '--help' || input === '-h') {
        return { kind: 'success', text: HELP }
      }

      try {
        const parts = input === '' ? [] : input.split(/\s+/)
        if (parts[0] === 'import') return await runImport(parts.slice(1), signal)
        if (parts.length > 1) {
          return { kind: 'error', text: `Unexpected input ${JSON.stringify(input)}.\n\n${HELP}` }
        }

        const { servers } = await dependencies.listServers(scope)

        if (parts.length === 1) {
          const server = servers.find((entry) => entry.serverName === parts[0])
          if (!server) {
            return { kind: 'error', text: `Unknown MCP server "${parts[0]}". Run /mcp to list configured servers.` }
          }
          const result = await diagnose(server, signal)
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
            text: 'No MCP servers configured. Add one with `dshx mcp add`, or migrate with `/mcp import`.',
          }
        }

        const results = await Promise.all(
          servers.map(async (server) => ({
            server,
            result: await diagnose(server, signal),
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
