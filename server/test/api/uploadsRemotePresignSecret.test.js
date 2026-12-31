import { describe, test, expect, vi } from "vitest";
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
  deps = {},
} = {}) {
  const capturedFiles = [];
  const ctx = makeApp({
    deps: {
      findMessageById: () =>
        messageExists ? { id: MSG_ID, chat_id: messageChatId } : null,
      findChatById: (id) => ({ id, type: chatType }),
      isMember: () => member,
      createMessageFiles: (msgId, files) => {
        const inserted = files.map((f, idx) => {
          const record = { id: 900 + idx, message_id: msgId, ...f };
          capturedFiles.push(record);
          return record;
        });
        return inserted;
      },
      ...deps,
    },
  });
  const userId = ctx.userStore.createUser(
    `presigner-${Math.random().toString(36).slice(2, 8)}`,
    "pass",
    "Presigner",
    null,
    "#10b981",
  );
  const token = `presign-secret-token-${Math.random().toString(36).slice(2)}`;
  ctx.sessionStore.createSession(userId, token);
  return { ctx, cookie: `sid=${token}`, capturedFiles };
}

const markedPayload = {
  ...presignPayload,
  encryptionType: "e2ee",
  width: 800,
  height: 600,
  duration: 12,
  blurhash: "secret-blurhash",
  clientWebpThumbBase64: "data:image/webp;base64,thumb",
  waveform: "[1,2,3]",
};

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

  test("rejects a message in a secret chat without e2ee marking", async () => {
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

  test("allows e2ee-marked presign for a secret chat message with forced opaque row", async () => {
    const { ctx, cookie, capturedFiles } = makeContext({
      messageChatId: SECRET_CHAT_ID,
      chatType: "secret_dm",
    });
    const res = await request(ctx.app)
      .post("/api/uploads/presign")
      .set("Cookie", [cookie])
      .send(markedPayload);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.storageKey).toBeDefined();
    expect(res.body.storageKey.endsWith(".enc")).toBe(true);
    expect(res.body.storageKey).not.toContain(".png");
    expect(res.body.fileId).toBeDefined();

    expect(capturedFiles).toHaveLength(1);
    const row = capturedFiles[0];
    expect(row.mimeType).toBe("application/octet-stream");
    expect(row.encryptionType).toBe("e2ee");
    expect(row.processingStatus).toBe("ready");
    expect(row.widthPx).toBeNull();
    expect(row.heightPx).toBeNull();
    expect(row.durationSeconds).toBeNull();
    expect(row.blurhash).toBeNull();
    expect(row.waveform).toBeNull();
    expect(row.originalName).toBe("encrypted.bin");
    expect(row.kind).toBe("document");
    expect(row.storageKey.endsWith(".enc")).toBe(true);
    expect(row.storageKey).not.toContain(".png");
  });

  test("e2ee mark on a non-secret chat does not force opaque fields", async () => {
    const { ctx, cookie, capturedFiles } = makeContext();
    const res = await request(ctx.app)
      .post("/api/uploads/presign")
      .set("Cookie", [cookie])
      .send(markedPayload);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.storageKey.endsWith(".png")).toBe(true);

    expect(capturedFiles).toHaveLength(1);
    const row = capturedFiles[0];
    expect(row.mimeType).toBe("image/png");
    expect(row.kind).toBe("image");
    expect(row.originalName).toBe("note.png");
    expect(row.widthPx).toBe(800);
    expect(row.heightPx).toBe(600);
    expect(row.durationSeconds).toBe(12);
    expect(row.processingStatus).toBe("pending");
    expect(row.blurhash).toBeTruthy();
    expect(row.waveform).toBeTruthy();
    // Only the secret branch may mint e2ee rows: a client "e2ee" mark in a
    // non-secret chat must not be stored (falls back to the default chain).
    expect(row.encryptionType).not.toBe("e2ee");
    expect(row.encryptionType).toBe("remote");
  });

  test("/api/uploads/complete is a no-op ready for an e2ee row and never dispatches the worker", async () => {
    const fileId = "44444444-4444-4444-8444-444444444444";
    const fileRecord = {
      id: fileId,
      message_id: null,
      storage_driver: "s3",
      storage_key: "uploads/messages/encrypted.enc",
      mime_type: "video/mp4",
      stored_name: "encrypted.enc",
      encryption_type: "e2ee",
      processing_status: "pending",
    };
    const adminRun = vi.fn();
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 202 }));
    const { ctx, cookie } = makeContext({
      deps: {
        storageProcessingMode: "remote",
        mediaWorkerUrl: "https://media-worker.example.com",
        workerUrl: "https://media-worker.example.com",
        fetchImpl,
        findMessageFileById: (id) => (String(id) === fileId ? fileRecord : null),
        adminGetRow: () => null,
        adminRun,
        adminSave: () => {},
      },
    });

    const res = await request(ctx.app)
      .post("/api/uploads/complete")
      .set("Cookie", [cookie])
      .send({ fileId, storageKey: "uploads/messages/encrypted.enc" });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.fileId).toBe(fileId);
    expect(res.body.status).toBe("ready");
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(adminRun).toHaveBeenCalled();
    const [sql, params] = adminRun.mock.calls[0];
    expect(String(sql)).toContain("chat_message_files");
    expect(params).toContain("ready");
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
