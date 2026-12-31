import { describe, test, expect, vi, afterEach } from "vitest";
import {
  isBypassHost,
  resolveProxyUrl,
  maskedProxyLabel,
  describeProxy,
} from "../../lib/outboundProxy.js";

function getter(map) {
  return (key) => map[key] ?? "";
}

describe("resolveProxyUrl", () => {
  test("no custom proxy falls back to the global proxy", () => {
    const get = getter({
      GLOBAL_PROXY_URL: "socks5://proxy.example.com:1080",
    });
    expect(
      resolveProxyUrl("worker", "https://worker.example.com/health", get),
    ).toBe("socks5://proxy.example.com:1080");
  });

  test("custom proxy wins over the global", () => {
    const get = getter({
      GLOBAL_PROXY_URL: "http://global.example.com:8080",
      WORKER_PROXY_URL: "https://worker-proxy.example.com:8443",
    });
    expect(
      resolveProxyUrl("worker", "https://worker.example.com/health", get),
    ).toBe("https://worker-proxy.example.com:8443");
  });

  test("empty custom proxy inherits the global (no mode to force direct)", () => {
    const get = getter({
      GLOBAL_PROXY_URL: "http://global.example.com:8080",
      PUSH_PROXY_URL: "",
    });
    expect(
      resolveProxyUrl("push", "https://push.example.com/send", get),
    ).toBe("http://global.example.com:8080");
  });

  test("loopback target bypasses any proxy", () => {
    const get = getter({
      GLOBAL_PROXY_URL: "http://global.example.com:8080",
      WORKER_PROXY_URL: "http://w.example.com:8080",
    });
    expect(
      resolveProxyUrl("worker", "http://127.0.0.1:4001/health", get),
    ).toBeNull();
    expect(
      resolveProxyUrl("worker", "https://worker.internal/health", get),
    ).toBeNull();
  });

  test("mtproxy global is unusable for worker but passes for telegram", () => {
    const get = getter({
      GLOBAL_PROXY_URL: "mtproxy://global.example.com:443",
    });
    expect(
      resolveProxyUrl("worker", "https://worker.example.com/health", get),
    ).toBeNull();
    expect(resolveProxyUrl("telegram", undefined, get)).toBe(
      "mtproxy://global.example.com:443",
    );
  });

  test("disabled global proxy resolves null, custom still wins", () => {
    const get = getter({
      GLOBAL_PROXY_URL: "http://global.example.com:8080",
      GLOBAL_PROXY_ENABLED: false,
      PUSH_PROXY_URL: "https://push.example.com:8443",
    });
    expect(
      resolveProxyUrl("worker", "https://worker.example.com/health", get),
    ).toBeNull();
    expect(resolveProxyUrl("push", "https://push.example.com/send", get)).toBe(
      "https://push.example.com:8443",
    );
    expect(describeProxy("worker", get).effective).toBe("direct");
  });

  test("env-set global URL forces global on regardless of the toggle setting", () => {
    vi.stubEnv("GLOBAL_PROXY_URL", "http://env-global.example.com:8080");
    const get = getter({
      GLOBAL_PROXY_URL: "http://env-global.example.com:8080",
      GLOBAL_PROXY_ENABLED: false,
    });
    expect(
      resolveProxyUrl("worker", "https://worker.example.com/health", get),
    ).toBe("http://env-global.example.com:8080");
    vi.unstubAllEnvs();
  });

  test("empty resolved value means direct", () => {
    expect(
      resolveProxyUrl("worker", "https://worker.example.com/", getter({})),
    ).toBeNull();
  });
});

describe("isBypassHost", () => {
  test("loopback and internal suffixes bypass; public hosts do not", () => {
    expect(isBypassHost("localhost")).toBe(true);
    expect(isBypassHost("127.0.0.2")).toBe(true);
    expect(isBypassHost("::1")).toBe(true);
    expect(isBypassHost("db.internal")).toBe(true);
    expect(isBypassHost("printer.local")).toBe(true);
    expect(isBypassHost("worker.example.com")).toBe(false);
    expect(isBypassHost("")).toBe(false);
  });

  test("dotless service names and RFC1918/link-local hosts bypass (compose/LAN)", () => {
    expect(isBypassHost("postgres")).toBe(true);
    expect(isBypassHost("db")).toBe(true);
    expect(isBypassHost("192.168.1.20")).toBe(true);
    expect(isBypassHost("10.0.0.5")).toBe(true);
    expect(isBypassHost("172.16.0.9")).toBe(true);
    expect(isBypassHost("172.31.255.1")).toBe(true);
    expect(isBypassHost("169.254.1.1")).toBe(true);
    expect(isBypassHost("172.32.0.1")).toBe(false);
    expect(isBypassHost("8.8.8.8")).toBe(false);
  });

  test("socks4 global resolves null for fetch clients but passes for push", () => {
    const get = getter({
      GLOBAL_PROXY_URL: "socks4://proxy.example.com:1080",
    });
    expect(
      resolveProxyUrl("worker", "https://worker.example.com/health", get),
    ).toBeNull();
    expect(
      resolveProxyUrl("turnApi", "https://rtc.live.cloudflare.com/x", get),
    ).toBeNull();
    expect(resolveProxyUrl("push", "https://push.example.com/send", get)).toBe(
      "socks4://proxy.example.com:1080",
    );
  });
});

describe("maskedProxyLabel", () => {
  test("strips credentials, keeps protocol/host/port", () => {
    expect(maskedProxyLabel("socks5://user:pass@proxy.example.com:1080")).toBe(
      "socks5://proxy.example.com:1080",
    );
    expect(maskedProxyLabel("http://proxy.example.com:8080")).toBe(
      "http://proxy.example.com:8080",
    );
  });

  test("empty or garbage returns null", () => {
    expect(maskedProxyLabel("")).toBeNull();
    expect(maskedProxyLabel(null)).toBeNull();
    expect(maskedProxyLabel("not a url")).toBeNull();
  });
});

describe("describeProxy", () => {
  test("reports effective source, masked label, restart flag", () => {
    const get = getter({
      GLOBAL_PROXY_URL: "socks5://u:p@global.example.com:1080",
      PUSH_PROXY_URL: "https://u:p@push.example.com:8443",
    });
    expect(describeProxy("push", get)).toEqual({
      effective: "custom",
      label: "https://push.example.com:8443",
      restartRequired: true,
    });
    expect(describeProxy("worker", get).effective).toBe("global");
    expect(describeProxy("storage", getter({})).effective).toBe("direct");
  });
});
