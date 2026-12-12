import { validateUuidParams } from "../lib/uuidMiddleware.js";
import { isSecretChat } from "../lib/chatTypes.js";

const MAX_PUBLIC_KEY_CHARS = 4096;

function isValidPublicKey(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_PUBLIC_KEY_CHARS
  );
}

function resolveMaybePromise(value) {
  return value && typeof value.then === "function" ? value : Promise.resolve(value);
}

export function registerSecretChatRoutes(app, deps) {
  const {
    acceptSecretChat,
    createSecretChat,
    emitChatEvent,
    findChatById,
    findUserByUsername,
    getSecretChatHandshake,
    isMember,
    requireSession,
    requireSessionUsernameMatch,
  } = deps;

  app.post("/api/chats/secret", async (req, res) => {
    const session = await requireSession(req, res);
    if (!session) return;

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
    return res.json({ id: chatId, state: "pending" });
  });

  app.post(
    "/api/chats/secret/:chatId/accept",
    validateUuidParams("chatId"),
    async (req, res) => {
      const session = await requireSession(req, res);
      if (!session) return;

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

      await resolveMaybePromise(acceptSecretChat(chatId, responderPublicKey));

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
}
