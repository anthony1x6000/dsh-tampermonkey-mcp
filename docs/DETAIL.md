# Tampermonkey MCP bridge

This bundle connects DeepSeek Harness to the Tampermonkey browser extension
through a small stdio MCP server. It manages installed userscripts only; it
does not edit extension files or browser storage directly.

## Requirements

- Tampermonkey installed and enabled in Brave.
- The extension's **Allow user scripts** setting enabled. In Brave, open
  `brave://extensions`, turn on **Developer mode**, open Tampermonkey's
  details, and enable **Allow user scripts**.
- Brave started with remote debugging enabled, for example:

  ```bash
  ./brave-debug.sh
  ```

The default endpoint is `http://127.0.0.1:9222` and the default extension id
is `dhdgffkkebhmkfjojejmpbldmpobfkfo`.

## Tools

- `tampermonkey_status` checks the DevTools connection and lists scripts.
- `tampermonkey_list_scripts` lists metadata, targets, enabled state, and position.
- `tampermonkey_get_script` reads one script, optionally with its source.
- `tampermonkey_upsert_script` installs a new script or updates an existing one.
- `tampermonkey_set_enabled` enables or disables one script.
- `tampermonkey_remove_script` permanently removes one script.
- `tampermonkey_reload_tabs` reloads matching open tabs so changes apply.

## Limits

- Script source must include a complete `// ==UserScript==` metadata block
  with an `@name` line.
- Removing a script permanently deletes it and its stored resources and data.
- Brave must expose a local DevTools port. An already-running Brave cannot be
  switched to remote debugging without restarting it.
