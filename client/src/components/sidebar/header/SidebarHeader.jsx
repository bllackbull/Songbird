import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Bell,
  Chat,
  Close,
  Heart,
  LoaderCircle,
  Megaphone,
  Mic,
  Pencil,
  PhoneCall,
  Plus,
  Search,
  Trash,
  Users,
  ArrowLeft,
} from "../../../icons/lucide.js";
import { hasPersian } from "../../../utils/fontUtils.js";
import UserMenuButton from "./UserMenuButton.jsx";

export default function SidebarHeader({
  mobileTab = "chats",
  editMode,
  isConnected,
  isUpdating,
  hasChats,
  selectedChatsCount,
  title = "Chats",
  editAriaLabel = "Edit chat list",
  deleteAriaLabel = "Delete chats",
  newCallAriaLabel = "New call",
  callsDisabled = false,
  isInCall = false,
  onEnterCallsEditMode,
  onDeleteCalls,
  onNewCall,
  onExitEdit,
  onEnterEdit,
  onDeleteChats,
  onNewChat,
  onNewGroup,
  onNewChannel,
  chatsSearchQuery,
  chatsSearchFocused,
  onChatsSearchChange,
  onChatsSearchFocus,
  onChatsSearchBlur,
  onCloseSearch,
  chatsScrollable = false,
  onScrollToTop,
  permissionsPrompt = null,
  insecureConnection = false,
  isLocalhost: isLocalhostProp,
  user,
  displayName,
  displayInitials,
  userColor,
  statusValue,
  statusTextClass,
  onNavigateChats,
  onNavigateSettings,
  onOpenAbout,
  onNavigateCalls,
  handleLogout,
  onOpenOwnProfile,
}) {
  const isCallsMode = mobileTab === "calls";
  const isChatsTab = mobileTab !== "calls" && mobileTab !== "settings";
  const [showCreateMenu, setShowCreateMenu] = useState(false);
  const createMenuRef = useRef(null);
  const searchInputRef = useRef(null);
  const hasSearchText = Boolean(String(chatsSearchQuery || "").trim());
  const searchHasPersian = hasPersian(chatsSearchQuery || "");
  const searchIsRtl = hasSearchText && searchHasPersian;
  const [hideInsecureBanner, setHideInsecureBanner] = useState(() => {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem("songbird-insecure-dismissed") === "1";
  });
  const isLocalhost =
    typeof isLocalhostProp === "boolean"
      ? isLocalhostProp
      : typeof window !== "undefined" &&
        (window.location.hostname === "localhost" ||
          window.location.hostname === "127.0.0.1" ||
          window.location.hostname === "::1" ||
          window.location.hostname.endsWith(".localhost"));

  useEffect(() => {
    if (!insecureConnection || typeof window === "undefined") return;
    setHideInsecureBanner(
      window.localStorage.getItem("songbird-insecure-dismissed") === "1",
    );
  }, [insecureConnection]);

  const showInsecureBanner = Boolean(
    isChatsTab && insecureConnection && !hideInsecureBanner && !isLocalhost,
  );

  // Snoozed for 4 days after click/dismiss so it does not nag. On first
  // ever visit the timestamp is seeded as if dismissed, so the bar only
  // shows 4 days after first opening the app.
  const SUPPORT_SNOOZE_MS = 4 * 24 * 60 * 60 * 1000;
  const [hideSupportBanner, setHideSupportBanner] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      const dismissedAt = Number(
        window.localStorage.getItem("songbird-support-dismissed-at"),
      );
      if (!Number.isFinite(dismissedAt) || dismissedAt <= 0) {
        window.localStorage.setItem(
          "songbird-support-dismissed-at",
          String(Date.now()),
        );
        return true;
      }
      return Date.now() - dismissedAt < SUPPORT_SNOOZE_MS;
    } catch {
      return false;
    }
  });
  const snoozeSupportBanner = () => {
    try {
      window.localStorage.setItem(
        "songbird-support-dismissed-at",
        String(Date.now()),
      );
    } catch {
      // storage unavailable: still hide for this session
    }
    setHideSupportBanner(true);
  };
  const showSupportBanner = Boolean(
    isChatsTab &&
      !hideSupportBanner &&
      !permissionsPrompt?.show &&
      !showInsecureBanner,
  );

  useEffect(() => {
    if (!showCreateMenu) return;
    const handleOutside = (event) => {
      if (createMenuRef.current?.contains(event.target)) return;
      setShowCreateMenu(false);
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [showCreateMenu]);

  return (
    <div
      className={`border-b border-slate-300/80 bg-white px-6 dark:border-emerald-500/20 dark:bg-slate-900 ${
        isCallsMode ? "flex h-[72px] shrink-0 items-center" : "py-3"
      }`}
    >
      {mobileTab === "settings" ? (
        <div className="text-center text-lg font-semibold md:hidden">
          <span className="inline-flex items-center gap-2">
            {!isConnected ? (
              <LoaderCircle className="h-5 w-5 animate-spin text-emerald-500" />
            ) : null}
            {isConnected ? "Settings" : "Connecting..."}
          </span>
        </div>
      ) : (
        <>
          <div className="grid w-full grid-cols-[1fr_auto_1fr] items-center">
            <div className="flex items-center gap-2">
              {chatsSearchFocused ? (
                <button
                  type="button"
                  onClick={() => {
                    searchInputRef.current?.blur?.();
                    onCloseSearch?.();
                  }}
                  className="inline-flex items-center justify-center rounded-full border border-rose-200 bg-white/80 p-2 text-rose-600 transition hover:border-rose-300 hover:shadow-[0_0_16px_rgba(244,63,94,0.22)] dark:border-rose-500/30 dark:bg-slate-950 dark:text-rose-200"
                  aria-label="Close search"
                >
                  <Close size={18} className="icon-anim-pop" />
                </button>
              ) : editMode ? (
                <button
                  type="button"
                  onClick={onExitEdit}
                  className="inline-flex items-center justify-center rounded-full border border-rose-200 bg-white/80 p-2 text-rose-600 transition hover:border-rose-300 hover:shadow-[0_0_16px_rgba(244,63,94,0.22)] dark:border-rose-500/30 dark:bg-slate-950 dark:text-rose-200"
                  aria-label="Exit edit mode"
                >
                  <Close size={18} className="icon-anim-pop" />
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={isCallsMode ? onEnterCallsEditMode : onEnterEdit}
                    disabled={!hasChats}
                    className="inline-flex items-center justify-center rounded-full border border-emerald-200 bg-white/80 p-2 text-emerald-700 transition hover:border-emerald-300 hover:shadow-[0_0_16px_rgba(16,185,129,0.22)] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:border-emerald-200 disabled:hover:shadow-none dark:border-emerald-500/30 dark:bg-slate-950 dark:text-emerald-200 md:hidden"
                    aria-label={editAriaLabel}
                  >
                    <Pencil size={18} className="icon-anim-sway" />
                  </button>
                  <div className="hidden md:inline-flex">
                    {isCallsMode ? (
                      <button
                        type="button"
                        onClick={onNavigateChats}
                        className="inline-flex items-center justify-center rounded-full border border-emerald-200 bg-white/80 p-2 text-emerald-700 transition hover:border-emerald-300 hover:shadow-[0_0_16px_rgba(16,185,129,0.22)] dark:border-emerald-500/30 dark:bg-slate-950 dark:text-emerald-200"
                        aria-label="Back to chats"
                      >
                        <ArrowLeft size={18} className="icon-anim-slide" />
                      </button>
                    ) : (
                      <UserMenuButton
                      user={user}
                      displayName={displayName}
                      displayInitials={displayInitials}
                      userColor={userColor}
                      statusValue={statusValue}
                      statusTextClass={statusTextClass}
                      mobileTab={mobileTab}
                      onNavigateChats={onNavigateChats}
                      onNavigateSettings={onNavigateSettings}
                      onNavigateCalls={onNavigateCalls}
                      onEnterEdit={isCallsMode ? onEnterCallsEditMode : onEnterEdit}
                      canEdit={hasChats}
                      handleLogout={handleLogout}
                      onOpenOwnProfile={onOpenOwnProfile}
                      />
                    )}
                  </div>
                </>
              )}
            </div>
            <h2 className="text-center text-lg font-semibold">
              <span className="inline-flex items-center gap-2">
                {!editMode && (!isConnected || isUpdating) ? (
                  <LoaderCircle className="h-5 w-5 animate-spin text-emerald-500" />
                ) : null}
                {editMode ? (
                  "Edit"
                ) : chatsSearchFocused ? (
                  "Search"
                ) : !isConnected ? (
                  "Connecting..."
                ) : isUpdating ? (
                  "Updating..."
                ) :                 chatsScrollable ? (
                  <button
                    type="button"
                    onClick={onScrollToTop}
                    className="inline-flex cursor-pointer items-center gap-2 px-1 py-0.5 text-inherit"
                    aria-label={`${title} to top`}
                  >
                    {title}
                  </button>
                ) : (
                  title
                )}
              </span>
            </h2>
            <div className="flex justify-end">
              {chatsSearchFocused ? (
                <span className="inline-flex h-9 w-9" aria-hidden="true" />
              ) : editMode ? (
                <button
                  type="button"
                  onClick={isCallsMode ? onDeleteCalls : onDeleteChats}
                  disabled={!selectedChatsCount}
                  className="inline-flex items-center justify-center rounded-full border border-rose-200 bg-rose-50 p-2 text-rose-600 transition hover:border-rose-300 hover:shadow-[0_0_16px_rgba(244,63,94,0.22)] disabled:opacity-50 dark:border-rose-500/30 dark:bg-rose-900/40 dark:text-rose-200"
                  aria-label={deleteAriaLabel}
                >
                  <Trash size={18} className="icon-anim-slide" />
                </button>
              ) : isCallsMode ? (
                <button
                  type="button"
                  onClick={isInCall || callsDisabled ? undefined : onNewCall}
                  disabled={isInCall || callsDisabled}
                  title={
                    callsDisabled
                      ? "Calls are disabled by the server"
                      : isInCall
                        ? "Already in a call"
                        : undefined
                  }
                  className={`inline-flex items-center justify-center rounded-full border border-emerald-200 bg-white/80 p-2 text-emerald-700 transition hover:border-emerald-300 hover:shadow-[0_0_16px_rgba(16,185,129,0.22)] dark:border-emerald-500/30 dark:bg-slate-950 dark:text-emerald-200 ${
                    isInCall || callsDisabled ? "cursor-not-allowed opacity-50" : ""
                  }`}
                  aria-label={newCallAriaLabel}
                >
                  <PhoneCall size={18} className={isInCall || callsDisabled ? "" : "icon-anim-pop"} />
                </button>
              ) : (
                <div className="relative" ref={createMenuRef}>
                  <button
                    type="button"
                    onClick={() => setShowCreateMenu((prev) => !prev)}
                    className="inline-flex items-center justify-center rounded-full border border-emerald-200 bg-white/80 p-2 text-emerald-700 transition hover:border-emerald-300 hover:shadow-[0_0_16px_rgba(16,185,129,0.22)] dark:border-emerald-500/30 dark:bg-slate-950 dark:text-emerald-200"
                    aria-label="Create"
                    aria-expanded={showCreateMenu}
                  >
                    <Plus size={18} className="icon-anim-pop" />
                  </button>
                  {showCreateMenu ? (
                    <div className="absolute right-0 top-12 z-20 w-44 overflow-hidden rounded-2xl border border-emerald-200 bg-white p-1 text-sm font-semibold text-slate-700 shadow-xl shadow-emerald-950/10 dark:border-emerald-500/30 dark:bg-slate-900 dark:text-slate-100">
                      <button
                        type="button"
                        onClick={() => {
                          setShowCreateMenu(false);
                          onNewChat?.();
                        }}
                        className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left transition hover:bg-emerald-50 hover:text-emerald-700 dark:hover:bg-emerald-500/10 dark:hover:text-emerald-200"
                      >
                        <Chat
                          size={16}
                          className="text-emerald-500 icon-anim-bob"
                        />
                        New DM
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowCreateMenu(false);
                          onNewGroup?.();
                        }}
                        className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left transition hover:bg-emerald-50 hover:text-emerald-700 dark:hover:bg-emerald-500/10 dark:hover:text-emerald-200"
                      >
                        <Users
                          size={18}
                          className="text-emerald-500 icon-anim-sway"
                        />
                        New group
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowCreateMenu(false);
                          onNewChannel?.();
                        }}
                        className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left transition hover:bg-emerald-50 hover:text-emerald-700 dark:hover:bg-emerald-500/10 dark:hover:text-emerald-200"
                      >
                        <Megaphone
                          size={18}
                          className="text-emerald-500 icon-anim-swing"
                        />
                        New channel
                      </button>
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          </div>
          {!isCallsMode ? (
          <div className="mt-3">
            <label className="group relative block">
              {!hasSearchText && !chatsSearchFocused ? (
                <span className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 text-sm leading-none text-slate-500 transition-colors group-hover:text-slate-600 dark:text-slate-400 dark:group-hover:text-slate-300">
                  <span className="inline-flex -translate-y-px md:translate-y-0">
                    <Search
                      size={14}
                      className="icon-anim-pop block text-emerald-600 dark:text-emerald-300"
                    />
                  </span>
                  <span>Search</span>
                </span>
              ) : null}
              {chatsSearchFocused || hasSearchText ? (
                <span className="pointer-events-none absolute left-3 top-1/2 flex -translate-y-1/2 items-center gap-2 leading-none text-slate-500 dark:text-slate-400">
                  <span className="inline-flex -translate-y-px md:translate-y-0">
                    <Search
                      size={14}
                      className="icon-anim-pop block text-emerald-600 dark:text-emerald-300"
                    />
                  </span>
                </span>
              ) : null}
              <input
                ref={searchInputRef}
                value={chatsSearchQuery}
                onChange={(event) => onChatsSearchChange?.(event.target.value)}
                onFocus={onChatsSearchFocus}
                onBlur={onChatsSearchBlur}
                placeholder="Search"
                lang={searchIsRtl ? "fa" : "en"}
                dir={searchIsRtl ? "rtl" : "ltr"}
                className={`w-full rounded-2xl border border-emerald-200 bg-white py-2 pr-10 text-sm text-slate-700 outline-hidden transition hover:border-emerald-300 hover:shadow-[0_0_16px_rgba(16,185,129,0.18)] focus:border-emerald-400 focus:bg-white/80 focus:ring-2 focus:ring-emerald-300/60 dark:border-emerald-500/30 dark:bg-slate-900 dark:text-slate-100 dark:hover:border-emerald-500/50 dark:hover:shadow-[0_0_18px_rgba(16,185,129,0.12)] dark:focus:bg-slate-950 ${
                  chatsSearchFocused || hasSearchText
                    ? searchIsRtl
                      ? "pl-9 text-right font-fa placeholder-slate-500 dark:placeholder-slate-400"
                      : "pl-9 text-left placeholder-slate-500 dark:placeholder-slate-400"
                    : "px-9 text-center placeholder-transparent"
                }`}
                style={{ unicodeBidi: "plaintext" }}
              />
              {hasSearchText ? (
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => onChatsSearchChange?.("")}
                  className="absolute right-1 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full border border-transparent bg-transparent text-rose-600 transition hover:bg-rose-100 hover:shadow-[0_0_18px_rgba(244,63,94,0.22)] dark:text-rose-200 dark:hover:bg-rose-500/10"
                  aria-label="Clear search"
                >
                  <Close size={14} className="icon-anim-pop" />
                </button>
              ) : null}
            </label>
          </div>
          ) : null}
          {isChatsTab && permissionsPrompt?.show ? (
            <div
              tabIndex={0}
              onClick={
                permissionsPrompt?.mode === "notification"
                  ? permissionsPrompt?.notification?.onRequest
                  : permissionsPrompt?.mode === "microphone"
                    ? permissionsPrompt?.microphone?.onRequest
                    : undefined
              }
              onKeyDown={(e) => {
                if (
                  e.target === e.currentTarget &&
                  (e.key === "Enter" || e.key === " ")
                ) {
                  e.preventDefault();
                  if (permissionsPrompt?.mode === "notification") {
                    permissionsPrompt?.notification?.onRequest?.();
                  } else if (permissionsPrompt?.mode === "microphone") {
                    permissionsPrompt?.microphone?.onRequest?.();
                  }
                }
              }}
              className="mt-3 flex cursor-pointer items-center justify-between gap-2 overflow-hidden rounded-2xl border border-emerald-200/80 bg-emerald-50/70 px-3 py-2 text-xs font-semibold text-emerald-800 shadow-xs transition hover:border-emerald-300 hover:bg-emerald-100/70 focus:outline-hidden focus:ring-2 focus:ring-emerald-300/60 dark:border-emerald-500/30 dark:bg-slate-800/60 dark:text-emerald-200 dark:hover:bg-slate-800/90"
            >
              {permissionsPrompt?.notification?.show &&
              permissionsPrompt?.mode === "notification" ? (
                <>
                  <div className="flex min-w-0 items-center gap-2">
                    <Bell className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <span className="truncate whitespace-nowrap">
                      Enable notifications
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      permissionsPrompt.onDismiss?.("notification");
                    }}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-rose-200/80 bg-white/80 text-rose-600 transition hover:border-rose-300 hover:bg-rose-100 dark:border-rose-500/30 dark:bg-slate-900/80 dark:text-rose-200 dark:hover:bg-rose-500/10"
                    aria-label="Dismiss"
                  >
                    <Close size={14} className="icon-anim-pop" />
                  </button>
                </>
              ) : null}
              {permissionsPrompt?.microphone?.show &&
              permissionsPrompt?.mode === "microphone" ? (
                <>
                  <div className="flex min-w-0 items-center gap-2">
                    <Mic className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <span className="truncate whitespace-nowrap">
                      Enable microphone
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      permissionsPrompt.onDismiss?.("microphone");
                    }}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-rose-200/80 bg-white/80 text-rose-600 transition hover:border-rose-300 hover:bg-rose-100 dark:border-rose-500/30 dark:bg-slate-900/80 dark:text-rose-200 dark:hover:bg-rose-500/10"
                    aria-label="Dismiss"
                  >
                    <Close size={14} className="icon-anim-pop" />
                  </button>
                </>
              ) : null}
            </div>
          ) : null}
          {showSupportBanner ? (
            <div className="mt-3 flex items-center justify-between gap-2 overflow-hidden rounded-2xl border border-pink-200/80 bg-[linear-gradient(135deg,rgba(255,255,255,0.98),rgba(253,242,248,0.98)_56%,rgba(252,231,243,0.96))] px-3 py-2 text-xs font-semibold text-slate-700 shadow-xs transition hover:border-pink-300 focus-within:ring-2 focus-within:ring-pink-300/60 dark:border-pink-400/25 dark:bg-[linear-gradient(135deg,#17121a,#2a1626_58%,#3d1a33)] dark:text-pink-100">
              <button
                type="button"
                onClick={() => {
                  snoozeSupportBanner();
                  (onOpenAbout || onNavigateSettings)?.();
                }}
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
              >
                <Heart className="h-4 w-4 shrink-0 text-[#EA4AAA] icon-anim-beat" />
                <span className="truncate whitespace-nowrap">
                  Support the project
                </span>
              </button>
              <button
                type="button"
                onClick={snoozeSupportBanner}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-pink-300/80 bg-white/80 text-pink-600 transition hover:border-pink-300 hover:bg-pink-100 dark:border-pink-400/40 dark:bg-slate-900/80 dark:text-pink-200 dark:hover:bg-pink-500/10"
                aria-label="Dismiss support banner"
              >
                <Close size={14} className="icon-anim-pop" />
              </button>
            </div>
          ) : null}
          {showInsecureBanner ? (
            <div className="mt-3 flex items-center justify-between gap-2 overflow-hidden rounded-2xl border border-rose-200/80 bg-rose-50/70 px-3 py-2 text-xs font-semibold text-rose-700 shadow-xs dark:border-rose-500/30 dark:bg-rose-900/40 dark:text-rose-100">
              <div className="flex min-w-0 items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-300" />
                <span className="truncate whitespace-nowrap">
                  Connection is not secure
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (typeof window !== "undefined") {
                    window.localStorage.setItem(
                      "songbird-insecure-dismissed",
                      "1",
                    );
                  }
                  setHideInsecureBanner(true);
                }}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-rose-200/80 bg-white/80 text-rose-600 transition hover:border-rose-300 hover:bg-rose-100 dark:border-rose-500/30 dark:bg-slate-900/80 dark:text-rose-200 dark:hover:bg-rose-500/10"
                aria-label="Dismiss"
              >
                <Close size={14} className="icon-anim-pop" />
              </button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
