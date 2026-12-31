import { describe, test, expect, vi, afterEach } from "vitest";
import request from "supertest";
import {
  makeApp,
  makeSessionStore,
  makeUserStore,
} from "../helpers/makeApp.js";

function setup({ deps = {}, settings = {} } = {}) {
  const sessionStore = makeSessionStore();
  const userStore = makeUserStore([
    {
      id: "u-admin",
      username: "admin",
      nickname: "Admin",
      role: "admin",
      status: "online",
    },
  ]);
  sessionStore.createSession("u-admin", "sid-admin");
  return makeApp({
    sessionStore,
    userStore,
    settings,
    deps: {
      isUserAdmin: () => true,
      storageProvider: { type: "local" },
      workerUrl: null,
      mediaWorkerUrl: null,
      ...deps,
    },
  }).app;
}

describe("GET /api/admin/services — proxy state", () => {
  test("reports masked per-service proxy labels, never credentials", async () => {
    const app = setup({
      settings: {
        GLOBAL_PROXY_URL: "socks5://u:secretpw@global.example.com:1080",
        PUSH_PROXY_URL: "https://u:secretpw@push.example.com:8443",
      },
    });
    const res = await request(app)
      .get("/api/admin/services")
      .set("Cookie", "sid=sid-admin");
    expect(res.status).toBe(200);
    expect(res.body.proxies.push).toEqual({
      effective: "custom",
      label: "https://push.example.com:8443",
      restartRequired: true,
    });
    expect(res.body.proxies.worker.effective).toBe("global");
    expect(res.body.proxies.worker.label).toBe(
      "socks5://global.example.com:1080",
    );
    expect(JSON.stringify(res.body)).not.toContain("secretpw");
  });

  test("database.remote is true only for non-loopback postgres", async () => {
    const remoteApp = setup({
      deps: {
        dbConfig: {
          client: "postgres",
          connection: { host: "db.example.com" },
        },
      },
    });
    const remoteRes = await request(remoteApp)
      .get("/api/admin/services")
      .set("Cookie", "sid=sid-admin");
    expect(remoteRes.body.database.remote).toBe(true);

    const sqliteApp = setup({});
    const sqliteRes = await request(sqliteApp)
      .get("/api/admin/services")
      .set("Cookie", "sid=sid-admin");
    expect(sqliteRes.body.database.remote).toBe(false);
  });

  test("push status reflects PUSH_ENABLED dep", async () => {
    const app = setup({ deps: { PUSH_ENABLED: true } });
    const res = await request(app)
      .get("/api/admin/services")
      .set("Cookie", "sid=sid-admin");
    expect(res.body.push.configured).toBe(true);
  });
});

describe("settings audit log masking", () => {
  test("bulk PUT never persists proxy credentials in audit details", async () => {
    const entries = [];
    const app = setup({
      deps: {
        writeAdminAuditLog: (e) => entries.push(e),
        setSettings: () => ({ ok: true, saved: ["PUSH_PROXY_URL"] }),
      },
    });
    const res = await request(app)
      .put("/api/admin/settings")
      .set("Cookie", "sid=sid-admin")
      .send({
        settings: {
          PUSH_PROXY_URL: "https://u:secretpw@push.example.com:8443",
        },
      });
    expect(res.status).toBe(200);
    expect(entries.length).toBe(1);
    expect(JSON.stringify(entries)).not.toContain("secretpw");
    expect(entries[0].details).toBe("https://push.example.com:8443");
  });
});

describe("GET /api/admin/services — environment-managed flags", () => {
  afterEach(() => vi.unstubAllEnvs());

  test("flags services configured via environment variables", async () => {
    vi.stubEnv("WORKER_URL", "https://env-worker.example.com");
    vi.stubEnv("VAPID_PUBLIC_KEY", "test-vapid-public");
    vi.stubEnv("VAPID_PRIVATE_KEY", "test-vapid-private");
    // Dev .env may set STORAGE_* — clear them so the negative case is deterministic.
    vi.stubEnv("STORAGE_ENDPOINT", "");
    vi.stubEnv("STORAGE_BUCKET", "");
    vi.stubEnv("STORAGE_ACCESS_KEY_ID", "");
    vi.stubEnv("STORAGE_SECRET_ACCESS_KEY", "");
    vi.stubEnv("POSTGRES_URL", "");
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("DB_CLIENT", "");
    const app = setup({});
    const res = await request(app).get("/api/admin/services").set("Cookie", "sid=sid-admin");
    expect(res.status).toBe(200);
    expect(res.body.mediaWorker.managedByEnv).toBe(true);
    expect(res.body.push.managedByEnv).toBe(true);
    expect(res.body.storage.managedByEnv).toBe(false);
    expect(res.body.database.managedByEnv).toBe(false);
  });
});

describe("POST /api/admin/push/test", () => {
  test("200 with deliveredTo when a device receives it", async () => {
    const app = setup({
      deps: { PUSH_ENABLED: true, sendPushNotificationToUsers: async () => 1 },
    });
    const res = await request(app)
      .post("/api/admin/push/test")
      .set("Cookie", "sid=sid-admin");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, deliveredTo: 1 });
  });

  test("409 when no subscribed devices", async () => {
    const app = setup({
      deps: { PUSH_ENABLED: true, sendPushNotificationToUsers: async () => 0 },
    });
    const res = await request(app)
      .post("/api/admin/push/test")
      .set("Cookie", "sid=sid-admin");
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/no subscribed devices/i);
  });

  test("409 when push is not configured", async () => {
    const app = setup({ deps: { PUSH_ENABLED: false } });
    const res = await request(app)
      .post("/api/admin/push/test")
      .set("Cookie", "sid=sid-admin");
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/not configured/i);
  });
});
