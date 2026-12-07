/**
 * Secret chat key storage tests — IndexedDB persistence of non-extractable
 * CryptoKey records. Lives in the browser project because only real browsers
 * provide IndexedDB + structured-clone support for CryptoKey objects.
 */
import { afterEach, describe, expect, test } from "vitest";
import {
  computeKeyPicture,
  decryptSecretMessage,
  deriveSecretChatKey,
  encryptSecretMessage,
  generateSecretChatKeyPair,
} from "../../../src/crypto/secretChat.js";
import {
  deleteSecretChatKeys,
  listSecretChatKeyIds,
  loadSecretChatKeys,
  saveSecretChatKeys,
} from "../../../src/utils/secretChatKeys.js";

const CHAT_ID = "secret-chat-storage-test";

afterEach(async () => {
  await deleteSecretChatKeys(CHAT_ID);
});

describe("secretChatKeys storage", () => {
  test("round-trips a record with real CryptoKeys and still decrypts", async () => {
    const { publicKeyBase64, privateKey } = await generateSecretChatKeyPair();
    const epochKey = await deriveSecretChatKey(privateKey, publicKeyBase64, 0);
    const envelope = await encryptSecretMessage(epochKey, "round trip", 0);

    const record = {
      privateKey,
      peerPublicKeyBase64: publicKeyBase64,
      keyPicture: await computeKeyPicture(publicKeyBase64, publicKeyBase64),
      epoch: 0,
      epochKeys: { 0: epochKey },
    };
    await saveSecretChatKeys(CHAT_ID, record);

    expect(await listSecretChatKeyIds()).toContain(CHAT_ID);

    const loaded = await loadSecretChatKeys(CHAT_ID);
    expect(loaded).not.toBeNull();
    expect(loaded.peerPublicKeyBase64).toBe(publicKeyBase64);
    expect(loaded.keyPicture).toBe(record.keyPicture);
    expect(loaded.epoch).toBe(0);
    expect(loaded.privateKey instanceof CryptoKey).toBe(true);
    expect(loaded.epochKeys["0"] instanceof CryptoKey).toBe(true);

    // The stored private key still derives a working epoch key...
    const reloadedEpochKey = await deriveSecretChatKey(
      loaded.privateKey,
      loaded.peerPublicKeyBase64,
      0,
    );
    const { plaintext } = await decryptSecretMessage(reloadedEpochKey, envelope);
    expect(plaintext).toBe("round trip");

    // ...and the stored epoch key itself still decrypts.
    const storedEpochKey = loaded.epochKeys["0"];
    const secondEnvelope = await encryptSecretMessage(storedEpochKey, "stored key", 1);
    const decrypted = await decryptSecretMessage(storedEpochKey, secondEnvelope);
    expect(decrypted.plaintext).toBe("stored key");
    expect(decrypted.sequenceNumber).toBe(1);
  });

  test("deleteSecretChatKeys removes the record", async () => {
    const { publicKeyBase64, privateKey } = await generateSecretChatKeyPair();
    await saveSecretChatKeys(CHAT_ID, {
      privateKey,
      peerPublicKeyBase64: publicKeyBase64,
      keyPicture: "pic",
      epoch: 0,
      epochKeys: {},
    });
    expect(await loadSecretChatKeys(CHAT_ID)).not.toBeNull();

    await deleteSecretChatKeys(CHAT_ID);

    expect(await loadSecretChatKeys(CHAT_ID)).toBeNull();
    expect(await listSecretChatKeyIds()).not.toContain(CHAT_ID);
  });
});
