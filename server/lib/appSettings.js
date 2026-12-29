/**
 * appSettings.js
 *
 * Runtime application settings stored in the `app_settings` database table.
 *
 * Precedence (highest → lowest):
 *   1. Env var explicitly set in the environment / .env file
 *   2. Value saved in the `app_settings` DB table (via admin panel)
 *   3. Hard-coded defaultVal in SETTING_DEFS
 *
 * This means:
 *  - If you set a value in the admin panel and the env var is absent → DB wins.
 *  - If you later set the env var → env wins, DB value is ignored until cleared.
 *  - Editing .env always takes effect on the next restart, regardless of DB.
 */

import { readEnvBool, readEnvInt } from "../settings/env.js";
import { dbKnex } from "../db/knex.js";

// ─── Setting types ────────────────────────────────────────────────────────────

const TYPE_BOOL = "bool";
const TYPE_INT = "int";
const TYPE_STRING = "string";

// ─── Setting registry ─────────────────────────────────────────────────────────
//
// Each entry:
//   key         – DB / API key (matches env var name by convention)
//   type        – bool | int | string
//   secret      – if true, value is never included in the public /api/app/info payload
//   adminOnly   – if true, only returned to admin API, not public info endpoint
//   label       – human-readable label for the admin panel
//   description – short description for the admin panel tooltip
//   group       – logical grouping in the admin panel
//   envKey      – env var name(s) to use as the fallback default (array = aliases)
//   defaultVal  – hard-coded fallback if env var is also absent
//   min / max   – only for TYPE_INT, applied during validation
//   restart     – if true, hint to the admin panel that a server restart is needed

export const SETTING_DEFS = [
  // ── Diagnostics ────────────────────────────────────────────────────────────────
  {
    key: "APP_DEBUG",
    type: TYPE_BOOL,
    label: "Debug logging",
    description: "Log detailed request/response info to the service logs.",
    group: "diagnostics",
    envKey: "APP_DEBUG",
    defaultVal: false,
  },

  // ── Registration ─────────────────────────────────────────────────────────────
  {
    key: "SIGN_UP",
    type: TYPE_BOOL,
    label: "Sign-up (Public Server)",
    description: "Let new users create accounts via the registration form.",
    group: "registration",
    envKey: ["SIGN_UP", "ACCOUNT_CREATION"],
    defaultVal: true,
  },

  // ── File uploads ─────────────────────────────────────────────────────────────
  {
    key: "FILE_UPLOAD",
    type: TYPE_BOOL,
    label: "File uploads",
    description: "Allow users to upload files in messages.",
    group: "uploads",
    envKey: "FILE_UPLOAD",
    defaultVal: true,
  },
  {
    key: "FILE_UPLOAD_MAX_SIZE_MB",
    type: TYPE_INT,
    label: "Max file size",
    description: "Maximum size for a single uploaded file. (MB)",
    group: "uploads",
    envKey: "FILE_UPLOAD_MAX_SIZE_MB",
    defaultVal: 25,
    min: 1,
    max: 2048,
    restart: true, // baked into a multer() instance at startup
  },
  {
    key: "FILE_UPLOAD_MAX_TOTAL_SIZE_MB",
    type: TYPE_INT,
    label: "Max total upload size per message",
    description: "Maximum combined size of all files attached to one message. (MB)",
    group: "uploads",
    envKey: "FILE_UPLOAD_MAX_TOTAL_SIZE_MB",
    defaultVal: 75,
    min: 1,
    max: 8192,
    restart: true,      // enforced against a value captured at startup
    nginxReload: true,  // nginx client_max_body_size must also be updated
  },
  {
    key: "FILE_UPLOAD_MAX_FILES",
    type: TYPE_INT,
    label: "Max files per message",
    description:
      "Maximum number of files that can be attached to a single message.",
    group: "uploads",
    envKey: "FILE_UPLOAD_MAX_FILES",
    defaultVal: 10,
    min: 1,
    max: 50,
    restart: true, // baked into a multer() instance at startup
  },
  {
    key: "FILE_UPLOAD_TRANSCODE_VIDEOS",
    type: TYPE_BOOL,
    label: "Transcode videos",
    description:
      "Convert uploaded videos to a universally compatible format (H.264/AAC MP4). Requires ffmpeg.",
    group: "uploads",
    envKey: "FILE_UPLOAD_TRANSCODE_VIDEOS",
    defaultVal: true,
  },

  // ── Message retention ─────────────────────────────────────────────────────────
  {
    key: "MESSAGE_FILE_RETENTION",
    type: TYPE_INT,
    label: "Message file retention",
    description:
      "Automatically delete uploaded message files after certain days.",
    group: "retention",
    envKey: "MESSAGE_FILE_RETENTION",
    defaultVal: 7,
    min: 1,
    max: 3650,
    nullable: true, // 0 means disabled
  },
  {
    key: "MESSAGE_TEXT_RETENTION",
    type: TYPE_INT,
    label: "Message text retention",
    description:
      "Automatically delete message text after certain days.",
    group: "retention",
    envKey: "MESSAGE_TEXT_RETENTION",
    defaultVal: 0,
    min: 1,
    max: 3650,
    nullable: true, // 0 means disabled
  },

  // ── Message limits ────────────────────────────────────────────────────────────
  {
    key: "MESSAGE_MAX_CHARS",
    type: TYPE_INT,
    label: "Max message length",
    description: "Maximum number of characters allowed in a single message.",
    group: "limits",
    envKey: ["MESSAGE_MAX_CHARS", "MESSAGE_MAX"],
    defaultVal: 4000,
    min: 1,
    max: 20000,
    restart: true,
  },
  {
    key: "USERNAME_MAX_CHARS",
    type: TYPE_INT,
    label: "Max username length",
    description: "Maximum number of characters in a username.",
    group: "limits",
    envKey: ["USERNAME_MAX_CHARS", "USERNAME_MAX"],
    defaultVal: 16,
    min: 3,
    max: 32,
    restart: true,
  },
  {
    key: "NICKNAME_MAX_CHARS",
    type: TYPE_INT,
    label: "Max nickname length",
    description: "Maximum number of characters in a nickname.",
    group: "limits",
    envKey: ["NICKNAME_MAX_CHARS", "NICKNAME_MAX"],
    defaultVal: 24,
    min: 3,
    max: 64,
    restart: true,
  },

  // ── Remote Channel ────────────────────────────────────────────────────────────
  {
    key: "REMOTE_CHANNEL",
    type: TYPE_BOOL,
    label: "Remote Channel",
    description: "Enable the remote channel mirroring feature.",
    group: "remote_channel",
    envKey: "REMOTE_CHANNEL",
    defaultVal: false,
    restart: true,
  },
  {
    key: "REMOTE_CHANNEL_UI",
    type: TYPE_BOOL,
    label: "Remote Channel UI",
    description: "Show Remote Channel settings to channel owners in the UI. When off, only server admins can configure mirroring (via the admin panel).",
    group: "remote_channel",
    envKey: "REMOTE_CHANNEL_UI",
    defaultVal: true,
  },
  {
    key: "REMOTE_CHANNEL_MEDIA_STREAM",
    type: TYPE_BOOL,
    label: "Media stream option",
    description:
      "Allow channel owners to enable 'media stream' feature in the UI to mirror files.",
    group: "remote_channel",
    envKey: "REMOTE_CHANNEL_MEDIA_STREAM",
    defaultVal: true,
  },
  {
    key: "REMOTE_CHANNEL_POLL_INTERVAL_MS",
    type: TYPE_INT,
    label: "Source poll interval",
    description: "Milliseconds between source message polls. (ms)",
    group: "remote_channel",
    envKey: "REMOTE_CHANNEL_POLL_INTERVAL_MS",
    defaultVal: 5000,
    min: 1000,
    max: 900000,
    restart: true,
  },
  {
    key: "REMOTE_CHANNEL_TICK_MODE",
    type: TYPE_BOOL,
    label: "Tick mode",
    description:
      "When enabled, background poll loops stay off so a serverless host can sleep.",
    group: "remote_channel",
    envKey: "REMOTE_CHANNEL_TICK_MODE",
    defaultVal: false,
    restart: true,
  },
  {
    key: "REMOTE_CHANNEL_TELEGRAM_POLL_LIMIT",
    type: TYPE_INT,
    label: "Telegram poll message limit",
    description: "Maximum messages to fetch per Telegram poll.",
    group: "remote_channel",
    envKey: "REMOTE_CHANNEL_TELEGRAM_POLL_LIMIT",
    defaultVal: 50,
    min: 1,
    max: 100,
    restart: true,
  },
  {
    key: "REMOTE_CHANNEL_QUEUE_INTERVAL_MS",
    type: TYPE_INT,
    label: "Queue processing interval",
    description: "Milliseconds between queue processing ticks. (ms)",
    group: "remote_channel",
    envKey: "REMOTE_CHANNEL_QUEUE_INTERVAL_MS",
    defaultVal: 1000,
    min: 100,
    max: 30000,
    restart: true,
  },
  {
    key: "REMOTE_CHANNEL_QUEUE_MAX_ATTEMPTS",
    type: TYPE_INT,
    label: "Queue max retry attempts",
    description: "Maximum number of times a failed queue item is retried.",
    group: "remote_channel",
    envKey: "REMOTE_CHANNEL_QUEUE_MAX_ATTEMPTS",
    defaultVal: 10,
    min: 1,
    max: 100,
    restart: true,
  },
  {
    key: "REMOTE_CHANNEL_QUEUE_BATCH_SIZE",
    type: TYPE_INT,
    label: "Queue batch size",
    description: "Number of queue items processed per batch.",
    group: "remote_channel",
    envKey: "REMOTE_CHANNEL_QUEUE_BATCH_SIZE",
    defaultVal: 10,
    min: 1,
    max: 50,
    restart: true,
  },
  {
    key: "REMOTE_CHANNEL_QUEUE_CONCURRENCY",
    type: TYPE_INT,
    label: "Queue concurrency",
    description: "Number of queue items processed concurrently.",
    group: "remote_channel",
    envKey: "REMOTE_CHANNEL_QUEUE_CONCURRENCY",
    defaultVal: 3,
    min: 1,
    max: 50,
    restart: true,
  },
  {
    key: "REMOTE_CHANNEL_QUEUE_STALE_LOCK_MS",
    type: TYPE_INT,
    label: "Queue stale lock timeout",
    description: "Milliseconds before a stuck queue lock is released. (ms)",
    group: "remote_channel",
    envKey: "REMOTE_CHANNEL_QUEUE_STALE_LOCK_MS",
    defaultVal: 300000,
    min: 10000,
    max: 3600000,
    restart: true,
  },
  {
    key: "REMOTE_CHANNEL_TELEGRAM_PROXY_URL",
    type: TYPE_STRING,
    label: "Telegram proxy",
    description:
      "Proxy URL for the Telegram MTProto connection (http/https/socks4/socks5/mtproxy/webproxy).",
    group: "proxy",
    envKey: ["REMOTE_CHANNEL_TELEGRAM_PROXY_URL", "REMOTE_CHANNEL_PROXY_URL"],
    defaultVal: "",
    restart: true, // baked into the TelegramClient connection at startup
    nullable: true,
  },
  {
    key: "REMOTE_CHANNEL_TELEGRAM_PROXY_MODE",
    type: TYPE_STRING,
    label: "Telegram proxy mode",
    description: "Inherit the global proxy, go direct, or use the custom Telegram proxy above.",
    group: "proxy",
    envKey: "REMOTE_CHANNEL_TELEGRAM_PROXY_MODE",
    defaultVal: "inherit",
    options: ["inherit", "direct", "custom"],
    restart: true,
  },
  {
    key: "REMOTE_CHANNEL_SONGBIRD_PROXY_URL",
    type: TYPE_STRING,
    label: "Songbird proxy",
    description:
      "Proxy URL for outbound server-to-server requests to remote Songbird instances.",
    group: "proxy",
    envKey: "REMOTE_CHANNEL_SONGBIRD_PROXY_URL",
    defaultVal: "",
    nullable: true, // applied per-request; no restart needed
  },
  {
    key: "REMOTE_CHANNEL_SONGBIRD_PROXY_MODE",
    type: TYPE_STRING,
    label: "Songbird proxy mode",
    description: "Inherit the global proxy, go direct, or use the custom proxy above.",
    group: "proxy",
    envKey: "REMOTE_CHANNEL_SONGBIRD_PROXY_MODE",
    defaultVal: "inherit",
    options: ["inherit", "direct", "custom"],
  },
  {
    key: "OUTBOUND_PROXY_URL",
    type: TYPE_STRING,
    label: "Global outbound proxy",
    description: "Proxy inherited by every service in inherit mode (http/https/socks4/socks5).",
    group: "proxy",
    envKey: "OUTBOUND_PROXY_URL",
    defaultVal: "",
    restart: true, // baked clients (push/S3/Telegram/DB) only pick it up on restart
    nullable: true,
  },

  // ── Client tuning ──────────────────────────────────────────────────────────────
  {
    key: "CHAT_MESSAGE_FETCH_LIMIT",
    type: TYPE_INT,
    label: "Message fetch limit",
    description: "Maximum number of messages the client fetches from the server per request.",
    group: "client",
    envKey: "CHAT_MESSAGE_FETCH_LIMIT",
    defaultVal: 60,
    min: 1,
    max: 500,
  },
  {
    key: "CHAT_MESSAGE_PAGE_SIZE",
    type: TYPE_INT,
    label: "Message page size",
    description: "Number of messages loaded per page when scrolling up in a chat.",
    group: "client",
    envKey: "CHAT_MESSAGE_PAGE_SIZE",
    defaultVal: 60,
    min: 10,
    max: 500,
  },
  {
    key: "CHAT_CACHE_TTL",
    type: TYPE_INT,
    label: "Client cache lifetime",
    description: "Hours to keep chat data cached on the client before it's considered stale.",
    group: "client",
    envKey: "CHAT_CACHE_TTL",
    defaultVal: 24,
    min: 1,
    max: 720,
  },

  // ── Push notifications ────────────────────────────────────────────────────────
  {
    key: "PUSH_PROXY_URL",
    type: TYPE_STRING,
    label: "Push notification proxy",
    description:
      "Set a proxy URL for outbound push notification requests.",
    group: "proxy",
    envKey: "PUSH_PROXY_URL",
    defaultVal: "",
    restart: true,
    nullable: true, // empty string means disabled
  },
  {
    key: "PUSH_PROXY_MODE",
    type: TYPE_STRING,
    label: "Push notification proxy mode",
    description: "Inherit the global proxy, go direct, or use the custom proxy above.",
    group: "proxy",
    envKey: "PUSH_PROXY_MODE",
    defaultVal: "inherit",
    options: ["inherit", "direct", "custom"],
    restart: true,
  },

  // ── Object storage & media worker (new since 0.12.0) ───────────────────────
  {
    key: "STORAGE_EXPIRES_IN",
    type: TYPE_INT,
    label: "Presigned URL expiry",
    description: "Seconds presigned upload/download URLs remain valid. (s)",
    group: "storage",
    envKey: "STORAGE_EXPIRES_IN",
    defaultVal: 3600,
    min: 60,
    max: 604800,
    restart: true, // S3 client is constructed once at startup
  },
  {
    key: "STORAGE_PROXY_URL",
    type: TYPE_STRING,
    label: "Object storage proxy",
    description: "HTTPS proxy URL for S3-compatible storage requests.",
    group: "proxy",
    envKey: "STORAGE_PROXY_URL",
    defaultVal: "",
    restart: true, // baked into the S3 client at startup
    nullable: true,
  },
  {
    key: "STORAGE_PROXY_MODE",
    type: TYPE_STRING,
    label: "Object storage proxy mode",
    description: "Inherit the global proxy, go direct, or use the custom proxy above.",
    group: "proxy",
    envKey: "STORAGE_PROXY_MODE",
    defaultVal: "inherit",
    options: ["inherit", "direct", "custom"],
    restart: true,
  },
  {
    key: "WORKER_PROXY_URL",
    type: TYPE_STRING,
    label: "Media worker proxy",
    description: "Proxy URL for requests to a remote media worker. Local workers bypass it.",
    group: "proxy",
    envKey: "WORKER_PROXY_URL",
    defaultVal: "",
    nullable: true, // applied per-request; no restart needed
  },
  {
    key: "WORKER_PROXY_MODE",
    type: TYPE_STRING,
    label: "Media worker proxy mode",
    description: "Inherit the global proxy, go direct, or use the custom proxy above.",
    group: "proxy",
    envKey: "WORKER_PROXY_MODE",
    defaultVal: "inherit",
    options: ["inherit", "direct", "custom"],
  },
  {
    key: "TURN_PROXY_URL",
    type: TYPE_STRING,
    label: "TURN API proxy",
    description: "Proxy URL for the Cloudflare TURN credential API only; relay media is unaffected.",
    group: "proxy",
    envKey: "TURN_PROXY_URL",
    defaultVal: "",
    nullable: true, // applied per-request; no restart needed
  },
  {
    key: "TURN_PROXY_MODE",
    type: TYPE_STRING,
    label: "TURN API proxy mode",
    description: "Inherit the global proxy, go direct, or use the custom proxy above.",
    group: "proxy",
    envKey: "TURN_PROXY_MODE",
    defaultVal: "inherit",
    options: ["inherit", "direct", "custom"],
  },
  {
    key: "DATABASE_PROXY_URL",
    type: TYPE_STRING,
    label: "Database proxy",
    description: "Proxy for a remote PostgreSQL connection. Ignored for SQLite and local Postgres.",
    group: "proxy",
    envKey: "DATABASE_PROXY_URL",
    defaultVal: "",
    restart: true, // baked into the connection pool at startup
    nullable: true,
  },
  {
    key: "DATABASE_PROXY_MODE",
    type: TYPE_STRING,
    label: "Database proxy mode",
    description: "Inherit the global proxy, go direct, or use the custom proxy above.",
    group: "proxy",
    envKey: "DATABASE_PROXY_MODE",
    defaultVal: "inherit",
    options: ["inherit", "direct", "custom"],
    restart: true,
  },
  {
    key: "STORAGE_AUTO_CORS",
    type: TYPE_BOOL,
    label: "Auto-configure bucket CORS",
    description: "Automatically configure bucket CORS for browser uploads.",
    group: "storage",
    envKey: "STORAGE_AUTO_CORS",
    defaultVal: false,
    restart: true,
  },
  {
    key: "WORKER_URL",
    type: TYPE_STRING,
    label: "External media worker URL",
    description:
      "External worker for video transcoding (e.g. https://worker.example.com). Empty = local worker.",
    group: "storage",
    envKey: ["WORKER_URL", "MEDIA_WORKER_URL"],
    defaultVal: "",
    nullable: true, // applied per-request; no restart needed
  },
  {
    key: "STORAGE_PROCESSING_TIMEOUT_MS",
    type: TYPE_INT,
    label: "Worker fallback timeout",
    description:
      "Milliseconds before the local worker handles media in auto mode. (ms)",
    group: "storage",
    envKey: "STORAGE_PROCESSING_TIMEOUT_MS",
    defaultVal: 120000,
    min: 1000,
    max: 600000,
  },

  // ── Realtime WebSocket gateway (new since 0.12.0) ──────────────────────────
  {
    key: "WS_HEARTBEAT_INTERVAL_MS",
    type: TYPE_INT,
    label: "WS heartbeat interval",
    description: "Milliseconds between WebSocket heartbeat pings. (ms)",
    group: "realtime",
    envKey: "WS_HEARTBEAT_INTERVAL_MS",
    defaultVal: 30000,
    min: 1000,
    max: 300000,
    restart: true, // gateway timers are wired once at startup
  },
  {
    key: "WS_HEARTBEAT_TIMEOUT_MS",
    type: TYPE_INT,
    label: "WS heartbeat timeout",
    description:
      "Milliseconds to wait for a pong before closing the socket. (ms)",
    group: "realtime",
    envKey: "WS_HEARTBEAT_TIMEOUT_MS",
    defaultVal: 10000,
    min: 1000,
    max: 120000,
    restart: true,
  },

  // ── Voice & video calls ───────────────────────────────────────────────────────
  {
    key: "CALL",
    type: TYPE_BOOL,
    label: "Calls",
    description: "Allow calls in chats.",
    group: "calls",
    envKey: "CALL",
    defaultVal: true,
  },
  {
    key: "CALL_VIDEO",
    type: TYPE_BOOL,
    label: "Video calls",
    description: "Allow video calls. Voice calls remain available.",
    group: "calls",
    envKey: "CALL_VIDEO",
    defaultVal: true,
  },
  {
    key: "CALL_SCREEN_SHARE",
    type: TYPE_BOOL,
    label: "Screen sharing",
    description: "Allow screen sharing in calls. When off, the share button is disabled.",
    group: "calls",
    envKey: "CALL_SCREEN_SHARE",
    defaultVal: true,
  },
  {
    key: "CALL_TURN",
    type: TYPE_BOOL,
    label: "TURN relay",
    description: "Use TURN server for calls. When off, calls use STUN only.",
    group: "calls",
    envKey: "CALL_TURN",
    defaultVal: true,
  },
  {
    key: "CALL_MAX_DURATION",
    type: TYPE_INT,
    label: "Max call duration",
    description: "Automatically end connected calls after this many minutes. 0 = unlimited.",
    group: "calls",
    envKey: "CALL_MAX_DURATION",
    defaultVal: 0,
    min: 1,
    max: 1440,
    restart: true, // enforcement timer is armed at call connect
    nullable: true, // 0 means unlimited
  },

  // ── Secret chats ───────────────────────────────────────────────────────────
  {
    key: "SECRET_CHAT",
    type: TYPE_BOOL,
    label: "Secret chats",
    description: "Allow users to start new end-to-end encrypted secret chats.",
    group: "secret_chats",
    envKey: "SECRET_CHAT",
    defaultVal: true,
  },

  // ── Client behavior extensions (offline-first queue, health, search) ───────
  {
    key: "CHAT_LIST_REFRESH_INTERVAL",
    type: TYPE_INT,
    label: "Chat list refresh",
    description: "Milliseconds between chat list refreshes. (ms)",
    group: "client",
    envKey: "CHAT_LIST_REFRESH_INTERVAL",
    defaultVal: 20000,
    min: 1000,
    max: 300000,
  },
  {
    key: "CHAT_HEALTH_CHECK_INTERVAL",
    type: TYPE_INT,
    label: "Health check interval",
    description: "Milliseconds between connection health checks. (ms)",
    group: "client",
    envKey: "CHAT_HEALTH_CHECK_INTERVAL",
    defaultVal: 10000,
    min: 1000,
    max: 120000,
  },
  {
    key: "CHAT_SSE_RECONNECT_DELAY",
    type: TYPE_INT,
    label: "SSE reconnect delay",
    description: "Milliseconds to wait before SSE reconnect. (ms)",
    group: "client",
    envKey: "CHAT_SSE_RECONNECT_DELAY",
    defaultVal: 2000,
    min: 250,
    max: 30000,
  },
  {
    key: "CHAT_SEARCH_MAX_RESULTS",
    type: TYPE_INT,
    label: "Search results limit",
    description: "Maximum search results to return.",
    group: "client",
    envKey: "CHAT_SEARCH_MAX_RESULTS",
    defaultVal: 5,
    min: 1,
    max: 50,
  },
  {
    key: "CHAT_PENDING_TEXT_TIMEOUT",
    type: TYPE_INT,
    label: "Pending text timeout",
    description: "Milliseconds before a pending text message times out. (ms)",
    group: "client",
    envKey: "CHAT_PENDING_TEXT_TIMEOUT",
    defaultVal: 300000,
    min: 1000,
    max: 3600000,
  },
  {
    key: "CHAT_PENDING_FILE_TIMEOUT",
    type: TYPE_INT,
    label: "Pending file timeout",
    description: "Milliseconds before a pending file message times out. (ms)",
    group: "client",
    envKey: "CHAT_PENDING_FILE_TIMEOUT",
    defaultVal: 1200000,
    min: 1000,
    max: 7200000,
  },
  {
    key: "CHAT_PENDING_RETRY_INTERVAL",
    type: TYPE_INT,
    label: "Pending retry interval",
    description: "Milliseconds between pending message retries. (ms)",
    group: "client",
    envKey: "CHAT_PENDING_RETRY_INTERVAL",
    defaultVal: 4000,
    min: 250,
    max: 60000,
  },
  {
    key: "CHAT_PENDING_STATUS_CHECK_INTERVAL",
    type: TYPE_INT,
    label: "Pending status check",
    description: "Milliseconds between pending status checks. (ms)",
    group: "client",
    envKey: "CHAT_PENDING_STATUS_CHECK_INTERVAL",
    defaultVal: 1000,
    min: 250,
    max: 10000,
  },
];

// Build a lookup map for fast access
const DEFS_BY_KEY = Object.fromEntries(SETTING_DEFS.map((d) => [d.key, d]));

// ─── In-memory cache ──────────────────────────────────────────────────────────
// Populated by loadSettings() on startup and kept in sync after each set().

const _cache = {};

// ─── Check whether an env var is explicitly present ──────────────────────────
// Returns true if at least one of the def's envKey names exists in process.env
// with a non-empty value. This is how we distinguish "env explicitly set" from
// "env absent, falling back to hardcoded default".

function isEnvExplicitlySet(def) {
  const keys = Array.isArray(def.envKey)
    ? def.envKey
    : def.envKey
      ? [def.envKey]
      : [];
  return keys.some((k) => {
    const v = process.env[k];
    return v !== undefined && v !== null && v !== "";
  });
}

// ─── Resolve the env-var value for a definition ───────────────────────────────

function resolveEnvDefault(def) {
  const keys = Array.isArray(def.envKey)
    ? def.envKey
    : def.envKey
      ? [def.envKey]
      : [];

  if (def.type === TYPE_BOOL) {
    return readEnvBool(keys.length ? keys : ["__NOSUCHVAR__"], def.defaultVal);
  }
  if (def.type === TYPE_INT) {
    // Nullable ints use 0 as the "disabled" sentinel value. Passing min/max to
    // readEnvInt would cause 0 to be treated as out-of-range and silently fall
    // back to defaultVal, so we skip the min/max constraint for nullable settings.
    const opts = def.nullable
      ? {}
      : { min: def.min, max: def.max };
    return readEnvInt(keys.length ? keys : ["__NOSUCHVAR__"], def.defaultVal, opts);
  }
  // TYPE_STRING
  for (const k of keys) {
    const raw = process.env[k];
    if (raw !== undefined && raw !== null && raw !== "")
      return String(raw).trim();
  }
  return def.defaultVal;
}

// ─── Type coercion from raw DB string ─────────────────────────────────────────

function coerce(def, raw) {
  if (raw === null || raw === undefined) return resolveEnvDefault(def);
  const s = String(raw).trim();
  if (s === "") return resolveEnvDefault(def);

  if (def.type === TYPE_BOOL) {
    return ["1", "true", "yes", "y", "on"].includes(s.toLowerCase());
  }
  if (def.type === TYPE_INT) {
    const n = Math.trunc(Number(s));
    if (!Number.isFinite(n)) return resolveEnvDefault(def);
    // Nullable ints use 0 as the "disabled" sentinel — skip min/max clamp for 0.
    if (n === 0 && def.nullable) return 0;
    if (def.min !== undefined && n < def.min) return def.min;
    if (def.max !== undefined && n > def.max) return def.max;
    return n;
  }
  return s;
}

// ─── Validation ───────────────────────────────────────────────────────────────

/**
 * Validate a raw string value against a definition.
 * Returns { valid: true, value } or { valid: false, error }.
 */
export function validateSetting(key, raw) {
  const def = DEFS_BY_KEY[key];
  if (!def) return { valid: false, error: `Unknown setting: ${key}` };

  const s = String(raw ?? "").trim();

  if (def.type === TYPE_BOOL) {
    const ok = [
      "1",
      "true",
      "yes",
      "y",
      "on",
      "0",
      "false",
      "no",
      "n",
      "off",
    ].includes(s.toLowerCase());
    if (!ok)
      return { valid: false, error: `Expected a boolean value (true/false).` };
    return { valid: true, value: s };
  }

  if (def.type === TYPE_INT) {
    const n = Math.trunc(Number(s));
    if (!Number.isFinite(n))
      return { valid: false, error: `Expected an integer.` };
    // nullable ints allow 0 (disabled), otherwise enforce min >= 1
    const effectiveMin = def.nullable ? 0 : (def.min ?? 0);
    if (effectiveMin !== undefined && n < effectiveMin)
      return { valid: false, error: `Minimum value is ${effectiveMin}.` };
    if (def.max !== undefined && n > def.max)
      return { valid: false, error: `Maximum value is ${def.max}.` };
    return { valid: true, value: String(n) };
  }

  // TYPE_STRING
  if (def.nullable && s === "") return { valid: true, value: "" };
  if (s.length > 2000)
    return { valid: false, error: `Value is too long (max 2000 characters).` };
  if (Array.isArray(def.options) && !def.options.includes(s))
    return { valid: false, error: `Invalid value. Expected one of: ${def.options.join(", ")}.` };
  if (key.endsWith("_PROXY_URL") && s !== "") {
    // socks4 only where the client stack supports it (https-proxy-agent /
    // MTProto / pg relay); undici fetch dispatchers are socks5-only.
    const socks4Keys = new Set([
      "PUSH_PROXY_URL", "STORAGE_PROXY_URL", "DATABASE_PROXY_URL",
      "REMOTE_CHANNEL_TELEGRAM_PROXY_URL",
    ]);
    const allowed = [
      "http:", "https:", "socks5:", "socks:",
      ...(socks4Keys.has(key) ? ["socks4:"] : []),
      ...(key === "REMOTE_CHANNEL_TELEGRAM_PROXY_URL" ? ["mtproxy:", "webproxy:"] : []),
    ];
    let protocol = null;
    try { protocol = new URL(s).protocol; } catch { /* handled below */ }
    if (!protocol || !allowed.includes(protocol))
      return { valid: false, error: `Invalid proxy URL.` };
  }
  return { valid: true, value: s };
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Bootstrap the in-memory cache from the database.
 * Call this once after the DB is open (before the server starts serving).
 *
 * @param {Function} dbGetAll  – the `getAll` function from db.js (passed in to
 *                               avoid a circular import)
 */
export async function loadSettings(dbGetAll) {
  const rawRows = typeof dbGetAll === "function" ? dbGetAll(dbKnex("app_settings").select("key", "value")) : [];
  const rows = Array.isArray(rawRows) ? rawRows : (await rawRows) || [];
  for (const row of rows) {
    const def = DEFS_BY_KEY[String(row?.key || "")];
    if (!def) continue;
    // Env var explicitly set → it always wins; skip the DB value.
    if (isEnvExplicitlySet(def)) continue;
    _cache[def.key] = coerce(def, row.value);
  }
  // For any key not yet cached, seed from env / hardcoded default.
  for (const def of SETTING_DEFS) {
    if (!(def.key in _cache)) {
      _cache[def.key] = resolveEnvDefault(def);
    }
  }
}

/**
 * Get a single typed setting value.
 * @param {string} key
 */
export function getSetting(key) {
  const def = DEFS_BY_KEY[key];
  if (!def) return undefined;
  // Env var explicitly present → always wins over DB.
  if (isEnvExplicitlySet(def)) return resolveEnvDefault(def);
  if (key in _cache) return _cache[key];
  return resolveEnvDefault(def);
}

/**
 * Persist a setting to the DB and update the in-memory cache.
 * Returns { ok: true } or { ok: false, error }.
 *
 * @param {string}   key
 * @param {string}   rawValue  – the raw string value (will be validated + coerced)
 * @param {Function} dbRun     – the `run` function from db.js
 * @param {Function} dbSave    – the `saveDatabase` function from db.js (adminSave)
 */
export function setSetting(key, rawValue, dbRun, dbSave) {
  const validation = validateSetting(key, rawValue);
  if (!validation.valid) return { ok: false, error: validation.error };

  dbRun(
    dbKnex("app_settings")
      .insert({ key, value: validation.value })
      .onConflict("key")
      .merge({ value: validation.value }),
  );
  dbSave();

  const def = DEFS_BY_KEY[key];
  _cache[key] = coerce(def, validation.value);

  return { ok: true, value: _cache[key] };
}

/**
 * Persist multiple settings in one call.
 * Returns { ok: true, saved: [...keys] } or { ok: false, errors: { key: msg } }.
 *
 * @param {Object}   updates   – { key: rawValue, ... }
 * @param {Function} dbRun
 * @param {Function} dbSave
 */
export function setSettings(updates, dbRun, dbSave) {
  const errors = {};
  const saved = [];

  for (const [key, rawValue] of Object.entries(updates)) {
    const validation = validateSetting(key, rawValue);
    if (!validation.valid) {
      errors[key] = validation.error;
      continue;
    }
    dbRun(
      dbKnex("app_settings")
        .insert({ key, value: validation.value })
        .onConflict("key")
        .merge({ value: validation.value }),
    );
    const def = DEFS_BY_KEY[key];
    _cache[key] = coerce(def, validation.value);
    saved.push(key);
  }

  if (saved.length > 0) dbSave();

  if (Object.keys(errors).length > 0) return { ok: false, errors, saved };
  return { ok: true, saved };
}

/**
 * Returns the full settings snapshot for the admin panel.
 * Each entry includes: key, value, type, label, description, group,
 * defaultVal (env-resolved), restart, min, max.
 */
export function getAllSettings() {
  return SETTING_DEFS.map((def) => {
    const envLocked = isEnvExplicitlySet(def);
    const value = envLocked
      ? resolveEnvDefault(def)
      : (_cache[def.key] ?? resolveEnvDefault(def));
    return {
      key:         def.key,
      value,
      type:        def.type,
      label:       def.label,
      description: def.description,
      group:       def.group,
      defaultVal:  resolveEnvDefault(def),
      restart:     def.restart ?? false,
      nginxReload: def.nginxReload ?? false,
      nullable:    def.nullable ?? false,
      // envLocked: true means this key is set in .env and the DB value is ignored.
      // The admin panel should show the control as read-only.
      envLocked,
      ...(def.type === TYPE_INT ? { min: def.min, max: def.max } : {}),
    };
  });
}

/**
 * Reset a setting to its env/default value by removing it from the DB.
 * Returns { ok: true } or { ok: false, error }.
 */
export function resetSetting(key, dbRun, dbSave) {
  const def = DEFS_BY_KEY[key];
  if (!def) return { ok: false, error: `Unknown setting: ${key}` };

  dbRun(dbKnex("app_settings").where("key", key).del());
  dbSave();
  _cache[key] = resolveEnvDefault(def);
  return { ok: true, value: _cache[key] };
}

export { DEFS_BY_KEY };
