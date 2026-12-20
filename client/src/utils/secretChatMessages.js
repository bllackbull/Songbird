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
const recordWrites = new Map();

const cacheKey = (chatId) => String(chatId || "").toLowerCase();

// One write queue per chat: sends, re-keys and receive high-water updates all
// read-modify-write the same record, so they must not interleave.
const withRecordWrite = (chatId, task) => {
  const key = cacheKey(chatId);
  const previous = recordWrites.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(task);
  recordWrites.set(key, next);
  const release = () => {
    if (recordWrites.get(key) === next) recordWrites.delete(key);
  };
  next.then(release, release);
  return next;
};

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
      const { plaintext, sequenceNumber } = await decryptSecretMessage(key, envelope);
      return { plaintext, epoch, sequenceNumber };
    } catch {
      // Wrong epoch key (or tampered row) — try the next retained key.
    }
  }
  return null;
};

// Persist a move to a newer epoch, keeping every older key. Returns the
// updated record, or null when the move is not forward/possible.
const adoptEpoch = (chatId, record, epoch) =>
  withRecordWrite(chatId, async () => {
    try {
      if (!record?.privateKey || !record?.peerPublicKeyBase64) return null;
      if (!Number.isInteger(epoch)) return null;
      const fresh = (await loadSecretChatKeys(cacheKey(chatId))) || record;
      if (epoch <= Number(fresh.epoch || 0)) return fresh;
      const key = await deriveSecretChatKey(
        fresh.privateKey,
        fresh.peerPublicKeyBase64,
        epoch,
      );
      const nextRecord = {
        ...fresh,
        epoch,
        epochKeys: { ...(fresh.epochKeys || {}), [epoch]: key },
        epochMessageCount: 0,
        epochStartedAt: Date.now(),
      };
      const saved = await saveSecretChatKeys(cacheKey(chatId), nextRecord);
      return saved ? nextRecord : null;
    } catch {
      return null;
    }
  });

// High-water mark per epoch and sender: both peers start their own seq at 0,
// so a seq at or below this mark is a replay only from that same sender.
// Epochs keep separate marks so a late older-epoch row and a speculatively
// healed future epoch still open.
const receiveSeq = (chatId, epoch, seq, sender, rowId) =>
  withRecordWrite(chatId, async () => {
    try {
      if (!Number.isInteger(seq) || seq < 0) return true;
      const key = cacheKey(chatId);
      const record = await loadSecretChatKeys(key);
      if (!record) return false;
      // A re-read of an already accepted row (history reload after a chat switch) is not a replay.
      // shortcut: keeps only the last 500 accepted row ids, so a reload of older rows beyond that window is treated as a replay.
      const acceptedRowIds = Array.isArray(record.acceptedRowIds)
        ? record.acceptedRowIds
        : [];
      const rowKey = rowId != null ? String(rowId) : null;
      if (rowKey && acceptedRowIds.includes(rowKey)) return true;
      const marks = { ...(record.receivedSeqByEpoch || {}) };
      const markKey = `${epoch}:${sender ?? "peer"}`;
      const seen = Array.isArray(marks[markKey]) ? marks[markKey] : [];
      if (seen.includes(seq)) return false;
      marks[markKey] = [...seen, seq].slice(-500);
      const saved = await saveSecretChatKeys(key, {
        ...record,
        receivedSeqByEpoch: marks,
        acceptedRowIds: rowKey
          ? [...acceptedRowIds, rowKey].slice(-500)
          : acceptedRowIds,
      });
      return Boolean(saved);
    } catch {
      return false;
    }
  });

export function buildSecretFileManifest({ text = "", files = [] } = {}) {
  return JSON.stringify({
    type: "file",
    text: typeof text === "string" ? text : String(text ?? ""),
    files: (Array.isArray(files) ? files : []).map((file) => ({
      nonce: file?.nonce,
      storageKey: file?.storageKey,
      kind: file?.kind,
      name: file?.name,
      mimeType: file?.mimeType,
      sizeBytes: file?.sizeBytes,
      width: file?.width,
      height: file?.height,
      durationSeconds: file?.durationSeconds,
      waveform: file?.waveform,
      keyB64: file?.keyB64,
      fileNonceB64: file?.fileNonceB64,
      chunkSize: file?.chunkSize,
    })),
  });
}

const serverStorageKey = (file) =>
  String(
    file?.storageKey || file?.storage_key || file?.storedName || file?.stored_name || "",
  );

const MANIFEST_OVERRIDE_FIELDS = [
  "name",
  "mimeType",
  "width",
  "height",
  "durationSeconds",
  "waveform",
  "kind",
];

// Merge manifest metadata onto server files. Remote entries match by exact
// storageKey; entries without one match by index. A count mismatch (or an
// unmatched storageKey) leaves files without a descriptor — never cross-match.
const mergeSecretFileManifest = (message, manifest) => {
  const serverFiles = Array.isArray(message?.files) ? message.files : [];
  const entries = Array.isArray(manifest?.files) ? manifest.files : [];
  const text = typeof manifest?.text === "string" ? manifest.text : "";
  const stripDescriptor = (file) => {
    if (!file || typeof file !== "object") return file;
    const { _secretFile: _ignored, ...rest } = file;
    return rest;
  };
  if (entries.length !== serverFiles.length) {
    return { ...message, body: text, files: serverFiles.map(stripDescriptor) };
  }
  const used = new Set();
  const files = serverFiles.map((file, index) => {
    let entryIndex = -1;
    const key = serverStorageKey(file);
    if (key) {
      entryIndex = entries.findIndex(
        (entry, entryIdx) =>
          !used.has(entryIdx) &&
          entry &&
          typeof entry === "object" &&
          entry.storageKey &&
          String(entry.storageKey) === key,
      );
    }
    if (entryIndex < 0) {
      const candidate = entries[index];
      if (
        candidate &&
        typeof candidate === "object" &&
        !candidate.storageKey &&
        !used.has(index)
      ) {
        entryIndex = index;
      }
    }
    if (entryIndex < 0 || !entries[entryIndex]) return stripDescriptor(file);
    used.add(entryIndex);
    const entry = entries[entryIndex];
    const merged = stripDescriptor(file);
    if (!merged || typeof merged !== "object") return merged;
    for (const field of MANIFEST_OVERRIDE_FIELDS) {
      if (entry[field] !== undefined) merged[field] = entry[field];
    }
    if (typeof entry.keyB64 === "string" && typeof entry.fileNonceB64 === "string") {
      merged._secretFile = {
        keyB64: entry.keyB64,
        fileNonceB64: entry.fileNonceB64,
        chunkSize: entry.chunkSize,
      };
    }
    return merged;
  });
  return { ...message, body: text, files };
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
 * Decrypt one secret-chat row. Returns the message with plaintext `body`.
 * When no retained key opens the row (or keys are missing) the message is
 * returned with its encrypted body. Returns null for control envelopes and
 * replayed sequence numbers. Peer re-key announcements are adopted, and rows
 * the retained keys cannot open trigger a speculative next-epoch derivation so
 * a missed control row still heals. Rows decrypting with the current epoch key
 * also run the re-key threshold check (load-time re-key). Rows without an
 * envelope body pass through unchanged.
 */
export async function decryptSecretChatMessage(chat, message) {
  try {
    const envelope = typeof message?.body === "string" ? message.body : "";
    if (!envelope.startsWith(ENVELOPE_PREFIX)) return message || null;
    const chatId = chat?.id ?? message?.chat_id ?? null;
    let record = await getRecord(chatId);
    if (!record) return message;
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
          const { plaintext, sequenceNumber } = await decryptSecretMessage(
            key,
            envelope,
          );
          opened = { plaintext, epoch: nextEpoch, sequenceNumber };
          record = (await adoptEpoch(chatId, record, nextEpoch)) || record;
        } catch {
          // wrong epoch — keep trying
        }
      }
    }
    // Keys missing or no retained key opens the row: show the envelope as-is.
    if (!opened) return message;
    const control = isControlPayload(opened.plaintext);
    let fileManifest = null;
    if (control) {
      if (control.type === "file") {
        fileManifest = control;
      } else {
        if (control.type === "rekey") {
          await adoptEpoch(chatId, record, Number(control.epoch));
        }
        return null;
      }
    }
    if (
      !(await receiveSeq(
        chatId,
        opened.epoch,
        opened.sequenceNumber,
        message?.user_id,
        message?.id,
      ))
    ) {
      return null;
    }
    // Only rows opened with the current epoch key indicate fresh message
    // volume; older rows decrypted from retained keys skip the check.
    if (opened.epoch === Number(record.epoch || 0)) {
      await maybeRekeySecretChat(chatId);
    }
    if (fileManifest) return mergeSecretFileManifest(message, fileManifest);
    return { ...message, body: opened.plaintext };
  } catch {
    return message || null;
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
  const key = cacheKey(chatId);
  if (!key) return null;
  try {
    return await withRecordWrite(key, async () => {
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
        const saved = await saveSecretChatKeys(key, {
          ...record,
          seq: seq + 1,
          epochMessageCount: Number(record.epochMessageCount || 0) + 1,
        });
        if (!saved) return null;
      }
      return envelope;
    });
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
  const promise = withRecordWrite(key, async () => {
    try {
      // The send path mutates seq/epochMessageCount in IndexedDB, so re-read
      // inside the write queue instead of trusting a cached record.
      const record = await loadSecretChatKeys(key);
      if (!record?.privateKey || !record?.peerPublicKeyBase64) return null;
      const count = Number(record.epochMessageCount || 0);
      const startedAt = Number(record.epochStartedAt || 0);
      const ageExpired =
        startedAt > 0 && Date.now() - startedAt >= EPOCH_MAX_AGE_MS;
      if (count < EPOCH_MESSAGE_LIMIT && !ageExpired) return null;
      const nextEpoch = Number(record.epoch || 0) + 1;
      const epochKey = await deriveSecretChatKey(
        record.privateKey,
        record.peerPublicKeyBase64,
        nextEpoch,
      );
      const seq = Number(record.seq || 0);
      const rekeyEnvelope = await encryptSecretMessage(
        epochKey,
        JSON.stringify({
          type: "rekey",
          epoch: nextEpoch,
          sentAt: Date.now(),
        }),
        seq,
      );
      const finalRecord = {
        ...record,
        epoch: nextEpoch,
        epochKeys: { ...(record.epochKeys || {}), [nextEpoch]: epochKey },
        epochMessageCount: 0,
        epochStartedAt: Date.now(),
        seq: seq + 1,
      };
      const saved = await saveSecretChatKeys(key, finalRecord);
      return saved ? { record: finalRecord, rekeyEnvelope } : null;
    } catch {
      return null;
    }
  });
  rekeyInFlight.set(key, promise);
  const release = () => {
    if (rekeyInFlight.get(key) === promise) rekeyInFlight.delete(key);
  };
  promise.then(release, release);
  return promise;
}
