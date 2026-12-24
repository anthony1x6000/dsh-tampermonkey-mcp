import assert from "node:assert/strict";
import test from "node:test";

import { parseUserScript } from "../lib/userscript.mjs";

const SAMPLE = `// ==UserScript==
// @name         Hello, User!
// @namespace    https://github.com/anthony1x6000/ROBLOX2016stylus
// @version      0.4
// @description  Brings back the thing where roblox welcomed you.
// @author       anthony1x6000
// @match        https://www.roblox.com/home
// @include      https://www.roblox.com/users/*
// @exclude      https://www.roblox.com/login
// @grant        none
// @connect      thumbnails.roblox.com
// @run-at       document-end
// ==/UserScript==

(function () {
  console.log("hello");
})();`;

test("parses UserScript metadata and preserves the source", () => {
  const parsed = parseUserScript(SAMPLE);
  assert.equal(parsed.valid, true);
  assert.equal(parsed.name, "Hello, User!");
  assert.equal(parsed.namespace, "https://github.com/anthony1x6000/ROBLOX2016stylus");
  assert.equal(parsed.version, "0.4");
  assert.equal(parsed.description, "Brings back the thing where roblox welcomed you.");
  assert.equal(parsed.author, "anthony1x6000");
  assert.deepEqual(parsed.matches, ["https://www.roblox.com/home"]);
  assert.deepEqual(parsed.includes, ["https://www.roblox.com/users/*"]);
  assert.deepEqual(parsed.excludes, ["https://www.roblox.com/login"]);
  assert.deepEqual(parsed.grants, ["none"]);
  assert.deepEqual(parsed.connects, ["thumbnails.roblox.com"]);
  assert.equal(parsed.runAt, "document-end");
  assert.equal(parsed.code, SAMPLE);
});

test("parses CRLF metadata and repeated match lines", () => {
  const parsed = parseUserScript(
    "// ==UserScript==\r\n// @name CRLF Script\r\n// @match https://example.com/*\r\n// @match https://example.org/*\r\n// @grant GM_getValue\r\n// ==/UserScript==\r\nconsole.log(1);\r\n",
  );
  assert.equal(parsed.valid, true);
  assert.equal(parsed.name, "CRLF Script");
  assert.deepEqual(parsed.matches, ["https://example.com/*", "https://example.org/*"]);
  assert.deepEqual(parsed.grants, ["GM_getValue"]);
});

test("rejects code without a complete UserScript block", () => {
  assert.equal(parseUserScript("console.log('plain');").valid, false);
  assert.match(parseUserScript("console.log('plain');").error, /==UserScript==/);
  assert.equal(parseUserScript("// ==UserScript==\n// @name No End\n").valid, false);
  assert.equal(
    parseUserScript("// ==UserScript==\n// @description Missing name\n// ==/UserScript==\n").valid,
    false,
  );
});
