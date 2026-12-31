import { describe, test, expect, vi, afterEach } from "vitest";
import { RemoteStorageProvider } from "../../lib/storage/RemoteStorageProvider.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

function makeProvider(config) {
  return new RemoteStorageProvider({
    bucket: "songbird",
    s3Client: { send: async () => ({}) },
    ...config,
  });
}

describe("RemoteStorageProvider explicit proxy config", () => {
  test("explicit proxyUrl: null means no proxy even when HTTPS_PROXY env is set", () => {
    vi.stubEnv("HTTPS_PROXY", "http://env-proxy.example.com:8080");
    const provider = makeProvider({ proxyUrl: null });
    expect(provider.proxyAgent).toBeNull();
  });

  test("explicit proxyUrl is used", () => {
    const provider = makeProvider({
      proxyUrl: "http://explicit-proxy.example.com:8080",
    });
    expect(provider.proxyAgent).not.toBeNull();
  });

  test("legacy env fallback still applies when proxyUrl is not passed", () => {
    vi.stubEnv("HTTPS_PROXY", "http://env-proxy.example.com:8080");
    const provider = makeProvider({});
    expect(provider.proxyAgent).not.toBeNull();
  });
});
