import { useEffect, useMemo, useState } from "react";
import { listSecretChatKeyIds } from "../../utils/secretChatKeys.js";
import { isSecretChatType } from "../../utils/secretChatMessages.js";

export function useActiveChatState({
  chats,
  chatsSearchQuery,
  user,
  activeChatId,
  activeChatIdRef,
  activeChatTypeRef,
  activePeer,
}) {
  const activeId = activeChatId || null;
  useEffect(() => {
    activeChatIdRef.current = activeId;
  }, [activeChatIdRef, activeId]);

  // Secret chats are device-bound: a chat whose keys live only on another
  // device (active, or pending and started by this user) is hidden entirely
  // instead of opening to an "unavailable" notice. A pending chat this user
  // still has to accept has no record yet by design, so it stays visible.
  const [secretKeyIds, setSecretKeyIds] = useState(null);
  const secretChatsSignature = useMemo(
    () =>
      (chats || [])
        .filter((chat) => isSecretChatType(chat?.type))
        .map((chat) => `${chat.id}:${chat.secret_state || ""}`)
        .join("|"),
    [chats],
  );
  useEffect(() => {
    let cancelled = false;
    listSecretChatKeyIds()
      .then((ids) => {
        if (!cancelled) {
          setSecretKeyIds(new Set(ids.map((id) => String(id).toLowerCase())));
        }
      })
      .catch(() => {
        if (!cancelled) setSecretKeyIds(new Set());
      });
    return () => {
      cancelled = true;
    };
  }, [secretChatsSignature]);

  const availableChats = useMemo(
    () =>
      (chats || []).filter((chat) => {
        if (!isSecretChatType(chat?.type)) return true;
        // Keys not loaded yet: keep the chat (avoids hiding legitimate chats
        // and breaking handshake catch-up); filtered once ids resolve below.
        if (!secretKeyIds) return true;
        if (secretKeyIds.has(String(chat.id || "").toLowerCase())) return true;
        if (chat.secret_state === "active" || chat.secret_state === "discarded") return false;
        const isInitiator = Boolean(
          chat.created_by_user_id &&
            user?.id &&
            String(chat.created_by_user_id) === String(user.id),
        );
        return !(chat.secret_state === "pending" && isInitiator);
      }),
    [chats, secretKeyIds, user],
  );

  const visibleChats = useMemo(() => {
    const query = String(chatsSearchQuery || "")
      .trim()
      .toLowerCase();
    if (!query) return availableChats;
    return availableChats.filter((chat) => {
      const members = Array.isArray(chat?.members) ? chat.members : [];
      const chatType = String(chat?.type || "").toLowerCase();
      if (chatType === "group" || chatType === "channel") {
        const groupName = String(chat?.name || "").toLowerCase();
        const groupUsername = String(chat?.group_username || "").toLowerCase();
        return groupName.includes(query) || groupUsername.includes(query);
      }
      if (chatType === "saved") {
        const label = String(chat?.name || "saved messages").toLowerCase();
        return label.includes(query) || "saved messages".includes(query);
      }
      const other = members.find(
        (member) =>
          String(member?.username || "").toLowerCase() !==
          String(user?.username || "").toLowerCase(),
      );
      const nickname = String(other?.nickname || "").toLowerCase();
      const username = String(other?.username || "").toLowerCase();
      return nickname.includes(query) || username.includes(query);
    });
  }, [availableChats, chatsSearchQuery, user?.username]);

  const activeChat =
    visibleChats.find((conv) => conv.id === activeId) ||
    availableChats.find((conv) => conv.id === activeId);

  useEffect(() => {
    activeChatTypeRef.current = activeChat?.type || null;
  }, [activeChat?.type, activeChatTypeRef]);

  const activeMembers = useMemo(
    () => activeChat?.members || [],
    [activeChat?.members],
  );
  const isActiveGroupChat = activeChat?.type === "group";
  const isActiveChannelChat = activeChat?.type === "channel";
  const isActiveSavedChat = activeChat?.type === "saved";
  const isActiveOwner = activeMembers.some(
    (member) =>
      String(member.id || "") === String(user?.id || "") &&
      String(member.role || "").toLowerCase() === "owner",
  );
  const canSendInActiveChat = !isActiveChannelChat || isActiveOwner;
  const activeGroupMemberUsernames = useMemo(() => {
    if (!isActiveGroupChat && !isActiveChannelChat) return [];
    return (activeMembers || [])
      .map((member) => String(member?.username || "").toLowerCase())
      .filter(Boolean)
      .sort();
  }, [isActiveGroupChat, isActiveChannelChat, activeMembers]);
  const activeGroupMemberUsernamesKey = activeGroupMemberUsernames.join("|");
  const isDmType = activeChat?.type === "dm" || activeChat?.type === "secret_dm";
  const activeDmMember = isDmType
    ? activeMembers.find(
        (member) =>
          String(member?.username || "").toLowerCase() !==
          String(user?.username || "").toLowerCase(),
      )
    : null;
  const isDeletedDm = isDmType && !activeDmMember;
  const deletedDmPeer = isDeletedDm
    ? {
        nickname: "Deleted account",
        username: "",
        color: "#94a3b8",
        avatar_url: "",
        isDeleted: true,
      }
    : null;
  const activeHeaderPeer = activePeer || activeDmMember || deletedDmPeer;
  const activeFallbackTitle =
    isActiveGroupChat || isActiveChannelChat
      ? activeChat?.name || (isActiveChannelChat ? "Channel" : "Group")
      : isActiveSavedChat
        ? "Saved messages"
        : activeHeaderPeer?.nickname ||
          activeHeaderPeer?.username ||
          "Select a chat";
  const activeHeaderAvatar =
    isActiveGroupChat || isActiveChannelChat || isActiveSavedChat
      ? null
      : activeHeaderPeer;
  const activeGroupAvatarColor =
    isActiveGroupChat || isActiveChannelChat
      ? activeChat?.group_color || "#10b981"
      : null;
  const activeGroupAvatarUrl =
    isActiveGroupChat || isActiveChannelChat
      ? activeChat?.group_avatar_url || ""
      : "";
  const headerAvatarColor = isActiveSavedChat
    ? "#10b981"
    : activeGroupAvatarColor;

  return {
    activeId,
    visibleChats,
    availableChats,
    activeChat,
    activeMembers,
    isActiveGroupChat,
    isActiveChannelChat,
    isActiveSavedChat,
    canSendInActiveChat,
    activeGroupMemberUsernames,
    activeGroupMemberUsernamesKey,
    activeHeaderPeer,
    activeFallbackTitle,
    activeHeaderAvatar,
    activeGroupAvatarColor,
    activeGroupAvatarUrl,
    headerAvatarColor,
  };
}
