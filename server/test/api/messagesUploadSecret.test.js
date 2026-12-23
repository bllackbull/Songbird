import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import request from "supertest";
import realFs from "node:fs";
import realPath from "node:path";
import os from "node:os";
import { makeApp } from "../helpers/makeApp.js";
import { createStorageEncryption } from "../../lib/storageEncryption.js";
import { RemoteStorageProvider } from "../../lib/storage/RemoteStorageProvider.js";

const SECRET_CHAT_ID = "c0c0c0c0-d1d1-4e2e-af3f-060606060606";
const TOKEN = "secret-upload-token";

function makeCtx({ chatType = "secret_dm", deps = {} } = {}) {
  const capturedFiles = [];
  const bodies = [];
  const enqueueVideoTranscodeJob = vi.fn();
  const ctx = makeApp({
    deps: {
      isMember: () => true,
      findChatById: () => ({ id: SECRET_CHAT_ID, type: chatType, name: "chat" }),
      emitChatEvent: () => {},
      emitSseEvent: () => {},
      enqueueVideoTranscodeJob,
      createOrReuseMessage: (_chatId, _userId, body) => {
        bodies.push(body);
        return { id: "11111111-2222-4333-8444-555555555555", deduped: false };
      },
      createMessageFiles: (msgId, rows) => {
        const inserted = rows.map((row, idx) => ({
          id: 100 + idx,
          message_id: msgId,
          storage_key: row.storageKey,
          stored_name: row.storedName,
          mime_type: row.mimeType,
          processing_status: row.processingStatus || "ready",
        }));
        capturedFiles.push(...rows.map((r) => ({ ...r })));
        return inserted;
      },
      listMessageFilesByMessageIds: () => [],
      MESSAGE_FILE_LIMITS: {
        maxFiles: 10,
        maxFileSizeBytes: 50 * 1024 * 1024,
        maxTotalBytes: 100 * 1024 * 1024,
      },
      ...deps,
    },
  });
  const userId = ctx.userStore.createUser("alice", "hash", "Alice", null, "#10b981");
  ctx.sessionStore.createSession(userId, TOKEN);
  return { ctx, cookie: `sid=${TOKEN}`, capturedFiles, bodies, enqueueVideoTranscodeJob };
}

const markedVideo = {
  storageKey: "uploads/messages/abc123.enc",
  originalName: "secret-clip.mp4",
  mimeType: "video/mp4",
  sizeBytes: 4096,
  widthPx: 1920,
  heightPx: 1080,
  durationSeconds: 12,
  blurhash: "leaky-blurhash",
  waveform: "[1,2,3]",
  thumbStorageKey: "uploads/thumbs/leaky.jpg",
  encryptionType: "e2ee",
};

describe("POST /api/messages/upload secret e2ee branch", () => {
  test("secret chat + marked presigned file stores forced opaque ready e2ee row, no worker, body untouched", async () => {
    const { ctx, cookie, capturedFiles, bodies, enqueueVideoTranscodeJob } = makeCtx();
    const envelope = "sb-sec-v1:envelope-payload";
    const res = await request(ctx.app)
      .post("/api/messages/upload")
      .set("Cookie", [cookie])
      .send({
        chatId: SECRET_CHAT_ID,
        username: "alice",
        body: envelope,
        storageKeys: [markedVideo],
      });

    expect(res.status).toBe(200);
    expect(capturedFiles).toHaveLength(1);
    const row = capturedFiles[0];
    expect(row.mimeType).toBe("application/octet-stream");
    expect(row.originalName).toBe("encrypted.bin");
    expect(row.kind).toBe("document");
    expect(row.processingStatus).toBe("ready");
    expect(row.encryptionType).toBe("e2ee");
    expect(row.widthPx).toBeNull();
    expect(row.heightPx).toBeNull();
    expect(row.durationSeconds).toBeNull();
    expect(row.blurhash).toBeNull();
    expect(row.waveform).toBeNull();
    expect(row.thumbStorageKey).toBeNull();
    expect(row.storedName.endsWith(".enc")).toBe(true);
    expect(row.storedName).not.toContain(".mp4");
    expect(row.storageKey).toBe("uploads/messages/abc123.enc");
    expect(enqueueVideoTranscodeJob).not.toHaveBeenCalled();
    expect(bodies[0]).toBe(envelope);
    expect(res.body.files[0].name).toBe("encrypted.bin");
    expect(res.body.files[0].mimeType).toBe("application/octet-stream");
  });

  test("secret chat + unmarked presigned file is rejected with existing copy", async () => {
    const { ctx, cookie, capturedFiles } = makeCtx();
    const { encryptionType, ...unmarked } = markedVideo;
    const res = await request(ctx.app)
      .post("/api/messages/upload")
      .set("Cookie", [cookie])
      .send({
        chatId: SECRET_CHAT_ID,
        username: "alice",
        body: "sb-sec-v1:envelope-payload",
        storageKeys: [unmarked],
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Files are not supported in secret chats.");
    expect(capturedFiles).toHaveLength(0);
  });

  test("secret chat + top-level encryptionType only (entries unmarked or mixed) is rejected", async () => {
    const { ctx, cookie, capturedFiles } = makeCtx();
    const { encryptionType, ...unmarked } = markedVideo;

    const unmarkedRes = await request(ctx.app)
      .post("/api/messages/upload")
      .set("Cookie", [cookie])
      .send({
        chatId: SECRET_CHAT_ID,
        username: "alice",
        body: "sb-sec-v1:envelope-payload",
        encryptionType: "e2ee",
        storageKeys: [unmarked],
      });
    expect(unmarkedRes.status).toBe(400);
    expect(unmarkedRes.body.error).toBe("Files are not supported in secret chats.");

    const mixedRes = await request(ctx.app)
      .post("/api/messages/upload")
      .set("Cookie", [cookie])
      .send({
        chatId: SECRET_CHAT_ID,
        username: "alice",
        body: "sb-sec-v1:envelope-payload",
        encryptionType: "e2ee",
        storageKeys: [markedVideo, { ...unmarked, storageKey: "uploads/messages/def456.enc" }],
      });
    expect(mixedRes.status).toBe(400);
    expect(mixedRes.body.error).toBe("Files are not supported in secret chats.");
    expect(capturedFiles).toHaveLength(0);
  });

  test("secret chat + marked files + editMessageId is rejected and stores nothing", async () => {
    const { ctx, cookie, capturedFiles, bodies } = makeCtx();
    const res = await request(ctx.app)
      .post("/api/messages/upload")
      .set("Cookie", [cookie])
      .send({
        chatId: SECRET_CHAT_ID,
        username: "alice",
        body: "sb-sec-v1:envelope-payload",
        editMessageId: "99999999-8888-4777-8666-555555555555",
        storageKeys: [markedVideo],
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Messages in secret chats cannot be edited.");
    expect(capturedFiles).toHaveLength(0);
    expect(bodies).toHaveLength(0);
  });

  test("secret chat + mixed marks is rejected", async () => {
    const { ctx, cookie, capturedFiles } = makeCtx();
    const { encryptionType, ...unmarked } = markedVideo;
    const res = await request(ctx.app)
      .post("/api/messages/upload")
      .set("Cookie", [cookie])
      .send({
        chatId: SECRET_CHAT_ID,
        username: "alice",
        body: "sb-sec-v1:envelope-payload",
        storageKeys: [markedVideo, { ...unmarked, storageKey: "uploads/messages/def456.enc" }],
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Files are not supported in secret chats.");
    expect(capturedFiles).toHaveLength(0);
  });

  test("non-secret chat + marked file gets no dangerous-type bypass and mints no e2ee row", async () => {
    const { ctx, cookie, capturedFiles } = makeCtx({
      chatType: "group",
      deps: { isDangerousUploadFile: (name) => String(name).endsWith(".exe") },
    });

    const dangerous = await request(ctx.app)
      .post("/api/messages/upload")
      .set("Cookie", [cookie])
      .send({
        chatId: SECRET_CHAT_ID,
        username: "alice",
        body: "hello",
        storageKeys: [
          {
            storageKey: "uploads/messages/evil.enc",
            originalName: "malware.exe",
            mimeType: "application/octet-stream",
            sizeBytes: 100,
            encryptionType: "e2ee",
          },
        ],
      });
    expect(dangerous.status).toBe(400);
    expect(dangerous.body.error).toMatch(/security reasons/);
    expect(capturedFiles).toHaveLength(0);

    const normal = await request(ctx.app)
      .post("/api/messages/upload")
      .set("Cookie", [cookie])
      .send({
        chatId: SECRET_CHAT_ID,
        username: "alice",
        body: "hello",
        storageKeys: [
          {
            storageKey: "uploads/messages/note.png",
            originalName: "note.png",
            mimeType: "image/png",
            sizeBytes: 100,
            encryptionType: "e2ee",
          },
        ],
      });
    expect(normal.status).toBe(200);
    expect(capturedFiles).toHaveLength(1);
    expect(capturedFiles[0].encryptionType).not.toBe("e2ee");
    expect(capturedFiles[0].mimeType).toBe("image/png");
    expect(capturedFiles[0].originalName).toBe("note.png");
  });

  test("secret envelope body up to 65536 accepted; 70000 rejected; non-secret over MESSAGE_MAX_CHARS still rejected", async () => {
    const ok = makeCtx();
    const resOk = await request(ok.ctx.app)
      .post("/api/messages/upload")
      .set("Cookie", [ok.cookie])
      .send({
        chatId: SECRET_CHAT_ID,
        username: "alice",
        body: "sb-sec-v1:" + "x".repeat(5000),
        storageKeys: [markedVideo],
      });
    expect(resOk.status).toBe(200);

    const tooBig = makeCtx();
    const resBig = await request(tooBig.ctx.app)
      .post("/api/messages/upload")
      .set("Cookie", [tooBig.cookie])
      .send({
        chatId: SECRET_CHAT_ID,
        username: "alice",
        body: "sb-sec-v1:" + "x".repeat(70000),
        storageKeys: [markedVideo],
      });
    expect(resBig.status).toBe(400);
    expect(tooBig.capturedFiles).toHaveLength(0);

    const plain = makeCtx({ chatType: "group" });
    const resPlain = await request(plain.ctx.app)
      .post("/api/messages/upload")
      .set("Cookie", [plain.cookie])
      .send({
        chatId: SECRET_CHAT_ID,
        username: "alice",
        body: "sb-sec-v1:" + "x".repeat(5000),
        storageKeys: [{ ...markedVideo, storageKey: "uploads/messages/abc123.mp4" }],
      });
    expect(resPlain.status).toBe(400);
  });

  describe("local multipart", () => {
    let tmpDir;
    let ciphertext;
    let storedPath;

    afterEach(() => {
      delete process.env.STORAGE_ENCRYPTION_KEY;
      if (tmpDir) realFs.rmSync(tmpDir, { recursive: true, force: true });
    });

    function makeLocalCtx(chatType, fileMeta) {
      tmpDir = realFs.mkdtempSync(realPath.join(os.tmpdir(), "sb-secret-upload-"));
      ciphertext = Buffer.from("client-ciphertext-bytes-not-storage-wrapped");
      storedPath = realPath.join(tmpDir, "enc-upload.bin");
      process.env.STORAGE_ENCRYPTION_KEY = "test-encryption-key-for-repro";
      const storageEncryption = createStorageEncryption({
        fsImpl: realFs,
        pathImpl: realPath,
      });
      const uploadFiles = {
        array: () => (req, _res, next) => {
          realFs.writeFileSync(storedPath, ciphertext);
          req.files = [
            {
              originalname: "photo.png",
              mimetype: "image/png",
              filename: "enc-upload.bin",
              path: storedPath,
              size: ciphertext.length,
            },
          ];
          // Stub multer never parses the multipart body: inject fields as
          // sibling tests do.
          req.body = req.body || {};
          req.body.chatId = SECRET_CHAT_ID;
          req.body.username = "alice";
          req.body.body = "sb-sec-v1:envelope-payload";
          req.body.fileMeta = JSON.stringify(fileMeta);
          next();
        },
      };
      return makeCtx({
        chatType,
        deps: {
          fs: realFs,
          path: realPath,
          uploadRootDir: tmpDir,
          storageEncryption,
          uploadFiles,
          parseUploadFileMetadata: (raw) => {
            try {
              const p = JSON.parse(String(raw || "[]"));
              return Array.isArray(p) ? p : [];
            } catch {
              return [];
            }
          },
        },
      });
    }

    test("secret + marked local file stores opaque row and bytes exactly as uploaded", async () => {
      const { ctx, cookie, capturedFiles } = makeLocalCtx("secret_dm", [
        {
          originalName: "photo.png",
          mimeType: "image/png",
          width: 800,
          height: 600,
          durationSeconds: 3,
          encryptionType: "e2ee",
        },
      ]);
      const res = await request(ctx.app)
        .post("/api/messages/upload")
        .set("Cookie", [cookie])
        .attach("files", ciphertext, "encrypted.bin");

      expect(res.status).toBe(200);
      expect(capturedFiles).toHaveLength(1);
      const row = capturedFiles[0];
      expect(row.mimeType).toBe("application/octet-stream");
      expect(row.originalName).toBe("encrypted.bin");
      expect(row.encryptionType).toBe("e2ee");
      expect(row.processingStatus).toBe("ready");
      expect(row.widthPx).toBeNull();
      expect(row.heightPx).toBeNull();
      expect(row.durationSeconds).toBeNull();
      // No storage-encryption wrapper: on-disk bytes are the uploaded ciphertext.
      expect(realFs.readFileSync(storedPath).equals(ciphertext)).toBe(true);
    });

    test("secret + unmarked local file is rejected", async () => {
      const { ctx, cookie, capturedFiles } = makeLocalCtx("secret_dm", [
        { originalName: "photo.png", mimeType: "image/png" },
      ]);
      const res = await request(ctx.app)
        .post("/api/messages/upload")
        .set("Cookie", [cookie])
        .attach("files", ciphertext, "photo.png");

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Files are not supported in secret chats.");
      expect(capturedFiles).toHaveLength(0);
    });
  });

  test("download of an e2ee remote row proxies ciphertext without server-side decryption", async () => {
    const provider = new RemoteStorageProvider({
      STORAGE_BUCKET: "test-bucket",
      STORAGE_REGION: "us-east-1",
      STORAGE_ACCESS_KEY_ID: "test-key",
      STORAGE_SECRET_ACCESS_KEY: "test-secret",
    });
    const getDownloadUrl = vi.fn(async (key) => `https://cdn.example.com/${key}`);
    provider.getDownloadUrl = getDownloadUrl;
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      arrayBuffer: async () => new TextEncoder().encode("ciphertext-bytes").buffer,
    }));
    const fileRecord = {
      id: "file-e2ee-1",
      chat_id: SECRET_CHAT_ID,
      message_id: "11111111-2222-4333-8444-555555555555",
      storage_driver: "remote",
      storage_key: "uploads/messages/abc123.enc",
      stored_name: "abc123.enc",
      mime_type: "application/octet-stream",
      encryption_type: "e2ee",
    };
    const { ctx, cookie } = makeCtx({
      deps: {
        storageProvider: provider,
        fetchImpl,
        fetch: fetchImpl,
        findMessageFileById: (id) => (String(id) === fileRecord.id ? fileRecord : null),
      },
    });

    const res = await request(ctx.app)
      .get(`/api/uploads/file/${fileRecord.id}`)
      .set("Cookie", [cookie]);

    expect(res.status).toBe(200);
    expect(res.body.toString()).toBe("ciphertext-bytes");
    expect(fetchImpl).toHaveBeenCalledWith("https://cdn.example.com/uploads/messages/abc123.enc");
  });

  test("GET /api/messages hydrates an e2ee file with its storageKey", async () => {
    const messageId = "22222222-3333-4444-8555-666666666666";
    const { ctx, cookie } = makeCtx({
      deps: {
        getMessages: () => ({
          messages: [
            {
              id: messageId,
              chat_id: SECRET_CHAT_ID,
              user_id: 2,
              username: "bob",
              body: "sb-sec-v1:envelope-payload",
              created_at: "2026-12-19T10:00:00.000Z",
            },
          ],
          hasMore: false,
        }),
        getMessageReadByUser: () => [],
        listMessageFilesByMessageIds: () => [
          {
            id: 100,
            message_id: messageId,
            kind: "document",
            original_name: "encrypted.bin",
            mime_type: "application/octet-stream",
            size_bytes: 10,
            width_px: null,
            height_px: null,
            duration_seconds: null,
            storage_key: "uploads/messages/abc123.enc",
            stored_name: "abc123.enc",
            thumb_storage_key: null,
            processing_status: "ready",
            encryption_type: "e2ee",
          },
        ],
      },
    });

    const res = await request(ctx.app)
      .get("/api/messages")
      .set("Cookie", [cookie])
      .query({ chatId: SECRET_CHAT_ID, username: "alice" });

    expect(res.status).toBe(200);
    const file = res.body.messages[0].files[0];
    expect(file.storageKey).toBe("uploads/messages/abc123.enc");
    expect(file.storageKey.endsWith(".enc")).toBe(true);
  });
});
