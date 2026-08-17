/**
 * dshx client half: the `/mcp` command's row renderer in dsh Web.
 *
 * Hand-written in the module loader's lazy-CJS factory form so dshx keeps its
 * zero-build property — no bundler, no TypeScript, no JSX. `require` resolves
 * against the page's module table, so react and the dsh client packages stay
 * externals rather than bundled copies.
 *
 * dsh's own command card declares a `conversation.chat.commandview` hole that
 * dispatches on the command NAME and falls back to GenericCommandCard when
 * nobody registers. Registering key 'mcp' upgrades our own row and leaves every
 * other command untouched.
 *
 * The report arrives as the command's result TEXT. A third-party plugin cannot
 * mint a session event type: an unrecognised type makes the persistence read
 * path refuse to reconstruct the log, and `Session.append` has no way to set
 * the `ignorable` marker that would make it skippable. So this file parses the
 * format `lib/mcp-command.js` writes, and test/mcp-card.test.js pins the pair.
 */
window.__ModuleLoader__.load({
  id: '@why913/dshx',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const h = React.createElement

    const CSS = `
.dshx_card{display:flex;flex-direction:column;min-width:0;max-width:520px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}
.dshx_head{display:flex;align-items:center;gap:8px;min-width:0;padding-bottom:4px}
.dshx_title{flex:1;min-width:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshx_row{display:flex;align-items:baseline;gap:8px;min-width:0;padding:1px 0}
.dshx_glyph{flex:none;width:12px;font-size:12px;line-height:20px;text-align:center}
.dshx_ok{color:var(--dsw-alias-state-success-primary)}
.dshx_warn{color:var(--dsw-alias-state-warn-primary)}
.dshx_bad{color:var(--dsw-alias-state-error-primary)}
.dshx_name{flex:none;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}
.dshx_meta{flex:1;min-width:0;font-size:12px;line-height:20px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshx_err{font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary);padding:0 0 2px 20px;overflow-wrap:anywhere}
.dshx_tools{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);padding-top:4px;padding-left:20px;overflow-wrap:anywhere}
.dshx_text{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;overflow-wrap:anywhere}
.dshx_btn{flex:none;height:22px;padding:0 8px;font-size:12px;line-height:20px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;cursor:pointer}
.dshx_btn:hover:not(:disabled){color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l3)}
.dshx_btn:disabled{opacity:.45;cursor:default}
`

    const TAG_ID = '@why913/dshx/mcp-card.css'
    if (typeof document !== 'undefined'
      && document.querySelector('style[data-plugin-css=' + JSON.stringify(TAG_ID) + ']') === null) {
      const tag = document.createElement('style')
      tag.dataset.plugin = '@why913/dshx'
      tag.dataset.pluginCss = TAG_ID
      tag.textContent = CSS
      document.head.appendChild(tag)
    }

    const HEADER_RE = /^MCP servers · (\d+)\/(\d+) connected$/
    const ROW_RE = /^([✓⚠✗]) (\S+) — (connected|failed) · (.+)$/
    const OK_DETAIL_RE = /^(\d+ tools?) · (\d+ms)$/
    const FAIL_DETAIL_RE = /^(\d+ms) · ([\s\S]+)$/

    /**
     * Parse one `/mcp` success text into renderable rows.
     * @returns {null|{header:null|{connected:number,total:number},rows:Array,tools:string[]}}
     *   null when the text is not a status report (help output, or a format we
     *   no longer recognise), so the caller renders it verbatim instead of
     *   guessing at it.
     */
    function parseReport(text) {
      const rows = []
      const tools = []
      let header = null
      let inTools = false

      for (const raw of String(text).split('\n')) {
        const line = raw.trim()
        if (line === '') continue
        if (line === 'Tools:') { inTools = true; continue }
        if (inTools) {
          if (line.startsWith('- ')) tools.push(line.slice(2))
          continue
        }
        const headerMatch = HEADER_RE.exec(line)
        if (headerMatch !== null) {
          header = { connected: Number(headerMatch[1]), total: Number(headerMatch[2]) }
          continue
        }
        const rowMatch = ROW_RE.exec(line)
        if (rowMatch === null) continue

        const [, glyph, name, status, detail] = rowMatch
        if (status === 'connected') {
          const ok = OK_DETAIL_RE.exec(detail)
          rows.push({ glyph, name, meta: ok === null ? detail : ok[1] + ' · ' + ok[2] })
          continue
        }
        const failed = FAIL_DETAIL_RE.exec(detail)
        rows.push(failed === null
          ? { glyph, name, meta: '连接失败', error: detail }
          : { glyph, name, meta: '连接失败 · ' + failed[1], error: failed[2] })
      }

      if (rows.length === 0) return null
      return { header, rows, tools }
    }

    function glyphClass(glyph) {
      if (glyph === '✓') return 'dshx_glyph dshx_ok'
      if (glyph === '⚠') return 'dshx_glyph dshx_warn'
      return 'dshx_glyph dshx_bad'
    }

    /** Plain-text arm: a running command, an error outcome, or `/mcp help`. */
    function plainText(value) {
      return h('p', { className: 'dshx_text' }, value)
    }

    /**
     * The `/mcp` row: dsh's card chrome owns the badge and the command line;
     * this component owns the body. Buttons replay the command through the
     * commands Remote, so a recheck lands as a fresh card rather than mutating
     * this settled one — the command log is append-only.
     */
    function McpCommandRow(props) {
      const rerun = props.rerun
      const [busy, setBusy] = React.useState(null)
      const [failure, setFailure] = React.useState(null)

      const run = async (target) => {
        if (typeof rerun !== 'function') return
        setBusy(target)
        setFailure(null)
        try {
          const result = await rerun(target === '*' ? '/mcp' : '/mcp ' + target)
          if (result != null && result.ok === false) {
            setFailure(result.error?.message ?? '重测失败')
          }
        } catch (error) {
          setFailure(error?.message ?? String(error))
        } finally {
          setBusy(null)
        }
      }

      const outcome = props.node?.outcome
      if (outcome == null) return plainText('巡检中…')
      const text = outcome.text ?? ''
      // Parseability decides, not `outcome.kind`: a one-server check that fails
      // settles as an error whose text is still a row, and that is exactly the
      // row worth drawing. Help output and "unknown server" fall through.
      const report = parseReport(text)
      if (report === null) return plainText(text)

      const children = []
      if (report.header !== null) {
        children.push(h('div', { className: 'dshx_head', key: 'head' },
          h('span', { className: 'dshx_title' },
            'MCP 服务器 · ' + report.header.connected + '/' + report.header.total + ' 连通'),
          h('button', {
            className: 'dshx_btn',
            disabled: busy !== null,
            onClick: () => { void run('*') },
          }, busy === '*' ? '重测中…' : '全部重测')))
      }
      for (const row of report.rows) {
        children.push(h('div', { className: 'dshx_row', key: 'row:' + row.name },
          h('span', { className: glyphClass(row.glyph) }, row.glyph),
          h('span', { className: 'dshx_name' }, row.name),
          h('span', { className: 'dshx_meta' }, row.meta),
          h('button', {
            className: 'dshx_btn',
            disabled: busy !== null,
            onClick: () => { void run(row.name) },
          }, busy === row.name ? '重测中…' : '重测')))
        if (row.error !== undefined) {
          children.push(h('div', { className: 'dshx_err', key: 'err:' + row.name }, row.error))
        }
      }
      if (report.tools.length > 0) {
        children.push(h('div', { className: 'dshx_tools', key: 'tools' },
          '工具: ' + report.tools.join('、')))
      }
      if (failure !== null) {
        children.push(h('div', { className: 'dshx_err', key: 'failure' }, failure))
      }
      return h('div', { className: 'dshx_card' }, children)
    }

    const inject = ['slots', 'remote', 'remote.commands']

    function apply(ctx) {
      ctx.slots.inject('conversation.chat.commandview', () => ctx.slots.register({
        name: 'conversation.chat.commandview',
        key: 'mcp',
        inject: (sessionId) => ({
          rerun: (line) => ctx.remote.commands.execute(sessionId, line),
        }),
      }, McpCommandRow))
    }

    exports.apply = apply
    exports.inject = inject
    // Exported for test/mcp-card.test.js: the text contract with mcp-command.js
    // is the one thing here that can silently rot.
    exports.parseReport = parseReport
    return module.exports
  },
})
