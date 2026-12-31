import crypto from "node:crypto";
import { describe, test, expect, vi } from "vitest";
import request from "supertest";
import { makeApp, makeUserStore } from "../helpers/makeApp.js";

const ALICE_ID = "a0a0a0a0-b1b1-4c2c-8d3d-e4e4e4e4e4e4";
const BOB_ID = "b0b0b0b0-c1c1-4d2d-9e3e-f5f5f5f5f5f5";
const CHAT_ID = "c0c0c0c0-d1d1-4e2e-af3f-060606060606";
const MSG_ID = "d0d0d0d0-e1e1-4f2f-b040-171717171717";

function makeSpkiKey() {
  const { publicKey } = crypto.generateKeyPairSync("ed25519");
  return publicKey.export({ type: "spki", format: "der" }).toString("base64");
}

const INITIATOR_KEY = makeSpkiKey();
const RESPONDER_KEY = makeSpkiKey();

function makeContext(settings) {
  const chats = new Map();
  const state = { value: null };
  const memberIds = new Set([ALICE_ID, BOB_ID]);
  let acceptResult = 1;
  const createSecretChatCalls = [];
  const acceptSecretChatCalls = [];
  const discardSecretChatCalls = [];
  const createMessageCalls = [];
  const events = [];
  const sseEvents = [];
  const deletedChatIds = [];
  const findChatByIdCalls = [];
  const pushes = [];
  const createdIdsByClientRequestId = new Map();
  const messagesById = new Map();
  let resolvePush;
  const pushCalled = new Promise((resolve) => {
    resolvePush = resolve;
  });

  const userStore = makeUserStore([
    {
      id: ALICE_ID,
      username: "alice",
      password_hash: "unused",
      nickname: "Alice",
      avatar_url: null,
      color: "#10b981",
      status: "online",
      role: "user",
      banned: false,
    },
    {
      id: BOB_ID,
      username: "bob",
      password_hash: "unused",
      nickname: "Bob",
      avatar_url: null,
      color: "#3b82f6",
      status: "online",
      role: "user",
      banned: false,
    },
  ]);

  const deps = {
    isMember: (_chatId, userId) => memberIds.has(String(userId)),
    findChatById: (id) => {
      findChatByIdCalls.push(id);
      const chat = chats.get(id);
      return chat ? { ...chat, secret_state: state.value } : null;
    },
    getSecretChatHandshake: (id) => {
      if (!chats.has(id)) return null;
      return {
        state: state.value,
        initiatorPublicKey: INITIATOR_KEY,
        responderPublicKey: state.value === "active" ? RESPONDER_KEY : null,
      };
    },
    createSecretChat: (args) => {
      createSecretChatCalls.push(args);
      chats.set(CHAT_ID, {
        id: CHAT_ID,
        type: "secret_dm",
        created_by_user_id: ALICE_ID,
      });
      state.value = "pending";
      return CHAT_ID;
    },
    acceptSecretChat: async (chatId, key) => {
      acceptSecretChatCalls.push([chatId, key]);
      if (acceptResult === 1) state.value = "active";
      return acceptResult;
    },
    discardSecretChat: async (chatId) => {
      discardSecretChatCalls.push(chatId);
      state.value = "discarded";
      return 1;
    },
    deleteChatById: async (id) => {
      deletedChatIds.push(id);
      return { storedNames: [] };
    },
    createMessage: (...args) => {
      createMessageCalls.push(args);
      const crid = args[5];
      if (crid) createdIdsByClientRequestId.set(crid, MSG_ID);
      return MSG_ID;
    },
    findMessageIdByClientRequestId: (_chatId, _userId, crid) =>
      createdIdsByClientRequestId.get(crid) || null,
    findMessageById: (id) =>
      messagesById.has(id)
        ? messagesById.get(id)
        : { id: MSG_ID, chat_id: CHAT_ID },
    emitSseEvent: (username, payload) => sseEvents.push({ username, payload }),
    listChatMembers: () => [
      { id: ALICE_ID, username: "alice" },
      { id: BOB_ID, username: "bob" },
    ],
    listMutedUserIdsForChat: () => [],
    sendPushNotificationToUsers: async (recipients, payload) => {
      pushes.push({ recipients, payload });
      resolvePush();
    },
    emitChatEvent: (chatId, payload) => events.push({ chatId, payload }),
    uploadFiles: {
      array: () => (req, _res, next) => {
        req.body = { ...(req.body || {}), chatId: CHAT_ID, username: "alice" };
        req.files = [
          {
            filename: "a.txt",
            originalname: "a.txt",
            mimetype: "text/plain",
            size: 3,
          },
        ];
        next();
      },
    },
  };

  const { app, sessionStore } = makeApp({ userStore, deps, settings });
  sessionStore.createSession(ALICE_ID, "sid-alice");
  sessionStore.createSession(BOB_ID, "sid-bob");
  const auth = { Cookie: "sid=sid-alice" };
  const bobAuth = { Cookie: "sid=sid-bob" };

  return {
    app,
    auth,
    bobAuth,
    chats,
    state,
    memberIds,
    setAcceptResult: (value) => {
      acceptResult = value;
    },
    createSecretChatCalls,
    acceptSecretChatCalls,
    discardSecretChatCalls,
    createMessageCalls,
    events,
    sseEvents,
    deletedChatIds,
    findChatByIdCalls,
    pushes,
    pushCalled,
    messagesById,
  };
}

async function createSecretChat(ctx) {
  return request(ctx.app)
    .post("/api/chats/secret")
    .set(ctx.auth)
    .send({
      from: "alice",
      to: "bob",
      initiatorPublicKey: INITIATOR_KEY,
    });
}

async function acceptSecretChat(ctx, auth = ctx.bobAuth) {
  return request(ctx.app)
    .post(`/api/chats/secret/${CHAT_ID}/accept`)
    .set(auth)
    .send({ responderPublicKey: RESPONDER_KEY });
}

async function sendMessage(ctx, extra = {}) {
  return request(ctx.app)
    .post("/api/messages")
    .set(ctx.auth)
    .send({ chatId: CHAT_ID, username: "alice", body: "hello", ...extra });
}

describe("secret chat handshake and message API", () => {
  test("creates a pending secret_dm chat and emits its state", async () => {
    const ctx = makeContext();
    const res = await createSecretChat(ctx);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: CHAT_ID, state: "pending" });
    expect(ctx.chats.get(res.body.id)?.type).toBe("secret_dm");
    expect(ctx.createSecretChatCalls).toEqual([
      {
        creatorUserId: ALICE_ID,
        targetUserId: BOB_ID,
        initiatorPublicKey: INITIATOR_KEY,
      },
    ]);
    expect(ctx.events).toContainEqual({
      chatId: CHAT_ID,
      payload: { type: "secret_chat_state", chatId: CHAT_ID, state: "pending" },
    });
  });

  test("pushes the recipient when a secret chat is opened with them", async () => {
    const ctx = makeContext();
    const res = await createSecretChat(ctx);
    expect(res.status).toBe(200);

    await ctx.pushCalled;
    expect(ctx.pushes).toEqual([
      {
        recipients: [BOB_ID],
        payload: {
          title: "Alice",
          body: "Requested to start a secret chat with you",
          data: { chatId: CHAT_ID, url: `/chat?chat=${CHAT_ID}` },
        },
      },
    ]);

    // Accepting does not push (start-only scope).
    const accepted = await acceptSecretChat(ctx);
    expect(accepted.status).toBe(200);
    expect(ctx.pushes).toHaveLength(1);
  });

  test("rejects a message send before the chat is accepted", async () => {
    const ctx = makeContext();
    await createSecretChat(ctx);

    const res = await sendMessage(ctx);

    expect(res.status).toBe(403);
    expect(ctx.createMessageCalls).toHaveLength(0);
  });

  test("accepts the chat and skips storage encryption for its messages", async () => {
    const ctx = makeContext();
    await createSecretChat(ctx);

    const accepted = await acceptSecretChat(ctx);
    expect(accepted.status).toBe(200);
    expect(accepted.body).toEqual({ ok: true, initiatorPublicKey: INITIATOR_KEY });
    expect(ctx.acceptSecretChatCalls).toEqual([[CHAT_ID, RESPONDER_KEY]]);
    expect(ctx.events).toContainEqual({
      chatId: CHAT_ID,
      payload: {
        type: "secret_chat_state",
        chatId: CHAT_ID,
        state: "active",
        responderPublicKey: RESPONDER_KEY,
        initiatorPublicKey: INITIATOR_KEY,
      },
    });

    const res = await sendMessage(ctx);

    expect(res.status).toBe(200);
    expect(res.body.id).toBe(MSG_ID);
    expect(ctx.createMessageCalls).toHaveLength(1);
    expect(ctx.createMessageCalls[0][6]).toEqual({ skipStorageEncryption: true });
  });

  test("allows replies in a secret chat to a message in the same chat", async () => {
    const ctx = makeContext();
    await createSecretChat(ctx);
    await acceptSecretChat(ctx);

    const res = await sendMessage(ctx, { replyToMessageId: MSG_ID });

    expect(res.status).toBe(200);
    expect(ctx.createMessageCalls).toHaveLength(1);
  });

  test("rejects a secret chat reply to a message from another chat", async () => {
    const ctx = makeContext();
    await createSecretChat(ctx);
    await acceptSecretChat(ctx);
    const OTHER_CHAT_ID = "e0e0e0e0-f1f1-4a3a-b1b2-282828282828";
    const otherMsgId = "f0f0f0f0-a1a1-4b4b-c2c3-393939393939";
    ctx.messagesById.set(otherMsgId, { id: otherMsgId, chat_id: OTHER_CHAT_ID });

    const res = await sendMessage(ctx, { replyToMessageId: otherMsgId });

    expect(res.status).toBe(400);
    expect(ctx.createMessageCalls).toHaveLength(0);
  });

  test("rejects file uploads to a secret chat", async () => {
    const ctx = makeContext();
    await createSecretChat(ctx);
    await acceptSecretChat(ctx);

    const res = await request(ctx.app)
      .post("/api/messages/upload")
      .set(ctx.auth)
      .field("chatId", CHAT_ID)
      .field("username", "alice")
      .attach("files", Buffer.from("abc"), "a.txt");

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/secret/i);
  });

  test("sends a generic push body for secret chat messages", async () => {
    const ctx = makeContext();
    await createSecretChat(ctx);
    await acceptSecretChat(ctx);

    const res = await sendMessage(ctx);
    expect(res.status).toBe(200);

    // pushes[0] is the secret-chat-opened push from createSecretChat above.
    await vi.waitFor(() => expect(ctx.pushes).toHaveLength(2));
    expect(ctx.pushes[1].payload.title).toBe("Alice");
    expect(ctx.pushes[1].payload.body).toBe("New message");
    expect(ctx.pushes[1].payload.data).toEqual({ chatId: CHAT_ID });
  });

  test("a member can discard an active secret chat and sends are then rejected", async () => {
    const ctx = makeContext();
    await createSecretChat(ctx);
    await acceptSecretChat(ctx);

    const res = await request(ctx.app)
      .post(`/api/chats/secret/${CHAT_ID}/abandon`)
      .set(ctx.auth)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, state: "discarded" });
    expect(ctx.discardSecretChatCalls).toEqual([CHAT_ID]);
    expect(ctx.events).toContainEqual({
      chatId: CHAT_ID,
      payload: { type: "secret_chat_state", chatId: CHAT_ID, state: "discarded" },
    });

    const sent = await sendMessage(ctx);
    expect(sent.status).toBe(403);
    expect(ctx.createMessageCalls).toHaveLength(0);
  });

  test("rejects abandon by a non-member", async () => {
    const ctx = makeContext();
    await createSecretChat(ctx);
    ctx.memberIds.clear();

    const res = await request(ctx.app)
      .post(`/api/chats/secret/${CHAT_ID}/abandon`)
      .set(ctx.auth)
      .send({});
    expect(res.status).toBe(403);
    expect(ctx.discardSecretChatCalls).toHaveLength(0);
  });

  test("rejects acceptance by the chat initiator", async () => {
    const ctx = makeContext();
    ctx.chats.set(CHAT_ID, {
      id: CHAT_ID,
      type: "secret_dm",
      created_by_user_id: ALICE_ID,
    });
    ctx.state.value = "pending";

    const res = await acceptSecretChat(ctx, ctx.auth);

    expect(res.status).toBe(403);
    expect(ctx.acceptSecretChatCalls).toHaveLength(0);
    expect(ctx.events).not.toContainEqual(
      expect.objectContaining({
        payload: expect.objectContaining({ state: "active" }),
      }),
    );
  });

  test("deduplicates a retried secret send by clientRequestId", async () => {
    const ctx = makeContext();
    await createSecretChat(ctx);
    await acceptSecretChat(ctx);

    const first = await sendMessage(ctx, { clientRequestId: "retry-1" });
    const retry = await sendMessage(ctx, { clientRequestId: "retry-1" });

    expect(first.status).toBe(200);
    expect(first.body.deduped).toBe(false);
    expect(retry.status).toBe(200);
    expect(retry.body).toEqual({ id: MSG_ID, expiresAt: null, deduped: true });
    expect(ctx.createMessageCalls).toHaveLength(1);
  });

  test("rejects editing a message in a secret chat", async () => {
    const ctx = makeContext();
    await createSecretChat(ctx);
    await acceptSecretChat(ctx);

    const res = await request(ctx.app)
      .post("/api/messages/edit")
      .set(ctx.auth)
      .send({ chatId: CHAT_ID, username: "alice", messageId: MSG_ID, body: "edited" });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/secret/i);
  });

  test("rejects deleting a message in a secret chat", async () => {
    const ctx = makeContext();
    await createSecretChat(ctx);
    await acceptSecretChat(ctx);

    const res = await request(ctx.app)
      .post("/api/messages/delete")
      .set(ctx.auth)
      .send({ chatId: CHAT_ID, username: "alice", messageId: MSG_ID, scope: "self" });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/secret/i);
  });

  test("rejects forwarding from and to a secret chat", async () => {
    const ctx = makeContext();
    await createSecretChat(ctx);
    await acceptSecretChat(ctx);

    const from = await request(ctx.app)
      .post("/api/messages/forward")
      .set(ctx.auth)
      .send({
        username: "alice",
        sourceMessageId: MSG_ID,
        targetChatIds: [CHAT_ID],
        body: "forwarded",
      });
    expect(from.status).toBe(400);
    expect(from.body.error).toMatch(/secret/i);

    // Target direction: a normal-chat message forwarded into the secret chat.
    const NORMAL_CHAT_ID = "e0e0e0e0-f1f1-4a3a-b1b2-282828282828";
    ctx.chats.set(NORMAL_CHAT_ID, { id: NORMAL_CHAT_ID, type: "dm" });
    const normalMsgId = "f0f0f0f0-a1a1-4b4b-c2c3-393939393939";
    ctx.messagesById.set(normalMsgId, {
      id: normalMsgId,
      chat_id: NORMAL_CHAT_ID,
    });

    const to = await request(ctx.app)
      .post("/api/messages/forward")
      .set(ctx.auth)
      .send({
        username: "alice",
        sourceMessageId: normalMsgId,
        targetChatIds: [CHAT_ID],
        body: "forwarded",
      });
    expect(to.status).toBe(400);
    expect(to.body.error).toMatch(/secret/i);
  });

  test("rejects starting a secret chat with yourself", async () => {
    const ctx = makeContext();
    const res = await request(ctx.app)
      .post("/api/chats/secret")
      .set(ctx.auth)
      .send({ from: "alice", to: "alice", initiatorPublicKey: INITIATOR_KEY });

    expect(res.status).toBe(400);
    expect(ctx.createSecretChatCalls).toHaveLength(0);
  });

  test("rejects an initiator public key that is not base64 SPKI", async () => {
    const ctx = makeContext();
    const res = await request(ctx.app)
      .post("/api/chats/secret")
      .set(ctx.auth)
      .send({ from: "alice", to: "bob", initiatorPublicKey: "not-base64!!" });

    expect(res.status).toBe(400);
    expect(ctx.createSecretChatCalls).toHaveLength(0);
  });

  test("rejects a responder public key that is too short to be SPKI", async () => {
    const ctx = makeContext();
    await createSecretChat(ctx);
    const res = await request(ctx.app)
      .post(`/api/chats/secret/${CHAT_ID}/accept`)
      .set(ctx.bobAuth)
      .send({ responderPublicKey: Buffer.from("tiny").toString("base64") });

    expect(res.status).toBe(400);
    expect(ctx.acceptSecretChatCalls).toHaveLength(0);
  });

  test("returns 409 when a concurrent accept updated no row", async () => {
    const ctx = makeContext();
    await createSecretChat(ctx);
    ctx.setAcceptResult(0);

    const res = await acceptSecretChat(ctx);

    expect(res.status).toBe(409);
    expect(ctx.acceptSecretChatCalls).toEqual([[CHAT_ID, RESPONDER_KEY]]);
    expect(ctx.events).not.toContainEqual(
      expect.objectContaining({
        payload: expect.objectContaining({ state: "active" }),
      }),
    );
  });

  test("destroys a secret chat for both members and emits chat_deleted", async () => {
    const ctx = makeContext();
    await createSecretChat(ctx);

    const res = await request(ctx.app)
      .post(`/api/chats/secret/${CHAT_ID}/destroy`)
      .set(ctx.auth)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(ctx.deletedChatIds).toEqual([CHAT_ID]);
    expect(ctx.sseEvents).toContainEqual({
      username: "alice",
      payload: { type: "chat_deleted", chatId: CHAT_ID },
    });
    expect(ctx.sseEvents).toContainEqual({
      username: "bob",
      payload: { type: "chat_deleted", chatId: CHAT_ID },
    });
    expect(ctx.events).toContainEqual({
      chatId: CHAT_ID,
      payload: { type: "chat_deleted", chatId: CHAT_ID },
    });
  });

  test("rejects destroy by a non-member", async () => {
    const ctx = makeContext();
    await createSecretChat(ctx);
    ctx.memberIds.clear();

    const res = await request(ctx.app)
      .post(`/api/chats/secret/${CHAT_ID}/destroy`)
      .set(ctx.auth)
      .send({});

    expect(res.status).toBe(403);
    expect(ctx.deletedChatIds).toHaveLength(0);
  });

  test("rejects destroy of a non-secret chat", async () => {
    const ctx = makeContext();
    ctx.chats.set(CHAT_ID, {
      id: CHAT_ID,
      type: "dm",
      created_by_user_id: ALICE_ID,
    });

    const res = await request(ctx.app)
      .post(`/api/chats/secret/${CHAT_ID}/destroy`)
      .set(ctx.auth)
      .send({});

    expect(res.status).toBe(400);
    expect(ctx.deletedChatIds).toHaveLength(0);
  });

  test("resolves the chat only once when deleting a message for everyone", async () => {
    const ctx = makeContext();
    ctx.chats.set(CHAT_ID, { id: CHAT_ID, type: "dm" });
    ctx.messagesById.set(MSG_ID, {
      id: MSG_ID,
      chat_id: CHAT_ID,
      user_id: ALICE_ID,
    });
    ctx.findChatByIdCalls.length = 0;

    const res = await request(ctx.app)
      .post("/api/messages/delete")
      .set(ctx.auth)
      .send({
        chatId: CHAT_ID,
        username: "alice",
        messageId: MSG_ID,
        scope: "everyone",
      });

    expect(res.status).toBe(200);
    expect(ctx.findChatByIdCalls).toEqual([CHAT_ID]);
  });
});

describe("SECRET_CHAT=false", () => {
  test("rejects creating a secret chat", async () => {
    const ctx = makeContext({ SECRET_CHAT: false });
    const res = await createSecretChat(ctx);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/disabled/i);
    expect(ctx.createSecretChatCalls).toHaveLength(0);
  });

  test("rejects accepting a pending secret chat created while enabled", async () => {
    const ctx = makeContext({ SECRET_CHAT: false });
    ctx.chats.set(CHAT_ID, {
      id: CHAT_ID,
      type: "secret_dm",
      created_by_user_id: ALICE_ID,
    });
    ctx.state.value = "pending";
    const res = await acceptSecretChat(ctx);
    expect(res.status).toBe(403);
    expect(ctx.acceptSecretChatCalls).toHaveLength(0);
  });

  test("existing secret chats keep working: send and destroy still succeed", async () => {
    const ctx = makeContext({ SECRET_CHAT: false });
    ctx.chats.set(CHAT_ID, {
      id: CHAT_ID,
      type: "secret_dm",
      created_by_user_id: ALICE_ID,
    });
    ctx.state.value = "active";

    const sendRes = await sendMessage(ctx);
    expect(sendRes.status).toBe(200);

    const destroyRes = await request(ctx.app)
      .post(`/api/chats/secret/${CHAT_ID}/destroy`)
      .set(ctx.auth)
      .send({});
    expect(destroyRes.status).toBe(200);
    expect(ctx.deletedChatIds).toEqual([CHAT_ID]);
  });
});
