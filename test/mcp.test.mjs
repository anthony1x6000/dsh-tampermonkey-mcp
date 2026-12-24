import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import test from "node:test";

const serverPath = fileURLToPath(new URL("../server.mjs", import.meta.url));

function startServer() {
  const proc = spawn(process.execPath, [serverPath], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  const rl = createInterface({ input: proc.stdout });
  const pending = new Map();
  let stderr = "";
  proc.stderr.setEncoding("utf8");
  proc.stderr.on("data", (chunk) => (stderr += chunk));
  rl.on("line", (line) => {
    const message = JSON.parse(line);
    if (message.id != null && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
  });
  function request(id, method, params = {}) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timed out waiting for ${method}; stderr=${stderr}`));
      }, 5000);
      pending.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }
  function notify(method, params = {}) {
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }
  function close() {
    proc.stdin.end();
    return new Promise((resolve) => proc.once("close", resolve));
  }
  return { request, notify, close, stderr: () => stderr };
}

test("MCP handshake exposes the Tampermonkey tools", async () => {
  const server = startServer();
  try {
    const init = await server.request(1, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "tampermonkey-mcp-test", version: "1.0.0" },
    });
    assert.equal(init.result.protocolVersion, "2025-11-25");
    assert.equal(init.result.serverInfo.name, "tampermonkey-mcp");
    assert.equal(typeof init.result.capabilities.tools, "object");
    server.notify("notifications/initialized");

    const list = await server.request(2, "tools/list");
    const names = list.result.tools.map((tool) => tool.name);
    assert.deepEqual(names, [
      "tampermonkey_status",
      "tampermonkey_list_scripts",
      "tampermonkey_get_script",
      "tampermonkey_upsert_script",
      "tampermonkey_set_enabled",
      "tampermonkey_remove_script",
      "tampermonkey_reload_tabs",
    ]);
    for (const tool of list.result.tools) {
      assert.equal(tool.inputSchema.type, "object");
      assert.equal(typeof tool.description, "string");
      assert.ok(tool.description.length > 20);
    }

    const ping = await server.request(3, "ping");
    assert.deepEqual(ping.result, {});

    const missing = (await server.request(4, "completion_test")).error;
    assert.equal(missing.code, -32601);
  } finally {
    await server.close();
  }
});

test("tool validation errors come back as MCP tool errors", async () => {
  const server = startServer();
  try {
    await server.request(1, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "tampermonkey-mcp-test", version: "1.0.0" },
    });
    server.notify("notifications/initialized");
    const result = await server.request(2, "tools/call", {
      name: "tampermonkey_get_script",
      arguments: {},
    });
    assert.equal(result.result.isError, true);
    assert.match(result.result.content[0].text, /Provide a script uuid or exact name/);
  } finally {
    await server.close();
  }
});
