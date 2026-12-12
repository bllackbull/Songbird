import { describe, test, expect } from "vitest";
import request from "supertest";
import { makeApp, makeUserStore } from "../helpers/makeApp.js";

const ALICE_ID = "a0a0a0a0-b1b1-4c2c-8d3d-e4e4e4e4e4e4";
const BOB_ID = "b0b0b0b0-c1c1-4d2d-9e3e-f5f5f5f5f5f5";
const CHAT_ID = "c0c0c0c0-d1d1-4e2e-af3f-060606060606";
const MSG_ID = "d0d0d0d0-e1e1-4f2f-b040-171717171717";
const INITIATOR_KEY = Buffer.from("initiator key").toString("base64");
const RESPONDER_KEY = Buffer.from("responder key").toString("base64");

function makeContext() {
  const chats = new Map();
  const state = { value: null };
  const createSecretChatCalls = [];
  const acceptSecretChatCalls = [];
  const createMessageCalls = [];
  const events = [];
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
    isMember: () => true,
    findChatById: (id) => {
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
      chats.set(CHAT_ID, { id: CHAT_ID, type: "secret_dm" });
      state.value = "pending";
      return CHAT_ID;
    },
    acceptSecretChat: async (chatId, key) => {
      acceptSecretChatCalls.push([chatId, key]);
      state.value = "active";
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
    listChatMembers: () => [{ id: BOB_ID, username: "bob" }],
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

  const { app, sessionStore } = makeApp({ userStore, deps });
  sessionStore.createSession(ALICE_ID, "sid-alice");
  const auth = { Cookie: "sid=sid-alice" };

  return {
    app,
    auth,
    chats,
    state,
    createSecretChatCalls,
    acceptSecretChatCalls,
    createMessageCalls,
    events,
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

async function acceptSecretChat(ctx) {
  return request(ctx.app)
    .post(`/api/chats/secret/${CHAT_ID}/accept`)
    .set(ctx.auth)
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

  test("rejects replies in a secret chat", async () => {
    const ctx = makeContext();
    await createSecretChat(ctx);
    await acceptSecretChat(ctx);

    const res = await sendMessage(ctx, { replyToMessageId: MSG_ID });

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

    await ctx.pushCalled;
    expect(ctx.pushes).toHaveLength(1);
    expect(ctx.pushes[0].payload.title).toBe("Alice");
    expect(ctx.pushes[0].payload.body).toBe("New message");
    expect(ctx.pushes[0].payload.data).toEqual({ chatId: CHAT_ID });
  });

  test("rejects acceptance by the chat initiator", async () => {
    const ctx = makeContext();
    ctx.chats.set(CHAT_ID, {
      id: CHAT_ID,
      type: "secret_dm",
      created_by_user_id: ALICE_ID,
    });
    ctx.state.value = "pending";

    const res = await acceptSecretChat(ctx);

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
});
