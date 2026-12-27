import { validateUuidParams } from "../lib/uuidMiddleware.js";
import { isSecretChat } from "../lib/chatTypes.js";
import { createDeletionService } from "../lib/services/deletionService.js";

const MAX_PUBLIC_KEY_CHARS = 4096;

function isValidPublicKey(value) {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > MAX_PUBLIC_KEY_CHARS
  ) {
    return false;
  }
  const encoded = value.trim();
  if (!encoded || encoded.length % 4 !== 0) return false;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return false;

  let bytes;
  try {
    bytes = Buffer.from(encoded, "base64");
  } catch {
    return false;
  }
  // Reject non-canonical base64 and values too short to be a real SPKI key.
  return bytes.length >= 44 && bytes.toString("base64") === encoded;
}

function resolveMaybePromise(value) {
  return value && typeof value.then === "function" ? value : Promise.resolve(value);
}

export function registerSecretChatRoutes(app, deps) {
  const {
    acceptSecretChat,
    createSecretChat,
    discardSecretChat,
    deleteChatById,
    deleteUserById,
    emitChatEvent,
    emitSseEvent,
    findChatById,
    findUserById,
    findUserByUsername,
    getSetting,
    getSecretChatHandshake,
    isMember,
    listChatMembers,
    listChatsForUser,
    requireSession,
    requireSessionUsernameMatch,
    sendPushNotificationToUsers,
  } = deps;

  const deletionService = createDeletionService({
    deleteChatById,
    deleteUserById,
    findChatById,
    findUserById,
    listChatMembers,
    listChatsForUser,
  });

  // Disabled via SECRET_CHAT=false: block new secret chats only. Existing
  // chats (messages, abandon, destroy) keep working; nothing is deleted.
  const secretChatsDisabled = () =>
    typeof getSetting === "function" && getSetting("SECRET_CHAT") === false;

  app.post("/api/chats/secret", async (req, res) => {
    const session = await requireSession(req, res);
    if (!session) return;
    if (secretChatsDisabled()) {
      return res.status(403).json({ error: "Secret chats are disabled." });
    }

    const { to, initiatorPublicKey } = req.body || {};
    if (typeof to !== "string" || !to.trim()) {
      return res.status(400).json({ error: "A target username is required." });
    }
    if (!requireSessionUsernameMatch(res, session, req.body?.from)) return;
    if (!isValidPublicKey(initiatorPublicKey)) {
      return res.status(400).json({ error: "A valid initiator public key is required." });
    }

    const target = await resolveMaybePromise(
      findUserByUsername(to.trim().toLowerCase()),
    );
    if (!target) {
      return res.status(404).json({ error: "User not found." });
    }
    if (String(target.id) === String(session.id)) {
      return res
        .status(400)
        .json({ error: "You cannot start a secret chat with yourself." });
    }

    const chatId = await resolveMaybePromise(
      createSecretChat({
        creatorUserId: session.id,
        targetUserId: target.id,
        initiatorPublicKey,
      }),
    );
    if (!chatId) {
      return res.status(500).json({ error: "Failed to create chat." });
    }

    emitChatEvent(chatId, {
      type: "secret_chat_state",
      chatId,
      state: "pending",
    });
    if (typeof sendPushNotificationToUsers === "function") {
      void (async () => {
        try {
          await sendPushNotificationToUsers([target.id], {
            title: session.nickname || session.username,
            body: "Requested to start a secret chat with you",
            data: { chatId, url: `/chat?chat=${chatId}` },
          });
        } catch (_) {}
      })();
    }
    return res.json({ id: chatId, state: "pending" });
  });

  app.post(
    "/api/chats/secret/:chatId/accept",
    validateUuidParams("chatId"),
    async (req, res) => {
      const session = await requireSession(req, res);
      if (!session) return;
      if (secretChatsDisabled()) {
        return res.status(403).json({ error: "Secret chats are disabled." });
      }

      if (!requireSessionUsernameMatch(res, session, req.body?.username)) return;

      const { responderPublicKey } = req.body || {};
      if (!isValidPublicKey(responderPublicKey)) {
        return res
          .status(400)
          .json({ error: "A valid responder public key is required." });
      }

      const chatId = req.params.chatId;
      const chat = await resolveMaybePromise(findChatById(chatId));
      if (!chat) {
        return res.status(404).json({ error: "Chat not found." });
      }
      if (!isSecretChat(chat)) {
        return res.status(400).json({ error: "Not a secret chat." });
      }
      // created_by_user_id is the initiator; only the other side may accept.
      if (String(chat.created_by_user_id || "") === String(session.id)) {
        return res
          .status(403)
          .json({ error: "The initiator cannot accept their own secret chat." });
      }

      const member = await resolveMaybePromise(isMember(chatId, session.id));
      if (!member) {
        return res.status(403).json({ error: "Not a member of this chat." });
      }

      const handshake = await resolveMaybePromise(
        typeof getSecretChatHandshake === "function"
          ? getSecretChatHandshake(chatId)
          : null,
      );
      if (!handshake) {
        return res.status(404).json({ error: "Chat not found." });
      }
      if (handshake.state !== "pending") {
        return res.status(409).json({ error: "Secret chat is not pending." });
      }

      const updated = await resolveMaybePromise(
        acceptSecretChat(chatId, responderPublicKey),
      );
      if (updated === 0) {
        return res.status(409).json({ error: "Secret chat is not pending." });
      }

      emitChatEvent(chatId, {
        type: "secret_chat_state",
        chatId,
        state: "active",
        // The initiator's device needs the responder key to derive the shared
        // key; public keys are safe for verified chat members.
        responderPublicKey,
        initiatorPublicKey: handshake.initiatorPublicKey,
      });
      // The accepter's device has no stored initiator key; the handshake
      // response is its only source. It is a public key and the accepter is a
      // verified chat member.
      return res.json({ ok: true, initiatorPublicKey: handshake.initiatorPublicKey });
    },
  );

  // A member that lost its local keys (logout wipe) abandons the chat: sends
  // stop working for both sides, but history remains until a member runs
  // destroy, which deletes the stale server chat and messages.
  app.post(
    "/api/chats/secret/:chatId/abandon",
    validateUuidParams("chatId"),
    async (req, res) => {
      const session = await requireSession(req, res);
      if (!session) return;

      const chatId = req.params.chatId;
      const member = await resolveMaybePromise(isMember(chatId, session.id));
      if (!member) {
        return res.status(403).json({ error: "Not a member of this chat." });
      }

      const chat = await resolveMaybePromise(findChatById(chatId));
      if (!chat) {
        return res.status(404).json({ error: "Chat not found." });
      }
      if (!isSecretChat(chat)) {
        return res.status(400).json({ error: "Not a secret chat." });
      }

      await resolveMaybePromise(discardSecretChat(chatId));
      emitChatEvent(chatId, {
        type: "secret_chat_state",
        chatId,
        state: "discarded",
      });
      return res.json({ ok: true, state: "discarded" });
    },
  );

  app.post(
    "/api/chats/secret/:chatId/destroy",
    validateUuidParams("chatId"),
    async (req, res) => {
      const session = await requireSession(req, res);
      if (!session) return;

      const chatId = req.params.chatId;
      const member = await resolveMaybePromise(isMember(chatId, session.id));
      if (!member) {
        return res.status(403).json({ error: "Not a member of this chat." });
      }

      const chat = await resolveMaybePromise(findChatById(chatId));
      if (!chat) {
        return res.status(404).json({ error: "Chat not found." });
      }
      if (!isSecretChat(chat)) {
        return res.status(400).json({ error: "Not a secret chat." });
      }

      const result = await deletionService.deleteChat({ chatId });
      result.sseEvents.forEach((ev) => {
        try {
          emitSseEvent(ev.targetUsername, ev.payload);
        } catch (_) {}
      });
      emitChatEvent(chatId, { type: "chat_deleted", chatId });
      return res.json({ ok: true });
    },
  );
}
