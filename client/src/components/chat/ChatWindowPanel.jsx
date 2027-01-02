import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArrowDown,
  ArrowLeft,
  Copy,
  Ghost,
  LoaderCircle,
  Phone,
  Video,
} from "../../icons/lucide.js";
import { getAvatarStyle } from "../../utils/avatarColor.js";
import { hasPersian } from "../../utils/fontUtils.js";
import { getAvatarInitials } from "../../utils/avatarInitials.js";
import { formatCompactCount, formatDayLabel, parseServerDate } from "../../utils/chatFormat.js";
import Avatar from "../common/Avatar.jsx";
import UserRoleBadge from "../common/UserRoleBadge.jsx";
import VerifiedBadge from "../common/VerifiedBadge.jsx";
import Tooltip from "../common/Tooltip.jsx";
import {
  FocusedMediaModal,
  MessageComposer,
  MessageItem,
  MessageTimeline,
  useFocusedMedia,
  useFloatingDayChip,
} from "./index.js";
import ContextMenuSurface from "../context-menu/ContextMenuSurface.jsx";
import { CACHE_STORES } from "../../utils/cacheDb.js";
import {
  MEDIA_POSTER_CACHE_KEY,
  MEDIA_THUMB_CACHE_KEY,
  canUseIdb,
  deleteIdbCache,
  readIdbCache,
} from "../../utils/chatCache.js";
import { isCallSupported } from "../../utils/callCapabilities.js";

import chatPatternDark from "../../assets/chat-pattern/chat-pattern-dark.svg";
import chatPatternLight from "../../assets/chat-pattern/chat-pattern-light.svg";

const CHAT_SCROLL_STATIC_STYLE = {
  scrollbarGutter: "stable both-edges",
  overflowAnchor: "none",
};

export default function ChatWindowPanel({
  mobileTab,
  activeChatId,
  activeChat = null,
  closeChat,
  activeHeaderPeer,
  activeFallbackTitle,
  peerStatusLabel,
  typingIndicator = null,
  isGroupChat = false,
  isChannelChat = false,
  isSavedChat = false,
  groupAvatarColor = null,
  groupAvatarUrl = "",
  channelSeenCounts = null,
  chatScrollRef,
  composerInputRef,
  smoothScrollLockRef,
  isAtBottomRef,
  onChatScroll,
  onStartReached,
  messages,
  user,
  formatTime,
  unreadMarkerId,
  loadingMessages,
  loadingOlderMessages,
  hasOlderMessages,
  handleSend,
  userScrolledUp,
  isAtBottom = false,
  unreadInChat,
  onJumpToLatest,
  isConnected,
  isOffline = false,
  sseConnected = true,
  isDark,
  pendingUploadFiles,
  pendingUploadType,
  pendingVoiceMessage,
  onVoiceRecorded,
  onClearPendingVoiceMessage,
  uploadError,
  activeUploadProgress,
  messageMaxChars = null,
  onMessageInput,
  onMessageMediaLoaded,
  onUploadFilesSelected,
  onRemovePendingUpload,
  onClearPendingUploads,
  replyTarget,
  onClearReply,
  editTarget,
  onClearEdit,
  onReplyToMessage,
  onOpenHeaderProfile,
  onOpenMessageSenderProfile,
  onOpenMention,
  onOpenForwardOrigin,
  forwardedChatsById = null,
  forwardedChatStatusById = null,
  forwardedUsersById = null,
  forwardedUserStatusByKey = null,
  onForwardMessage,
  onReact,
  onOpenContextMenu,
  mentionRefreshToken = 0,
  onUserScrollIntent,
  onFloatingDayNavigate,
  canSwipeReply = true,
  fileUploadEnabled = true,
  fileUploadInProgress = false,
  showComposer = true,
  isChannelMuted = false,
  onToggleChannelMute,
  headerClickable = true,
  showStatus = true,
  headerAvatarIcon = null,
  headerAvatarColor = null,
  microphonePermissionStatus = "unknown",
  onRequestMicrophonePermission = null,
  copyToastMessage = "",
  registerMessageRef = null,
  onStartVoiceCall,
  onStartVideoCall,
  callsDisabled = false,
  videoCallsDisabled = false,
  isInCall = false,
  isDmChat = false,
  showFloatingLabel = false,
  isSecretChat = false,
  secretChatState = null,
  onAcceptSecretChat,
  onDeleteSecretChat,
  secretChatError = "",
  acceptInFlight = false,
}) {
  const MEDIA_CACHE_VERSION = 1;
  const MEDIA_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
  const VIDEO_POSTER_CACHE_KEY = MEDIA_POSTER_CACHE_KEY;
  const [isDesktop, setIsDesktop] = useState(
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 768px)").matches
      : false,
  );
  const [isMobileTouchDevice, setIsMobileTouchDevice] = useState(
    typeof window !== "undefined"
      ? window.matchMedia("(max-width: 767px) and (pointer: coarse)").matches
      : false,
  );
  const activePeerColor =
    activeHeaderPeer?.color ||
    headerAvatarColor ||
    groupAvatarColor ||
    "#10b981";
  const activePeerInitials = getAvatarInitials(activeFallbackTitle || "S");
  const isDeletedPeer = Boolean(activeHeaderPeer?.isDeleted || !activeHeaderPeer?.username);
  const callSupported = isCallSupported();
  const isCallDisabled = isDeletedPeer || !callSupported || isInCall;
  // Calls work in secret chats too, once the secret handshake is active.
  const callsHiddenForSecret = isSecretChat && secretChatState !== "active";
  const isVoiceCallDisabled = isCallDisabled || callsDisabled;
  const isVideoCallDisabled = isCallDisabled || callsDisabled || videoCallsDisabled;
  const showChannelMuteFooter = Boolean(
    activeChatId &&
      isChannelChat &&
      !showComposer &&
      typeof onToggleChannelMute === "function",
  );
  const isPendingSecretChat =
    isSecretChat &&
    (secretChatState === "pending-initiator" ||
      secretChatState === "pending-recipient");
  const isDiscardedSecretChat = isSecretChat && secretChatState === "discarded";
  const showSecretChatFooter = Boolean(
    activeChatId && (isPendingSecretChat || isDiscardedSecretChat),
  );
  const canShowComposer =
    showComposer && (!isSecretChat || secretChatState === "active");
  const canOpenHeaderProfile =
    headerClickable && typeof onOpenHeaderProfile === "function";
  const canOpenHeaderChatMenu = Boolean(
    onOpenContextMenu &&
      activeChat &&
      (isGroupChat || isChannelChat || isSavedChat),
  );
  const canOpenHeaderUserMenu = Boolean(
    onOpenContextMenu &&
      activeHeaderPeer?.username &&
      !isGroupChat &&
      !isChannelChat &&
      !isSavedChat,
  );
  const headerUserContextMenu = {
    disabled: !canOpenHeaderUserMenu,
    isMobile: isMobileTouchDevice,
    onOpen: ({ event, targetEl, isMobile }) =>
      onOpenContextMenu?.({
        kind: "user",
        event,
        targetEl,
        isMobile,
        data: {
          member: activeHeaderPeer,
          sourceChatType: "dm",
          onOpenProfile: () => onOpenHeaderProfile?.(),
        },
      }),
  };
  const headerChatContextMenu = {
    disabled: !canOpenHeaderChatMenu,
    isMobile: isMobileTouchDevice,
    onOpen: ({ event, targetEl, isMobile }) =>
      onOpenContextMenu?.({
        kind: "chat",
        event,
        targetEl,
        isMobile,
        data: { chat: activeChat },
      }),
  };
  const headerPrimaryContextMenu = canOpenHeaderChatMenu
    ? headerChatContextMenu
    : headerUserContextMenu;
  const isTypingActive = Boolean(typingIndicator?.label);

  const readMediaCache = useCallback(
    async (store, key) => {
      if (!canUseIdb()) return null;
      const cached = await readIdbCache(store, key);
      if (!cached || cached.version !== MEDIA_CACHE_VERSION) return null;
      const updatedAt = Number(cached.updatedAt || 0);
      if (!Number.isFinite(updatedAt)) return null;
      if (Date.now() - updatedAt > MEDIA_CACHE_TTL_MS) {
        await deleteIdbCache(store, key);
        return null;
      }
      return cached;
    },
    [MEDIA_CACHE_TTL_MS, MEDIA_CACHE_VERSION],
  );

  const [loadedMediaThumbs, setLoadedMediaThumbs] = useState(
    () => new Set(),
  );
  const [composerFocused, setComposerFocused] = useState(false);
  const touchStartXRef = useRef(0);
  const touchStartYRef = useRef(0);
  const touchDxRef = useRef(0);
  const touchDyRef = useRef(0);
  const trackingSwipeRef = useRef(false);
  const uploadMenuRef = useRef(null);
  const mediaInputRef = useRef(null);
  const documentInputRef = useRef(null);
  const [showUploadMenu, setShowUploadMenu] = useState(false);
  const [composerHeight, setComposerHeight] = useState(80);
  const [mediaAspectByKey, setMediaAspectByKey] = useState(() => ({}));
  const [videoPosterByUrl, setVideoPosterByUrl] = useState(() => ({}));
  const uploadBusy = !fileUploadEnabled || fileUploadInProgress;
  const timelineBottomSpacerPx = 4;
  const showFooter = showChannelMuteFooter || showSecretChatFooter;
  const jumpButtonBaseBottomPx = canShowComposer
    ? Math.max(80, composerHeight + 8)
    : showFooter
      ? 94
      : 24;
  const sectionRef = useRef(null);
  useEffect(() => {
    if (typeof document === "undefined") return undefined;
    const syncComposerFocus = () => {
      const activeEl = document.activeElement;
      setComposerFocused(activeEl === composerInputRef?.current);
    };
    syncComposerFocus();
    document.addEventListener("focusin", syncComposerFocus);
    document.addEventListener("focusout", syncComposerFocus);
    return () => {
      document.removeEventListener("focusin", syncComposerFocus);
      document.removeEventListener("focusout", syncComposerFocus);
    };
  }, [composerInputRef]);
  const {
    focusedMedia,
    setFocusedMedia,
    focusVisible,
    setFocusVisible,
    focusedVideoRef,
    focusedVideoPlaying,
    focusedVideoMuted,
    focusedVideoTime,
    focusedVideoDuration,
    focusedVideoHint,
    focusedMediaLoaded,
    setFocusedMediaLoaded,
    focusedVideoDecodeIssue,
    focusExpiryWarning,
    openFocusMedia,
    closeFocusMedia,
    toggleFocusedVideoPlay,
    toggleFocusedVideoMute,
    seekFocusedVideo,
    handleFocusedVideoLoadedData,
    handleFocusedVideoLoadedMetadata,
    handleFocusedVideoCanPlay,
    handleFocusedVideoError,
    handleFocusTouchStart,
    handleFocusTouchEnd,
    getFocusAspectRatio,
    getFocusFrameStyle,
    formatSeconds,
  } = useFocusedMedia({ isDesktop, isMobileTouchDevice });
  const {
    floatingDay,
    setFloatingDay,
    floatingChipRef,
    floatingDayLockByClickRef,
    _floatingDayLockUntilRef,
    isTimelineScrollable,
    setIsTimelineScrollable,
    resetFloatingLocks,
    updateFloatingDayFromScroll,
    handleFloatingChipClick,
  } = useFloatingDayChip();
  const showJumpToLatestButton = Boolean(
    activeChatId &&
      userScrolledUp &&
      isTimelineScrollable &&
      !isAtBottom,
  );
  const getMessageDayLabel = useCallback((msg) => {
    const rawDate = msg?.created_at || msg?._createdAt;
    if (rawDate) {
      const date = parseServerDate(rawDate);
      if (!Number.isNaN(date.getTime())) {
        return formatDayLabel(rawDate);
      }
    }
    if (msg?._dayLabel) return msg._dayLabel;
    if (msg?._dayKey) return msg._dayKey;
    return "";
  }, []);

  const getMessageDayKey = useCallback(
    (msg) => {
      const rawDate = msg?.created_at || msg?._createdAt;
      if (rawDate) {
        const date = parseServerDate(rawDate);
        if (!Number.isNaN(date.getTime())) {
          return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
        }
      }
      return msg?._dayKey || getMessageDayLabel(msg);
    },
    [getMessageDayLabel],
  );

  const groupedMessages = useMemo(() => {
    const groups = [];
    messages.forEach((msg) => {
      const dayKey = getMessageDayKey(msg);
      const dayLabel = getMessageDayLabel(msg);
      const lastGroup = groups[groups.length - 1];
      if (!lastGroup || lastGroup.dayKey !== dayKey) {
        groups.push({
          dayKey,
          dayLabel,
          items: [msg],
        });
      } else {
        lastGroup.items.push(msg);
      }
    });
    return groups;
  }, [messages, getMessageDayKey, getMessageDayLabel]);

  const refreshTimelineScrollable = useCallback(() => {
    const scroller = chatScrollRef?.current;
    if (!scroller || !activeChatId) {
      setIsTimelineScrollable(false);
      return;
    }
    const canScroll = scroller.scrollHeight - scroller.clientHeight > 2;
    setIsTimelineScrollable(canScroll);
  }, [activeChatId, chatScrollRef, setIsTimelineScrollable]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia("(min-width: 768px)");
    const update = () => setIsDesktop(media.matches);
    update();
    if (media.addEventListener) {
      media.addEventListener("change", update);
      return () => media.removeEventListener("change", update);
    }
    media.addListener(update);
    return () => media.removeListener(update);
  }, []);


  useEffect(() => {
    if (!activeChatId || !messages.length) {
      setFloatingDay({ key: "", label: "" });
      return;
    }
    const syncFloatingDay = () => {
      const scroller = chatScrollRef?.current;
      if (!scroller) return;
      const canScroll = scroller.scrollHeight - scroller.clientHeight > 2;
      setIsTimelineScrollable(canScroll);
      if (!canScroll) {
        const last = messages[messages.length - 1];
        const key = getMessageDayKey(last);
        const label = getMessageDayLabel(last);
        setFloatingDay(key && label ? { key, label } : { key: "", label: "" });
        return;
      }
      updateFloatingDayFromScroll(scroller);
    };
    const raf1 = requestAnimationFrame(syncFloatingDay);
    const raf2 = requestAnimationFrame(syncFloatingDay);
    const timer = window.setTimeout(syncFloatingDay, 90);
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      window.clearTimeout(timer);
    };
  }, [
    activeChatId,
    messages,
    chatScrollRef,
    setFloatingDay,
    setIsTimelineScrollable,
    updateFloatingDayFromScroll,
    getMessageDayKey,
    getMessageDayLabel,
  ]);

  const startReachedLockRef = useRef(false);
  const scrollIntentTouchStartYRef = useRef(null);
  const requestOlderMessagesIfNeeded = useCallback(
    (target) => {
      if (
        !target ||
        !hasOlderMessages ||
        loadingOlderMessages ||
        !onStartReached ||
        startReachedLockRef.current
      ) {
        return;
      }
      if (target.scrollTop <= 80) {
        startReachedLockRef.current = true;
        Promise.resolve(onStartReached())
          .catch(() => null)
          .finally(() => {
            window.setTimeout(() => {
              startReachedLockRef.current = false;
            }, 120);
          });
      }
    },
    [hasOlderMessages, loadingOlderMessages, onStartReached],
  );

  const handlePanelScroll = useCallback(
    (event) => {
      onChatScroll?.(event);
      const target = event?.currentTarget;
      if (target) {
        const isNearBottom =
          target.scrollHeight - (target.scrollTop + target.clientHeight) <= 4;
        if (isNearBottom && floatingDayLockByClickRef.current) {
          resetFloatingLocks();
        }
        const canScroll = target.scrollHeight - target.clientHeight > 2;
        if (canScroll !== isTimelineScrollable) {
          setIsTimelineScrollable(canScroll);
        }
        updateFloatingDayFromScroll(target);
      }
      requestOlderMessagesIfNeeded(target);
    },
    [
      onChatScroll,
      isTimelineScrollable,
      setIsTimelineScrollable,
      resetFloatingLocks,
      updateFloatingDayFromScroll,
      floatingDayLockByClickRef,
      requestOlderMessagesIfNeeded,
    ],
  );

  const handleScrollIntent = useCallback((event) => {
    resetFloatingLocks();
    onUserScrollIntent?.();
    const target = event?.currentTarget;
    if (event?.type === "touchstart") {
      scrollIntentTouchStartYRef.current = Number(
        event?.touches?.[0]?.clientY ?? event?.changedTouches?.[0]?.clientY ?? 0,
      );
      return;
    }
    if (event?.type === "touchmove") {
      const startY = Number(scrollIntentTouchStartYRef.current);
      const currentY = Number(
        event?.touches?.[0]?.clientY ?? event?.changedTouches?.[0]?.clientY ?? 0,
      );
      if (Number.isFinite(startY) && currentY > startY + 6) {
        requestOlderMessagesIfNeeded(target);
      }
      return;
    }
    const deltaY = Number(event?.deltaY || 0);
    if (event?.type === "wheel" && deltaY < 0) {
      requestOlderMessagesIfNeeded(target);
    }
  }, [onUserScrollIntent, resetFloatingLocks, requestOlderMessagesIfNeeded]);

  const isSmoothScrollLocked = useCallback(() => {
    if (!smoothScrollLockRef) return false;
    return Number(smoothScrollLockRef.current || 0) > Date.now();
  }, [smoothScrollLockRef]);
  const shouldIgnoreSmoothLock = useCallback(
    () =>
      Boolean(
        isAtBottomRef?.current &&
          !(Number(smoothScrollLockRef?.current || 0) > Date.now()),
      ),
    [isAtBottomRef, smoothScrollLockRef],
  );

  const scrollToBottomImmediate = useCallback(() => {
    const container = chatScrollRef?.current;
    if (!container) return;
    container.scrollTo({
      top: container.scrollHeight + 1000,
      behavior: "auto",
    });
  }, [chatScrollRef]);

  const handleComposerResize = useCallback(() => {
    if (
      !activeChatId ||
      !isAtBottomRef?.current ||
      userScrolledUp ||
      (isSmoothScrollLocked() && !shouldIgnoreSmoothLock())
    )
      return;
    scrollToBottomImmediate();
  }, [
    activeChatId,
    isAtBottomRef,
    isSmoothScrollLocked,
    scrollToBottomImmediate,
    shouldIgnoreSmoothLock,
    userScrolledUp,
  ]);

  useEffect(() => {
    if (!activeChatId || !pendingUploadFiles?.length) return;
    if (
      !isAtBottomRef?.current ||
      userScrolledUp ||
      (isSmoothScrollLocked() && !shouldIgnoreSmoothLock())
    )
      return;
    const raf = requestAnimationFrame(scrollToBottomImmediate);
    return () => cancelAnimationFrame(raf);
  }, [
    activeChatId,
    isAtBottomRef,
    pendingUploadFiles?.length,
    messages.length,
    chatScrollRef,
    isSmoothScrollLocked,
    scrollToBottomImmediate,
    shouldIgnoreSmoothLock,
    userScrolledUp,
  ]);

  useEffect(() => {
    if (
      !activeChatId ||
      !isAtBottomRef?.current ||
      userScrolledUp ||
      (isSmoothScrollLocked() && !shouldIgnoreSmoothLock())
    )
      return;
    const raf1 = requestAnimationFrame(scrollToBottomImmediate);
    const raf2 = requestAnimationFrame(scrollToBottomImmediate);
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [
    activeChatId,
    isAtBottomRef,
    userScrolledUp,
    composerHeight,
    pendingUploadFiles?.length,
    pendingVoiceMessage,
    replyTarget,
    chatScrollRef,
    isSmoothScrollLocked,
    scrollToBottomImmediate,
    shouldIgnoreSmoothLock,
  ]);

  useEffect(() => {
    if (isDesktop || !activeChatId || userScrolledUp || !composerFocused) return;
    if (!isAtBottomRef?.current) return;
    if (typeof window === "undefined") return;
    if (isSmoothScrollLocked() && !shouldIgnoreSmoothLock()) return;
    const viewport = window.visualViewport;
    const run = () => {
      if (userScrolledUp || !isAtBottomRef?.current) return;
      if (isSmoothScrollLocked() && !shouldIgnoreSmoothLock()) return;
      requestAnimationFrame(scrollToBottomImmediate);
    };
    const raf1 = requestAnimationFrame(scrollToBottomImmediate);
    const raf2 = requestAnimationFrame(scrollToBottomImmediate);
    viewport?.addEventListener("resize", run);
    viewport?.addEventListener("scroll", run);
    window.addEventListener("resize", run);
    window.addEventListener("orientationchange", run);
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      viewport?.removeEventListener("resize", run);
      viewport?.removeEventListener("scroll", run);
      window.removeEventListener("resize", run);
      window.removeEventListener("orientationchange", run);
    };
  }, [
    activeChatId,
    composerFocused,
    isDesktop,
    isAtBottomRef,
    isSmoothScrollLocked,
    scrollToBottomImmediate,
    shouldIgnoreSmoothLock,
    userScrolledUp,
  ]);

  useEffect(() => {
    if (!activeChatId || isDesktop || composerFocused || userScrolledUp) return;
    if (!isAtBottomRef?.current) return;
    if (isSmoothScrollLocked() && !shouldIgnoreSmoothLock()) return;
    const run = () => requestAnimationFrame(scrollToBottomImmediate);
    const t0 = window.setTimeout(run, 0);
    const t1 = window.setTimeout(run, 120);
    const t2 = window.setTimeout(run, 260);
    return () => {
      window.clearTimeout(t0);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [
    activeChatId,
    composerFocused,
    isDesktop,
    isAtBottomRef,
    isSmoothScrollLocked,
    scrollToBottomImmediate,
    shouldIgnoreSmoothLock,
    userScrolledUp,
  ]);

  useEffect(() => {
    if (!activeChatId) {
      setIsTimelineScrollable(false);
      return;
    }
    const run = () => refreshTimelineScrollable();
    const raf1 = requestAnimationFrame(run);
    const raf2 = requestAnimationFrame(run);
    const timer = window.setTimeout(run, 120);
    window.addEventListener("resize", run);
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      window.clearTimeout(timer);
      window.removeEventListener("resize", run);
    };
  }, [
    activeChatId,
    messages.length,
    groupedMessages.length,
    pendingUploadFiles?.length,
    activeUploadProgress,
    loadingMessages,
    refreshTimelineScrollable,
    setIsTimelineScrollable,
  ]);

  const getFileRenderType = useCallback((file) => {
    const explicitKind = String(file?.kind || "").toLowerCase();
    const mimeType = String(file?.mimeType || "").toLowerCase();
    const name = String(file?.name || "").toLowerCase();
    if (mimeType.startsWith("audio/")) return "audio";
    if (explicitKind === "voice" || explicitKind === "audio") return "audio";
    if (explicitKind === "document") return "document";
    if (explicitKind === "media") {
      const explicitMime = String(file?.mimeType || "").toLowerCase();
      if (explicitMime.startsWith("image/")) return "image";
      if (explicitMime.startsWith("video/")) return "video";
    }
    if (mimeType.startsWith("audio/")) return "audio";
    if (mimeType.startsWith("image/")) return "image";
    if (mimeType.startsWith("video/")) return "video";
    if (/\.(mp3|m4a|aac|wav|ogg|opus|webm)$/.test(name)) return "audio";
    if (/\.(gif|png|jpe?g|webp|bmp|svg)$/.test(name)) return "image";
    if (/\.(mp4|mov|webm|mkv|avi|m4v)$/.test(name)) return "video";
    return "document";
  }, []);

  useEffect(() => {
    if (!showUploadMenu) return;
    const handleOutside = (event) => {
      if (uploadMenuRef.current?.contains(event.target)) return;
      setShowUploadMenu(false);
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [showUploadMenu]);

  useEffect(() => {
    if (!uploadBusy) return;
    setShowUploadMenu(false);
  }, [uploadBusy]);

  useEffect(() => {
    if (!replyTarget && !editTarget) return;
    if (composerFocused) return;
    const node = composerInputRef?.current;
    if (!node) return;
    window.setTimeout(() => {
      try {
        node.focus?.({ preventScroll: true });
      } catch {
        node.focus?.();
      }
    }, 0);
  }, [replyTarget, editTarget, composerFocused, composerInputRef]);



  useEffect(() => {
    setFocusedMedia(null);
    setFocusVisible(false);
  }, [activeChatId, setFocusedMedia, setFocusVisible]);

  useEffect(() => {
    let isActive = true;
    void (async () => {
      const cached = await readMediaCache(
        CACHE_STORES.mediaThumbs,
        MEDIA_THUMB_CACHE_KEY,
      );
      const items = Array.isArray(cached?.items) ? cached.items : [];
      if (isActive) {
        setLoadedMediaThumbs(new Set(items.map((item) => String(item))));
        setMediaAspectByKey({});
      }
    })();
    return () => {
      isActive = false;
    };
  }, [activeChatId, readMediaCache]);

  useEffect(() => {
    let isActive = true;
    void (async () => {
      const cached = await readMediaCache(
        CACHE_STORES.mediaPosters,
        VIDEO_POSTER_CACHE_KEY,
      );
      const posters = cached?.posters;
      if (isActive) {
        setVideoPosterByUrl(
          posters && typeof posters === "object" ? posters : {},
        );
      }
    })();
    return () => {
      isActive = false;
    };
  }, [activeChatId, readMediaCache, VIDEO_POSTER_CACHE_KEY]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia("(max-width: 767px) and (pointer: coarse)");
    const update = () => setIsMobileTouchDevice(media.matches);
    update();
    if (media.addEventListener) {
      media.addEventListener("change", update);
      return () => media.removeEventListener("change", update);
    }
    media.addListener(update);
    return () => media.removeListener(update);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const el = sectionRef.current;
    if (!el) return undefined;
    if (isDesktop) {
      el.style.height = "";
      el.style.top = "";
      return undefined;
    }
    const viewport = window.visualViewport;
    if (!viewport) return undefined;
    const userAgent = String(window.navigator?.userAgent || "");
    const platform = String(window.navigator?.platform || "");
    const isIOSViewport =
      /iP(ad|hone|od)/i.test(userAgent) ||
      (platform === "MacIntel" && Number(window.navigator?.maxTouchPoints || 0) > 1);
    const isStandalone =
      window.matchMedia?.("(display-mode: standalone)")?.matches ||
      window.navigator?.standalone;
    const isMobileSafari =
      isIOSViewport &&
      !isStandalone &&
      /Safari/i.test(userAgent) &&
      !/CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo/i.test(userAgent);

    let frameId = 0;
    let retryTimerId = 0;
    const update = () => {
      frameId = 0;
      const nextEl = sectionRef.current;
      if (!nextEl) return;
      const layoutHeight = Number(window.innerHeight || 0);
      const nextHeight = Number(viewport.height || layoutHeight || 0);
      const nextTop = Math.max(0, Number(viewport.offsetTop || 0));
      const activeEl = document.activeElement;
      const focusedEditable =
        !!activeEl &&
        (activeEl.tagName === "INPUT" ||
          activeEl.tagName === "TEXTAREA" ||
          activeEl.isContentEditable);
      const visualBottom = nextTop + nextHeight;
      const collapsedSafariFrame =
        isMobileSafari &&
        focusedEditable &&
        layoutHeight > 0 &&
        nextHeight > 0 &&
        visualBottom < layoutHeight * 0.48;
      if (collapsedSafariFrame) {
        if (!retryTimerId) {
          retryTimerId = window.setTimeout(() => {
            retryTimerId = 0;
            scheduleUpdate();
          }, 48);
        }
        return;
      }
      nextEl.style.height =
        nextHeight > 0
          ? `${nextHeight}px`
          : "calc(100% - var(--mobile-bottom-offset, 0px))";
      nextEl.style.top = `${nextTop}px`;
    };
    const scheduleUpdate = () => {
      if (frameId) return;
      frameId = window.requestAnimationFrame(update);
    };

    scheduleUpdate();
    viewport.addEventListener("resize", scheduleUpdate);
    viewport.addEventListener("scroll", scheduleUpdate);
    window.addEventListener("resize", scheduleUpdate);
    window.addEventListener("orientationchange", scheduleUpdate);
    window.addEventListener("focusin", scheduleUpdate);
    window.addEventListener("focusout", scheduleUpdate);
    return () => {
      if (frameId) {
        window.cancelAnimationFrame(frameId);
      }
      if (retryTimerId) {
        window.clearTimeout(retryTimerId);
      }
      viewport.removeEventListener("resize", scheduleUpdate);
      viewport.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
      window.removeEventListener("orientationchange", scheduleUpdate);
      window.removeEventListener("focusin", scheduleUpdate);
      window.removeEventListener("focusout", scheduleUpdate);
      el.style.height = "";
      el.style.top = "";
    };
  }, [isDesktop]);

  const handleGroupChipClick = (groupKeyOrIndex) => {
    const dayKey =
      typeof groupKeyOrIndex === "string"
        ? groupKeyOrIndex
        : groupedMessages[groupKeyOrIndex]?.dayKey;
    if (!dayKey) return;
    const node = document.getElementById(`day-group-${dayKey}`);
    const scroller = chatScrollRef?.current;
    if (!node || !scroller) return;
    const containerRect = scroller.getBoundingClientRect();
    const nodeRect = node.getBoundingClientRect();
    const targetTop = Math.max(
      0,
      Math.min(
        scroller.scrollHeight - scroller.clientHeight,
        scroller.scrollTop + (nodeRect.top - containerRect.top) - 12,
      ),
    );
    const distance = Math.abs(targetTop - scroller.scrollTop);
    scroller.scrollTo({
      top: targetTop,
      behavior: distance > 1 ? "smooth" : "auto",
    });
  };

  // The backdrop lives on the always-mounted panel <section>, not the
  // scrollers: its origin is state-independent, so the pattern doesn't
  // shift when the header/composer appear on chat selection.
  const chatBackdropStyle = useMemo(() => {
    const pattern = isDark ? chatPatternDark : chatPatternLight;
    const gradients = isDark
      ? "radial-gradient(circle at top right, rgba(16,185,129,0.22), transparent 48%), radial-gradient(circle at bottom left, rgba(16,185,129,0.20), transparent 44%)"
      : "radial-gradient(circle at top right, rgba(16,185,129,0.10), transparent 45%), radial-gradient(circle at bottom left, rgba(16,185,129,0.09), transparent 40%)";
    return {
      backgroundImage: `${gradients}, url("${pattern}")`,
      backgroundSize: "auto, auto, 512px 512px",
      backgroundRepeat: "no-repeat, no-repeat, repeat",
      backgroundColor: isDark ? "#0b1320" : "#dcfce7",
    };
  }, [isDark]);

  const chatScrollStyle = useMemo(
    () => ({
      ...CHAT_SCROLL_STATIC_STYLE,
      overscrollBehaviorY:
        !isDesktop && composerFocused ? "none" : "contain",
      paddingBottom: activeChatId
        ? canShowComposer || showFooter
          ? "0.75rem"
          : "0.5rem"
        : undefined,
    }),
    [
      activeChatId,
      composerFocused,
      isDesktop,
      canShowComposer,
      showFooter,
    ],
  );

  const handleTouchStart = (event) => {
    if (!activeChatId) return;
    if (isDesktop) return;
    const touch = event.touches?.[0];
    if (!touch) return;
    // Start near left edge to avoid interfering with message scroll/swipes.
    trackingSwipeRef.current = touch.clientX <= 40;
    touchStartXRef.current = touch.clientX;
    touchStartYRef.current = touch.clientY;
    touchDxRef.current = 0;
    touchDyRef.current = 0;
  };

  const handleTouchMove = (event) => {
    if (!trackingSwipeRef.current) return;
    const touch = event.touches?.[0];
    if (!touch) return;
    touchDxRef.current = touch.clientX - touchStartXRef.current;
    touchDyRef.current = touch.clientY - touchStartYRef.current;
  };

  const handleTouchEnd = () => {
    if (!trackingSwipeRef.current) return;
    const dx = touchDxRef.current;
    const dy = Math.abs(touchDyRef.current);
    trackingSwipeRef.current = false;
    if (dx > 80 && dy < 70) {
      closeChat?.();
    }
  };

  const handleVideoThumbLoadedMetadata = useCallback(
    (event) => {
    const video = event.currentTarget;
    try {
      if (!isMobileTouchDevice) return;
      const duration = Number(video.duration || 0);
      if (!Number.isFinite(duration) || duration <= 0) return;
      // iOS/Safari can render blank/solid thumbnail at t=0.
      const target = Math.min(0.12, Math.max(duration * 0.02, 0.02));
      if (video.currentTime < target) {
        video.currentTime = target;
      }
    } catch (_) {
      // no-op
    }
    },
    [isMobileTouchDevice],
  );

  const messageFilesProps = useMemo(
    () => ({
      isDesktop,
      isOffline,
      loadedMediaThumbs,
      setLoadedMediaThumbs,
      mediaAspectByKey,
      setMediaAspectByKey,
      videoPosterByUrl,
      setVideoPosterByUrl,
      videoPosterCacheKey: VIDEO_POSTER_CACHE_KEY,
      mediaThumbCacheKey: MEDIA_THUMB_CACHE_KEY,
      mediaCacheVersion: MEDIA_CACHE_VERSION,
      openFocusMedia,
      onMessageMediaLoaded,
      handleVideoThumbLoadedMetadata,
      getFileRenderType,
      isSecretChat,
    }),
    [
      isDesktop,
      isOffline,
      loadedMediaThumbs,
      mediaAspectByKey,
      videoPosterByUrl,
      VIDEO_POSTER_CACHE_KEY,
      openFocusMedia,
      onMessageMediaLoaded,
      handleVideoThumbLoadedMetadata,
      getFileRenderType,
      isSecretChat,
    ],
  );

  const handleComposerFocusChange = useCallback((nextFocused) => {
    setComposerFocused(Boolean(nextFocused));
  }, []);

  const renderMessageItem = (msg, options = {}) => (
    <MessageItem
      msg={msg}
      isOffline={isOffline}
      sseConnected={sseConnected}
      isFirstInGroup={options.isFirstInGroup}
      user={user}
      formatTime={formatTime}
      unreadMarkerId={unreadMarkerId}
      messageFilesProps={messageFilesProps}
      getMessageDayLabel={getMessageDayLabel}
      isDesktop={isDesktop}
      isMobileTouchDevice={isMobileTouchDevice}
      onReply={onReplyToMessage}
      canSwipeReply={canSwipeReply}
      isGroupChat={isGroupChat}
      isChannelChat={isChannelChat}
      isSecretChat={isSecretChat}
      isSavedChat={isSavedChat}
      chatId={activeChatId}
      chatName={activeFallbackTitle}
      chatColor={groupAvatarColor}
      seenCount={
        isChannelChat
          ? (channelSeenCounts?.[msg?._serverId || msg?.id] ??
            msg?.seenCount ??
            null)
          : null
      }
      onOpenSenderProfile={onOpenMessageSenderProfile}
      onOpenMention={onOpenMention}
      onOpenForwardOrigin={onOpenForwardOrigin}
      forwardedChat={
        msg?.forwarded_from_chat_id
          ? forwardedChatsById?.[msg.forwarded_from_chat_id] || null
          : null
      }
      forwardedChatStatus={
        msg?.forwarded_from_chat_id
          ? forwardedChatStatusById?.[msg.forwarded_from_chat_id] || null
          : null
      }
      forwardedUser={
        msg?.forwarded_from_user_id
          ? forwardedUsersById?.[msg.forwarded_from_user_id] || null
          : null
      }
      forwardedUserStatus={
        msg?.forwarded_from_user_id
          ? forwardedUserStatusByKey?.[
              `id:${msg.forwarded_from_user_id}`
            ] || null
          : String(msg?.forwarded_from_username || "").trim()
            ? forwardedUserStatusByKey?.[
                `username:${String(msg?.forwarded_from_username || "")
                  .trim()
                  .toLowerCase()}`
              ] || null
          : null
      }
      onForwardMessage={onForwardMessage}
      onCallLogCall={(type) => {
        if (type === "video" ? isVideoCallDisabled : isVoiceCallDisabled) return;
        type === "video" ? onStartVideoCall?.() : onStartVoiceCall?.();
      }}
      mentionRefreshToken={mentionRefreshToken}
      onReact={onReact}
      onOpenContextMenu={onOpenContextMenu}
      visibilityRef={registerMessageRef ? registerMessageRef(msg) : null}
      onJumpToMessage={(messageId) => {
        const target = document.getElementById(`message-${messageId}`);
        if (target && typeof target.scrollIntoView === "function") {
          target.scrollIntoView({ block: "center", behavior: "smooth" });
        }
        const bubble = target?.querySelector?.("[data-message-bubble]");
        if (!bubble) return;
        let flashed = false;
        const playFlash = () => {
          if (flashed) return;
          flashed = true;
          bubble.classList.remove("reply-flash");
          void bubble.offsetWidth;
          bubble.classList.add("reply-flash");
          window.setTimeout(() => {
            bubble.classList.remove("reply-flash");
          }, 700);
        };
        const scrollRoot = chatScrollRef?.current || null;
        if (!("IntersectionObserver" in window)) {
          window.setTimeout(playFlash, 360);
          return;
        }
        const observer = new IntersectionObserver(
          (entries) => {
            if (!entries.some((entry) => entry.isIntersecting)) return;
            observer.disconnect();
            playFlash();
          },
          { root: scrollRoot, threshold: 0.5 },
        );
        observer.observe(target);
        window.setTimeout(() => {
          observer.disconnect();
          playFlash();
        }, 900);
      }}
    />
  );

  return (
    <section
      ref={sectionRef}
      className="fixed inset-0 top-0 md:relative md:inset-auto md:top-auto flex h-full flex-1 flex-col overflow-hidden border-x border-slate-300/80 bg-white shadow-xl shadow-emerald-500/10 dark:border-white/5 dark:bg-slate-900 md:border md:w-[65%] md:shadow-2xl md:shadow-emerald-500/15 transition-transform duration-300 ease-out will-change-transform"
      style={{
        ...chatBackdropStyle,
        top: "0px",
        height: isDesktop
          ? "100%"
          : "calc(100% - var(--mobile-bottom-offset, 0px))",
        zIndex: isDesktop ? "auto" : "var(--app-z, 20)",
        paddingTop: "max(0px, env(safe-area-inset-top))",
        transform: isDesktop || mobileTab === "chat" ? "none" : "translateX(100%)",
      }}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      {activeChatId ? (
        <>
          <div className="sticky top-0 z-30 shrink-0">
            <div
              className="flex h-[72px] items-center justify-between gap-3 border-b border-slate-300/80 bg-white px-6 py-4 dark:border-emerald-500/20 dark:bg-slate-900"
              style={{
                position: "relative",
              }}
            >
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={closeChat}
                className={`inline-flex h-9 w-9 items-center justify-center rounded-full border border-emerald-200 bg-white/80 text-emerald-700 transition hover:border-emerald-300 hover:shadow-md dark:border-emerald-500/30 dark:bg-slate-950 dark:text-emerald-200 ${
                  isDmChat && (onStartVoiceCall || onStartVideoCall)
                    ? "md:hidden"
                    : "md:invisible md:pointer-events-none"
                }`}
                aria-label="Back to chats"
              >
                <ArrowLeft size={18} />
              </button>
              {isDmChat && !callsHiddenForSecret && (onStartVoiceCall || onStartVideoCall) ? (
                <div className="hidden md:flex items-center gap-2">
                  {onStartVoiceCall ? (
                    <Tooltip
                      label={
                        callsDisabled
                          ? "Calls are disabled by the server"
                          : isDeletedPeer
                            ? "Calls unavailable for deleted account"
                            : !callSupported
                              ? "Calls require a secure connection"
                              : isInCall
                                ? "Already in a call"
                                : "Voice call"
                      }
                      placement="bottom"
                    >
                      <button
                        type="button"
                        onClick={isVoiceCallDisabled ? undefined : onStartVoiceCall}
                        disabled={isVoiceCallDisabled}
                        className={`inline-flex h-10 w-10 items-center justify-center rounded-full border border-emerald-200 bg-white/80 text-emerald-700 transition dark:border-emerald-500/30 dark:bg-slate-950 dark:text-emerald-200 ${
                          isVoiceCallDisabled
                            ? "opacity-40 cursor-not-allowed hover:shadow-none hover:border-emerald-200 dark:hover:border-emerald-500/30"
                            : "hover:border-emerald-300 hover:shadow-[0_0_16px_rgba(16,185,129,0.22)] cursor-pointer"
                        }`}
                        aria-label="Voice call"
                      >
                        <Phone size={20} className={isVoiceCallDisabled ? "" : "icon-anim-pop"} />
                      </button>
                    </Tooltip>
                  ) : null}
                  {onStartVideoCall ? (
                    <Tooltip
                      label={
                        videoCallsDisabled
                          ? "Video calls are disabled by the server"
                          : isDeletedPeer
                            ? "Calls unavailable for deleted account"
                            : !callSupported
                              ? "Calls require a secure connection"
                              : isInCall
                                ? "Already in a call"
                                : "Video call"
                      }
                      placement="bottom"
                    >
                      <button
                        type="button"
                        onClick={isVideoCallDisabled ? undefined : onStartVideoCall}
                        disabled={isVideoCallDisabled}
                        className={`inline-flex h-10 w-10 items-center justify-center rounded-full border border-emerald-200 bg-white/80 text-emerald-700 transition dark:border-emerald-500/30 dark:bg-slate-950 dark:text-emerald-200 ${
                          isVideoCallDisabled
                            ? "opacity-40 cursor-not-allowed hover:shadow-none hover:border-emerald-200 dark:hover:border-emerald-500/30"
                            : "hover:border-emerald-300 hover:shadow-[0_0_16px_rgba(16,185,129,0.22)] cursor-pointer"
                        }`}
                        aria-label="Video call"
                      >
                        <Video size={20} className={isVideoCallDisabled ? "" : "icon-anim-pop"} />
                      </button>
                    </Tooltip>
                  ) : null}
                </div>
              ) : null}
            </div>
            <ContextMenuSurface
              as="div"
              className="flex min-w-0 flex-1 flex-col items-center justify-center gap-1"
              contextMenu={headerPrimaryContextMenu}
            >
              <>
                {activeHeaderPeer?.isDeleted ? (
                  <Tooltip label={activeFallbackTitle} placement="bottom" asChild>
                    <span
                      className={`block min-w-0 max-w-[60vw] truncate text-center text-lg font-semibold text-slate-500 dark:text-slate-400 sm:max-w-[40vw] md:max-w-[28vw] ${
                        hasPersian(activeFallbackTitle) ? "font-fa" : ""
                      }`}
                      dir="auto"
                      style={{ unicodeBidi: "plaintext" }}
                    >
                      {activeFallbackTitle}
                    </span>
                  </Tooltip>
                ) : canOpenHeaderProfile ? (
                  <Tooltip label={activeFallbackTitle} placement="bottom" asChild>
                    <button
                      type="button"
                      onClick={onOpenHeaderProfile}
                      className="inline-flex min-w-0 max-w-[60vw] items-center gap-0.5 text-center text-lg font-semibold transition hover:text-emerald-600 dark:hover:text-emerald-300 sm:max-w-[40vw] md:max-w-[28vw]"
                      dir="ltr"
                    >
                      <span
                        className={`block min-w-0 truncate ${hasPersian(activeFallbackTitle) ? "font-fa" : ""}`}
                        dir="auto"
                      >
                        {activeFallbackTitle}
                      </span>
                      {Boolean(activeChat?.verified) && <VerifiedBadge size={17} />}
                      {!activeChat?.verified && Boolean(activeHeaderPeer?.user_verified) && <VerifiedBadge size={17} />}
                      <UserRoleBadge role={activeHeaderPeer?.user_role} size={17} />
                    </button>
                  </Tooltip>
                ) : (
                  <Tooltip label={activeFallbackTitle} placement="bottom" asChild>
                    <span
                      className="inline-flex min-w-0 max-w-[60vw] items-center gap-0.5 truncate text-center text-lg font-semibold text-slate-700 dark:text-slate-100 sm:max-w-[40vw] md:max-w-[28vw]"
                      dir="ltr"
                    >
                      <span className={`truncate ${hasPersian(activeFallbackTitle) ? "font-fa" : ""}`} dir="auto">{activeFallbackTitle}</span>
                      {Boolean(activeChat?.verified) && <VerifiedBadge size={17} />}
                      {!activeChat?.verified && Boolean(activeHeaderPeer?.user_verified) && <VerifiedBadge size={17} />}
                      <UserRoleBadge role={activeHeaderPeer?.user_role} size={17} />
                    </span>
                  </Tooltip>
                )}
                {showStatus ? (
                  <p className="flex min-w-0 max-w-[70vw] items-center gap-2 text-xs text-slate-500 dark:text-slate-400 sm:max-w-[42vw] md:max-w-[30vw]">
                    {!isConnected ? (
                      <>
                        <LoaderCircle className="h-4 w-4 animate-spin text-emerald-500" />
                        Connecting...
                      </>
                    ) : isTypingActive ? (
                      <>
                        <span
                          className="sb-typing-dots inline-flex h-2.5 items-center gap-1"
                          aria-hidden="true"
                        >
                          <span className="sb-typing-dot" />
                          <span className="sb-typing-dot" />
                          <span className="sb-typing-dot" />
                        </span>
                        <Tooltip
                          label={typingIndicator?.fullLabel || typingIndicator?.label}
                          placement="bottom"
                          asChild
                          // fullLabel names every typist, which the collapsed
                          // label omits, so show it even when nothing is clipped.
                          whenTruncated={false}
                        >
                          <span
                            className={`block min-w-0 truncate whitespace-nowrap font-semibold leading-[1.2] text-emerald-500 dark:text-emerald-300 ${
                              hasPersian(typingIndicator?.label) ? "font-fa sb-fa-baseline-fix" : ""
                            }`}
                            dir="auto"
                            style={{ unicodeBidi: "plaintext" }}
                          >
                            {typingIndicator?.label}
                          </span>
                        </Tooltip>
                      </>
                    ) : isGroupChat || isChannelChat ? (
                      <Tooltip label={peerStatusLabel} placement="bottom" asChild>
                        <span
                          className={`block min-w-0 truncate whitespace-nowrap text-[11px] leading-[1.2] sm:text-xs ${
                            hasPersian(peerStatusLabel) ? "font-fa sb-fa-baseline-fix" : ""
                          }`}
                          dir="auto"
                          style={{ unicodeBidi: "plaintext" }}
                        >
                          {peerStatusLabel}
                        </span>
                      </Tooltip>
                    ) : (
                      <Tooltip label={peerStatusLabel} placement="bottom" asChild>
                        <span
                          className={`block min-w-0 truncate leading-[1.2] ${
                            peerStatusLabel === "online"
                              ? "font-semibold text-emerald-500 dark:text-emerald-300"
                              : ""
                          } ${
                            hasPersian(peerStatusLabel) ? "font-fa sb-fa-baseline-fix" : ""
                          }`}
                          dir="auto"
                          style={{ unicodeBidi: "plaintext" }}
                        >
                          {peerStatusLabel}
                        </span>
                      </Tooltip>
                    )}
                  </p>
                ) : null}
              </>
            </ContextMenuSurface>
            {headerAvatarIcon ? (
              <ContextMenuSurface
                as="div"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
                style={getAvatarStyle(activePeerColor)}
                contextMenu={headerPrimaryContextMenu}
              >
                {headerAvatarIcon}
              </ContextMenuSurface>
            ) : activeHeaderPeer ? (
              activeHeaderPeer?.isDeleted ? (
                <ContextMenuSurface
                  as="div"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
                  style={getAvatarStyle(activePeerColor)}
                  contextMenu={headerPrimaryContextMenu}
                >
                  <Ghost size={18} className="text-slate-600" />
                </ContextMenuSurface>
              ) : activeHeaderPeer?.avatar_url ? (
                canOpenHeaderProfile ? (
                  <ContextMenuSurface
                    as="button"
                    type="button"
                    onClick={onOpenHeaderProfile}
                    className="group"
                    contextMenu={headerPrimaryContextMenu}
                  >
                    <Avatar
                      src={activeHeaderPeer?.avatar_url}
                      alt={activeFallbackTitle}
                      name={activeFallbackTitle}
                      color={activePeerColor}
                      initials={activePeerInitials}
                      className="h-9 w-9 shrink-0 transition group-hover:ring-2 group-hover:ring-emerald-300"
                    />
                  </ContextMenuSurface>
                ) : (
                  <ContextMenuSurface
                    as="div"
                    contextMenu={headerPrimaryContextMenu}
                  >
                    <Avatar
                      src={activeHeaderPeer?.avatar_url}
                      alt={activeFallbackTitle}
                      name={activeFallbackTitle}
                      color={activePeerColor}
                      initials={activePeerInitials}
                      className="h-9 w-9 shrink-0"
                    />
                  </ContextMenuSurface>
                )
              ) : canOpenHeaderProfile ? (
                <ContextMenuSurface
                  as="button"
                  type="button"
                  onClick={onOpenHeaderProfile}
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition hover:ring-2 hover:ring-emerald-300 ${hasPersian(activePeerInitials) ? "font-fa" : ""}`}
                  style={getAvatarStyle(activePeerColor)}
                  contextMenu={headerPrimaryContextMenu}
                >
                  {activePeerInitials}
                </ContextMenuSurface>
              ) : (
                <ContextMenuSurface
                  as="div"
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${hasPersian(activePeerInitials) ? "font-fa" : ""}`}
                  style={getAvatarStyle(activePeerColor)}
                  contextMenu={headerPrimaryContextMenu}
                >
                  {activePeerInitials}
                </ContextMenuSurface>
              )
            ) : groupAvatarUrl ? (
              canOpenHeaderProfile ? (
                <ContextMenuSurface
                  as="button"
                  type="button"
                  onClick={onOpenHeaderProfile}
                  className="group"
                  contextMenu={headerPrimaryContextMenu}
                >
                  <img
                    src={groupAvatarUrl}
                    alt={activeFallbackTitle}
                    className="h-9 w-9 shrink-0 rounded-full object-cover transition group-hover:ring-2 group-hover:ring-emerald-300"
                  />
                </ContextMenuSurface>
              ) : (
                <ContextMenuSurface
                  as="div"
                  contextMenu={headerPrimaryContextMenu}
                >
                  <img
                    src={groupAvatarUrl}
                    alt={activeFallbackTitle}
                    className="h-9 w-9 shrink-0 rounded-full object-cover"
                  />
                </ContextMenuSurface>
              )
            ) : canOpenHeaderProfile ? (
                <ContextMenuSurface
                  as="button"
                  type="button"
                  onClick={onOpenHeaderProfile}
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition hover:ring-2 hover:ring-emerald-300 ${hasPersian(activePeerInitials) ? "font-fa" : ""}`}
                  style={getAvatarStyle(activePeerColor)}
                  contextMenu={headerPrimaryContextMenu}
                >
                  {activePeerInitials}
                </ContextMenuSurface>
              ) : (
              <ContextMenuSurface
                as="div"
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${hasPersian(activePeerInitials) ? "font-fa" : ""}`}
                style={getAvatarStyle(activePeerColor)}
                contextMenu={headerPrimaryContextMenu}
              >
                {activePeerInitials}
              </ContextMenuSurface>
            )}
            </div>
          </div>
        </>
      ) : null}

      <div className="flex-1 min-h-0">
        {activeChatId && floatingDay.key && isTimelineScrollable ? (
          <div
            className="absolute left-1/2 z-3 -translate-x-1/2"
            style={{
              top: "84px",
              // Keep the chip in the DOM at all times so floatingChipRef always
              // has a valid layout position for updateFloatingDayFromScroll.
              visibility: showFloatingLabel ? "visible" : "hidden",
              pointerEvents: showFloatingLabel ? "auto" : "none",
            }}
          >
            <button
              ref={floatingChipRef}
              type="button"
              onClick={(event) => {
                onFloatingDayNavigate?.();
                handleFloatingChipClick(event, {
                  chatScrollRef,
                  isDesktop,
                  floatingDay,
                });
              }}
              className="inline-flex items-center justify-center rounded-full border border-emerald-200/60 bg-white/90 px-3 py-1 text-[11px] font-semibold text-emerald-700 shadow-xs transition hover:border-emerald-300 hover:shadow-md dark:border-emerald-500/30 dark:bg-slate-950 dark:text-emerald-200"
            >
              <span className="leading-none">{floatingDay.label}</span>
            </button>
          </div>
        ) : null}

        {!activeChatId ? (
          <div
            ref={chatScrollRef}
            className="chat-scroll flex h-full items-center justify-center overflow-y-auto overflow-x-hidden px-6 py-6"
            style={chatScrollStyle}
          >
            <div className="rounded-full border border-emerald-200 bg-white/80 px-4 py-2 text-sm font-semibold text-emerald-700 dark:border-emerald-500/30 dark:bg-slate-950 dark:text-emerald-200">
              Select a chat to start
            </div>
          </div>
        ) : (
          <MessageTimeline
            key={`timeline-${activeChatId || ""}`}
            activeChatId={activeChatId}
            loadingMessages={loadingMessages}
            messages={messages}
            groupedMessages={groupedMessages}
            loadingOlderMessages={loadingOlderMessages}
            hasOlderMessages={hasOlderMessages}
            isOffline={isOffline}
            handleGroupChipClick={handleGroupChipClick}
            renderMessageItem={renderMessageItem}
            chatScrollRef={chatScrollRef}
            handlePanelScroll={handlePanelScroll}
            handleScrollIntent={handleScrollIntent}
            chatScrollStyle={chatScrollStyle}
            timelineBottomSpacerPx={timelineBottomSpacerPx}
            isSecretChat={isSecretChat}
          />
        )}
      </div>

      {canShowComposer ? (
          <MessageComposer
            activeChatId={activeChatId}
            isDesktop={isDesktop}
            handleSend={handleSend}
            onComposerResize={handleComposerResize}
            replyTarget={replyTarget}
            currentUsername={user?.username}
            onClearReply={onClearReply}
            editTarget={editTarget}
            onClearEdit={onClearEdit}
            pendingUploadFiles={pendingUploadFiles}
            pendingUploadType={pendingUploadType}
            pendingVoiceMessage={pendingVoiceMessage}
            fileUploadEnabled={fileUploadEnabled}
            mediaInputRef={mediaInputRef}
            documentInputRef={documentInputRef}
            onClearPendingUploads={onClearPendingUploads}
            onRemovePendingUpload={onRemovePendingUpload}
            onUploadFilesSelected={onUploadFilesSelected}
            onVoiceRecorded={onVoiceRecorded}
            onClearPendingVoiceMessage={onClearPendingVoiceMessage}
            uploadError={uploadError}
            activeUploadProgress={activeUploadProgress}
            messageMaxChars={messageMaxChars}
            onMessageInput={onMessageInput}
            uploadBusy={uploadBusy}
            showUploadMenu={showUploadMenu}
            setShowUploadMenu={setShowUploadMenu}
            uploadMenuRef={uploadMenuRef}
            handleVideoThumbLoadedMetadata={handleVideoThumbLoadedMetadata}
            onComposerHeightChange={(value) => {
              setComposerHeight(Math.max(80, Number(value || 80)));
            }}
            onComposerFocusChange={handleComposerFocusChange}
            composerInputRef={composerInputRef}
            microphonePermissionStatus={microphonePermissionStatus}
            onRequestMicrophonePermission={onRequestMicrophonePermission}
          />
      ) : null}

      {activeChatId ? (
        <div
          className={`pointer-events-none absolute left-1/2 z-30 -translate-x-1/2 transition-all duration-200 ${
            copyToastMessage
              ? "translate-y-0 opacity-100"
              : "translate-y-3 opacity-0"
          }`}
          style={{
            bottom: isDesktop
              ? `${canShowComposer ? composerHeight + 14 : showFooter ? 86 : 18}px`
              : `calc(${
                  canShowComposer ? composerHeight + 12 : showFooter ? 84 : 18
                }px + env(safe-area-inset-bottom))`,
          }}
          role="status"
          aria-hidden={!copyToastMessage}
        >
          <div className="inline-flex items-center gap-2 rounded-full border border-emerald-300/70 bg-emerald-500 px-4 py-2 text-xs font-semibold text-white shadow-lg shadow-emerald-500/30">
            <Copy size={14} strokeWidth={2.4} className="icon-anim-pop" />
            {copyToastMessage}
          </div>
        </div>
      ) : null}

      {showFooter ? (
        <div
          className="sticky bottom-0 z-30 flex min-h-[68px] shrink-0 items-center justify-center border-t border-slate-300/80 bg-white px-4 py-3 dark:border-emerald-500/20 dark:bg-slate-900 sm:px-6 md:static md:mt-auto"
          style={{
            paddingBottom: isDesktop
              ? "0.75rem"
              : "max(0.75rem, calc(env(safe-area-inset-bottom) + 0.5rem))",
          }}
        >
          {showSecretChatFooter ? (
            <div className="flex flex-col items-center gap-2">
              {isDiscardedSecretChat ? (
                <button
                  type="button"
                  onClick={() => onDeleteSecretChat?.()}
                  className="inline-flex h-11 items-center gap-2 rounded-2xl border border-rose-200 bg-white px-6 text-sm font-semibold text-rose-600 transition hover:border-rose-300 hover:bg-rose-50 hover:shadow-[0_0_14px_rgba(244,63,94,0.2)] dark:border-rose-500/30 dark:bg-slate-900 dark:text-rose-300 dark:hover:bg-rose-500/10"
                >
                  Delete
                </button>
              ) : secretChatState === "pending-initiator" ? (
                <p className="text-sm font-semibold text-emerald-700 dark:text-emerald-200">
                  Waiting for the other end…
                </p>
              ) : (
                <div className={`flex flex-col items-center gap-2`}>
                  {/* aria-busy marks the in-flight handshake; the disabled
                      button prevents a second Accept from double-running it. */}
                  <button
                    type="button"
                    onClick={() => onAcceptSecretChat?.()}
                    disabled={acceptInFlight}
                    aria-busy={acceptInFlight}
                    className="inline-flex h-11 items-center gap-2 rounded-2xl border border-emerald-200 bg-white px-6 text-sm font-semibold text-emerald-700 transition enabled:hover:border-emerald-300 enabled:hover:bg-emerald-50 enabled:hover:shadow-[0_0_14px_rgba(16,185,129,0.2)] disabled:cursor-not-allowed disabled:opacity-60 dark:border-emerald-500/30 dark:bg-slate-900 dark:text-emerald-200 dark:enabled:hover:bg-emerald-500/10"
                  >
                    {acceptInFlight ? "Accepting…" : "Accept"}
                  </button>
                  {secretChatError ? (
                    <p
                      role="alert"
                      className="text-xs text-rose-600 dark:text-rose-300"
                    >
                      {secretChatError}
                    </p>
                  ) : null}
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => onToggleChannelMute?.()}
              className="inline-flex h-11 items-center rounded-2xl border border-emerald-200 bg-white px-6 text-sm font-semibold text-emerald-700 transition hover:border-emerald-300 hover:bg-emerald-50 hover:shadow-[0_0_14px_rgba(16,185,129,0.2)] dark:border-emerald-500/30 dark:bg-slate-900 dark:text-emerald-200 dark:hover:bg-emerald-500/10"
            >
              {isChannelMuted ? "Unmute" : "Mute"}
            </button>
          )}
        </div>
      ) : null}

      {showJumpToLatestButton ? (
        <button
          type="button"
          onClick={onJumpToLatest}
          className="absolute inline-flex h-11 w-11 items-center justify-center rounded-full border border-emerald-200 bg-white text-emerald-700 shadow-lg transition hover:border-emerald-300 dark:border-emerald-500/30 dark:bg-slate-950 dark:text-emerald-200"
          style={{
            bottom: isDesktop
              ? `${jumpButtonBaseBottomPx}px`
              : `calc(${
                  jumpButtonBaseBottomPx
                }px + env(safe-area-inset-bottom))`,
            right: "0.85rem",
            transform: "none",
          }}
          aria-label="Back to latest message"
        >
          <span className="text-lg leading-none">
            <ArrowDown size={18} className="icon-anim-bob" />
          </span>
          {unreadInChat > 0 ? (
            <span className="absolute -right-1 -top-1 inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-emerald-500 px-2 text-[10px] font-bold text-white">
              {unreadInChat > 999 ? formatCompactCount(unreadInChat) : unreadInChat}
            </span>
          ) : null}
        </button>
      ) : null}

      <FocusedMediaModal
        focusedMedia={focusedMedia}
        isDesktop={isDesktop}
        focusVisible={focusVisible}
        closeFocusMedia={closeFocusMedia}
        isMobileTouchDevice={isMobileTouchDevice}
        handleFocusTouchStart={handleFocusTouchStart}
        handleFocusTouchEnd={handleFocusTouchEnd}
        getFocusFrameStyle={getFocusFrameStyle}
        focusedVideoRef={focusedVideoRef}
        toggleFocusedVideoPlay={toggleFocusedVideoPlay}
        handleFocusedVideoLoadedMetadata={handleFocusedVideoLoadedMetadata}
        handleFocusedVideoLoadedData={handleFocusedVideoLoadedData}
        handleFocusedVideoCanPlay={handleFocusedVideoCanPlay}
        handleFocusedVideoError={handleFocusedVideoError}
        focusedMediaLoaded={focusedMediaLoaded}
        onFocusedImageLoad={() => setFocusedMediaLoaded(true)}
        focusedVideoHint={focusedVideoHint}
        focusedVideoDecodeIssue={focusedVideoDecodeIssue}
        focusedVideoPlaying={focusedVideoPlaying}
        focusedVideoMuted={focusedVideoMuted}
        toggleFocusedVideoMute={toggleFocusedVideoMute}
        focusedVideoDuration={focusedVideoDuration}
        focusedVideoTime={focusedVideoTime}
        seekFocusedVideo={seekFocusedVideo}
        formatSeconds={formatSeconds}
        focusExpiryWarning={focusExpiryWarning}
        getFocusAspectRatio={getFocusAspectRatio}
      />
    </section>
  );
}
