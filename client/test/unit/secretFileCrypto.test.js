import { describe, test, expect } from "vitest";
import {
  encryptSecretFile,
  decryptSecretFile,
  SECRET_FILE_CHUNK_SIZE,
  SECRET_FILE_CHUNK_OVERHEAD,
} from "../../src/crypto/secretChat.js";

const CHUNK_SIZE = 4;
const FRAME_SIZE = CHUNK_SIZE + SECRET_FILE_CHUNK_OVERHEAD;

async function roundTrip(bytes, mimeType) {
  const blob = new Blob([bytes], mimeType ? { type: mimeType } : {});
  const encrypted = await encryptSecretFile(blob, { chunkSize: CHUNK_SIZE });
  const decrypted = await decryptSecretFile(encrypted.ciphertext, {
    keyB64: encrypted.keyB64,
    fileNonceB64: encrypted.fileNonceB64,
    chunkSize: encrypted.chunkSize,
    ...(mimeType ? { mimeType } : {}),
  });
  return { encrypted, decrypted };
}

describe("secret file crypto", () => {
  test("exports pinned constants", () => {
    expect(SECRET_FILE_CHUNK_SIZE).toBe(1048576);
    expect(SECRET_FILE_CHUNK_OVERHEAD).toBe(28);
  });

  test.each([
    ["empty", new Uint8Array(0)],
    ["3-byte", new Uint8Array([1, 2, 3])],
    ["exactly chunkSize", new Uint8Array([1, 2, 3, 4])],
    ["9-byte (multi-chunk)", new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9])],
  ])("round-trips %s input byte-identically", async (_label, bytes) => {
    const { encrypted, decrypted } = await roundTrip(bytes, "image/png");

    expect(encrypted.chunkSize).toBe(CHUNK_SIZE);
    expect(encrypted.ciphertext.type).toBe("application/octet-stream");
    expect(new Uint8Array(await decrypted.arrayBuffer())).toEqual(bytes);
    expect(decrypted.type).toBe("image/png");
  });

  test("decrypts an ArrayBuffer ciphertext and defaults mime type", async () => {
    const { encrypted } = await roundTrip(new Uint8Array([9, 8, 7]), undefined);
    const buffer = await encrypted.ciphertext.arrayBuffer();
    const decrypted = await decryptSecretFile(buffer, {
      keyB64: encrypted.keyB64,
      fileNonceB64: encrypted.fileNonceB64,
      chunkSize: encrypted.chunkSize,
    });
    expect(new Uint8Array(await decrypted.arrayBuffer())).toEqual(new Uint8Array([9, 8, 7]));
    expect(decrypted.type).toBe("application/octet-stream");
  });

  test("flipping one ciphertext byte rejects", async () => {
    const { encrypted } = await roundTrip(new Uint8Array([1, 2, 3, 4, 5]), "text/plain");
    const bytes = new Uint8Array(await encrypted.ciphertext.arrayBuffer());
    bytes[12] ^= 0x01; // first ciphertext byte after IV

    await expect(
      decryptSecretFile(new Blob([bytes]), {
        keyB64: encrypted.keyB64,
        fileNonceB64: encrypted.fileNonceB64,
        chunkSize: encrypted.chunkSize,
      }),
    ).rejects.toThrow();
  });

  test("swapping chunk 0 and chunk 1 ciphertext segments rejects (AAD index binding)", async () => {
    const { encrypted } = await roundTrip(
      new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]),
      "text/plain",
    );
    const bytes = new Uint8Array(await encrypted.ciphertext.arrayBuffer());
    const chunk0 = bytes.slice(0, FRAME_SIZE);
    const chunk1 = bytes.slice(FRAME_SIZE, FRAME_SIZE * 2);
    const swapped = new Uint8Array(bytes);
    swapped.set(chunk1, 0);
    swapped.set(chunk0, FRAME_SIZE);

    await expect(
      decryptSecretFile(new Blob([swapped]), {
        keyB64: encrypted.keyB64,
        fileNonceB64: encrypted.fileNonceB64,
        chunkSize: encrypted.chunkSize,
      }),
    ).rejects.toThrow();
  });

  test("decrypting with a different keyB64 rejects", async () => {
    const { encrypted } = await roundTrip(new Uint8Array([1, 2, 3]), "text/plain");
    const other = await encryptSecretFile(new Blob(["other"]), { chunkSize: CHUNK_SIZE });

    await expect(
      decryptSecretFile(encrypted.ciphertext, {
        keyB64: other.keyB64,
        fileNonceB64: encrypted.fileNonceB64,
        chunkSize: encrypted.chunkSize,
      }),
    ).rejects.toThrow();
  });

  test("two encryptions of the same plaintext produce different key/nonce/ciphertext", async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3, 4, 5])]);
    const first = await encryptSecretFile(blob, { chunkSize: CHUNK_SIZE });
    const second = await encryptSecretFile(blob, { chunkSize: CHUNK_SIZE });

    expect(first.keyB64).not.toBe(second.keyB64);
    expect(first.fileNonceB64).not.toBe(second.fileNonceB64);
    expect(new Uint8Array(await first.ciphertext.arrayBuffer())).not.toEqual(
      new Uint8Array(await second.ciphertext.arrayBuffer()),
    );
  });
});
