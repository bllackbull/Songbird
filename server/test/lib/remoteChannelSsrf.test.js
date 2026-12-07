import { afterEach, describe, expect, test, vi } from "vitest";
import dns from "node:dns";
import { resolveSongbirdSource } from "../../lib/remoteChannels.js";

const originalFetch = globalThis.fetch;

function jsonResponse(body) {
  return {
    status: 200,
    ok: true,
    headers: { get: () => "application/json" },
    json: async () => body,
  };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("Remote Channel SSRF guard", () => {
  test("rejects a hostname that resolves to loopback before fetching", async () => {
    vi.spyOn(dns.promises, "lookup").mockResolvedValue([
      { address: "127.0.0.1", family: 4 },
    ]);
    const fetchSpy = vi
      .fn()
      .mockResolvedValue(jsonResponse({ username: "alice" }));
    globalThis.fetch = fetchSpy;

    const result = await resolveSongbirdSource(
      "https://evil.example/invite/alice",
      "alice",
    );

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/private|internal/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("rejects a redirect to a hostname that resolves to loopback", async () => {
    vi.spyOn(dns.promises, "lookup").mockImplementation(async (hostname) =>
      hostname === "public.example"
        ? [{ address: "93.184.216.34", family: 4 }]
        : [{ address: "127.0.0.1", family: 4 }],
    );
    const fetchSpy = vi.fn().mockResolvedValueOnce({
      status: 302,
      ok: false,
      headers: {
        get: (name) =>
          name.toLowerCase() === "location"
            ? "https://internal.example/api/channels/alice/meta"
            : null,
      },
    });
    globalThis.fetch = fetchSpy;

    const result = await resolveSongbirdSource(
      "https://public.example/invite/alice",
      "alice",
    );

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/private|internal/i);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][1].redirect).toBe("manual");
  });

  test("still rejects a literal loopback hostname without DNS", async () => {
    const lookupSpy = vi.spyOn(dns.promises, "lookup");
    const result = await resolveSongbirdSource(
      "http://127.0.0.1:5174/invite/alice",
      "alice",
    );
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/private|internal/i);
    expect(lookupSpy).not.toHaveBeenCalled();
  });

  test("rejects a canonicalized IPv4-mapped loopback URL", async () => {
    vi.spyOn(dns.promises, "lookup").mockResolvedValue([
      { address: "::ffff:7f00:1", family: 6 },
    ]);
    const fetchSpy = vi
      .fn()
      .mockResolvedValue(jsonResponse({ username: "alice" }));
    globalThis.fetch = fetchSpy;

    const result = await resolveSongbirdSource(
      "http://[::ffff:127.0.0.1]/invite/alice",
      "alice",
    );
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/private|internal/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("rejects a canonicalized IPv4-mapped metadata address", async () => {
    vi.spyOn(dns.promises, "lookup").mockResolvedValue([
      { address: "::ffff:a9fe:a9fe", family: 6 },
    ]);
    const fetchSpy = vi
      .fn()
      .mockResolvedValue(jsonResponse({ username: "alice" }));
    globalThis.fetch = fetchSpy;

    const result = await resolveSongbirdSource(
      "https://evil.example/invite/alice",
      "alice",
    );
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/private|internal/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("rejects a NAT64-mapped private address", async () => {
    vi.spyOn(dns.promises, "lookup").mockResolvedValue([
      { address: "64:ff9b::7f00:1", family: 6 },
    ]);
    const fetchSpy = vi
      .fn()
      .mockResolvedValue(jsonResponse({ username: "alice" }));
    globalThis.fetch = fetchSpy;

    const result = await resolveSongbirdSource(
      "https://evil.example/invite/alice",
      "alice",
    );
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/private|internal/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("allows a public hostname that resolves to a public address", async () => {
    vi.spyOn(dns.promises, "lookup").mockResolvedValue([
      { address: "93.184.216.34", family: 4 },
    ]);
    const fetchSpy = vi
      .fn()
      .mockResolvedValue(jsonResponse({ username: "alice" }));
    globalThis.fetch = fetchSpy;

    const result = await resolveSongbirdSource(
      "https://public.example/invite/alice",
      "alice",
    );

    expect(result.ok).toBe(true);
    expect(result.sourceUsername).toBe("alice");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
