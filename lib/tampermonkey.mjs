import { readFile } from "node:fs/promises";
import path from "node:path";

import {
  CdpConnection,
  DEFAULT_CDP_URL,
  DEFAULT_EXTENSION_ID,
  closeTampermonkeyConnection,
  exportTampermonkeyScripts,
  listCdpTargets,
  openTampermonkeyConnection,
  sendRuntimeMessage,
} from "./cdp.mjs";
import { parseUserScript, summarizeScript } from "./userscript.mjs";

export { DEFAULT_CDP_URL, DEFAULT_EXTENSION_ID };

const TEMPLATE_UUID = "new-user-script";

function normalizeSelector(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function requireSelector({ uuid, name } = {}) {
  if (!normalizeSelector(uuid) && !normalizeSelector(name)) {
    throw new Error("Provide a script uuid or exact name");
  }
}

function flattenScriptTree(items) {
  const scripts = [];
  const stack = [...(items ?? [])];
  while (stack.length) {
    const node = stack.shift();
    if (!node) continue;
    if (Array.isArray(node.items)) stack.push(...node.items);
    if (node.userscript && !node.nnew && !node.deleted) scripts.push(node);
  }
  scripts.sort(
    (a, b) =>
      (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER),
  );
  return scripts;
}

async function fetchScriptNodes(runtime) {
  const response = await runtime.request("loadTree", {
    referrer: "options.scripts",
    complete: false,
  });
  if (!response) throw new Error("Tampermonkey returned no script tree");
  if (response.error) throw new Error(`Tampermonkey loadTree failed: ${response.error}`);
  return flattenScriptTree(response.items);
}

function resolveScript(nodes, { uuid, name } = {}) {
  const wantedUuid = normalizeSelector(uuid);
  if (wantedUuid) {
    const found = nodes.find((node) => node.uuid === wantedUuid);
    if (!found) throw new Error(`No Tampermonkey script found with uuid "${wantedUuid}"`);
    return found;
  }
  const wantedName = normalizeSelector(name);
  if (wantedName) {
    const found = nodes.find((node) => node.name === wantedName);
    if (!found) throw new Error(`No Tampermonkey script found with name "${wantedName}"`);
    return found;
  }
  throw new Error("Provide a script uuid or exact name");
}

async function runtimeInfo(cdp) {
  const raw = await cdp.evaluate(`(async () => {
    const manifest = chrome.runtime.getManifest();
    let userScriptsAvailable = typeof chrome.userScripts?.getScripts === "function";
    let userScriptCount = null;
    let userScriptError = null;
    if (userScriptsAvailable) {
      try {
        const scripts = await chrome.userScripts.getScripts();
        userScriptCount = scripts.length;
      } catch (error) {
        userScriptsAvailable = false;
        userScriptError = String(error?.message ?? error);
      }
    }
    return JSON.stringify({
      version: manifest.version,
      userScriptsAvailable,
      userScriptCount,
      userScriptError,
    });
  })()`);
  return JSON.parse(raw);
}

function defaultWithRuntime({ cdpUrl, extensionId, cwd }) {
  return async (fn) => {
    const connection = await openTampermonkeyConnection({ cdpUrl, extensionId });
    const runtime = {
      cdpUrl: connection.cdpUrl,
      extensionId: connection.extensionId,
      browser: connection.version?.Browser ?? null,
      targetUrl: connection.target?.url ?? null,
      cwd,
      request: (method, payload = {}) =>
        sendRuntimeMessage(connection.cdp, { method, ...payload }),
      info: () => runtimeInfo(connection.cdp),
      exportScripts: (ids) => exportTampermonkeyScripts(connection.cdp, ids),
    };
    try {
      return await fn(runtime);
    } finally {
      await closeTampermonkeyConnection(connection);
    }
  };
}

function normalizeList(value) {
  if (value == null) return [];
  const list = Array.isArray(value) ? value : [value];
  return [...new Set(list.map((item) => String(item).trim()).filter(Boolean))];
}

function tabMatches(urlString, { urls, domains, urlPrefixes }) {
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (urls.includes(urlString)) return true;
  if (urlPrefixes.some((prefix) => urlString.startsWith(prefix))) return true;
  return domains.some(
    (domain) => parsed.hostname === domain || parsed.hostname.endsWith(`.${domain}`),
  );
}

export function createTampermonkeyClient(options = {}) {
  const cdpUrl =
    options.cdpUrl ?? process.env.TAMPERMONKEY_MCP_CDP_URL ?? DEFAULT_CDP_URL;
  const extensionId =
    options.extensionId ??
    process.env.TAMPERMONKEY_MCP_EXTENSION_ID ??
    DEFAULT_EXTENSION_ID;
  const cwd =
    options.cwd ?? process.env.TAMPERMONKEY_MCP_WORKDIR ?? process.cwd();
  const withRuntime =
    options.withRuntime ?? defaultWithRuntime({ cdpUrl, extensionId, cwd });

  async function readUserscript({ code, filePath }) {
    let source;
    if (typeof code === "string") {
      source = code;
    } else if (typeof filePath === "string" && filePath.trim()) {
      const resolved = path.resolve(cwd, filePath);
      source = await readFile(resolved, "utf8");
    } else {
      throw new Error("Provide code or filePath");
    }
    if (!source.trim()) throw new Error("Userscript code must not be empty");
    const parsed = parseUserScript(source);
    if (!parsed.valid) throw new Error(parsed.error);
    return { source, parsed };
  }

  return {
    async status() {
      return withRuntime(async (runtime) => {
        const info = await runtime.info();
        const nodes = await fetchScriptNodes(runtime);
        return {
          connected: true,
          cdpUrl: runtime.cdpUrl,
          extensionId: runtime.extensionId,
          extensionVersion: info.version,
          browser: runtime.browser,
          targetUrl: runtime.targetUrl,
          userScriptsAvailable: info.userScriptsAvailable,
          userScriptCount: info.userScriptCount,
          ...(info.userScriptError ? { userScriptError: info.userScriptError } : {}),
          scripts: nodes.map((node) => ({
            uuid: node.uuid,
            name: node.name,
            enabled: Boolean(node.enabled),
          })),
        };
      });
    },

    async listScripts() {
      return withRuntime(async (runtime) => {
        const nodes = await fetchScriptNodes(runtime);
        return nodes.map(summarizeScript);
      });
    },

    async getScript({ uuid, name, includeCode = false } = {}) {
      requireSelector({ uuid, name });
      return withRuntime(async (runtime) => {
        const nodes = await fetchScriptNodes(runtime);
        const node = resolveScript(nodes, { uuid, name });
        const summary = summarizeScript(node);
        if (includeCode) {
          const exported = await runtime.exportScripts({ [node.uuid]: true });
          const script = exported?.scripts?.find((item) => item.uuid === node.uuid);
          if (!script) {
            throw new Error(
              `Tampermonkey export did not return source for "${node.name}" (${node.uuid})`,
            );
          }
          summary.code = script.code ?? "";
        }
        return summary;
      });
    },

    async upsertScript({ uuid, name, code, filePath, enabled } = {}) {
      const { source, parsed } = await readUserscript({ code, filePath });
      return withRuntime(async (runtime) => {
        const nodes = await fetchScriptNodes(runtime);
        const wantedUuid = normalizeSelector(uuid);
        const wantedName = normalizeSelector(name);
        let existing = null;
        if (wantedUuid) {
          existing = nodes.find((node) => node.uuid === wantedUuid) ?? null;
          if (!existing) {
            throw new Error(`No Tampermonkey script found with uuid "${wantedUuid}"`);
          }
        } else {
          const targetName = wantedName ?? parsed.name;
          existing = nodes.find((node) => node.name === targetName) ?? null;
        }

        const payload = existing
          ? {
              uuid: existing.uuid,
              new_script: false,
              name: parsed.name,
              code: source,
              reload: false,
            }
          : {
              uuid: TEMPLATE_UUID,
              new_script: true,
              name: parsed.name,
              code: source,
              reload: false,
            };
        const response = await runtime.request("saveScript", payload);
        if (!response || response.error || response.installed === false) {
          throw new Error(
            `Tampermonkey failed to save the script${response?.error ? `: ${response.error}` : ""}`,
          );
        }
        const finalUuid = existing?.uuid ?? response.uuid;
        if (!finalUuid) throw new Error("Tampermonkey did not return the saved script uuid");

        if (enabled !== undefined) {
          const desired = Boolean(enabled);
          const current = existing ? Boolean(existing.enabled) : true;
          if (current !== desired) {
            const modified = await runtime.request("modifyScriptOptions", {
              uuid: finalUuid,
              enabled: desired,
              reload: false,
            });
            if (modified?.error) {
              throw new Error(`Tampermonkey could not set enabled: ${modified.error}`);
            }
          }
        }

        const updatedNodes = await fetchScriptNodes(runtime);
        const saved =
          updatedNodes.find((node) => node.uuid === finalUuid) ??
          updatedNodes.find((node) => node.name === parsed.name);
        if (!saved) throw new Error("Saved script was not found in Tampermonkey");
        return { mode: existing ? "updated" : "created", script: summarizeScript(saved) };
      });
    },

    async setEnabled({ uuid, name, enabled } = {}) {
      if (typeof enabled !== "boolean") throw new Error("enabled must be a boolean");
      requireSelector({ uuid, name });
      return withRuntime(async (runtime) => {
        const nodes = await fetchScriptNodes(runtime);
        const node = resolveScript(nodes, { uuid, name });
        const response = await runtime.request("modifyScriptOptions", {
          uuid: node.uuid,
          enabled,
          reload: false,
        });
        if (response?.error) {
          throw new Error(`Tampermonkey could not set enabled: ${response.error}`);
        }
        const updatedNodes = await fetchScriptNodes(runtime);
        const updated = updatedNodes.find((item) => item.uuid === node.uuid);
        if (!updated) throw new Error("Updated script was not found in Tampermonkey");
        return summarizeScript(updated);
      });
    },

    async removeScript({ uuid, name } = {}) {
      requireSelector({ uuid, name });
      return withRuntime(async (runtime) => {
        const nodes = await fetchScriptNodes(runtime);
        const node = resolveScript(nodes, { uuid, name });
        const response = await runtime.request("purgeScripts", {
          uuids: [node.uuid],
        });
        if (response?.error) {
          throw new Error(`Tampermonkey could not remove the script: ${response.error}`);
        }
        return { removed: summarizeScript(node) };
      });
    },

    async reloadTabs({ urls, domains, urlPrefixes, all = false } = {}) {
      const targetsToReload = {
        urls: normalizeList(urls),
        domains: normalizeList(domains),
        urlPrefixes: normalizeList(urlPrefixes),
      };
      if (
        !all &&
        !targetsToReload.urls.length &&
        !targetsToReload.domains.length &&
        !targetsToReload.urlPrefixes.length
      ) {
        throw new Error("Provide domains, urls, urlPrefixes, or all=true");
      }
      const targets = await listCdpTargets(cdpUrl);
      const matches = targets.filter(
        (target) =>
          target.type === "page" &&
          (all || tabMatches(target.url, targetsToReload)),
      );
      const reloaded = [];
      for (const target of matches) {
        try {
          const cdp = await CdpConnection.open(target.webSocketDebuggerUrl);
          try {
            await cdp.send("Page.reload", { ignoreCache: true });
            reloaded.push({ url: target.url, title: target.title ?? "" });
          } finally {
            cdp.close();
          }
        } catch (error) {
          reloaded.push({
            url: target.url,
            title: target.title ?? "",
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return { reloaded };
    },
  };
}
