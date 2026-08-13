/**
 * Core: locate dsh patch files and edit MCP client rows in them.
 *
 * All mutations go through the YAML Document API so user comments survive.
 * The rows we manage are `@deepseek-ai/dsh-mcp-client` plugin entries with
 * ids of the form `mcp-<serverName>`, appended as our own `- insert:` patch
 * entries. We never touch rows we did not create.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import YAML from 'yaml'

export const MCP_CLIENT_PKG = '@deepseek-ai/dsh-mcp-client'
export const SERVER_NAME_RE = /^[A-Za-z0-9_-]{1,32}$/

export function dshHome() {
  return process.env.DSH_HOME ?? join(homedir(), '.dsh')
}

/** Resolve the patch file this command operates on. */
export function patchPath({ profile = 'web', global: isGlobal = false } = {}) {
  return isGlobal
    ? join(dshHome(), 'cordis.patch.yml')
    : join(dshHome(), 'profiles', profile, 'cordis.patch.yml')
}

export function listProfiles() {
  const dir = join(dshHome(), 'profiles')
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== 'node_modules')
    .filter((d) => existsSync(join(dir, d.name, 'cordis.patch.yml')))
    .map((d) => d.name)
}

/** Validate a server config before it is written anywhere. Throws on problems. */
export function validateServer(server) {
  const { serverName, transport } = server
  if (!SERVER_NAME_RE.test(serverName ?? '')) {
    throw new Error(`serverName 必须匹配 ${SERVER_NAME_RE}（收到: ${JSON.stringify(serverName)}）`)
  }
  if (transport === 'stdio') {
    if (!server.command) throw new Error('stdio transport 需要 command')
  } else if (transport === 'streamable-http') {
    if (!server.url) throw new Error('streamable-http transport 需要 url')
    try { new URL(server.url) } catch { throw new Error(`url 不合法: ${server.url}`) }
  } else {
    throw new Error(`transport 必须是 "stdio" 或 "streamable-http"（收到: ${JSON.stringify(transport)}）`)
  }
}

async function loadDoc(file) {
  if (!existsSync(file)) {
    throw new Error(`找不到补丁文件: ${file}\n（用 --profile 指定 profile，或先运行一次 dsh 让它初始化）`)
  }
  const text = await readFile(file, 'utf8')
  const doc = YAML.parseDocument(text)
  if (doc.errors.length) {
    throw new Error(`补丁文件 YAML 解析失败: ${file}\n${doc.errors[0].message}`)
  }
  return doc
}

/** Ensure doc root is a block sequence (handles the empty `[]` placeholder). */
function rootSeq(doc) {
  if (!YAML.isSeq(doc.contents)) {
    const seq = new YAML.YAMLSeq()
    // Keep the header comment that was attached to the old `[]` node.
    if (doc.contents && doc.contents.commentBefore) seq.commentBefore = doc.contents.commentBefore
    doc.contents = seq
  }
  doc.contents.flow = false
  return doc.contents
}

/** Collect every mcp-client row in the document: {entry, insertSeq, row}. */
function mcpRows(doc) {
  const rows = []
  if (!YAML.isSeq(doc.contents)) return rows
  for (const entry of doc.contents.items) {
    if (!YAML.isMap(entry)) continue
    const insert = entry.get('insert')
    if (!YAML.isSeq(insert)) continue
    for (const row of insert.items) {
      if (YAML.isMap(row) && row.get('name') === MCP_CLIENT_PKG) {
        rows.push({ entry, insertSeq: insert, row })
      }
    }
  }
  return rows
}

function rowToServer(row) {
  const config = row.get('config')
  const js = YAML.isMap(config) ? config.toJSON() : {}
  return { id: row.get('id'), ...js }
}

/** List MCP servers managed in one patch file. */
export async function listServers(opts) {
  const file = patchPath(opts)
  if (!existsSync(file)) return { file, servers: [] }
  const doc = await loadDoc(file)
  return { file, servers: mcpRows(doc).map(({ row }) => rowToServer(row)) }
}

/**
 * Build the YAML node for one server row. `env` values given as `$VARNAME`
 * become `!!js process.env.VARNAME` references so no secret lands in the file.
 */
function buildRowNode(doc, server) {
  const { serverName, transport } = server
  const config = { serverName, transport }
  if (transport === 'stdio') {
    config.command = server.command
    if (server.args?.length) config.args = server.args
    if (server.cwd) config.cwd = server.cwd
  } else {
    config.url = server.url
  }
  if (server.toolCallTimeoutMs) config.toolCallTimeoutMs = server.toolCallTimeoutMs
  const node = doc.createNode({ id: `mcp-${serverName}`, name: MCP_CLIENT_PKG, config })

  const configNode = node.get('config')
  const addTaggedMap = (key, obj) => {
    if (!obj || !Object.keys(obj).length) return
    const map = doc.createNode({})
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === 'string' && v.startsWith('$') && SERVER_NAME_RE.test(v.slice(1))) {
        const ref = doc.createNode(`process.env.${v.slice(1)}`)
        ref.tag = '!!js'
        map.set(k, ref)
      } else {
        map.set(k, doc.createNode(v))
      }
    }
    configNode.set(key, map)
  }
  addTaggedMap('env', server.env)
  addTaggedMap('headers', server.headers)
  return node
}

/**
 * Add (or with `force`, replace) one server. Idempotent: a serverName that
 * already exists in this file fails loudly unless `force` is set.
 */
export async function addServer(server, { force = false, ...opts } = {}) {
  validateServer(server)
  const file = patchPath(opts)
  const doc = await loadDoc(file)
  const existing = mcpRows(doc).find(({ row }) => {
    const cfg = row.get('config')
    return YAML.isMap(cfg) && cfg.get('serverName') === server.serverName
  })
  if (existing && !force) {
    throw new Error(`serverName "${server.serverName}" 已存在于 ${file}；用 --force 覆盖`)
  }
  const node = buildRowNode(doc, server)
  if (existing) {
    const idx = existing.insertSeq.items.indexOf(existing.row)
    existing.insertSeq.items[idx] = node
  } else {
    // Reuse the insert-list we already manage, else append a fresh `- insert:` entry.
    const ours = mcpRows(doc).at(-1)
    if (ours) ours.insertSeq.items.push(node)
    else rootSeq(doc).items.push(withInsert(doc, node))
  }
  await writeFile(file, doc.toString({ lineWidth: 0 }), 'utf8')
  return { file, id: `mcp-${server.serverName}`, replaced: !!existing }
}

function withInsert(doc, rowNode) {
  const entry = doc.createNode({ insert: [] })
  entry.get('insert').items.push(rowNode)
  return entry
}

/** Remove one managed server row by serverName. */
export async function removeServer(serverName, opts = {}) {
  const file = patchPath(opts)
  const doc = await loadDoc(file)
  const hit = mcpRows(doc).find(({ row }) => {
    const cfg = row.get('config')
    return YAML.isMap(cfg) && cfg.get('serverName') === serverName
  })
  if (!hit) throw new Error(`没找到 serverName "${serverName}"（文件: ${file}）`)
  hit.insertSeq.items.splice(hit.insertSeq.items.indexOf(hit.row), 1)
  if (hit.insertSeq.items.length === 0) {
    const root = doc.contents
    // The file's header comment may ride on the entry being removed (it was
    // the first block); keep it wherever it lives.
    const headerComment = hit.entry.commentBefore ?? root.commentBefore
    root.items.splice(root.items.indexOf(hit.entry), 1)
    if (root.items.length === 0) {
      // Restore the pristine `[]` placeholder so the file stays load-valid.
      const empty = new YAML.YAMLSeq()
      empty.flow = true
      empty.commentBefore = headerComment
      doc.contents = empty
    }
  }
  await writeFile(file, doc.toString({ lineWidth: 0 }), 'utf8')
  return { file, id: `mcp-${serverName}` }
}
