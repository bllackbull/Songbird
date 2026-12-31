import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { describe, test, expect } from "vitest";

// server/index.js boots WASM/disk state on import, so this guard asserts the
// source of the backfill batch directly instead of importing the module.
const serverDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const indexSource = readFileSync(path.join(serverDir, "index.js"), "utf8");

describe("backfillStorageEncryption secret chat exclusion", () => {
  test("filters secret_dm chats out of the plaintext backfill batch", () => {
    const start = indexSource.indexOf("async function encryptMessageBatch");
    const end = indexSource.indexOf("if (!batch.length) return 0;", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);

    const batchQuery = indexSource.slice(start, end);
    expect(batchQuery).toMatch(
      /join\(\s*["']chats as c["'],\s*["']c\.id["'],\s*["']chat_messages\.chat_id["']\s*\)/,
    );
    expect(batchQuery).toMatch(
      /whereNot\(\s*["']c\.type["'],\s*SECRET_CHAT_TYPE\s*\)/,
    );
  });
});
