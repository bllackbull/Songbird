import { describe, test, expect } from "vitest";
import {
  generateCallKeyPair,
  commitmentForPublicKey,
  deriveCallKey,
  fingerprintForPublicKeys,
  encryptCallSignal,
  decryptCallSignal,
  emojisForFingerprint,
  CALL_FINGERPRINT_EMOJIS,
} from "../../src/crypto/callE2ee.js";

describe("call E2EE handshake primitives", () => {
  test("both sides derive the same key and round-trip an encrypted SDP signal", async () => {
    const caller = await generateCallKeyPair();
    const callee = await generateCallKeyPair();
    const callerKey = await deriveCallKey(
      caller.privateKey,
      callee.publicKeyBase64,
    );
    const calleeKey = await deriveCallKey(
      callee.privateKey,
      caller.publicKeyBase64,
    );

    const envelope = await encryptCallSignal(callerKey, 0, {
      sdp: { type: "offer", sdp: "v=0 secret-sdp" },
    });
    expect(envelope).not.toContain("secret-sdp");

    const { payload, seq } = await decryptCallSignal(calleeKey, envelope);
    expect(payload.sdp.sdp).toBe("v=0 secret-sdp");
    expect(seq).toBe(0);
  });

  test("commitment binds the caller public key, fingerprint matches on both sides", async () => {
    const caller = await generateCallKeyPair();
    const callee = await generateCallKeyPair();
    const other = await generateCallKeyPair();

    const commitment = await commitmentForPublicKey(caller.publicKeyBase64);
    expect(await commitmentForPublicKey(caller.publicKeyBase64)).toBe(
      commitment,
    );
    expect(await commitmentForPublicKey(other.publicKeyBase64)).not.toBe(
      commitment,
    );

    expect(
      await fingerprintForPublicKeys(
        caller.publicKeyBase64,
        callee.publicKeyBase64,
      ),
    ).toBe(
      await fingerprintForPublicKeys(
        callee.publicKeyBase64,
        caller.publicKeyBase64,
      ),
    );
  });

  test("fingerprint maps deterministically to 4 distinct-table emojis", () => {
    expect(new Set(CALL_FINGERPRINT_EMOJIS).size).toBe(CALL_FINGERPRINT_EMOJIS.length);
    expect(CALL_FINGERPRINT_EMOJIS.length).toBeGreaterThanOrEqual(64);

    const hex = "0123456789abcdef0123456789abcdef";
    const emojis = emojisForFingerprint(hex);
    expect(emojis).toHaveLength(4);
    for (const e of emojis) expect(CALL_FINGERPRINT_EMOJIS).toContain(e);
    expect(emojisForFingerprint(hex)).toEqual(emojis);
    expect(emojisForFingerprint("fedcba9876543210fedcba9876543210")).not.toEqual(emojis);
    expect(emojisForFingerprint("")).toEqual([]);
    expect(emojisForFingerprint(null)).toEqual([]);
  });

  test("tampered signaling envelope fails to decrypt", async () => {
    const caller = await generateCallKeyPair();
    const callee = await generateCallKeyPair();
    const key = await deriveCallKey(caller.privateKey, callee.publicKeyBase64);
    const envelope = await encryptCallSignal(key, 3, {
      candidate: { candidate: "x" },
    });
    const tampered =
      envelope.slice(0, -2) + (envelope.endsWith("AA") ? "BB" : "AA");
    await expect(decryptCallSignal(key, tampered)).rejects.toThrow();
  });
});
