// Lazy secret-chat handshake: keys are generated only when the user acts.
// Records are stored via saveSecretChatKeys (Task 4); crypto via Task 3
// primitives. deps injects everything so the flow is testable without a DOM.
const FAILURE_TEXT = "Handshake request failed";

async function readError(res, fallback) {
  const data = await res.json().catch(() => ({}));
  throw new Error(data?.error || `${fallback} (${res.status}).`);
}

export async function startSecretChat(targetUsername, deps) {
  const {
    generateSecretChatKeyPair,
    createSecretChat,
    saveSecretChatKeys,
  } = deps;

  const { publicKeyBase64, privateKey } = await generateSecretChatKeyPair();
  const res = await createSecretChat({ to: targetUsername, initiatorPublicKey: publicKeyBase64 });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `${FAILURE_TEXT} (${res.status}).`);
  }
  const chatId = data?.id;
  if (!chatId) {
    throw new Error("Server did not return a chat id.");
  }

  await saveSecretChatKeys(chatId, {
    privateKey,
    peerPublicKeyBase64: null,
    keyPicture: null,
    epoch: 0,
    epochKeys: {},
  });
  return { chatId, publicKeyBase64 };
}

export async function acceptSecretChatHandshake(chatId, deps) {
  const {
    generateSecretChatKeyPair,
    acceptSecretChat,
    saveSecretChatKeys,
    loadSecretChatKeys,
    deriveSecretChatKey,
    computeKeyPicture,
  } = deps;

  // The stored record is this device's own handshake record. On the accepter's
  // device it must already hold the initiator's public key in
  // peerPublicKeyBase64 — sourced from chat details (see Task 6/7 wiring);
  // the accept route deliberately rejects the initiator with 403.
  const record = await loadSecretChatKeys(chatId);
  const initiatorPublicKey = record?.peerPublicKeyBase64;
  if (!initiatorPublicKey) {
    throw new Error("No secret chat handshake found for this chat.");
  }

  const { publicKeyBase64: responderPublicKey, privateKey } =
    await generateSecretChatKeyPair();
  const res = await acceptSecretChat({ chatId, responderPublicKey });
  if (!res.ok) {
    await readError(res, FAILURE_TEXT);
  }

  const epoch = 0;
  const epochKey = await deriveSecretChatKey(privateKey, initiatorPublicKey, epoch);
  const keyPicture = await computeKeyPicture(initiatorPublicKey, responderPublicKey);

  await saveSecretChatKeys(chatId, {
    privateKey,
    peerPublicKeyBase64: initiatorPublicKey,
    keyPicture,
    epoch,
    epochKeys: { [epoch]: epochKey },
  });
  return { keyPicture };
}
