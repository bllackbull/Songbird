import { useMemo, useRef, useState, useEffect, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import ContextMenuSurface from "../context-menu/ContextMenuSurface.jsx";
import {
  Bookmark,
  Chat,
  Check,
  Close,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  LoaderCircle,
  Lock,
  LogIn,
  LogOut,
  Pencil,
  Phone,
  SatelliteDish,
  Video,
  Volume2,
  VolumeX,
} from "../../icons/lucide.js";
import { SongbirdIcon, TelegramIcon } from "../../icons/BrandIcons.jsx";
import { copyTextToClipboard } from "../../utils/clipboard.js";
import { getAvatarInitials } from "../../utils/avatarInitials.js";
import { hasPersian } from "../../utils/fontUtils.js";
import { CHAT_PAGE_CONFIG } from "../../settings/chatPageConfig.js";
import {
  getRemoteChannelSettings,
  pauseRemoteChannel,
  resumeRemoteChannel,
  skipRemoteChannelQueueItem,
  skipAllRemoteChannelQueueItems,
  testRemoteChannelConnection,
} from "../../api/chatApi.js";
import Avatar from "../common/Avatar.jsx";
import UserRoleBadge from "../common/UserRoleBadge.jsx";
import VerifiedBadge from "../common/VerifiedBadge.jsx";
import RemoteChannelQueueStatus from "./RemoteChannelQueueStatus.jsx";
import Tooltip from "../common/Tooltip.jsx";
import { useFocusTrap } from "../../hooks/useFocusTrap.js";
import { isCallSupported } from "../../utils/callCapabilities.js";

const MEMBERS_BATCH_SIZE = 10;

export default function ChatProfileModal({
  open,
  chat,
  targetUser,
  currentUser,
  muted,
  inviteLink,
  inviteLinkLoading = false,
  canViewInvite,
  isInCall = false,
  onClose,
  onOpenChat,
  onStartVoiceCall,
  onStartVideoCall,
  callsDisabled = false,
  videoCallsDisabled = false,
  onToggleMute,
  onLeaveGroup,
  onOpenMember,
  onRemoveMember,
  onOpenUserContextMenu,
  onEditGroup,
  onEditSelfProfile,
  onStartSecretChat,
  onStartSecretChatError,
  keyPicture = null,
  secretChatState = null,
  showJoinAction = false,
  onJoinChat,
  showMembers = true,
  readOnly = false,
  membersBatchSize = MEMBERS_BATCH_SIZE,
  remoteChannelAvailable = false,
  initialRemoteChannelStatus = null,
  onRemoteChannelStatusChange,
}) {
  const [memberQuery, setMemberQuery] = useState("");
  const [memberLimit, setMemberLimit] = useState(membersBatchSize);
  const [remoteChannelStatus, setRemoteChannelStatus] = useState(initialRemoteChannelStatus);
  const [remoteActionLoading, setRemoteActionLoading] = useState(false);
  const [testConnectionLoading, setTestConnectionLoading] = useState(false);
  const [testConnectionResult, setTestConnectionResult] = useState(null); // 'success', 'error', or null
  const [inviteCopied, setInviteCopied] = useState(false);
  const [showEncryptionKey, setShowEncryptionKey] = useState(false);
  const membersListRef = useRef(null);
  const membersSentinelRef = useRef(null);
  const dialogRef = useRef(null);
  useFocusTrap(dialogRef, open);
  
  // Infinite scroll: load more members when sentinel comes into view
  useEffect(() => {
    const sentinel = membersSentinelRef.current;
    if (!sentinel) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setMemberLimit((prev) => prev + membersBatchSize);
        }
      },
      { threshold: 0.1 },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  });

  // Sync initial status when the chat changes (e.g. opening modal for a different channel)
  useEffect(() => {
    setRemoteChannelStatus(initialRemoteChannelStatus ?? null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat?.id]);

  // Keep the encryption key masked for a new chat/key even if the modal stayed open.
  useEffect(() => {
    setShowEncryptionKey(false);
  }, [chat?.id, keyPicture]);

  // Fetch remote channel status for channels. Queue changes arrive over SSE.
  // The interval below is only a safety net for missed events and reconnects.
  useEffect(() => {
    if (!open || chat?.type !== "channel" || !remoteChannelAvailable || !currentUser?.username) {
      return undefined;
    }

    const fetchRemoteStatus = async () => {
      try {
        const res = await getRemoteChannelSettings({
          chatId: chat.id,
          username: currentUser.username,
        });
        const data = await res.json();
        if (res.ok) {
          setRemoteChannelStatus(data);
          onRemoteChannelStatusChange?.(data);
        }
      } catch (error) {
        console.error("Failed to fetch remote channel status:", error);
      }
    };

    fetchRemoteStatus();
    const intervalId = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      fetchRemoteStatus();
    }, 60000);

    const handleRealtimeEvent = (event) => {
      const payload = event?.detail;
      if (payload?.type !== "remote_channel_queue") return;
      if (String(payload?.chatId || "") !== String(chat.id || "")) return;
      fetchRemoteStatus();
    };
    window.addEventListener("songbird:realtime-event", handleRealtimeEvent);

    return () => {
      clearInterval(intervalId);
      window.removeEventListener("songbird:realtime-event", handleRealtimeEvent);
    };
  }, [open, chat?.id, chat?.type, currentUser?.username, remoteChannelAvailable, onRemoteChannelStatusChange]);

  // (Connection test is triggered manually by clicking the Queue Status box)

  // Remote channel action handlers (owner only)
  const handlePauseRemoteChannel = async () => {
    if (!chat?.id || remoteActionLoading) return;
    setRemoteActionLoading(true);
    try {
      const res = await pauseRemoteChannel(chat.id);
      if (res.ok) {
        // Optimistically reflect the paused state; polling will sync the rest.
        setRemoteChannelStatus((prev) => {
          const next = prev?.source ? { ...prev, source: { ...prev.source, paused: true } } : prev;
          onRemoteChannelStatusChange?.(next);
          return next;
        });
      }
    } catch (error) {
      console.error("Failed to pause remote channel:", error);
    } finally {
      setRemoteActionLoading(false);
    }
  };

  const handleResumeRemoteChannel = async () => {
    if (!chat?.id || remoteActionLoading) return;
    setRemoteActionLoading(true);
    try {
      const res = await resumeRemoteChannel(chat.id);
      if (res.ok) {
        // Optimistically reflect the resumed state; polling will sync the rest.
        setRemoteChannelStatus((prev) => {
          const next = prev?.source ? { ...prev, source: { ...prev.source, paused: false } } : prev;
          onRemoteChannelStatusChange?.(next);
          return next;
        });
      }
    } catch (error) {
      console.error("Failed to resume remote channel:", error);
    } finally {
      setRemoteActionLoading(false);
    }
  };

  const handleSkipQueueItem = async () => {
    if (!chat?.id || remoteActionLoading) return;
    setRemoteActionLoading(true);
    try {
      await skipRemoteChannelQueueItem(chat.id);
      // Optimistically clear active queue counts; polling will refresh real counts.
      setRemoteChannelStatus((prev) => {
        if (!prev) return prev;
        const next = {
          ...prev,
          source: prev.source
            ? { ...prev.source, queue: { ...(prev.source.queue || {}), pending: 0, processing: 0, retry: 0 } }
            : prev.source,
        };
        onRemoteChannelStatusChange?.(next);
        return next;
      });
    } catch (error) {
      console.error("Failed to skip queue item:", error);
    } finally {
      setRemoteActionLoading(false);
    }
  };

  const handleSkipAllQueueItems = async () => {
    if (!chat?.id || remoteActionLoading) return;
    setRemoteActionLoading(true);
    try {
      await skipAllRemoteChannelQueueItems(chat.id);
      // Optimistically clear active queue counts; polling will refresh real counts.
      setRemoteChannelStatus((prev) => {
        if (!prev) return prev;
        const next = {
          ...prev,
          source: prev.source
            ? { ...prev.source, queue: { ...(prev.source.queue || {}), pending: 0, processing: 0, retry: 0 } }
            : prev.source,
        };
        onRemoteChannelStatusChange?.(next);
        return next;
      });
    } catch (error) {
      console.error("Failed to skip all queue items:", error);
    } finally {
      setRemoteActionLoading(false);
    }
  };

  const handleTestConnection = async () => {
    if (!chat?.id || remoteActionLoading || testConnectionLoading) return;
    setTestConnectionLoading(true);
    setTestConnectionResult(null);
    try {
      const res = await testRemoteChannelConnection(chat.id);
      if (res.ok) {
        setTestConnectionResult("success");
      } else {
        setTestConnectionResult("error");
      }
    } catch (error) {
      console.error("Failed to test connection:", error);
      setTestConnectionResult("error");
    } finally {
      setTestConnectionLoading(false);
    }
  };
  
  const handleClose = () => {
    setMemberQuery("");
    setMemberLimit(membersBatchSize);
    setRemoteActionLoading(false);
    setTestConnectionLoading(false);
    setTestConnectionResult(null);
    setInviteCopied(false);
    setShowEncryptionKey(false);
    onClose?.();
  };
  const handleCopyInviteLink = async () => {
    const value = String(inviteLink || "");
    if (!value) return;
    await copyTextToClipboard(value);
    setInviteCopied(true);
    setTimeout(() => setInviteCopied(false), 1500);
  };

  const isGroup = chat?.type === "group";
  const isChannel = chat?.type === "channel";
  const isSaved = chat?.type === "saved";
  const isSecretChat = chat?.type === "secret_dm";
  const isReadOnly = Boolean(readOnly);
  const isSelfProfile =
    !isGroup &&
    !isChannel &&
    !isSaved &&
    String(targetUser?.username || "").toLowerCase() ===
      String(currentUser?.username || "").toLowerCase();
  const profileName =
    isGroup || isChannel
      ? chat?.name || (isChannel ? "Channel" : "Group")
      : isSaved
        ? "Saved messages"
        : targetUser?.nickname || targetUser?.username || "User";
  const profileUsername =
    isGroup || isChannel
      ? chat?.group_username || ""
      : isSaved
        ? ""
        : targetUser?.username || "";
  const profileAvatarUrl =
    isGroup || isChannel
      ? chat?.group_avatar_url || null
      : isSaved
        ? null
        : targetUser?.avatar_url || null;
  const profileColor =
    isGroup || isChannel
      ? chat?.group_color || "#10b981"
      : isSaved
        ? "#10b981"
        : targetUser?.color || "#10b981";
  const initials = getAvatarInitials(profileName);
  const isDeletedTarget = Boolean(targetUser?.isDeleted || !targetUser?.username);
  const showSecretChatAction =
    !isReadOnly &&
    !isGroup &&
    !isChannel &&
    !isSaved &&
    !isSelfProfile &&
    !isDeletedTarget &&
    !isSecretChat &&
    typeof onStartSecretChat === "function";
  const secretChatDisabled = CHAT_PAGE_CONFIG.secretChatEnabled === false;
  const callSupported = isCallSupported();
  // Calls work in secret chats too, once the secret handshake is active.
  const showCallButtons = !isSecretChat || secretChatState === "active";
  const showVoiceCallButton =
    !isGroup && !isChannel && showCallButtons && Boolean(onStartVoiceCall);
  const showVideoCallButton =
    !isGroup && !isChannel && showCallButtons && Boolean(onStartVideoCall);
  const profileActionCount =
    2 +
    (showVoiceCallButton ? 1 : 0) +
    (showVideoCallButton ? 1 : 0) +
    (showSecretChatAction ? 1 : 0) +
    (isGroup || isChannel ? 1 : 0);
  // Buttons are equal squares capped at 88px; measured in JS (ResizeObserver)
  // so sizing never depends on container-query support. When the row doesn't
  // fit they shrink together (font/icon scale with --btn-font), never wrapping.
  const actionsRef = useRef(null);
  const [actionButtonSize, setActionButtonSize] = useState(88);
  const layoutActionCount = showJoinAction ? 1 : profileActionCount;
  useLayoutEffect(() => {
    const el = actionsRef.current;
    if (!el) return undefined;
    const update = () => {
      const width = el.clientWidth;
      if (width > 0) {
        setActionButtonSize(
          Math.min(88, (width - (layoutActionCount - 1) * 8) / layoutActionCount),
        );
      }
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [layoutActionCount, open]);
  const profileActionsStyle = {
    "--btn": `${actionButtonSize}px`,
    "--btn-font": `${actionButtonSize * 0.136}px`,
  };
  const actionIconSize = Math.max(12, Math.round(actionButtonSize * 0.27));
  const isCallDisabled = isDeletedTarget || !callSupported || isInCall;
  const isVoiceCallDisabled = isCallDisabled || callsDisabled;
  const isVideoCallDisabled = isCallDisabled || callsDisabled || videoCallsDisabled;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const members = Array.isArray(chat?.members) ? chat.members : [];
  const membersCountRaw = Number(chat?.membersCount);
  const membersCount = Number.isFinite(membersCountRaw)
    ? membersCountRaw
    : members.length;
  const ownerMember = members.find(
    (member) => String(member.role || "").toLowerCase() === "owner",
  );
  const ownerId = ownerMember?.id ? String(ownerMember.id).trim().toLowerCase() : null;
  const currentUserId = currentUser?.id ? String(currentUser.id).trim().toLowerCase() : null;
  const isOwner = Boolean(ownerId && currentUserId && ownerId === currentUserId);
  const canSeeMembers =
    showMembers && !isReadOnly && (isGroup || (isChannel && isOwner));
  const memberQueryHasPersian = hasPersian(memberQuery || "");

  const sortedMembers = useMemo(() => {
    const query = memberQuery.trim().toLowerCase();
    const normalized = members.filter((member) => {
      if (!query) return true;
      const nickname = String(member?.nickname || "").toLowerCase();
      const username = String(member?.username || "").toLowerCase();
      return nickname.includes(query) || username.includes(query);
    });
    const sortKey = (m) =>
      String(m?.nickname || m?.username || "").toLowerCase();
    const sortFn = (a, b) =>
      sortKey(a).localeCompare(sortKey(b), undefined, { numeric: true, sensitivity: "base" });
    const owners = normalized
      .filter((member) => String(member.role || "").toLowerCase() === "owner")
      .sort(sortFn);
    const online = normalized
      .filter(
        (member) =>
          String(member.role || "").toLowerCase() !== "owner" &&
          String(member.status || "").toLowerCase() === "online",
      )
      .sort(sortFn);
    const offline = normalized
      .filter(
        (member) =>
          String(member.role || "").toLowerCase() !== "owner" &&
          String(member.status || "").toLowerCase() !== "online",
      )
      .sort(sortFn);
    return [...owners, ...online, ...offline];
  }, [memberQuery, members]);

  const visibleMembers = sortedMembers.slice(0, memberLimit);
  const hasMoreMembers = sortedMembers.length > memberLimit;
  if (!open) return null;
  if (typeof document === "undefined") return null;

  return createPortal(
    <div className="fixed inset-0 z-140 flex items-center justify-center bg-black/45 px-5">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={profileName}
        className="app-scroll max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto rounded-3xl border border-emerald-100/70 bg-white p-5 shadow-xl dark:border-emerald-500/30 dark:bg-slate-950"
      >        <div className="mb-3 flex items-center justify-between">
          {!isReadOnly && (isGroup || isChannel) && isOwner && onEditGroup ? (
            <button
              type="button"
              onClick={onEditGroup}
              className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-emerald-200 bg-white text-emerald-700 transition hover:border-emerald-300 hover:bg-emerald-50 dark:border-emerald-500/30 dark:bg-slate-900 dark:text-emerald-200 dark:hover:bg-emerald-500/10"
              aria-label={isChannel ? "Edit channel" : "Edit group"}
            >
              <Pencil size={16} className="icon-anim-sway" />
            </button>
          ) : !isReadOnly && isSelfProfile ? (
            <button
              type="button"
              onClick={onEditSelfProfile}
              className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-emerald-200 bg-white text-emerald-700 transition hover:border-emerald-300 hover:bg-emerald-50 dark:border-emerald-500/30 dark:bg-slate-900 dark:text-emerald-200 dark:hover:bg-emerald-500/10"
              aria-label="Edit profile"
            >
              <Pencil size={16} className="icon-anim-sway" />
            </button>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={handleClose}
            className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-rose-200 bg-white text-rose-600 transition hover:border-rose-300 hover:bg-rose-50 dark:border-rose-500/30 dark:bg-slate-900 dark:text-rose-200 dark:hover:bg-rose-500/10"
            aria-label="Close profile"
          >
            <Close size={16} className="icon-anim-pop" />
          </button>
        </div>

        <div className="text-center">
          <Avatar
            src={profileAvatarUrl}
            alt={profileName}
            name={profileName}
            color={profileColor}
            initials={initials}
            placeholderContent={
              isSaved ? <Bookmark size={24} className="text-white" /> : initials
            }
            className="mx-auto h-20 w-20 text-2xl font-bold"
          />
          <p
            className="mt-3 inline-flex items-center justify-center gap-0.5 text-lg font-semibold"
            dir="ltr"
          >
            <span className={`${hasPersian(profileName) ? "font-fa" : ""}`} dir="auto">{profileName}</span>
            {!isSaved && (
              <>
                {/* User verified (shown first) */}
                {!isGroup && !isChannel && Boolean(targetUser?.verified ?? targetUser?.user_verified) && <VerifiedBadge size={18} />}
                {/* Chat verified */}
                {(isGroup || isChannel) && Boolean(chat?.verified) && <VerifiedBadge size={18} />}
              </>
            )}
            {!isGroup && !isChannel && !isSaved && (
              <UserRoleBadge
                role={
                  targetUser?.user_role ||
                  (["owner", "admin", "user"].includes(String(targetUser?.role || "").toLowerCase())
                    ? targetUser?.role
                    : null)
                }
                size={18}
              />
            )}
          </p>
          {profileUsername ? (
            <Tooltip label={profileUsername} asChild>
              <p
                className="max-w-full truncate text-sm text-slate-500 dark:text-slate-400"
                dir="auto"
              >
                @{profileUsername}
              </p>
            </Tooltip>
          ) : null}
          {isGroup || isChannel ? (
            <p
              className={`mt-1 whitespace-nowrap text-slate-500 dark:text-slate-400 ${
                membersCount >= 1_000_000 ? "text-[10px] sm:text-xs" : "text-xs"
              }`}
            >
              {membersCount.toLocaleString("en-US")} members
            </p>
          ) : null}
        </div>

        {showJoinAction ? (
          <div
            ref={actionsRef}
            className="mt-4 flex flex-nowrap items-start justify-center gap-2"
            style={profileActionsStyle}
          >
            <button
              type="button"
              onClick={onJoinChat}
              className="group rounded-2xl border border-emerald-200 bg-white flex [width:var(--btn)] [height:var(--btn)] [font-size:var(--btn-font)] shrink-0 flex-col items-center justify-center px-[0.33em] py-[0.67em] text-emerald-700 transition hover:border-emerald-300 hover:bg-emerald-50 dark:border-emerald-500/30 dark:bg-slate-900 dark:text-emerald-200 dark:hover:bg-emerald-500/10"
            >
              <div className="inline-flex aspect-square h-[3.67em] w-[3.67em] items-center justify-center rounded-full">
                <LogIn size={actionIconSize} className="icon-anim-bob" />
              </div>
              <p className="mt-[0.33em] whitespace-nowrap text-[1em] leading-tight font-semibold">Join</p>
            </button>
          </div>
        ) : !isReadOnly && !isSelfProfile && !isSaved ? (
          <div
            ref={actionsRef}
            className="mt-4 flex flex-nowrap items-start justify-center gap-2"
            style={profileActionsStyle}
          >
            <button
              type="button"
              onClick={onOpenChat}
              className="group rounded-2xl border border-emerald-200 bg-white flex [width:var(--btn)] [height:var(--btn)] [font-size:var(--btn-font)] shrink-0 flex-col items-center justify-center px-[0.33em] py-[0.67em] text-emerald-700 transition hover:border-emerald-300 hover:bg-emerald-50 dark:border-emerald-500/30 dark:bg-slate-900 dark:text-emerald-200 dark:hover:bg-emerald-500/10 cursor-pointer"
            >
              <div className="inline-flex aspect-square h-[3.67em] w-[3.67em] items-center justify-center rounded-full">
                <Chat size={actionIconSize} className="icon-anim-bob" />
              </div>
              <p className="mt-[0.33em] whitespace-nowrap text-[1em] leading-tight font-semibold">Chat</p>
            </button>
            {!isGroup && !isChannel && showCallButtons && onStartVoiceCall ? (
              <button
                type="button"
                disabled={isVoiceCallDisabled}
                title={
                  callsDisabled
                    ? "Calls are disabled by the server"
                    : isDeletedTarget
                      ? "Calls unavailable for deleted account"
                      : !callSupported
                        ? "Calls require a secure connection"
                        : isInCall
                          ? "Already in a call"
                          : undefined
                }
                onClick={
                  isVoiceCallDisabled
                    ? undefined
                    : () => {
                        handleClose();
                        onStartVoiceCall(targetUser);
                      }
                }
                className={`group rounded-2xl border border-emerald-200 bg-white flex [width:var(--btn)] [height:var(--btn)] [font-size:var(--btn-font)] shrink-0 flex-col items-center justify-center px-[0.33em] py-[0.67em] text-emerald-700 transition dark:border-emerald-500/30 dark:bg-slate-900 dark:text-emerald-200 ${
                  isVoiceCallDisabled
                    ? "opacity-40 cursor-not-allowed"
                    : "hover:border-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-500/10 cursor-pointer"
                }`}
                aria-label="Voice call"
              >
                <div className="inline-flex aspect-square h-[3.67em] w-[3.67em] items-center justify-center rounded-full">
                  <Phone size={actionIconSize} className={isVoiceCallDisabled ? "" : "icon-anim-pop"} />
                </div>
                <p className="mt-[0.33em] whitespace-nowrap text-[1em] leading-tight font-semibold">Call</p>
              </button>
            ) : null}
            {!isGroup && !isChannel && showCallButtons && onStartVideoCall ? (
              <button
                type="button"
                disabled={isVideoCallDisabled}
                title={
                  videoCallsDisabled
                    ? "Video calls are disabled by the server"
                    : isDeletedTarget
                      ? "Calls unavailable for deleted account"
                      : !callSupported
                        ? "Calls require a secure connection"
                        : isInCall
                          ? "Already in a call"
                          : undefined
                }
                onClick={
                  isVideoCallDisabled
                    ? undefined
                    : () => {
                        handleClose();
                        onStartVideoCall(targetUser);
                      }
                }
                className={`group rounded-2xl border border-emerald-200 bg-white flex [width:var(--btn)] [height:var(--btn)] [font-size:var(--btn-font)] shrink-0 flex-col items-center justify-center px-[0.33em] py-[0.67em] text-emerald-700 transition dark:border-emerald-500/30 dark:bg-slate-900 dark:text-emerald-200 ${
                  isVideoCallDisabled
                    ? "opacity-40 cursor-not-allowed"
                    : "hover:border-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-500/10 cursor-pointer"
                }`}
                aria-label="Video call"
              >
                <div className="inline-flex aspect-square h-[3.67em] w-[3.67em] items-center justify-center rounded-full">
                  <Video size={actionIconSize} className={isVideoCallDisabled ? "" : "icon-anim-pop"} />
                </div>
                <p className="mt-[0.33em] whitespace-nowrap text-[1em] leading-tight font-semibold">Video</p>
              </button>
            ) : null}
            <button
              type="button"
              onClick={onToggleMute}
              className="group rounded-2xl border border-emerald-200 bg-white flex [width:var(--btn)] [height:var(--btn)] [font-size:var(--btn-font)] shrink-0 flex-col items-center justify-center px-[0.33em] py-[0.67em] text-emerald-700 transition hover:border-emerald-300 hover:bg-emerald-50 dark:border-emerald-500/30 dark:bg-slate-900 dark:text-emerald-200 dark:hover:bg-emerald-500/10 cursor-pointer"
            >
              <div className="inline-flex aspect-square h-[3.67em] w-[3.67em] items-center justify-center rounded-full">
                {muted ? (
                  <Volume2 size={actionIconSize} className="icon-anim-sway" />
                ) : (
                  <VolumeX size={actionIconSize} className="icon-anim-sway" />
                )}
              </div>
              <p className="mt-[0.33em] whitespace-nowrap text-[1em] leading-tight font-semibold">
                {muted ? "Unmute" : "Mute"}
              </p>
            </button>
            {showSecretChatAction ? (
              <button
                type="button"
                disabled={secretChatDisabled}
                onClick={() => !secretChatDisabled && onStartSecretChat(targetUser.username)}
                className={`group rounded-2xl border border-emerald-200 bg-white flex [width:var(--btn)] [height:var(--btn)] [font-size:var(--btn-font)] shrink-0 flex-col items-center justify-center px-[0.33em] py-[0.67em] text-emerald-700 transition dark:border-emerald-500/30 dark:bg-slate-900 dark:text-emerald-200 ${
                  secretChatDisabled
                    ? "opacity-40 cursor-not-allowed"
                    : "hover:border-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-500/10 cursor-pointer"
                }`}
                aria-label="Secret chat"
              >
                <div className="inline-flex aspect-square h-[3.67em] w-[3.67em] items-center justify-center rounded-full">
                  <Lock size={actionIconSize} className={secretChatDisabled ? "" : "icon-anim-bob"} />
                </div>
                <p className="mt-[0.33em] whitespace-nowrap text-[1em] leading-tight font-semibold">Secret chat</p>
              </button>
            ) : null}
            {isGroup || isChannel ? (
              <button
                type="button"
                onClick={onLeaveGroup}
                className="group rounded-2xl border border-rose-200 bg-rose-50 flex [width:var(--btn)] [height:var(--btn)] [font-size:var(--btn-font)] shrink-0 flex-col items-center justify-center px-[0.33em] py-[0.67em] text-rose-600 transition hover:border-rose-300 hover:bg-rose-100 dark:border-rose-500/30 dark:bg-rose-900/30 dark:text-rose-200 dark:hover:bg-rose-900/45 cursor-pointer"
              >
                <div className="inline-flex aspect-square h-[3.67em] w-[3.67em] items-center justify-center rounded-full">
                  <LogOut size={actionIconSize} className="icon-anim-slide" />
                </div>
                <p className="mt-[0.33em] whitespace-nowrap text-[1em] leading-tight font-semibold">Leave</p>
              </button>
            ) : null}
          </div>
        ) : null}

        {isSecretChat && keyPicture ? (
          <div className="mt-4 rounded-2xl border border-emerald-200 p-3 dark:border-emerald-500/30">
            <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-700 dark:text-slate-200">
              <KeyRound size={14} />
              Encryption Key
            </p>
            <button
              type="button"
              onClick={() => setShowEncryptionKey((prev) => !prev)}
              aria-label={showEncryptionKey ? "Hide encryption key" : "Show encryption key"}
              aria-pressed={showEncryptionKey}
              className="mt-2 flex w-full items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 text-left text-xs text-emerald-800 transition hover:border-emerald-300 hover:bg-emerald-50 focus:outline-hidden focus:ring-2 focus:ring-emerald-300/60 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200 dark:hover:bg-emerald-500/15"
            >
              <span
                data-testid="secret-chat-key-picture"
                aria-hidden={showEncryptionKey ? undefined : true}
                className="min-w-0 flex-1 break-all font-mono tracking-wider"
                dir="ltr"
              >
                {showEncryptionKey ? keyPicture : "•".repeat(32)}
              </span>
              <span className="ml-1 shrink-0 text-emerald-600 dark:text-emerald-400">
                {showEncryptionKey ? (
                  <EyeOff size={14} className="icon-anim-peek" />
                ) : (
                  <Eye size={14} className="icon-anim-peek" />
                )}
              </span>
            </button>
          </div>
        ) : null}

        {onStartSecretChatError ? (
          <p
            role="alert"
            className="mt-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-900/40 dark:text-rose-200"
          >
            {onStartSecretChatError}
          </p>
        ) : null}

        {!isReadOnly && (isGroup || isChannel) && canViewInvite ? (
          <div className="mt-4 rounded-2xl border border-emerald-200 p-3 dark:border-emerald-500/30">
            <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
              Invite link
            </p>
            <button
              type="button"
              onClick={handleCopyInviteLink}
              disabled={!inviteLink || inviteLinkLoading}
              className="mt-2 flex w-full items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 text-left text-xs text-emerald-800 transition hover:border-emerald-300 hover:bg-emerald-50 focus:outline-hidden focus:ring-2 focus:ring-emerald-300/60 disabled:cursor-default disabled:opacity-70 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200 dark:hover:bg-emerald-500/15"
              aria-label="Copy invite link"
            >
              <span className="min-w-0 flex-1 break-all">
                {inviteLinkLoading ? (
                  <span className="inline-flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
                    <LoaderCircle size={13} className="animate-spin text-emerald-500" />
                    Loading...
                  </span>
                ) : (
                  inviteLink || "No invite link available."
                )}
              </span>
              {inviteLink && !inviteLinkLoading ? (
                <span className="ml-1 shrink-0 text-emerald-600 dark:text-emerald-400">
                  {inviteCopied ? <Check size={14} /> : <Copy size={14} />}
                </span>
              ) : null}
            </button>
          </div>
        ) : null}

        {isChannel && remoteChannelAvailable && Boolean(Number(chat?.remote_channel_enabled || 0)) ? (
          <div className="mt-4 rounded-2xl border border-emerald-200 p-3 dark:border-emerald-500/30">
            <div className="flex items-center justify-between">
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                Connection
              </p>
              {remoteChannelStatus === null ? (
                <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                  <LoaderCircle size={14} className="animate-spin text-emerald-500" />
                  Loading...
                </span>
              ) : null}
            </div>
            {remoteChannelStatus !== null && remoteChannelStatus?.source?.enabled ? (
              <>
                <div className="mt-3">
                  <div className="flex w-full items-center justify-between rounded-2xl border border-emerald-200/70 bg-white/90 px-4 py-3 text-sm font-semibold text-emerald-700 dark:border-emerald-500/30 dark:bg-slate-900/50 dark:text-emerald-200">
                    <span className="flex items-center gap-3">
                      <SatelliteDish size={18} />
                      Remote Channel
                    </span>
                    <span className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
                      {remoteChannelStatus.source.provider === "telegram" ? (
                        <TelegramIcon size={18} className="shrink-0" />
                      ) : remoteChannelStatus.source.provider === "songbird" ? (
                        <SongbirdIcon size={18} />
                      ) : (
                        <span>{remoteChannelStatus.source.provider}:</span>
                      )}
                      <span className="truncate">
                        {remoteChannelStatus.source.sourceUsername || remoteChannelStatus.source.sourceChatId || remoteChannelStatus.source.sourceUrl}
                      </span>
                    </span>
                  </div>
                </div>
                {isOwner ? (
                  <div className="mt-3">
                    <RemoteChannelQueueStatus 
                      queue={remoteChannelStatus.source?.queue || {}} 
                      sourceEnabled={Boolean(remoteChannelStatus.source?.enabled)}
                      readOnly={false}
                      onPause={remoteChannelStatus.source?.paused ? null : (remoteActionLoading ? null : handlePauseRemoteChannel)}
                      onResume={remoteChannelStatus.source?.paused ? (remoteActionLoading ? null : handleResumeRemoteChannel) : null}
                      onSkip={remoteActionLoading ? null : handleSkipQueueItem}
                      onSkipAll={remoteActionLoading ? null : handleSkipAllQueueItems}
                      onTestConnection={remoteActionLoading || testConnectionLoading ? null : handleTestConnection}
                      testConnectionResult={testConnectionResult}
                      testConnectionLoading={testConnectionLoading}
                      actionLoading={remoteActionLoading}
                    />
                  </div>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}

        {canSeeMembers ? (
          <div className="mt-4 rounded-2xl border border-emerald-200/80 p-3 dark:border-emerald-500/30">
            <p className="mb-3 text-sm font-semibold text-slate-700 dark:text-slate-200">
              Members
            </p>
            <div className="relative">
              <input
                value={memberQuery}
                onChange={(event) => {
                  setMemberQuery(event.target.value);
                  setMemberLimit(membersBatchSize);
                }}
                placeholder="Search members"
                lang={memberQueryHasPersian ? "fa" : "en"}
                dir={memberQueryHasPersian ? "rtl" : "ltr"}
                className={`w-full rounded-2xl border border-emerald-200 bg-white px-4 py-2.5 pr-14 text-sm text-slate-700 outline-hidden transition focus:border-emerald-400 focus:ring-2 focus:ring-emerald-300/60 dark:border-emerald-500/30 dark:bg-slate-900 dark:text-slate-100 ${
                  memberQueryHasPersian ? "font-fa text-right" : "text-left"
                }`}
                style={{ unicodeBidi: "plaintext" }}
              />
              {memberQuery.trim() ? (
                <button
                  type="button"
                  onClick={() => setMemberQuery("")}
                  className="absolute right-1 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full border border-transparent bg-transparent text-rose-600 transition hover:bg-rose-100 hover:shadow-[0_0_18px_rgba(244,63,94,0.22)] dark:text-rose-200 dark:hover:bg-rose-500/10"
                >
                  <Close size={14} className="icon-anim-pop" />
                </button>
              ) : null}
            </div>

            <div
              className="app-scroll mt-3 max-h-72 space-y-2 overflow-y-auto pr-1"
              ref={membersListRef}
            >
              {visibleMembers.map((member) => {
                const label = member.nickname || member.username;
                const memberInitials = getAvatarInitials(label);
                const memberIsOwner =
                  String(member.role || "").toLowerCase() === "owner";
                const memberIsOnline =
                  String(member.status || "").toLowerCase() === "online";
                return (
                  <ContextMenuSurface
                    as="div"
                    key={`member-row-${member.id}`}
                    className="flex items-center gap-2 rounded-xl border border-emerald-100/80 bg-white/80 px-2 py-2 transition hover:border-emerald-300 hover:shadow-[0_0_20px_rgba(16,185,129,0.18)] dark:border-emerald-500/20 dark:bg-slate-900/70 dark:hover:border-emerald-500/35 dark:hover:shadow-[0_0_18px_rgba(16,185,129,0.12)]"
                    contextMenu={{
                      isMobile:
                        typeof window !== "undefined" &&
                        window.matchMedia("(max-width: 767px) and (pointer: coarse)")
                          .matches,
                      onOpen: ({ event, targetEl, isMobile }) =>
                        onOpenUserContextMenu?.({
                          kind: "user",
                          event,
                          targetEl,
                          isMobile,
                          data: {
                            member,
                            sourceChatType: chat?.type || "",
                            onOpenProfile: onOpenMember,
                          },
                        }),
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => onOpenMember?.(member)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <Avatar
                        src={member.avatar_url}
                        alt={label}
                        name={label}
                        color={member.color || "#10b981"}
                        initials={memberInitials}
                        className="h-8 w-8 text-xs"
                      />
                      <div className="min-w-0">
                        <Tooltip label={label} asChild>
                          <p
                            className="flex items-center gap-0.5 truncate text-sm font-semibold"
                            dir="ltr"
                          >
                            <span className={`truncate ${hasPersian(label) ? "font-fa" : ""}`} dir="auto">{label}</span>
                            {Boolean(member.user_verified) && <VerifiedBadge size={14} />}
                            <UserRoleBadge role={member.user_role} size={14} />
                          </p>
                        </Tooltip>
                        <p
                          className={`truncate text-xs ${
                            memberIsOnline
                              ? "font-semibold text-emerald-500 dark:text-emerald-300"
                              : "text-slate-500 dark:text-slate-400"
                          }`}
                        >
                          {memberIsOnline ? "online" : "last seen recently"}
                        </p>
                      </div>
                    </button>
                    {memberIsOwner ? (
                      <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200">
                        Owner
                      </span>
                    ) : null}
                    {isOwner && !memberIsOwner ? (
                      <button
                        type="button"
                        onClick={() => onRemoveMember?.(member)}
                        className="rounded-full border border-rose-200 bg-rose-50 px-2 py-1 text-[10px] font-semibold text-rose-600 transition hover:border-rose-300 hover:bg-rose-100 hover:shadow-[0_0_14px_rgba(229,62,95,0.2)] dark:border-rose-500/30 dark:bg-rose-900/30 dark:text-rose-200 dark:hover:bg-rose-500/10"
                      >
                        Remove
                      </button>
                    ) : null}
                  </ContextMenuSurface>
                );
              })}
            </div>

            {hasMoreMembers ? (
              <div ref={membersSentinelRef} className="mt-2 h-4" aria-hidden="true" />
            ) : null}
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
