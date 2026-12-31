/**
 * Reopening an already-visited normal chat must not flash the loading
 * skeleton: its messages are in the in-memory cache, so the open-chat
 * effect should show them immediately and refresh silently.
 */
import "../../../src/index.css";
import { afterEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import ChatPage from "../../../src/pages/ChatPage.jsx";
import { OPEN_CHAT_ID_KEY } from "../../../src/utils/chatPageConstants.js";
import { CACHE_STORES } from "../../../src/utils/cacheDb.js";
import {
  CHAT_CACHE_VERSION,
  deleteIdbCache,
  writeIdbCache,
} from "../../../src/utils/chatCache.js";

const ME = {
  id: "11111111-1111-4111-8111-111111111111",
  username: "alice",
  nickname: "Alice",
};
const CHAT_A = "0f0f0f0f-0f0f-4f0f-8f0f-00000000000a";
const CHAT_B = "0f0f0f0f-0f0f-4f0f-8f0f-00000000000b";
const PEER_A = {
  id: "22222222-2222-4222-8222-222222222222",
  username: "anna",
  nickname: "Anna",
};
const PEER_B = {
  id: "33333333-3333-4333-8333-333333333333",
  username: "bert",
  nickname: "Bert",
};

const buildChat = (id, peer) => ({
  id,
  type: "dm",
  name: peer.nickname,
  members: [
    { ...ME, role: "member" },
    { ...peer, role: "member" },
  ],
  last_message: "",
  last_time: "2026-12-07T10:00:00.000Z",
  last_message_files: [],
  unread_count: 0,
  muted: 0,
});

const MESSAGES = {
  [CHAT_A]: [
    {
      id: "44444444-4444-4444-8444-444444444441",
      chat_id: CHAT_A,
      username: "anna",
      user_id: PEER_A.id,
      body: "alpha cached message",
      created_at: "2026-12-07T10:01:00.000Z",
    },
  ],
  [CHAT_B]: [
    {
      id: "44444444-4444-4444-8444-444444444442",
      chat_id: CHAT_B,
      username: "bert",
      user_id: PEER_B.id,
      body: "beta cached message",
      created_at: "2026-12-07T10:02:00.000Z",
    },
  ],
};

const jsonRes = (data, ok = true, status = 200) => ({
  ok,
  status,
  json: async () => data,
});

const stubApi = () => {
  const fetchMock = vi.fn(async (_url, _options = {}) => {
    const url = String(_url || "");
    if (url.includes("/api/health")) return jsonRes({ ok: true });
    if (url.includes("/api/settings")) return jsonRes({ settings: [] });
    if (url.includes("/api/presence")) return jsonRes({});
    if (url.includes("/api/messages")) {
      const chatId =
        new URL(url, window.location.href).searchParams.get("chatId") || "";
      return jsonRes({ messages: MESSAGES[chatId] || [], hasMore: false });
    }
    if (url.includes("/api/chats") && !url.includes("/api/chats/")) {
      return jsonRes({
        chats: [buildChat(CHAT_A, PEER_A), buildChat(CHAT_B, PEER_B)],
      });
    }
    return jsonRes({}, true, 200);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock };
};

// Records whether a loading skeleton (animate-pulse) is inserted anywhere
// in the document while observing, inspecting added nodes at mutation time.
const observeSkeleton = () => {
  const state = { sawSkeleton: false };
  const hasSkeleton = (node) => {
    if (node.nodeType !== 1) return false;
    if (node.classList?.contains("animate-pulse")) return true;
    return Boolean(node.querySelector?.(".animate-pulse"));
  };
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (hasSkeleton(node)) state.sawSkeleton = true;
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  return { state, stop: () => observer.disconnect() };
};

describe("normal chat cache skeleton", () => {
  afterEach(async () => {
    window.sessionStorage.removeItem(OPEN_CHAT_ID_KEY);
    for (const chatId of [CHAT_A, CHAT_B]) {
      await deleteIdbCache(
        CACHE_STORES.messages,
        `songbird-chat-messages-cache:alice:${chatId}`,
      );
    }
    await deleteIdbCache(
      CACHE_STORES.chatList,
      "songbird-chat-list-cache:alice",
    );
    vi.unstubAllGlobals();
  });

  test("reopening a visited normal chat shows cached messages without skeleton", async () => {
    await page.viewport(1280, 800);
    stubApi();
    await writeIdbCache(
      CACHE_STORES.chatList,
      "songbird-chat-list-cache:alice",
      {
        version: CHAT_CACHE_VERSION,
        updatedAt: Date.now(),
        chats: [buildChat(CHAT_A, PEER_A), buildChat(CHAT_B, PEER_B)],
      },
    );
    window.sessionStorage.setItem(OPEN_CHAT_ID_KEY, CHAT_A);
    render(
      <ChatPage
        user={ME}
        setUser={vi.fn()}
        isDark={false}
        setIsDark={vi.fn()}
        toggleTheme={vi.fn()}
      />,
    );

    await expect
      .element(page.getByText("alpha cached message"))
      .toBeInTheDocument();

    // First visit to B: uncached, skeleton expected (sanity check the detector).
    const firstB = observeSkeleton();
    await page
      .getByRole("button", { name: "Bert", exact: true })
      .last()
      .click();
    await expect
      .element(page.getByText("beta cached message"))
      .toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 300));
    firstB.stop();

    // Back to A: cached, so no skeleton should appear at all.
    const backToA = observeSkeleton();
    await page
      .getByRole("button", { name: "Anna", exact: true })
      .last()
      .click();
    await expect
      .element(page.getByText("alpha cached message"))
      .toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 600));
    backToA.stop();

    expect(backToA.state.sawSkeleton).toBe(false);
  });
});
