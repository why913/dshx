/**
 * Skill management: install SKILL.md packages into dsh's skill directories,
 * with provenance records (`.dshx.json`) so `update` can re-fetch the source.
 *
 * dsh scans (highest priority first): <project>/.dsh/skills, <project>/.agents/skills,
 * $DSH_HOME/skills, $DSH_AGENTS_HOME/skills (~/.agents/skills, shared with the
 * Claude Code ecosystem). We install to $DSH_HOME/skills by default.
 * The SKILL.md format is Claude Code-compatible: YAML frontmatter with
 * required `name` + `description`.
 */
import { cp, mkdir, readFile, readdir, rm, writeFile, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, basename } from 'node:path'
import { spawn } from 'node:child_process'
import YAML from 'yaml'
import { dshHome } from './core.js'

export const RECORD_FILE = '.dshx.json'
const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/

export function skillsDir({ agents = false } = {}) {
  return agents
    ? join(process.env.DSH_AGENTS_HOME ?? join(homedir(), '.agents'), 'skills')
    : join(dshHome(), 'skills')
}

/** Parse and validate one SKILL.md; returns {name, description, problems[], warnings[]}. */
export async function inspectSkill(dir) {
  const file = join(dir, 'SKILL.md')
  const problems = []
  const warnings = []
  if (!existsSync(file)) return { problems: ['缺少 SKILL.md'], warnings }
  const text = await readFile(file, 'utf8')
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!m) return { problems: ['缺少 YAML frontmatter'], warnings }
  let meta
  try { meta = YAML.parse(m[1]) } catch (e) { return { problems: [`frontmatter 解析失败: ${e.message}`], warnings } }
  const { name, description } = meta ?? {}
  if (!name) problems.push('frontmatter 缺少 name')
  else if (!NAME_RE.test(name)) problems.push(`name 不是 kebab-case: ${name}`)
  if (!description) problems.push('frontmatter 缺少 description')
  else if (description.length > 500) warnings.push(`description 超过 500 字符（${description.length}），目录展示会被截断`)
  if (meta?.disableModelInvocation !== undefined) problems.push('用了旧驼峰键 disableModelInvocation，dsh 会拒绝加载（应为 disable-model-invocation）')
  return { name, description, problems, warnings }
}

async function readRecord(dir) {
  try { return JSON.parse(await readFile(join(dir, RECORD_FILE), 'utf8')) } catch { return null }
}

/** List skills in a directory with validity and provenance. */
export async function listSkills({ agents = false } = {}) {
  const dir = skillsDir({ agents })
  if (!existsSync(dir)) return { dir, skills: [] }
  const skills = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const path = join(dir, entry.name)
    const info = await inspectSkill(path)
    const record = await readRecord(path)
    skills.push({ dirName: entry.name, path, ...info, source: record?.source, commit: record?.commit })
  }
  return { dir, skills }
}

function git(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], shell: false })
    let out = '', err = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('close', (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(err.trim() || `git ${args[0]} 失败`))))
    child.on('error', reject)
  })
}

/**
 * Resolve an install source. Accepted forms:
 *   owner/repo                     — skill at repo root or repo/skills/<one>
 *   owner/repo/sub/path            — skill directory inside the repo
 *   https://github.com/owner/repo(/tree/branch/sub/path)
 *   a local directory path
 */
export function parseSource(source) {
  if (existsSync(source)) return { kind: 'local', path: source }
  const url = source.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?(?:\/tree\/[^/]+\/(.+))?\/?$/)
  if (url) return { kind: 'github', repo: `${url[1]}/${url[2]}`, subpath: url[3] }
  const short = source.match(/^([\w.-]+)\/([\w.-]+)(?:\/(.+))?$/)
  if (short) return { kind: 'github', repo: `${short[1]}/${short[2]}`, subpath: short[3] }
  throw new Error(`看不懂的来源: ${source}（支持 owner/repo、owner/repo/子目录、GitHub URL、本地路径）`)
}

/** Clone a repo shallowly; returns {root, commit, cleanup}. */
async function fetchRepo(repo) {
  const tmp = join(tmpdir(), `dshx-skill-${Date.now()}`)
  await git(['clone', '--depth', '1', `https://github.com/${repo}.git`, tmp])
  const commit = await git(['rev-parse', 'HEAD'], tmp)
  return { root: tmp, commit, cleanup: () => rm(tmp, { recursive: true, force: true }) }
}

/** Find the skill directory inside a fetched tree. */
async function locateSkillDir(root, subpath) {
  if (subpath) {
    const dir = join(root, subpath)
    if (!existsSync(join(dir, 'SKILL.md'))) throw new Error(`${subpath} 下没有 SKILL.md`)
    return dir
  }
  if (existsSync(join(root, 'SKILL.md'))) return root
  // Common convention: a skills/ folder with one or more skill dirs.
  const skillsRoot = join(root, 'skills')
  if (existsSync(skillsRoot)) {
    const dirs = (await readdir(skillsRoot, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && existsSync(join(skillsRoot, e.name, 'SKILL.md')))
    if (dirs.length === 1) return join(skillsRoot, dirs[0].name)
    if (dirs.length > 1) throw new Error(`仓库里有多个 skill（${dirs.map((d) => d.name).join(', ')}），用 owner/repo/skills/<名字> 指定一个`)
  }
  throw new Error('仓库里没找到 SKILL.md（根目录和 skills/ 下都没有）')
}

async function installDir(srcDir, { force = false, agents = false, record } = {}) {
  const info = await inspectSkill(srcDir)
  if (info.problems.length) throw new Error(`skill 校验不通过：\n  - ${info.problems.join('\n  - ')}`)
  const destRoot = skillsDir({ agents })
  await mkdir(destRoot, { recursive: true })
  const dest = join(destRoot, info.name)
  if (existsSync(dest) && !force) throw new Error(`${dest} 已存在，用 --force 覆盖`)
  await rm(dest, { recursive: true, force: true })
  await cp(srcDir, dest, { recursive: true })
  if (record) await writeFile(join(dest, RECORD_FILE), JSON.stringify({ ...record, installedAt: new Date().toISOString() }, null, 2))
  return { name: info.name, dest, description: info.description, warnings: info.warnings }
}

/** Install one skill from a source spec. */
export async function addSkill(source, opts = {}) {
  const parsed = parseSource(source)
  if (parsed.kind === 'local') {
    return installDir(parsed.path, { ...opts, record: { source: 'local:' + parsed.path } })
  }
  const { root, commit, cleanup } = await fetchRepo(parsed.repo)
  try {
    const dir = await locateSkillDir(root, parsed.subpath)
    return await installDir(dir, {
      ...opts,
      record: { source: parsed.repo, subpath: parsed.subpath, commit },
    })
  } finally {
    await cleanup()
  }
}

/** Remove one installed skill (only dshx-managed ones unless force). */
export async function removeSkill(name, { force = false, agents = false } = {}) {
  const dir = join(skillsDir({ agents }), name)
  if (!existsSync(dir)) throw new Error(`没找到 skill: ${dir}`)
  if (!(await readRecord(dir)) && !force) {
    throw new Error(`${name} 不是 dshx 装的（没有 ${RECORD_FILE}），确定要删就加 --force`)
  }
  await rm(dir, { recursive: true, force: true })
  return { name, dir }
}

/** Re-fetch a skill from its recorded source. */
export async function updateSkill(name, { agents = false } = {}) {
  const dir = join(skillsDir({ agents }), name)
  const record = await readRecord(dir)
  if (!record) throw new Error(`${name} 没有来源记录（不是 dshx 装的），无法更新`)
  if (record.source.startsWith('local:')) {
    const src = record.source.slice(6)
    const r = await installDir(src, { force: true, agents, record })
    return { ...r, updated: true, from: 'local' }
  }
  const { root, commit, cleanup } = await fetchRepo(record.source)
  try {
    if (commit === record.commit) return { name, updated: false, commit }
    const srcDir = await locateSkillDir(root, record.subpath)
    const r = await installDir(srcDir, { force: true, agents, record: { ...record, commit } })
    return { ...r, updated: true, oldCommit: record.commit, commit }
  } finally {
    await cleanup()
  }
}

/** Discover Claude Code skills that could be migrated. */
export async function discoverClaudeSkills() {
  const roots = [
    { source: 'claude-user', dir: join(homedir(), '.claude', 'skills') },
    { source: 'claude-project', dir: join(process.cwd(), '.claude', 'skills') },
  ]
  const found = []
  for (const { source, dir } of roots) {
    if (!existsSync(dir)) continue
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const path = join(dir, entry.name)
      const info = await inspectSkill(path)
      const size = await dirSizeKb(path)
      found.push({ source, path, dirName: entry.name, sizeKb: size, ...info })
    }
  }
  return found
}

async function dirSizeKb(dir, budget = { n: 0 }) {
  let total = 0
  if (budget.n > 2000) return total // don't crawl monster dirs forever
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    budget.n++
    const p = join(dir, entry.name)
    if (entry.isDirectory()) total += await dirSizeKb(p, budget)
    else total += (await stat(p)).size
  }
  return Math.round(total / 1024)
}

/** Migrate discovered Claude Code skills into the dsh skills dir. */
export async function importClaudeSkills({ force = false, agents = false } = {}) {
  const found = await discoverClaudeSkills()
  const results = []
  for (const skill of found) {
    if (skill.problems.length) {
      results.push({ name: skill.dirName, status: 'skip', reason: skill.problems.join('; ') })
      continue
    }
    try {
      const r = await installDir(skill.path, { force, agents, record: { source: 'local:' + skill.path } })
      results.push({ name: r.name, status: 'ok' })
    } catch (e) {
      results.push({ name: skill.dirName, status: 'skip', reason: e.message })
    }
  }
  return results
}
