/**
 * Memory migration: bring agent instructions from other harnesses into dsh.
 *
 * dsh reads agent instructions from an AGENTS.md chain: $DSH_HOME/AGENTS.md
 * (user-global) then project files. Project-level CLAUDE.md is already read
 * by dsh directly, so only USER-GLOBAL memory needs migrating:
 *   - Claude Code: ~/.claude/CLAUDE.md
 *   - Codex:       ~/.codex/AGENTS.md
 *
 * We write each source into $DSH_HOME/AGENTS.md between labelled markers, so
 * re-running import replaces our own blocks and never touches hand-written
 * content outside them.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { dshHome } from './core.js'

const SOURCES = [
  { id: 'claude-global', label: 'Claude Code 全局记忆 (~/.claude/CLAUDE.md)', file: () => join(homedir(), '.claude', 'CLAUDE.md') },
  { id: 'codex-global', label: 'Codex 全局指令 (~/.codex/AGENTS.md)', file: () => join(homedir(), '.codex', 'AGENTS.md') },
]

export function targetPath() {
  return join(dshHome(), 'AGENTS.md')
}

export async function discoverMemory() {
  const found = []
  for (const s of SOURCES) {
    const file = s.file()
    if (!existsSync(file)) continue
    const text = await readFile(file, 'utf8')
    found.push({ id: s.id, label: s.label, file, chars: text.length, text })
  }
  return found
}

const begin = (id) => `<!-- dshx:begin ${id} -->`
const end = (id) => `<!-- dshx:end ${id} -->`

/** Insert or replace one labelled block in the target document. */
function upsertBlock(doc, id, body) {
  const block = `${begin(id)}\n${body.trim()}\n${end(id)}`
  const re = new RegExp(`${begin(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${end(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)
  if (re.test(doc)) return doc.replace(re, block)
  return (doc.trim() ? doc.trimEnd() + '\n\n' : '') + block + '\n'
}

/** Migrate discovered sources into $DSH_HOME/AGENTS.md. Idempotent. */
export async function importMemory({ only } = {}) {
  const found = (await discoverMemory()).filter((s) => !only || only.includes(s.id))
  if (!found.length) return { target: targetPath(), imported: [] }
  const target = targetPath()
  let doc = existsSync(target) ? await readFile(target, 'utf8') : ''
  for (const s of found) {
    const header = `> 由 dshx 从 ${s.file} 迁移（重跑 \`dshx memory import\` 会更新本段，别手改段内内容）`
    doc = upsertBlock(doc, s.id, `${header}\n\n${s.text}`)
  }
  await writeFile(target, doc, 'utf8')
  return { target, imported: found.map((s) => ({ id: s.id, file: s.file, chars: s.chars })) }
}
