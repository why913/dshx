/**
 * Dry-run connection test: handshake with an MCP server and list its tools,
 * without touching any dsh config. Mirrors what dsh-mcp-client will do at boot.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

/** Resolve `$VAR` references against the current process env (test-time only). */
function resolveEnvRefs(obj) {
  if (!obj) return undefined
  const out = {}
  for (const [k, v] of Object.entries(obj)) {
    out[k] = typeof v === 'string' && v.startsWith('$') ? (process.env[v.slice(1)] ?? '') : v
  }
  return out
}

export async function testServer(server, { timeoutMs = 30000 } = {}) {
  const client = new Client({ name: 'dshx', version: '0.1.0' })
  let transport
  if (server.transport === 'stdio') {
    transport = new StdioClientTransport({
      command: server.command,
      args: server.args ?? [],
      cwd: server.cwd,
      // Windows: let cmd-shim launchers like `npx` resolve through the shell.
      ...(process.platform === 'win32' ? { shell: true } : {}),
      env: { ...process.env, ...resolveEnvRefs(server.env) },
      stderr: 'ignore',
    })
  } else {
    transport = new StreamableHTTPClientTransport(new URL(server.url), {
      requestInit: { headers: resolveEnvRefs(server.headers) },
    })
  }
  const started = Date.now()
  const timer = new Promise((_, reject) =>
    setTimeout(() => reject(new Error(`连接超时（${timeoutMs}ms）`)), timeoutMs).unref?.())
  try {
    await Promise.race([client.connect(transport), timer])
    const { tools } = await Promise.race([client.listTools(), timer])
    return {
      ok: true,
      elapsedMs: Date.now() - started,
      tools: tools.map((t) => t.name),
    }
  } catch (error) {
    return { ok: false, elapsedMs: Date.now() - started, error: String(error?.message ?? error) }
  } finally {
    await client.close().catch(() => {})
  }
}
