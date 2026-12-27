import { describe, test, expect, vi, afterEach } from "vitest";
import {
  createRemoteChannelManager,
  decodeWebProxySecret,
  deriveWebProxyBridgeCapability,
  encodeWebProxyFrame,
  getTelegramClientConnectionOptions,
  parseTelegramProxy,
  parseWebProxyFrames,
} from "../../lib/remoteChannels.js";

const WEB_SECRET_HEX = "000102030405060708090a0b0c0d0e0f";
const WEB_SECRET_BASE64URL = "AAECAwQFBgcICQoLDA0ODw";

describe("remote channel async database dependencies", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("awaits Promise-returning metadata error writes before rejecting sync", async () => {
    const events = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("remote unavailable");
      }),
    );

    const manager = createRemoteChannelManager({
      config: { enabled: true, fileUploadEnabled: false },
      getRemoteChannelSourceById: async () => ({
        id: 5,
        provider: "songbird",
        enabled: 1,
        source_url: "https://remote.example",
        source_username: "remote",
      }),
      updateRemoteChannelSourceError: async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        events.push("source-error");
      },
    });

    await expect(manager.syncSourceMetadata(5)).rejects.toThrow(
      "Songbird metadata sync failed",
    );
    expect(events).toEqual(["source-error"]);
  });
});

describe("Telegram WEB proxy", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("derives bridge capabilities matching the normative vectors", () => {
    const secret = Buffer.from(WEB_SECRET_HEX, "hex");
    const padded = Buffer.concat([Buffer.from([0xdd]), secret]);
    expect(deriveWebProxyBridgeCapability("proxy.example.com", "", secret)).toBe(
      "MHLEY5PmW1GWqJkSrlmJpvJUiLhBH_QKy6yKg8a0JPk",
    );
    expect(deriveWebProxyBridgeCapability("proxy.example.com", "", padded)).toBe(
      "IpJrt3e7sKtzPyoXy6w-Zj6GGEvsvclN66JzQEfPYLA",
    );
    expect(
      deriveWebProxyBridgeCapability("proxy.example.com", "dobry-cola-super-app", secret),
    ).toBe("hHz99Xs93EN1j91G9gpNepXwGNNt5YdAFkEVk_LlqdQ");
    expect(
      deriveWebProxyBridgeCapability("proxy.example.com", "dobry-cola-super-app", padded),
    ).toBe("TGUkZaevsavLbHvlNWipnRoYxgzZ51ioWvbxgGT3wHo");
  });

  test("decodes hex and base64url secrets and rejects ee secrets", () => {
    expect(decodeWebProxySecret(WEB_SECRET_HEX).bytes.toString("hex")).toBe(WEB_SECRET_HEX);
    expect(decodeWebProxySecret(WEB_SECRET_BASE64URL).bytes.toString("hex")).toBe(WEB_SECRET_HEX);
    expect(decodeWebProxySecret(Buffer.alloc(32, 0xee).toString("hex")).ee).toBe(true);
    expect(parseTelegramProxy(`webproxy://${"ee".repeat(32)}@proxy.example.com`)).toBeUndefined();
    expect(decodeWebProxySecret("not-a-secret")).toBeNull();
  });

  test("parses webproxy:// URLs, tg:// links, and rejects bad hosts", () => {
    const parsed = parseTelegramProxy(
      `webproxy://${WEB_SECRET_HEX}@proxy.example.com/dobry-cola-super-app`,
    );
    expect(parsed).toMatchObject({
      webProxy: true,
      MTProxy: true,
      ip: "proxy.example.com",
      port: 443,
      host: "proxy.example.com",
      basePath: "dobry-cola-super-app",
      secret: WEB_SECRET_HEX,
    });

    const marked = Buffer.concat([
      Buffer.from([0x70]),
      Buffer.from(WEB_SECRET_HEX, "hex"),
    ]).toString("base64url");
    const link = parseTelegramProxy(
      `tg://webproxy?server=${encodeURIComponent("proxy.example.com/dobry-cola-super-app")}&secret=${marked}`,
    );
    expect(link).toMatchObject({ host: "proxy.example.com", basePath: "dobry-cola-super-app", secret: WEB_SECRET_HEX });

    expect(parseTelegramProxy(`webproxy://${WEB_SECRET_HEX}@localhost`)).toBeUndefined();
    expect(parseTelegramProxy(`webproxy://${WEB_SECRET_HEX}@127.0.0.1`)).toBeUndefined();
    expect(parseTelegramProxy(`webproxy://${WEB_SECRET_HEX}@proxy.example.com:8443`)).toBeUndefined();
  });

  test("round-trips shared frames and rejects truncated batches", () => {
    const batch = Buffer.concat([
      encodeWebProxyFrame(0x01, 7),
      encodeWebProxyFrame(0x02, 7, Buffer.from("hello")),
      encodeWebProxyFrame(0x04, 7, Buffer.from([0, 0, 0, 9])),
    ]);
    const frames = parseWebProxyFrames(batch);
    expect(frames.map((f) => [f.type, f.streamId])).toEqual([
      [0x01, 7],
      [0x02, 7],
      [0x04, 7],
    ]);
    expect(frames[1].payload.toString()).toBe("hello");
    expect(() => parseWebProxyFrames(batch.subarray(0, batch.length - 2))).toThrow();
    expect(() => parseWebProxyFrames(Buffer.alloc(0))).toThrow();
  });

  test("carries MTProto bytes over the https relay carrier", async () => {
    const upFrames = [];
    let downPolls = 0;
    const headersOf = (entries) => ({
      get: (name) => entries[Object.keys(entries).find((key) => key.toLowerCase() === name.toLowerCase())] ?? null,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, options = {}) => {
        const path = String(url);
        if (path.endsWith("api/v1/session") && options.method === "POST") {
          expect(options.headers.Authorization).toMatch(/^Bearer [A-Za-z0-9_-]{43}$/);
          const hello = parseWebProxyFrames(Buffer.from(options.body));
          expect(hello).toEqual([{ type: 0x10, streamId: 0, payload: Buffer.from([1]) }]);
          return {
            status: 200,
            headers: headersOf({
              "X-Session-Token": "test-session-token",
              "X-Carrier-Mode": "https",
              "X-Down-Cursor": "0",
            }),
            arrayBuffer: async () => encodeWebProxyFrame(0x11, 0),
          };
        }
        if (path.endsWith("api/v1/session") && options.method === "DELETE") {
          return { status: 204, headers: headersOf({}), arrayBuffer: async () => new ArrayBuffer(0) };
        }
        if (path.endsWith("api/v1/up")) {
          upFrames.push(...parseWebProxyFrames(Buffer.from(options.body)));
          return {
            status: 204,
            headers: headersOf({ "X-Up-Ack": options.headers["X-Up-Seq"] }),
            arrayBuffer: async () => new ArrayBuffer(0),
          };
        }
        if (path.endsWith("api/v1/down")) {
          downPolls += 1;
          if (downPolls === 1) {
            const body = Buffer.concat([
              encodeWebProxyFrame(0x02, 1, Buffer.from("pong-data")),
              encodeWebProxyFrame(0x05, 0, Buffer.from("hi")),
            ]);
            return {
              status: 200,
              headers: headersOf({ "X-Down-Cursor": "1" }),
              arrayBuffer: async () => body,
            };
          }
          return new Promise((_, reject) => {
            options.signal?.addEventListener("abort", () =>
              reject(new Error("aborted")),
            );
          });
        }
        throw new Error(`unexpected fetch ${path}`);
      }),
    );

    const { proxy, networkSocket } = getTelegramClientConnectionOptions(
      `webproxy://${WEB_SECRET_HEX}@proxy.example.com`,
    );
    expect(networkSocket).toBeDefined();
    const socket = new networkSocket(proxy);
    await socket.connect(443, "proxy.example.com");
    socket.write(Buffer.from("hello"));
    await expect(socket.readExactly(9)).resolves.toEqual(Buffer.from("pong-data"));
    await vi.waitFor(() => {
      expect(upFrames.some((f) => f.type === 0x06 && f.payload.toString() === "hi")).toBe(true);
    });
    expect(upFrames.some((f) => f.type === 0x01 && f.streamId === 1)).toBe(true);
    expect(upFrames.some((f) => f.type === 0x02 && f.payload.toString() === "hello")).toBe(true);

    await socket.close();
    await socket.transport.close();
  });
});
