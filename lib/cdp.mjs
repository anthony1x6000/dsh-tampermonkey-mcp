export const DEFAULT_CDP_URL = "http://127.0.0.1:9222";
export const DEFAULT_EXTENSION_ID = "dhdgffkkebhmkfjojejmpbldmpobfkfo";

export class CdpConnection {
  static open(wsUrl, { timeoutMs = 5000 } = {}) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error(`Timed out opening DevTools WebSocket: ${wsUrl}`));
      }, timeoutMs);
      ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve(new CdpConnection(ws));
        },
        { once: true },
      );
      ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error(`Could not open DevTools WebSocket: ${wsUrl}`));
        },
        { once: true },
      );
    });
  }

  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    this.closed = false;
    ws.addEventListener("message", (event) => this.#onMessage(event));
    ws.addEventListener("close", () => {
      this.closed = true;
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(new Error("DevTools WebSocket closed"));
      }
      this.pending.clear();
    });
    ws.addEventListener("error", () => {});
  }

  #onMessage(event) {
    let raw = event.data;
    if (typeof raw !== "string") {
      try {
        raw = Buffer.from(raw).toString("utf8");
      } catch {
        return;
      }
    }
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (message.id == null) return;
    const entry = this.pending.get(message.id);
    if (!entry) return;
    this.pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error) {
      const detail = message.error.data
        ? `: ${typeof message.error.data === "string" ? message.error.data : JSON.stringify(message.error.data)}`
        : "";
      entry.reject(new Error(`${message.error.message || "CDP request failed"}${detail}`));
    } else {
      entry.resolve(message.result);
    }
  }

  send(method, params = {}, { timeoutMs = 15000 } = {}) {
    if (this.closed) return Promise.reject(new Error("DevTools connection is already closed"));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`DevTools request timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  async evaluate(expression, { awaitPromise = true, timeoutMs = 20000 } = {}) {
    const response = await this.send(
      "Runtime.evaluate",
      { expression, awaitPromise, returnByValue: true, userGesture: true },
      { timeoutMs },
    );
    if (response.exceptionDetails) {
      const details = response.exceptionDetails;
      const message =
        details.exception?.description ||
        details.exception?.value ||
        details.text ||
        "JavaScript evaluation failed";
      throw new Error(String(message));
    }
    return response.result?.value;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.ws.close();
    } catch {}
  }
}

export function normalizeCdpUrl(value = DEFAULT_CDP_URL) {
  return String(value).replace(/\/+$/, "");
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(4000),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${url}: ${await response.text()}`);
  }
  return response.json();
}

export async function getCdpVersion(cdpUrl = DEFAULT_CDP_URL) {
  return fetchJson(`${normalizeCdpUrl(cdpUrl)}/json/version`);
}

export async function listCdpTargets(cdpUrl = DEFAULT_CDP_URL) {
  return fetchJson(`${normalizeCdpUrl(cdpUrl)}/json/list`);
}

export async function createCdpTarget(url, cdpUrl = DEFAULT_CDP_URL) {
  return fetchJson(
    `${normalizeCdpUrl(cdpUrl)}/json/new?${encodeURIComponent(url)}`,
    { method: "PUT" },
  );
}

export async function closeCdpTarget(targetId, cdpUrl = DEFAULT_CDP_URL) {
  try {
    await fetch(`${normalizeCdpUrl(cdpUrl)}/json/close/${encodeURIComponent(targetId)}`, {
      signal: AbortSignal.timeout(2000),
    });
  } catch {}
}

function extensionPagePriority(target) {
  try {
    const url = new URL(target.url);
    if (url.pathname === "/options.html") return 0;
    if (url.pathname === "/popup.html" || url.pathname === "/action.html") return 2;
    return 1;
  } catch {
    return 3;
  }
}

function pickExtensionPages(targets, extensionId) {
  const prefix = `chrome-extension://${extensionId}/`;
  return targets
    .filter(
      (target) =>
        target.type === "page" &&
        target.webSocketDebuggerUrl &&
        typeof target.url === "string" &&
        target.url.startsWith(prefix),
    )
    .sort((a, b) => extensionPagePriority(a) - extensionPagePriority(b));
}

async function probeTampermonkeyRuntime(cdp) {
  try {
    const result = await cdp.evaluate(
      `typeof globalThis.chrome === "object" && typeof globalThis.chrome.runtime?.getManifest === "function"`,
      { awaitPromise: false, timeoutMs: 2000 },
    );
    return result === true;
  } catch {
    return false;
  }
}

async function waitForTampermonkeyRuntime(cdp, deadline) {
  let delay = 50;
  for (;;) {
    if (await probeTampermonkeyRuntime(cdp)) return;
    if (Date.now() >= deadline) {
      throw new Error("Tampermonkey extension page did not become ready");
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
    delay = Math.min(delay * 2, 400);
  }
}

/**
 * Connect to a Tampermonkey extension page. An extension page is required
 * because chrome.runtime.sendMessage from the service worker does not reach
 * the worker's own onMessage listener. If no page is open, open and later
 * close a temporary options page.
 */
export async function openTampermonkeyConnection({
  cdpUrl = DEFAULT_CDP_URL,
  extensionId = DEFAULT_EXTENSION_ID,
  createPage = true,
} = {}) {
  const base = normalizeCdpUrl(cdpUrl);
  let version;
  try {
    version = await getCdpVersion(base);
  } catch (error) {
    throw new Error(
      `Brave DevTools is not reachable at ${base}. Launch Brave with ` +
        `--remote-debugging-port=${new URL(base).port || 9222} (flatpak run com.brave.Browser ...). ` +
        `Underlying error: ${error.message}`,
    );
  }

  const targets = await listCdpTargets(base).catch(() => []);
  for (const target of pickExtensionPages(targets, extensionId)) {
    let cdp;
    try {
      cdp = await CdpConnection.open(target.webSocketDebuggerUrl);
      await waitForTampermonkeyRuntime(cdp, Date.now() + 2500);
      return { cdp, target, created: false, cdpUrl: base, extensionId, version };
    } catch {
      cdp?.close();
    }
  }

  if (!createPage) {
    throw new Error("No running Tampermonkey extension page was found");
  }
  const target = await createCdpTarget(
    `chrome-extension://${extensionId}/options.html`,
    base,
  );
  let cdp;
  try {
    cdp = await CdpConnection.open(target.webSocketDebuggerUrl);
    await waitForTampermonkeyRuntime(cdp, Date.now() + 8000);
  } catch (error) {
    cdp?.close();
    await closeCdpTarget(target.id, base);
    throw new Error(
      `Could not open the Tampermonkey extension page (${extensionId}). Check that Tampermonkey is installed and enabled. ${error.message}`,
    );
  }
  return { cdp, target, created: true, cdpUrl: base, extensionId, version };
}

export async function closeTampermonkeyConnection(connection) {
  connection?.cdp?.close();
  if (connection?.created && connection.target?.id) {
    await closeCdpTarget(connection.target.id, connection.cdpUrl);
  }
}

export async function sendRuntimeMessage(cdp, message, timeoutMs = 12000) {
  const expression = `new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      resolve(JSON.stringify(value));
    };
    const timer = setTimeout(() => finish({ ok: false, error: "Timed out waiting for Tampermonkey background response" }), ${Number(timeoutMs)});
    try {
      chrome.runtime.sendMessage(${JSON.stringify(message)}, (response) => {
        clearTimeout(timer);
        const error = chrome.runtime.lastError?.message;
        finish(error ? { ok: false, error } : { ok: true, response });
      });
    } catch (error) {
      clearTimeout(timer);
      finish({ ok: false, error: String(error?.message ?? error) });
    }
  })`;
  const raw = await cdp.evaluate(expression, { timeoutMs: timeoutMs + 2000 });
  const result = JSON.parse(raw);
  if (!result.ok) {
    throw new Error(
      `Tampermonkey request "${message.method ?? message}" failed: ${result.error}`,
    );
  }
  return result.response;
}

export async function exportTampermonkeyScripts(cdp, ids = null, timeoutMs = 15000) {
  const expression = `new Promise((resolve) => {
    let done = false;
    const parts = [];
    const finish = (value) => {
      if (done) return;
      done = true;
      try { port.disconnect(); } catch {}
      resolve(JSON.stringify(value));
    };
    let port;
    try {
      port = chrome.runtime.connect({ name: "exportToJson" });
    } catch (error) {
      resolve(JSON.stringify({ ok: false, error: String(error?.message ?? error) }));
      return;
    }
    const timer = setTimeout(() => finish({ ok: false, error: "Timed out exporting Tampermonkey scripts" }), ${Number(timeoutMs)});
    port.onMessage.addListener((message) => {
      if (message?.error) {
        clearTimeout(timer);
        finish({ ok: false, error: String(message.error) });
        return;
      }
      if (message?.partial) parts.push(message.partial);
      if (message?.done) {
        clearTimeout(timer);
        try {
          finish({ ok: true, data: JSON.parse(parts.join("")) });
        } catch (error) {
          finish({ ok: false, error: String(error?.message ?? error) });
        }
      }
    });
    port.onDisconnect.addListener(() => {
      if (done) return;
      clearTimeout(timer);
      const error = chrome.runtime.lastError?.message;
      finish({ ok: false, error: error || "Tampermonkey export port disconnected" });
    });
    port.postMessage({ method: "exportToJson", ids: ${JSON.stringify(ids)}, options: {} });
  })`;
  const raw = await cdp.evaluate(expression, { timeoutMs: timeoutMs + 2000 });
  const result = JSON.parse(raw);
  if (!result.ok) {
    throw new Error(`Tampermonkey export failed: ${result.error}`);
  }
  return result.data;
}
