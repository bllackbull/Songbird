import { describe, test, expect, afterEach } from "vitest";
import net from "node:net";
import {
  createPgProxyRelay,
  openProxySocket,
  closeAllPgProxyRelays,
} from "../../lib/pgProxy.js";

const servers = [];
afterEach(async () => {
  await closeAllPgProxyRelays();
  for (const s of servers.splice(0)) {
    await new Promise((resolve) => s.close(resolve));
  }
});

function listen(server) {
  servers.push(server);
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(server.address().port)),
  );
}

/** Minimal HTTP CONNECT proxy fake: replies 200, then echoes bytes back. */
async function startConnectProxy(onRequest) {
  const server = net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    let tunneled = false;
    socket.on("data", (chunk) => {
      if (tunneled) {
        socket.write(chunk);
        return;
      }
      buf = Buffer.concat([buf, chunk]);
      const end = buf.indexOf("\r\n\r\n");
      if (end < 0) return;
      tunneled = true;
      onRequest?.(buf.slice(0, end).toString("latin1"));
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      const rest = buf.slice(end + 4);
      if (rest.length) socket.write(rest);
    });
  });
  return listen(server);
}

/** Minimal SOCKS5 proxy fake: no-auth greeting + connect, then echoes. */
async function startSocks5Proxy(onRequest) {
  const server = net.createServer((socket) => {
    let stage = 0;
    let buf = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      if (stage === 2) {
        socket.write(chunk);
        return;
      }
      buf = Buffer.concat([buf, chunk]);
      if (stage === 0) {
        // greeting: VER NMETHODS METHODS…
        if (buf.length < 2) return;
        const n = buf[1];
        if (buf.length < 2 + n) return;
        buf = buf.slice(2 + n);
        socket.write(Buffer.from([0x05, 0x00]));
        stage = 1;
      }
      if (stage === 1) {
        // request: VER CMD RSV ATYP …
        if (buf.length < 4) return;
        const atyp = buf[3];
        let headerLen;
        if (atyp === 0x03) {
          if (buf.length < 5) return;
          headerLen = 5 + buf[4] + 2;
        } else {
          headerLen = 10;
        }
        if (buf.length < headerLen) return;
        const target =
          atyp === 0x03
            ? `${buf.slice(5, 5 + buf[4]).toString()}`
            : buf.slice(4, 8).join(".");
        onRequest?.(target);
        buf = buf.slice(headerLen);
        socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
        stage = 2;
        if (buf.length) socket.write(buf);
      }
    });
  });
  return listen(server);
}

function roundTrip(port, payload) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.once("error", reject);
    socket.once("connect", () => socket.write(payload));
    socket.once("data", (d) => {
      socket.destroy();
      resolve(d.toString());
    });
    setTimeout(() => {
      socket.destroy();
      reject(new Error("round-trip timed out"));
    }, 4000);
  });
}

describe("createPgProxyRelay", () => {
  test("forwards bytes through an HTTP CONNECT proxy to the target", async () => {
    let seen = "";
    const proxyPort = await startConnectProxy((req) => {
      seen = req;
    });
    const relay = await createPgProxyRelay(
      () => `http://127.0.0.1:${proxyPort}`,
      "db.example.com",
      5432,
      { port: 0 },
    );
    const echoed = await roundTrip(relay.port, "hello-pg");
    expect(echoed).toBe("hello-pg");
    expect(seen).toContain("CONNECT db.example.com:5432");
  });

  test("forwards bytes through a SOCKS5 proxy to the target", async () => {
    let seenHost = "";
    const proxyPort = await startSocks5Proxy((host) => {
      seenHost = host;
    });
    const relay = await createPgProxyRelay(
      () => `socks5://127.0.0.1:${proxyPort}`,
      "db.example.com",
      5432,
      { port: 0 },
    );
    const echoed = await roundTrip(relay.port, "hello-pg");
    expect(echoed).toBe("hello-pg");
    expect(seenHost).toBe("db.example.com");
  });

  test("connects directly when the resolver returns null", async () => {
    const targetPort = await listen(
      net.createServer((s) => s.on("data", (d) => s.write(d))),
    );
    const relay = await createPgProxyRelay(
      () => null,
      "127.0.0.1",
      targetPort,
      { port: 0 },
    );
    expect(await roundTrip(relay.port, "direct")).toBe("direct");
  });
});

describe("knex postgres wiring", () => {
  test("remote postgres config points at the loopback relay; local/sqlite unchanged", async () => {
    const { createKnexInstance } = await import("../../db/knex.js");
    const saved = { ...process.env };
    try {
      process.env.DB_CLIENT = "postgres";
      process.env.POSTGRES_URL = "";
      process.env.DATABASE_URL = "";
      process.env.POSTGRES_HOST = "db.example.com";
      process.env.POSTGRES_PORT = "5432";
      process.env.DATABASE_PROXY_RELAY_PORT = "17654";
      const instance = createKnexInstance();
      const conn = instance.client.config.connection;
      expect(conn.host).toBe("127.0.0.1");
      expect(Number(conn.port)).toBe(17654);
      await instance.destroy();

      process.env.POSTGRES_HOST = "127.0.0.1";
      const local = createKnexInstance();
      expect(local.client.config.connection.host).toBe("127.0.0.1");
      expect(Number(local.client.config.connection.port)).toBe(5432);
      await local.destroy();
    } finally {
      process.env = saved;
      await closeAllPgProxyRelays();
    }
  });

  test("relay rewrite keeps TLS servername as the remote host (Neon sslmode=require)", async () => {
    const { createKnexInstance } = await import("../../db/knex.js");
    const saved = { ...process.env };
    try {
      process.env.DB_CLIENT = "postgres";
      process.env.POSTGRES_URL =
        "postgresql://user:pass@ep-example.aws.neon.tech/db?sslmode=require";
      process.env.DATABASE_URL = "";
      process.env.DATABASE_PROXY_RELAY_PORT = "17655";
      const instance = createKnexInstance();
      const conn = instance.client.config.connection;
      expect(conn.host).toBe("127.0.0.1");
      expect(Number(conn.port)).toBe(17655);
      // TLS is end-to-end through the relay: pg would otherwise validate
      // the Neon cert against 127.0.0.1 (ERR_TLS_CERT_ALTNAME_INVALID).
      expect(conn.ssl?.servername).toBe("ep-example.aws.neon.tech");
      await instance.destroy();
    } finally {
      process.env = saved;
      await closeAllPgProxyRelays();
    }
  });
});

describe("openProxySocket", () => {
  test("rejects an unsupported proxy protocol", async () => {
    await expect(
      openProxySocket("ftp://127.0.0.1:21", "db.example.com", 5432),
    ).rejects.toThrow(/unsupported/i);
  });
});
