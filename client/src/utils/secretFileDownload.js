import { apiFetch } from "../api/chatApi.js";
import { decryptSecretFile } from "../crypto/secretChat.js";
import { saveMedia } from "./fileDownload.js";

// Fetches the stored ciphertext of a secret (E2EE) file through the
// authenticated same-origin download path and decrypts it with the per-file
// descriptor merged onto the file by decryptSecretChatMessage.
// The server proxies e2ee ciphertext (no cross-origin redirect, whose
// credentialed CORS read R2-class providers cannot satisfy).
export const fetchSecretFileBlob = async (file) => {
  const descriptor = file?._secretFile;
  if (!descriptor) throw new Error("File has no secret-file descriptor.");
  const url = String(file?.url || "");
  if (!url) throw new Error("Secret file has no download URL.");
  const response = await apiFetch(url, { credentials: "include" });
  if (!response.ok) {
    throw new Error(`Ciphertext download failed with HTTP ${response.status}.`);
  }
  const buffer = await response.arrayBuffer();
  return decryptSecretFile(buffer, { ...descriptor, mimeType: file.mimeType });
};

// Decrypt-once object-URL cache keyed by file id, so a file previews (and
// saves) from a single fetch+decrypt. Entries are revoked via
// releaseSecretFileObjectUrl when the preview unmounts or the file changes.
const secretObjectUrlCache = new Map();
const secretObjectUrlPromises = new Map();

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
      secretObjectUrlCache.set(cacheKey, { url, blob });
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
