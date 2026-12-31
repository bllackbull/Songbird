export const NEW_CHAT_SEARCH_DEBOUNCE_MS = 300;
export const MOBILE_CLOSE_ANIMATION_MS = 340;
export const UPLOAD_PROGRESS_HIDE_DELAY_MS = 600;
export const NOTIFICATION_PREVIEW_MAX_CHARS = 120;
export const NOTIFICATIONS_ENABLED_KEY = "songbird-notify-enabled";
export const NOTIFICATION_MESSAGE_PREVIEW_KEY = "songbird-notify-message-preview";
export const OPEN_CHAT_ID_KEY = "songbird-open-chat-id";

// Notification clicks land on /chat?chat=<uuid>; ChatPage restores the open
// chat from sessionStorage, so stash the id there and strip the param.
export function consumeOpenChatUrlParam() {
  if (typeof window === "undefined") return null;
  try {
    const chatId = new URLSearchParams(window.location.search).get("chat");
    if (
      !chatId ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        chatId,
      )
    ) {
      return null;
    }
    window.sessionStorage.setItem(OPEN_CHAT_ID_KEY, chatId);
    const url = new URL(window.location.href);
    url.searchParams.delete("chat");
    window.history.replaceState(
      {},
      "",
      `${url.pathname}${url.search}${url.hash}`,
    );
    return chatId;
  } catch {
    return null;
  }
}
