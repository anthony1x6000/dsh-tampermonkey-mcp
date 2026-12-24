# dsh-tampermonkey-mcp

MCP stdio server and DeepSeek Harness bundle for the
[Tampermonkey](https://www.tampermonkey.net/) browser extension. It lets an
agent list, read, install, update, enable, disable, or permanently remove
installed userscripts in a running Brave Flatpak profile.

The server talks to the live extension through the Chrome DevTools Protocol and
calls Tampermonkey's own background messages from an extension page. Tampermonkey
persists the script and applies it to matching pages on their next load.

## Requirements

- Node.js 22 or newer (uses the built-in `WebSocket` and `fetch`).
- Brave with Tampermonkey installed and enabled.
- The Tampermonkey **Allow user scripts** extension setting enabled. Open
  `brave://extensions` in Brave, enable **Developer mode**, open Tampermonkey's
  details, and turn on **Allow user scripts**.
- Brave started with a loopback DevTools port.

## Start Brave with remote debugging

Quit any running Brave first; a new command line cannot enable remote debugging
on an already-running browser process. Then run:

```bash
./brave-debug.sh
```

That runs:

```bash
flatpak run com.brave.Browser \
  --remote-debugging-port=9222 \
  --remote-allow-origins='*' \
  --restore-last-session
```

The default endpoint is `http://127.0.0.1:9222`; override it with
`TAMPERMONKEY_MCP_CDP_URL`.

## MCP tools

| Tool | What it does |
| --- | --- |
| `tampermonkey_status` | Verifies the Brave/extension connection, userScripts permission, and lists scripts. |
| `tampermonkey_list_scripts` | Lists script metadata, targets, enabled state, and position. |
| `tampermonkey_get_script` | Reads one script by uuid or exact name; `includeCode` returns full source. |
| `tampermonkey_upsert_script` | Installs a new script or updates an existing one from code text or a file. |
| `tampermonkey_set_enabled` | Enables or disables one script. |
| `tampermonkey_remove_script` | Permanently removes one script, its resources, and its data. |
| `tampermonkey_reload_tabs` | Reloads matching HTTP(S) tabs, or every tab with `all=true`. |

`tampermonkey_upsert_script` selects an existing script by `uuid`, exact
`name`, or the `@name` parsed from the source. Code must include a complete
`// ==UserScript==` metadata block. Relative `filePath` values resolve against
the MCP server working directory.

### Example install

```json
{
  "filePath": "helloUser.user.js",
  "name": "Hello, User!",
  "enabled": true
}
```

After an update, reload matching pages so the new userscript is injected:

```json
{
  "domains": ["roblox.com"]
}
```

## DeepSeek Harness plugin

This repository is also a configuration-only DSH bundle. `cordis.patch.yml`
inserts one `@deepseek-ai/dsh-mcp-client` row named `tampermonkey`; after
activation the tools appear as `mcp__tampermonkey__tampermonkey_*`.

Install the local checkout into the web profile with the Plugin Manager (or the
`dsh plugin` CLI):

```bash
dsh plugin --profile web add "link:/home/virt/Projects/dsh-plugins/dsh-tampermonkey-mcp"
```

The patch defaults to this workspace layout:

| Environment variable | Default |
| --- | --- |
| `TAMPERMONKEY_MCP_SERVER` | `~/Projects/dsh-plugins/dsh-tampermonkey-mcp/server.mjs` |
| `TAMPERMONKEY_MCP_WORKDIR` | `~/Projects/ROBLOX2016stylus` |
| `TAMPERMONKEY_MCP_CDP_URL` | `http://127.0.0.1:9222` |
| `TAMPERMONKEY_MCP_EXTENSION_ID` | `dhdgffkkebhmkfjojejmpbldmpobfkfo` (Chrome Web Store Tampermonkey) |

The plugin's metadata and detail page live in `locale/*.json`, `docs/DETAIL.md`,
and `icon.svg`.

## How it works

1. The MCP server connects to the Chrome DevTools endpoint on loopback.
2. It finds a running Tampermonkey extension page. If none is available, it
   opens a temporary `options.html` page and closes it after the call.
3. From that extension page it uses `chrome.runtime.sendMessage` and Tampermonkey's
   own `saveScript`, `modifyScriptOptions`, `purgeScripts`, and `loadTree`
   requests. Source reads use Tampermonkey's `exportToJson` port.
4. Tampermonkey persists the change and injects the script on matching pages.

No direct extension-file or LevelDB edits are made while Brave is running.

## Security and limits

- The DevTools port is loopback-only and grants browser control to local
  clients. Keep it bound to `127.0.0.1` and don't expose it on a network.
- Userscripts can run code on matching websites; only install code you trust.
- Tampermonkey's MV3 userScripts permission must be enabled in Brave before
  scripts run. `tampermonkey_status` reports whether `chrome.userScripts` is
  available through the extension page.
- Script source must include a complete `// ==UserScript==` metadata block
  with an `@name` line.
- Removal is permanent: the script, its stored resources, and its data are
  deleted.
- A browser already running without remote debugging must be restarted before
  the MCP server can attach.

## Test

```bash
node --test test/*.test.mjs
```

The unit tests cover userscript metadata parsing, script selection,
create/update/enable/remove flows through a fake runtime, MCP initialization,
and tool discovery without requiring a browser.

## License

MIT
