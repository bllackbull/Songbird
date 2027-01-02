import { useCallback, useState } from "react";
import {
  Ban,
  Chat,
  CheckCheck,
  Copy,
  Download,
  Forward,
  Pencil,
  Reply,
  Trash,
  User,
  Volume2,
  VolumeX,
} from "../../icons/lucide.js";
import { quickReactions } from "../../utils/messageReactions.js";
import { resolveServerMessageId } from "../../utils/uuidUtils.js";
import { copyMediaToClipboard, copyTextToClipboard } from "../../utils/clipboard.js";
import {
  extractMessageBodyText,
  getMessageFiles,
  hasMessageText,
  isCallLogBody,
} from "../../utils/messageContent.js";

function getClipboardMedia(target, surface) {
  if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) return null;
  const selector = "[data-chat-image], [data-chat-video]";
  let button = target?.closest?.(selector);
  if (!button) {
    const previews = surface?.querySelectorAll?.(selector);
    if (previews?.length === 1) button = previews[0];
  }
  if (!button || !surface?.contains(button)) return null;
  if (button.hasAttribute("data-chat-image")) {
    const image = button.querySelector("img");
    return image ? { image, label: "Copy image" } : null;
  }
  // Chromium supports video bytes via web custom clipboard formats.
  const type = button.dataset.videoType?.split(";")[0].trim().toLowerCase();
  if (!type?.startsWith("video/") || !ClipboardItem.supports?.(`web ${type}`)) return null;
  return { type, url: button.dataset.chatVideo, label: "Copy video" };
}

export function useAppContextMenu({
  activeChatId,
  chats,
  currentUsername,
  canCurrentUserEditGroup,
  canReplyToMessage,
  canEditMessage,
  canDeleteMessageForEveryone,
  onReact,
  onReplyToMessage,
  onEditMessage,
  onDeleteMessage,
  onForwardMessage,
  onSaveMessageFiles,
  onOpenOrCreateDm,
  onOpenProfile,
  onRemoveGroupMember,
  onMarkChatSeen,
  onToggleChatMute,
  onDeleteChats,
  isOffline: isOfflineProp = false,
  sseConnected = true,
  isSecretChat = false,
}) {
  const [contextMenu, setContextMenu] = useState(null);

  const findContextMenuLinkTarget = useCallback((eventTarget, targetEl) => {
    const eventNode =
      eventTarget instanceof Element ? eventTarget : eventTarget?.parentElement || null;
    if (!eventNode || !targetEl || !targetEl.contains(eventNode)) return null;
    const anchor = eventNode.closest("a[href]");
    if (!anchor || !targetEl.contains(anchor)) return null;
    const href = String(anchor.href || anchor.getAttribute("href") || "").trim();
    if (!href) return null;
    return href;
  }, []);

  const closeContextMenu = useCallback(() => {
    setContextMenu(null);
  }, []);

  const findExistingDmWithUser = useCallback(
    (username) => {
      const targetUsername = String(username || "").toLowerCase();
      if (!targetUsername) return null;
      return (
        chats.find((chat) => {
          if (chat?.type !== "dm") return false;
          return (chat.members || []).some(
            (member) =>
              String(member?.username || "").toLowerCase() === targetUsername,
          );
        }) || null
      );
    },
    [chats],
  );

  const handleMarkChatSeen = useCallback(
    async (chat) => {
      const chatId = chat?.id || null;
      if (!chatId) return;
      await onMarkChatSeen?.(chat, {
        activeChatId,
      });
    },
    [activeChatId, onMarkChatSeen],
  );

  const openContextMenu = useCallback(
    ({ kind, data, targetEl, event }) => {
      const rect = targetEl?.getBoundingClientRect?.() || null;
      const point = {
        x: Number(event?.clientX || rect?.left || 0),
        y: Number(event?.clientY || rect?.bottom || rect?.top || 0),
      };
      const items = [];

      let reactions = [];
      if (kind === "message") {
        const message = data?.message || null;
        const offline =
          data?.isOffline ??
          (isOfflineProp ||
            sseConnected === false ||
            (typeof navigator !== "undefined" && navigator.onLine === false));
        const hasText = hasMessageText(message);
        const isCallLog =
          !message?._systemEvent &&
          isCallLogBody(extractMessageBodyText(message?.body).trim());
        if (
          onReact &&
          !offline &&
          !isSecretChat &&
          !message?._systemEvent &&
          !["sending", "failed"].includes(message?._delivery) &&
          resolveServerMessageId(message)
        ) {
          reactions = quickReactions.map(([emoji, name]) => ({
            id: emoji,
            emoji,
            label: name,
            selected: message.reactions?.some((item) => item.mine && item.emoji === emoji),
            onSelect: () => onReact(message, emoji),
          }));
        }
        const linkTarget = findContextMenuLinkTarget(event?.target, targetEl);
        const files = getMessageFiles(message);
        const media = files.length ? getClipboardMedia(event?.target, targetEl) : null;
        items.push(
          ...(canReplyToMessage
            ? [
                {
                  id: "reply",
                  label: "Reply",
                  icon: Reply,
                  onSelect: () => onReplyToMessage?.(message),
                },
              ]
            : []),
          ...(media
            ? [
                {
                  id: "copy-media",
                  label: media.label,
                  icon: Copy,
                  onSelect: () => copyMediaToClipboard(media),
                },
              ]
            : []),
          ...(hasText
            ? [
                {
                  id: linkTarget ? "copy-link" : "copy",
                  label: linkTarget ? "Copy link" : "Copy text",
                  icon: Copy,
                  onSelect: () =>
                    copyTextToClipboard(
                      linkTarget || extractMessageBodyText(message?.body),
                    ),
                },
              ]
            : []),
          ...(hasText && !isSecretChat && canEditMessage?.(message) && !isCallLog
            ? [
                {
                  id: "edit",
                  label: "Edit",
                  icon: Pencil,
                  disabled: Boolean(offline),
                  onSelect: () => onEditMessage?.(message),
                },
              ]
            : []),
          ...(files.length
            ? [
                {
                  id: "save",
                  label: "Save",
                  icon: Download,
                  onSelect: () => onSaveMessageFiles?.(message),
                },
              ]
            : []),
          ...(isCallLog || isSecretChat
            ? []
            : [
                {
                  id: "forward",
                  label: "Forward",
                  icon: Forward,
                  onSelect: () => onForwardMessage?.(message),
                },
              ]),
          {
            id: "delete",
            label: "Delete",
            icon: Trash,
            danger: true,
            onSelect: () =>
              onDeleteMessage?.(message, {
                allowDeleteForEveryone: Boolean(
                  // Secret chats: delete is always for everyone (both sides).
                  isSecretChat || canDeleteMessageForEveryone?.(message),
                ),
              }),
          },
        );
      }

      if (kind === "user") {
        const targetUser = data?.member || data?.user || null;
        const username = String(targetUser?.username || "").toLowerCase();
        const isSelf = username === String(currentUsername || "").toLowerCase();
        const existingDm = findExistingDmWithUser(username);
        const isRemovableGroupMember =
          data?.sourceChatType === "group" &&
          canCurrentUserEditGroup &&
          !isSelf &&
          String(targetUser?.role || "").toLowerCase() !== "owner";

        items.push({
          id: "profile",
          label: "Open profile",
          icon: User,
          onSelect: () => {
            if (typeof data?.onOpenProfile === "function") {
              data.onOpenProfile(targetUser);
              return;
            }
            onOpenProfile?.(targetUser);
          },
        });

        if (!isSelf && !existingDm) {
          items.push({
            id: "chat",
            label: "Chat",
            icon: Chat,
            onSelect: () => onOpenOrCreateDm?.(targetUser),
          });
        }

        if (isRemovableGroupMember) {
          items.push({
            id: "remove",
            label: "Remove",
            icon: Ban,
            danger: true,
            onSelect: () => onRemoveGroupMember?.(targetUser),
          });
        }
      }

      if (kind === "chat") {
        const chat = data?.chat || null;
        const unreadCount = Number(chat?.unread_count || 0);
        if (unreadCount > 0) {
          items.push({
            id: "seen",
            label: "Mark as seen",
            icon: CheckCheck,
            onSelect: () => handleMarkChatSeen(chat),
          });
        }
        if (String(chat?.type || "").toLowerCase() !== "saved") {
          items.push({
            id: "mute",
            label: chat?._muted ? "Unmute" : "Mute",
            icon: chat?._muted ? Volume2 : VolumeX,
            onSelect: () => onToggleChatMute?.(chat?.id),
          });
        }
        items.push({
          id: "delete",
          label: "Delete",
          icon: Trash,
          danger: true,
          onSelect: () => onDeleteChats?.([chat?.id]),
        });
      }

      if (!items.length && !reactions.length) return;
      const message = kind === "message" ? data?.message || null : null;
      setContextMenu({
        kind,
        point,
        reactions,
        items,
        targetEl: targetEl || null,
        targetChatId: activeChatId || null,
        targetMessageKey: message
          ? String(message?._clientId ?? message?._serverId ?? message?.id ?? "")
          : "",
      });
    },
    [
      activeChatId,
      canReplyToMessage,
      canCurrentUserEditGroup,
      currentUsername,
      findContextMenuLinkTarget,
      findExistingDmWithUser,
      handleMarkChatSeen,
      onDeleteChats,
      onDeleteMessage,
      onEditMessage,
      onForwardMessage,
      onSaveMessageFiles,
      onOpenOrCreateDm,
      onOpenProfile,
      onRemoveGroupMember,
      onReact,
      onReplyToMessage,
      onToggleChatMute,
      canDeleteMessageForEveryone,
      canEditMessage,
      isOfflineProp,
      sseConnected,
      isSecretChat,
    ],
  );

  return {
    contextMenu,
    closeContextMenu,
    openContextMenu,
  };
}
