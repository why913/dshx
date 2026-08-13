#!/usr/bin/env node
/**
 * dshx — the missing companion CLI for DeepSeek Harness.
 * Command groups: `mcp` today; `skill` planned.
 */
import { parseArgs } from 'node:util'
import {
  addServer, listServers, removeServer, patchPath, listProfiles, validateServer,
} from '../lib/core.js'
import { testServer } from '../lib/connect-test.js'
import { importAll } from '../lib/import.js'

const HELP = `dshx — DeepSeek Harness 的伴随 CLI

用法:
  dshx mcp add <name> -- <command> [args...]     添加本地 stdio 服务器
  dshx mcp add --transport http <name> <url>     添加远程 streamable-http 服务器
  dshx mcp list                                  列出已管理的服务器
  dshx mcp rm <name>                             删除服务器
  dshx mcp test <name>                           连接测试（不改配置）
  dshx mcp import [--from claude|codex|all]      从 Claude Code / Codex 一键迁移

通用选项:
  --profile <name>   目标 profile（默认 web）
  --global           写入 $DSH_HOME/cordis.patch.yml（所有 profile 生效）
  --env KEY=$VAR     环境变量（$VAR 形式写成 !!js 引用，密钥不进文件）
  --header 'K: V'    http 请求头（值同样支持 $VAR）
  --timeout <ms>     连接测试超时（默认 30000）
  --no-test          跳过写入前的连接测试
  --force            覆盖同名服务器
`

function splitKv(pairs, sep = '=') {
  const out = {}
  for (const p of pairs ?? []) {
    const i = p.indexOf(sep)
    if (i < 0) throw new Error(`格式应为 KEY${sep}VALUE: ${p}`)
    out[p.slice(0, i).trim()] = p.slice(i + 1).trim()
  }
  return out
}

async function main() {
  const rawArgs = process.argv.slice(2)
  const ddIdx = rawArgs.indexOf('--')
  const cmdTail = ddIdx >= 0 ? rawArgs.slice(ddIdx + 1) : []
  const ownArgs = ddIdx >= 0 ? rawArgs.slice(0, ddIdx) : rawArgs

  const { values, positionals } = parseArgs({
    args: ownArgs,
    allowPositionals: true,
    options: {
      transport: { type: 'string' },
      profile: { type: 'string', default: 'web' },
      global: { type: 'boolean', default: false },
      env: { type: 'string', multiple: true },
      header: { type: 'string', multiple: true },
      cwd: { type: 'string' },
      timeout: { type: 'string' },
      'no-test': { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      from: { type: 'string', default: 'all' },
      yes: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })
  const [group, command, ...rest] = positionals
  if (values.help || !group) { console.log(HELP); return }
  if (group !== 'mcp') {
    console.log(HELP)
    throw new Error(`未知命令组: ${group}（目前支持: mcp）`)
  }
  const scope = { profile: values.profile, global: values.global }
  const timeoutMs = values.timeout ? Number(values.timeout) : 30000
  const runTest = !values['no-test']

  if (command === 'add') {
    const [name, maybeUrl] = rest
    if (!name) throw new Error('用法: dshx mcp add <name> -- <command> [args...]')
    const isHttp = ['http', 'streamable-http'].includes(values.transport ?? (maybeUrl && !cmdTail.length ? 'http' : 'stdio'))
    const server = isHttp
      ? { serverName: name, transport: 'streamable-http', url: maybeUrl, headers: splitKv(values.header, ':') }
      : { serverName: name, transport: 'stdio', command: cmdTail[0], args: cmdTail.slice(1), cwd: values.cwd, env: splitKv(values.env) }
    validateServer(server)

    if (runTest) {
      process.stdout.write(`连接测试 ${name} …`)
      const t = await testServer(server, { timeoutMs })
      if (!t.ok) {
        console.log(' 失败')
        console.error(`\n连不上这个服务器：${t.error}\n没有写入任何配置。排除问题后重试，或用 --no-test 强行写入。`)
        process.exitCode = 1
        return
      }
      console.log(` 通过（${t.elapsedMs}ms，发现 ${t.tools.length} 个工具: ${t.tools.slice(0, 8).join(', ')}${t.tools.length > 8 ? '…' : ''}）`)
    }
    const r = await addServer(server, { force: values.force, ...scope })
    console.log(`${r.replaced ? '已更新' : '已写入'} ${r.file}（id: ${r.id}）`)
    console.log('重启 dsh（或重载该 profile）后生效；可用 `npx @deepseek-ai/dsh --profile ' + values.profile + ' --dump-config` 验证。')
    return
  }

  if (command === 'list') {
    const { file, servers } = await listServers(scope)
    if (!servers.length) {
      console.log(`（${file} 中没有由 dsh-mcp 管理的服务器）`)
      const profiles = listProfiles()
      if (profiles.length) console.log(`可用 profile: ${profiles.join(', ')}`)
      return
    }
    for (const s of servers) {
      const target = s.transport === 'stdio' ? [s.command, ...(s.args ?? [])].join(' ') : s.url
      console.log(`${s.serverName}\t${s.transport}\t${target}`)
    }
    return
  }

  if (command === 'rm' || command === 'remove') {
    const [name] = rest
    if (!name) throw new Error('用法: dsh-mcp rm <name>')
    const r = await removeServer(name, scope)
    console.log(`已从 ${r.file} 移除 ${r.id}`)
    return
  }

  if (command === 'test') {
    const [name] = rest
    if (!name) throw new Error('用法: dsh-mcp test <name>')
    const { servers } = await listServers(scope)
    const server = servers.find((s) => s.serverName === name)
    if (!server) throw new Error(`没找到 serverName "${name}"，先 dsh-mcp list 看看`)
    const t = await testServer(server, { timeoutMs })
    if (t.ok) console.log(`通过（${t.elapsedMs}ms）：${t.tools.length} 个工具\n${t.tools.map((n) => '  - ' + n).join('\n')}`)
    else { console.error(`失败（${t.elapsedMs}ms）：${t.error}`); process.exitCode = 1 }
    return
  }

  if (command === 'import') {
    const { merged } = await importAll()
    const wanted = values.from === 'all' ? merged : merged.filter((s) => s.source.startsWith(values.from))
    if (!wanted.length) { console.log('没有发现可导入的 MCP 服务器配置。'); return }
    console.log(`发现 ${wanted.length} 个可导入的服务器：`)
    for (const s of wanted) {
      const target = s.transport === 'stdio' ? [s.command, ...(s.args ?? [])].join(' ') : s.url
      console.log(`  [${s.source}] ${s.serverName}  ${s.transport}  ${target}`)
    }
    if (!values.yes) {
      console.log('\n加 --yes 执行导入（逐个连接测试，通过才写入；密钥值会以明文迁移，除非原配置就是环境变量引用）。')
      return
    }
    let ok = 0, fail = 0
    for (const s of wanted) {
      process.stdout.write(`${s.serverName} … `)
      if (runTest) {
        const t = await testServer(s, { timeoutMs })
        if (!t.ok) { console.log(`跳过（连接失败: ${t.error}）`); fail++; continue }
      }
      try {
        await addServer(s, { force: values.force, ...scope })
        console.log('已写入'); ok++
      } catch (e) {
        console.log(`跳过（${e.message}）`); fail++
      }
    }
    console.log(`\n完成：${ok} 个写入，${fail} 个跳过。重启 dsh 生效。`)
    return
  }

  console.log(HELP)
  throw new Error(`未知命令: ${command}`)
}

main().catch((e) => {
  console.error(e.message ?? e)
  process.exitCode = 1
})
