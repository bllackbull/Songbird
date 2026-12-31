/**
 * Message Publication Domain Service
 *
 * Encapsulates standard text message publishing, upload publication, message edit,
 * and forwarding lifecycle, including idempotency check, saved-messages auto-read,
 * and post-persistence effect descriptors (SSE payloads, push targets).
 */

export function createMessagePublicationService(dbApi) {
  const {
    createMessage,
    createOrReuseMessage,
    createMessageFiles,
    editMessage,
    findChatById,
    findMessageById,
    findMessageIdByClientRequestId,
    listChatMembers,
    listMutedUserIdsForChat,
    markMessageRead,
    setMessageExpiresAt,
    setMessageForwardOrigin,
    findUserById,
  } = dbApi;

  /**
   * Helper to calculate push recipients for a chat.
   */
  function calculatePushRecipients(chatId, senderUserId, isUserConnectedFn) {
    const rawMembers = listChatMembers(chatId);
    const rawMutedRows = listMutedUserIdsForChat(chatId);

    const buildPush = (members, mutedRows) => {
      const memberList = members || [];
      const mutedList = mutedRows || [];
      const mutedIds = new Set(
        mutedList.map((row) => row?.user_id || row).filter(Boolean),
      );

      return memberList
        .filter((member) => member.id !== senderUserId)
        .filter((member) =>
          typeof isUserConnectedFn === "function"
            ? !isUserConnectedFn(member.username)
            : true,
        )
        .map((member) => member.id)
        .filter(
          (memberId) => memberId && !mutedIds.has(memberId),
        );
    };

    if (
      (rawMembers && typeof rawMembers.then === "function") ||
      (rawMutedRows && typeof rawMutedRows.then === "function")
    ) {
      return Promise.all([
        rawMembers && typeof rawMembers.then === "function" ? rawMembers : Promise.resolve(rawMembers),
        rawMutedRows && typeof rawMutedRows.then === "function" ? rawMutedRows : Promise.resolve(rawMutedRows),
      ]).then(([m, r]) => buildPush(m, r));
    }

    return buildPush(rawMembers, rawMutedRows);
  }

  /**
   * Publish a text message.
   */
  function publishTextMessage({
    chatId,
    userId,
    body,
    replyToMessageId = null,
    expiresAt = null,
    clientRequestId = null,
    username = "",
    isUserConnectedFn = null,
    skipStorageEncryption = false,
  }) {
    const rawChat = findChatById(chatId);

    // Secret-chat path: skip storage encryption but keep clientRequestId dedup
    // so a retried send does not create a second row.
    const publishSecretTextMessage = () => {
      // Match the route / createOrReuseMessage normalization so retries dedupe
      // on the same stored key even if a caller passes surrounding whitespace.
      const secretClientRequestId = String(clientRequestId || "").trim() || null;
      const dedupeCheck = () => {
        if (
          !secretClientRequestId ||
          typeof findMessageIdByClientRequestId !== "function"
        ) {
          return null;
        }
        const rawId = findMessageIdByClientRequestId(
          chatId,
          userId,
          secretClientRequestId,
        );
        return rawId && typeof rawId.then === "function"
          ? rawId
          : Promise.resolve(rawId);
      };

      const create = () =>
        Promise.resolve(
          createMessage(
            chatId,
            userId,
            body,
            replyToMessageId,
            expiresAt,
            secretClientRequestId,
            { skipStorageEncryption: true },
          ),
        )
          .then((id) => ({ id, deduped: false }))
          .catch(async (error) => {
            // Insert race: a concurrent send with the same clientRequestId won
            // the unique index; fall back to the existing row like
            // createOrReuseMessage does.
            if (!secretClientRequestId) throw error;
            const rawFallback = findMessageIdByClientRequestId(
              chatId,
              userId,
              secretClientRequestId,
            );
            const fallbackId = await Promise.resolve(rawFallback);
            if (fallbackId) return { id: fallbackId, deduped: true };
            throw error;
          });

      return Promise.resolve(dedupeCheck()).then((existingId) => {
        if (existingId) return { id: existingId, deduped: true };
        return create();
      });
    };

    const processPub = (chat) => {
      if (!chat) throw new Error("Chat not found");

      const rawCreated = skipStorageEncryption
        ? publishSecretTextMessage()
        : createOrReuseMessage(
            chatId,
            userId,
            body,
            replyToMessageId,
            expiresAt,
            clientRequestId,
          );

      const processCreated = (created) => {
        const resolved = typeof created === "string" ? { id: created } : created;
        const messageId = resolved?.id || null;
        if (!messageId) throw new Error("Unable to create message.");

        const deduped = Boolean(created?.deduped);

        let readPromise = null;
        if (
          chat.type === "saved" &&
          !deduped &&
          typeof markMessageRead === "function"
        ) {
          const rawRead = markMessageRead(messageId, userId);
          if (rawRead && typeof rawRead.then === "function") {
            readPromise = rawRead;
          }
        }

        const handleAfterRead = () => {
          const rawPushRecipients = deduped
            ? []
            : calculatePushRecipients(chatId, userId, isUserConnectedFn);

          const processPush = (pushRecipients) => {
            const sseEvents = [];
            if (!deduped) {
              sseEvents.push({
                chatId,
                payload: {
                  type: "chat_message",
                  chatId,
                  messageId,
                  username,
                  userId,
                  body,
                  replyToMessageId,
                  ...(chat.type === "saved"
                    ? {
                        read_at: new Date().toISOString(),
                        read_by_user_id: userId,
                      }
                    : {}),
                },
              });
            }

            return {
              success: true,
              messageId,
              deduped,
              sseEvents,
              pushRecipients: pushRecipients || [],
            };
          };

          if (rawPushRecipients && typeof rawPushRecipients.then === "function") {
            return rawPushRecipients.then(processPush);
          }
          return processPush(rawPushRecipients);
        };

        if (readPromise) {
          return readPromise.then(handleAfterRead);
        }
        return handleAfterRead();
      };

      if (rawCreated && typeof rawCreated.then === "function") {
        return rawCreated.then(processCreated);
      }
      return processCreated(rawCreated);
    };

    if (rawChat && typeof rawChat.then === "function") {
      return rawChat.then(processPub);
    }
    return processPub(rawChat);
  }

  /**
   * Publish a message with attached files.
   */
  function publishUploadMessage({
    chatId,
    userId,
    fallbackBody,
    replyToMessageId = null,
    clientRequestId = null,
    normalizedFiles = [],
    editTarget = null,
    editMessageId = null,
    username = "",
  }) {
    const rawChat = findChatById(chatId);
    const processPub = (chat) => {
      if (!chat) throw new Error("Chat not found");

      let messageId = editMessageId || null;
      let deduped = false;

      if (editTarget) {
        if (typeof editMessage === "function") {
          editMessage(messageId, fallbackBody);
        }
        if (typeof setMessageExpiresAt === "function") {
          setMessageExpiresAt(messageId, null);
        }
        if (typeof createMessageFiles === "function") {
          createMessageFiles(messageId, normalizedFiles);
        }
      } else {
        const created = createOrReuseMessage(
          chatId,
          userId,
          fallbackBody,
          replyToMessageId,
          null,
          clientRequestId,
        );
        messageId = created?.id || null;
        deduped = Boolean(created?.deduped);
        if (!messageId) throw new Error("Unable to create message.");

        if (!deduped && typeof createMessageFiles === "function") {
          createMessageFiles(messageId, normalizedFiles);
        }
        let readPromise = null;
        if (
          chat.type === "saved" &&
          !deduped &&
          typeof markMessageRead === "function"
        ) {
          const rawRead = markMessageRead(messageId, userId);
          if (rawRead && typeof rawRead.then === "function") {
            readPromise = rawRead;
          }
        }

        const buildResult = () => {
          const sseEvents = [];
          if (editTarget) {
            sseEvents.push({
              chatId,
              payload: {
                type: "chat_message_updated",
                chatId,
                messageId,
                username,
                body: fallbackBody,
              },
            });
          } else if (!deduped) {
            sseEvents.push({
              chatId,
              payload: {
                type: "chat_message",
                chatId,
                messageId,
                username,
                body: fallbackBody,
                replyToMessageId,
                ...(chat.type === "saved"
                  ? {
                      read_at: new Date().toISOString(),
                      read_by_user_id: userId,
                    }
                  : {}),
              },
            });
          }

          return {
            success: true,
            messageId,
            deduped,
            sseEvents,
          };
        };

        if (readPromise) {
          return readPromise.then(buildResult);
        }
        return buildResult();
      }

      const sseEvents = [];
      if (editTarget) {
        sseEvents.push({
          chatId,
          payload: {
            type: "chat_message_updated",
            chatId,
            messageId,
            username,
            body: fallbackBody,
          },
        });
      }

      return {
        success: true,
        messageId,
        deduped,
        sseEvents,
      };
    };

    if (rawChat && typeof rawChat.then === "function") {
      return rawChat.then(processPub);
    }
    return processPub(rawChat);
  }

  /**
   * Edit an existing message.
   */
  function editTextMessage({ messageId, chatId, body, username }) {
    if (typeof editMessage === "function") {
      editMessage(messageId, body);
    }
    if (typeof setMessageExpiresAt === "function") {
      setMessageExpiresAt(messageId, null);
    }

    return {
      success: true,
      messageId,
      sseEvents: [
        {
          chatId,
          payload: {
            type: "chat_message_updated",
            chatId,
            messageId,
            username,
            body,
          },
        },
      ],
    };
  }

  return {
    publishTextMessage,
    publishUploadMessage,
    editTextMessage,
  };
}
