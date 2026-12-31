import crypto from "node:crypto";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import rateLimit from "express-rate-limit";
import { storageEncryption as defaultStorageEncryption } from "../lib/storageEncryption.js";
import { dbKnex } from "../db/knex.js";
import { dispatchMediaWorkerJob } from "../lib/mediaWorker.js";
import { ensureBucketCorsForRequest } from "../lib/bucketCors.js";
import { resolveWebhookCallbackUrl } from "../lib/webhookUrl.js";
import { resolveThumbUrl, isAppEncryptedType } from "../lib/thumbUrl.js";
import { readEnvBool } from "../settings/env.js";
import { isSecretChat } from "../lib/chatTypes.js";

export function registerRemoteUploadRoutes(app, deps) {
  const {
    storageProvider,
    mediaQueueManager,
    adminGetRow,
    adminRun,
    adminSave,
    getSession,
    createMessageFiles,
    findMessageById,
    findMessageFileById,
    findChatById,
    emitChatEvent,
    recordPendingPresignedUpload,
    isPendingUploadOwner,
    storageProcessingMode = "auto",
    s3ProcessingMode = "auto",
    webhookSecret,
    workerUrl =
      deps.workerUrl ||
      deps.mediaWorkerUrl ||
      process.env.WORKER_URL ||
      process.env.MEDIA_WORKER_URL ||
      null,
    mediaWorkerUrl =
      deps.workerUrl ||
      deps.mediaWorkerUrl ||
      process.env.WORKER_URL ||
      process.env.MEDIA_WORKER_URL ||
      null,
    requireSession,
    getSessionFromRequest,
    isMember,
    storageEncryption = defaultStorageEncryption,
    enqueueVideoTranscodeJob = deps.enqueueVideoTranscodeJob,
    listMessageFilesByMessageIds = deps.listMessageFilesByMessageIds,
    ALLOWED_AVATAR_MIME_TYPES = deps.ALLOWED_AVATAR_MIME_TYPES,
    AVATAR_FILE_LIMITS = deps.AVATAR_FILE_LIMITS,
  } = deps;

  function toSql(builder, p = []) {
    if (builder && typeof builder.toSQL === "function") {
      const c = builder.toSQL();
      return { sql: c.sql, params: c.bindings || [] };
    }
    return { sql: builder, params: p };
  }

  const callAdminGetRow = (builder, p) => {
    const { sql, params } = toSql(builder, p);
    return adminGetRow(sql, params);
  };
  const callAdminRun = (builder, p) => {
    const { sql, params } = toSql(builder, p);
    return adminRun(sql, params);
  };

  const parseCookies = (cookieHeader = "") => {
    const list = {};
    cookieHeader.split(";").forEach((cookie) => {
      const parts = cookie.split("=");
      if (parts.length >= 2) {
        list[parts.shift().trim()] = decodeURIComponent(parts.join("=").trim());
      }
    });
    return list;
  };

  const authenticateSession = async (req, res) => {
    if (typeof requireSession === "function") {
      return await requireSession(req, res);
    }
    let session = null;
    if (typeof getSessionFromRequest === "function") {
      const rawSession = getSessionFromRequest(req);
      session = rawSession && typeof rawSession.then === "function" ? await rawSession : rawSession;
    } else if (typeof getSession === "function") {
      const cookies = parseCookies(req.headers.cookie || "");
      const token =
        cookies.sid || req.headers.authorization?.replace(/^Bearer\s+/i, "");
      const rawSession = getSession(token);
      session = rawSession && typeof rawSession.then === "function" ? await rawSession : rawSession;
    }
    if (!session) {
      res.status(401).json({ error: "Not authenticated." });
      return null;
    }
    return session;
  };

  const presignRateLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) =>
      res.status(429).json({ error: "Too many upload requests. Please slow down." }),
  });

  // POST /api/uploads/presign
  app.post("/api/uploads/presign", presignRateLimiter, async (req, res) => {
    const session = await authenticateSession(req, res);
    if (!session) return;

    // A presign tied to a message must not expose uploads for a chat the
    // caller cannot access, nor attach unencrypted files to secret chats.
    // E2EE-marked uploads to secret chats proceed with forced opaque rows.
    let isE2eeSecret = false;
    if (req.body?.messageId) {
      const rawMessage = typeof findMessageById === "function"
        ? findMessageById(req.body.messageId)
        : null;
      const message =
        rawMessage && typeof rawMessage.then === "function"
          ? await rawMessage
          : rawMessage;
      if (!message) {
        return res.status(400).json({ error: "Message not found." });
      }

      const messageChatId = message.chat_id || message.chatId || null;
      const rawMember =
        typeof isMember === "function"
          ? isMember(messageChatId, session.id ?? session.userId)
          : false;
      const member =
        rawMember && typeof rawMember.then === "function"
          ? await rawMember
          : rawMember;
      if (!member) {
        return res.status(403).json({ error: "Not a member of this chat." });
      }

      const rawChat = typeof findChatById === "function"
        ? findChatById(messageChatId)
        : null;
      const chat =
        rawChat && typeof rawChat.then === "function" ? await rawChat : rawChat;
      const isE2eeMark =
        String(req.body?.encryptionType || "").toLowerCase() === "e2ee";
      if (isSecretChat(chat) && !isE2eeMark) {
        return res
          .status(400)
          .json({ error: "Files are not supported in secret chats." });
      }
      if (isSecretChat(chat) && isE2eeMark) {
        isE2eeSecret = true;
      }
    }

    // Self-heal bucket CORS from the request's own origin (covers domains
    // attached after first boot — no redeploy needed). Best-effort: presign
    // continues regardless of the outcome. Opt-in via STORAGE_AUTO_CORS=true.
    if (
      (deps.getSetting && deps.getSetting("STORAGE_AUTO_CORS")) ||
      String(process.env.STORAGE_AUTO_CORS ?? "false").toLowerCase() ===
        "true" ||
      String(process.env.STORAGE_AUTO_CORS ?? "false") === "1"
    ) {
      try {
        const corsResult = await ensureBucketCorsForRequest(
          storageProvider,
          req,
        );
        if (corsResult.status === "applied") {
          console.log(
            `[server] Bucket CORS policy applied for presign origin (uploadsRemote).`,
          );
        } else if (corsResult.status === "error") {
          console.warn(
            `[server] Presign CORS self-heal failed: ${corsResult.error}`,
          );
        }
      } catch (_) {}
    }

    const {
      filename,
      originalName,
      contentType,
      mimeType,
      fileSize,
      sizeBytes,
      width,
      height,
      duration,
      clientWebpThumbBase64,
      blurhash,
      waveform,
      messageId,
      encryptionType,
      encryption_type,
      uploadType,
    } = req.body || {};

    const name = filename || originalName || "upload.bin";
    const mime = contentType || mimeType || "application/octet-stream";
    const size = Number(fileSize ?? sizeBytes ?? 0);

    const isAvatarUpload = String(uploadType || "").toLowerCase() === "avatar";

    if (isAvatarUpload) {
      const avatarLimit =
        AVATAR_FILE_LIMITS?.maxFileSizeBytes ||
        deps.AVATAR_FILE_LIMITS?.maxFileSizeBytes ||
        10 * 1024 * 1024;

      if (!size || size <= 0 || size > avatarLimit) {
        return res
          .status(400)
          .json({ error: "File size exceeds maximum allowed limit." });
      }

      const allowedMimes =
        ALLOWED_AVATAR_MIME_TYPES ||
        deps.ALLOWED_AVATAR_MIME_TYPES ||
        new Set([
          "image/jpeg",
          "image/png",
          "image/gif",
          "image/webp",
          "image/bmp",
        ]);

      if (!allowedMimes.has(String(mime || "").toLowerCase())) {
        return res
          .status(400)
          .json({ error: "Avatar must be a JPEG, PNG, GIF, WEBP, or BMP image." });
      }

      if (
        !storageProvider ||
        (storageProvider.type !== "remote" && storageProvider.type !== "s3") ||
        typeof storageProvider.getUploadUrl !== "function"
      ) {
        return res.json({
          success: true,
          type: "local",
        });
      }

      const ext = path.extname(name).toLowerCase() || ".png";
      const generatedName = `avatar-${Date.now()}-${crypto.randomBytes(6).toString("hex")}${ext}`;
      const generatedKey = `uploads/avatars/${generatedName}`;

      try {
        const uploadResult = await storageProvider.getUploadUrl({
          filename: generatedName,
          contentType: mime,
          fileSize: size,
          key: generatedKey,
        });

        const finalStorageKey =
          uploadResult.storageKey || uploadResult.key || generatedKey;
        const providerType = storageProvider.type || uploadResult.type || "s3";

        if (typeof recordPendingPresignedUpload === "function") {
          try {
            recordPendingPresignedUpload({
              storageKey: finalStorageKey,
              userId: session?.userId || null,
            });
          } catch (_) {}
        } else if (typeof adminRun === "function") {
          try {
            callAdminRun(
              dbKnex("pending_presigned_uploads").insert({
                storage_key: finalStorageKey,
                user_id: session?.userId || null,
                created_at: new Date().toISOString(),
              }),
            );
            if (typeof adminSave === "function") adminSave();
          } catch (_) {}
        }

        return res.json({
          success: true,
          type: providerType,
          uploadUrl: uploadResult.uploadUrl,
          storageKey: finalStorageKey,
          avatarUrl: `/api/uploads/avatars/${generatedName}`,
        });
      } catch (err) {
        return res.status(500).json({
          error: err.message || "Failed to generate presigned upload URL.",
        });
      }
    }

    const maxLimit =
      deps.MESSAGE_FILE_LIMITS?.maxFileSizeBytes ||
      (deps.getSetting ? deps.getSetting("FILE_UPLOAD_MAX_SIZE") : null) ||
      100 * 1024 * 1024;

    if (!size || size <= 0 || size > maxLimit) {
      return res
        .status(400)
        .json({ error: "File size exceeds maximum allowed limit." });
    }

    const ext = isE2eeSecret ? ".enc" : path.extname(name).toLowerCase();
    const generatedKey = `uploads/messages/${Date.now()}_${crypto.randomBytes(8).toString("hex")}${ext}`;

    if (
      !storageProvider ||
      typeof storageProvider.getUploadUrl !== "function"
    ) {
      return res
        .status(500)
        .json({ error: "Storage provider not configured." });
    }

    try {
      const uploadResult = await storageProvider.getUploadUrl({
        filename: isE2eeSecret ? "encrypted.bin" : name,
        contentType: isE2eeSecret ? "application/octet-stream" : mime,
        fileSize: size,
        key: generatedKey,
      });

      const finalStorageKey =
        uploadResult.storageKey || uploadResult.key || generatedKey;
      const providerType = storageProvider.type || uploadResult.type || "s3";

      let kind = "document";
      if (mime.startsWith("image/")) kind = "image";
      else if (mime.startsWith("video/")) kind = "video";
      else if (mime.startsWith("audio/")) kind = "audio";

      const transcodeEnabled = deps.getSetting
        ? Boolean(deps.getSetting("FILE_UPLOAD_TRANSCODE_VIDEOS"))
        : readEnvBool("FILE_UPLOAD_TRANSCODE_VIDEOS", true);

      // Only the secret branch may mint e2ee rows: a client "e2ee" value
      // outside it falls back to the default chain below.
      const nonE2eeClientEncryptionType =
        [encryptionType, encryption_type].find(
          (v) => v && String(v).toLowerCase() !== "e2ee",
        ) || null;

      const fileObj = {
        kind: isE2eeSecret ? "document" : kind,
        originalName: isE2eeSecret ? "encrypted.bin" : name,
        storedName: path.basename(finalStorageKey),
        mimeType: isE2eeSecret ? "application/octet-stream" : mime,
        sizeBytes: size,
        widthPx: isE2eeSecret
          ? null
          : Number.isFinite(Number(width)) ? Number(width) : null,
        heightPx: isE2eeSecret
          ? null
          : Number.isFinite(Number(height)) ? Number(height) : null,
        durationSeconds: isE2eeSecret
          ? null
          : Number.isFinite(Number(duration))
            ? Number(duration)
            : null,
        processingStatus: isE2eeSecret
          ? "ready"
          : (kind === "video" && !transcodeEnabled) ? "ready" : "pending",
        storageDriver: providerType,
        storageKey: finalStorageKey,
        blurhash: isE2eeSecret ? null : clientWebpThumbBase64 || blurhash || null,
        waveform: isE2eeSecret
          ? null
          : waveform
            ? typeof waveform === "string"
              ? waveform
              : JSON.stringify(waveform)
            : null,
        encryptionType: isE2eeSecret
          ? "e2ee"
          : nonE2eeClientEncryptionType ||
            process.env.STORAGE_ENCRYPTION_MODE ||
            "remote",
      };

      const targetMsgId = messageId || null;
      let fileId = null;
      if (targetMsgId && typeof createMessageFiles === "function") {
        const rawInserted = createMessageFiles(targetMsgId, [fileObj]);
        const inserted = rawInserted && typeof rawInserted.then === "function" ? await rawInserted : rawInserted;
        if (Array.isArray(inserted) && inserted[0]?.id) {
          fileId = inserted[0].id;
        } else if (inserted && typeof inserted === "object" && inserted.id) {
          fileId = inserted.id;
        }
      }
      if (!fileId && targetMsgId && typeof adminGetRow === "function") {
        const row = callAdminGetRow(
          dbKnex("chat_message_files")
            .select("id")
            .where("storage_key", finalStorageKey)
            .orderBy("id", "desc")
            .first(),
        );
        fileId = row?.id || null;
      }

      if (typeof recordPendingPresignedUpload === "function") {
        try {
          recordPendingPresignedUpload({
            storageKey: finalStorageKey,
            userId: session?.id || session?.userId || null,
          });
        } catch (_) {}
      } else if (typeof adminRun === "function") {
        try {
          callAdminRun(
            dbKnex("pending_presigned_uploads").insert({
              storage_key: finalStorageKey,
              user_id: session?.id || session?.userId || null,
              created_at: new Date().toISOString(),
            }),
          );
          if (typeof adminSave === "function") adminSave();
        } catch (_) {}
      }

      return res.json({
        success: true,
        type: providerType,
        uploadUrl: uploadResult.uploadUrl,
        storageKey: finalStorageKey,
        fileId,
      });
    } catch (err) {
      return res.status(500).json({
        error: err.message || "Failed to generate presigned upload URL.",
      });
    }
  });

  // POST /api/uploads/complete
  app.post("/api/uploads/complete", async (req, res) => {
    const session = await authenticateSession(req, res);
    if (!session) return;

    const { fileId, storageKey } = req.body || {};
    if (!fileId) {
      return res.status(400).json({ error: "fileId is required." });
    }

    let file = null;
    if (typeof findMessageFileById === "function") {
      const raw = findMessageFileById(fileId);
      file = raw && typeof raw.then === "function" ? await raw : raw;
    }
    if (!file && typeof adminGetRow === "function") {
      const raw = callAdminGetRow(dbKnex("chat_message_files").where("id", fileId).first());
      file = raw && typeof raw.then === "function" ? await raw : raw;
    }

    if (!file) {
      return res.status(404).json({ error: "File not found." });
    }

    if (storageKey && file.storage_key && file.storage_key !== storageKey) {
      return res.status(400).json({ error: "Storage key mismatch." });
    }

    if (
      file.message_id &&
      typeof adminGetRow === "function"
    ) {
      const rawMsg = callAdminGetRow(
        dbKnex("chat_messages").select("user_id", "username").where("id", file.message_id).first(),
      );
      const msg = rawMsg && typeof rawMsg.then === "function" ? await rawMsg : rawMsg;
      if (
        msg &&
        msg.user_id &&
        session.userId &&
        msg.user_id !== session.userId
      ) {
        return res.status(403).json({ error: "Access denied." });
      }
    }

    // E2EE files are opaque ciphertext: ready immediately, never dispatched
    // to the media worker (explicit even though opaque MIME avoids it).
    if (
      String(file.encryption_type || file.encryptionType || "").toLowerCase() ===
      "e2ee"
    ) {
      if (typeof adminRun === "function") {
        callAdminRun(
          dbKnex("chat_message_files").where("id", fileId).update({ processing_status: "ready" }),
        );
        if (typeof adminSave === "function") adminSave();
      }
      return res.json({ success: true, fileId, status: "ready" });
    }

    const mode = String(
      deps.storageProcessingMode || storageProcessingMode || "auto",
    ).toLowerCase();
    const isVideo = String(file.mime_type || file.mimeType || "")
      .toLowerCase()
      .startsWith("video/");

    const transcodeEnabled = deps.getSetting
      ? Boolean(deps.getSetting("FILE_UPLOAD_TRANSCODE_VIDEOS"))
      : readEnvBool("FILE_UPLOAD_TRANSCODE_VIDEOS", true);

    let newStatus = "ready";
    if (transcodeEnabled) {
      if (mode === "remote") {
        newStatus = "pending";
      } else if (isVideo) {
        newStatus = "pending";
      }
    }

    if (typeof adminRun === "function") {
      callAdminRun(
        dbKnex("chat_message_files").where("id", fileId).update({ processing_status: newStatus }),
      );
      if (typeof adminSave === "function") adminSave();
    }

    if (isVideo && transcodeEnabled) {
      dispatchMediaWorkerJob({
        workerUrl:
          (deps.getSetting && deps.getSetting("WORKER_URL")) ||
          deps.workerUrl ||
          deps.mediaWorkerUrl ||
          workerUrl ||
          mediaWorkerUrl ||
          process.env.WORKER_URL ||
          process.env.MEDIA_WORKER_URL ||
          null,
        mediaWorkerUrl:
          (deps.getSetting && deps.getSetting("WORKER_URL")) ||
          deps.workerUrl ||
          deps.mediaWorkerUrl ||
          workerUrl ||
          mediaWorkerUrl ||
          process.env.WORKER_URL ||
          process.env.MEDIA_WORKER_URL ||
          null,
        storageProcessingMode: mode,
        storageProcessingTimeoutMs:
          (deps.getSetting && Number(deps.getSetting("STORAGE_PROCESSING_TIMEOUT_MS"))) ||
          deps.storageProcessingTimeoutMs ||
          (process.env.STORAGE_PROCESSING_TIMEOUT_MS ? Number(process.env.STORAGE_PROCESSING_TIMEOUT_MS) : undefined),
        workerPort: deps.workerPort || process.env.WORKER_PORT || "8080",
        webhookSecret:
          deps.webhookSecret !== undefined
            ? deps.webhookSecret
            : webhookSecret || process.env.WEBHOOK_SECRET || null,
        callbackUrl: deps.webhookCallbackUrl || resolveWebhookCallbackUrl(),
        fileId: file.id || fileId,
        storageKey: file.storage_key || storageKey,
        storedName: file.stored_name || file.storedName,
        mimeType: file.mime_type || file.mimeType || "video/mp4",
        encryptionType: file.encryption_type || file.encryptionType || "none",
        fetchImpl: deps.fetchImpl || globalThis.fetch,
        transcodeEnabled,
      }).catch(() => {});
    }

    if (newStatus === "pending" && mediaQueueManager?.scheduleFallbackCheck) {
      mediaQueueManager.scheduleFallbackCheck({
        fileId,
        storageKey: file.storage_key || storageKey,
      });
    }

    return res.json({
      success: true,
      fileId,
      status: newStatus,
    });
  });

  // GET /api/uploads/thumbs/:fileId — serves video thumbnails.
  app.get("/api/uploads/thumbs/:fileId", async (req, res) => {
    const fileId = req.params?.fileId;
    if (!fileId) return res.status(404).end();

    const session = await authenticateSession(req, res);
    if (!session) return;

    let file = null;
    if (typeof findMessageFileById === "function") {
      const raw = findMessageFileById(fileId);
      file = raw && typeof raw.then === "function" ? await raw : raw;
    }
    if (!file && typeof adminGetRow === "function") {
      const raw = callAdminGetRow(dbKnex("chat_message_files").where("id", fileId).first());
      file = raw && typeof raw.then === "function" ? await raw : raw;
    }
    if (!file) return res.status(404).end();

    const userId = session.id ?? session.userId ?? session.user?.id ?? session.user_id;
    let chatId = file.chat_id || file.chatId || null;
    if (!chatId && file.message_id) {
      const rawChat = callAdminGetRow(
        dbKnex("chat_messages")
          .select("chat_id")
          .where("id", file.message_id)
          .first(),
      );
      const resolvedChat = rawChat && typeof rawChat.then === "function" ? await rawChat : rawChat;
      chatId = resolvedChat?.chat_id || null;
    }
    const rawMember = typeof isMember === "function" ? isMember(chatId, userId) : false;
    const member = rawMember && typeof rawMember.then === "function" ? await rawMember : rawMember;
    if (!member) return res.status(403).end();

    const thumbKey = file.thumb_storage_key || file.thumbStorageKey;
    if (!thumbKey) return res.status(404).end();

    const enc = storageEncryption || defaultStorageEncryption;
    const sendJpeg = (buf) => {
      res.setHeader("Content-Type", "image/jpeg");
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      return res.send(buf);
    };
    // NOTE: filesystem helpers come from deps.* (never shadow node:path).
    const depFs = deps.fs;
    const depPath = deps.path;
    const depUploadRootDir = deps.uploadRootDir;

    // Local disk first (covers local-driver deployments).
    const localPaths = [];
    if (depUploadRootDir && depPath && typeof depPath.join === "function") {
      localPaths.push(depPath.join(depUploadRootDir, String(thumbKey)));
      const base =
        typeof depPath.basename === "function"
          ? depPath.basename(String(thumbKey))
          : String(thumbKey).split("/").pop();
      if (base && base !== String(thumbKey)) {
        localPaths.push(depPath.join(depUploadRootDir, base));
      }
    }
    for (const candidate of localPaths) {
      try {
        if (depFs && typeof depFs.existsSync === "function" && depFs.existsSync(candidate)) {
          try {
            return sendJpeg(enc.decryptBuffer(depFs.readFileSync(candidate)));
          } catch (_) {
            return res.status(500).end();
          }
        }
      } catch (_) {
        return res.status(500).end();
      }
    }

    // Remote object storage: fetch + decrypt (no-op for plaintext).
    try {
      if (
        !storageProvider ||
        typeof storageProvider.getDownloadUrl !== "function"
      ) {
        return res.status(404).end();
      }
      const url = await storageProvider.getDownloadUrl(thumbKey, {
        expiresIn: 300,
        forcePresigned: true,
      });
      if (!isAppEncryptedType(file.encryption_type || file.encryptionType)) {
        // Plaintext thumbs go straight to storage; no server-side buffering.
        // Don't cache the redirect — its target expires in five minutes.
        res.setHeader("Cache-Control", "no-store");
        return res.redirect(302, url);
      }
      const fetchImpl = deps.fetch || globalThis.fetch;
      const resp = await fetchImpl(url);
      if (!resp || !resp.ok) return res.status(502).end();
      return sendJpeg(enc.decryptBuffer(Buffer.from(await resp.arrayBuffer())));
    } catch (_) {
      return res.status(502).end();
    }
  });

  // POST /api/uploads/webhook/processed
  app.post("/api/uploads/webhook/processed", async (req, res) => {
    const expectedSecret =
      deps.webhookSecret !== undefined ? deps.webhookSecret : webhookSecret;
    if (expectedSecret) {
      const headerSecret = req.headers["x-songbird-webhook-secret"];
      if (headerSecret !== expectedSecret) {
        console.warn(
          `[uploads] Rejected webhook for file ${req.body?.fileId ?? "unknown"}: invalid webhook secret.`,
        );
        return res.status(401).json({ error: "Unauthorized webhook request." });
      }
    }

    const {
      fileId,
      status,
      transcodedStorageKey,
      thumbStorageKey,
      width,
      height,
      duration,
    } = req.body || {};
    if (!fileId) {
      return res.status(400).json({ error: "fileId is required." });
    }
    console.log(
      `[uploads] Webhook received for file ${fileId} (status=${status || "ready"}).`,
    );

    let file = null;
    if (typeof findMessageFileById === "function") {
      const raw = findMessageFileById(fileId);
      file = raw && typeof raw.then === "function" ? await raw : raw;
    }
    if (!file && typeof adminGetRow === "function") {
      const raw = callAdminGetRow(dbKnex("chat_message_files").where("id", fileId).first());
      file = raw && typeof raw.then === "function" ? await raw : raw;
    }

    if (!file) {
      console.warn(`[uploads] Webhook for unknown file ${fileId}: ignored.`);
      return res.status(404).json({ error: "File not found." });
    }

    const finalStatus = status || "ready";
    if (typeof adminRun === "function") {
      const updatePayload = { processing_status: finalStatus };
      if (transcodedStorageKey) {
        updatePayload.storage_key = transcodedStorageKey;
        updatePayload.stored_name = path.basename(transcodedStorageKey);
      }
      if (thumbStorageKey) updatePayload.thumb_storage_key = thumbStorageKey;
      if (Number.isFinite(Number(width)) && Number(width) > 0) {
        updatePayload.width_px = Number(width);
      }
      if (Number.isFinite(Number(height)) && Number(height) > 0) {
        updatePayload.height_px = Number(height);
      }
      if (Number.isFinite(Number(duration)) && Number(duration) >= 0) {
        updatePayload.duration_seconds = Number(duration);
      }
      const rawUpdate = callAdminRun(
        dbKnex("chat_message_files").where("id", fileId).update(updatePayload),
      );
      if (rawUpdate && typeof rawUpdate.then === "function") await rawUpdate;
      if (typeof adminSave === "function") adminSave();
    }

    if (mediaQueueManager?.cancelFallbackCheck) {
      mediaQueueManager.cancelFallbackCheck(fileId);
    }

    let chatId = null;
    let messageRow = null;
    if (file.message_id && typeof adminGetRow === "function") {
      const rawMsg = callAdminGetRow(
        dbKnex("chat_messages").where("id", file.message_id).first(),
      );
      messageRow = rawMsg && typeof rawMsg.then === "function" ? await rawMsg : rawMsg;
      chatId = messageRow?.chat_id || null;
    }

    if (typeof emitChatEvent === "function") {
      if (chatId && file.message_id) {
        const rawFiles = typeof listMessageFilesByMessageIds === "function"
          ? listMessageFilesByMessageIds([file.message_id])
          : [];
        const filesForMessage =
          (rawFiles && typeof rawFiles.then === "function" ? await rawFiles : rawFiles) || [];

        const enc = deps.storageEncryption || defaultStorageEncryption;
        const decryptedBody = enc
          ? enc.decryptText(messageRow?.body || "")
          : messageRow?.body || "";

        const resolvedFiles = await Promise.all(
          filesForMessage.map(async (f) => {
            const isTargetFile = String(f.id) === String(fileId);
            const driver = f.storage_driver || f.storageDriver;
            const sKey = (isTargetFile && transcodedStorageKey)
              ? transcodedStorageKey
              : (f.storage_key || f.storageKey);
            const thumbKey = (isTargetFile && thumbStorageKey)
              ? thumbStorageKey
              : (f.thumb_storage_key || f.thumbStorageKey);
            const storedName = f.stored_name || f.storedName || "";
            const fileUrl = storedName ? `/api/uploads/messages/${storedName}` : null;
            const thumbUrl = await resolveThumbUrl({
              storageProvider,
              file: f,
              thumbKey,
              fileId: f?.id ?? fileId,
            });
            const isThisPending = isTargetFile
              ? finalStatus === "pending"
              : (f.processing_status || f.processingStatus) === "pending";

            const fileWidth = isTargetFile && Number.isFinite(Number(width)) && Number(width) > 0
              ? Number(width)
              : Number.isFinite(Number(f.width_px ?? f.widthPx))
                ? Number(f.width_px ?? f.widthPx)
                : null;
            const fileHeight = isTargetFile && Number.isFinite(Number(height)) && Number(height) > 0
              ? Number(height)
              : Number.isFinite(Number(f.height_px ?? f.heightPx))
                ? Number(f.height_px ?? f.heightPx)
                : null;
            const fileDuration = isTargetFile && Number.isFinite(Number(duration)) && Number(duration) >= 0
              ? Number(duration)
              : Number.isFinite(Number(f.duration_seconds ?? f.durationSeconds))
                ? Number(f.duration_seconds ?? f.durationSeconds)
                : null;

            return {
              id: f.id,
              kind: f.kind,
              name: f.original_name || f.originalName || "",
              mimeType: f.mime_type || f.mimeType || "",
              processing: isThisPending,
              sizeBytes: Number(f.size_bytes || f.sizeBytes || 0),
              width: fileWidth,
              height: fileHeight,
              durationSeconds: fileDuration,
              blurhash: f.blurhash || null,
              expiresAt: f.expires_at || f.expiresAt || null,
              storageDriver: driver || null,
              storageKey: sKey || null,
              thumbStorageKey: thumbKey || null,
              thumbUrl: thumbUrl || null,
              url: fileUrl,
            };
          }),
        );

        emitChatEvent(chatId, {
          type: "chat_message_updated",
          chatId,
          messageId: file.message_id,
          username: messageRow?.username || "",
          userId: messageRow?.user_id || null,
          body: decryptedBody || "",
          files: resolvedFiles,
        });
      }

      emitChatEvent(chatId, {
        type: "video:ready",
        fileId,
        status: finalStatus,
        storageKey: transcodedStorageKey || file.storage_key,
        thumbStorageKey: thumbStorageKey || file.thumb_storage_key,
      });
    }

    console.log(
      `[uploads] Webhook processed file ${fileId}: status=${finalStatus}` +
        (transcodedStorageKey ? ` storageKey=${transcodedStorageKey}` : "") +
        (thumbStorageKey ? ` thumb=${thumbStorageKey}` : ""),
    );
    return res.json({ success: true });
  });

  // POST /api/uploads (fallback multipart upload)
  app.post("/api/uploads", async (req, res) => {
    const session = await authenticateSession(req, res);
    if (!session) return;

    if (deps.getSetting && !deps.getSetting("FILE_UPLOAD")) {
      return res
        .status(503)
        .json({ error: "File uploads are disabled on this server." });
    }

    const file = req.file || (Array.isArray(req.files) ? req.files[0] : null);
    const filename =
      req.body?.filename || file?.originalname || file?.name || "upload.bin";
    const mimeType =
      req.body?.contentType ||
      req.body?.mimeType ||
      file?.mimetype ||
      file?.type ||
      "application/octet-stream";
    const fileSize = Number(
      req.body?.fileSize || req.body?.size || file?.size || 0,
    );

    const ext = path.extname(filename).toLowerCase();
    const generatedKey = `uploads/messages/${Date.now()}_${crypto.randomBytes(8).toString("hex")}${ext}`;

    let kind = "document";
    if (mimeType.startsWith("image/")) kind = "image";
    else if (mimeType.startsWith("video/")) kind = "video";
    else if (mimeType.startsWith("audio/")) kind = "audio";

    const fileObj = {
      kind,
      originalName: filename,
      storedName: path.basename(generatedKey),
      mimeType,
      sizeBytes: fileSize,
      widthPx: Number.isFinite(Number(req.body?.width))
        ? Number(req.body?.width)
        : null,
      heightPx: Number.isFinite(Number(req.body?.height))
        ? Number(req.body?.height)
        : null,
      durationSeconds: Number.isFinite(Number(req.body?.duration))
        ? Number(req.body?.duration)
        : null,
      processingStatus: "ready",
      storageDriver: "local",
      storageKey: generatedKey,
      blurhash: req.body?.clientWebpThumbBase64 || req.body?.blurhash || null,
      waveform: req.body?.waveform
        ? typeof req.body.waveform === "string"
          ? req.body.waveform
          : JSON.stringify(req.body.waveform)
        : null,
      encryptionType: "none",
    };

    let inserted = null;
    if (typeof createMessageFiles === "function") {
      inserted = createMessageFiles(0, [fileObj]);
    }

    let fileId = null;
    if (Array.isArray(inserted) && inserted[0]?.id) {
      fileId = inserted[0].id;
    } else if (inserted && typeof inserted === "object" && inserted.id) {
      fileId = inserted.id;
    } else if (typeof adminGetRow === "function") {
      const row = callAdminGetRow(
        dbKnex("chat_message_files")
          .select("id")
          .where("storage_key", generatedKey)
          .orderBy("id", "desc")
          .first(),
      );
      fileId = row?.id || 1;
    } else {
      fileId = 1;
    }

    // The file row is still unattached (message_id 0). Record who uploaded it
    // so only they can preview it until a message claims it.
    if (typeof recordPendingPresignedUpload === "function") {
      try {
        recordPendingPresignedUpload({
          storageKey: generatedKey,
          userId: session?.id || session?.userId || null,
        });
      } catch (_) {}
    }

    return res.json({
      success: true,
      fileId,
      url: `/api/uploads/file/${fileId}`,
      filename,
      mimeType,
      fileSize,
      waveform: fileObj.waveform,
      blurhash: fileObj.blurhash,
    });
  });

  // GET /api/uploads/file/:id
  app.get("/api/uploads/file/:id", async (req, res) => {
    const idParam = req.params?.id;
    if (!idParam) return res.status(404).end();

    const session = await authenticateSession(req, res);
    if (!session) return;

    let file = null;
    if (typeof findMessageFileById === "function") {
      const raw = findMessageFileById(idParam);
      file = raw && typeof raw.then === "function" ? await raw : raw;
    }
    if (!file && typeof adminGetRow === "function") {
      const raw = callAdminGetRow(
        dbKnex("chat_message_files")
          .where((builder) => {
            builder.where("id", idParam).orWhere("stored_name", idParam).orWhere("storage_key", idParam);
          })
          .first(),
      );
      file = raw && typeof raw.then === "function" ? await raw : raw;
    }

    if (!file) return res.status(404).end();

    const userId = session.id ?? session.userId ?? session.user?.id ?? session.user_id;
    let chatId = file.chat_id || file.chatId || null;
    if (!chatId && file.message_id && String(file.message_id) !== "0") {
      const rawChat = callAdminGetRow(
        dbKnex("chat_messages")
          .select("chat_id")
          .where("id", file.message_id)
          .first(),
      );
      const resolvedChat = rawChat && typeof rawChat.then === "function" ? await rawChat : rawChat;
      chatId = resolvedChat?.chat_id || null;
    }

    let allowed = false;
    if (chatId && typeof isMember === "function") {
      const rawMember = isMember(chatId, userId);
      allowed = rawMember && typeof rawMember.then === "function" ? await rawMember : rawMember;
    } else if (typeof isPendingUploadOwner === "function") {
      // Unattached uploads are previews: only the uploader may read them.
      const rawOwner = isPendingUploadOwner(
        file.storage_key || file.storageKey,
        userId,
      );
      allowed = rawOwner && typeof rawOwner.then === "function" ? await rawOwner : rawOwner;
    }
    if (!allowed) return res.status(403).end();

    const driver = file.storage_driver || file.storageDriver;
    if (driver === "s3" || driver === "remote") {
      if (
        !storageProvider ||
        typeof storageProvider.getDownloadUrl !== "function"
      ) {
        return res
          .status(500)
          .json({ error: "Storage provider not available." });
      }

      try {
        const downloadUrl = await storageProvider.getDownloadUrl(
          file.storage_key,
          { expiresIn: 300, forcePresigned: true },
        );

        const encType = file.encryption_type || "remote";
        if (
          encType === "remote" ||
          encType === "none" ||
          encType === "provider_sse"
        ) {
          return res.redirect(302, downloadUrl);
        }

        if (
          encType === "local" ||
          encType === "app" ||
          encType === "aes-256-gcm"
        ) {
          const fetchImpl = deps.fetch || globalThis.fetch;
          const resp = await fetchImpl(downloadUrl);
          if (!resp.ok) return res.status(resp.status).end();

          const arrayBuf = await resp.arrayBuffer();
          const cipherBuf = Buffer.from(arrayBuf);
          const decrypted = (
            deps.storageEncryption || defaultStorageEncryption
          ).decryptBuffer(cipherBuf);

          if (file.mime_type) res.type(file.mime_type);
          return res.send(decrypted);
        }

        if (encType === "e2ee") {
          // Same credentialed-fetch CORS constraint as uploads.js: proxy the
          // ciphertext through this authenticated endpoint, never redirect.
          const fetchImpl = deps.fetch || globalThis.fetch;
          const resp = await fetchImpl(downloadUrl);
          if (!resp?.ok) return res.status(502).end();
          if (file.mime_type) res.type(file.mime_type);
          if (resp.body) {
            try {
              await pipeline(Readable.fromWeb(resp.body), res);
            } catch (_) {}
            return;
          }
          return res.send(Buffer.from(await resp.arrayBuffer()));
        }

        return res.redirect(302, downloadUrl);
      } catch (err) {
        return res
          .status(500)
          .json({ error: err.message || "Download failed." });
      }
    }

    // Local storage driver
    if (file.mime_type) res.type(file.mime_type);
    return res.status(200).send("OK");
  });
}
