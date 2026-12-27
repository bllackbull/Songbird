import { createHmac } from "node:crypto";
import dns from "node:dns";
import net from "node:net";
import tls from "node:tls";
import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import { ProxyAgent } from "undici";
import { getSetting } from "./appSettings.js";

import { isValidUuid } from "./uuidUtils.js";
import { markEncryptedFileRecord } from "./storageEncryption.js";

// ─── Songbird outbound proxy ──────────────────────────────────────────────────
// Applied per-fetch-call (no persistent connection to bake it into), so this
// reads the live setting on every call instead of a value captured at startup.

let cachedProxyUrl = "";
let cachedDispatcher;

function getSongbirdProxyDispatcher() {
  const proxyUrl = String(getSetting("REMOTE_CHANNEL_SONGBIRD_PROXY_URL") || "").trim();
  if (!proxyUrl) return undefined;
  if (proxyUrl !== cachedProxyUrl) {
    cachedProxyUrl = proxyUrl;
    try {
      cachedDispatcher = new ProxyAgent(proxyUrl);
    } catch {
      cachedDispatcher = undefined;
    }
  }
  return cachedDispatcher;
}

async function songbirdFetch(url, options = {}) {
  // SSRF guard: validate the resolved address at every hop, not just the
  // hostname text. fetch() follows redirects by default, so drive them manually.
  // codeql[js/ssrf] - assertPublicUrl() validates resolved DNS and each redirect;
  //                   allowlist not applicable for open server federation.
  const dispatcher = getSongbirdProxyDispatcher();
  const baseOptions = dispatcher ? { ...options, dispatcher } : options;
  let currentUrl = String(url);
  for (let hop = 0; hop <= 5; hop += 1) {
    await assertPublicUrl(currentUrl);
    const res = await fetch(currentUrl, { ...baseOptions, redirect: "manual" });
    if (res.status < 300 || res.status > 399) return res;
    const location = res.headers?.get?.("location");
    if (!location) return res;
    currentUrl = new URL(location, currentUrl).href;
  }
  throw new Error("Request blocked: too many redirects.");
}

function normalizeTelegramSource(value) {
  const raw = String(value || "").trim();
  if (!raw) {
    return { ok: false, error: "Telegram source is required." };
  }

  const numericSource = raw.match(/^-?\d{5,}$/);
  if (numericSource) {
    return {
      ok: true,
      sourceRaw: raw,
      sourceChatId: raw,
      sourceUsername: "",
      displayName: raw,
    };
  }

  let candidate = raw;
  if (/^https?:\/\//i.test(candidate)) {
    try {
      const url = new URL(candidate);
      const host = url.hostname.toLowerCase();
      if (!["t.me", "telegram.me"].includes(host)) {
        return {
          ok: false,
          error: "Telegram source must be a t.me channel link or username.",
        };
      }
      const parts = url.pathname.split("/").filter(Boolean);
      if (parts[0] === "s") parts.shift();
      candidate = parts[0] || "";
    } catch {
      return { ok: false, error: "Telegram source URL is invalid." };
    }
  }

  candidate = candidate.replace(/^@+/, "").trim();
  if (!/^[a-zA-Z][a-zA-Z0-9_]{4,31}$/.test(candidate)) {
    return {
      ok: false,
      error:
        "Telegram source must be a public channel username or t.me channel link.",
    };
  }

  const sourceUsername = candidate.toLowerCase();
  return {
    ok: true,
    sourceRaw: raw,
    sourceChatId: "",
    sourceUsername,
    displayName: `@${sourceUsername}`,
  };
}

function errorMessage(error) {
  return String(error?.message || error || "Unknown error")
    .replace(/session[=:]\s*["']?[^"',\s]+/gi, "session=<redacted>")
    .slice(0, 1000);
}

/**
 * Normalize a Songbird remote channel source value.
 *
 * Accepts a Songbird invite link in the form:
 *   https://example.com/invite/<username>
 *   https://example.com/invite/<token>
 *
 * Returns { ok, sourceRaw, sourceUrl, sourceUsername, displayName }
 * where sourceUrl is the base origin of the target server and
 * sourceUsername is the channel username (if resolvable from the URL).
 */
function normalizeSongbirdSource(value) {
  const raw = String(value || "").trim();
  if (!raw) {
    return { ok: false, error: "Songbird source is required." };
  }

  if (!/^https?:\/\//i.test(raw)) {
    return {
      ok: false,
      error: "Songbird source must be a full invite URL (https://...).",
    };
  }

  let url;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: "Songbird source URL is invalid." };
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { ok: false, error: "Songbird source URL must use http or https." };
  }

  const parts = url.pathname.split("/").filter(Boolean);
  // Expect /invite/<username-or-token>
  if (parts[0] !== "invite" || !parts[1]) {
    return {
      ok: false,
      error:
        "Songbird source must be a channel invite link (e.g. https://example.com/invite/channelname).",
    };
  }

  const inviteTarget = parts[1];
  const sourceUrl = url.origin; // base URL of the target server

  // We can't reliably distinguish a username from a token at parse time —
  // the actual channel username is resolved by calling the target server.
  // Store the inviteTarget as a hint; resolveSongbirdSource() will fill in
  // sourceUsername after a network call.
  const looksLikeUsername = /^[a-z0-9._]{3,}$/i.test(inviteTarget);
  const sourceUsername = looksLikeUsername ? inviteTarget.toLowerCase() : "";

  return {
    ok: true,
    sourceRaw: raw,
    sourceUrl,
    sourceUsername,
    inviteTarget,
    displayName: sourceUsername ? `@${sourceUsername}` : inviteTarget,
  };
}

/**
 * Returns true if the hostname is a private/loopback/link-local address that
 * should never be the target of a server-side outbound request.
 * Blocks SSRF against internal services and cloud metadata endpoints.
 */
function isPrivateHost(hostname) {
  const h = String(hostname || "").toLowerCase().trim();

  // Loopback
  if (h === "localhost" || h === "::1" || /^127\./.test(h)) return true;

  // Cloud metadata endpoints (AWS, GCP, Azure, Oracle, DigitalOcean, etc.)
  if (h === "169.254.169.254" || h === "metadata.google.internal") return true;

  // IPv4 private ranges: 10.x.x.x, 172.16-31.x.x, 192.168.x.x
  if (/^10\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;

  // Link-local (169.254.x.x covers AWS/GCP metadata; block the whole range)
  if (/^169\.254\./.test(h)) return true;

  // IPv6 private / link-local (fe80::, fc00::, fd00::)
  if (/^fe[89ab][0-9a-f]:/i.test(h) || /^fc[0-9a-f]{2}:/i.test(h) || /^fd[0-9a-f]{2}:/i.test(h)) return true;

  // Unspecified / broadcast
  if (h === "0.0.0.0" || h === "255.255.255.255") return true;

  return false;
}

function embeddedPrivateIpv4(address) {
  const value = String(address || "").toLowerCase();
  const dotted = value.match(
    /^(?:::ffff:|64:ff9b::)(\d{1,3}(?:\.\d{1,3}){3})$/,
  );
  if (dotted) return dotted[1];
  const hex = value.match(
    /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/,
  );
  if (!hex) return "";
  const high = Number.parseInt(hex[1], 16);
  const low = Number.parseInt(hex[2], 16);
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

async function assertPublicUrl(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl));
  } catch {
    throw new Error("Request blocked: URL is invalid.");
  }
  const host = String(url.hostname).replace(/^\[/, "").replace(/\]$/, "");
  const hostMapped = embeddedPrivateIpv4(host);
  if (isPrivateHost(host) || (hostMapped && isPrivateHost(hostMapped))) {
    throw new Error(`Request blocked: '${host}' is a private or internal address.`);
  }

  let addresses;
  try {
    addresses = await dns.promises.lookup(host, { all: true });
  } catch {
    throw new Error("Request blocked: hostname could not be resolved.");
  }
  for (const { address } of addresses) {
    const candidate = String(address || "").toLowerCase();
    const mapped = embeddedPrivateIpv4(candidate);
    if (isPrivateHost(candidate) || (mapped && isPrivateHost(mapped))) {
      throw new Error(
        `Request blocked: '${host}' resolves to a private or internal address.`,
      );
    }
  }
  return url;
}

/**
 * Resolve a Songbird invite link against the target server to get the
 * real channel username. Verifies the server is public and the channel exists.
 *
 * Public channel invite links use the channel username as the path segment
 * (see buildGroupInviteLink), so the inviteTarget IS the username. We validate
 * it against the public /api/channels/:username/meta endpoint, which only
 * exists on public servers and only returns public channels.
 *
 * Returns { ok, sourceUsername, channelName, avatarUrl, color, error }
 */
async function resolveSongbirdSource(sourceUrl, inviteTarget) {
  const candidateUsername = String(inviteTarget || "").trim().toLowerCase().replace(/^@+/, "");
  if (!candidateUsername) {
    return { ok: false, error: "Songbird source channel username could not be determined from the invite link." };
  }

  // SSRF protection: reject hosts that resolve to private/internal addresses.
  try {
    await assertPublicUrl(sourceUrl);
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }

  const metaUrl = `${sourceUrl}/api/channels/${encodeURIComponent(candidateUsername)}/meta`;
  let metaRes;
  try {
    metaRes = await songbirdFetch(metaUrl, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    return { ok: false, error: `Cannot reach target server: ${String(error?.message || error)}` };
  }

  if (metaRes.status === 403) {
    return { ok: false, error: "The target server is private (sign-up disabled). Only public servers can be used as a Songbird remote source." };
  }
  if (metaRes.status === 404) {
    return { ok: false, error: "Channel not found on target server. Use a public channel invite link (e.g. https://server/invite/channelusername)." };
  }

  // A 200 response that is not JSON means the endpoint does not exist on the
  // target server (the SPA catch-all served index.html) — i.e. the target is
  // running an older Songbird version without Songbird remote channel support.
  const contentType = String(metaRes.headers.get("content-type") || "").toLowerCase();
  if (!contentType.includes("application/json")) {
    return { ok: false, error: "The target server does not support Songbird remote channels. It may be running an older version of Songbird." };
  }

  if (!metaRes.ok) {
    const body = await metaRes.json().catch(() => ({}));
    return { ok: false, error: body?.error || `Target server returned ${metaRes.status}.` };
  }

  const metaData = await metaRes.json().catch(() => null);
  if (!metaData || !metaData.username) {
    return { ok: false, error: "Target server returned an unexpected response." };
  }

  return {
    ok: true,
    sourceUsername: String(metaData.username || candidateUsername).toLowerCase(),
    channelName: String(metaData.name || "").trim(),
    avatarUrl: metaData.avatarUrl || null,
    color: metaData.color || "#10b981",
  };
}

async function fetchSongbirdJson(url, timeoutMs = 15_000) {
  const res = await songbirdFetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const contentType = String(res.headers.get("content-type") || "").toLowerCase();
  if (!contentType.includes("application/json")) {
    // Non-JSON 200 means the endpoint doesn't exist (SPA catch-all served HTML)
    // — the target server is running an older Songbird version.
    throw new Error(
      "Target server does not support Songbird remote channels (outdated version).",
    );
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.error || `Target server returned ${res.status}.`);
  }
  return res.json();
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, Number(ms) || 0));
  });
}

class PromisedHttpProxySockets {
  constructor(proxy) {
    this.proxy = proxy;
    this.client = null;
    this.closed = true;
    this.stream = Buffer.alloc(0);
    this.canRead = Promise.resolve(false);
    this.resolveRead = null;
  }

  async readExactly(number) {
    let readData = Buffer.alloc(0);
    while (true) {
      const chunk = await this.read(number);
      readData = Buffer.concat([readData, chunk]);
      number -= chunk.length;
      if (!number || number === -437) return readData;
    }
  }

  async read(number) {
    if (this.closed) throw new Error("NetSocket was closed");
    await this.canRead;
    if (this.closed) throw new Error("NetSocket was closed");
    const toReturn = this.stream.slice(0, number);
    this.stream = this.stream.slice(number);
    if (this.stream.length === 0) {
      this.canRead = new Promise((resolve) => {
        this.resolveRead = resolve;
      });
    }
    return toReturn;
  }

  async readAll() {
    if (this.closed) throw new Error("NetSocket was closed");
    await this.canRead;
    if (this.closed) throw new Error("NetSocket was closed");
    const toReturn = this.stream;
    this.stream = Buffer.alloc(0);
    this.canRead = new Promise((resolve) => {
      this.resolveRead = resolve;
    });
    return toReturn;
  }

  async connect(port, ip) {
    if (!this.proxy?.httpProxy) {
      throw new Error("HTTP proxy socket requires an HTTP proxy config.");
    }

    this.stream = Buffer.alloc(0);
    this.canRead = new Promise((resolve) => {
      this.resolveRead = resolve;
    });
    this.closed = false;

    this.client = await this.openProxySocket();
    await this.openTunnel(ip, port);
    this.receive();
    return this;
  }

  openProxySocket() {
    const connectOptions = {
      host: this.proxy.ip,
      port: this.proxy.port,
      timeout: (this.proxy.timeout || 10) * 1000,
    };

    return new Promise((resolve, reject) => {
      const socket =
        this.proxy.protocol === "https:"
          ? tls.connect(connectOptions)
          : net.connect(connectOptions);
      const cleanup = () => {
        socket.removeListener("connect", onConnect);
        socket.removeListener("secureConnect", onConnect);
        socket.removeListener("error", onError);
        socket.removeListener("timeout", onTimeout);
      };
      const onConnect = () => {
        cleanup();
        resolve(socket);
      };
      const onError = (error) => {
        cleanup();
        reject(error);
      };
      const onTimeout = () => {
        cleanup();
        socket.destroy();
        reject(new Error("HTTP proxy connection timed out."));
      };
      socket.once(
        this.proxy.protocol === "https:" ? "secureConnect" : "connect",
        onConnect,
      );
      socket.once("error", onError);
      socket.once("timeout", onTimeout);
    });
  }

  openTunnel(ip, port) {
    const auth =
      this.proxy.username || this.proxy.password
        ? `Proxy-Authorization: Basic ${Buffer.from(
            `${this.proxy.username || ""}:${this.proxy.password || ""}`,
          ).toString("base64")}\r\n`
        : "";
    const target = `${ip}:${port}`;
    const request =
      `CONNECT ${target} HTTP/1.1\r\n` +
      `Host: ${target}\r\n` +
      auth +
      "Proxy-Connection: Keep-Alive\r\n\r\n";

    return new Promise((resolve, reject) => {
      let buffer = Buffer.alloc(0);
      const socket = this.client;
      const cleanup = () => {
        socket.removeListener("data", onData);
        socket.removeListener("error", onError);
        socket.removeListener("timeout", onTimeout);
      };
      const onData = (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        const headerEnd = buffer.indexOf("\r\n\r\n");
        if (headerEnd < 0) return;
        const header = buffer.slice(0, headerEnd).toString("latin1");
        const firstLine = header.split("\r\n")[0] || "";
        if (!/^HTTP\/\d(?:\.\d)?\s+2\d\d\b/i.test(firstLine)) {
          cleanup();
          reject(new Error(`HTTP proxy CONNECT failed: ${firstLine}`));
          return;
        }
        const rest = buffer.slice(headerEnd + 4);
        if (rest.length) {
          this.stream = Buffer.concat([this.stream, rest]);
          this.resolveRead?.(true);
        }
        cleanup();
        resolve();
      };
      const onError = (error) => {
        cleanup();
        reject(error);
      };
      const onTimeout = () => {
        cleanup();
        socket.destroy();
        reject(new Error("HTTP proxy CONNECT timed out."));
      };
      socket.on("data", onData);
      socket.once("error", onError);
      socket.once("timeout", onTimeout);
      socket.write(request);
    });
  }

  write(data) {
    if (this.closed) throw new Error("NetSocket was closed");
    this.client?.write(data);
  }

  async close() {
    this.client?.destroy();
    this.client?.unref?.();
    this.closed = true;
    this.resolveRead?.(false);
  }

  receive() {
    this.client?.on("data", (message) => {
      this.stream = Buffer.concat([this.stream, message]);
      this.resolveRead?.(true);
    });
    this.client?.on("close", () => {
      this.closed = true;
      this.resolveRead?.(false);
    });
  }

  toString() {
    return "PromisedHttpProxySocket";
  }
}

// ─── Telegram WEB proxy ─────────────────────────────────────────────────────
// MTProto bytes (already transformed by GramJS) are multiplexed as shared
// frames over one HTTPS/WebSocket carrier session to a hosted relay, which
// forwards each logical stream to a stock MTProxy. See PROTOCOL.md in
// telegramdesktop/tproxy-server. Unlike Telegram Desktop no WebView is
// needed: Node speaks the carrier directly.

const WEB_FRAME = {
  OPEN: 0x01,
  DATA: 0x02,
  CLOSE: 0x03,
  WINDOW: 0x04,
  PING: 0x05,
  PONG: 0x06,
  HELLO: 0x10,
  WELCOME: 0x11,
  BYE: 0x1f,
};
const WEB_MAX_FRAME = 1024 * 1024;
const WEB_DATA_CHUNK = 64 * 1024;
const WEB_BATCH_BYTES = 2 * 1024 * 1024;
const WEB_BATCH_FRAMES = 4096;
const WEB_WINDOW_BYTES = 4 * 1024 * 1024;
const WEB_STREAM_UPLINK_LIMIT = 8 * 1024 * 1024;
const WEB_CLOSED_ID_LIMIT = 4096;

function encodeWebProxyFrame(type, streamId, payload = Buffer.alloc(0)) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  if (body.length > WEB_MAX_FRAME) throw new Error("WEB proxy frame too large.");
  const frame = Buffer.alloc(8 + body.length);
  frame.writeUInt8(type, 0);
  frame.writeUIntBE(streamId, 1, 3);
  frame.writeUInt32BE(body.length, 4);
  body.copy(frame, 8);
  return frame;
}

function parseWebProxyFrames(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (!buf.length) throw new Error("Empty WEB proxy frame batch.");
  const frames = [];
  let offset = 0;
  while (offset < buf.length) {
    if (buf.length - offset < 8 || frames.length >= WEB_BATCH_FRAMES) {
      throw new Error("Invalid WEB proxy frame batch.");
    }
    const type = buf.readUInt8(offset);
    const streamId = buf.readUIntBE(offset + 1, 3);
    const size = buf.readUInt32BE(offset + 4);
    const end = offset + 8 + size;
    if (size > WEB_MAX_FRAME || end > buf.length || (type === WEB_FRAME.DATA && !size)) {
      throw new Error("Invalid WEB proxy frame.");
    }
    frames.push({ type, streamId, payload: Buffer.from(buf.subarray(offset + 8, end)) });
    offset = end;
  }
  return frames;
}

// Returns { bytes } for a plain or dd-padded secret, { ee: true } for a
// TLS-emulation secret, or null for anything else. Accepts hex and
// base64url spellings, plus the 0x70 marker prefix used by webproxy links
// that carry a base path.
function decodeWebProxySecret(raw) {
  let value = String(raw || "").trim();
  while (value.endsWith("=")) value = value.slice(0, -1);
  if (!value) return null;
  let bytes = null;
  if (/^[0-9a-fA-F]+$/.test(value) && value.length % 2 === 0 && value.length >= 32) {
    bytes = Buffer.from(value, "hex");
  } else if (/^[A-Za-z0-9_-]+$/.test(value) && value.length >= 22 && value.length % 4 !== 1) {
    const decoded = Buffer.from(value, "base64url");
    if (decoded.toString("base64url") === value) bytes = decoded;
  }
  if (!bytes) return null;
  if (bytes.length === 17 && bytes[0] === 0x70) bytes = bytes.subarray(1);
  if (bytes.length >= 21 && bytes[0] === 0xee && bytes[1] === 0xee) return { ee: true };
  const valid =
    bytes.length === 16 || (bytes.length === 17 && bytes[0] === 0xdd);
  return valid ? { bytes: Buffer.from(bytes) } : null;
}

function deriveWebProxyBridgeCapability(host, basePath, secretBytes) {
  const context = basePath
    ? `tdesktop-web-proxy-bridge-v2\n${host}\n${basePath}`
    : `tdesktop-web-proxy-bridge-v1\n${host}`;
  return createHmac("sha256", secretBytes).update(context, "utf8").digest("base64url");
}

function sleepWeb(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function webRetryAfterMs(response) {
  const header = response.headers?.get?.("Retry-After");
  if (!header) return 0;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 30000);
  const when = Date.parse(header);
  return Number.isFinite(when) ? Math.min(Math.max(when - Date.now(), 0), 30000) : 0;
}

const webProxyTransports = new Map();

function webProxyTransportKey(proxy) {
  return `${proxy.host}\n${proxy.basePath || ""}\n${proxy.secret}`;
}

function getWebProxyTransport(proxy) {
  const key = webProxyTransportKey(proxy);
  let transport = webProxyTransports.get(key);
  if (!transport) {
    transport = new WebProxyTransport(proxy);
    webProxyTransports.set(key, transport);
  }
  return transport;
}

class WebProxyTransport {
  constructor(proxy) {
    this.proxy = proxy;
    this.relayBase = `https://${proxy.host}${proxy.basePath ? `/${proxy.basePath}/` : "/"}`;
    this.bootstrap = deriveWebProxyBridgeCapability(
      proxy.host,
      proxy.basePath || "",
      proxy.secretBytes,
    );
    this.sessionToken = "";
    this.carrierMode = "";
    this.sessionPromise = null;
    this.failed = false;
    this.closed = false;
    this.streams = new Map();
    this.nextStreamId = 1;
    this.closedIds = new Set();
    this.upPending = [];
    this.upSequence = 1;
    this.upRunning = false;
    this.downCursor = "0";
    this.pollController = null;
    this.webSocket = null;
    this.lanes = new Map();
  }

  async carrierRequest(path, { method = "GET", token = "", body = null, headers = {}, signal = null, retry = true } = {}) {
    let delay = 250;
    let attempts = 0;
    const deadline = Date.now() + 90000;
    for (;;) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 90000);
      timer.unref?.();
      const onAbort = () => controller.abort();
      signal?.addEventListener?.("abort", onAbort, { once: true });
      try {
        const response = await fetch(`${this.relayBase}${path}`, {
          method,
          body,
          signal: controller.signal,
          redirect: "error",
          headers: {
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(body ? { "Content-Type": "application/octet-stream" } : {}),
            ...headers,
          },
        });
        if (response.status !== 503 || !retry) return response;
        await response.arrayBuffer().catch(() => {});
        if (Date.now() >= deadline) throw new Error("WEB proxy carrier retry limit reached.");
        await sleepWeb(webRetryAfterMs(response) || delay);
        continue;
      } catch (error) {
        if (!retry || this.closed || signal?.aborted) throw error;
        attempts += 1;
        if (attempts >= 9) throw new Error("WEB proxy carrier retry limit reached.");
        await sleepWeb(delay + Math.floor(Math.random() * Math.max(1, delay / 4)));
        delay = Math.min(delay * 2, 5000);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener?.("abort", onAbort);
      }
    }
  }

  ensureSession() {
    if (this.sessionToken) return Promise.resolve();
    if (!this.sessionPromise) {
      this.sessionPromise = this.createSession().finally(() => {
        this.sessionPromise = null;
      });
    }
    return this.sessionPromise;
  }

  async createSession() {
    const hello = encodeWebProxyFrame(WEB_FRAME.HELLO, 0, Buffer.from([1]));
    const response = await this.carrierRequest("api/v1/session", {
      method: "POST",
      token: this.bootstrap,
      body: hello,
    });
    if (response.status !== 200) {
      throw new Error(`WEB proxy session creation rejected (${response.status}).`);
    }
    const token = response.headers.get("X-Session-Token") || "";
    if (!token) throw new Error("WEB proxy session token missing.");
    const welcome = parseWebProxyFrames(Buffer.from(await response.arrayBuffer()));
    if (
      welcome.length !== 1 ||
      welcome[0].type !== WEB_FRAME.WELCOME ||
      welcome[0].streamId !== 0 ||
      welcome[0].payload.length !== 0
    ) {
      throw new Error("WEB proxy session creation rejected (bad WELCOME).");
    }
    this.sessionToken = token;
    this.carrierMode = response.headers.get("X-Carrier-Mode") || "https";
    this.downCursor = response.headers.get("X-Down-Cursor") || "0";
    try {
      if (this.carrierMode === "https") {
        this.poll().catch(() => this.fail());
      } else if (this.carrierMode === "https-lanes") {
        this.pollLane(this.ensureLane(0));
      } else if (this.carrierMode === "websocket") {
        await this.openWebSocket();
      } else if (this.carrierMode === "websocket-lanes") {
        // Lanes open on demand per stream.
      } else {
        throw new Error(`WEB proxy carrier mode unsupported: ${this.carrierMode}`);
      }
    } catch (error) {
      await this.teardownSession().catch(() => {});
      throw error;
    }
    if (this.closed) this.teardownSession().catch(() => {});
  }

  url(path) {
    return `${this.relayBase.replace(/^https:/, "wss:")}${path}`;
  }

  async openWebSocket() {
    const socket = new WebSocket(this.url("api/v1/ws"), `tproxy-v1.${this.sessionToken}`);
    socket.binaryType = "arraybuffer";
    this.webSocket = socket;
    socket.onmessage = (event) => {
      try {
        if (!(event.data instanceof ArrayBuffer) || !event.data.byteLength) throw new Error("bad message");
        this.handleFrames(Buffer.from(event.data));
      } catch {
        this.fail();
      }
    };
    socket.onclose = () => {
      if (!this.closed) this.fail();
    };
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = () => reject(new Error("WEB proxy WebSocket failed."));
    });
    this.flushWebSocket();
  }

  ensureLane(id) {
    let lane = this.lanes.get(id);
    if (!lane) {
      lane = {
        id,
        sequence: 1,
        cursor: "0",
        pending: [],
        running: false,
        polling: false,
        controller: null,
        socket: null,
        opened: false,
        localClosed: false,
        finished: false,
      };
      this.lanes.set(id, lane);
    }
    return lane;
  }

  rememberClosed(id) {
    if (!id || this.closedIds.has(id)) return;
    if (this.closedIds.size >= WEB_CLOSED_ID_LIMIT) {
      this.closedIds.delete(this.closedIds.values().next().value);
    }
    this.closedIds.add(id);
  }

  // Route one encoded frame to the active carrier.
  sendFrameBuffer(frame) {
    if (!this.sessionToken || this.closed) return;
    const streamId = frame.readUIntBE(1, 3);
    if (this.carrierMode === "https") {
      this.upPending.push(frame);
      this.runUp();
    } else if (this.carrierMode === "websocket") {
      this.upPending.push(frame);
      this.flushWebSocket();
    } else if (this.carrierMode === "https-lanes") {
      const lane = this.ensureLane(streamId);
      lane.pending.push(frame);
      this.runLaneUp(lane);
    } else if (this.carrierMode === "websocket-lanes") {
      this.queueWebSocketLane(frame);
    }
  }

  sendFrame(type, streamId, payload) {
    this.sendFrameBuffer(encodeWebProxyFrame(type, streamId, payload));
  }

  joinPending(pending) {
    let bytes = 0;
    let count = 0;
    while (count < pending.length) {
      if (count > 0 && (bytes + pending[count].length > WEB_BATCH_BYTES || count >= WEB_BATCH_FRAMES)) break;
      bytes += pending[count].length;
      count += 1;
    }
    return Buffer.concat(pending.splice(0, count));
  }

  async runUp() {
    if (this.upRunning) return;
    this.upRunning = true;
    try {
      while (!this.closed && this.sessionToken && this.upPending.length) {
        const body = this.joinPending(this.upPending);
        const sequence = String(this.upSequence);
        const response = await this.carrierRequest("api/v1/up", {
          method: "POST",
          token: this.sessionToken,
          body,
          headers: { "X-Up-Seq": sequence },
        });
        if (response.status !== 204 || response.headers.get("X-Up-Ack") !== sequence) {
          throw new Error("WEB proxy uplink rejected.");
        }
        this.upSequence += 1;
      }
    } catch {
      this.fail();
    } finally {
      this.upRunning = false;
      if (!this.closed && this.sessionToken && this.upPending.length) this.runUp();
    }
  }

  flushWebSocket() {
    const socket = this.webSocket;
    if (!socket || socket.readyState !== WebSocket.OPEN || !this.upPending.length) return;
    try {
      socket.send(this.joinPending(this.upPending));
    } catch {
      this.fail();
    }
  }

  async poll() {
    while (!this.closed && this.sessionToken) {
      try {
        this.pollController = new AbortController();
        const response = await this.carrierRequest("api/v1/down", {
          method: "POST",
          token: this.sessionToken,
          headers: { "X-Down-Cursor": this.downCursor },
          signal: this.pollController.signal,
        });
        if (response.status === 204) continue;
        if (response.status !== 200) throw new Error("WEB proxy downlink rejected.");
        const next = response.headers.get("X-Down-Cursor") || "";
        const data = Buffer.from(await response.arrayBuffer());
        if (!next || !data.length) throw new Error("Invalid WEB proxy downlink response.");
        this.handleFrames(data);
        this.downCursor = next;
      } catch {
        if (!this.closed) this.fail();
        return;
      }
    }
  }

  async runLaneUp(lane) {
    if (lane.running) return;
    lane.running = true;
    try {
      while (!this.closed && this.sessionToken && lane.pending.length && !lane.finished) {
        const body = this.joinPending(lane.pending);
        const sequence = String(lane.sequence);
        const response = await this.carrierRequest("api/v1/up", {
          method: "POST",
          token: this.sessionToken,
          body,
          headers: { "X-Up-Seq": sequence, "X-Lane-ID": String(lane.id) },
        });
        if (response.status !== 204 || response.headers.get("X-Up-Ack") !== sequence) {
          throw new Error("WEB proxy lane uplink rejected.");
        }
        lane.sequence += 1;
        if (!lane.polling) this.pollLane(lane);
      }
    } catch {
      this.fail();
    } finally {
      lane.running = false;
      if (!this.closed && this.sessionToken && lane.pending.length && !lane.finished) {
        this.runLaneUp(lane);
      }
    }
  }

  async pollLane(lane) {
    if (lane.polling) return;
    lane.polling = true;
    try {
      while (!this.closed && this.sessionToken && this.lanes.get(lane.id) === lane) {
        lane.controller = new AbortController();
        const response = await this.carrierRequest("api/v1/down", {
          method: "POST",
          token: this.sessionToken,
          headers: { "X-Down-Cursor": lane.cursor, "X-Lane-ID": String(lane.id) },
          signal: lane.controller.signal,
        });
        if (response.status === 204) {
          if (response.headers.get("X-Lane-Closed") === "1") {
            this.lanes.delete(lane.id);
            this.rememberClosed(lane.id);
            const socket = this.streams.get(lane.id);
            if (socket) socket.remoteClose();
            return;
          }
          continue;
        }
        if (response.status !== 200) throw new Error("WEB proxy lane downlink rejected.");
        const next = response.headers.get("X-Down-Cursor") || "";
        const data = Buffer.from(await response.arrayBuffer());
        if (!next || !data.length) throw new Error("Invalid WEB proxy lane downlink response.");
        const frames = parseWebProxyFrames(data);
        if (frames.some((frame) => frame.streamId !== lane.id)) {
          throw new Error("WEB proxy cross-lane frame.");
        }
        this.handleFrames(data, lane.id);
        lane.cursor = next;
      }
    } catch {
      if (!this.closed) this.fail();
    } finally {
      lane.polling = false;
      lane.controller = null;
    }
  }

  queueWebSocketLane(frame) {
    const streamId = frame.readUIntBE(1, 3);
    const type = frame.readUInt8(0);
    let lane = this.lanes.get(streamId);
    if (!lane) {
      if (type !== WEB_FRAME.OPEN) return;
      lane = this.ensureLane(streamId);
    }
    if (lane.finished) return;
    lane.pending.push(frame);
    if (type === WEB_FRAME.CLOSE) lane.localClosed = true;
    if (!lane.socket) this.openWebSocketLane(lane);
    else this.flushWebSocketLane(lane);
  }

  openWebSocketLane(lane) {
    const socket = new WebSocket(
      this.url("api/v1/ws"),
      `tproxy-lane-v1.${this.sessionToken}.${lane.id}`,
    );
    socket.binaryType = "arraybuffer";
    lane.socket = socket;
    socket.onopen = () => {
      lane.opened = true;
      this.flushWebSocketLane(lane);
    };
    socket.onmessage = (event) => {
      try {
        if (!(event.data instanceof ArrayBuffer) || !event.data.byteLength) throw new Error("bad message");
        const data = Buffer.from(event.data);
        const frames = parseWebProxyFrames(data);
        if (frames.some((frame) => frame.streamId !== lane.id)) throw new Error("cross-lane frame");
        this.handleFrames(data, lane.id);
      } catch {
        this.fail();
      }
    };
    socket.onerror = () => {};
    socket.onclose = () => {
      if (this.closed || lane.finished) return;
      if (!lane.opened) {
        this.fail();
        return;
      }
      lane.finished = true;
      this.lanes.delete(lane.id);
      this.rememberClosed(lane.id);
      const stream = this.streams.get(lane.id);
      if (stream && !lane.localClosed) stream.remoteClose();
    };
  }

  flushWebSocketLane(lane) {
    const socket = lane.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN || !lane.pending.length || lane.finished) return;
    try {
      socket.send(this.joinPending(lane.pending));
    } catch {
      this.fail();
    }
  }

  handleFrames(buffer, laneId = null) {
    for (const frame of parseWebProxyFrames(buffer)) {
      if (laneId !== null && frame.streamId !== laneId) throw new Error("WEB proxy cross-lane frame.");
      switch (frame.type) {
        case WEB_FRAME.DATA: {
          const socket = this.streams.get(frame.streamId);
          if (!socket) {
            if (this.closedIds.has(frame.streamId)) continue;
            throw new Error("WEB proxy frame for unknown stream.");
          }
          socket.deliver(frame.payload);
          break;
        }
        case WEB_FRAME.CLOSE: {
          const socket = this.streams.get(frame.streamId);
          if (socket) socket.remoteClose();
          else if (!this.closedIds.has(frame.streamId)) throw new Error("WEB proxy CLOSE for unknown stream.");
          break;
        }
        case WEB_FRAME.WINDOW: {
          if (frame.payload.length !== 4) throw new Error("Invalid WEB proxy WINDOW frame.");
          const socket = this.streams.get(frame.streamId);
          if (!socket) {
            if (this.closedIds.has(frame.streamId)) continue;
            throw new Error("WEB proxy WINDOW for unknown stream.");
          }
          socket.addSendCredit(frame.payload.readUInt32BE(0));
          break;
        }
        case WEB_FRAME.PING:
          if (frame.streamId !== 0) throw new Error("WEB proxy PING on nonzero stream.");
          this.sendFrame(WEB_FRAME.PONG, 0, frame.payload);
          break;
        case WEB_FRAME.PONG:
          if (frame.streamId !== 0) throw new Error("WEB proxy PONG on nonzero stream.");
          break;
        case WEB_FRAME.BYE:
          throw new Error("WEB proxy relay closed the carrier.");
        default:
          throw new Error(`WEB proxy unsupported frame type ${frame.type}.`);
      }
    }
  }

  async openStream(socket) {
    const streamId = this.nextStreamId++;
    socket.streamId = streamId;
    this.streams.set(streamId, socket);
    try {
      await this.ensureSession();
      if (this.closed || this.failed) throw new Error("WEB proxy carrier closed.");
      this.sendFrame(WEB_FRAME.OPEN, streamId, Buffer.alloc(0));
    } catch (error) {
      this.streams.delete(streamId);
      this.rememberClosed(streamId);
      throw error;
    }
  }

  closeStream(socket, notify = true) {
    const streamId = socket.streamId;
    if (!streamId) return;
    this.streams.delete(streamId);
    this.rememberClosed(streamId);
    if (notify && this.sessionToken && !this.closed) {
      if (this.carrierMode === "websocket-lanes") {
        const lane = this.lanes.get(streamId);
        if (lane && lane.socket) {
          this.sendFrame(WEB_FRAME.CLOSE, streamId, Buffer.alloc(0));
          try { lane.socket.close(); } catch {}
          lane.finished = true;
          this.lanes.delete(streamId);
        }
      } else {
        this.sendFrame(WEB_FRAME.CLOSE, streamId, Buffer.alloc(0));
      }
    }
  }

  fail() {
    if (this.failed || this.closed) return;
    this.failed = true;
    const streams = [...this.streams.values()];
    this.streams.clear();
    for (const socket of streams) socket.remoteClose();
    this.teardownSession().catch(() => {});
    if (webProxyTransports.get(webProxyTransportKey(this.proxy)) === this) {
      webProxyTransports.delete(webProxyTransportKey(this.proxy));
    }
  }

  async teardownSession() {
    const token = this.sessionToken;
    this.sessionToken = "";
    this.pollController?.abort();
    for (const lane of this.lanes.values()) {
      lane.controller?.abort();
      try { lane.socket?.close(); } catch {}
      lane.finished = true;
    }
    this.lanes.clear();
    try { this.webSocket?.close(); } catch {}
    this.webSocket = null;
    if (token) {
      await fetch(`${this.relayBase}api/v1/session`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
        redirect: "error",
      }).catch(() => {});
    }
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    const streams = [...this.streams.values()];
    this.streams.clear();
    for (const socket of streams) socket.remoteClose();
    await this.teardownSession();
    if (webProxyTransports.get(webProxyTransportKey(this.proxy)) === this) {
      webProxyTransports.delete(webProxyTransportKey(this.proxy));
    }
  }
}

class PromisedWebProxySockets {
  constructor(proxy) {
    this.proxy = proxy;
    this.transport = null;
    this.streamId = 0;
    this.closed = true;
    this.stream = Buffer.alloc(0);
    this.waiters = [];
    this.sendCredit = WEB_WINDOW_BYTES;
    this.uplink = [];
    this.uplinkBytes = 0;
    this.windowPending = 0;
    this.windowTimer = null;
  }

  _wake() {
    const waiters = this.waiters.splice(0);
    for (const resolve of waiters) resolve();
  }

  async _waitForBytes(minBytes) {
    while (this.stream.length < minBytes && !this.closed) {
      await new Promise((resolve) => this.waiters.push(resolve));
    }
    if (this.stream.length < minBytes) throw new Error("NetSocket was closed");
  }

  _grantReadCredit(bytes) {
    if (!this.streamId || this.closed || !bytes) return;
    this.windowPending += bytes;
    if (this.windowPending >= 256 * 1024) {
      this._flushWindow();
      return;
    }
    if (!this.windowTimer) {
      this.windowTimer = setTimeout(() => {
        this.windowTimer = null;
        this._flushWindow();
      }, 20);
      this.windowTimer.unref?.();
    }
  }

  _flushWindow() {
    if (!this.windowPending || !this.streamId || !this.transport) return;
    const payload = Buffer.alloc(4);
    payload.writeUInt32BE(this.windowPending, 0);
    this.windowPending = 0;
    this.transport.sendFrame(WEB_FRAME.WINDOW, this.streamId, payload);
  }

  async read(number) {
    if (number == null) return this.readAll();
    if (!number) return Buffer.alloc(0);
    await this._waitForBytes(number);
    const result = Buffer.from(this.stream.subarray(0, number));
    this.stream = this.stream.subarray(number);
    this._grantReadCredit(result.length);
    return result;
  }

  async readExactly(number) {
    let data = Buffer.alloc(0);
    while (data.length < number) {
      const chunk = await this.read(number - data.length);
      if (!chunk.length) throw new Error("NetSocket was closed");
      data = Buffer.concat([data, chunk]);
    }
    return data;
  }

  async readAll() {
    await this._waitForBytes(1);
    const result = Buffer.from(this.stream);
    this.stream = Buffer.alloc(0);
    this._grantReadCredit(result.length);
    return result;
  }

  async connect(port, ip) {
    this.stream = Buffer.alloc(0);
    this.closed = false;
    this.sendCredit = WEB_WINDOW_BYTES;
    this.uplink = [];
    this.uplinkBytes = 0;
    this.transport = getWebProxyTransport(this.proxy);
    await this.transport.openStream(this);
    return this;
  }

  deliver(data) {
    if (this.closed) return;
    this.stream = Buffer.concat([this.stream, Buffer.from(data)]);
    this._wake();
  }

  addSendCredit(delta) {
    this.sendCredit += delta;
    this._flushUplink();
  }

  _flushUplink() {
    if (!this.transport || !this.streamId || this.closed) return;
    while (this.uplink.length && this.sendCredit > 0) {
      const head = this.uplink[0];
      const take = Math.min(head.length, this.sendCredit, WEB_DATA_CHUNK);
      const chunk = head.subarray(0, take);
      this.sendCredit -= take;
      this.uplinkBytes -= take;
      if (take === head.length) this.uplink.shift();
      else this.uplink[0] = head.subarray(take);
      this.transport.sendFrame(WEB_FRAME.DATA, this.streamId, Buffer.from(chunk));
    }
  }

  write(data) {
    if (this.closed) throw new Error("NetSocket was closed");
    const buf = Buffer.from(data);
    for (let offset = 0; offset < buf.length; offset += WEB_DATA_CHUNK) {
      this.uplink.push(Buffer.from(buf.subarray(offset, offset + WEB_DATA_CHUNK)));
    }
    this.uplinkBytes += buf.length;
    if (this.uplinkBytes > WEB_STREAM_UPLINK_LIMIT) {
      this.remoteClose();
      this.transport?.closeStream(this);
      return;
    }
    this._flushUplink();
  }

  remoteClose() {
    if (this.closed && !this.streamId) return;
    this.closed = true;
    if (this.windowTimer) {
      clearTimeout(this.windowTimer);
      this.windowTimer = null;
    }
    this.streamId = this.streamId;
    this._wake();
  }

  async close() {
    const wasClosed = this.closed;
    this.closed = true;
    if (this.windowTimer) {
      clearTimeout(this.windowTimer);
      this.windowTimer = null;
    }
    this._wake();
    if (this.transport && this.streamId && !wasClosed) {
      this.transport.closeStream(this);
    }
  }

  toString() {
    return "PromisedWebProxySocket";
  }
}

function toPlainId(value) {
  if (value === undefined || value === null) return "";
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "object" && typeof value.toString === "function") {
    return value.toString();
  }
  return String(value || "").trim();
}

function resolveTelegramSourceRef(source) {
  const username = String(source?.source_username || "")
    .trim()
    .replace(/^@+/, "");
  if (username) return `@${username}`;

  const raw = String(source?.source_chat_id || source?.source_raw || "").trim();
  if (/^-?\d+$/.test(raw)) return Number(raw);
  return raw;
}

function resolveEntityTitle(entity, source) {
  const title =
    String(entity?.title || entity?.firstName || entity?.username || "").trim() ||
    String(source?.source_title || "").trim();
  if (title) return title;
  const username = String(source?.source_username || "").trim();
  if (username) return `@${username.replace(/^@+/, "")}`;
  return "Telegram channel";
}

function resolveEntityUsername(entity, source) {
  return (
    String(entity?.username || "")
      .trim()
      .replace(/^@+/, "")
      .toLowerCase() ||
    String(source?.source_username || "")
      .trim()
      .replace(/^@+/, "")
      .toLowerCase()
  );
}

function resolveEntityChatId(entity, source) {
  return (
    toPlainId(entity?.id) ||
    String(source?.source_chat_id || source?.source_raw || "").trim()
  );
}

function extractTelegramPostText(message) {
  return String(message?.message || message?.text || "").trim();
}

function truncateBody(body, maxChars) {
  const text = String(body || "");
  const limit = Math.max(1, Number(maxChars || 4000));
  if (text.length <= limit) return text;
  if (limit <= 3) return text.slice(0, limit);
  return `${text.slice(0, limit - 3)}...`;
}

function buildTelegramOriginLabel(source = {}) {
  const title = String(source?.title || source?.source_title || "").trim();
  if (title) return `Telegram: ${title}`;
  const username = String(source?.username || source?.source_username || "")
    .trim()
    .replace(/^@+/, "");
  if (username) return `Telegram: @${username}`;
  return "Telegram channel";
}

function buildSongbirdOriginLabel(source = {}) {
  const title = String(source?.title || source?.source_title || "").trim();
  if (title) return `Songbird: ${title}`;
  const username = String(source?.username || source?.source_username || "")
    .trim()
    .replace(/^@+/, "");
  if (username) return `Songbird: @${username}`;
  const sourceUrl = String(source?.source_url || "").trim();
  if (sourceUrl) {
    try {
      return `Songbird: ${new URL(sourceUrl).hostname}`;
    } catch {
      return `Songbird: ${sourceUrl}`;
    }
  }
  return "Songbird channel";
}

function computeTextExpiryIso(retentionDays) {
  const days = Number(retentionDays || 0);
  if (!Number.isFinite(days) || days <= 0) return null;
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function toFiniteNumber(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "bigint") {
    const asNumber = Number(value);
    return Number.isFinite(asNumber) ? asNumber : null;
  }
  if (typeof value === "object") {
    if (typeof value.toJSNumber === "function") {
      try {
        const asNumber = value.toJSNumber();
        return Number.isFinite(asNumber) ? asNumber : null;
      } catch {
        return null;
      }
    }
    if (typeof value.valueOf === "function") {
      const primitive = value.valueOf();
      if (primitive !== value) return toFiniteNumber(primitive);
    }
  }
  const asNumber = Number(value);
  return Number.isFinite(asNumber) ? asNumber : null;
}

function normalizeMessageId(value) {
  const number = toFiniteNumber(value);
  return number && number > 0 ? Math.trunc(number) : 0;
}

function firstTextFromMessages(messages = []) {
  for (const message of messages) {
    const text = extractTelegramPostText(message);
    if (text) return text;
  }
  return "";
}

function buildTelegramMediaIds(messages = []) {
  return Array.from(
    new Set(
      messages
        .filter((message) => Boolean(message?.hasMedia || message?.media))
        .map((message) => normalizeMessageId(message?.id))
        .filter(Boolean),
    ),
  );
}

function extensionForMimeType(mimeType = "") {
  const type = String(mimeType || "").toLowerCase();
  const map = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/gif": ".gif",
    "image/webp": ".webp",
    "image/bmp": ".bmp",
    "video/mp4": ".mp4",
    "video/quicktime": ".mov",
    "video/webm": ".webm",
    "video/x-matroska": ".mkv",
    "video/x-msvideo": ".avi",
    "audio/mpeg": ".mp3",
    "audio/mp4": ".m4a",
    "audio/ogg": ".ogg",
    "audio/wav": ".wav",
    "audio/webm": ".webm",
    "application/pdf": ".pdf",
    "application/zip": ".zip",
    "application/x-7z-compressed": ".7z",
    "application/x-rar-compressed": ".rar",
    "application/msword": ".doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
      ".docx",
    "application/vnd.ms-excel": ".xls",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
      ".xlsx",
    "application/vnd.ms-powerpoint": ".ppt",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation":
      ".pptx",
    "text/plain": ".txt",
  };
  return map[type] || "";
}

function summarizeMediaFiles(files = []) {
  if (!Array.isArray(files) || !files.length) return "";
  const videoCount = files.filter((file) =>
    String(file?.mimeType || "").toLowerCase().startsWith("video/"),
  ).length;
  const imageCount = files.filter((file) =>
    String(file?.mimeType || "").toLowerCase().startsWith("image/"),
  ).length;
  const audioCount = files.filter((file) =>
    String(file?.mimeType || "").toLowerCase().startsWith("audio/"),
  ).length;
  const docCount = Math.max(0, files.length - videoCount - imageCount - audioCount);
  if (files.length === 1) {
    if (videoCount === 1) return "Sent a video";
    if (imageCount === 1) return "Sent a photo";
    if (audioCount === 1) return "Sent a voice message";
    if (docCount === 1) return "Sent a document";
    return "Sent a media file";
  }
  if (videoCount === files.length) return `Sent ${videoCount} videos`;
  if (imageCount === files.length) return `Sent ${imageCount} photos`;
  if (audioCount === files.length) return `Sent ${audioCount} voice messages`;
  if (docCount === files.length) return `Sent ${docCount} documents`;
  return `Sent ${files.length} media files`;
}

function normalizeWebProxyHost(hostname) {
  const host = String(hostname || "").trim().toLowerCase().replace(/\.$/, "");
  if (!host || host.length > 253 || !host.includes(".") || net.isIP(host)) return "";
  for (const label of host.split(".")) {
    if (!label || label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) return "";
  }
  // "Ends in a number" hosts are IP shorthands, not DNS names.
  const last = host.split(".").at(-1);
  if (/^\d+$/.test(last) || /^0x[0-9a-f]*$/i.test(last)) return "";
  return host;
}

function normalizeWebProxyBasePath(pathname) {
  const path = String(pathname || "").replace(/^\/+/, "").replace(/\/+$/, "");
  if (!path) return "";
  if (path.length > 128) return null;
  for (const segment of path.split("/")) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(segment)) return null;
  }
  return path;
}

function buildWebProxy(hostname, pathname, secretRaw, logger) {
  const host = normalizeWebProxyHost(hostname);
  if (!host) {
    logger?.("[remote-channel] Web proxy URL must include a valid DNS hostname.");
    return undefined;
  }
  const basePath = normalizeWebProxyBasePath(pathname);
  if (basePath === null) {
    logger?.("[remote-channel] Web proxy URL base path is invalid.");
    return undefined;
  }
  const decoded = decodeWebProxySecret(secretRaw);
  if (!decoded) {
    logger?.("[remote-channel] Web proxy URL must include a valid MTProxy secret (16-byte hex or base64url).");
    return undefined;
  }
  if (decoded.ee) {
    logger?.("[remote-channel] Web proxy does not support ee (TLS-emulation) MTProxy secrets.");
    return undefined;
  }
  return {
    webProxy: true,
    MTProxy: true,
    ip: host,
    port: 443,
    host,
    basePath,
    secret: decoded.bytes.toString("hex"),
    secretBytes: decoded.bytes,
    timeout: 10,
  };
}

function parseWebProxyLink(url) {
  const server = url.searchParams.get("server") || "";
  const secret = url.searchParams.get("secret") || "";
  let address;
  try {
    address = new URL(`https://${server.replace(/^https:\/\//i, "")}`);
  } catch {
    return undefined;
  }
  if (address.port && address.port !== "443") return undefined;
  // Marker-prefixed secrets are decoded by buildWebProxy -> decodeWebProxySecret.
  return buildWebProxy(address.hostname, address.pathname, secret, null);
}

function parseTelegramProxy(proxyUrl, logger = null) {
  const raw = String(proxyUrl || "").trim();
  if (!raw) return undefined;

  try {
    const url = new URL(raw);
    const protocol = url.protocol.toLowerCase();
    // Telegram WEB proxy links: tg://webproxy?... and https://t.me/webproxy?...
    if (
      protocol === "tg:" &&
      url.hostname.toLowerCase() === "webproxy"
    ) {
      const parsed = parseWebProxyLink(url);
      if (!parsed) logger?.("[remote-channel] Invalid Telegram webproxy link.");
      return parsed;
    }
    if (
      protocol === "https:" &&
      url.hostname.toLowerCase() === "t.me" &&
      url.pathname === "/webproxy"
    ) {
      const parsed = parseWebProxyLink(url);
      if (!parsed) logger?.("[remote-channel] Invalid Telegram webproxy link.");
      return parsed;
    }
    if (protocol === "webproxy:") {
      if (url.port && url.port !== "443") {
        logger?.("[remote-channel] Web proxy port must be 443.");
        return undefined;
      }
      const secret =
        decodeURIComponent(url.password || "") ||
        decodeURIComponent(url.username || "") ||
        url.searchParams.get("secret") ||
        "";
      return buildWebProxy(url.hostname, url.pathname, secret, logger);
    }
    const port = Number(url.port || 0);
    if (!url.hostname || !port) {
      logger?.("[remote-channel] Telegram proxy URL must include host and port.");
      return undefined;
    }
    if (protocol === "socks5:" || protocol === "socks4:") {
      return {
        ip: url.hostname,
        port,
        socksType: protocol === "socks5:" ? 5 : 4,
        username: decodeURIComponent(url.username || "") || undefined,
        password: decodeURIComponent(url.password || "") || undefined,
        timeout: 10,
      };
    }
    if (protocol === "http:" || protocol === "https:") {
      return {
        httpProxy: true,
        protocol,
        ip: url.hostname,
        port,
        username: decodeURIComponent(url.username || "") || undefined,
        password: decodeURIComponent(url.password || "") || undefined,
        timeout: 10,
      };
    }
    if (protocol === "mtproxy:") {
      const secret =
        decodeURIComponent(url.password || "") ||
        decodeURIComponent(url.username || "") ||
        String(url.pathname || "").replace(/^\/+/, "");
      if (!secret) {
        logger?.("[remote-channel] MTProxy URL must include a secret.");
        return undefined;
      }
      return {
        MTProxy: true,
        ip: url.hostname,
        port,
        secret,
        timeout: 10,
      };
    }
    logger?.(
      "[remote-channel] Telegram MTProto mode supports http://, https://, socks4://, socks5://, mtproxy://, or webproxy:// proxy URLs.",
    );
  } catch (error) {
    logger?.(`[remote-channel] invalid Telegram proxy URL: ${errorMessage(error)}`);
  }

  return undefined;
}

function getTelegramClientConnectionOptions(proxyUrl, logger = null) {
  const proxy = parseTelegramProxy(proxyUrl, logger);
  if (!proxy) return {};
  if (proxy.httpProxy) {
    return { proxy, networkSocket: PromisedHttpProxySockets };
  }
  if (proxy.webProxy) {
    return { proxy, networkSocket: PromisedWebProxySockets };
  }
  return { proxy };
}

function serializeTelegramMessage(message) {
  return {
    id: Number(message?.id || 0) || 0,
    message: String(message?.message || message?.text || ""),
    date: Number(message?.date || 0) || null,
    groupedId: toPlainId(message?.groupedId) || null,
    hasMedia: Boolean(message?.media),
    post: Boolean(message?.post),
  };
}

function groupTelegramMessagesForQueue(messages = []) {
  const groups = [];
  const albumGroups = new Map();

  messages.forEach((message) => {
    const groupedId = toPlainId(message?.groupedId) || "";
    if (!groupedId) {
      groups.push([message]);
      return;
    }

    let group = albumGroups.get(groupedId);
    if (!group) {
      group = [];
      albumGroups.set(groupedId, group);
      groups.push(group);
    }
    group.push(message);
  });

  return groups;
}

export function createRemoteChannelManager(deps = {}) {
  const {
    config = {},
    computeExpiryIso,
    createMessageFiles,
    createOrReuseMessage,
    crypto,
    debugLog = () => {},
    dispatchMirrorMedia,
    emitChatEvent,
    emitSseEvent,
    enqueueVideoTranscodeJob,
    ensureFfmpegAvailable,
    findChatById,
    findUserById,
    fs,
    getRemoteChannelProviderState,
    getRemoteChannelSourceById,
    getUploadKind,
    hasEnoughFreeDiskSpace,
    isDangerousUploadFile,
    listEnabledRemoteChannelSources,
    listChatMembers,
    listMessageFilesByMessageIds,
    listMutedUserIdsForChat,
    enqueueRemoteChannelQueueItem,
    releaseStaleRemoteChannelQueueItems,
    claimNextRemoteChannelQueueItem,
    markRemoteChannelQueueItemDone,
    markRemoteChannelQueueItemRetry,
    markRemoteChannelQueueItemSkipped,
    skipAllRemoteChannelQueueItems: skipAllRemoteChannelQueueItemsDb,
    skipCurrentRemoteChannelQueueItem: skipCurrentRemoteChannelQueueItemDb,
    getCurrentRemoteChannelQueueItemId,
    path,
    probeVideoMetadata,
    sanitizeDurationSeconds,
    sanitizePositiveInt,
    sendPushNotificationToUsers,
    isUserConnected,
    setMessageExpiresAt,
    setMessageForwardOrigin,
    setRemoteChannelProviderState,
    storageEncryption,
    storageProvider,
    updateChannelChat,
    updateRemoteChannelSourceError,
    updateRemoteChannelSourceSeen,
  } = deps;

  const resolveMaybePromise = async (value) =>
    value && typeof value.then === "function" ? await value : value;

  let apiId = Number(config.telegramApiId || 0);
  let apiHash = String(config.telegramApiHash || "").trim();
  let sessionString = String(config.telegramSessionString || "").trim();
  // The manager is enabled if the feature is on — Songbird sources work without
  // Telegram credentials. Telegram sources additionally require apiId/hash/session.
  const enabled = Boolean(config.enabled);
  const tickMode = Boolean(config.tickMode);
  const pollIntervalMs = Math.max(1000, Number(config.pollIntervalMs || 5000));
  const pollLimit = Math.max(1, Math.min(100, Number(config.telegramPollLimit || 50)));
  // Sync metadata once every 60 poll cycles (e.g., every 5 minutes if polling every 5s)
  const metadataSyncIntervalMs = pollIntervalMs * 60;
  const queueIntervalMs = Math.max(250, Number(config.queueIntervalMs || 1000));
  const maxAttempts = Math.max(1, Number(config.queueMaxAttempts || 10));
  const staleLockMs = Math.max(10_000, Number(config.queueStaleLockMs || 5 * 60_000));
  const queueBatchSize = Math.max(1, Math.min(50, Number(config.queueBatchSize || 10)));
  const queueConcurrency = Math.max(1, Math.min(50, Number(config.queueConcurrency || 3)));
  const providerStateHeartbeatMs = Math.max(
    pollIntervalMs,
    Number(config.providerStateHeartbeatMs || 60_000),
  );
  const messageTextRetentionDays = Number(config.messageTextRetentionDays || 0);
  const messageFileRetentionDays = Number(config.messageFileRetentionDays || 0);
  const messageMaxChars = Math.max(1, Number(config.messageMaxChars || 4000));
  const fileUploadEnabled = Boolean(config.fileUploadEnabled);
  const messageFileLimits = config.messageFileLimits || {};
  const maxMediaFilesPerMessage = Math.max(
    1,
    Number(messageFileLimits.maxFiles || 10),
  );
  const maxMediaFileSizeBytes = Math.max(
    1,
    Number(messageFileLimits.maxFileSizeBytes || 25 * 1024 * 1024),
  );
  const maxMediaTotalBytes = Math.max(
    1,
    Number(messageFileLimits.maxTotalBytes || 75 * 1024 * 1024),
  );
  const transcodeVideosToH264 = Boolean(config.transcodeVideosToH264);
  const uploadRootDir = String(config.uploadRootDir || "").trim();
  const avatarUploadRootDir = String(config.avatarUploadRootDir || "").trim();
  const lockOwner = `songbird-${process.pid}`;
  // Entity cache: keyed by "sourceId:sourceRef". Cap at 200 entries with LRU
  // eviction to avoid unbounded growth from Telegram entity objects.
  const ENTITY_CACHE_MAX = 200;
  const entityCache = new Map();
  const metadataSyncTimestamps = new Map(); // sourceId → lastSyncTimestamp
  const connectionOptions = getTelegramClientConnectionOptions(config.proxyUrl, (message) =>
    console.warn(message),
  );

  let stopped = true;
  let pollLoopRunning = false;
  let queueLoopRunning = false;
  let tickInFlight = false;
  let queueTimer = null;
  let client = null;
  let clientConnectPromise = null;
  let clientResetRequired = false;
  let clientResetReason = "";
  let lastProviderStateSavedAt = 0;

  // Set of queue item IDs that have been aborted while in-flight. The worker
  // checks this at each async yield point and stops processing the item early.
  const abortedItemIds = new Set();
  // Set of source IDs for which ALL active items should be aborted.
  const abortedSourceIds = new Set();

  const log = (...args) => debugLog("remote-channel", ...args);

  function isRemoteStorage() {
    const type = storageProvider?.type;
    return (
      (type === "remote" || type === "s3") &&
      typeof storageProvider?.uploadBuffer === "function"
    );
  }

  // Upload a mirrored file to bucket storage (remote driver only) and remove the local copy.
  async function uploadMirroredFileToBucket({ filePath, storageKey, mimeType }) {
    if (!isRemoteStorage() || !filePath || !storageKey) return null;
    try {
      const readFile =
        fs?.promises?.readFile?.bind(fs.promises) || fs?.readFileSync?.bind(fs);
      const unlinkFile =
        fs?.promises?.unlink?.bind(fs.promises) || fs?.unlinkSync?.bind(fs);
      if (typeof readFile !== "function") return null;
      const encryptedBytes = await readFile(filePath);
      const uploadBytes =
        typeof storageEncryption?.decryptBuffer === "function"
          ? storageEncryption.decryptBuffer(encryptedBytes)
          : encryptedBytes;
      await storageProvider.uploadBuffer(
        storageKey,
        uploadBytes,
        mimeType || "application/octet-stream",
      );
      if (typeof unlinkFile === "function") {
        try {
          await unlinkFile(filePath);
        } catch {
          // Local cleanup is best-effort; the bucket copy already succeeded.
        }
      }
      return {
        storageDriver: storageProvider.type || "s3",
        storage_driver: storageProvider.type || "s3",
        storageKey,
        storage_key: storageKey,
        encryptionType: "none",
        encryption_type: "none",
      };
    } catch (error) {
      log("storage:upload-skip", {
        storageKey,
        error: errorMessage(error),
      });
      return null;
    }
  }

  function createClient() {
    const telegramClient = new TelegramClient(new StringSession(sessionString), apiId, apiHash, {
      connectionRetries: 10,
      reconnectRetries: 10,
      retryDelay: 2000,
      autoReconnect: true,
      ...connectionOptions,
      deviceModel: "Songbird",
      systemVersion: "Songbird Server",
      appVersion: "1.0",
    });
    telegramClient.onError = async (error) => {
      if (telegramClient !== client) return;
      markTelegramClientForReset(error, "client:error");
    };
    return telegramClient;
  }

  function isTelegramConnectionError(error) {
    const message = errorMessage(error).toLowerCase();
    const code = String(error?.code || "").toLowerCase();
    return (
      [
        "timeout",
        "cannot send requests while disconnected",
        "please reconnect",
        "maximum reconnection retries",
        "connection closed",
        "connection reset",
        "connection refused",
        "not connected",
        "netsocket was closed",
        "socket closed",
        "econnreset",
        "econnrefused",
        "etimedout",
        "enotfound",
        "ehostunreach",
        "enetunreach",
      ].some((needle) => message.includes(needle) || code.includes(needle))
    );
  }

  function telegramClientStatus(activeClient = client) {
    const sender = activeClient?._sender;
    return {
      connected: Boolean(activeClient?.connected),
      reconnecting: Boolean(sender?.isReconnecting),
      userDisconnected: Boolean(sender?.userDisconnected),
      transportConnected:
        typeof sender?._transportConnected === "function"
          ? Boolean(sender._transportConnected())
          : Boolean(activeClient?.connected),
    };
  }

  function shouldResetTelegramClient(activeClient = client) {
    if (!activeClient) return false;
    if (clientResetRequired) return true;
    const status = telegramClientStatus(activeClient);
    if (status.userDisconnected) return true;
    if (status.connected && !status.reconnecting && !status.transportConnected) {
      return true;
    }
    return false;
  }

  function markTelegramClientForReset(error, context = "client") {
    if (!isTelegramConnectionError(error)) return false;
    const message = errorMessage(error);
    clientResetRequired = true;
    clientResetReason = `${context}: ${message}`;
    log("client:reset-marked", {
      context,
      error: message,
      status: telegramClientStatus(),
    });
    return true;
  }

  async function destroyTelegramClient(activeClient, reason = "reset") {
    if (!activeClient) return;
    try {
      const disconnect =
        typeof activeClient.destroy === "function"
          ? () => activeClient.destroy()
          : () => activeClient.disconnect();
      await disconnect();
    } catch (error) {
      log("client:destroy-error", {
        reason,
        error: errorMessage(error),
      });
    }
  }

  async function resetTelegramClient(reason = "reset") {
    const staleClient = client;
    client = null;
    clientResetRequired = false;
    clientResetReason = "";
    // Entity cache is intentionally preserved across client resets: the resolved
    // Telegram entities (channel IDs, usernames) remain valid after a reconnect,
    // so clearing the cache would only add unnecessary getEntity() round-trips on
    // the first poll cycle after every reconnection.
    if (staleClient) {
      log("client:reset", { reason });
      await destroyTelegramClient(staleClient, reason);
    }
  }

  async function connectTelegramClient() {
    if (!client) {
      client = createClient();
    }

    if (shouldResetTelegramClient(client)) {
      await resetTelegramClient(clientResetReason || "unhealthy client state");
      client = createClient();
    }

    if (!client.connected) {
      await client.connect();
    }

    if (shouldResetTelegramClient(client)) {
      await resetTelegramClient(clientResetReason || "disconnected after connect");
      client = createClient();
      await client.connect();
    }

    const authorized =
      typeof client.isUserAuthorized === "function"
        ? await client.isUserAuthorized()
        : Boolean(await client.getMe().catch(() => null));
    if (!authorized) {
      throw new Error("Telegram session is not authorized.");
    }
    if (shouldResetTelegramClient(client)) {
      throw new Error(
        clientResetReason || "Telegram connection needs reconnect. Please reconnect.",
      );
    }
    return client;
  }

  async function ensureClient() {
    if (!clientConnectPromise) {
      clientConnectPromise = (async () => {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            return await connectTelegramClient();
          } catch (error) {
            if (!isTelegramConnectionError(error) || attempt > 0) {
              throw error;
            }
            await resetTelegramClient(`connect failed: ${errorMessage(error)}`);
          }
        }
        throw new Error("Unable to connect to Telegram.");
      })().finally(() => {
        clientConnectPromise = null;
      });
    }
    return clientConnectPromise;
  }

  async function cacheSourceAvatar(activeClient, source, entity) {
    if (!fs || !path || !avatarUploadRootDir) return source?.source_avatar_url || "";
    const photoId = toPlainId(entity?.photo?.photoId || entity?.photo?.id);
    if (
      photoId &&
      String(source?.source_avatar_url || "").includes(`-${photoId}.jpg`)
    ) {
      return source.source_avatar_url;
    }

    let buffer = null;
    try {
      const result = await activeClient.downloadProfilePhoto(entity, { isBig: false });
      if (Buffer.isBuffer(result) && result.length) {
        buffer = result;
      }
    } catch {
      return source?.source_avatar_url || "";
    }
    if (!buffer) return "";

    const safePhotoId = (photoId || Date.now().toString()).replace(/[^a-zA-Z0-9_-]/g, "");
    const fileName = `telegram-source-${Number(source.id)}-${safePhotoId}.jpg`;
    const filePath = path.join(avatarUploadRootDir, fileName);
    try {
      fs.mkdirSync(avatarUploadRootDir, { recursive: true });
      fs.writeFileSync(filePath, buffer);
      storageEncryption?.encryptFileInPlace?.(filePath);
      // Same URL shape as user avatars on bucket deployments.
      await uploadMirroredFileToBucket({
        filePath,
        storageKey: `uploads/avatars/${fileName}`,
        mimeType: "image/jpeg",
      });
      return `/api/uploads/avatars/${fileName}`;
    } catch {
      return source?.source_avatar_url || "";
    }
  }

  async function resolveSource(activeClient, source, options = {}) {
    const ref = resolveTelegramSourceRef(source);
    if (!ref) throw new Error("Telegram source is not configured.");

    const cacheKey = `${source.id}:${String(source.source_raw || ref)}`;
    let entity = options.forceRefresh ? null : entityCache.get(cacheKey);
    if (!entity) {
      entity = await activeClient.getEntity(ref);
      // Enforce a maximum cache size using simple LRU eviction: delete the
      // oldest entry (first inserted) when the cap is reached.
      if (entityCache.size >= ENTITY_CACHE_MAX) {
        entityCache.delete(entityCache.keys().next().value);
      }
      entityCache.set(cacheKey, entity);
    }

    const title = resolveEntityTitle(entity, source);
    const username = resolveEntityUsername(entity, source);
    const sourceChatId = resolveEntityChatId(entity, source);
    // Skip avatar download when file uploads are disabled — only sync the name.
    const avatarUrl = fileUploadEnabled
      ? await cacheSourceAvatar(activeClient, source, entity)
      : source?.source_avatar_url || "";

    return { entity, title, username, sourceChatId, avatarUrl };
  }

  async function syncResolvedSourceMetadata(
    activeClient,
    source,
    resolved = null,
    options = {},
  ) {
    const nextResolved =
      resolved || await resolveSource(activeClient, source, { forceRefresh: true });
    const targetChat = await resolveMaybePromise(findChatById(source.chat_id || null));
    if (
      targetChat &&
      Boolean(Number(source.sync_metadata || 0)) &&
      typeof updateChannelChat === "function"
    ) {
      const nextName = nextResolved.title || targetChat.name;
      const nextAvatarUrl = nextResolved.avatarUrl || null;
      const metadataChanged =
        String(nextName || "") !== String(targetChat.name || "") ||
        String(nextAvatarUrl || "") !== String(targetChat.group_avatar_url || "");
      if (metadataChanged) {
        await resolveMaybePromise(updateChannelChat(targetChat.id, {
          name: nextName,
          groupUsername: targetChat.group_username,
          groupVisibility: targetChat.group_visibility,
          allowMemberInvites: Boolean(
            Number(targetChat.allow_member_invites || 0),
          ),
          groupAvatarUrl: nextAvatarUrl,
        }));
        const members = (await resolveMaybePromise(listChatMembers(targetChat.id))) || [];
        members
          .map((member) => String(member?.username || "").toLowerCase())
          .filter(Boolean)
          .forEach((memberUsername) => {
            try {
              emitSseEvent?.(memberUsername, {
                type: "chat_list_changed",
                chatId: targetChat.id,
              });
            } catch {
              // ignore realtime list errors
            }
          });
      }
    }
    await resolveMaybePromise(updateRemoteChannelSourceSeen(source.id, {
      sourceChatId: nextResolved.sourceChatId,
      sourceUsername: nextResolved.username,
      sourceTitle: nextResolved.title,
      sourceAvatarUrl: nextResolved.avatarUrl,
      touch: options.touch,
      clearError: options.clearError,
    }));
    return nextResolved;
  }

  async function syncSourceMetadata(sourceId) {
    const source =
      typeof getRemoteChannelSourceById === "function"
        ? await resolveMaybePromise(getRemoteChannelSourceById(sourceId))
        : null;
    if (!source?.id) throw new Error("Remote Channel source is not configured.");
    if (!Number(source.enabled || 0)) {
      throw new Error("Remote Channel source is disabled.");
    }

    // Dispatch to the correct provider implementation.
    if (source.provider === "songbird") {
      return syncSongbirdSourceMetadata(source);
    }

    const activeClient = await ensureClient();
    try {
      const resolved = await syncResolvedSourceMetadata(
        activeClient,
        source,
        await resolveSource(activeClient, source, { forceRefresh: true }),
      );
      await resolveMaybePromise(updateRemoteChannelSourceError(source.id, ""));
      return resolved;
    } catch (error) {
      const message = errorMessage(error);
      await resolveMaybePromise(updateRemoteChannelSourceError(source.id, message));
      markTelegramClientForReset(error, "sync-source-metadata");
      throw error;
    }
  }

  /**
   * Fetch channel name and avatar from a remote Songbird server's public
   * metadata endpoint and apply them to the local channel if sync_metadata
   * is enabled — mirrors what syncResolvedSourceMetadata does for Telegram.
   */
  async function syncSongbirdSourceMetadata(source) {
    const sourceUrl = String(source.source_url || "").trim();
    const channelUsername = String(source.source_username || "").trim();
    if (!sourceUrl || !channelUsername) {
      throw new Error(
        "Songbird source URL or channel username is not configured.",
      );
    }

    const metaUrl = `${sourceUrl}/api/channels/${encodeURIComponent(channelUsername)}/meta`;
    let data;
    try {
      const res = await songbirdFetch(metaUrl, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
      const contentType = String(res.headers.get("content-type") || "").toLowerCase();
      if (!contentType.includes("application/json")) {
        throw new Error(
          "Target server does not support Songbird remote channels (outdated version).",
        );
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(
          body?.error || `Target server returned ${res.status}.`,
        );
      }
      data = await res.json();
    } catch (error) {
      const message = errorMessage(error);
      await resolveMaybePromise(updateRemoteChannelSourceError(source.id, message));
      throw new Error(`Songbird metadata sync failed: ${message}`);
    }

    const title = String(data?.name || "").trim();
    const remoteAvatarUrl = String(data?.avatarUrl || "").trim();

    // Download and cache the avatar locally if file uploads are enabled.
    let localAvatarUrl = source.source_avatar_url || "";
    if (fileUploadEnabled && remoteAvatarUrl && fs && path && avatarUploadRootDir) {
      try {
        // Validate the avatar URL stays on the same origin (same host as sourceUrl).
        // remoteAvatarUrl comes from an untrusted remote server, so we must ensure
        // it can't redirect the fetch to an internal/private host (SSRF).
        let avatarFetchUrl;
        try {
          // Resolve relative to sourceUrl; this also catches path traversal.
          const resolved = new URL(remoteAvatarUrl, sourceUrl);
          const base = new URL(sourceUrl);
          if (resolved.origin !== base.origin || isPrivateHost(resolved.hostname)) {
            throw new Error("Avatar URL origin does not match source server.");
          }
          await assertPublicUrl(resolved.href);
          avatarFetchUrl = resolved.href;
        } catch {
          // If the URL is invalid or off-origin, skip the avatar download silently.
          avatarFetchUrl = null;
        }
        if (!avatarFetchUrl) throw new Error("Avatar URL is invalid or off-origin.");
        const avatarRes = await songbirdFetch(avatarFetchUrl, {
          signal: AbortSignal.timeout(15_000),
        });
        if (avatarRes.ok) {
          const buffer = Buffer.from(await avatarRes.arrayBuffer());
          if (buffer.length > 0) {
            const safeUsername = channelUsername.replace(/[^a-zA-Z0-9_-]/g, "");
            const stamp = Date.now();
            const fileName = `songbird-source-${Number(source.id)}-${safeUsername}-${stamp}.jpg`;
            const filePath = path.join(avatarUploadRootDir, fileName);
            fs.mkdirSync(avatarUploadRootDir, { recursive: true });
            fs.writeFileSync(filePath, buffer);
            storageEncryption?.encryptFileInPlace?.(filePath);
            await uploadMirroredFileToBucket({
              filePath,
              storageKey: `uploads/avatars/${fileName}`,
              mimeType: "image/jpeg",
            });
            localAvatarUrl = `/api/uploads/avatars/${fileName}`;
          }
        }
      } catch {
        // Avatar download failure is non-fatal — keep existing avatar.
      }
    }

    // Apply to the local channel if sync_metadata is enabled.
    const targetChat = await resolveMaybePromise(findChatById(source.chat_id || null));
    if (
      targetChat &&
      Boolean(Number(source.sync_metadata || 0)) &&
      typeof updateChannelChat === "function"
    ) {
      const nextName = title || targetChat.name;
      const nextAvatarUrl = localAvatarUrl || null;
      const metadataChanged =
        String(nextName || "") !== String(targetChat.name || "") ||
        String(nextAvatarUrl || "") !== String(targetChat.group_avatar_url || "");
      if (metadataChanged) {
        await resolveMaybePromise(updateChannelChat(targetChat.id, {
          name: nextName,
          groupUsername: targetChat.group_username,
          groupVisibility: targetChat.group_visibility,
          allowMemberInvites: Boolean(
            Number(targetChat.allow_member_invites || 0),
          ),
          groupAvatarUrl: nextAvatarUrl,
        }));
        const members = (await resolveMaybePromise(listChatMembers(targetChat.id))) || [];
        members
          .map((member) => String(member?.username || "").toLowerCase())
          .filter(Boolean)
          .forEach((memberUsername) => {
            try {
              emitSseEvent?.(memberUsername, {
                type: "chat_list_changed",
                chatId: targetChat.id,
              });
            } catch {
              // ignore realtime list errors
            }
          });
      }
    }

    await resolveMaybePromise(updateRemoteChannelSourceSeen(source.id, {
      sourceUsername: channelUsername,
      sourceTitle: title,
      sourceAvatarUrl: localAvatarUrl,
      touch: true,
      clearError: true,
    }));

    return { title, username: channelUsername, avatarUrl: localAvatarUrl };
  }

  async function pollSource(activeClient, source) {
    const syncMetadata = Boolean(Number(source.sync_metadata || 0));
    const sourceId = Number(source.id);
    const now = Date.now();
    const lastMetadataSync = metadataSyncTimestamps.get(sourceId) || 0;
    const shouldForceRefresh =
      syncMetadata && now - lastMetadataSync >= metadataSyncIntervalMs;

    const resolved = await syncResolvedSourceMetadata(
      activeClient,
      source,
      await resolveSource(activeClient, source, {
        forceRefresh: shouldForceRefresh,
      }),
      { touch: false },
    );

    if (shouldForceRefresh) {
      metadataSyncTimestamps.set(sourceId, now);
    }
    const lastMessageId = Number(source?.last_remote_message_id || 0) || 0;
    if (!lastMessageId) {
      const latest = await activeClient.getMessages(resolved.entity, { limit: 1 });
      const latestMessageId = Number(latest?.[0]?.id || 0) || 0;
      await resolveMaybePromise(updateRemoteChannelSourceSeen(source.id, {
        sourceChatId: resolved.sourceChatId,
        sourceUsername: resolved.username,
        sourceTitle: resolved.title,
        sourceAvatarUrl: resolved.avatarUrl,
        lastRemoteMessageId: latestMessageId,
        touch: true,
      }));
      return { queued: 0, initialized: true };
    }

    const messages = await activeClient.getMessages(resolved.entity, {
      limit: pollLimit,
      minId: lastMessageId,
      reverse: true,
    });
    const ordered = Array.from(messages || [])
      .filter((message) => Number(message?.id || 0) > lastMessageId)
      .sort((a, b) => Number(a.id || 0) - Number(b.id || 0));

    let queued = 0;
    let maxSeenId = lastMessageId;
    for (const group of groupTelegramMessagesForQueue(ordered)) {
      const validMessages = group.filter((message) =>
        Boolean(normalizeMessageId(message?.id)),
      );
      if (!validMessages.length) continue;
      const serializedMessages = validMessages.map((message) =>
        serializeTelegramMessage(message),
      );
      const firstMessage = serializedMessages[0];
      const primaryMessage =
        serializedMessages.find((message) => extractTelegramPostText(message)) ||
        firstMessage;
      const telegramMessageId = normalizeMessageId(firstMessage?.id);
      if (!telegramMessageId) continue;
      maxSeenId = Math.max(
        maxSeenId,
        ...serializedMessages.map((message) => normalizeMessageId(message?.id)),
      );
      const payloadJson = JSON.stringify({
        message: primaryMessage,
        messages: serializedMessages,
        mediaMessageIds: buildTelegramMediaIds(serializedMessages),
        source: {
          title: resolved.title,
          username: resolved.username,
          sourceChatId: resolved.sourceChatId,
          avatarUrl: resolved.avatarUrl,
        },
        receivedAt: new Date().toISOString(),
      });
      const row = await resolveMaybePromise(enqueueRemoteChannelQueueItem({
        sourceId: source.id,
        sourceVersion: source.source_version,
        telegramMessageId,
        payloadJson,
      }));
      if (row?.id) queued += 1;
    }

    await resolveMaybePromise(updateRemoteChannelSourceSeen(source.id, {
      sourceChatId: resolved.sourceChatId,
      sourceUsername: resolved.username,
      sourceTitle: resolved.title,
      sourceAvatarUrl: resolved.avatarUrl,
      lastRemoteMessageId: maxSeenId,
      touch: maxSeenId > lastMessageId,
    }));

    return { queued, initialized: false };
  }

  async function pollSongbirdSource(source) {
    const sourceUrl = String(source.source_url || "").trim();
    const channelUsername = String(source.source_username || "").trim();
    if (!sourceUrl || !channelUsername) {
      throw new Error("Songbird source URL or channel username is not configured.");
    }

    const lastMessageId = Number(source.last_remote_message_id || 0) || 0;
    const pollLimitSb = Math.max(1, Math.min(100, pollLimit));

    // On first poll, just record the latest message ID without mirroring history.
    if (!lastMessageId) {
      const initUrl = `${sourceUrl}/api/channels/${encodeURIComponent(channelUsername)}/messages?limit=1`;
      const data = await fetchSongbirdJson(initUrl);
      const latestId = Number(data?.messages?.[0]?.id || 0) || 0;
      await resolveMaybePromise(updateRemoteChannelSourceSeen(source.id, {
        sourceUsername: channelUsername,
        lastRemoteMessageId: latestId,
        touch: true,
      }));
      return { queued: 0, initialized: true };
    }

    const pollUrl =
      `${sourceUrl}/api/channels/${encodeURIComponent(channelUsername)}/messages` +
      `?afterId=${lastMessageId}&limit=${pollLimitSb}`;

    const data = await fetchSongbirdJson(pollUrl);
    const messages = Array.isArray(data?.messages) ? data.messages : [];
    const ordered = messages
      .filter((msg) => Number(msg?.id || 0) > lastMessageId)
      .sort((a, b) => Number(a.id) - Number(b.id));

    let queued = 0;
    let maxSeenId = lastMessageId;

    for (const msg of ordered) {
      const msgId = Number(msg?.id || 0);
      if (!msgId) continue;
      maxSeenId = Math.max(maxSeenId, msgId);

      const body = truncateBody(String(msg.body || "").trim(), messageMaxChars);
      // Skip messages with no text body (file-only messages from a Songbird
      // source are not yet supported — media streaming is Telegram-specific).
      if (!body) continue;

      const payloadJson = JSON.stringify({
        message: { id: msgId, body, createdAt: msg.createdAt || null },
        source: {
          title: source.source_title || "",
          username: channelUsername,
          sourceUrl,
        },
        receivedAt: new Date().toISOString(),
      });

      const row = await resolveMaybePromise(enqueueRemoteChannelQueueItem({
        sourceId: source.id,
        provider: "songbird",
        sourceVersion: source.source_version,
        // Reuse the telegram_message_id column for the remote message ID.
        telegramMessageId: msgId,
        payloadJson,
      }));
      if (row?.id) queued += 1;
    }

    if (maxSeenId > lastMessageId) {
      await resolveMaybePromise(updateRemoteChannelSourceSeen(source.id, {
        sourceUsername: channelUsername,
        lastRemoteMessageId: maxSeenId,
        touch: true,
      }));
    }

    return { queued, initialized: false };
  }

  async function pollSongbirdOnce(options = {}) {
    const sources = (await resolveMaybePromise(listEnabledRemoteChannelSources("songbird"))) || [];
    if (!sources.length) {
      if (!options.skipSleep) await sleep(pollIntervalMs);
      return { queued: 0 };
    }

    let totalQueued = 0;
    for (let i = 0; i < sources.length; i += queueConcurrency) {
      if (stopped) break;
      const batch = sources.slice(i, i + queueConcurrency);
      const results = await Promise.all(
        batch.map(async (source) => {
          if (stopped) return 0;
          try {
            const result = await pollSongbirdSource(source);
            if (source.last_error) await resolveMaybePromise(updateRemoteChannelSourceError(source.id, ""));
            return Number(result?.queued || 0);
          } catch (error) {
            const message = errorMessage(error);
            await resolveMaybePromise(updateRemoteChannelSourceError(source.id, message));
            log("poll-songbird:error", { sourceId: Number(source.id), error: message });
            return 0;
          }
        }),
      );
      totalQueued += results.reduce((sum, n) => sum + (Number(n) || 0), 0);
    }
    return { queued: totalQueued };
  }

  async function runSongbirdPollLoop() {
    // Songbird polling doesn't need a Telegram client — it's always runnable
    // as long as the feature is enabled.
    try {
      while (!stopped) {
        try {
          await pollSongbirdOnce();
        } catch (error) {
          log("poll-songbird:loop-error", { error: errorMessage(error) });
        }
        await sleep(pollIntervalMs);
      }
    } finally {
      // no state to clean up
    }
  }

  async function pollTelegramOnce(options = {}) {
    const sources = (await resolveMaybePromise(listEnabledRemoteChannelSources("telegram"))) || [];
    if (!sources.length) {
      if (!options.skipSleep) await sleep(pollIntervalMs);
      return { queued: 0 };
    }

    const activeClient = await ensureClient();

    // Poll all sources concurrently (up to queueConcurrency at a time) so that
    // a slow or large source does not delay all subsequent sources.
    let clientResetNeeded = false;
    let totalQueued = 0;
    for (let i = 0; i < sources.length; i += queueConcurrency) {
      if (stopped) break;
      const batch = sources.slice(i, i + queueConcurrency);
      const results = await Promise.all(
        batch.map(async (source) => {
          if (stopped) return 0;
          try {
            const result = await pollSource(activeClient, source);
            if (source.last_error) {
              await resolveMaybePromise(updateRemoteChannelSourceError(source.id, ""));
            }
            return Number(result?.queued || 0);
          } catch (error) {
            const message = errorMessage(error);
            await resolveMaybePromise(updateRemoteChannelSourceError(source.id, message));
            log("poll-source:error", { sourceId: Number(source.id), error: message });
            if (markTelegramClientForReset(error, "poll-source")) {
              clientResetNeeded = true;
            }
            return 0;
          }
        }),
      );
      totalQueued += results.reduce((sum, n) => sum + (Number(n) || 0), 0);
      // If any source triggered a client reset, propagate the error so the
      // poll loop can reconnect before attempting the next batch.
      if (clientResetNeeded) {
        throw new Error(clientResetReason || "Telegram client needs reconnect.");
      }
    }

    const state = (await resolveMaybePromise(getRemoteChannelProviderState("telegram"))) || {};
    const now = Date.now();
    if (
      state.last_error ||
      now - lastProviderStateSavedAt >= providerStateHeartbeatMs
    ) {
      await resolveMaybePromise(setRemoteChannelProviderState("telegram", {
        nextUpdateOffset: Number(state.next_update_offset || 0) || null,
        lastError: null,
        lastPolledAt: new Date(now).toISOString(),
      }));
      lastProviderStateSavedAt = now;
    }
    return { queued: totalQueued };
  }

  async function runPollLoop() {
    if (pollLoopRunning || !enabled) return;
    pollLoopRunning = true;
    try {
      while (!stopped) {
        try {
          await pollTelegramOnce();
        } catch (error) {
          const message = errorMessage(error);
          const state = (await resolveMaybePromise(getRemoteChannelProviderState("telegram"))) || {};
          await resolveMaybePromise(setRemoteChannelProviderState("telegram", {
            nextUpdateOffset: Number(state.next_update_offset || 0) || null,
            lastError: message,
            lastPolledAt: new Date().toISOString(),
          }));
          lastProviderStateSavedAt = Date.now();
          log("poll:error", { error: message });
          
          // If this is a connection error and the client is marked for reset,
          // force a client reset before the next poll attempt to avoid getting
          // stuck in a loop where ensureClient() keeps failing.
          if (isTelegramConnectionError(error) && (clientResetRequired || shouldResetTelegramClient(client))) {
            log("poll:forcing-client-reset", { reason: clientResetReason || message });
            await resetTelegramClient(clientResetReason || `poll error: ${message}`);
          }
        }
        await sleep(pollIntervalMs);
      }
    } finally {
      pollLoopRunning = false;
    }
  }

  async function resolveAuthorUserId(chat) {
    const createdByUserId = chat?.created_by_user_id || null;
    if (createdByUserId) return createdByUserId;
    const members = (await resolveMaybePromise(listChatMembers(chat?.id || null))) || [];
    const owner = members.find(
      (member) => String(member?.role || "").toLowerCase() === "owner",
    );
    return owner?.id || null;
  }

  async function sendPushForMirroredPost({ chat, authorId, body }) {
    try {
      const members = (await resolveMaybePromise(listChatMembers(chat.id))) || [];
      const mutedRows = (await resolveMaybePromise(listMutedUserIdsForChat(chat.id))) || [];
      const mutedIds = new Set(
        mutedRows.map((row) => row?.user_id || row).filter(Boolean),
      );
      const recipientIds = members
        .map((member) => member?.id)
        .filter(
          (memberId) =>
            memberId &&
            String(memberId) !== String(authorId) &&
            !mutedIds.has(memberId),
        )
        .filter((memberId) => {
          const member = members.find((m) => m?.id === memberId);
          return !isUserConnected(member?.username);
        });
      if (!recipientIds.length) return;
      await sendPushNotificationToUsers(recipientIds, {
        title: chat.name || "Channel",
        body: String(body || "").trim() || "New message",
        data: { url: "/", chatId: chat.id },
      });
    } catch {
      // Push should never block queue progress.
    }
  }

  function mediaStreamingIsAvailable() {
    return Boolean(
      fileUploadEnabled &&
        fs &&
        path &&
        uploadRootDir &&
        typeof createMessageFiles === "function" &&
        typeof getUploadKind === "function",
    );
  }

  function safeUnlink(filePath) {
    try {
      if (filePath && fs?.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // best effort cleanup
    }
  }

  function buildStoredMediaName(originalName, mimeType) {
    const ext =
      path.extname(String(originalName || "")).toLowerCase() ||
      extensionForMimeType(mimeType) ||
      ".bin";
    const random =
      typeof crypto?.randomBytes === "function"
        ? crypto.randomBytes(8).toString("hex")
        : Math.random().toString(16).slice(2, 18);
  return `${Date.now()}-${random}${ext}`;
  }

  function getTelegramDocument(message) {
    return message?.document || message?.media?.document || null;
  }

  function getTelegramPhoto(message) {
    return message?.photo || message?.media?.photo || null;
  }

  function listTelegramDocumentAttributes(message) {
    const attrs = getTelegramDocument(message)?.attributes;
    return Array.isArray(attrs) ? attrs : [];
  }

  function getTelegramDocumentAttribute(message, names = []) {
    const wanted = new Set(
      (Array.isArray(names) ? names : [names]).map((name) => String(name || "")),
    );
    return listTelegramDocumentAttributes(message).find((attr) =>
      wanted.has(String(attr?.className || "")),
    );
  }

  function getTelegramDocumentFilename(message) {
    const attr = getTelegramDocumentAttribute(message, "DocumentAttributeFilename");
    return String(attr?.fileName || "").trim();
  }

  function getTelegramMediaDimensions(message) {
    const attr = getTelegramDocumentAttribute(message, [
      "DocumentAttributeVideo",
      "DocumentAttributeImageSize",
    ]);
    if (attr?.w > 0 && attr?.h > 0) {
      return { width: attr.w, height: attr.h };
    }

    // For Telegram photos
    const photo = getTelegramPhoto(message);
    const sizes = photo?.sizes;
    if (Array.isArray(sizes) && sizes.length > 0) {
      // Pick the largest size entry that has explicit pixel dimensions
      const best = sizes
        .filter((s) => s?.w > 0 && s?.h > 0)
        .reduce((largest, s) => {
          const area = s.w * s.h;
          return area > (largest?.w || 0) * (largest?.h || 0) ? s : largest;
        }, null);
      if (best) return { width: best.w, height: best.h };
    }

    return { width: undefined, height: undefined };
  }

  function getTelegramMediaDuration(message) {
    const attr = getTelegramDocumentAttribute(message, [
      "DocumentAttributeVideo",
      "DocumentAttributeAudio",
    ]);
    return attr?.duration;
  }

  function getTelegramPhotoDeclaredSize(message) {
    const sizes = [
      ...(getTelegramPhoto(message)?.sizes || []),
      ...(getTelegramPhoto(message)?.videoSizes || []),
    ];
    return sizes.reduce((largest, size) => {
      const directSize = toFiniteNumber(size?.size);
      const progressiveSize = Array.isArray(size?.sizes)
        ? Math.max(
            0,
            ...size.sizes
              .map((entry) => toFiniteNumber(entry))
              .filter((entry) => entry !== null),
          )
        : null;
      return Math.max(largest, directSize || progressiveSize || 0);
    }, 0) || null;
  }

  function buildTelegramOriginalName(message, mimeType, index) {
    const messageId = normalizeMessageId(message?.id) || index + 1;
    const ext = extensionForMimeType(mimeType) || ".bin";
    const rawName =
      getTelegramDocumentFilename(message) ||
      `media-${messageId}${ext}`;
    const safeName =
      rawName
        .replace(/[\r\n"]/g, "")
        .replace(/[\\/:*?<>|%]/g, "_")
        .trim() || `media-${messageId}${ext}`;
    const withExtension = path.extname(safeName) ? safeName : `${safeName}${ext}`;
    return `telegram-${messageId}-${withExtension}`;
  }

  function getTelegramMediaDescriptor(message, index) {
    if (!message?.media) return null;
    const document = getTelegramDocument(message);
    const photo = getTelegramPhoto(message);
    const mimeType = String(
      document?.mimeType || (photo ? "image/jpeg" : ""),
    ).toLowerCase();
    if (!mimeType) return null;

    const kind =
      getUploadKind("media", mimeType) ||
      (document ? getUploadKind("document", mimeType) : null);
    if (!kind) return null;

    const originalName = buildTelegramOriginalName(message, mimeType, index);
    if (typeof isDangerousUploadFile === "function") {
      if (isDangerousUploadFile(originalName, mimeType)) return null;
    }

    const declaredSize = toFiniteNumber(
      document?.size || getTelegramPhotoDeclaredSize(message),
    );
    const dimensions = getTelegramMediaDimensions(message);
    const widthPx =
      typeof sanitizePositiveInt === "function"
        ? sanitizePositiveInt(dimensions.width)
        : toFiniteNumber(dimensions.width);
    const heightPx =
      typeof sanitizePositiveInt === "function"
        ? sanitizePositiveInt(dimensions.height)
        : toFiniteNumber(dimensions.height);
    const durationSeconds =
      typeof sanitizeDurationSeconds === "function"
        ? sanitizeDurationSeconds(getTelegramMediaDuration(message))
        : toFiniteNumber(getTelegramMediaDuration(message));

    return {
      kind,
      originalName,
      mimeType,
      declaredSize,
      widthPx,
      heightPx,
      durationSeconds,
    };
  }

  async function readExistingMessageFileStats(messageId) {
    if (typeof listMessageFilesByMessageIds !== "function" || !messageId) {
      return { count: 0, totalBytes: 0, names: new Set() };
    }
    const rows = (await resolveMaybePromise(listMessageFilesByMessageIds([messageId]))) || [];
    return rows.reduce(
      (stats, row) => {
        stats.count += 1;
        stats.totalBytes += Number(row?.size_bytes || 0) || 0;
        const name = String(row?.original_name || "").trim();
        if (name) stats.names.add(name);
        return stats;
      },
      { count: 0, totalBytes: 0, names: new Set() },
    );
  }

  // Stage 1: download Telegram bytes to a temp file (session-bound I/O that
  // must stay on the server). Returns descriptor + temp location, or null
  // when the file is rejected by the size gates.
  async function fetchTelegramMediaToTemp(activeClient, message, index, stats) {
    const descriptor = getTelegramMediaDescriptor(message, index);
    if (!descriptor) return null;
    if (
      descriptor.declaredSize !== null &&
      descriptor.declaredSize > maxMediaFileSizeBytes
    ) {
      return null;
    }
    if (
      descriptor.declaredSize !== null &&
      Number(stats.totalBytes || 0) + descriptor.declaredSize > maxMediaTotalBytes
    ) {
      return null;
    }
    if (
      descriptor.declaredSize !== null &&
      typeof hasEnoughFreeDiskSpace === "function" &&
      !hasEnoughFreeDiskSpace(descriptor.declaredSize)
    ) {
      return null;
    }

    fs.mkdirSync(uploadRootDir, { recursive: true });
    const storedName = buildStoredMediaName(
      descriptor.originalName,
      descriptor.mimeType,
    );
    const filePath = path.join(uploadRootDir, storedName);

    try {
      const result = await activeClient.downloadMedia(message, {
        outputFile: filePath,
      });
      if (Buffer.isBuffer(result)) {
        fs.writeFileSync(filePath, result);
      }

      if (!fs.existsSync(filePath)) return null;
      const actualSize = Number(fs.statSync(filePath).size || 0);
      if (
        actualSize <= 0 ||
        actualSize > maxMediaFileSizeBytes ||
        Number(stats.totalBytes || 0) + actualSize > maxMediaTotalBytes
      ) {
        safeUnlink(filePath);
        return null;
      }
      if (
        typeof hasEnoughFreeDiskSpace === "function" &&
        !hasEnoughFreeDiskSpace(actualSize)
      ) {
        safeUnlink(filePath);
        return null;
      }
      return { descriptor, storedName, filePath, actualSize };
    } catch (error) {
      safeUnlink(filePath);
      if (isTelegramConnectionError(error)) {
        throw error;
      }
      log("media:skip", {
        messageId: normalizeMessageId(message?.id),
        error: errorMessage(error),
      });
      return null;
    }
  }

  // Stage 2 (inline): probe, encrypt, and bucket-upload a fetched temp file.
  // Used directly and as the local fallback when worker dispatch declines.
  async function finishMirroredMediaFile({ descriptor, storedName, filePath, actualSize }) {
    if (!descriptor || !storedName || !filePath) return null;
    if (!fs.existsSync(filePath)) return null;
    try {
      const normalized = {
        kind: descriptor.kind,
        originalName: descriptor.originalName,
        storedName,
        mimeType: descriptor.mimeType,
        sizeBytes: actualSize,
        widthPx: descriptor.widthPx,
        heightPx: descriptor.heightPx,
        durationSeconds: descriptor.durationSeconds,
        expiresAt:
          typeof computeExpiryIso === "function"
            ? computeExpiryIso(new Date().toISOString(), messageFileRetentionDays)
            : null,
        // Local disk by default; replaced with bucket coordinates below.
        storageDriver: "local",
        storage_driver: "local",
        storageKey: null,
        storage_key: null,
      };

      if (
        String(normalized.mimeType || "").startsWith("video/") &&
        (!normalized.widthPx || !normalized.heightPx || normalized.durationSeconds === null) &&
        typeof probeVideoMetadata === "function"
      ) {
        const metadata = await probeVideoMetadata(filePath);
        normalized.widthPx = normalized.widthPx || metadata.widthPx || null;
        normalized.heightPx = normalized.heightPx || metadata.heightPx || null;
        if (
          normalized.durationSeconds === null &&
          metadata.durationSeconds !== null
        ) {
          normalized.durationSeconds = metadata.durationSeconds;
        }
      }

      storageEncryption?.encryptFileInPlace?.(filePath);
      // Keep the DB record in sync with the bytes on disk.
      markEncryptedFileRecord(storageEncryption, filePath, normalized);
      // On bucket-backed deployments the local copy must not be the record
      // of truth (ephemeral disks, multi-node) — upload and drop it.
      const bucketFields = await uploadMirroredFileToBucket({
        filePath,
        storageKey: `uploads/messages/${storedName}`,
        mimeType: normalized.mimeType,
      });
      if (bucketFields) {
        Object.assign(normalized, bucketFields);
        return { file: normalized, filePath: null };
      }
      return { file: normalized, filePath };
    } catch (error) {
      safeUnlink(filePath);
      log("media:finish-skip", {
        storedName,
        error: errorMessage(error),
      });
      return null;
    }
  }

  async function downloadTelegramMediaFile(activeClient, message, index, stats) {
    const fetched = await fetchTelegramMediaToTemp(activeClient, message, index, stats);
    if (!fetched) return null;
    return finishMirroredMediaFile(fetched);
  }

  async function maybeEnqueueRemoteVideoTranscode({ chat, messageId, author, file }) {
    if (
      !transcodeVideosToH264 ||
      typeof enqueueVideoTranscodeJob !== "function" ||
      typeof listMessageFilesByMessageIds !== "function" ||
      !String(file?.mimeType || "").toLowerCase().startsWith("video/")
    ) {
      return;
    }
    if (typeof ensureFfmpegAvailable === "function") {
      try {
        await ensureFfmpegAvailable();
      } catch (error) {
        log("media:transcode-skip", {
          messageId,
          error: errorMessage(error),
        });
        return;
      }
    }

    const rows = (await resolveMaybePromise(listMessageFilesByMessageIds([messageId]))) || [];
    const inserted = rows.find(
      (row) => path.basename(String(row?.stored_name || "")) === file.storedName,
    );
    const fileId = Number(inserted?.id || 0);
    if (!fileId) return;

    enqueueVideoTranscodeJob({
      fileId,
      storedName: file.storedName,
      chatId: chat.id,
      messageId,
      username: author.username,
    });
  }

  async function fetchTelegramMediaMessages(activeClient, entity, ids) {
    const requestedIds = Array.from(
      new Set((ids || []).map((id) => normalizeMessageId(id)).filter(Boolean)),
    );
    if (!requestedIds.length) return [];
    const messages = await activeClient.getMessages(entity, { ids: requestedIds });
    const byId = new Map();
    Array.from(messages || []).forEach((message) => {
      const id = normalizeMessageId(message?.id);
      if (id) byId.set(id, message);
    });
    return requestedIds.map((id) => byId.get(id)).filter(Boolean);
  }

  async function hasMirroredFile(messageId, originalName) {
    const name = String(originalName || "").trim();
    if (!messageId || !name || typeof listMessageFilesByMessageIds !== "function") {
      return false;
    }
    const rows = (await resolveMaybePromise(listMessageFilesByMessageIds([messageId]))) || [];
    return rows.some((row) => String(row?.original_name || "").trim() === name);
  }

  // Attach a finished file record to its message, clear expiry, kick off
  // video transcoding, and notify clients. Shared by the inline path, the
  // worker webhook, and the local fallback timer.
  async function attachMirroredMedia({ messageId, chatId, authorId, authorUsername, file }) {
    if (!messageId || !file) return null;
    await resolveMaybePromise(createMessageFiles(messageId, [file]));
    await resolveMaybePromise(setMessageExpiresAt?.(messageId, null));
    await maybeEnqueueRemoteVideoTranscode({
      chat: { id: chatId },
      messageId,
      author: { id: authorId, username: authorUsername },
      file,
    });
    emitChatEvent(chatId, {
      type: "chat_message_updated",
      chatId,
      messageId,
      username: authorUsername,
      userId: authorId,
    });
    return messageId;
  }

  async function streamTelegramMediaFiles({
    activeClient,
    entity,
    mediaMessageIds,
    chat,
    author,
    ensureMessage,
  }) {
    if (!mediaStreamingIsAvailable() || !mediaMessageIds.length) return 0;

    const mediaMessages = await fetchTelegramMediaMessages(
      activeClient,
      entity,
      mediaMessageIds,
    );
    let attached = 0;

    for (let index = 0; index < mediaMessages.length; index += 1) {
      const currentMessageId = ensureMessage.peekMessageId();
      const stats = await readExistingMessageFileStats(currentMessageId);
      if (stats.count >= maxMediaFilesPerMessage) break;

      const descriptor = getTelegramMediaDescriptor(mediaMessages[index], index);
      if (!descriptor || stats.names.has(descriptor.originalName)) continue;

      const fetched = await fetchTelegramMediaToTemp(
        activeClient,
        mediaMessages[index],
        index,
        stats,
      );
      if (!fetched) continue;

      let targetMessageId = null;
      try {
        const fetchedFile = {
          kind: fetched.descriptor.kind,
          originalName: fetched.descriptor.originalName,
          mimeType: fetched.descriptor.mimeType,
        };
        const summaryText = summarizeMediaFiles([fetchedFile]);
        targetMessageId = await ensureMessage(summaryText || "Sent a media file", {
          hasMedia: true,
          summaryText,
        });
        const latestStats = await readExistingMessageFileStats(targetMessageId);
        if (
          latestStats.count >= maxMediaFilesPerMessage ||
          latestStats.names.has(fetched.descriptor.originalName) ||
          latestStats.totalBytes + fetched.actualSize > maxMediaTotalBytes
        ) {
          safeUnlink(fetched.filePath);
          continue;
        }

        // Option A: hand probe/encrypt/upload to the media worker. The
        // webhook (or the local fallback timer) attaches the finished file.
        if (typeof dispatchMirrorMedia === "function") {
          const dispatched = await dispatchMirrorMedia({
            descriptor: fetched.descriptor,
            storedName: fetched.storedName,
            filePath: fetched.filePath,
            actualSize: fetched.actualSize,
            messageId: targetMessageId,
            chatId: chat.id,
            authorId: author.id,
            authorUsername: author.username,
          });
          if (dispatched) {
            attached += 1;
            continue;
          }
        }

        const finished = await finishMirroredMediaFile(fetched);
        if (!finished?.file) continue;
        await attachMirroredMedia({
          messageId: targetMessageId,
          chatId: chat.id,
          authorId: author.id,
          authorUsername: author.username,
          file: finished.file,
        });
        attached += 1;
      } catch (error) {
        safeUnlink(fetched.filePath);
        throw error;
      }
    }

    return attached;
  }

  async function processQueueItem(item) {
    const throwIfAborted = () => {
      if (
        abortedItemIds.has(Number(item.id)) ||
        abortedSourceIds.has(Number(item.source_id))
      ) {
        throw Object.assign(new Error("Queue item was manually skipped."), { isAbort: true });
      }
    };

    throwIfAborted();
    const currentSource =
      typeof getRemoteChannelSourceById === "function"
        ? await resolveMaybePromise(getRemoteChannelSourceById(item.source_id))
        : null;
    if (!currentSource || !Number(currentSource.enabled || 0)) {
      await resolveMaybePromise(markRemoteChannelQueueItemSkipped(
        item.id,
        "Remote Channel was disabled before this item was mirrored.",
      ));
      return;
    }
    if (
      Number(currentSource.source_version || 1) !==
      Number(item.source_version || 1)
    ) {
      await resolveMaybePromise(markRemoteChannelQueueItemSkipped(
        item.id,
        "Remote source changed before this item was mirrored.",
      ));
      return;
    }

    let envelope = null;
    try {
      envelope = JSON.parse(String(item?.payload_json || "{}"));
    } catch {
      await resolveMaybePromise(markRemoteChannelQueueItemSkipped(item.id, "Invalid payload."));
      return;
    }

    // --- Songbird provider: text-only, no Telegram client needed ---
    if (currentSource.provider === "songbird") {
      const remoteMessage = envelope?.message || {};
      const body = truncateBody(String(remoteMessage?.body || "").trim(), messageMaxChars);
      if (!body) {
        await resolveMaybePromise(markRemoteChannelQueueItemSkipped(item.id, "Songbird post has no text to mirror."));
        return;
      }

      const chat = await resolveMaybePromise(findChatById(item.chat_id));
      if (!chat || String(chat.type || "").toLowerCase() !== "channel") {
        throw new Error("Target channel is no longer available.");
      }
      const authorId = await resolveAuthorUserId(chat);
      if (!authorId) throw new Error("Target channel has no owner to author remote posts.");
      const author = await resolveMaybePromise(findUserById(authorId));
      if (!author) throw new Error("Target channel owner no longer exists.");

      const remoteMessageId = Number(item.telegram_message_id || remoteMessage?.id || 0) || 0;
      const clientRequestId = `remote:sb:${Number(item.source_id)}:${remoteMessageId}`.slice(0, 120);
      const source = {
        title: envelope?.source?.title || item.source_title || "",
        username: envelope?.source?.username || item.source_username || "",
        source_url: envelope?.source?.sourceUrl || currentSource.source_url || "",
        source_title: item.source_title || "",
        source_username: item.source_username || "",
      };

      const expiresAt = computeTextExpiryIso(messageTextRetentionDays);
      const created = await resolveMaybePromise(createOrReuseMessage(chat.id, authorId, body, null, expiresAt, clientRequestId));
      const msgId = created?.id || null;
      if (!msgId) throw new Error("Unable to create mirrored message.");

      if (!created?.deduped) {
        await setMessageForwardOrigin(msgId, {
          label: buildSongbirdOriginLabel(source),
          sourceChatId: null,
          sourceUserId: null,
          sourceUsername: null,
          sourceAvatarUrl: currentSource.source_avatar_url || null,
          sourceColor: "#10b981",
        });
        emitChatEvent(chat.id, {
          type: "chat_message",
          chatId: chat.id,
          messageId: msgId,
          username: author.username,
          clientRequestId,
          client_request_id: clientRequestId,
          isRemoteChannelMessage: true,
          body,
        });
        await sendPushForMirroredPost({ chat, authorId, body });
      }

      await resolveMaybePromise(markRemoteChannelQueueItemDone(item.id, msgId));
      await resolveMaybePromise(updateRemoteChannelSourceError(item.source_id, ""));
      return;
    }

    // --- Telegram provider ---
    const remoteMessages = Array.isArray(envelope?.messages)
      ? envelope.messages.filter(Boolean)
      : [envelope?.message || {}];
    const remoteMessage = envelope?.message || remoteMessages[0] || {};
    const body = truncateBody(firstTextFromMessages(remoteMessages), messageMaxChars);
    const mediaMessageIds = buildTelegramMediaIds(
      Array.isArray(envelope?.mediaMessageIds) && envelope.mediaMessageIds.length
        ? envelope.mediaMessageIds.map((id) => ({ id, hasMedia: true }))
        : remoteMessages,
    );
    const shouldStreamMedia =
      mediaStreamingIsAvailable() &&
      Boolean(Number(currentSource.stream_media || item.stream_media || 0)) &&
      mediaMessageIds.length > 0;

    if (!body && !shouldStreamMedia) {
      await resolveMaybePromise(markRemoteChannelQueueItemSkipped(
        item.id,
        "Telegram post has no text, caption, or streamable media to mirror.",
      ));
      return;
    }

    const chat = await resolveMaybePromise(findChatById(item.chat_id));
    if (!chat || String(chat.type || "").toLowerCase() !== "channel") {
      throw new Error("Target channel is no longer available.");
    }

    const authorId = await resolveAuthorUserId(chat);
    if (!authorId) {
      throw new Error("Target channel has no owner to author remote posts.");
    }
    const author = await resolveMaybePromise(findUserById(authorId));
    if (!author) {
      throw new Error("Target channel owner no longer exists.");
    }

    const telegramMessageId =
      Number(item.telegram_message_id || remoteMessage?.id || 0) || 0;
    const clientRequestId = `remote:tg:${Number(item.source_id)}:${telegramMessageId}`.slice(
      0,
      120,
    );
    const source = {
      title: envelope?.source?.title || item.source_title || "",
      username: envelope?.source?.username || item.source_username || "",
      source_title: item.source_title || "",
      source_username: item.source_username || "",
    };
    let messageId = null;
    let messageBody = "";
    let initialMessageDeduped = false;
    let initialMessageEmitted = false;
    let pushSent = false;

    const ensureMessage = async (fallbackBody = "", options = {}) => {
      if (messageId) return messageId;
      // Check abort before creating the message — once it's created and the
      // SSE event is emitted, the message is already visible in the channel.
      throwIfAborted();
      messageBody =
        body ||
        String(fallbackBody || "").trim() ||
        (options.hasMedia ? "Sent a media file" : "");
      if (!messageBody) {
        throw new Error("Telegram post has no text, caption, or streamable media to mirror.");
      }
      const expiresAt = options.hasMedia
        ? null
        : computeTextExpiryIso(messageTextRetentionDays);
      const created = await resolveMaybePromise(createOrReuseMessage(
        chat.id,
        authorId,
        messageBody,
        null,
        expiresAt,
        clientRequestId,
      ));
      messageId = created?.id || null;
      initialMessageDeduped = Boolean(created?.deduped);
          if (!messageId) throw new Error("Unable to create mirrored message.");
      if (!isValidUuid(String(author?.id || authorId || ""))) {
        throw new Error("Mirrored message author UUID is unavailable.");
      }

      if (!created?.deduped) {
        await setMessageForwardOrigin(messageId, {
          label: buildTelegramOriginLabel(source),
          sourceChatId: null,
          sourceUserId: null,
          sourceUsername: null,
          sourceAvatarUrl:
            envelope?.source?.avatarUrl || item.source_avatar_url || null,
          sourceColor: "#10b981",
        });
        emitChatEvent(chat.id, {
          type: "chat_message",
          chatId: chat.id,
          messageId,
          username: author.username,
          clientRequestId,
          client_request_id: clientRequestId,
          isRemoteChannelMessage: true,
          body: messageBody,
          summaryText: options.summaryText || undefined,
          replyToMessageId: null,
        });
        initialMessageEmitted = true;
      }

      return messageId;
    };
    ensureMessage.peekMessageId = () => messageId;

    if (body) {
      await ensureMessage(body);
      if (!initialMessageDeduped && initialMessageEmitted) {
        await sendPushForMirroredPost({
          chat,
          authorId,
          body: messageBody,
        });
        pushSent = true;
      }
    }

    if (shouldStreamMedia) {
      throwIfAborted();
      const activeClient = await ensureClient();
      const resolved = await resolveSource(activeClient, currentSource);
      await streamTelegramMediaFiles({
        activeClient,
        entity: resolved.entity,
        mediaMessageIds,
        chat,
        author,
        ensureMessage,
      });
    }

    if (!messageId) {
      await resolveMaybePromise(markRemoteChannelQueueItemSkipped(
        item.id,
        "Telegram post has no text, caption, or streamable media to mirror.",
      ));
      return;
    }

    if (!pushSent && !initialMessageDeduped && initialMessageEmitted) {
      await sendPushForMirroredPost({
        chat,
        authorId,
        body: messageBody,
      });
    }

      await resolveMaybePromise(markRemoteChannelQueueItemDone(item.id, messageId));
      await resolveMaybePromise(updateRemoteChannelSourceError(item.source_id, ""));
  }

  function computeBackoffMs(attempts) {
    const safeAttempts = Math.max(0, Number(attempts || 0));
    const seconds = Math.min(15 * 60, 2 ** safeAttempts);
    return seconds * 1000;
  }

  async function processClaimedItem(item) {
    try {
      await processQueueItem(item);
    } catch (error) {
      if (error?.isAbort) {
        // Item was manually skipped while in-flight. The DB row was already
        // marked skipped by the abort call; just clean up the in-memory set.
        abortedItemIds.delete(Number(item.id));
        await resolveMaybePromise(markRemoteChannelQueueItemSkipped(item.id, "Manually skipped."));
        log("queue:aborted", { id: Number(item.id) });
        return;
      }
      const attempts = Number(item?.attempts || 0) + 1;
      const failed = attempts >= maxAttempts;
      const message = errorMessage(error);
      await resolveMaybePromise(markRemoteChannelQueueItemRetry(item.id, {
        failed,
        nextAttemptAt: new Date(Date.now() + computeBackoffMs(attempts)).toISOString(),
        error: message,
      }));
      await resolveMaybePromise(updateRemoteChannelSourceError(item.source_id, message));
      markTelegramClientForReset(error, "queue");
      log("queue:error", { id: Number(item.id), failed, error: message });
    }
  }

  async function runQueueOnce() {
    // Only release stale locks once per minute to avoid a DB write on every
    // queue tick (which fires as often as every second).
    const now = Date.now();
    const staleReleaseIntervalMs = Math.max(60_000, staleLockMs / 5);
    if (
      !runQueueOnce._lastStaleReleaseAt ||
      now - runQueueOnce._lastStaleReleaseAt >= staleReleaseIntervalMs
    ) {
      const staleBefore = new Date(now - staleLockMs).toISOString();
      await resolveMaybePromise(releaseStaleRemoteChannelQueueItems(staleBefore));
      runQueueOnce._lastStaleReleaseAt = now;
    }

    // Claim the full batch up-front, then process items concurrently across
    // different sources. Items from the same source are processed sequentially
    // to preserve chronological mirroring order.
    const items = [];
    for (let index = 0; index < queueBatchSize; index += 1) {
      if (stopped) break;
      const item = await resolveMaybePromise(claimNextRemoteChannelQueueItem(
        lockOwner,
        new Date().toISOString(),
      ));
      if (!item?.id) break;
      items.push(item);
    }
    if (!items.length) return 0;

    // Group by source_id so each source's items run in order.
    const bySource = new Map();
    for (const item of items) {
      const key = Number(item.source_id);
      if (!bySource.has(key)) bySource.set(key, []);
      bySource.get(key).push(item);
    }

    // Run each source's chain concurrently with other sources.
    await Promise.all(
      [...bySource.values()].map((sourceItems) =>
        sourceItems.reduce(
          (chain, item) => chain.then(() => processClaimedItem(item)),
          Promise.resolve(),
        ),
      ),
    );

    // Notify members of touched channels so open profile
    // modals refresh from the cached status endpoint.
    for (const [sourceId, sourceItems] of bySource) {
      const chatId = sourceItems[0]?.chat_id || null;
      if (!chatId) continue;
      try {
        emitChatEvent?.(chatId, {
          type: "remote_channel_queue",
          chatId,
          sourceId,
        });
      } catch {
        // Realtime notify must never break queue progress.
      }
    }
    return items.length;
  }

  async function runQueueLoop() {
    if (queueLoopRunning || !enabled) return;
    queueLoopRunning = true;
    try {
      await runQueueOnce();
    } finally {
      queueLoopRunning = false;
    }
  }

  function start() {
    if (!enabled) {
      log("disabled");
      return;
    }
    if (!stopped) return;
    stopped = false;
    log("starting", {
      tickMode,
      pollIntervalMs,
      pollLimit,
      proxy: Boolean(connectionOptions.proxy),
    });
    if (tickMode) {
      log("tick-mode: background loops disabled, waiting for tick requests");
      return;
    }
    // Run Telegram poll loop only when Telegram credentials are configured.
    if (apiId && apiHash && sessionString) {
      void runPollLoop();
    }
    // Songbird poll loop runs independently — no credentials needed.
    void runSongbirdPollLoop();
    queueTimer = setInterval(() => {
      void runQueueLoop();
    }, queueIntervalMs);
    if (typeof queueTimer.unref === "function") queueTimer.unref();
    void runQueueLoop();
  }

  function stop() {
    stopped = true;
    clientResetRequired = false;
    clientResetReason = "";
    if (queueTimer) {
      clearInterval(queueTimer);
      queueTimer = null;
    }
    if (client) {
      const staleClient = client;
      client = null;
      void destroyTelegramClient(staleClient, "stop");
    }
  }

  async function testConnection(sourceId) {
    const source = await resolveMaybePromise(getRemoteChannelSourceById(sourceId));
    if (!source?.id) {
      throw new Error("Remote channel source not found.");
    }

    if (!source.enabled) {
      throw new Error("Remote channel is disabled.");
    }

    if (source.provider === "songbird") {
      const sourceUrl = String(source.source_url || source.source_raw || "").trim();
      if (!sourceUrl) {
        throw new Error("Songbird source URL is not configured.");
      }
      const channelUsername = String(source.source_username || "").trim();
      if (!channelUsername) {
        throw new Error("Songbird source channel username is not resolved yet. Try saving the settings again.");
      }
      // Verify the target server is reachable and the channel is still public.
      const metaUrl = `${sourceUrl}/api/channels/${encodeURIComponent(channelUsername)}/meta`;
      const response = await songbirdFetch(metaUrl, {
        method: "GET",
        headers: { "Accept": "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 403) {
        throw new Error("Target server is private. Only public servers can be used as a Songbird remote source.");
      }
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body?.error || `Target server returned ${response.status}.`);
      }
      const data = await response.json();
      return {
        success: true,
        channelTitle: data?.name || channelUsername,
        hasAccess: true,
      };
    }

    if (source.provider !== "telegram") {
      throw new Error(`Unsupported provider: ${source.provider}`);
    }

    // Ensure we have a connected client
    await ensureClient();
    
    try {
      // Try to get the channel entity
      const entity = await client.getEntity(
        source.source_username || source.source_chat_id
      );
      
      if (!entity) {
        throw new Error("Unable to find the target channel.");
      }

      // Try to get the latest message to verify we have access
      const messages = await client.getMessages(entity, { limit: 1 });
      
      return {
        success: true,
        channelTitle: entity.title || source.source_username,
        channelId: entity.id?.toString(),
        hasAccess: true,
        latestMessageId: messages?.[0]?.id || null,
      };
    } catch (error) {
      throw new Error(
        `Connection test failed: ${error?.message || "Unable to access channel"}`
      );
    }
  }

  async function abortQueueItem(sourceId) {
    const id = Number(sourceId || 0);
    if (!id) return 0;
    const itemId = await resolveMaybePromise(getCurrentRemoteChannelQueueItemId(id));
    // Mark the lowest active item in the DB as skipped.
    const count = await resolveMaybePromise(skipCurrentRemoteChannelQueueItemDb(id));
    // Signal abort for the specific in-flight item only.
    if (itemId) {
      abortedItemIds.add(itemId);
      setTimeout(() => abortedItemIds.delete(itemId), queueIntervalMs * 2 + staleLockMs);
    }
    return count;
  }

  async function abortAllQueueItems(sourceId) {
    const id = Number(sourceId || 0);
    if (!id) return 0;
    // Signal all in-flight items for this source to stop at the next yield.
    abortedSourceIds.add(id);
    // Clear the source-level abort flag after a window long enough to cover
    // any currently in-flight batch.
    setTimeout(() => abortedSourceIds.delete(id), staleLockMs);
    // Mark all pending/retry/processing DB rows as skipped.
    return resolveMaybePromise(skipAllRemoteChannelQueueItemsDb(id));
  }

  async function getHealth() {
    const telegramConfigured = Boolean(apiId && apiHash && sessionString);
    return {
      enabled,
      tickMode,
      telegramConfigured,
      telegramConnected: Boolean(client),
      pollLoopRunning,
      queueLoopRunning,
      pollIntervalMs,
      queueIntervalMs,
      queueBatchSize,
      queueConcurrency,
    };
  }

  // Close the persistent MTProto connection so the host can go idle/sleep.
  // The next tick or poll cycle reconnects on demand.
  async function disconnectTelegramClient(reason = "tick-done") {
    if (clientConnectPromise) {
      try {
        await clientConnectPromise;
      } catch {
        // Connect failure — still clear the handle below.
      }
    }
    if (!client) return false;
    const staleClient = client;
    client = null;
    clientResetRequired = false;
    clientResetReason = "";
    log("client:disconnect", { reason });
    await destroyTelegramClient(staleClient, reason);
    return true;
  }

  // One on-demand poll+queue cycle for tick mode (external cron). Polls all
  // sources, then drains the mirror queue until empty (a single poll only
  // fetches up to pollLimit messages, so repeat poll+queue rounds until no
  // new messages are queued). Disconnects the MTProto client afterwards so
  // the process can idle/sleep again.
  async function tickOnce(options = {}) {
    if (!enabled) throw new Error("Remote Channel is disabled.");

    if (tickInFlight) {
      const busy = new Error("Remote Channel tick already in progress.");
      busy.code = "TICK_BUSY";
      throw busy;
    }
    tickInFlight = true;
    const rawRounds = options.maxPollRounds ?? options.drainBatches ?? 10;
    const maxPollRounds = Math.max(1, Math.min(20, Number(rawRounds || 10)));
    const rawQueueCap = options.maxQueueBatches ?? Math.max(maxPollRounds * 5, 20);
    const maxQueueBatches = Math.max(1, Math.min(100, Number(rawQueueCap || 20)));
    const summary = {
      telegram: null,
      songbird: null,
      queueBatches: 0,
      disconnected: false,
      pollRounds: 0,
      queued: 0,
      processed: 0,
    };
    const wasStopped = stopped;
    stopped = false;
    try {
      const telegramConfigured = Boolean(apiId && apiHash && sessionString);
      if (!telegramConfigured) summary.telegram = "not-configured";
      for (let round = 0; round < maxPollRounds; round += 1) {
        if (stopped && !wasStopped) break;
        let roundQueued = 0;
        if (telegramConfigured) {
          try {
            const result = await pollTelegramOnce({ skipSleep: true });
            roundQueued += Number(result?.queued || 0);
            summary.telegram = "polled";
          } catch (error) {
            const message = errorMessage(error);
            log("tick:telegram-error", { error: message });
            summary.telegram = `error: ${message}`;
          }
        }
        try {
          const result = await pollSongbirdOnce({ skipSleep: true });
          roundQueued += Number(result?.queued || 0);
          summary.songbird = "polled";
        } catch (error) {
          const message = errorMessage(error);
          log("tick:songbird-error", { error: message });
          summary.songbird = `error: ${message}`;
        }
        summary.queued += roundQueued;
        summary.pollRounds += 1;
        // Drain the queue until empty (runQueueOnce returns 0 when empty)
        while (summary.queueBatches < maxQueueBatches) {
          if (stopped && !wasStopped) break;
          const processed = Number(await runQueueOnce() || 0);
          summary.queueBatches += 1;
          summary.processed += processed;
          if (processed === 0) break;
        }
        // No new messages polled and queue just drained → fully caught up.
        if (roundQueued === 0) break;
        if (summary.queueBatches >= maxQueueBatches) break;
      }
    } finally {
      summary.disconnected = await disconnectTelegramClient("tick-done");
      if (wasStopped && tickMode) stopped = true;
      tickInFlight = false;
    }
    return summary;
  }

  // Hot-reload Telegram credentials saved from the admin panel (no restart).
  // Drops the live MTProto client so the next poll loop reconnects with the
  // new identity; poll/queue loops keep running.
  async function reloadConfig(nextConfig = {}) {
    if (nextConfig.telegramApiId !== undefined) apiId = Number(nextConfig.telegramApiId || 0);
    if (nextConfig.telegramApiHash !== undefined) apiHash = String(nextConfig.telegramApiHash || "").trim();
    if (nextConfig.telegramSessionString !== undefined) {
      sessionString = String(nextConfig.telegramSessionString || "").trim();
    }
    clientResetRequired = true;
    clientResetReason = "credentials updated";
    if (client) {
      const staleClient = client;
      client = null;
      await destroyTelegramClient(staleClient, "credentials updated").catch(() => {});
    }
    // If the feature just got credentials while running, ensure the Telegram
    // poll loop is active (no-op in tick mode — ticks connect on demand).
    if (enabled && !stopped && !tickMode && apiId && apiHash && sessionString && !pollLoopRunning) {
      void runPollLoop();
    }
    return getHealth();
  }

  return {
    start,
    stop,
    isEnabled: () => enabled,
    isTickMode: () => tickMode,
    reloadConfig,
    getHealth,
    runQueueOnce,
    tickOnce,
    disconnectTelegramClient,
    // Staged media pipeline (also reused by the worker webhook + fallback).
    downloadTelegramMediaFile,
    fetchTelegramMediaToTemp,
    finishMirroredMediaFile,
    attachMirroredMedia,
    hasMirroredFile,
    streamTelegramMediaFiles,
    cacheSourceAvatar,
    syncSourceMetadata,
    testConnection,
    abortQueueItem,
    abortAllQueueItems,
  };
}

export {
  decodeWebProxySecret,
  deriveWebProxyBridgeCapability,
  encodeWebProxyFrame,
  getTelegramClientConnectionOptions,
  normalizeSongbirdSource,
  normalizeTelegramSource,
  parseTelegramProxy,
  parseWebProxyFrames,
  resolveSongbirdSource,
  WebProxyTransport,
  PromisedWebProxySockets,
};
