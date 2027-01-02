import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  CheckCheck,
  Clock12,
  ClockFading,
  Eye,
  File,
  Forward,
  Ghost,
  ImageIcon,
  Mic,
  Phone,
  Reply,
  Video,
} from "../../../icons/lucide.js";
import { SongbirdIcon, TelegramIcon } from "../../../icons/BrandIcons.jsx";
import { hasPersian } from "../../../utils/fontUtils.js";
import { isSecretChatEnvelopeBody } from "../../../utils/secretChatMessages.js";
import { getAvatarInitials } from "../../../utils/avatarInitials.js";
import { formatCompactCount, formatDayLabel } from "../../../utils/chatFormat.js";
import ContextMenuSurface from "../../context-menu/ContextMenuSurface.jsx";
import { MessageFiles } from "../media/MessageFiles.jsx";
import {
  renderMarkdownBlock,
  renderMarkdownInlinePlain,
} from "../../../utils/markdown.js";
import { copyTextToClipboard } from "../../../utils/clipboard.js";
import {
  extractMessageBodyText,
  FILE_SUMMARY_PATTERN,
  getCallLogLabel,
  parseCallLogBody,
  formatCallDuration,
} from "../../../utils/messageContent.js";
import { resolveMention, getCachedMention } from "../../../utils/mentions.js";
import { summarizeFiles } from "../../../utils/messagePreview.js";
import { resolveForwardedTarget } from "../../../utils/forwardOrigin.js";
import Avatar from "../../common/Avatar.jsx";
import UserRoleBadge from "../../common/UserRoleBadge.jsx";
import VerifiedBadge from "../../common/VerifiedBadge.jsx";
import Tooltip from "../../common/Tooltip.jsx";

const MAX_MESSAGE_HTML_CACHE_ENTRIES = 800;
const messageBodyHtmlCache = new Map();
const replyPreviewHtmlCache = new Map();

const readCachedHtml = (cache, key) => {
  if (!key || !cache.has(key)) return null;
  const value = cache.get(key);
  cache.delete(key);
  cache.set(key, value);
  return value;
};

const writeCachedHtml = (cache, key, value) => {
  if (!key) return value;
  cache.set(key, value);
  while (cache.size > MAX_MESSAGE_HTML_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
  return value;
};

const getMessageIdentity = (msg) =>
  String(msg?._clientId ?? msg?._serverId ?? msg?.id ?? "");

const getFileSignature = (files) =>
  (Array.isArray(files) ? files : [])
    .map((file) =>
      [
        file?.id ?? file?._localId ?? "",
        file?.url ?? file?._localUrl ?? "",
        file?.mimeType ?? "",
        file?.kind ?? "",
        file?.processing ? 1 : 0,
        Number(file?.sizeBytes || 0) || 0,
        Number(file?.width || 0) || 0,
        Number(file?.height || 0) || 0,
        Number(file?.durationSeconds || 0) || 0,
      ].join(":"),
    )
    .join("|");

const getReplySignature = (replyTarget) => {
  if (!replyTarget) return "";
  return [
    replyTarget?.id ?? "",
    replyTarget?.icon ?? "",
    replyTarget?.body ?? "",
    replyTarget?.displayName ?? "",
    replyTarget?.nickname ?? "",
    replyTarget?.username ?? "",
    replyTarget?.color ?? "",
  ].join("::");
};

const getSystemEventSignature = (systemEvent) => {
  if (!systemEvent) return "";
  return [
    systemEvent?.type ?? "",
    systemEvent?.text ?? "",
    systemEvent?.name ?? "",
    systemEvent?.suffix ?? "",
  ].join("::");
};

const getMessageRenderSignature = (msg) => {
  if (!msg) return "";
  return [
    getMessageIdentity(msg),
    msg?.body ?? "",
    msg?.edited_body ?? "",
    Number(msg?.edited || 0) || 0,
    msg?._edited ? 1 : 0,
    msg?.read_at ?? "",
    msg?.read_by_user_id ?? "",
    msg?._delivery ?? "",
    Number(msg?._uploadProgress ?? 0) || 0,
    msg?._processingPending ? 1 : 0,
    msg?.created_at ?? "",
    msg?.expiresAt ?? msg?.expires_at ?? "",
    msg?._timeLabel ?? "",
    msg?._dayKey ?? "",
    msg?._dayLabel ?? "",
    msg?.username ?? "",
    msg?.nickname ?? "",
    msg?.avatar_url ?? "",
    msg?.color ?? "",
    msg?.user_verified ?? "",
    msg?.user_role ?? "",
    msg?.forwarded_from_chat_id ?? "",
    msg?.forwarded_from_user_id ?? "",
    msg?.forwarded_from_label ?? "",
    msg?.forwarded_from_username ?? "",
    msg?.forwarded_from_avatar_url ?? "",
    msg?.forwarded_from_color ?? "",
    getReplySignature(msg?.replyTo),
    getSystemEventSignature(msg?._systemEvent),
    msg.reactions?.map(({ emoji, count, mine }) => `${emoji}:${count}:${mine}`).join(",") ?? "",
    getFileSignature(msg?.files),
    getFileSignature(msg?._files),
  ].join("~~");
};

export const MessageItem = memo(function MessageItem({
  msg,
  isFirstInGroup,
  user,
  formatTime,
  unreadMarkerId,
  messageFilesProps,
  getMessageDayLabel,
  isDesktop,
  isMobileTouchDevice,
  isGroupChat = false,
  isChannelChat = false,
  isSavedChat = false,
  isSecretChat = false,
  chatId = null,
  chatName = "",
  chatColor = null,
  seenCount = null,
  onOpenSenderProfile,
  onOpenMention,
  onOpenForwardOrigin,
  forwardedChat = null,
  forwardedChatStatus = null,
  forwardedUser = null,
  forwardedUserStatus = null,
  mentionRefreshToken: _mentionRefreshToken = 0,
  onReply,
  onForwardMessage,
  onJumpToMessage,
  onCallLogCall = null,
  canSwipeReply = true,
  onReact,
  onOpenContextMenu,
  visibilityRef = null,
  sseConnected = true,
  isOffline = false,
}) {
  const isOwn = !isChannelChat && msg.username === user.username;
  const isRead = Boolean(msg.read_at) || isSavedChat;
  const isEdited = Boolean(Number(msg?.edited || 0) || msg?._edited);
  const deletedForwardOriginColor = "#94a3b8";
  const forwardedFromChatId = msg?.forwarded_from_chat_id ? String(msg.forwarded_from_chat_id).trim() : null;
  const forwardedFromUserId = msg?.forwarded_from_user_id ? String(msg.forwarded_from_user_id).trim() : null;
  const storedForwardedLabel = String(msg?.forwarded_from_label || "").trim();
  const clientRequestId = String(
    msg?.client_request_id || msg?.clientRequestId || msg?._clientId || "",
  ).trim();
  const isRemoteForwardedOrigin = Boolean(
    /^remote:/i.test(clientRequestId) &&
      isChannelChat &&
      !forwardedFromChatId &&
      !forwardedFromUserId &&
      storedForwardedLabel,
  );
  const remoteForwardedChatId =
    isRemoteForwardedOrigin
      ? String(chatId || msg?.chat_id || msg?.chatId || msg?._chatId || "").trim()
      : null;
  // Derive the provider from the client_request_id prefix
  const remoteForwardedProvider = isRemoteForwardedOrigin
    ? /^remote:tg:/i.test(clientRequestId)
      ? "telegram"
      : /^remote:sb:/i.test(clientRequestId)
        ? "songbird"
        : "unknown"
    : null;
  const forwardedFromUsername = String(msg?.forwarded_from_username || "").trim();
  const liveForwardedChatName = String(forwardedChat?.name || "").trim();
  const liveForwardedUserName = String(
    forwardedUser?.nickname || forwardedUser?.username || "",
  ).trim();
  const isDeletedForwardedChat =
    Boolean(forwardedFromChatId) &&
    forwardedChatStatus !== "ready" &&
    !forwardedChat;
  const isDeletedForwardedUser =
    Boolean(forwardedFromUserId) &&
    forwardedUserStatus !== "ready" &&
    !forwardedUser;
  const forwardedFromLabel = forwardedFromChatId
    ? isDeletedForwardedChat
      ? "Hidden"
      : liveForwardedChatName || storedForwardedLabel
    : forwardedFromUserId
      ? isDeletedForwardedUser
        ? "Hidden"
        : liveForwardedUserName || storedForwardedLabel
      : storedForwardedLabel;
  const forwardedLabelHasPersian = hasPersian(forwardedFromLabel);
  const forwardedOriginAvatarUrl = forwardedFromChatId
    ? isDeletedForwardedChat
      ? ""
      : String(forwardedChat?.group_avatar_url || "").trim()
    : forwardedFromUserId
      ? isDeletedForwardedUser
        ? ""
        : String(forwardedUser?.avatar_url || msg?.forwarded_from_avatar_url || "").trim()
      : String(msg?.forwarded_from_avatar_url || "").trim();
  const forwardedOriginColor = forwardedFromChatId
    ? isDeletedForwardedChat
      ? deletedForwardOriginColor
      : String(forwardedChat?.group_color || "#10b981").trim() || "#10b981"
    : forwardedFromUserId
      ? isDeletedForwardedUser
        ? deletedForwardOriginColor
        : String(
            forwardedUser?.color || msg?.forwarded_from_color || "#10b981",
          ).trim() || "#10b981"
      : isRemoteForwardedOrigin
        ? "#10b981"
        : String(msg?.forwarded_from_color || "#10b981").trim() || "#10b981";
  const forwardedTarget = resolveForwardedTarget({
    forwardedFromChatId,
    forwardedFromUserId,
    forwardedFromUsername,
    forwardedFromLabel,
    forwardedOriginAvatarUrl,
    forwardedOriginColor,
    remoteForwardedChatId,
    storedForwardedLabel,
    chatName,
    chatColor,
    isDeletedForwardedChat,
    isDeletedForwardedUser,
  });
  const isForwarded = forwardedFromChatId
    ? Boolean(forwardedFromLabel)
    : forwardedFromUserId
      ? Boolean(forwardedFromLabel)
      : Boolean(forwardedFromLabel);
  const messageFiles = Array.isArray(msg.files) ? msg.files : [];
  const hasFiles = messageFiles.length > 0;
  const generatedSummaryText = hasFiles
    ? summarizeFiles(messageFiles, String(msg?._uploadType || "").toLowerCase())
    : "";
  const getFileRenderType = messageFilesProps?.getFileRenderType;
  const hasMediaFiles = getFileRenderType
    ? messageFiles.some((file) => {
        const type = getFileRenderType(file);
        return type === "image" || type === "video";
      })
    : true;
  const hasUploadInProgress =
    Array.isArray(msg._files) &&
    msg._files.length > 0 &&
    Number(msg._uploadProgress ?? 100) < 100;
  const isSending =
    msg._delivery === "sending" ||
    hasUploadInProgress ||
    Boolean(msg._processingPending);
  const isFailed = msg._delivery === "failed";
  const bodyText = extractMessageBodyText(msg?.body);
  const normalizedBodyText = String(bodyText || "").trim();
  const callLog = parseCallLogBody(normalizedBodyText);
  const callLogLabel = callLog
    ? getCallLogLabel(callLog, Boolean(isOwn))
    : null;
  const hasMixedVoiceAndOtherFiles =
    hasFiles &&
    messageFiles.some((file) =>
      String(file?.mimeType || "").toLowerCase().startsWith("audio/"),
    ) &&
    messageFiles.some(
      (file) =>
        !String(file?.mimeType || "").toLowerCase().startsWith("audio/"),
    );
  const shouldHideGeneratedFileBody =
    hasFiles &&
    (!normalizedBodyText ||
      FILE_SUMMARY_PATTERN.test(normalizedBodyText) ||
      normalizedBodyText.startsWith("sb-enc-v1:") ||
      normalizedBodyText === generatedSummaryText ||
      (hasMixedVoiceAndOtherFiles &&
        /^Sent a voice message$/i.test(normalizedBodyText)));
  const messageBodyRef = useRef(null);
  const suppressCodeClickUntilRef = useRef(0);
  const mentionDebugEnabled =
    typeof window !== "undefined" &&
    window.localStorage?.getItem("sb-debug-mentions") === "1";
  const [mentionDebug, setMentionDebug] = useState(null);
  const onOpenMentionRef = useRef(onOpenMention);
  useEffect(() => {
    onOpenMentionRef.current = onOpenMention;
  }, [onOpenMention]);
  const messageIdentity = getMessageIdentity(msg);
  const markdownHtml = useMemo(() => {
    const cacheKey = `${messageIdentity}::${bodyText}::${Number(
      msg?.edited || 0,
    )}::${msg?._edited ? 1 : 0}`;
    const cached = readCachedHtml(messageBodyHtmlCache, cacheKey);
    if (cached !== null) return cached;
    return writeCachedHtml(messageBodyHtmlCache, cacheKey, renderMarkdownBlock(bodyText));
  }, [bodyText, messageIdentity, msg?._edited, msg?.edited]);
  const hasMarkdownCodeBlock =
    typeof markdownHtml === "string" && markdownHtml.includes("sb-code-block");

  useEffect(() => {
    const container = messageBodyRef.current;
    if (!container) return;
    const mayContainMentionSyntax = /(^|[^a-z0-9._])@[a-z0-9._]{3,}/i.test(
      bodyText,
    );
    const mayContainCopyableCode =
      typeof markdownHtml === "string" &&
      (markdownHtml.includes("sb-code-block") || markdownHtml.includes("<code"));
    const markInvalid = (el) => {
      const now = Date.now();
      const lastValid = Number(el.dataset.sbMentionValidAt || 0);
      if (lastValid && now - lastValid < 30000) {
        el.dataset.sbMentionInvalidAt = String(now);
        return;
      }
      el.classList.remove("sb-mention-active");
      el.dataset.sbMentionInvalidAt = String(now);
    };
    const markValid = (el) => {
      el.classList.add("sb-mention-active");
      el.dataset.sbMentionValidAt = String(Date.now());
      if (el.dataset.sbMentionInvalidAt) {
        delete el.dataset.sbMentionInvalidAt;
      }
    };
    const handleMentionClick = (event) => {
      const target = event?.target;
      if (!target || typeof target.closest !== "function") return;
      const mentionEl = target.closest(".sb-mention");
      if (!mentionEl || !container.contains(mentionEl)) return;
      const rawMention =
        mentionEl.dataset.mention ||
        String(mentionEl.textContent || "")
          .trim()
          .replace(/^@/, "");
      const mention = String(rawMention || "").toLowerCase();
      if (!mention) return;

      // Open the modal immediately with cached data (if available) so the
      // user sees something right away, then refresh in the background.
      const cached = getCachedMention(mention, { allowStale: true });
      if (cached?.status === "valid" && cached.data) {
        markValid(mentionEl);
        if (typeof onOpenMentionRef.current === "function") {
          onOpenMentionRef.current(cached.data);
        }
      }

      const needsLoad = !cached || cached.status !== "valid";
      if (needsLoad) {
        mentionEl.classList.add("sb-mention-loading");
      }

      resolveMention(mention, user.username, {
        fallbackToCacheOnError: true,
        // Force a fresh fetch only when there was no usable cache hit
        force: needsLoad,
      }).then((result) => {
        mentionEl.classList.remove("sb-mention-loading");
        if (!result || result.status !== "valid") {
          markInvalid(mentionEl);
          return;
        }
        markValid(mentionEl);
        // If we already opened with cached data, the modal is already visible;
        // openMentionProfile will update it with fresh data.
        if (typeof onOpenMentionRef.current === "function") {
          onOpenMentionRef.current(result.data);
        }
      });
    };
    if (mayContainMentionSyntax) {
      container.addEventListener("click", handleMentionClick);
    }
    if (mentionDebugEnabled) {
      const totalMentions = container.querySelectorAll(".sb-mention").length;
      const activeMentions =
        container.querySelectorAll(".sb-mention-active").length;
      setMentionDebug((prev) => {
        if (
          prev &&
          prev.total === totalMentions &&
          prev.active === activeMentions
        ) {
          return prev;
        }
        return {
          total: totalMentions,
          active: activeMentions,
        };
      });
    }
    if (mayContainCopyableCode) {
      const resetCodeButtonState = (button, state, label) => {
        if (!button) return;
        button.dataset.state = state;
        button.setAttribute("aria-label", label);
      };
      const enhanceCodeElements = () => {
        const blocks = container.querySelectorAll(".sb-code-block");
        blocks.forEach((block) => {
          if (block.dataset.sbEnhanced === "1") return;
          block.dataset.sbEnhanced = "1";
        });
        const inlineCodes = container.querySelectorAll("code");
        inlineCodes.forEach((codeEl) => {
          if (codeEl.closest("pre")) return;
          if (codeEl.dataset.sbEnhanced === "1") return;
          codeEl.dataset.sbEnhanced = "1";
          codeEl.tabIndex = 0;
          codeEl.setAttribute("role", "button");
          codeEl.setAttribute("aria-label", "Copy inline code");
          codeEl.classList.add("sb-inline-code-copyable");
        });
      };
      const handleCodeCopy = async ({ codeEl, button }) => {
        if (!codeEl) return;
        const copied = await copyTextToClipboard(codeEl.textContent || "");
        if (!button) return;
        if (copied) {
          resetCodeButtonState(button, "copied", "Copied");
        } else {
          resetCodeButtonState(button, "error", "Copy failed");
        }
        window.setTimeout(() => {
          resetCodeButtonState(button, "idle", "Copy code");
        }, 1200);
      };
      const handleCodeBlockClick = (event) => {
        if (Date.now() < suppressCodeClickUntilRef.current) return;
        const target = event?.target;
        if (!target || typeof target.closest !== "function") return;
        const button = target.closest(".sb-code-copy");
        const inlineCode = target.closest(".sb-inline-code-copyable");
        if (inlineCode && container.contains(inlineCode)) {
          event.preventDefault();
          void handleCodeCopy({ codeEl: inlineCode, button: null });
          return;
        }
        const block = button?.closest(".sb-code-block");
        if (!button || !block || !container.contains(block)) return;
        event.preventDefault();
        event.stopPropagation();
        void handleCodeCopy({
          codeEl: block.querySelector("pre.sb-code > code"),
          button: block.querySelector(".sb-code-copy"),
        });
      };
      const handleCodeBlockKeyDown = (event) => {
        const target = event?.target;
        if (!target || typeof target.closest !== "function") return;
        const inlineCode = target.closest(".sb-inline-code-copyable");
        if (inlineCode && container.contains(inlineCode)) {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          void handleCodeCopy({ codeEl: inlineCode, button: null });
          return;
        }
        const button = target.closest(".sb-code-copy");
        const block = button?.closest(".sb-code-block");
        if (!button || !block || !container.contains(block)) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        void handleCodeCopy({
          codeEl: block.querySelector("pre.sb-code > code"),
          button,
        });
      };
      let idleId = null;
      let timerId = null;
      if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
        idleId = window.requestIdleCallback(enhanceCodeElements, { timeout: 600 });
      } else {
        timerId = window.setTimeout(enhanceCodeElements, 40);
      }
      container.addEventListener("click", handleCodeBlockClick);
      container.addEventListener("keydown", handleCodeBlockKeyDown);
      return () => {
        if (mayContainMentionSyntax) {
          container.removeEventListener("click", handleMentionClick);
        }
        container.removeEventListener("click", handleCodeBlockClick);
        container.removeEventListener("keydown", handleCodeBlockKeyDown);
        if (
          idleId !== null &&
          typeof window !== "undefined" &&
          typeof window.cancelIdleCallback === "function"
        ) {
          window.cancelIdleCallback(idleId);
        }
        if (timerId !== null && typeof window !== "undefined") {
          window.clearTimeout(timerId);
        }
      };
    }
    return () => {
      if (mayContainMentionSyntax) {
        container.removeEventListener("click", handleMentionClick);
      }
    };
  }, [
    markdownHtml,
    user.username,
    mentionDebugEnabled,
    bodyText,
    onOpenForwardOrigin,
  ]);

  const formatSeenCount = (value) => {
    const count = Math.max(1, Number(value || 0));
    return formatCompactCount(count);
  };
  const formatExpiryBadge = () => {
    const files = Array.isArray(msg?.files) ? msg.files : [];
    const expiryCandidates = files
      .map((file) => new Date(file?.expiresAt || "").getTime())
      .filter((value) => Number.isFinite(value) && value > 0);
    const messageExpiryMs = new Date(msg?.expiresAt || "").getTime();
    if (Number.isFinite(messageExpiryMs) && messageExpiryMs > 0) {
      expiryCandidates.push(messageExpiryMs);
    }
    const expiryMs = expiryCandidates.sort((a, b) => a - b)[0];
    if (!expiryMs) return null;
    const diffMs = expiryMs - Date.now();
    if (diffMs <= 0) return null;
    const minuteMs = 60 * 1000;
    const hourMs = 60 * minuteMs;
    const dayMs = 24 * hourMs;
    if (diffMs < hourMs) {
      const minutes = Math.max(1, Math.ceil(diffMs / minuteMs));
      return { label: `${minutes}m`, danger: true };
    }
    if (diffMs < dayMs) {
      const hours = Math.max(1, Math.ceil(diffMs / hourMs));
      return { label: `${hours}h`, danger: true };
    }
    const dayDisplayBiasMs = 55 * minuteMs;
    const days = Math.max(1, Math.floor((diffMs + dayDisplayBiasMs) / dayMs));
    return { label: `${days}d`, danger: days <= 1 };
  };
  const expiryBadge = formatExpiryBadge();
  const dayLabel = getMessageDayLabel
    ? getMessageDayLabel(msg)
    : (msg?.created_at || msg?._createdAt)
      ? formatDayLabel(msg?.created_at || msg?._createdAt)
      : msg?._dayLabel || msg?._dayKey || "";
  const replyTarget = msg.replyTo || null;
  const replySignature = getReplySignature(replyTarget);
  const replyDisplayName =
    isChannelChat && replyTarget
      ? chatName || "Channel"
      : replyTarget?.displayName ||
        replyTarget?.nickname ||
        replyTarget?.username ||
        "Unknown";
  const replyColor =
    isChannelChat && replyTarget
      ? chatColor || "#10b981"
      : replyTarget?.color || "#10b981";
  const replyPreviewRaw =
    extractMessageBodyText(replyTarget?.body).trim() || "Message";
  const truncateReplyPreview = (value, maxChars = 90) => {
    const text = String(value || "");
    if (text.length <= maxChars) return text;
    return `${text.slice(0, maxChars).trimEnd()}...`;
  };
  const replyPreview = truncateReplyPreview(replyPreviewRaw);
  const replyBodyText = extractMessageBodyText(replyTarget?.body).trim();
  const replyCallLog = parseCallLogBody(replyBodyText);
  const replyCallLogLabel = replyCallLog
    ? getCallLogLabel(
        replyCallLog,
        String(replyTarget?.username || "").toLowerCase() ===
          String(user?.username || "").toLowerCase(),
      )
    : null;
  const isPluralMediaSummary =
    /^Sent \d+ (files|photos|videos|documents|media files)$/i.test(
      replyBodyText,
    );
  const isGenericReplyMediaText =
    /^Sent (a media file|a file|a photo|a video|a document|\d+ (files|photos|videos|documents|media files))$/i.test(
      replyBodyText,
    );
  const normalizedReplyPreview =
    isSecretChat && isSecretChatEnvelopeBody(replyTarget?.body)
      ? "Encrypted message"
      : replyCallLog
      ? replyCallLogLabel
      : replyTarget?.icon === "voice"
      ? /^Sent (a voice message|\d+ voice messages)$/i.test(replyBodyText)
        ? "Sent a voice message"
        : replyPreview
      : replyTarget?.icon === "video"
        ? isGenericReplyMediaText && !isPluralMediaSummary
          ? "Sent a video"
          : replyPreview
        : replyTarget?.icon === "image"
          ? isGenericReplyMediaText && !isPluralMediaSummary
            ? "Sent a photo"
            : replyPreview
          : replyPreview;
  const replyPreviewHtml = useMemo(
    () => {
      const cacheKey = `${messageIdentity}::reply::${replySignature}::${normalizedReplyPreview}`;
      const cached = readCachedHtml(replyPreviewHtmlCache, cacheKey);
      if (cached !== null) return cached;
      return writeCachedHtml(
        replyPreviewHtmlCache,
        cacheKey,
        renderMarkdownInlinePlain(normalizedReplyPreview),
      );
    },
    [messageIdentity, normalizedReplyPreview, replySignature],
  );
  const derivedReplyIcon = (() => {
    if (!replyTarget) return null;
    if (replyCallLog) return replyCallLog.type === "video" ? "video" : "callVoice";
    if (replyTarget.icon) return replyTarget.icon;
    if (/^Sent \d+ media files/i.test(replyPreview)) return "image";
    if (/^Sent (a voice message|\d+ voice messages)/i.test(replyPreview))
      return "voice";
    if (/^Sent (a video|\d+ videos)/i.test(replyPreview)) return "video";
    if (/^Sent (a photo|\d+ photos)/i.test(replyPreview)) return "image";
    if (/^Sent a media file/i.test(replyPreview)) return "image";
    if (/^Sent (a file|a document|\d+ documents|\d+ files)/i.test(replyPreview))
      return "document";
    return null;
  })();
  const isDeletedAuthor =
    String(msg.username || "").toLowerCase() === "deleted" ||
    String(msg.nickname || "").toLowerCase() === "deleted user";
  const senderName = isDeletedAuthor
    ? "Deleted account"
    : msg.nickname || msg.username || "Unknown";
  const senderInitials = getAvatarInitials(senderName);
  const senderColor = isDeletedAuthor ? "#94a3b8" : msg.color || "#10b981";
  const forwardedInitials = getAvatarInitials(forwardedFromLabel || "C");
  const forwardedOriginButtonLabel = forwardedFromLabel
    ? `Open forwarded origin: ${forwardedFromLabel}`
    : "Open forwarded origin";
  const canOpenForwardedOrigin = Boolean(forwardedTarget);
  const canOpenSenderProfile =
    !isDeletedAuthor && typeof onOpenSenderProfile === "function";
  const contextMenuMobileEnabled = !isDesktop && isMobileTouchDevice;
  const senderMenuMember = {
    id: msg.user_id || null,
    username: msg.username || "",
    nickname: msg.nickname || "",
    avatar_url: msg.avatar_url || "",
    color: msg.color || "#10b981",
    role: "",
  };
  const senderContextMenu = {
    disabled: !canOpenSenderProfile || !onOpenContextMenu,
    isMobile: contextMenuMobileEnabled,
    onOpen: ({ event, targetEl, isMobile }) =>
      onOpenContextMenu?.({
        kind: "user",
        event,
        targetEl,
        isMobile,
        data: {
          member: senderMenuMember,
          sourceChatType: isGroupChat ? "group" : "dm",
          onOpenProfile: () => onOpenSenderProfile?.(msg),
        },
      }),
  };
  const computedIsOffline =
    isOffline ||
    sseConnected === false ||
    (typeof navigator !== "undefined" && navigator.onLine === false);

  const reactionBar = !isSecretChat && msg.reactions?.length > 0 && (
    <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label="Message reactions" dir="ltr">
      {msg.reactions.map(({ emoji, count, mine }) => (
        <button
          key={emoji}
          type="button"
          aria-pressed={mine}
          aria-label={`${emoji} · ${count} ${count === 1 ? "reaction" : "reactions"}`}
          disabled={computedIsOffline}
          onDoubleClick={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            onReact?.(msg, emoji);
          }}
          className={`inline-flex min-h-8 min-w-11 items-center justify-center gap-1 rounded-full border px-2 text-xs font-semibold tabular-nums transition focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-60 ${
            mine
              ? "border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700 dark:border-emerald-300 dark:bg-emerald-300 dark:text-slate-950"
              : "border-slate-300/70 bg-white/70 text-slate-800 hover:border-emerald-500 dark:border-white/15 dark:bg-slate-950/50 dark:text-slate-100"
          }`}
        >
          <span className="text-base" aria-hidden="true">{emoji}</span>
          {count}
        </button>
      ))}
    </div>
  );

  const messageContextMenu = {
    disabled: !onOpenContextMenu,
    isMobile: contextMenuMobileEnabled,
    holdDelayMs:
      contextMenuMobileEnabled && canSwipeReply ? 650 : undefined,
    moveTolerancePx:
      contextMenuMobileEnabled && canSwipeReply ? 0 : undefined,
    onOpen: ({ event, targetEl, isMobile }) =>
      onOpenContextMenu?.({
        kind: "message",
        event,
        targetEl,
        isMobile,
        data: {
          message: msg,
          isOffline: computedIsOffline,
        },
      }),
  };
  const renderForwardedHeader = () => {
    if (!isForwarded) return null;
    return (
      <div className="mb-2 flex w-full flex-col items-start gap-1 self-start text-[11px] text-sky-400">
        <div className="flex items-center gap-1.5">
          <Forward size={14} className="shrink-0" />
          <span className="shrink-0 text-[10px] font-semibold italic">
            Forwarded from
          </span>
        </div>
        <button
          type="button"
          onClick={
            canOpenForwardedOrigin
              ? () => onOpenForwardOrigin?.(forwardedTarget)
              : undefined
          }
          disabled={!canOpenForwardedOrigin}
          className={`inline-flex max-w-full items-center gap-1.5 text-left font-semibold not-italic transition ${
            canOpenForwardedOrigin ? "hover:text-sky-300" : "cursor-default"
          }`}
          aria-label={forwardedOriginButtonLabel}
        >
          <Avatar
            src={forwardedOriginAvatarUrl}
            alt={forwardedFromLabel}
            name={forwardedFromLabel}
            color={forwardedOriginColor}
            initials={
              canOpenForwardedOrigin ? forwardedInitials : ""
            }
            placeholderContent={canOpenForwardedOrigin ? null : ""}
            className="h-4 w-4 shrink-0 text-[8px]"
          />
          {remoteForwardedProvider === "telegram" ? (
            <TelegramIcon size={13} className="shrink-0" />
          ) : remoteForwardedProvider === "songbird" ? (
            <SongbirdIcon size={13} />
          ) : null}
          <span className="inline-flex min-w-0 items-center gap-0.5">
            <Tooltip label={forwardedFromLabel} asChild>
              <span
                className={`min-w-0 max-w-[18rem] truncate ${
                  forwardedLabelHasPersian ? "font-fa" : ""
                }`}
                dir="auto"
                style={{ unicodeBidi: "isolate" }}
              >
                {remoteForwardedProvider === "telegram"
                  ? forwardedFromLabel.replace(/^telegram:\s*/i, "")
                  : remoteForwardedProvider === "songbird"
                    ? forwardedFromLabel.replace(/^songbird:\s*/i, "")
                    : forwardedFromLabel}
              </span>
            </Tooltip>
            {/* Verified badge: shown for forwarded users and verified forwarded chats */}
            {!isDeletedForwardedUser && Boolean(forwardedFromUserId) && Boolean(forwardedUser?.verified) && (
              <VerifiedBadge size={13} />
            )}
            {!isDeletedForwardedChat && Boolean(forwardedFromChatId) && Boolean(forwardedChat?.verified) && (
              <VerifiedBadge size={13} />
            )}
            {/* Role badge: only for forwarded users, not chats */}
            {!isDeletedForwardedUser && Boolean(forwardedFromUserId) && (
              <UserRoleBadge role={forwardedUser?.role} size={13} />
            )}
          </span>
        </button>
      </div>
    );
  };

  const touchStartXRef = useRef(0);
  const touchStartYRef = useRef(0);
  const touchDxRef = useRef(0);
  const touchDyRef = useRef(0);
  const trackingSwipeRef = useRef(false);
  const swipeGestureActiveRef = useRef(false);
  const activeSwipePointerIdRef = useRef(null);
  const [swipeOffset, setSwipeOffset] = useState(0);
  const [isSwiping, setIsSwiping] = useState(false);
  const swipeOffsetRef = useRef(0);
  const swipeRafRef = useRef(0);
  const swipeUserSelectRef = useRef(null);
  const swipeTouchCalloutRef = useRef(null);
  const swipeEndLockRef = useRef(false);
  const swipeProgress = Math.min(Math.abs(swipeOffset) / 90, 1);
  const showSwipeHint = !isDesktop && isMobileTouchDevice && canSwipeReply;

  const queueSwipeOffset = (value) => {
    swipeOffsetRef.current = value;
    if (swipeRafRef.current) return;
    swipeRafRef.current = window.requestAnimationFrame(() => {
      swipeRafRef.current = 0;
      setSwipeOffset(swipeOffsetRef.current);
    });
  };

  const resetSwipe = useCallback(() => {
    trackingSwipeRef.current = false;
    swipeGestureActiveRef.current = false;
    activeSwipePointerIdRef.current = null;
    setIsSwiping(false);
    swipeOffsetRef.current = 0;
    if (swipeRafRef.current) {
      window.cancelAnimationFrame(swipeRafRef.current);
      swipeRafRef.current = 0;
    }
    if (swipeUserSelectRef.current !== null) {
      document.body.style.userSelect = swipeUserSelectRef.current;
      swipeUserSelectRef.current = null;
    }
    if (swipeTouchCalloutRef.current !== null) {
      document.body.style.webkitTouchCallout = swipeTouchCalloutRef.current;
      swipeTouchCalloutRef.current = null;
    }
    setSwipeOffset(0);
  }, []);

  const handleSwipeEnd = useCallback(() => {
    if (swipeEndLockRef.current) return;
    swipeEndLockRef.current = true;
    const dx = touchDxRef.current;
    const dy = Math.abs(touchDyRef.current);
    const swipeOffset = swipeOffsetRef.current;
    const shouldReply = (swipeOffset <= -90 || dx <= -90) && dy < 90;
    resetSwipe();
    if (shouldReply) {
      onReply?.(msg);
    }
    window.setTimeout(() => {
      swipeEndLockRef.current = false;
    }, 0);
  }, [msg, onReply, resetSwipe]);

  useEffect(() => {
    return () => {
      if (swipeRafRef.current) {
        window.cancelAnimationFrame(swipeRafRef.current);
        swipeRafRef.current = 0;
      }
    };
  }, []);

  useEffect(() => {
    const handleWindowTouchEnd = () => {
      if (trackingSwipeRef.current) {
        handleSwipeEnd();
        return;
      }
      if (swipeOffsetRef.current === 0) return;
      resetSwipe();
    };
    window.addEventListener("touchend", handleWindowTouchEnd, { passive: true });
    window.addEventListener("touchcancel", handleWindowTouchEnd, {
      passive: true,
    });
    window.addEventListener("pointerup", handleWindowTouchEnd, { passive: true });
    window.addEventListener("pointercancel", handleWindowTouchEnd, {
      passive: true,
    });
    return () => {
      window.removeEventListener("touchend", handleWindowTouchEnd);
      window.removeEventListener("touchcancel", handleWindowTouchEnd);
      window.removeEventListener("pointerup", handleWindowTouchEnd);
      window.removeEventListener("pointercancel", handleWindowTouchEnd);
    };
  }, [handleSwipeEnd, resetSwipe]);

  return (
    <div
      id={`message-${msg.id}`}
      data-msg-day={dayLabel}
      data-msg-day-key={msg?._dayKey || ""}
      style={{ scrollMarginTop: "96px" }}
      ref={visibilityRef}
      className={`w-full max-w-full overflow-x-hidden px-0 pb-3 md:px-3 ${
        isFirstInGroup ? "pt-2" : ""
      }`}
    >
      {String(unreadMarkerId || "") === String(msg.id || "") ? (
        <div
          id={`unread-divider-${msg.id}`}
          className="flex items-center gap-3 py-3"
          style={{ scrollMarginTop: "96px" }}
        >
          <span className="h-px flex-1 bg-emerald-200/70 dark:bg-emerald-500/30" />
          <span className="rounded-full border border-emerald-200/60 bg-white/90 px-3 py-1 text-[11px] font-semibold text-emerald-700 dark:border-emerald-500/30 dark:bg-slate-950 dark:text-emerald-200">
            Unread Messages
          </span>
          <span className="h-px flex-1 bg-emerald-200/70 dark:bg-emerald-500/30" />
        </div>
      ) : null}
      {msg?._systemEvent ? (
        <div className="flex justify-center px-3 py-1 md:px-0">
          <span
            className="inline-flex max-w-full items-center justify-center rounded-full border border-emerald-200/60 bg-white/90 px-3 py-1 text-center text-[11px] font-semibold text-emerald-700 dark:border-emerald-500/30 dark:bg-slate-950 dark:text-emerald-200"
            style={{ lineHeight: 1.35 }}
          >
            <span className="min-w-0 truncate">
              <span
                className={`min-w-0 truncate ${
                  hasPersian(msg?._systemEvent?.name) ? "font-fa sb-fa-baseline-fix" : ""
                }`}
                dir="auto"
                style={{ unicodeBidi: "isolate" }}
              >
                {msg?._systemEvent?.name || "A member"}
              </span>{" "}
              <span
                dir="ltr"
                style={{ unicodeBidi: "isolate" }}
              >
                {msg?._systemEvent?.suffix || ""}
              </span>
            </span>
          </span>
        </div>
      ) : null}
      {!msg?._systemEvent ? (
        <div
          className={`relative flex w-full max-w-full px-3 md:px-0 ${
            isOwn ? "justify-end" : "justify-start"
          }`}
          style={{
            touchAction: "pan-y",
            userSelect: isSwiping ? "none" : "text",
          }}
          onPointerDownCapture={(event) => {
            if (isDesktop || !isMobileTouchDevice || !onReply) return;
            if (!canSwipeReply) return;
            if (event.pointerType !== "touch") return;
            const target = event.target;
            if (
              target &&
              target.closest?.(
                "button, input, textarea, select, label, [contenteditable='true']",
              )
            ) {
              return;
            }
            activeSwipePointerIdRef.current = event.pointerId;
            event.currentTarget.setPointerCapture?.(event.pointerId);
            trackingSwipeRef.current = true;
            setIsSwiping(false);
            touchStartXRef.current = event.clientX;
            touchStartYRef.current = event.clientY;
            touchDxRef.current = 0;
            touchDyRef.current = 0;
            swipeGestureActiveRef.current = false;
            swipeOffsetRef.current = 0;
            if (swipeUserSelectRef.current === null && typeof document !== "undefined") {
              swipeUserSelectRef.current = document.body.style.userSelect || "";
              document.body.style.userSelect = "none";
            }
            if (swipeTouchCalloutRef.current === null && typeof document !== "undefined") {
              swipeTouchCalloutRef.current =
                document.body.style.webkitTouchCallout || "";
              document.body.style.webkitTouchCallout = "none";
            }
          }}
          onPointerMoveCapture={(event) => {
            if (!trackingSwipeRef.current || !canSwipeReply) return;
            if (event.pointerType !== "touch") return;
            if (activeSwipePointerIdRef.current !== event.pointerId) return;
            const dx = event.clientX - touchStartXRef.current;
            const dy = event.clientY - touchStartYRef.current;
            touchDxRef.current = dx;
            touchDyRef.current = dy;
            const absDx = Math.abs(dx);
            const absDy = Math.abs(dy);
            if (!isSwiping && absDy > absDx * 2.4 && absDy > 28) {
              resetSwipe();
              return;
            }
            if (!isSwiping) {
              if (absDx < 3 && absDy < 3) {
                return;
              }
              const horizontalIntent = absDx > 3 && absDx > absDy * 0.15;
              if (!horizontalIntent) {
                return;
              }
              swipeGestureActiveRef.current = true;
              setIsSwiping(true);
            }
            if (event.cancelable) {
              event.preventDefault();
            }
            if (dx < 0) {
              queueSwipeOffset(Math.max(dx, -90));
            } else {
              queueSwipeOffset(0);
            }
          }}
          onPointerUpCapture={(event) => {
            if (!trackingSwipeRef.current) return;
            if (event.pointerType !== "touch") return;
            if (activeSwipePointerIdRef.current !== event.pointerId) return;
            if (swipeGestureActiveRef.current) {
              suppressCodeClickUntilRef.current = Date.now() + 320;
            }
            handleSwipeEnd();
          }}
          onPointerCancelCapture={(event) => {
            if (event.pointerType !== "touch") return;
            if (activeSwipePointerIdRef.current !== event.pointerId) return;
            if (swipeGestureActiveRef.current) {
              suppressCodeClickUntilRef.current = Date.now() + 320;
            }
            handleSwipeEnd();
          }}
        >
          {showSwipeHint ? (
            <div className="pointer-events-none absolute right-0 top-1/2 -translate-y-1/2">
              <div
                className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-500 text-white shadow-lg shadow-emerald-500/30"
                style={{
                  opacity: swipeProgress,
                  transform: `translateX(${124 - swipeProgress * 124}px) scale(${
                    0.5 + swipeProgress * 0.7
                  })`,
                }}
              >
                <Reply size={16} />
              </div>
            </div>
          ) : null}
          {!isOwn && isGroupChat && !isChannelChat ? (
            <div className="flex min-w-0 max-w-full items-end gap-2">
              <ContextMenuSurface
                as="button"
                type="button"
                onClick={
                  canOpenSenderProfile
                    ? () => onOpenSenderProfile?.(msg)
                    : undefined
                }
                className={canOpenSenderProfile ? "group" : ""}
                disabled={!canOpenSenderProfile}
                contextMenu={senderContextMenu}
              >
                <Avatar
                  src={!isDeletedAuthor ? msg.avatar_url : ""}
                  alt={senderName}
                  name={senderName}
                  color={senderColor}
                  initials={senderInitials}
                  placeholderContent={
                    isDeletedAuthor ? (
                      <Ghost size={12} className="text-slate-600" />
                    ) : (
                      senderInitials
                    )
                  }
                  className={`h-7 w-7 shrink-0 text-[10px] transition ${
                    canOpenSenderProfile
                      ? "group-hover:ring-2 group-hover:ring-emerald-300"
                      : ""
                  }`}
                />
              </ContextMenuSurface>
              <ContextMenuSurface
                as="div"
                data-message-bubble
                className={`relative rounded-2xl px-4 py-3 text-sm shadow-xs overflow-visible max-w-[calc(100vw-5.5rem)] sm:max-w-[86%] md:max-w-[min(84%,calc(100%-2rem))] ${
                  hasMarkdownCodeBlock ? "min-w-36" : "min-w-0"
                } ${
                  hasFiles
                    ? hasMediaFiles
                      ? "w-[min(52vw,18rem)] md:w-[min(44vw,22rem)] md:min-w-48"
                      : "w-fit max-w-full"
                    : "w-fit max-w-full"
                } bg-white text-slate-800 rounded-bl-md dark:bg-slate-800 dark:text-slate-100`}
                onDoubleClick={() => {
                  if (!isDesktop || !onReply) return;
                  onReply(msg);
                }}
                style={{
                  transform: swipeOffset
                    ? `translateX(${swipeOffset}px)`
                    : undefined,
                  transition: isSwiping ? "none" : "transform 160ms ease",
                  willChange: isSwiping ? "transform" : "auto",
                }}
                contextMenu={messageContextMenu}
              >
                <Tooltip label={senderName} asChild>
                  <ContextMenuSurface
                    as="button"
                    type="button"
                    onClick={
                      canOpenSenderProfile
                        ? () => onOpenSenderProfile?.(msg)
                        : undefined
                    }
                    disabled={!canOpenSenderProfile}
                    className={`mb-1 inline-flex max-w-[60vw] items-center gap-0.5 text-[11px] font-semibold transition ${
                      canOpenSenderProfile ? "hover:underline" : ""
                    } sm:max-w-[40vw] md:max-w-[28vw]`}
                    dir="ltr"
                    style={{ color: String(senderColor) }}
                    contextMenu={senderContextMenu}
                  >
                    <span className={`truncate ${hasPersian(senderName) ? "font-fa" : ""}`} dir="auto">{senderName}</span>
                    {!isDeletedAuthor && Boolean(msg.user_verified) && (
                      <VerifiedBadge size={14} />
                    )}
                    {!isDeletedAuthor && (
                      <UserRoleBadge role={msg.user_role} size={14} />
                    )}
                  </ContextMenuSurface>
                </Tooltip>
                {renderForwardedHeader()}
                {replyTarget ? (
                  <button
                    type="button"
                    onClick={() => onJumpToMessage?.(replyTarget.id)}
                    className="group mb-2 inline-flex w-full max-w-full min-w-0 items-center gap-2 overflow-hidden rounded-xl border border-emerald-200/70 bg-white/70 px-3 py-2.5 text-left text-xs text-slate-700 transition hover:border-emerald-300 hover:bg-white hover:shadow-[0_0_16px_rgba(16,185,129,0.18)] dark:border-emerald-500/30 dark:bg-slate-900/50 dark:text-slate-200 dark:hover:bg-slate-900/70 dark:hover:shadow-[0_0_16px_rgba(16,185,129,0.14)]"
                    aria-label={`Reply to ${replyDisplayName}`}
                  >
                    <span className="min-w-0 flex-1">
                      <Tooltip label={replyDisplayName} asChild>
                        <span
                          className="flex max-w-full items-center gap-0.5 truncate whitespace-nowrap"
                          dir="ltr"
                        >
                          <span
                            className={`min-w-0 truncate text-[10px] font-semibold ${
                              hasPersian(replyDisplayName) ? "font-fa" : ""
                            }`}
                            dir="auto"
                            style={{ color: String(replyColor), unicodeBidi: "isolate" }}
                          >
                          {replyDisplayName}
                          </span>
                          {Boolean(replyTarget?.verified) && (
                            <VerifiedBadge size={12} />
                          )}
                          {!isChannelChat && (
                            <UserRoleBadge role={replyTarget?.role} size={12} />
                          )}
                        </span>
                      </Tooltip>
                      <span
                        className={`flex max-w-full items-baseline gap-1 truncate whitespace-nowrap ${
                          hasPersian(normalizedReplyPreview) ? "font-fa" : ""
                        }`}
                        dir="ltr"
                        style={{ unicodeBidi: "isolate" }}
                      >
                        {derivedReplyIcon === "voice" ? (
                          <Mic
                            size={11}
                            className="translate-y-[3px] shrink-0 text-slate-500 dark:text-slate-400"
                          />
                        ) : derivedReplyIcon === "callVoice" ? (
                          <Phone
                            size={11}
                            className="translate-y-[3px] shrink-0 text-slate-500 dark:text-slate-400"
                          />
                        ) : derivedReplyIcon === "video" ? (
                          <Video
                            size={11}
                            className="translate-y-[3px] shrink-0 text-slate-500 dark:text-slate-400"
                          />
                        ) : derivedReplyIcon === "image" ? (
                          <ImageIcon
                            size={11}
                            className="translate-y-[3px] shrink-0 text-slate-500 dark:text-slate-400"
                          />
                        ) : derivedReplyIcon === "document" ? (
                          <File
                            size={11}
                            className="translate-y-[3px] shrink-0 text-slate-500 dark:text-slate-400"
                          />
                        ) : null}
                        <span
                          className="min-w-0 truncate"
                          dir="auto"
                          style={{ unicodeBidi: "isolate" }}
                          dangerouslySetInnerHTML={{
                            __html: String(replyPreviewHtml || ""),
                          }}
                        />
                      </span>
                    </span>
                  </button>
                ) : null}
                <MessageFiles
                  files={messageFiles}
                  docFullWidth={isGroupChat && !isOwn && !isDesktop}
                  {...messageFilesProps}
                />
                {!shouldHideGeneratedFileBody ? (
                  <div
                    ref={messageBodyRef}
                    dir="auto"
                    className={`sb-markdown mt-1 wrap-break-word wrap-anywhere ${
                      hasPersian(bodyText) ? "font-fa" : ""
                    }`}
                    style={{ unicodeBidi: "plaintext", textAlign: "start" }}
                    dangerouslySetInnerHTML={{
                      __html: String(markdownHtml || ""),
                    }}
                  />
                ) : null}
                {mentionDebugEnabled ? (
                  <div className="sb-mention-debug" aria-hidden="true">
                    @{mentionDebug?.active ?? 0}/{mentionDebug?.total ?? 0}
                  </div>
                ) : null}
                {reactionBar}
                <div className="mt-2 flex items-center gap-1 text-[10px] text-slate-500 dark:text-slate-400">
                  <span>{msg._timeLabel || formatTime(msg.created_at)}</span>
                  {isEdited ? <span>edited</span> : null}
                </div>
              </ContextMenuSurface>
            </div>
          ) : (
            <ContextMenuSurface
              as="div"
              data-message-bubble
              className={`relative rounded-2xl px-4 py-3 text-sm shadow-xs overflow-visible max-w-[78%] sm:max-w-[82%] md:max-w-[75%] ${
                hasMarkdownCodeBlock ? "min-w-36" : "min-w-0"
              } ${
                hasFiles
                  ? hasMediaFiles
                    ? "w-[min(52vw,18rem)] max-w-[72%] md:w-[min(44vw,22rem)] md:max-w-[68%] md:min-w-48"
                    : "w-fit max-w-[82%] sm:max-w-[86%] md:max-w-[80%]"
                  : "max-w-[82%] sm:max-w-[86%] md:max-w-[80%]"
              } ${
                isOwn
                  ? "rounded-br-md bg-emerald-200 text-emerald-950 dark:bg-emerald-800 dark:text-white"
                  : "bg-white text-slate-800 rounded-bl-md dark:bg-slate-800 dark:text-slate-100"
              }`}
              onDoubleClick={() => {
                if (!isDesktop || !onReply) return;
                onReply(msg);
              }}
              style={{
                transform: swipeOffset
                  ? `translateX(${swipeOffset}px)`
                  : undefined,
                transition: isSwiping ? "none" : "transform 160ms ease",
                willChange: isSwiping ? "transform" : "auto",
              }}
              contextMenu={messageContextMenu}
            >
              {!isOwn && isGroupChat && !isChannelChat ? (
                <Tooltip label={senderName} asChild>
                  <p
                    className={`mb-1 flex max-w-[60vw] items-center gap-0.5 truncate text-[11px] font-semibold sm:max-w-[40vw] md:max-w-[28vw]`}
                    dir="ltr"
                    style={{ color: String(senderColor) }}
                  >
                    <span className={`truncate ${hasPersian(senderName) ? "font-fa" : ""}`} dir="auto" style={{ unicodeBidi: "isolate" }}>{senderName}</span>
                    {!isDeletedAuthor && Boolean(msg.user_verified) && (
                      <VerifiedBadge size={14} />
                    )}
                    {!isDeletedAuthor && (
                      <UserRoleBadge role={msg.user_role} size={14} />
                    )}
                  </p>
                </Tooltip>
              ) : null}
              {renderForwardedHeader()}
              {replyTarget ? (
                <button
                  type="button"
                  onClick={() => onJumpToMessage?.(replyTarget.id)}
                  className="group mb-2 inline-flex w-full max-w-full min-w-0 items-center gap-2 overflow-hidden rounded-xl border border-emerald-200/70 bg-white/70 px-3 py-2.5 text-left text-xs text-slate-700 transition hover:border-emerald-300 hover:bg-white hover:shadow-[0_0_16px_rgba(16,185,129,0.18)] dark:border-emerald-500/30 dark:bg-slate-900/50 dark:text-slate-200 dark:hover:bg-slate-900/70 dark:hover:shadow-[0_0_16px_rgba(16,185,129,0.14)]"
                  aria-label={`Reply to ${replyDisplayName}`}
                >
                  <span className="min-w-0 flex-1">
                    <Tooltip label={replyDisplayName} asChild>
                      <span
                        className="flex max-w-full items-center gap-0.5 truncate whitespace-nowrap"
                        dir="ltr"
                      >
                        <span
                          className={`min-w-0 truncate text-[10px] font-semibold ${
                            hasPersian(replyDisplayName) ? "font-fa" : ""
                          }`}
                          dir="auto"
                          style={{ color: String(replyColor), unicodeBidi: "isolate" }}
                        >
                          {replyDisplayName}
                        </span>
                        {Boolean(replyTarget?.verified) && (
                          <VerifiedBadge size={12} />
                        )}
                        {!isChannelChat && (
                          <UserRoleBadge role={replyTarget?.role} size={12} />
                        )}
                      </span>
                    </Tooltip>
                    <span
                      className={`flex max-w-full items-baseline gap-1 truncate whitespace-nowrap ${
                        hasPersian(normalizedReplyPreview) ? "font-fa" : ""
                      }`}
                      dir="ltr"
                      style={{ unicodeBidi: "isolate" }}
                    >
                        {derivedReplyIcon === "voice" ? (
                          <Mic
                            size={11}
                            className="translate-y-[3px] shrink-0 text-slate-500 dark:text-slate-400"
                          />
                        ) : derivedReplyIcon === "callVoice" ? (
                          <Phone
                            size={11}
                            className="translate-y-[3px] shrink-0 text-slate-500 dark:text-slate-400"
                          />
                        ) : derivedReplyIcon === "video" ? (
                          <Video
                            size={11}
                            className="translate-y-[3px] shrink-0 text-slate-500 dark:text-slate-400"
                          />
                        ) : derivedReplyIcon === "image" ? (
                          <ImageIcon
                            size={11}
                            className="translate-y-[3px] shrink-0 text-slate-500 dark:text-slate-400"
                          />
                        ) : derivedReplyIcon === "document" ? (
                          <File
                            size={11}
                            className="translate-y-[3px] shrink-0 text-slate-500 dark:text-slate-400"
                          />
                        ) : null}
                      <span
                        className="min-w-0 truncate"
                        dir="auto"
                        style={{ unicodeBidi: "isolate" }}
                        dangerouslySetInnerHTML={{
                          __html: String(replyPreviewHtml || ""),
                        }}
                      />
                    </span>
                  </span>
                </button>
              ) : null}
              <MessageFiles
                files={messageFiles}
                docFullWidth={isGroupChat && !isOwn && !isDesktop}
                {...messageFilesProps}
              />
              {callLog ? (
                <button
                  type="button"
                  onClick={() =>
                    typeof onCallLogCall === "function" &&
                    onCallLogCall(callLog.type)
                  }
                  className="-my-1 flex w-full items-center gap-2.5 py-1 text-start"
                  aria-label={`${callLogLabel} — call back`}
                >
                  <span
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white ${
                      callLog.status === "failed" || callLog.status === "cancelled"
                        ? "bg-rose-500 dark:bg-rose-600"
                        : "bg-emerald-500 dark:bg-emerald-600"
                    }`}
                    aria-hidden="true"
                  >
                    {callLog.type === "video" ? (
                      <Video size={17} />
                    ) : (
                      <Phone size={16} />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span
                      className={`block truncate text-sm font-semibold ${
                        hasPersian(callLogLabel) ? "font-fa" : ""
                      }`}
                      dir="auto"
                    >
                      {callLogLabel}
                    </span>
                    {callLog.duration != null ? (
                      <span className="mt-0.5 block text-[10px] text-slate-500 dark:text-slate-400">
                        {formatCallDuration(callLog.duration)}
                      </span>
                    ) : null}
                  </span>
                </button>
              ) : !shouldHideGeneratedFileBody ? (
                <div
                  ref={messageBodyRef}
                  dir="auto"
                  className={`sb-markdown mt-1 wrap-break-word wrap-anywhere ${
                    hasPersian(bodyText) ? "font-fa" : ""
                  }`}
                  style={{ unicodeBidi: "plaintext", textAlign: "start" }}
                  dangerouslySetInnerHTML={{
                    __html: String(markdownHtml || ""),
                  }}
                />
              ) : null}
              {mentionDebugEnabled ? (
                <div className="sb-mention-debug" aria-hidden="true">
                  @{mentionDebug?.active ?? 0}/{mentionDebug?.total ?? 0}
                </div>
              ) : null}
              {reactionBar}
              <div
                className={`mt-2 flex w-full items-center text-[10px] ${
                  isOwn
                    ? "text-emerald-900/80 dark:text-emerald-50/80"
                    : "text-slate-500 dark:text-slate-400"
                }`}
              >
                <span className="inline-flex items-center gap-1">
                  <span>{msg._timeLabel || formatTime(msg.created_at)}</span>
                  {isEdited ? <span>edited</span> : null}
                  {isOwn || isChannelChat ? (
                    <span
                      className={`inline-flex items-center gap-1 ${
                        isSending
                          ? "text-emerald-900/80 dark:text-emerald-50/80"
                          : isFailed
                            ? "text-rose-500"
                            : isChannelChat
                              ? "text-slate-500 dark:text-slate-400"
                              : isRead
                                ? "text-sky-400"
                                : "text-emerald-900/80 dark:text-emerald-50/80"
                      }`}
                    >
                      {isSending ? (
                        <>
                          <Clock12
                            size={15}
                            strokeWidth={2.4}
                            className="animate-spin"
                            aria-hidden="true"
                          />
                          <span className="sr-only">Sending</span>
                        </>
                      ) : isFailed ? (
                        <>
                          <AlertCircle
                            size={15}
                            strokeWidth={2.4}
                            aria-hidden="true"
                          />
                          <span className="sr-only">Failed to send</span>
                        </>
                      ) : isChannelChat ? (
                        <>
                          <Eye
                            size={13}
                            strokeWidth={2.4}
                            aria-hidden="true"
                            className="-translate-y-px"
                          />
                          <span>{formatSeenCount(seenCount)}</span>
                          <span className="sr-only">views</span>
                        </>
                      ) : isRead ? (
                        <>
                          <CheckCheck
                            size={15}
                            strokeWidth={2.5}
                            aria-hidden="true"
                          />
                          <span className="sr-only">Read</span>
                        </>
                      ) : (
                        <>
                          <Check size={15} strokeWidth={2.5} aria-hidden="true" />
                          <span className="sr-only">Sent</span>
                        </>
                      )}
                    </span>
                  ) : null}
                </span>
                {expiryBadge ? (
                  <span
                    className={`ms-auto inline-flex items-center gap-1 ${
                      expiryBadge.danger ? "text-rose-500" : "text-current"
                    }`}
                  >
                    <ClockFading size={12} className="-translate-y-px" />
                    <span>{expiryBadge.label}</span>
                  </span>
                ) : null}
              </div>
              {isChannelChat && typeof onForwardMessage === "function" ? (
                <button
                  type="button"
                  onClick={() => onForwardMessage(msg)}
                  className="absolute bottom-2 -right-12 inline-flex h-9 w-9 items-center justify-center rounded-full border border-emerald-200 bg-white text-emerald-700 shadow-xs transition hover:border-emerald-300 hover:bg-emerald-50 hover:shadow-[0_0_14px_rgba(16,185,129,0.2)] dark:border-emerald-500/30 dark:bg-slate-900 dark:text-emerald-200 dark:hover:bg-emerald-500/10"
                  aria-label="Forward message"
                >
                  <Forward size={15} className="icon-anim-pop" />
                </button>
              ) : null}
            </ContextMenuSurface>
          )}
        </div>
      ) : null}
    </div>
  );
}, (prev, next) => {
  if (getMessageRenderSignature(prev.msg) !== getMessageRenderSignature(next.msg)) {
    return false;
  }
  if (prev.unreadMarkerId !== next.unreadMarkerId) return false;
  if (prev.isFirstInGroup !== next.isFirstInGroup) return false;
  if (prev.isDesktop !== next.isDesktop) return false;
  if (prev.isMobileTouchDevice !== next.isMobileTouchDevice) return false;
  if (prev.isGroupChat !== next.isGroupChat) return false;
  if (prev.isChannelChat !== next.isChannelChat) return false;
  if (prev.chatName !== next.chatName) return false;
  if (prev.chatColor !== next.chatColor) return false;
  if (prev.seenCount !== next.seenCount) return false;
  if (prev.mentionRefreshToken !== next.mentionRefreshToken) return false;
  if (prev.user?.username !== next.user?.username) return false;
  if (prev.forwardedUser !== next.forwardedUser) return false;
  if (prev.forwardedUserStatus !== next.forwardedUserStatus) return false;
  if (prev.forwardedChat !== next.forwardedChat) return false;
  if (prev.forwardedChatStatus !== next.forwardedChatStatus) return false;
  if (prev.isOffline !== next.isOffline) return false;
  if (prev.sseConnected !== next.sseConnected) return false;
  if (prev.messageFilesProps !== next.messageFilesProps) {
    const prevFiles = Array.isArray(prev.msg?.files) ? prev.msg.files : [];
    const nextFiles = Array.isArray(next.msg?.files) ? next.msg.files : [];
    if (prevFiles.length || nextFiles.length) return false;
  }
  return true;
});
