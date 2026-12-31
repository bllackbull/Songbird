import { describe, test, expect, vi } from "vitest";
import {
  startSecretChat,
  acceptSecretChatHandshake,
} from "../../src/utils/secretChatHandshake.js";

const CHAT_ID = "chat-123";
const PUBLIC_KEY = "spki-base64-public-key";
const INITIATOR_PUBLIC_KEY = "initiator-spki-base64";
const KEY_PICTURE = "a".repeat(32);

function makeDeps(overrides = {}) {
  return {
    generateSecretChatKeyPair: vi.fn(async () => ({
      publicKeyBase64: PUBLIC_KEY,
      privateKey: { marker: "private-key" },
    })),
    createSecretChat: vi.fn(async () => ({
      ok: true,
      json: async () => ({ id: CHAT_ID, state: "pending" }),
    })),
    acceptSecretChat: vi.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true, initiatorPublicKey: INITIATOR_PUBLIC_KEY }),
    })),
    saveSecretChatKeys: vi.fn(async () => true),
    loadSecretChatKeys: vi.fn(async () => null),
    deriveSecretChatKey: vi.fn(async () => ({ marker: "aes-key" })),
    computeKeyPicture: vi.fn(async () => KEY_PICTURE),
    ...overrides,
  };
}

describe("secret chat handshake", () => {
  test("startSecretChat calls the API with a non-empty initiatorPublicKey and saves a pending record", async () => {
    const deps = makeDeps();

    const result = await startSecretChat("bob", deps);

    expect(result).toEqual({ chatId: CHAT_ID, publicKeyBase64: PUBLIC_KEY });
    expect(deps.createSecretChat).toHaveBeenCalledWith({
      to: "bob",
      initiatorPublicKey: PUBLIC_KEY,
    });
    expect(deps.saveSecretChatKeys).toHaveBeenCalledWith(CHAT_ID, {
      privateKey: { marker: "private-key" },
      peerPublicKeyBase64: null,
      keyPicture: null,
      epoch: 0,
      epochKeys: {},
    });
  });

  test("acceptSecretChatHandshake calls the API with a non-empty responderPublicKey and saves a non-null keyPicture", async () => {
    const deps = makeDeps();

    const result = await acceptSecretChatHandshake(CHAT_ID, deps);

    expect(result).toEqual({ keyPicture: KEY_PICTURE });
    expect(deps.acceptSecretChat).toHaveBeenCalledWith({
      chatId: CHAT_ID,
      responderPublicKey: PUBLIC_KEY,
    });
    expect(deps.deriveSecretChatKey).toHaveBeenCalledWith(
      { marker: "private-key" },
      INITIATOR_PUBLIC_KEY,
      0,
    );
    expect(deps.computeKeyPicture).toHaveBeenCalledWith(
      INITIATOR_PUBLIC_KEY,
      PUBLIC_KEY,
    );
    expect(deps.saveSecretChatKeys).toHaveBeenCalledWith(CHAT_ID, {
      privateKey: { marker: "private-key" },
      peerPublicKeyBase64: INITIATOR_PUBLIC_KEY,
      keyPicture: KEY_PICTURE,
      epoch: 0,
      epochKeys: { 0: { marker: "aes-key" } },
    });
  });

  test("acceptSecretChatHandshake throws when the accept response lacks the initiator public key", async () => {
    const deps = makeDeps({
      acceptSecretChat: vi.fn(async () => ({
        ok: true,
        json: async () => ({ ok: true }),
      })),
    });

    await expect(acceptSecretChatHandshake(CHAT_ID, deps)).rejects.toThrow(
      /initiator public key/i,
    );
    expect(deps.saveSecretChatKeys).not.toHaveBeenCalled();
  });

  test("startSecretChat throws when key persistence fails instead of leaving a pending chat", async () => {
    const deps = makeDeps({ saveSecretChatKeys: vi.fn(async () => false) });

    await expect(startSecretChat("bob", deps)).rejects.toThrow(/save secret chat keys/i);
  });

  test("acceptSecretChatHandshake throws when key persistence fails", async () => {
    const deps = makeDeps({ saveSecretChatKeys: vi.fn(async () => false) });

    await expect(acceptSecretChatHandshake(CHAT_ID, deps)).rejects.toThrow(
      /save secret chat keys/i,
    );
  });

  test("neither stub receives a privateKey or derived AES key", async () => {
    const deps = makeDeps();

    await startSecretChat("bob", deps);
    await acceptSecretChatHandshake(CHAT_ID, deps);

    // The API stubs only ever see public keys / ids — never key material.
    expect(JSON.stringify(deps.createSecretChat.mock.calls)).not.toContain("marker");
    expect(JSON.stringify(deps.acceptSecretChat.mock.calls)).not.toContain("marker");
    expect(JSON.stringify(deps.createSecretChat.mock.calls)).not.toContain("aes-key");
    expect(JSON.stringify(deps.acceptSecretChat.mock.calls)).not.toContain("aes-key");
  });
});
