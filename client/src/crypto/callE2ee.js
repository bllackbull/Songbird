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

// 128 visually distinct emojis; 4 picks ≈ 28 bits, enough given the
// commit-reveal handshake limits a MITM to one blind guess (see Telegram).
export const CALL_FINGERPRINT_EMOJIS = [
  "🐶", "🐱", "🐭", "🐹", "🐰", "🦊", "🐻", "🐼", "🐨", "🐯", "🦁", "🐮", "🐷", "🐸", "🐵", "🐔",
  "🐧", "🐦", "🦆", "🦅", "🦉", "🐺", "🐗", "🐴", "🦄", "🐝", "🦋", "🐌", "🐞", "🐢", "🐍", "🐙",
  "🍎", "🍐", "🍊", "🍋", "🍌", "🍉", "🍇", "🍓", "🫐", "🍒", "🍑", "🥭", "🍍", "🥥", "🥝", "🍅",
  "🍆", "🥑", "🥦", "🥕", "🌽", "🌶", "🍄", "🥜",
  "🚗", "🚲", "🚀", "⛵", "🏠", "🏰", "⛺", "🌋", "🗽", "🗼", "🎡", "🎢", "🎠", "⛲", "⏰", "⌛",
  "📱", "💻", "🖥", "📷", "🎥", "🔑", "💡", "📚",
  "⚽", "🏀", "🏈", "⚾", "🎾", "🏐", "🏉", "🎱", "🏓", "🏸", "🥊", "🥋", "⛳", "🏹", "🎣", "🥇",
  "🏆", "🎯", "🎨", "🎭", "🎪", "🎬", "🎤", "🎧",
  "☀️", "🌙", "⭐", "🌧", "🌩", "⛈", "❄️", "🔥", "💧", "🌊", "🌈", "☂️", "☃️", "⚡", "🍀", "🍁",
  "🍂", "🍃", "🌺", "🌸", "🌻", "🌹", "🌷", "🌼",
];

// Map the 32-hex-char fingerprint (4×32-bit chunks) to 4 table emojis.
export function emojisForFingerprint(hex) {
  if (!hex || !/^[0-9a-f]{32}$/.test(hex)) return [];
  return [0, 1, 2, 3].map(
    (i) => CALL_FINGERPRINT_EMOJIS[parseInt(hex.slice(i * 8, i * 8 + 8), 16) % CALL_FINGERPRINT_EMOJIS.length],
  );
}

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
