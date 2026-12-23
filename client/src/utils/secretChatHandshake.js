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

  const saved = await saveSecretChatKeys(chatId, {
    privateKey,
    peerPublicKeyBase64: null,
    keyPicture: null,
    epoch: 0,
    epochKeys: {},
  });
  if (!saved) throw new Error("Failed to save secret chat keys.");
  return { chatId, publicKeyBase64 };
}

export async function acceptSecretChatHandshake(chatId, deps) {
  const {
    generateSecretChatKeyPair,
    acceptSecretChat,
    saveSecretChatKeys,
    deriveSecretChatKey,
    computeKeyPicture,
  } = deps;

  // The accepter's device has no stored record; the initiator's public key
  // comes from the accept response (server holds it from the handshake).
  const { publicKeyBase64: responderPublicKey, privateKey } =
    await generateSecretChatKeyPair();
  const res = await acceptSecretChat({ chatId, responderPublicKey });
  if (!res.ok) {
    await readError(res, FAILURE_TEXT);
  }
  const data = await res.json().catch(() => ({}));
  const initiatorPublicKey = data?.initiatorPublicKey;
  if (!initiatorPublicKey) {
    throw new Error("Accept response did not include the initiator public key.");
  }

  const epoch = 0;
  const epochKey = await deriveSecretChatKey(privateKey, initiatorPublicKey, epoch);
  const keyPicture = await computeKeyPicture(initiatorPublicKey, responderPublicKey);

  const saved = await saveSecretChatKeys(chatId, {
    privateKey,
    peerPublicKeyBase64: initiatorPublicKey,
    keyPicture,
    epoch,
    epochKeys: { [epoch]: epochKey },
  });
  if (!saved) throw new Error("Failed to save secret chat keys.");
  return { keyPicture };
}
