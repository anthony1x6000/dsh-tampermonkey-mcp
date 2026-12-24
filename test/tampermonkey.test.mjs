import assert from "node:assert/strict";
import test from "node:test";

import { createTampermonkeyClient } from "../lib/tampermonkey.mjs";

function makeCode(name, version = "1.0", extra = "") {
  return `// ==UserScript==
// @name         ${name}
// @namespace    https://example.test/${encodeURIComponent(name)}
// @version      ${version}
// @description  Test script
// @author       Test Author
// @match        https://example.com/*
// @grant        none
${extra}// ==/UserScript==

(function () {
  console.log(${JSON.stringify(name)});
})();`;
}

function createFakeRuntime(initialScripts = []) {
  let nextUuid = 1;
  const scripts = initialScripts.map((script) => ({
    namespace: "",
    version: "1.0",
    description: "",
    author: "",
    matches: [],
    includes: [],
    excludes: [],
    grant: [],
    connects: [],
    enabled: true,
    position: 1,
    code: "",
    ...script,
  }));
  const requests = [];

  function nodeFor(script) {
    return {
      uuid: script.uuid,
      name: script.name,
      namespace: script.namespace,
      version: script.version,
      description: script.description,
      author: script.author,
      matches: script.matches,
      includes: script.includes,
      excludes: script.excludes,
      grant: script.grant,
      connects: script.connects,
      enabled: script.enabled,
      position: script.position,
      lastModified: script.lastModified ?? 1000,
      userscript: true,
    };
  }

  const runtime = {
    cdpUrl: "http://127.0.0.1:9222",
    extensionId: "dhdgffkkebhmkfjojejmpbldmpobfkfo",
    browser: "Chrome/158.0.8127.108",
    targetUrl: "chrome-extension://dhdgffkkebhmkfjojejmpbldmpobfkfo/options.html",
    cwd: process.cwd(),
    async info() {
      return {
        version: "5.5.1",
        userScriptsAvailable: true,
        userScriptCount: scripts.length,
      };
    },
    async exportScripts(ids) {
      const selected = scripts.filter((script) => !ids || ids[script.uuid]);
      return {
        scripts: selected.map((script) => ({
          ...nodeFor(script),
          code: script.code,
          file_url: undefined,
        })),
      };
    },
    async request(method, payload = {}) {
      requests.push({ method, payload });
      if (method === "loadTree") {
        return {
          items: [
            {
              name: "Installed Userscripts",
              main_menu_item: true,
              items: [
                ...scripts.map(nodeFor),
                {
                  uuid: "new-user-script",
                  name: "<New userscript>",
                  nnew: true,
                  userscript: true,
                  enabled: true,
                },
              ],
            },
          ],
        };
      }
      if (method === "saveScript") {
        assert.equal(typeof payload.code, "string");
        const header = payload.code.match(/@name\s+([^\r\n]+)/);
        const name = header?.[1].trim() ?? payload.name;
        const version = payload.code.match(/@version\s+([^\r\n]+)/)?.[1].trim();
        const matches = [...payload.code.matchAll(/@match\s+([^\r\n]+)/g)].map((m) =>
          m[1].trim(),
        );
        if (payload.new_script) {
          const script = {
            uuid: `fake-uuid-${nextUuid++}`,
            name,
            namespace: "",
            version,
            description: "",
            author: "",
            matches,
            includes: [],
            excludes: [],
            grant: [],
            connects: [],
            enabled: true,
            position: scripts.length + 1,
            lastModified: 2000,
            code: payload.code,
          };
          scripts.push(script);
          return { uuid: script.uuid, installed: true };
        }
        const script = scripts.find((item) => item.uuid === payload.uuid);
        if (!script) return { installed: false, error: "missing script" };
        Object.assign(script, {
          name,
          version,
          matches,
          code: payload.code,
          lastModified: 2000,
        });
        return { uuid: script.uuid, installed: true };
      }
      if (method === "modifyScriptOptions") {
        const script = scripts.find((item) => item.uuid === payload.uuid);
        if (!script) return { error: "missing script" };
        if (payload.enabled !== undefined) script.enabled = payload.enabled;
        return {};
      }
      if (method === "purgeScripts") {
        for (const uuid of payload.uuids) {
          const index = scripts.findIndex((item) => item.uuid === uuid);
          if (index >= 0) scripts.splice(index, 1);
        }
        return { items: [] };
      }
      throw new Error(`Unexpected request ${method}`);
    },
  };

  return { runtime, requests, scripts };
}

function clientFor(runtime) {
  return createTampermonkeyClient({
    withRuntime: async (fn) => fn(runtime),
  });
}

test("lists and reads scripts returned by the Tampermonkey tree", async () => {
  const { runtime } = createFakeRuntime([
    {
      uuid: "script-1",
      name: "Hello, User!",
      version: "0.4",
      enabled: true,
      matches: ["https://www.roblox.com/home"],
      connects: ["thumbnails.roblox.com"],
      grant: ["none"],
      code: makeCode("Hello, User!", "0.4"),
    },
  ]);
  const client = clientFor(runtime);

  const status = await client.status();
  assert.equal(status.connected, true);
  assert.equal(status.extensionVersion, "5.5.1");
  assert.equal(status.userScriptsAvailable, true);
  assert.equal(status.userScriptCount, 1);
  assert.deepEqual(status.scripts, [
    { uuid: "script-1", name: "Hello, User!", enabled: true },
  ]);

  const list = await client.listScripts();
  assert.equal(list.length, 1);
  assert.equal(list[0].name, "Hello, User!");
  assert.equal(list[0].uuid, "script-1");
  assert.equal("code" in list[0], false);

  const metadata = await client.getScript({ name: "Hello, User!" });
  assert.equal(metadata.version, "0.4");
  assert.equal("code" in metadata, false);

  const full = await client.getScript({ uuid: "script-1", includeCode: true });
  assert.match(full.code, /==UserScript==/);
  assert.match(full.code, /Hello, User!/);
});

test("upsert updates by exact name and creates with a parsed header name", async () => {
  const { runtime, requests, scripts } = createFakeRuntime([
    {
      uuid: "script-1",
      name: "Hello, User!",
      version: "0.4",
      enabled: true,
      code: makeCode("Hello, User!", "0.4"),
    },
  ]);
  const client = clientFor(runtime);

  const updated = await client.upsertScript({
    name: "Hello, User!",
    code: makeCode("Hello, User!", "0.5"),
  });
  assert.equal(updated.mode, "updated");
  assert.equal(updated.script.uuid, "script-1");
  assert.equal(updated.script.version, "0.5");
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0].enabled, true);

  const created = await client.upsertScript({
    code: makeCode("Fresh Script", "2.0"),
    enabled: false,
  });
  assert.equal(created.mode, "created");
  assert.equal(created.script.name, "Fresh Script");
  assert.equal(created.script.enabled, false);
  assert.equal(scripts.length, 2);

  const methods = requests.map((entry) => entry.method);
  assert.ok(methods.filter((method) => method === "saveScript").length >= 2);
  assert.ok(methods.includes("modifyScriptOptions"));
});

test("setEnabled and removeScript target one script and validate selectors", async () => {
  const { runtime, scripts } = createFakeRuntime([
    {
      uuid: "script-1",
      name: "Hello, User!",
      enabled: true,
      code: makeCode("Hello, User!"),
    },
  ]);
  const client = clientFor(runtime);

  const disabled = await client.setEnabled({ name: "Hello, User!", enabled: false });
  assert.equal(disabled.enabled, false);
  assert.equal(scripts[0].enabled, false);

  const enabled = await client.setEnabled({ uuid: "script-1", enabled: true });
  assert.equal(enabled.enabled, true);
  assert.equal(scripts[0].enabled, true);

  const removed = await client.removeScript({ name: "Hello, User!" });
  assert.equal(removed.removed.uuid, "script-1");
  assert.equal(scripts.length, 0);

  await assert.rejects(
    client.getScript({}),
    /Provide a script uuid or exact name/,
  );
  await assert.rejects(
    client.getScript({ name: "Missing" }),
    /No Tampermonkey script found with name "Missing"/,
  );
  await assert.rejects(
    client.upsertScript({ name: "Missing", code: "console.log(1);" }),
    /==UserScript==/,
  );
  await assert.rejects(client.upsertScript({ name: "Missing" }), /Provide code or filePath/);
});

test("read-only metadata queries do not require exporting code", async () => {
  const { runtime } = createFakeRuntime([
    {
      uuid: "script-1",
      name: "Hello, User!",
      enabled: true,
      code: makeCode("Hello, User!"),
    },
  ]);
  let exported = false;
  const original = runtime.exportScripts;
  runtime.exportScripts = async (...args) => {
    exported = true;
    return original(...args);
  };
  const client = clientFor(runtime);
  await client.listScripts();
  await client.getScript({ name: "Hello, User!" });
  assert.equal(exported, false);
  await client.getScript({ name: "Hello, User!", includeCode: true });
  assert.equal(exported, true);
});
