/**
 * pgProxy.js — loopback relay that tunnels remote-Postgres connections
 * through the configured outbound proxy, one upstream socket per pooled
 * connection. The relay resolves the proxy per connection (the resolver
 * reads live settings), so env values apply at bootstrap and DB-saved
 * values apply once settings have loaded. A null resolution connects
 * directly to the target.
 */
import net from "node:net";
import tls from "node:tls";
import { SocksClient } from "socks";

const CONNECT_TIMEOUT_MS = 10_000;
const liveRelays = new Set();

function connectWithTimeout(connectFn, secureKey) {
  return new Promise((resolve, reject) => {
    const socket = connectFn();
    const cleanup = () => {
      socket.removeListener(secureKey, onConnect);
      socket.removeListener("error", onError);
      socket.removeListener("timeout", onTimeout);
    };
    const onConnect = () => {
      cleanup();
      resolve(socket);
    };
    const onError = (err) => {
      cleanup();
      reject(err);
    };
    const onTimeout = () => {
      cleanup();
      socket.destroy();
      reject(new Error("Proxy connection timed out."));
    };
    socket.once(secureKey, onConnect);
    socket.once("error", onError);
    socket.once("timeout", onTimeout);
  });
}

async function openHttpSocket(proxyUrl, host, port) {
  const u = new URL(proxyUrl);
  const proxyPort = Number(u.port) || (u.protocol === "https:" ? 443 : 80);
  const isSecure = u.protocol === "https:";
  const socket = await connectWithTimeout(
    () =>
      isSecure
        ? tls.connect({
            host: u.hostname,
            port: proxyPort,
            timeout: CONNECT_TIMEOUT_MS,
            servername: u.hostname,
          })
        : net.connect({
            host: u.hostname,
            port: proxyPort,
            timeout: CONNECT_TIMEOUT_MS,
          }),
    isSecure ? "secureConnect" : "connect",
  );
  const auth =
    u.username || u.password
      ? `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString("base64")}\r\n`
      : "";
  const target = `${host}:${port}`;
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const cleanup = () => {
      socket.removeListener("data", onData);
      socket.removeListener("error", onError);
      socket.removeListener("timeout", onTimeout);
    };
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const firstLine =
        buffer.slice(0, headerEnd).toString("latin1").split("\r\n")[0] || "";
      if (!/^HTTP\/\d(?:\.\d)?\s+2\d\d\b/i.test(firstLine)) {
        cleanup();
        socket.destroy();
        reject(new Error(`HTTP proxy CONNECT failed: ${firstLine}`));
        return;
      }
      const rest = buffer.slice(headerEnd + 4);
      cleanup();
      if (rest.length) socket.unshift(rest);
      resolve(socket);
    };
    const onError = (err) => {
      cleanup();
      reject(err);
    };
    const onTimeout = () => {
      cleanup();
      socket.destroy();
      reject(new Error("HTTP proxy CONNECT timed out."));
    };
    socket.on("data", onData);
    socket.once("error", onError);
    socket.once("timeout", onTimeout);
    socket.write(
      `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${auth}Proxy-Connection: Keep-Alive\r\n\r\n`,
    );
  });
}

async function openSocksSocket(proxyUrl, host, port) {
  const u = new URL(proxyUrl);
  const { socket } = await SocksClient.createConnection({
    proxy: {
      host: u.hostname,
      port: Number(u.port) || 1080,
      type: u.protocol === "socks4:" ? 4 : 5,
      userId: u.username ? decodeURIComponent(u.username) : undefined,
      password: u.password ? decodeURIComponent(u.password) : undefined,
    },
    command: "connect",
    destination: { host, port },
    timeout: CONNECT_TIMEOUT_MS,
  });
  return socket;
}

export async function openProxySocket(proxyUrl, host, port) {
  const protocol = (() => {
    try {
      return new URL(String(proxyUrl)).protocol;
    } catch {
      return "";
    }
  })();
  if (protocol === "http:" || protocol === "https:")
    return openHttpSocket(proxyUrl, host, port);
  if (protocol === "socks4:" || protocol === "socks5:" || protocol === "socks:")
    return openSocksSocket(proxyUrl, host, port);
  throw new Error(`Unsupported proxy protocol: ${protocol || "(unparseable)"}`);
}

function buildRelay(resolveProxyUrl, targetHost, targetPort) {
  const sockets = new Set();
  const server = net.createServer((client) => {
    (async () => {
      let upstream;
      try {
        const proxyUrl = resolveProxyUrl ? resolveProxyUrl() : null;
        upstream = proxyUrl
          ? await openProxySocket(proxyUrl, targetHost, targetPort)
          : net.connect({ host: targetHost, port: targetPort });
      } catch {
        client.destroy();
        return;
      }
      sockets.add(upstream);
      const teardown = () => {
        client.destroy();
        upstream.destroy();
      };
      client.once("error", teardown);
      upstream.once("error", teardown);
      client.once("close", () => upstream.destroy());
      upstream.once("close", () => client.destroy());
      client.pipe(upstream);
      upstream.pipe(client);
    })();
  });
  const handle = {
    server,
    port: null,
    ready: null,
    async close() {
      liveRelays.delete(handle);
      for (const s of sockets) s.destroy();
      sockets.clear();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
  liveRelays.add(handle);
  return handle;
}

/** Async: resolves once listening (use listenPort 0 for an ephemeral port). */
export async function createPgProxyRelay(
  resolveProxyUrl,
  targetHost,
  targetPort,
  { port = 0 } = {},
) {
  const handle = buildRelay(resolveProxyUrl, targetHost, targetPort);
  await new Promise((resolve, reject) => {
    handle.server.once("error", reject);
    handle.server.listen(port, "127.0.0.1", resolve);
  });
  handle.port = handle.server.address().port;
  handle.ready = Promise.resolve(handle.port);
  return handle;
}

/** Sync variant for knex config: caller picks a fixed loopback port. */
export function startPgProxyRelay(
  resolveProxyUrl,
  targetHost,
  targetPort,
  listenPort,
) {
  const handle = buildRelay(resolveProxyUrl, targetHost, targetPort);
  handle.port = listenPort;
  handle.ready = new Promise((resolve, reject) => {
    handle.server.once("error", reject);
    handle.server.listen(listenPort, "127.0.0.1", () => resolve(listenPort));
  });
  handle.ready.catch(() => {});
  return handle;
}

export async function closeAllPgProxyRelays() {
  await Promise.allSettled([...liveRelays].map((h) => h.close()));
}
