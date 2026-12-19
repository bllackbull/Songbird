// Persistence for secret chat key records. CryptoKey objects (non-extractable
// private keys, AES-GCM epoch keys) are stored directly via structured clone —
// never serialized to JSON or sent to the server.
import {
  CACHE_STORES,
  idbClearStore,
  idbGetAllKeys,
} from "./cacheDb.js";
import {
  deleteIdbCache,
  readIdbCache,
  writeIdbCache,
} from "./chatCache.js";

export const saveSecretChatKeys = (chatId, record) =>
  writeIdbCache(CACHE_STORES.secretChatKeys, String(chatId), record);

export const loadSecretChatKeys = (chatId) =>
  readIdbCache(CACHE_STORES.secretChatKeys, String(chatId));

export const deleteSecretChatKeys = async (chatId) => {
  await deleteIdbCache(CACHE_STORES.secretChatKeys, String(chatId));
};

// Local-only wipe (logout): drops every key record on this device.
export const clearAllSecretChatKeys = () =>
  idbClearStore(CACHE_STORES.secretChatKeys);

export const listSecretChatKeyIds = async () => {
  // idbGetAllKeys resolves null when IndexedDB is unavailable; the contract is string[].
  const keys = (await idbGetAllKeys(CACHE_STORES.secretChatKeys)) ?? [];
  return keys.map(String);
};
