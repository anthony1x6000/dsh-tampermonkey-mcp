#!/usr/bin/env node
import { createInterface } from "node:readline";

import { createTampermonkeyClient } from "./lib/tampermonkey.mjs";

const SERVER_INFO = { name: "tampermonkey-mcp", version: "1.0.0" };
const SUPPORTED_PROTOCOLS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
  "2024-10-07",
];

const client = createTampermonkeyClient();

const scriptSelectorProperties = {
  uuid: { type: "string", description: "Tampermonkey script UUID." },
  name: { type: "string", description: "Exact Tampermonkey script name." },
};

const targetProperties = {
  domains: {
    type: "array",
    items: { type: "string" },
    description: 'Hostname suffixes such as ["roblox.com"].',
  },
  urls: {
    type: "array",
    items: { type: "string" },
    description: "Exact page URLs to reload.",
  },
  urlPrefixes: {
    type: "array",
    items: { type: "string" },
    description: "Page URL prefixes to reload.",
  },
};

const tools = [
  {
    name: "tampermonkey_status",
    description:
      "Check the Brave DevTools connection to Tampermonkey, the userScripts permission, and installed script ids and names.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "tampermonkey_list_scripts",
    description:
      "List every installed Tampermonkey userscript with uuid, metadata, enabled state, position, and URL match rules.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "tampermonkey_get_script",
    description:
      "Read one Tampermonkey userscript by uuid or exact name. Set includeCode=true to return the full source.",
    inputSchema: {
      type: "object",
      properties: {
        ...scriptSelectorProperties,
        includeCode: {
          type: "boolean",
          description: "Include the full userscript source in the response.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "tampermonkey_upsert_script",
    description:
      "Install a new userscript or update an existing one selected by uuid, exact name, or the source's @name. Code must contain a complete // ==UserScript== metadata block with @name. Relative filePath resolves against the MCP server working directory.",
    inputSchema: {
      type: "object",
      properties: {
        ...scriptSelectorProperties,
        code: {
          type: "string",
          description: "Userscript source including its metadata block.",
        },
        filePath: {
          type: "string",
          description:
            "Path to a .user.js file. Relative paths resolve against the MCP server working directory.",
        },
        enabled: {
          type: "boolean",
          description:
            "Set whether the script is enabled. Defaults to true for a new script and preserves the existing state on update.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "tampermonkey_set_enabled",
    description: "Enable or disable one Tampermonkey userscript by uuid or exact name.",
    inputSchema: {
      type: "object",
      properties: {
        ...scriptSelectorProperties,
        enabled: { type: "boolean" },
      },
      required: ["enabled"],
      additionalProperties: false,
    },
  },
  {
    name: "tampermonkey_remove_script",
    description:
      "Permanently remove one Tampermonkey userscript by uuid or exact name. The script is deleted with its stored resources and data.",
    inputSchema: {
      type: "object",
      properties: { ...scriptSelectorProperties },
      additionalProperties: false,
    },
  },
  {
    name: "tampermonkey_reload_tabs",
    description:
      "Reload open HTTP(S) tabs whose URLs match domain/url/prefix filters, or every HTTP(S) tab with all=true, so updated userscripts are injected again.",
    inputSchema: {
      type: "object",
      properties: {
        ...targetProperties,
        all: { type: "boolean", description: "Reload all HTTP(S) tabs." },
      },
      additionalProperties: false,
    },
  },
];

function writeMessage(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function sendResult(id, result) {
  writeMessage({ jsonrpc: "2.0", id, result });
}

function sendError(id, code, message, data) {
  writeMessage({
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code, message, ...(data === undefined ? {} : { data }) },
  });
}

function toolText(value) {
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
  };
}

function toolError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return {
    content: [{ type: "text", text: `Error: ${message}` }],
    isError: true,
  };
}

async function callTool(name, input) {
  const args = input ?? {};
  switch (name) {
    case "tampermonkey_status":
      return client.status();
    case "tampermonkey_list_scripts":
      return client.listScripts();
    case "tampermonkey_get_script":
      return client.getScript({
        uuid: args.uuid,
        name: args.name,
        includeCode: args.includeCode === true,
      });
    case "tampermonkey_upsert_script":
      return client.upsertScript({
        uuid: args.uuid,
        name: args.name,
        code: args.code,
        filePath: args.filePath,
        enabled: args.enabled,
      });
    case "tampermonkey_set_enabled":
      return client.setEnabled({
        uuid: args.uuid,
        name: args.name,
        enabled: args.enabled,
      });
    case "tampermonkey_remove_script":
      return client.removeScript({ uuid: args.uuid, name: args.name });
    case "tampermonkey_reload_tabs":
      return client.reloadTabs({
        domains: args.domains,
        urls: args.urls,
        urlPrefixes: args.urlPrefixes,
        all: args.all === true,
      });
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

async function handleRequest(message) {
  const { id, method, params } = message;
  if (method === "initialize") {
    const requested = params?.protocolVersion;
    const protocolVersion = SUPPORTED_PROTOCOLS.includes(requested)
      ? requested
      : "2025-06-18";
    sendResult(id, {
      protocolVersion,
      capabilities: { tools: { listChanged: false } },
      serverInfo: SERVER_INFO,
      instructions:
        "Inspect Tampermonkey userscripts with tampermonkey_list_scripts or tampermonkey_get_script, install or update them with tampermonkey_upsert_script, and reload matching tabs with tampermonkey_reload_tabs. Brave must be running with remote debugging enabled and Tampermonkey must have the Allow user scripts extension setting enabled.",
    });
    return;
  }
  if (method === "ping") {
    sendResult(id, {});
    return;
  }
  if (method === "tools/list") {
    sendResult(id, { tools });
    return;
  }
  if (method === "tools/call") {
    if (!params?.name) {
      sendError(id, -32602, "tools/call requires params.name");
      return;
    }
    try {
      const result = await callTool(params.name, params.arguments);
      sendResult(id, toolText(result));
    } catch (error) {
      sendResult(id, toolError(error));
    }
    return;
  }
  if (method === "resources/list") {
    sendResult(id, { resources: [] });
    return;
  }
  if (method === "prompts/list") {
    sendResult(id, { prompts: [] });
    return;
  }
  if (id === undefined || id === null) return;
  sendError(id, -32601, `Method not found: ${method}`);
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch (error) {
    sendError(null, -32700, "Parse error", error.message);
    return;
  }
  Promise.resolve(handleRequest(message)).catch((error) => {
    if (message?.id != null) {
      sendError(message.id, -32603, error instanceof Error ? error.message : String(error));
    } else {
      process.stderr.write(
        `[tampermonkey-mcp] ${error?.stack || error}\n`,
      );
    }
  });
});

rl.on("close", () => {
  process.exitCode = 0;
});
