/**
 * outboundProxy.js — per-service outbound proxy resolution.
 *
 * Resolution is implicit: a service's custom proxy URL when set, else
 * GLOBAL_PROXY_URL (when GLOBAL_PROXY_ENABLED), else direct. Loopback/internal targets always bypass.
 * mtproxy/webproxy are Telegram-only formats and unresolvable elsewhere.
 */
import { ProxyAgent } from "undici";
import { getSetting as defaultGetSetting, DEFS_BY_KEY, isSettingEnvLocked } from "./appSettings.js";

export const PROXY_SERVICES = {
  telegram: {
    urlKey: "REMOTE_CHANNEL_TELEGRAM_PROXY_URL",
  },
  songbirdRemote: {
    urlKey: "REMOTE_CHANNEL_SONGBIRD_PROXY_URL",
  },
  push: { urlKey: "PUSH_PROXY_URL" },
  storage: { urlKey: "STORAGE_PROXY_URL" },
  worker: { urlKey: "WORKER_PROXY_URL" },
  turnApi: { urlKey: "TURN_PROXY_URL" },
  database: { urlKey: "DATABASE_PROXY_URL" },
};

export function isBypassHost(hostname) {
  const host = String(hostname || "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!host) return false;
  if (host === "localhost" || host === "::1" || host === "0.0.0.0") return true;
  if (!host.includes(".")) return true; // dotless names: compose services ("postgres", "db")
  if (host.startsWith("127.")) return true;
  if (host.endsWith(".internal") || host.endsWith(".local")) return true;
  // RFC1918 + link-local are LAN-reachable by definition; proxying them breaks boot/peers.
  if (host.startsWith("10.") || host.startsWith("192.168.") || host.startsWith("169.254.")) return true;
  const m172 = /^172\.(\d{1,3})\./.exec(host);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  return false;
}

function targetHost(targetUrl) {
  if (!targetUrl) return "";
  try {
    return new URL(String(targetUrl)).hostname;
  } catch {
    return "";
  }
}

export function resolveProxyUrl(
  service,
  targetUrl,
  getSetting = defaultGetSetting,
) {
  const def = PROXY_SERVICES[service];
  if (!def) return null;
  if (targetUrl && isBypassHost(targetHost(targetUrl))) return null;
  const customUrl = String(getSetting(def.urlKey) || "").trim();
  const globalEnabledRaw = getSetting("GLOBAL_PROXY_ENABLED");
  const globalEnabled =
    isSettingEnvLocked("GLOBAL_PROXY_URL") ||
    (globalEnabledRaw !== false &&
      globalEnabledRaw !== "false" &&
      globalEnabledRaw !== "0" &&
      globalEnabledRaw !== 0);
  const url =
    customUrl ||
    (globalEnabled ? String(getSetting("GLOBAL_PROXY_URL") || "").trim() : "");
  if (!url) return null;
  let protocol = "";
  try {
    protocol = new URL(url).protocol;
  } catch {
    return null;
  }
  if (
    (protocol === "mtproxy:" || protocol === "webproxy:") &&
    service !== "telegram"
  )
    return null;
  // undici ProxyAgent (fetch dispatcher) has no SOCKS4; agent-based clients
  // (push/storage/telegram/database relay) support it, fetch clients don't.
  if (
    protocol === "socks4:" &&
    ["worker", "turnApi", "songbirdRemote"].includes(service)
  )
    return null;
  return url;
}

export function maskedProxyLabel(url) {
  const raw = String(url || "").trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    const port = parsed.port ? `:${parsed.port}` : "";
    return `${parsed.protocol}//${parsed.hostname}${port}`;
  } catch {
    return null;
  }
}

const dispatcherCache = new Map();
export function getFetchDispatcher(proxyUrl) {
  if (!proxyUrl) return undefined;
  let dispatcher = dispatcherCache.get(proxyUrl);
  if (!dispatcher) {
    try {
      dispatcher = new ProxyAgent(proxyUrl);
      dispatcherCache.set(proxyUrl, dispatcher);
    } catch {
      return undefined;
    }
  }
  return dispatcher;
}

export async function fetchViaProxy(service, url, options = {}) {
  const dispatcher = getFetchDispatcher(resolveProxyUrl(service, url));
  return fetch(url, dispatcher ? { ...options, dispatcher } : options);
}

export function describeProxy(service, getSetting = defaultGetSetting) {
  const def = PROXY_SERVICES[service];
  if (!def)
    return { effective: "direct", label: null, restartRequired: false };
  const resolved = resolveProxyUrl(service, undefined, getSetting);
  const hasCustom = Boolean(String(getSetting(def.urlKey) || "").trim());
  const effective = !resolved ? "direct" : hasCustom ? "custom" : "global";
  return {
    effective,
    label: maskedProxyLabel(resolved),
    restartRequired: Boolean(DEFS_BY_KEY[def.urlKey]?.restart),
  };
}
