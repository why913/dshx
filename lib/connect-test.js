/**
 * Dry-run connection test: handshake with an MCP server and list its tools,
 * without touching any dsh config. Mirrors what dsh-mcp-client will do at boot.
 */
import { execFile } from 'node:child_process'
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

function terminateProcess(pid) {
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      execFile(
        'taskkill.exe',
        ['/PID', String(pid), '/T', '/F'],
        { windowsHide: true },
        () => resolve(),
      )
    })
  }
  try { process.kill(pid, 'SIGTERM') } catch {}
  return Promise.resolve()
}

export async function testServer(server, { timeoutMs = 30000, signal } = {}) {
  const started = Date.now()
  let client
  let transport
  try {
    client = new Client({ name: 'dshx', version: '0.1.0' })
    if (server.transport === 'stdio') {
      // The SDK spawns through cross-spawn, which already resolves Windows
      // cmd-shim launchers like `npx` — no shell option needed (it hardcodes
      // one and ignores ours anyway).
      transport = new StdioClientTransport({
        command: server.command,
        args: server.args ?? [],
        cwd: server.cwd,
        env: { ...process.env, ...resolveEnvRefs(server.env) },
        stderr: 'ignore',
      })
    } else {
      transport = new StreamableHTTPClientTransport(new URL(server.url), {
        requestInit: { headers: resolveEnvRefs(server.headers) },
      })
    }
  } catch (error) {
    return { ok: false, elapsedMs: Date.now() - started, error: String(error?.message ?? error) }
  }
  let closePromise
  const close = (cancel = false) => {
    const pid = cancel && transport instanceof StdioClientTransport ? transport.pid : null
    closePromise ??= (async () => {
      if (pid !== null) await terminateProcess(pid)
      await client.close().catch(() => {})
    })()
    return closePromise
  }

  let rejectStop
  let stopped = false
  const stop = new Promise((_, reject) => { rejectStop = reject })
  const cancel = (error) => {
    if (stopped) return
    stopped = true
    void close(true)
    rejectStop(error)
  }
  const timeout = setTimeout(
    () => cancel(new Error(`连接超时（${timeoutMs}ms）`)),
    timeoutMs,
  )
  timeout.unref?.()

  const abortError = () => {
    if (signal?.reason instanceof Error) return signal.reason
    return new Error(signal?.reason === undefined ? '连接测试已取消' : String(signal.reason))
  }
  const onAbort = () => cancel(abortError())
  if (signal && !signal.aborted) signal.addEventListener('abort', onAbort, { once: true })

  try {
    if (signal?.aborted) throw abortError()
    await Promise.race([client.connect(transport), stop])
    const { tools } = await Promise.race([client.listTools(), stop])
    return {
      ok: true,
      elapsedMs: Date.now() - started,
      tools: tools.map((t) => t.name),
    }
  } catch (error) {
    return { ok: false, elapsedMs: Date.now() - started, error: String(error?.message ?? error) }
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', onAbort)
    await close()
  }
}
