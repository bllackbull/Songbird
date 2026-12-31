import knex from "knex";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import pg from "pg";
import { parse as parsePgConnectionString } from "pg-connection-string";
import { startPgProxyRelay } from "../lib/pgProxy.js";

// Injected by server/index.js once settings are importable (avoids a
// knex → appSettings → knex import cycle). Called per relay connection as
// resolver(targetUrl) → proxy URL string | null.
let databaseProxyResolver = null;
export function setDatabaseProxyResolver(fn) {
  databaseProxyResolver = typeof fn === "function" ? fn : null;
}

function isLoopbackOrInternalHost(host) {
  // Mirror of outboundProxy.isBypassHost (kept local to avoid the
  // knex → appSettings import cycle): loopback, dotless compose names,
  // *.internal/*.local, RFC1918 and link-local targets connect directly.
  const h = String(host || "").trim().toLowerCase();
  if (!h) return true;
  if (h === "localhost" || h === "::1" || !h.includes(".")) return true;
  if (h.startsWith("127.") || h.startsWith("10.") || h.startsWith("192.168.") || h.startsWith("169.254.")) return true;
  if (h.endsWith(".internal") || h.endsWith(".local")) return true;
  const m172 = /^172\.(\d{1,3})\./.exec(h);
  return Boolean(m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31);
}

// node-pg returns BIGINT (int8) columns as strings by default, but "0" is
// truthy in JS, which breaks flag checks (e.g. users.banned, users.verified)
// and diverges from better-sqlite3, which returns numbers. Parse int8 as a
// Number so both drivers behave the same. All bigint values in this schema
// (flags, counts) are well within Number-safe range.
pg.types.setTypeParser(pg.types.builtins.INT8, (value) =>
  value === null ? null : Number.parseInt(value, 10),
);

const serverDir = path.dirname(fileURLToPath(import.meta.url));
const projectRootDir = path.resolve(serverDir, "..", "..");
const serverRootDir = path.resolve(serverDir, "..");
dotenv.config({ path: path.join(projectRootDir, ".env"), quiet: true });
dotenv.config({ path: path.join(serverRootDir, ".env"), quiet: true });

const dataDir = path.resolve(
  process.env.DATA_DIR || path.resolve(projectRootDir, "data"),
);
const dbPath = path.join(dataDir, "songbird.db");

export function createKnexInstance() {
  const dbClient = (
    process.env.DB_CLIENT ||
    (process.env.POSTGRES_URL || process.env.DATABASE_URL ? "postgres" : "sqlite3")
  ).toLowerCase();

  if (
    dbClient === "postgres" ||
    dbClient === "postgresql" ||
    dbClient === "pg"
  ) {
    const connection = process.env.POSTGRES_URL || process.env.DATABASE_URL || {
      host: process.env.POSTGRES_HOST || "127.0.0.1",
      port: Number(process.env.POSTGRES_PORT || 5432),
      user: process.env.POSTGRES_USER || "postgres",
      password: process.env.POSTGRES_PASSWORD || "postgres",
      database: process.env.POSTGRES_DB || "songbird",
      ssl:
        process.env.POSTGRES_SSL === "true"
          ? { rejectUnauthorized: false }
          : false,
    };

    // Remote Postgres goes through a loopback relay (lib/pgProxy.js) that
    // resolves the database proxy per connection. Local targets and the
    // no-resolver case keep the exact existing connection path.
    let effectiveConnection = connection;
    if (connection) {
      const parsed = typeof connection === "string"
        ? parsePgConnectionString(connection)
        : connection;
      const targetHost = String(parsed.host || "");
      const targetPort = Number(parsed.port) || 5432;
      if (!isLoopbackOrInternalHost(targetHost)) {
        const relayPort = Number(process.env.DATABASE_PROXY_RELAY_PORT) || 15433;
        startPgProxyRelay(
          () => (databaseProxyResolver
            ? databaseProxyResolver(`postgres://${targetHost}:${targetPort}`)
            : null),
          targetHost,
          targetPort,
          relayPort,
        );
        // The relay is raw TCP, so pg's TLS handshake is end-to-end with
        // the remote host: pin servername to it or pg validates the remote
        // cert (e.g. Neon) against 127.0.0.1 and fails altname checks.
        const withServername = (ssl) =>
          !ssl
            ? ssl
            : typeof ssl === "object"
              ? { ...ssl, servername: targetHost }
              : { servername: targetHost };
        effectiveConnection = typeof connection === "string"
          ? { ...parsed, host: "127.0.0.1", port: relayPort, ssl: withServername(parsed.ssl) }
          : { ...connection, host: "127.0.0.1", port: relayPort, ssl: withServername(connection.ssl) };
      }
    }

    return knex({
      client: "pg",
      connection: effectiveConnection,
      pool: {
        min: Number(process.env.DB_POOL_MIN || 2),
        max: Number(process.env.DB_POOL_MAX || 10),
      },
      useNullAsDefault: true,
    });
  }

  // Default: better-sqlite3
  return knex({
    client: "better-sqlite3",
    connection: {
      filename: dbPath,
    },
    useNullAsDefault: true,
  });
}

export const dbKnex = createKnexInstance();
