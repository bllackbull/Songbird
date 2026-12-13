import { describe, test, expect } from "vitest";
import request from "supertest";
import { makeApp } from "../helpers/makeApp.js";

const NORMAL_CHAT_ID = "11111111-1111-4111-8111-111111111111";
const SECRET_CHAT_ID = "22222222-2222-4222-8222-222222222222";
const MSG_ID = "33333333-3333-4333-8333-333333333333";

const presignPayload = {
  filename: "note.png",
  contentType: "image/png",
  fileSize: 1024,
  messageId: MSG_ID,
};

function makeContext({
  messageChatId = NORMAL_CHAT_ID,
  chatType = "dm",
  member = true,
  messageExists = true,
} = {}) {
  const ctx = makeApp({
    deps: {
      findMessageById: () =>
        messageExists ? { id: MSG_ID, chat_id: messageChatId } : null,
      findChatById: (id) => ({ id, type: chatType }),
      isMember: () => member,
    },
  });
  const userId = ctx.userStore.createUser(
    "presigner",
    "pass",
    "Presigner",
    null,
    "#10b981",
  );
  const token = `presign-secret-token-${Math.random().toString(36).slice(2)}`;
  ctx.sessionStore.createSession(userId, token);
  return { ctx, cookie: `sid=${token}` };
}

describe("POST /api/uploads/presign messageId guard", () => {
  test("rejects a messageId that does not resolve", async () => {
    const { ctx, cookie } = makeContext({ messageExists: false });
    const res = await request(ctx.app)
      .post("/api/uploads/presign")
      .set("Cookie", [cookie])
      .send(presignPayload);

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/message/i);
  });

  test("rejects a message in a chat the caller is not a member of", async () => {
    const { ctx, cookie } = makeContext({ member: false });
    const res = await request(ctx.app)
      .post("/api/uploads/presign")
      .set("Cookie", [cookie])
      .send(presignPayload);

    expect(res.status).toBe(403);
  });

  test("rejects a message in a secret chat", async () => {
    const { ctx, cookie } = makeContext({
      messageChatId: SECRET_CHAT_ID,
      chatType: "secret_dm",
    });
    const res = await request(ctx.app)
      .post("/api/uploads/presign")
      .set("Cookie", [cookie])
      .send(presignPayload);

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/secret/i);
  });

  test("allows presign for a normal chat message the caller can access", async () => {
    const { ctx, cookie } = makeContext();
    const res = await request(ctx.app)
      .post("/api/uploads/presign")
      .set("Cookie", [cookie])
      .send(presignPayload);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });
});
