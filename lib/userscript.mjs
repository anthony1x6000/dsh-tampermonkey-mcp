const META_FIELDS = new Map([
  ["name", "name"],
  ["namespace", "namespace"],
  ["version", "version"],
  ["description", "description"],
  ["author", "author"],
  ["run-at", "runAt"],
  ["icon", "icon"],
  ["updateURL", "updateURL"],
  ["downloadURL", "downloadURL"],
]);

const META_LISTS = new Map([
  ["match", "matches"],
  ["include", "includes"],
  ["exclude", "excludes"],
  ["grant", "grants"],
  ["connect", "connects"],
  ["require", "requires"],
  ["resource", "resources"],
]);

/**
 * Parse the metadata block of a Tampermonkey userscript. The source itself is
 * kept intact so the background can parse it exactly as it normally would.
 */
export function parseUserScript(source) {
  if (typeof source !== "string") {
    return { valid: false, error: "Userscript source must be a string" };
  }
  const text = source.replace(/^\uFEFF/, "");
  const start = text.match(/\/\/\s*==UserScript==[^\r\n]*(?:\r?\n|$)/);
  if (!start || start.index == null) {
    return {
      valid: false,
      error: "Userscript is missing a // ==UserScript== metadata block",
    };
  }
  const bodyStart = start.index + start[0].length;
  const rest = text.slice(bodyStart);
  const endMatch = rest.match(/\/\/\s*==\/UserScript==/);
  if (!endMatch || endMatch.index == null) {
    return {
      valid: false,
      error: "Userscript metadata block is missing // ==/UserScript==",
    };
  }
  const header = rest.slice(0, endMatch.index);

  const result = {
    valid: true,
    name: "",
    namespace: "",
    version: "",
    description: "",
    author: "",
    runAt: "",
    icon: "",
    updateURL: "",
    downloadURL: "",
    matches: [],
    includes: [],
    excludes: [],
    grants: [],
    connects: [],
    requires: [],
    resources: [],
    code: text,
  };

  for (const line of header.split(/\r?\n/)) {
    const lineMatch = line.match(/^\s*\/\/\s*@([^\s]+)\s*(.*?)\s*$/);
    if (!lineMatch) continue;
    const key = lineMatch[1];
    const value = lineMatch[2];
    if (META_FIELDS.has(key)) {
      const target = META_FIELDS.get(key);
      if (key !== "description" || !result[target]) result[target] = value;
      continue;
    }
    if (META_LISTS.has(key)) {
      result[META_LISTS.get(key)].push(value);
    }
  }

  if (!result.name) {
    return {
      valid: false,
      error: "Userscript metadata block is missing @name",
    };
  }
  return result;
}

export function summarizeScript(script) {
  const lastModified = script.lastModified ?? script.lastUpdated ?? null;
  return {
    uuid: script.uuid,
    name: script.name,
    namespace: script.namespace ?? "",
    version: script.version ?? "",
    description: script.description ?? "",
    author: script.author ?? "",
    enabled: Boolean(script.enabled),
    position: script.position ?? null,
    matches: [...(script.matches ?? script.match ?? [])],
    includes: [...(script.includes ?? script.include ?? [])],
    excludes: [...(script.excludes ?? script.exclude ?? [])],
    grants: [...(script.grants ?? script.grant ?? [])],
    connects: [...(script.connects ?? script.connect ?? [])],
    lastModified,
  };
}
