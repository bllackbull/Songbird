// Per-call E2EE signaling handshake (Telegram-style commit-reveal):
// the caller commits to SHA256(its ephemeral public key) before the callee
// picks its ephemeral key, then reveals the public key with the first
// encrypted offer. Media itself stays DTLS-SRTP; authenticating the SDP
// fingerprint inside the encrypted offer is what binds the two together.
// Ephemeral private keys live only in memory for the call's duration.
import {
  generateSecretChatKeyPair,
  deriveSecretChatKey,
  encryptSecretMessage,
  decryptSecretMessage,
  computeKeyPicture,
} from "./secretChat.js";

export const generateCallKeyPair = () => generateSecretChatKeyPair();

export async function commitmentForPublicKey(publicKeyBase64) {
  const digest = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(String(publicKeyBase64 || "")),
    ),
  );
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

export const deriveCallKey = (privateKey, peerPublicKeyBase64) =>
  deriveSecretChatKey(privateKey, peerPublicKeyBase64, 0);

export const fingerprintForPublicKeys = (a, b) => computeKeyPicture(a, b);

export function encryptCallSignal(key, seq, payload) {
  return encryptSecretMessage(key, JSON.stringify(payload), seq);
}

export async function decryptCallSignal(key, envelope) {
  const { plaintext, sequenceNumber } = await decryptSecretMessage(
    key,
    envelope,
  );
  return { payload: JSON.parse(plaintext), seq: sequenceNumber };
}
