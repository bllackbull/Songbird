import { describe, test, expect, beforeEach, afterEach } from "vitest";
import { validateSetting, SETTING_DEFS } from "../../lib/appSettings.js";

let originalEnv;
beforeEach(() => {
  originalEnv = { ...process.env };
});
afterEach(() => {
  process.env = originalEnv;
});

describe("validateSetting — unknown key", () => {
  test("returns invalid for an unrecognised key", () => {
    const result = validateSetting("NO_SUCH_KEY", "true");
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/unknown setting/i);
  });
});

describe("validateSetting — bool settings", () => {
  const truthy = ["1", "true", "True", "TRUE", "yes", "Yes", "on", "On"];
  const falsy = ["0", "false", "False", "no", "No", "off", "Off"];

  for (const val of truthy) {
    test(`accepts truthy value "${val}" for SIGN_UP`, () => {
      const result = validateSetting("SIGN_UP", val);
      expect(result.valid).toBe(true);
      expect(result.value).toBe(val);
    });
  }

  for (const val of falsy) {
    test(`accepts falsy value "${val}" for SIGN_UP`, () => {
      const result = validateSetting("SIGN_UP", val);
      expect(result.valid).toBe(true);
    });
  }

  test("rejects a non-boolean value", () => {
    const result = validateSetting("SIGN_UP", "maybe");
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/boolean/i);
  });

  test("SECRET_CHAT defaults to true in the secret_chats group", () => {
    const def = SETTING_DEFS.find((d) => d.key === "SECRET_CHAT");
    expect(def).toBeTruthy();
    expect(def.defaultVal).toBe(true);
    expect(def.group).toBe("secret_chats");
    expect(validateSetting("SECRET_CHAT", "false").valid).toBe(true);
    expect(validateSetting("SECRET_CHAT", "maybe").valid).toBe(false);
  });
});

describe("validateSetting — int settings", () => {
  test("accepts a valid integer within range", () => {
    const result = validateSetting("FILE_UPLOAD_MAX_SIZE_MB", "50");
    expect(result.valid).toBe(true);
    expect(result.value).toBe("50");
  });

  test("rejects a non-numeric value", () => {
    const result = validateSetting("FILE_UPLOAD_MAX_SIZE_MB", "big");
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/integer/i);
  });

  test("rejects a value below min", () => {
    // FILE_UPLOAD_MAX_SIZE_MB min = 1
    const result = validateSetting("FILE_UPLOAD_MAX_SIZE_MB", "0");
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/minimum/i);
  });

  test("rejects a value above max", () => {
    // FILE_UPLOAD_MAX_SIZE_MB max = 2048
    const result = validateSetting("FILE_UPLOAD_MAX_SIZE_MB", "9999");
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/maximum/i);
  });

  test("accepts a value exactly at the min boundary", () => {
    const result = validateSetting("FILE_UPLOAD_MAX_SIZE_MB", "1");
    expect(result.valid).toBe(true);
  });

  test("accepts a value exactly at the max boundary", () => {
    const result = validateSetting("FILE_UPLOAD_MAX_SIZE_MB", "2048");
    expect(result.valid).toBe(true);
  });

  test("truncates float to integer", () => {
    const result = validateSetting("FILE_UPLOAD_MAX_SIZE_MB", "10.9");
    expect(result.valid).toBe(true);
    expect(result.value).toBe("10");
  });
});

describe("validateSetting — nullable int settings", () => {
  test("accepts 0 for a nullable int (disabled state)", () => {
    // MESSAGE_FILE_RETENTION is nullable
    const result = validateSetting("MESSAGE_FILE_RETENTION", "0");
    expect(result.valid).toBe(true);
    expect(result.value).toBe("0");
  });

  test("accepts a positive value for a nullable int", () => {
    const result = validateSetting("MESSAGE_FILE_RETENTION", "30");
    expect(result.valid).toBe(true);
  });
});

describe("validateSetting — string settings", () => {
  test("accepts any non-empty string", () => {
    const result = validateSetting(
      "PUSH_PROXY_URL",
      "http://proxy.example.com",
    );
    expect(result.valid).toBe(true);
    expect(result.value).toBe("http://proxy.example.com");
  });

  test("accepts empty string for a nullable string setting", () => {
    // PUSH_PROXY_URL is nullable
    const result = validateSetting("PUSH_PROXY_URL", "");
    expect(result.valid).toBe(true);
    expect(result.value).toBe("");
  });

  test("rejects a string longer than 2000 characters", () => {
    const result = validateSetting("PUSH_PROXY_URL", "x".repeat(2001));
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/too long/i);
  });

  test("accepts a string of exactly 2000 characters", () => {
    // Task 1 ruling: value must also be a syntactically valid proxy URL
    // (protocol validation), so pad a valid URL instead of bare "x"s.
    const result = validateSetting(
      "PUSH_PROXY_URL",
      "http://h/" + "x".repeat(1991),
    );
    expect(result.valid).toBe(true);
  });
});

describe("validateSetting — proxy URLs and modes", () => {
  test("global proxy accepts socks5", () => {
    const result = validateSetting("GLOBAL_PROXY_URL", "socks5://proxy.example.com:1080");
    expect(result.valid).toBe(true);
  });

  test("global proxy rejects mtproxy (Telegram-only format)", () => {
    const result = validateSetting("GLOBAL_PROXY_URL", "mtproxy://proxy.example.com:443");
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/invalid proxy url/i);
  });

  test("global proxy rejects a non-URL value", () => {
    const result = validateSetting("GLOBAL_PROXY_URL", "not a url");
    expect(result.valid).toBe(false);
  });

  test("telegram proxy still accepts mtproxy", () => {
    const result = validateSetting("REMOTE_CHANNEL_TELEGRAM_PROXY_URL", "mtproxy://proxy.example.com:443");
    expect(result.valid).toBe(true);
  });

  test("socks4 is rejected for global and fetch-client proxies, allowed for push", () => {
    // undici ProxyAgent (fetch dispatcher) supports socks5 only; socks4 would
    // silently fall back to direct egress.
    expect(validateSetting("GLOBAL_PROXY_URL", "socks4://proxy.example.com:1080").valid).toBe(false);
    expect(validateSetting("WORKER_PROXY_URL", "socks4://proxy.example.com:1080").valid).toBe(false);
    expect(validateSetting("TURN_PROXY_URL", "socks4://proxy.example.com:1080").valid).toBe(false);
    expect(validateSetting("REMOTE_CHANNEL_SONGBIRD_PROXY_URL", "socks4://proxy.example.com:1080").valid).toBe(false);
    expect(validateSetting("PUSH_PROXY_URL", "socks4://proxy.example.com:1080").valid).toBe(true);
    expect(validateSetting("STORAGE_PROXY_URL", "socks4://proxy.example.com:1080").valid).toBe(true);
    expect(validateSetting("DATABASE_PROXY_URL", "socks4://proxy.example.com:1080").valid).toBe(true);
  });

  test("every proxy URL setting has an environment variable", () => {
    for (const key of [
      "GLOBAL_PROXY_URL",
      "REMOTE_CHANNEL_TELEGRAM_PROXY_URL",
      "REMOTE_CHANNEL_SONGBIRD_PROXY_URL",
      "PUSH_PROXY_URL",
      "STORAGE_PROXY_URL",
      "WORKER_PROXY_URL",
      "TURN_PROXY_URL",
      "DATABASE_PROXY_URL",
    ]) {
      const def = SETTING_DEFS.find((d) => d.key === key);
      expect(def, key).toBeDefined();
      expect(def.envKey, key).toBeTruthy();
    }
  });

  test("GLOBAL_PROXY_ENABLED defaults to off", () => {
    const def = SETTING_DEFS.find((d) => d.key === "GLOBAL_PROXY_ENABLED");
    expect(def).toBeDefined();
    expect(def.defaultVal).toBe(false);
    // UI-only toggle: deliberately no environment variable.
    expect(def.envKey).toBeUndefined();
  });

  test("GLOBAL_PROXY_ENABLED is a bool setting", () => {
    expect(validateSetting("GLOBAL_PROXY_ENABLED", "true").valid).toBe(true);
    expect(validateSetting("GLOBAL_PROXY_ENABLED", "false").valid).toBe(true);
    expect(validateSetting("GLOBAL_PROXY_ENABLED", "bogus").valid).toBe(false);
  });

  test("per-service proxy modes no longer exist (implicit resolution)", () => {
    expect(validateSetting("WORKER_PROXY_MODE", "custom").valid).toBe(false);
    expect(validateSetting("PUSH_PROXY_MODE", "direct").valid).toBe(false);
  });
});
