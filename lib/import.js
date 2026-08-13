/**
 * Import MCP server definitions from Claude Code and Codex configs.
 * Returns normalized server objects; the caller decides what to write.
 */
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parse as parseToml } from 'smol-toml'

/** Normalize one Claude-style entry ({command,args,env} | {type,url,headers}). */
function fromClaudeEntry(name, entry) {
  const type = entry.type ?? (entry.url ? 'http' : 'stdio')
  if (type === 'stdio') {
    return {
      serverName: name, transport: 'stdio',
      command: entry.command, args: entry.args ?? [], env: entry.env,
    }
  }
  if (type === 'http' || type === 'sse') {
    // dsh only speaks streamable-http; import sse entries as http and let the
    // dry-run test tell the user whether the endpoint accepts it.
    return { serverName: name, transport: 'streamable-http', url: entry.url, headers: entry.headers, _sourceType: type }
  }
  return null
}

/** ~/.claude.json — user-level servers plus per-project sections. */
export async function importClaudeUser() {
  const file = join(homedir(), '.claude.json')
  if (!existsSync(file)) return { file, servers: [] }
  const json = JSON.parse(await readFile(file, 'utf8'))
  const servers = []
  for (const [name, entry] of Object.entries(json.mcpServers ?? {})) {
    const s = fromClaudeEntry(name, entry)
    if (s) servers.push(s)
  }
  return { file, servers }
}

/** <project>/.mcp.json — Claude Code project-shared servers. */
export async function importClaudeProject(dir = process.cwd()) {
  const file = resolve(dir, '.mcp.json')
  if (!existsSync(file)) return { file, servers: [] }
  const json = JSON.parse(await readFile(file, 'utf8'))
  const servers = []
  for (const [name, entry] of Object.entries(json.mcpServers ?? {})) {
    const s = fromClaudeEntry(name, entry)
    if (s) servers.push(s)
  }
  return { file, servers }
}

/** ~/.codex/config.toml — [mcp_servers.<name>] tables. */
export async function importCodex() {
  const file = join(homedir(), '.codex', 'config.toml')
  if (!existsSync(file)) return { file, servers: [] }
  const toml = parseToml(await readFile(file, 'utf8'))
  const servers = []
  for (const [name, entry] of Object.entries(toml.mcp_servers ?? {})) {
    if (entry.command) {
      servers.push({
        serverName: name, transport: 'stdio',
        command: entry.command, args: entry.args ?? [], env: entry.env,
      })
    } else if (entry.url) {
      servers.push({ serverName: name, transport: 'streamable-http', url: entry.url })
    }
  }
  return { file, servers }
}

/** MCP serverName must match dsh's `[A-Za-z0-9_-]{1,32}`; sanitize imports. */
export function sanitizeName(name) {
  const cleaned = name.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 32)
  return cleaned || 'imported'
}

export async function importAll({ projectDir } = {}) {
  const sources = [
    { source: 'claude-user', ...(await importClaudeUser()) },
    { source: 'claude-project', ...(await importClaudeProject(projectDir)) },
    { source: 'codex', ...(await importCodex()) },
  ]
  // Later sources do not override earlier ones; first occurrence of a name wins.
  const seen = new Set()
  const merged = []
  for (const src of sources) {
    for (const server of src.servers) {
      const name = sanitizeName(server.serverName)
      if (seen.has(name)) continue
      seen.add(name)
      merged.push({ ...server, serverName: name, source: src.source, sourceFile: src.file })
    }
  }
  return { sources, merged }
}
