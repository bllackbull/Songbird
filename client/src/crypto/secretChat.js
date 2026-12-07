// Secret chat (1:1 E2EE) Web Crypto primitives. No dependencies.
//
// Envelope format: `sb-sec-v1:<base64>` where the payload is a JSON structure
// { v, seq, iv, ct } base64-encoded as a whole. Ciphertext carries the GCM tag.

const ENVELOPE_PREFIX = "sb-sec-v1";
const HKDF_SALT = new Uint8Array(32); // zero salt: keys already come from fresh ECDH shares
const HKDF_INFO_BASE = "songbird-secret-chat";

function assert(condition, message) {
  if (!condition) throw new TypeError(message);
}

// shortcut: spread chokes over ~100k+ bytes, fine for chat text; chunk if this ever encrypts files
function bytesToBase64(bytes) {
  return btoa(String.fromCharCode(...bytes));
}

function base64ToBytes(base64) {
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

async function exportSpkiBase64(publicKey) {
  return bytesToBase64(new Uint8Array(await crypto.subtle.exportKey("spki", publicKey)));
}

/**
 * Generate an ECDH P-256 key pair whose private key is non-extractable.
 * Returns the public key as SPKI base64 so it can be sent to the peer.
 */
export async function generateSecretChatKeyPair() {
  // Extractable only to export SPKI; the private key is re-imported locked.
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ]);
  const publicKeyBase64 = await exportSpkiBase64(pair.publicKey);
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const privateKey = await crypto.subtle.importKey(
    "jwk",
    privateJwk,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
  return { publicKeyBase64, privateKey };
}

/**
 * Derive the shared 256-bit AES-GCM key for this epoch via HKDF over the ECDH
 * shared secret. Both peers compute the same key.
 */
export async function deriveSecretChatKey(privateKey, peerPublicKeyBase64, epoch = 0) {
  assert(Number.isInteger(epoch) && epoch >= 0, "epoch must be a non-negative integer");
  assert(typeof peerPublicKeyBase64 === "string", "peerPublicKeyBase64 must be a string");

  const peerKey = await crypto.subtle.importKey(
    "spki",
    base64ToBytes(peerPublicKeyBase64),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const sharedBits = await crypto.subtle.deriveBits(
    { name: "ECDH", public: peerKey },
    privateKey,
    256,
  );
  const hkdfBase = await crypto.subtle.importKey("raw", sharedBits, "HKDF", false, [
    "deriveBits",
  ]);
  const info = new TextEncoder().encode(`${HKDF_INFO_BASE}-v1-epoch-${epoch}`);
  const derived = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: HKDF_SALT, info },
    hkdfBase,
    256,
  );
  return crypto.subtle.importKey("raw", derived, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
 ]);
}

/**
 * Encrypt a message with a fresh 12-byte random IV. The sequence number rides
 * in the envelope, not in the nonce. Returns `sb-sec-v1:<base64>`.
 */
export async function encryptSecretMessage(key, plaintext, sequenceNumber) {
  assert(Number.isInteger(sequenceNumber) && sequenceNumber >= 0, "sequenceNumber must be a non-negative integer");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      new TextEncoder().encode(String(plaintext)),
    ),
  );
  const envelope = { v: 1, seq: sequenceNumber, iv: bytesToBase64(iv), ct: bytesToBase64(ciphertext) };
  return `${ENVELOPE_PREFIX}:${bytesToBase64(new TextEncoder().encode(JSON.stringify(envelope)))}`;
}

/**
 * Decrypt an envelope. Throws on tamper, wrong version, or malformed envelope.
 */
export async function decryptSecretMessage(key, envelope) {
  assert(typeof envelope === "string", "envelope must be a string");
  const [prefix, payload] = envelope.split(":");
  assert(prefix === ENVELOPE_PREFIX && payload, "malformed envelope");

  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder().decode(base64ToBytes(payload)));
  } catch {
    throw new TypeError("malformed envelope");
  }
  assert(
    parsed && parsed.v === 1 && Number.isInteger(parsed.seq) && parsed.seq >= 0
      && typeof parsed.iv === "string" && typeof parsed.ct === "string",
    "malformed envelope",
  );

  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64ToBytes(parsed.iv) },
    key,
    base64ToBytes(parsed.ct),
  );
  return { plaintext: new TextDecoder().decode(plaintext), sequenceNumber: parsed.seq };
}

/**
 * SHA-256 over the two SPKI base64 public keys, lexicographically sorted,
 * first 16 bytes as 32 lowercase hex chars. Both clients show the same picture.
 */
export async function computeKeyPicture(a, b) {
  assert(typeof a === "string" && typeof b === "string", "public keys must be strings");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${a < b ? a : b}|${b > a ? b : a}`)));
  const hex = Array.from(digest.slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return hex;
}
