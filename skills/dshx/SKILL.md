---
name: dshx
description: Manage MCP servers for this DeepSeek Harness installation with the dshx CLI — add/list/remove/test servers with a dry-run connection check, and import servers in bulk from the user's Claude Code / Codex configs. Use when the user asks to add, remove, inspect, migrate, or debug MCP servers/tools.
---

# dshx — MCP server manager for dsh

dshx is a companion CLI for DeepSeek Harness. It safely edits dsh's
`cordis.patch.yml` (comment-preserving, idempotent, secret-safe) so you never
have to hand-edit YAML for MCP configuration. Prefer it over editing config
files directly.

Run it through the shell tool:

```sh
dshx mcp <verb> ...
# if not on PATH, try: npx -y @why913/dshx mcp <verb> ...
```

## Commands

| Command | What it does |
|---|---|
| `dshx mcp list` | List managed MCP servers in the current profile |
| `dshx mcp add <name> -- <cmd> [args...]` | Add a local stdio server; **connection-tested before writing** — if unreachable, nothing is written |
| `dshx mcp add --transport http <name> <url> [--header 'K: V']` | Add a remote streamable-http server |
| `dshx mcp rm <name>` | Remove a managed server |
| `dshx mcp test <name>` | Dry-run handshake + tool listing, no config change |
| `dshx mcp import` | Discover servers in Claude Code (`~/.claude.json`, `./.mcp.json`) and Codex (`~/.codex/config.toml`); add `--yes` to migrate (each server is tested first) |

Common flags: `--profile <name>` (default `web`), `--global`, `--force`
(overwrite same name), `--no-test`, `--timeout <ms>`.

## Rules

- Secrets: pass env/header values as `$VARNAME` (e.g. `--env KEY=$MY_KEY`);
  dshx writes them as `!!js process.env.VARNAME` references so no secret lands
  in the config file. Never inline a literal API key unless the user insists.
- Changes take effect after dsh restarts or reloads the profile. Tell the user
  this after a successful `add`/`rm`/`import`; do not restart anything yourself.
- A failed `add` connection test means the server itself is broken or
  unreachable — report the error to the user instead of retrying with
  `--no-test`, unless the user explicitly wants it written anyway.
- Verify what actually landed with `dshx mcp list`, or
  `npx @deepseek-ai/dsh --profile <name> --dump-config` for the full composition.
