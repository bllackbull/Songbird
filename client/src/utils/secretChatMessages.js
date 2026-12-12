// Secret chat (1:1 E2EE) message flow: decrypt rows at the load/SSE boundary,
// encrypt outbound bodies, and rotate epoch keys at the 100-message / 7-day
// thresholds. Key records come from secretChatKeys.js (IndexedDB). Loads are
// deduped per chat while in flight, but never cached across calls, so a
// record saved elsewhere (e.g. a concurrent re-key) is picked up immediately.
import {
  decryptSecretMessage,
  deriveSecretChatKey,
  encryptSecretMessage,
} from "../crypto/secretChat.js";
import {
  loadSecretChatKeys,
  saveSecretChatKeys,
} from "./secretChatKeys.js";

const ENVELOPE_PREFIX = "sb-sec-v1:";
const EPOCH_MESSAGE_LIMIT = 100;
const EPOCH_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
// How many epochs ahead a receiver speculatively derives when a row won't
// open: covers peers that re-keyed repeatedly without an audible control row
// (e.g. receive-only clients crossing several 7-day windows).
const REKEY_HEAL_EPOCHS = 3;

export const SECRET_CHAT_PREVIEW_PLACEHOLDER = "Encrypted message";

export const isSecretChatEnvelopeBody = (value) =>
  typeof value === "string" && value.startsWith(ENVELOPE_PREFIX);

export const isSecretChatType = (value) =>
  String(value || "").toLowerCase() === "secret_dm";

/**
 * True when the chat has a secret key record. Fallback for call sites that
 * need to know a chat is secret before the chat list has loaded.
 */
export async function hasSecretChatRecord(chatId) {
  if (!chatId) return false;
  try {
    return Boolean(await loadSecretChatKeys(cacheKey(chatId)));
  } catch {
    return false;
  }
}

const pendingRecordLoads = new Map();
const rekeyInFlight = new Map();

const cacheKey = (chatId) => String(chatId || "").toLowerCase();

const getRecord = async (chatId) => {
  const key = cacheKey(chatId);
  if (!key) return null;
  const inFlight = pendingRecordLoads.get(key);
  if (inFlight) return inFlight;
  const promise = (async () => {
    try {
      return await loadSecretChatKeys(key);
    } catch {
      return null;
    }
  })();
  pendingRecordLoads.set(key, promise);
  try {
    return await promise;
  } finally {
    pendingRecordLoads.delete(key);
  }
};

const keyForEpoch = async (record, epoch) => {
  const stored = record?.epochKeys?.[epoch];
  if (stored) return stored;
  if (!record?.privateKey || !record?.peerPublicKeyBase64) return null;
  return deriveSecretChatKey(record.privateKey, record.peerPublicKeyBase64, epoch);
};

// Current epoch key first, then retained older keys newest → oldest so
// messages sent before a re-key stay readable. Returns the plaintext plus
// the epoch whose key opened the row, or null.
const decryptWithRecord = async (record, envelope) => {
  const stored = record?.epochKeys || {};
  const epochs = Object.keys(stored)
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value >= 0)
    .sort((left, right) => right - left);
  const current = Number(record?.epoch || 0);
  if (!epochs.includes(current)) epochs.unshift(current);
  for (const epoch of epochs) {
    try {
      const key = await keyForEpoch(record, epoch);
      if (!key) continue;
      const { plaintext } = await decryptSecretMessage(key, envelope);
      return { plaintext, epoch };
    } catch {
      // Wrong epoch key (or tampered row) — try the next retained key.
    }
  }
  return null;
};

// Persist a move to a newer epoch, keeping every older key. Returns the
// updated record, or null when the move is not forward/possible.
const adoptEpoch = async (chatId, record, epoch) => {
  try {
    if (!record?.privateKey || !record?.peerPublicKeyBase64) return null;
    if (!Number.isInteger(epoch) || epoch <= Number(record.epoch || 0)) return null;
    const key = await deriveSecretChatKey(
      record.privateKey,
      record.peerPublicKeyBase64,
      epoch,
    );
    const nextRecord = {
      ...record,
      epoch,
      epochKeys: { ...(record.epochKeys || {}), [epoch]: key },
      epochMessageCount: 0,
      epochStartedAt: Date.now(),
    };
    await saveSecretChatKeys(chatId, nextRecord);
    return nextRecord;
  } catch {
    return null;
  }
};

// Control envelopes carry JSON with a `type` field; ordinary messages carry
// the bare plaintext. Non-JSON text that starts with "{" stays a message.
const isControlPayload = (plaintext) => {
  if (!plaintext.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(plaintext);
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof parsed.type === "string" &&
      parsed.type !== "msg"
    ) {
      return parsed;
    }
  } catch {
    // Plain text that happens to start with "{" — a normal message.
  }
  return null;
};

/**
 * Decrypt one secret-chat row. Returns the message with plaintext `body`,
 * or null when keys are missing, decryption fails, or the row is a control
 * envelope. Peer re-key announcements are adopted, and rows the retained
 * keys cannot open trigger a speculative next-epoch derivation so a missed
 * control row still heals. Rows decrypting with the current epoch key also
 * run the re-key threshold check (load-time re-key). Rows without an
 * envelope body pass through unchanged.
 */
export async function decryptSecretChatMessage(chat, message) {
  try {
    const envelope = typeof message?.body === "string" ? message.body : "";
    if (!envelope.startsWith(ENVELOPE_PREFIX)) return message || null;
    const chatId = chat?.id ?? message?.chat_id ?? null;
    let record = await getRecord(chatId);
    if (!record) return null;
    let opened = await decryptWithRecord(record, envelope);
    if (!opened) {
      // Peer re-keyed without a readable control row: try the next few epochs
      // (a receive-only peer can silently re-key more than once, e.g. a
      // 7-day lurker) and adopt the one that opens the row.
      const currentEpoch = Number(record.epoch || 0);
      for (
        let nextEpoch = currentEpoch + 1;
        !opened && nextEpoch <= currentEpoch + REKEY_HEAL_EPOCHS;
        nextEpoch += 1
      ) {
        try {
          const key = await keyForEpoch(record, nextEpoch);
          if (!key) continue;
          const candidate = {
            plaintext: (await decryptSecretMessage(key, envelope)).plaintext,
            epoch: nextEpoch,
          };
          opened = candidate;
          record = (await adoptEpoch(chatId, record, nextEpoch)) || record;
        } catch {
          // wrong epoch — keep trying
        }
      }
    }
    if (!opened) return null;
    const control = isControlPayload(opened.plaintext);
    if (control) {
      if (control.type === "rekey") {
        await adoptEpoch(chatId, record, Number(control.epoch));
      }
      return null;
    }
    // Only rows opened with the current epoch key indicate fresh message
    // volume; older rows decrypted from retained keys skip the check.
    if (opened.epoch === Number(record.epoch || 0)) {
      await maybeRekeySecretChat(chatId);
    }
    return { ...message, body: opened.plaintext };
  } catch {
    return null;
  }
}

/**
 * Encrypt an outbound body with the chat's current epoch key. With no
 * explicit sequenceNumber the record's seq is consumed: the envelope uses it
 * and the persisted record bumps seq and epochMessageCount (read-modify-write
 * owned here so callers cannot forget it). Returns the `sb-sec-v1:` envelope
 * string, or null when no key record exists.
 */
export async function encryptSecretChatMessage(chatId, plaintext, sequenceNumber) {
  try {
    const key = cacheKey(chatId);
    if (!key) return null;
    const record = await loadSecretChatKeys(key);
    if (!record) return null;
    const epochKey = await keyForEpoch(record, Number(record.epoch || 0));
    if (!epochKey) return null;
    const explicitSeq =
      Number.isInteger(sequenceNumber) && sequenceNumber >= 0
        ? sequenceNumber
        : null;
    const seq = explicitSeq ?? Number(record.seq || 0);
    const envelope = await encryptSecretMessage(
      epochKey,
      String(plaintext ?? ""),
      seq,
    );
    if (explicitSeq === null) {
      // shortcut: seq/count RMW is not serialized against a concurrent
      // re-key adoption; duplicate seqs are harmless (AEAD binds them
      // per-envelope), upgrade if send retries ever grow teeth.
      await saveSecretChatKeys(key, {
        ...record,
        seq: seq + 1,
        epochMessageCount: Number(record.epochMessageCount || 0) + 1,
      });
    }
    return envelope;
  } catch {
    return null;
  }
}

/**
 * Re-key when the epoch message count (>= 100) or epoch age (>= 7 days)
 * threshold is hit. Derives the next epoch key, retains all older keys,
 * resets the counters, consumes one seq for the control row, and returns the
 * control envelope to announce the new epoch to the peer. Returns null when
 * no re-key is needed (or on any error). Concurrent callers share one
 * in-flight re-key per chat.
 */
export async function maybeRekeySecretChat(chatId) {
  const key = cacheKey(chatId);
  if (!key) return null;
  const inFlight = rekeyInFlight.get(key);
  if (inFlight) return inFlight;
  const promise = (async () => {
    try {
      // Always read fresh: the send path mutates seq/epochMessageCount
      // directly in IndexedDB, so a cached record could double-count.
      const record = await loadSecretChatKeys(key);
      if (!record?.privateKey || !record?.peerPublicKeyBase64) return null;
      const count = Number(record.epochMessageCount || 0);
      const startedAt = Number(record.epochStartedAt || 0);
      const ageExpired =
        startedAt > 0 && Date.now() - startedAt >= EPOCH_MAX_AGE_MS;
      if (count < EPOCH_MESSAGE_LIMIT && !ageExpired) return null;
      const nextEpoch = Number(record.epoch || 0) + 1;
      const nextRecord = await adoptEpoch(key, record, nextEpoch);
      if (!nextRecord) return null;
      const rekeyEnvelope = await encryptSecretMessage(
        nextRecord.epochKeys[nextEpoch],
        JSON.stringify({
          type: "rekey",
          epoch: nextEpoch,
          sentAt: Date.now(),
        }),
        Number(record.seq || 0),
      );
      const finalRecord = {
        ...nextRecord,
        seq: Number(record.seq || 0) + 1,
      };
      await saveSecretChatKeys(key, finalRecord);
      return { record: finalRecord, rekeyEnvelope };
    } catch {
      return null;
    } finally {
      rekeyInFlight.delete(key);
    }
  })();
  rekeyInFlight.set(key, promise);
  return promise;
}
