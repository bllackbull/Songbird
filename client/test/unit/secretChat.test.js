import { describe, test, expect } from "vitest";
import {
  generateSecretChatKeyPair,
  deriveSecretChatKey,
  encryptSecretMessage,
  decryptSecretMessage,
  computeKeyPicture,
} from "../../src/crypto/secretChat.js";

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
    const alice = await generateSecretChatKeyPair();
    const bob = await generateSecretChatKeyPair();
    const key = await deriveSecretChatKey(alice.privateKey, bob.publicKeyBase64);

    const envelope = await encryptSecretMessage(key, "tamper me", 1);
    const [prefix, payload] = envelope.split(":");
    const raw = JSON.parse(atob(payload));
    const bytes = Uint8Array.from(atob(raw.ct), (c) => c.charCodeAt(0));
    bytes[0] ^= 0x01;
    raw.ct = btoa(String.fromCharCode(...bytes));

    await expect(decryptSecretMessage(key, `${prefix}:${btoa(JSON.stringify(raw))}`)).rejects.toThrow();
  });

  test("decryptSecretMessage throws on an unknown envelope version", async () => {
    const alice = await generateSecretChatKeyPair();
    const bob = await generateSecretChatKeyPair();
    const key = await deriveSecretChatKey(alice.privateKey, bob.publicKeyBase64);

    const envelope = await encryptSecretMessage(key, "versioned", 5);
    const payload = JSON.parse(atob(envelope.split(":")[1]));
    payload.v = 99;

    await expect(decryptSecretMessage(key, `sb-sec-v1:${btoa(JSON.stringify(payload))}`)).rejects.toThrow();
  });

  test("decryptSecretMessage returns the original sequenceNumber", async () => {
    const alice = await generateSecretChatKeyPair();
    const bob = await generateSecretChatKeyPair();
    const key = await deriveSecretChatKey(alice.privateKey, bob.publicKeyBase64);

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
