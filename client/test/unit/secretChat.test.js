import { describe, test, expect } from "vitest";
import {
  generateSecretChatKeyPair,
  deriveSecretChatKey,
  encryptSecretMessage,
  decryptSecretMessage,
  computeKeyPicture,
} from "../../src/crypto/secretChat.js";

// Envelope payload layout (see src/crypto/secretChat.js):
//   1-byte version ‖ 8-byte big-endian seq ‖ 12-byte IV ‖ ciphertext+tag
const HEADER_BYTES = 21;

function decodePayload(envelope) {
  const [prefix, payload] = envelope.split(":");
  expect(prefix).toBe("sb-sec-v1");
  return Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
}

function encodePayload(bytes) {
  return `sb-sec-v1:${btoa(String.fromCharCode(...bytes))}`;
}

async function makeKey() {
  const alice = await generateSecretChatKeyPair();
  const bob = await generateSecretChatKeyPair();
  return deriveSecretChatKey(alice.privateKey, bob.publicKeyBase64);
}

describe("secretChat crypto", () => {
  test("two key pairs derive the same AES key (encrypt with one, decrypt with the other)", async () => {
    const alice = await generateSecretChatKeyPair();
    const bob = await generateSecretChatKeyPair();

    const keyAB = await deriveSecretChatKey(alice.privateKey, bob.publicKeyBase64);
    const keyBA = await deriveSecretChatKey(bob.privateKey, alice.publicKeyBase64);

    const envelope = await encryptSecretMessage(keyAB, "hello bob", 7);
    const { plaintext, sequenceNumber } = await decryptSecretMessage(keyBA, envelope);

    expect(plaintext).toBe("hello bob");
    expect(sequenceNumber).toBe(7);
  });

  test("decryptSecretMessage throws after one ciphertext byte is altered", async () => {
    const key = await makeKey();

    const envelope = await encryptSecretMessage(key, "tamper me", 1);
    const bytes = decodePayload(envelope);
    bytes[HEADER_BYTES] ^= 0x01; // first ciphertext byte

    await expect(decryptSecretMessage(key, encodePayload(bytes))).rejects.toThrow();
  });

  test("decryptSecretMessage throws when the sequence number is altered", async () => {
    const key = await makeKey();

    const envelope = await encryptSecretMessage(key, "seq tamper", 1);
    const bytes = decodePayload(envelope);
    bytes[5] ^= 0x01; // inside the 8-byte big-endian seq field

    await expect(decryptSecretMessage(key, encodePayload(bytes))).rejects.toThrow();
  });

  test("decryptSecretMessage throws on an unknown envelope version", async () => {
    const key = await makeKey();

    const envelope = await encryptSecretMessage(key, "versioned", 5);
    const bytes = decodePayload(envelope);
    bytes[0] = 99;

    await expect(decryptSecretMessage(key, encodePayload(bytes))).rejects.toThrow();
  });

  test("decryptSecretMessage throws on a malformed envelope", async () => {
    const key = await makeKey();
    await expect(decryptSecretMessage(key, "garbage")).rejects.toThrow();
    await expect(decryptSecretMessage(key, "sb-sec-v1:!!!not base64!!!")).rejects.toThrow();
    await expect(decryptSecretMessage(key, "sb-sec-v1:AAAA")).rejects.toThrow(); // too short
  });

  test("decryptSecretMessage returns the original sequenceNumber", async () => {
    const key = await makeKey();

    const envelope = await encryptSecretMessage(key, "seq test", 42);
    const { plaintext, sequenceNumber } = await decryptSecretMessage(key, envelope);

    expect(plaintext).toBe("seq test");
    expect(sequenceNumber).toBe(42);
  });

  test("computeKeyPicture(a, b) equals computeKeyPicture(a, b) and differs when either key changes", async () => {
    const alice = await generateSecretChatKeyPair();
    const bob = await generateSecretChatKeyPair();
    const carol = await generateSecretChatKeyPair();

    const pictureAB = await computeKeyPicture(alice.publicKeyBase64, bob.publicKeyBase64);
    const pictureABAgain = await computeKeyPicture(alice.publicKeyBase64, bob.publicKeyBase64);

    expect(pictureAB).toBe(pictureABAgain);
    expect(pictureAB).toMatch(/^[0-9a-f]{32}$/);
    expect(await computeKeyPicture(bob.publicKeyBase64, alice.publicKeyBase64)).toBe(pictureAB);
    expect(await computeKeyPicture(alice.publicKeyBase64, carol.publicKeyBase64)).not.toBe(pictureAB);
    expect(await computeKeyPicture(carol.publicKeyBase64, bob.publicKeyBase64)).not.toBe(pictureAB);
  });

  test("private key and derived AES key are non-extractable", async () => {
    const alice = await generateSecretChatKeyPair();
    const bob = await generateSecretChatKeyPair();
    expect(alice.privateKey.extractable).toBe(false);

    const aesKey = await deriveSecretChatKey(alice.privateKey, bob.publicKeyBase64);
    expect(aesKey.extractable).toBe(false);
  });

  test("deriveSecretChatKey with epoch = 1 does not decrypt an epoch = 0 message", async () => {
    const alice = await generateSecretChatKeyPair();
    const bob = await generateSecretChatKeyPair();

    const keyEpoch0 = await deriveSecretChatKey(alice.privateKey, bob.publicKeyBase64, 0);
    const keyEpoch1 = await deriveSecretChatKey(alice.privateKey, bob.publicKeyBase64, 1);

    const envelope = await encryptSecretMessage(keyEpoch0, "old epoch", 3);
    await expect(decryptSecretMessage(keyEpoch1, envelope)).rejects.toThrow();
  });
});
