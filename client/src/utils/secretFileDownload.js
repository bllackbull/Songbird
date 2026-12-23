import { apiFetch } from "../api/chatApi.js";
import { decryptSecretFile } from "../crypto/secretChat.js";
import {
  CACHE_STORES,
  idbClearStore,
  idbDelete,
  idbGetAllEntries,
  idbGetAllKeys,
} from "./cacheDb.js";
import { readIdbCache, writeIdbCache } from "./chatCache.js";
import { saveMedia } from "./fileDownload.js";

// Fetches the stored ciphertext of a secret (E2EE) file through the
// authenticated same-origin download path and decrypts it with the per-file
// descriptor merged onto the file by decryptSecretChatMessage.
// The server proxies e2ee ciphertext (no cross-origin redirect, whose
// credentialed CORS read R2-class providers cannot satisfy).
//
// Decrypted blobs are persisted in IndexedDB (keyed by chat id + stable
// server file id/url, validated against the per-file descriptor) so
// reopening a preview after a reload is a cache hit instead of a refetch +
// full re-decrypt, and destroying one chat evicts only that chat's blobs.
// Files without a stamped chat id fall back to the unscoped key.
const SECRET_FILE_CACHE_LIMIT = 100;
const SECRET_FILE_CACHE_MAX_BYTES = 200 * 1024 * 1024;

const secretChatIdOf = (file) =>
  file?._secretChatId || file?.chat_id || file?.chatId || null;

const persistentKey = (file) => {
  const key = file?.id || file?.url;
  if (!key) return null;
  const chatId = secretChatIdOf(file);
  return chatId ? `${chatId}:${key}` : String(key);
};

const readPersistedSecretBlob = async (file) => {
  const key = persistentKey(file);
  if (!key) return null;
  try {
    const entry = await readIdbCache(CACHE_STORES.secretFiles, key);
    const blob = entry?.blob;
    if (!(blob instanceof Blob)) return null;
    const descriptor = file._secretFile;
    if (
      entry.keyB64 !== descriptor?.keyB64 ||
      entry.fileNonceB64 !== descriptor?.fileNonceB64
    ) {
      return null;
    }
    return file.mimeType && blob.type !== file.mimeType
      ? new Blob([blob], { type: file.mimeType })
      : blob;
  } catch {
    return null;
  }
};

const prunePersistedSecretBlobs = async () => {
  try {
    const [keys, entries] = await Promise.all([
      idbGetAllKeys(CACHE_STORES.secretFiles),
      idbGetAllEntries(CACHE_STORES.secretFiles),
    ]);
    if (!Array.isArray(keys) || !Array.isArray(entries)) return;
    const rows = keys
      .map((key, index) => ({
        key,
        updatedAt: Number(entries[index]?.updatedAt || 0),
        size: Number(entries[index]?.data?.blob?.size || 0),
      }))
      .sort((a, b) => a.updatedAt - b.updatedAt);
    let totalBytes = rows.reduce((sum, row) => sum + row.size, 0);
    while (
      rows.length > SECRET_FILE_CACHE_LIMIT ||
      totalBytes > SECRET_FILE_CACHE_MAX_BYTES
    ) {
      const oldest = rows.shift();
      if (!oldest) break;
      totalBytes -= oldest.size;
      await idbDelete(CACHE_STORES.secretFiles, oldest.key).catch(() => {});
    }
  } catch {
    // Cache hygiene is best-effort; a failed prune never blocks a preview.
  }
};

const persistSecretBlob = async (file, blob) => {
  const key = persistentKey(file);
  if (!key) return;
  try {
    await writeIdbCache(CACHE_STORES.secretFiles, key, {
      blob,
      keyB64: file._secretFile?.keyB64,
      fileNonceB64: file._secretFile?.fileNonceB64,
    });
    await prunePersistedSecretBlobs();
  } catch {
    // Persistence is an optimization; preview works without it.
  }
};

export const fetchSecretFileBlob = async (file) => {
  const descriptor = file?._secretFile;
  if (!descriptor) throw new Error("File has no secret-file descriptor.");
  const persisted = await readPersistedSecretBlob(file);
  if (persisted) return persisted;
  const url = String(file?.url || "");
  if (!url) throw new Error("Secret file has no download URL.");
  const response = await apiFetch(url, { credentials: "include" });
  if (!response.ok) {
    throw new Error(`Ciphertext download failed with HTTP ${response.status}.`);
  }
  const buffer = await response.arrayBuffer();
  const blob = await decryptSecretFile(buffer, {
    ...descriptor,
    mimeType: file.mimeType,
  });
  await persistSecretBlob(file, blob);
  return blob;
};

// Decrypt-once object-URL cache keyed by file id, so a file previews (and
// saves) from a single fetch+decrypt. Entries are revoked via
// releaseSecretFileObjectUrl when the preview unmounts or the file changes.
// The blob survives release in IndexedDB; remounting recreates the URL
// from the persisted blob instead of refetching.
const secretObjectUrlCache = new Map();
const secretObjectUrlPromises = new Map();

export const clearSecretFileBlobCache = async () => {
  for (const { url } of secretObjectUrlCache.values()) {
    URL.revokeObjectURL(url);
  }
  secretObjectUrlCache.clear();
  secretObjectUrlPromises.clear();
  await idbClearStore(CACHE_STORES.secretFiles).catch(() => {});
};

// Evict one chat's blobs (memory + IndexedDB); other chats keep theirs.
export const clearSecretFileBlobsForChat = async (chatId) => {
  if (!chatId) return;
  const prefix = `${chatId}:`;
  for (const [key, entry] of secretObjectUrlCache) {
    if (entry.chatId && String(entry.chatId) === String(chatId)) {
      URL.revokeObjectURL(entry.url);
      secretObjectUrlCache.delete(key);
    }
  }
  const keys = (await idbGetAllKeys(CACHE_STORES.secretFiles)) ?? [];
  await Promise.all(
    keys
      .filter((key) => String(key).startsWith(prefix))
      .map((key) => idbDelete(CACHE_STORES.secretFiles, key).catch(() => {})),
  );
};

const secretCacheKey = (file) => file?._localId || file?.id || file?.url;

export const decryptSecretFileObjectUrl = (file) => {
  const cacheKey = secretCacheKey(file);
  if (!cacheKey || !file?._secretFile) return Promise.resolve(null);
  const cached = secretObjectUrlCache.get(cacheKey);
  if (cached) return Promise.resolve(cached.url);
  const pending = secretObjectUrlPromises.get(cacheKey);
  if (pending) return pending;
  const promise = fetchSecretFileBlob(file)
    .then((blob) => {
      const url = URL.createObjectURL(blob);
      // Released (unmounted) while in flight: revoke instead of caching.
      if (!secretObjectUrlPromises.has(cacheKey)) {
        URL.revokeObjectURL(url);
        return url;
      }
      secretObjectUrlCache.set(cacheKey, {
        url,
        blob,
        chatId: secretChatIdOf(file),
      });
      return url;
    })
    .catch(() => null)
    .finally(() => {
      secretObjectUrlPromises.delete(cacheKey);
    });
  secretObjectUrlPromises.set(cacheKey, promise);
  return promise;
};

export const releaseSecretFileObjectUrl = (file) => {
  const cacheKey = secretCacheKey(file);
  if (!cacheKey) return;
  const cached = secretObjectUrlCache.get(cacheKey);
  if (cached) {
    URL.revokeObjectURL(cached.url);
    secretObjectUrlCache.delete(cacheKey);
  }
  // Drop the registration so an in-flight decrypt revokes its own URL.
  secretObjectUrlPromises.delete(cacheKey);
};

// Decrypt → object URL → existing save-media anchor flow, with the manifest
// filename. Reuses the decrypted blob when the preview already fetched it.
// Returns false when decryption or the download fails.
export const saveSecretFile = async (file) => {
  try {
    const cached = secretObjectUrlCache.get(secretCacheKey(file));
    const blob = cached?.blob || (await fetchSecretFileBlob(file));
    const objectUrl = URL.createObjectURL(blob);
    try {
      return await saveMedia(objectUrl, file?.name || "media");
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    }
  } catch {
    return false;
  }
};
