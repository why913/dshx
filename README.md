# dshx

English | [中文](README.zh.md)

**The missing companion CLI for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`).**

Manage MCP servers, skills, and agent memory with one command — every write is preceded by a real connection check, secrets stay out of your config, and your existing Claude Code / Codex setup migrates in one shot. Ships as a CLI, a dsh plugin with native tools for the agent, a `/mcp` command with an interactive card in dsh Web, and a `SKILL.md` so the agent reaches for it on its own.

![How dshx validates an MCP server before writing it into dsh: a stdio command or an HTTP URL goes through dshx, which performs the MCP handshake and tools/list; only a server that answers is written into dsh, while a 403 or crashing server is rejected.](assets/dshx-mcp-flow.webp)

```sh
npm install -g @why913/dshx

dshx mcp add everything -- npx -y @modelcontextprotocol/server-everything
# 连接测试 everything … 通过（2133ms，发现 13 个工具: echo, get-env, …）
# 已写入 ~/.dsh/profiles/web/cordis.patch.yml（id: mcp-everything）
```

`npx` is what downloads and runs the package; dshx's job is to check that the result actually speaks MCP, and to write the config only when it does.

## Why

dsh's MCP client is solid (stdio + streamable-http, auto-reconnect, hot reload) — but the only way to configure it is hand-editing `cordis.patch.yml`. In one timed test, an experienced agent needed **6 min 24 s** to add a single server by hand: finding the file, learning the patch-layer semantics, dodging the `[]`-placeholder YAML trap. Claude Code does the same job in one command.

| | hand-editing | dshx |
|---|---|---|
| Add one server | ~6 min, YAML traps | one command |
| Broken server | discovered at boot, silently mounts zero tools | **refused before writing** (handshake + `tools/list`) |
| Secrets | pasted into YAML | `$VAR` → `!!js process.env.VAR` references |
| Migrating from Claude Code / Codex | re-type everything | one command, or one click |

## Migrating an existing setup

`dshx mcp import` reads `~/.claude.json`, `./.mcp.json` and `~/.codex/config.toml`, previews what it found, and writes nothing until you pass `--yes`. Each server is connection-tested first, so a broken entry never reaches your config.

```text
$ dshx mcp import
发现 12 个可导入的服务器：
  [claude-user] codex            stdio             …\codex.cmd mcp-server
  [claude-user] openai-docs      streamable-http   https://developers.openai.com/mcp
  [claude-user] context7         stdio             …\npx.cmd -y @upstash/context7-mcp@latest
  …
  [codex]       node_repl        stdio             …\node_repl.exe

加 --yes 执行导入（逐个连接测试，通过才写入）

$ dshx mcp import --yes
# 10 written, 2 skipped
```

That run is one real local test on a machine with 12 servers configured across both tools, not a universal benchmark: 10 migrated, and 2 were correctly refused — one endpoint answering `403 Forbidden`, one server crashing on startup — before either could pollute the config.

Secret handling on import is worth stating plainly: values you supply as `$VAR` are stored as environment-variable references, but a source config that already contains a literal token migrates that literal. Check the result if your Claude Code config has inline secrets.

Skills and global memory migrate the same way:

```sh
dshx skill import --yes     # ~/.claude/skills and ./.claude/skills → ~/.dsh/skills
dshx memory import --yes    # ~/.claude/CLAUDE.md + ~/.codex/AGENTS.md → $DSH_HOME/AGENTS.md
```

`memory import` writes into marked blocks, so re-running it updates only its own sections and never touches what you wrote by hand. Project-level `CLAUDE.md` needs no migration — dsh reads it natively.

## In dsh Web

Mounted as a plugin, dshx adds a `/mcp` command whose result renders as an interactive card:

```text
/mcp

  MCP 服务器 · 9/10 连通                                    [全部重测]
   ✓ codex           2 tools · 322ms                           [重测]
   ✓ playwright     24 tools · 7942ms                           [重测]
   ✗ node_repl      连接失败 · 60ms                             [重测]
       MCP error -32000: Connection closed

/mcp import

  可迁移 2 个 · 已管理 10 个                                [全部迁移]
   + openai-docs   claude-user · streamable-http · https://…     [迁移]
   + obsidian      claude-user · stdio · node …\main.js          [迁移]
   = codex         已管理
```

| Form | What it does |
|---|---|
| `/mcp` | check every configured server, one row each |
| `/mcp <server>` | recheck one server and list its tool names |
| `/mcp import` | list what is importable, already filtered against what dshx manages |
| `/mcp import <server>` / `/mcp import all` | migrate, connection-tested first |
| `/mcp help` | the forms above |

The buttons replay the command, so a recheck or an import lands as a fresh card — the command log is append-only, and a settled entry is not dshx's to rewrite. Without the client half installed, the same command still renders as plain text.

**This command only surfaces in dsh Web.** The shipped `headless` CLI forwards its entire positional input to the model, so `dsh --profile headless "/mcp"` reaches the model rather than the command registry. In a terminal, use `dshx mcp …`.

## Install

```sh
npm install -g @why913/dshx        # CLI
```

Optional — mount it as a dsh plugin, which gives the agent five native tools (`mcp_list`, `mcp_add`, `mcp_remove`, `mcp_test`, `mcp_import`) with the same guarantees, plus the `/mcp` command and its card:

```sh
dsh plugin --profile web add @why913/dshx
```

Recommended — install the skill so the agent reaches for dshx without being told the tool names:

```sh
dshx skill add ./skills/dshx        # from a clone, or copy skills/dshx/ into ~/.dsh/skills/
```

dsh hot-watches the skills directory; no restart needed. In one test the agent picked the skill up live, called `mcp_list` / `mcp_test` / `mcp_import` itself, and finished the task in 16 seconds.

Configure the target profile on the plugin row:

```yaml
- id: dshx
  name: '@why913/dshx'
  config:
    profile: web
```

## Commands

```text
dshx mcp add <name> -- <command> [args...]     add a local stdio server
dshx mcp add --transport http <name> <url>     add a remote streamable-http server
dshx mcp list                                  list managed servers
dshx mcp rm <name>                             remove a server
dshx mcp test <name>                           handshake + tool listing, no writes
dshx mcp import [--yes]                        migrate servers from Claude Code / Codex

dshx skill list                                list skills with validity checks
dshx skill add <owner/repo[/subdir] | path>    install a SKILL.md package (source + commit recorded)
dshx skill rm <name>                           remove a dshx-installed skill
dshx skill update <name>                       re-fetch from the recorded source
dshx skill import [--yes]                      migrate skills from ~/.claude/skills

dshx memory import [--yes]                     migrate global memory into $DSH_HOME/AGENTS.md
```

| Flag | Meaning |
|---|---|
| `--profile <name>` | target profile (default `web`) |
| `--global` | write to `$DSH_HOME/cordis.patch.yml` (all profiles) |
| `--env KEY=$VAR` | env var for stdio servers; the `$VAR` form is stored as a reference, not a value |
| `--header 'K: V'` | header for http servers (`$VAR` supported too) |
| `--timeout <ms>` | connection-test timeout (default 30000) |
| `--no-test` | skip the connection test |
| `--force` | overwrite an existing server of the same name |
| `--agents` | install skills into `~/.agents/skills` instead |

## Design guarantees

- **Check before write.** `add` and `import` perform a real MCP handshake plus `tools/list`; an unreachable server is refused, not written. This holds on every path — CLI, agent tool, and card button alike.
- **Idempotent.** Re-adding an existing `serverName` fails loudly (`--force` to replace). `rm` only ever touches rows dshx created.
- **Comment-preserving YAML.** Your `cordis.patch.yml` comments survive every edit, and removing the last server restores the pristine `[]` placeholder instead of leaving a file dsh can't load.
- **No secrets written.** `$VAR`-form env/header values become `!!js process.env.VAR` references, dsh's own idiom.
- **Never restarts anything.** Changes apply on the next dsh reload; dshx says so instead of killing your sessions.
- **Skill validity checked before install.** A missing `name`/`description`, a non-kebab-case name, or the old `disableModelInvocation` camelCase key is refused rather than silently failing to load inside dsh.

## Limitations

- **dsh's live connection state is not visible to third-party plugins.** `/mcp` opens its own diagnostic connection and reports that; it cannot show dsh's actual runtime connection, reconnect state, or drive an OAuth flow.
- **Slash commands are Web-only** (see above).
- **No OAuth-authenticated MCP servers.** dsh exposes no supported API for it yet.
- **Config edits need a dsh reload** to take effect. dshx never restarts anything for you.
- **Editing one field of an existing server** means re-adding it with `--force`.

## Roadmap

- `/dshx migrate`: skills and global memory alongside MCP servers in one card
- Skill/memory management as model-facing plugin tools (`skill_add`, `memory_import`, …)
- OAuth-authenticated MCP servers, once dsh exposes an API for it (for a Web-UI approach see [dsh-mcp-manager](https://github.com/hyqhyq3/dsh-mcp-manager))

## Compatibility

DeepSeek Harness is in developer preview and its internals change fast. dshx sticks to documented surfaces — patch files, the `@deepseek-ai/dsh-mcp-client` config schema, `ctx.commands`, and the `conversation.chat.commandview` slot — and is tested against `@deepseek-ai/dsh` `0.1.0-rc.6`. `@deepseek-ai/dsh-tools` is a peer dependency, supplied by the host. Node ≥ 22.19.

An unofficial community project, not affiliated with DeepSeek.

## License

[MIT](LICENSE)
