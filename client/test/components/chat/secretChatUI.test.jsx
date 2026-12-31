/**
 * Secret chat UI states: handshake footer, composer restrictions and key
 * verification. Runs in the browser project because the key records hold real
 * non-extractable CryptoKeys in IndexedDB.
 */
import "../../../src/index.css";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import ChatPage from "../../../src/pages/ChatPage.jsx";
import ChatProfileModal from "../../../src/components/modals/ChatProfileModal.jsx";
import { OPEN_CHAT_ID_KEY } from "../../../src/utils/chatPageConstants.js";
import { CHAT_PAGE_CONFIG } from "../../../src/settings/chatPageConfig.js";
import { CACHE_STORES } from "../../../src/utils/cacheDb.js";
import {
  CHAT_CACHE_VERSION,
  deleteIdbCache,
  writeIdbCache,
} from "../../../src/utils/chatCache.js";
import {
  deleteSecretChatKeys,
  loadSecretChatKeys,
  saveSecretChatKeys,
} from "../../../src/utils/secretChatKeys.js";
import {
  decryptSecretFile,
  decryptSecretMessage,
  deriveSecretChatKey,
  encryptSecretMessage,
  generateSecretChatKeyPair,
} from "../../../src/crypto/secretChat.js";

const ME = {
  id: "11111111-1111-4111-8111-111111111111",
  username: "alice",
  nickname: "Alice",
};
const PEER = {
  id: "22222222-2222-4222-8222-222222222222",
  username: "bob",
  nickname: "Bob",
};
const CHAT_ID = "0f0f0f0f-0f0f-4f0f-8f0f-000000000001";
const KEY_PICTURE = "a1b2c3d4e5f60718293a4b5c6d7e8f90";

const buildSecretChat = (overrides = {}) => ({
  id: CHAT_ID,
  type: "secret_dm",
  name: "Bob",
  created_by_user_id: ME.id,
  members: [
    { ...ME, role: "member" },
    { ...PEER, role: "member" },
  ],
  last_message: "",
  last_time: "2026-12-07T10:00:00.000Z",
  last_message_files: [],
  unread_count: 0,
  muted: 0,
  ...overrides,
});

const jsonRes = (data, ok = true, status = 200) => ({
  ok,
  status,
  json: async () => data,
});

const stubApi = ({
  serverMessages = [],
  initiatorPublicKey = null,
  chatOverrides = {},
} = {}) => {
  let acceptOutcome = null;
  const defaultRoute = async (_url, _options = {}) => {
    const url = String(_url || "");
    if (url.includes("/api/health")) return jsonRes({ ok: true });
    if (url.includes("/api/settings")) return jsonRes({ settings: [] });
    if (url.includes("/api/presence")) return jsonRes({});
    if (url.includes("/api/chats") && !url.includes("/api/chats/")) {
      return jsonRes({ chats: [buildSecretChat(chatOverrides)] });
    }
    if (url.includes("/api/messages")) return jsonRes({ messages: serverMessages, hasMore: false });
    return jsonRes({}, true, 200);
  };
  const fetchMock = vi.fn(async (_url, _options = {}) => {
    const url = String(_url || "");
    if (url.includes(`/api/chats/secret/${CHAT_ID}/accept`)) {
      if (acceptOutcome) return acceptOutcome;
      return jsonRes({ ok: true });
    }
    return defaultRoute(_url, _options);
  });
  vi.stubGlobal("fetch", fetchMock);
  return {
    fetchMock,
    defaultRoute,
    failAccept: () => {
      acceptOutcome = jsonRes({ error: "Handshake failed" }, false, 500);
    },
    succeedAccept: () => {
      acceptOutcome = jsonRes({ ok: true, initiatorPublicKey });
    },
  };
};

const makeKeys = async () => {
  const { publicKeyBase64, privateKey } = await generateSecretChatKeyPair();
  const epochKey = await deriveSecretChatKey(privateKey, publicKeyBase64, 0);
  return { privateKey, peerPublicKeyBase64: publicKeyBase64, epochKey };
};

const seedRecord = async ({ privateKey, peerPublicKeyBase64, epochKey }, overrides = {}) => {
  await saveSecretChatKeys(CHAT_ID, {
    privateKey,
    peerPublicKeyBase64,
    keyPicture: KEY_PICTURE,
    epoch: 0,
    epochKeys: { 0: epochKey },
    seq: 0,
    epochMessageCount: 0,
    epochStartedAt: Date.now(),
    ...overrides,
  });
};

const seedChatList = async (chatOverrides = {}) => {
  await writeIdbCache(CACHE_STORES.chatList, "songbird-chat-list-cache:alice", {
    version: CHAT_CACHE_VERSION,
    updatedAt: Date.now(),
    chats: [buildSecretChat(chatOverrides)],
  });
};

// XHR stub for the messages/upload POST and presigned PUTs: upload progress
// uses XHR in ChatPage/chatApi, so fetch stubbing alone cannot capture them.
const stubUploadXhr = ({ postStatuses = [201], responseFiles = null } = {}) => {
  const captured = [];
  const putBodies = [];
  let postCount = 0;
  class MockXHR {
    constructor() {
      this.upload = {};
    }
    open(method, url) {
      this.method = method;
      this.url = String(url);
    }
    setRequestHeader() {}
    send(body) {
      captured.push({ method: this.method, url: this.url, body });
      if (this.method === "PUT") {
        putBodies.push(body);
        this.status = 200;
        this.responseText = "";
        queueMicrotask(() => this.onload?.());
        return;
      }
      postCount += 1;
      const status = postStatuses[Math.min(postCount - 1, postStatuses.length - 1)];
      this.status = status;
      this.responseText = JSON.stringify(
        status < 300
          ? {
              id: "77777777-7777-4777-8777-777777777777",
              files: responseFiles ?? [],
            }
          : {},
      );
      queueMicrotask(() => this.onload?.());
    }
  }
  vi.stubGlobal("XMLHttpRequest", MockXHR);
  return {
    captured,
    posts: () => captured.filter((c) => c.method === "POST"),
    putBodies: () => putBodies,
  };
};

const stubPresign = (api) => {
  const payloads = [];
  api.fetchMock.mockImplementation(async (_url, _options = {}) => {
    const url = String(_url || "");
    if (url.includes("/api/uploads/presign")) {
      payloads.push(JSON.parse(_options.body || "{}"));
      return jsonRes({
        type: "remote",
        uploadUrl: "https://storage.example/put?sig=1",
        storageKey: "uploads/enc-1.enc",
        fileId: "88888888-8888-4888-8888-888888888888",
      });
    }
    return api.defaultRoute(_url);
  });
  return payloads;
};

const attachDocumentFile = async () => {
  await page.viewport(1280, 800);
  await expect.element(page.getByPlaceholder("Type a message")).toBeInTheDocument();
  await page.getByRole("button", { name: /attach file/i }).click();
  await expect.element(page.getByRole("button", { name: /^document$/i })).toBeInTheDocument();
  const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
  const input = inputs[inputs.length - 1];
  const dt = new DataTransfer();
  dt.items.add(new File(["top secret bytes"], "hello.txt", { type: "text/plain" }));
  Object.defineProperty(input, "files", { value: dt.files, configurable: true });
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await expect.element(page.getByText("hello.txt")).toBeInTheDocument();
};

const renderChatPage = () =>
  render(
    <ChatPage
      user={ME}
      setUser={vi.fn()}
      isDark={false}
      setIsDark={vi.fn()}
      toggleTheme={vi.fn()}
    />,
  );

const openSecretChat = async (chatOverrides = {}) => {
  await seedChatList(chatOverrides);
  window.sessionStorage.setItem(OPEN_CHAT_ID_KEY, CHAT_ID);
  renderChatPage();
};

const showChatList = async () => {
  await seedChatList();
  renderChatPage();
};

describe("secret chat UI states and restrictions", () => {
  let keys;

  beforeEach(async () => {
    keys = await makeKeys();
  });

  afterEach(async () => {
    CHAT_PAGE_CONFIG.secretChatEnabled = true;
    window.sessionStorage.removeItem(OPEN_CHAT_ID_KEY);
    await deleteSecretChatKeys(CHAT_ID);
    await deleteIdbCache(CACHE_STORES.chatList, "songbird-chat-list-cache:alice");
    await deleteIdbCache(CACHE_STORES.chatList, "songbird-chat-list-cache:bob");
    await deleteIdbCache(
      CACHE_STORES.messages,
      `songbird-chat-messages-cache:alice:${CHAT_ID}`,
    );
    vi.unstubAllGlobals();
  });

  test("a 1:1 profile offers a Secret chat action with a lock icon", async () => {
    const onStartSecretChat = vi.fn();
    await seedChatList();
    render(
      <ChatProfileModal
        open
        chat={{ id: "dm-1", type: "dm" }}
        targetUser={PEER}
        currentUser={ME}
        onClose={vi.fn()}
        onStartSecretChat={onStartSecretChat}
      />,
    );

    const action = page.getByRole("button", { name: /secret chat/i });
    await expect.element(action).toBeInTheDocument();
    await action.click();
    expect(onStartSecretChat).toHaveBeenCalledWith(PEER.username);
  });

  test("Secret chat action is disabled (not hidden) when SECRET_CHAT is off", async () => {
    CHAT_PAGE_CONFIG.secretChatEnabled = false;
    const onStartSecretChat = vi.fn();
    render(
      <ChatProfileModal
        open
        chat={{ id: "dm-1", type: "dm" }}
        targetUser={PEER}
        currentUser={ME}
        onClose={vi.fn()}
        onStartSecretChat={onStartSecretChat}
      />,
    );

    const action = page.getByRole("button", { name: /secret chat/i });
    await expect.element(action).toBeInTheDocument();
    await expect.element(action).toBeDisabled();
    expect(action.element().disabled).toBe(true);
    expect(onStartSecretChat).not.toHaveBeenCalled();
  });

  test("pending initiator sees the waiting footer and no composer", async () => {
    stubApi();
    await seedRecord(keys, {
      peerPublicKeyBase64: null,
      keyPicture: null,
      epochKeys: {},
    });
    await openSecretChat();

    const waiting = page.getByText("Waiting for the other end…");
    await expect.element(waiting).toBeInTheDocument();
    // The waiting label is text-only: the lock moved to the Encrypted chip.
    expect(waiting.elements()[0].querySelector("svg")).toBeNull();
    expect(page.getByPlaceholder("Type a message").elements().length).toBe(0);
    expect(page.getByRole("button", { name: "Accept" }).elements().length).toBe(0);
  });

  test("pending recipient sees Accept, no composer, and a visible accept error", async () => {
    const api = stubApi({ initiatorPublicKey: keys.peerPublicKeyBase64 });
    await openSecretChat();

    const accept = page.getByRole("button", { name: "Accept" });
    await expect.element(accept).toBeInTheDocument();
    expect(page.getByPlaceholder("Type a message").elements().length).toBe(0);

    api.failAccept();
    await accept.click();
    await expect.element(page.getByText("Handshake failed")).toBeInTheDocument();

    api.succeedAccept();
    await accept.click();
    await expect.element(page.getByPlaceholder("Type a message")).toBeInTheDocument();
  });

  test("active secret chat shows the composer", async () => {
    stubApi();
    await seedRecord(keys);
    await openSecretChat();

    await expect.element(page.getByPlaceholder("Type a message")).toBeInTheDocument();
    expect(page.getByText("Waiting for the other end…").elements().length).toBe(0);
    expect(page.getByRole("button", { name: "Accept" }).elements().length).toBe(0);
  });

  test("switching sidebar tabs does not reload the open secret chat", async () => {
    await page.viewport(1280, 800);
    const envelope = await encryptSecretMessage(keys.epochKey, "tab switch sentinel", 0);
    const api = stubApi({
      serverMessages: [
        {
          id: "44444444-4444-4444-8444-444444444444",
          chat_id: CHAT_ID,
          username: "bob",
          user_id: PEER.id,
          body: envelope,
          created_at: "2026-12-07T10:01:00.000Z",
        },
      ],
    });
    await seedRecord(keys);
    await openSecretChat();

    const message = page.getByText("tab switch sentinel");
    await expect.element(message).toBeInTheDocument();
    // Let the initial (and any silent) load settle, then snapshot.
    await vi.waitFor(
      () => {
        expect(
          api.fetchMock.mock.calls.filter(([url]) =>
            String(url).includes("/api/messages"),
          ).length,
        ).toBeGreaterThan(0);
      },
      { timeout: 5000, interval: 50 },
    );
    await new Promise((resolve) => setTimeout(resolve, 400));
    const messageFetches = () =>
      api.fetchMock.mock.calls.filter(([url]) =>
        String(url).includes("/api/messages"),
      ).length;
    const settledFetches = messageFetches();
    const messageNode = message.elements()[0];
    const composerNode = page.getByPlaceholder("Type a message").elements()[0];

    await page.getByRole("button", { name: "User menu" }).click();
    await page.getByRole("menuitem", { name: "Calls" }).click();
    await expect.element(page.getByRole("heading", { name: "Calls" })).toBeInTheDocument();

    await page.getByRole("button", { name: "Back to chats" }).click();
    await expect.element(page.getByRole("heading", { name: "Chats" })).toBeInTheDocument();

    await page.getByRole("button", { name: "User menu" }).click();
    await page.getByRole("menuitem", { name: "Settings" }).click();
    await expect.element(page.getByRole("heading", { name: "Settings" })).toBeInTheDocument();

    // Same open chat: no reload, timeline/composer nodes must not remount.
    expect(messageFetches()).toBe(settledFetches);
    expect(page.getByText("tab switch sentinel").elements()[0]).toBe(messageNode);
    expect(page.getByPlaceholder("Type a message").elements()[0]).toBe(composerNode);
  });

  test("empty secret timeline chip reads End to End Encrypted", async () => {
    stubApi();
    await seedRecord(keys);
    await openSecretChat();

    const chip = page.getByText("End to End Encrypted");
    await expect.element(chip).toBeInTheDocument();
    // The chip carries the lock icon; "Say something to start" stays text-only.
    expect(chip.elements()[0].querySelector("svg")).not.toBeNull();
    expect(page.getByText("Say something to start").elements().length).toBe(0);
  });

  test("message edit and forward controls are absent", async () => {
    const envelope = await encryptSecretMessage(keys.epochKey, "restricted secret text", 0);
    stubApi({
      serverMessages: [
        {
          id: "44444444-4444-4444-8444-444444444444",
          chat_id: CHAT_ID,
          username: "bob",
          user_id: PEER.id,
          body: envelope,
          created_at: "2026-12-07T10:01:00.000Z",
        },
      ],
    });
    await seedRecord(keys);
    await openSecretChat();

    const message = page.getByText("restricted secret text");
    await expect.element(message).toBeInTheDocument();
    await message.click({ button: "right" });
    await expect.element(page.getByRole("menuitem", { name: "Copy text" })).toBeInTheDocument();
    // Replies are allowed in secret chats (quoted body stays encrypted).
    await expect.element(page.getByRole("menuitem", { name: "Reply" })).toBeInTheDocument();
    // Delete stays available in secret chats, but only as delete-for-everyone.
    await expect.element(page.getByRole("menuitem", { name: "Delete" })).toBeInTheDocument();
    for (const label of ["Edit", "Forward"]) {
      expect(page.getByRole("menuitem", { name: label }).elements().length).toBe(0);
    }
  });

  test("delete confirmation says both sides and wipes the local keys", async () => {
    stubApi();
    await seedRecord(keys);
    await showChatList();

    await page.getByRole("button", { name: /Bob/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await expect.element(page.getByText(/destroyed for both sides/i)).toBeInTheDocument();
    await page.getByRole("button", { name: "Delete" }).click();

    await vi.waitFor(async () => {
      expect(await loadSecretChatKeys(CHAT_ID)).toBeNull();
    });
  });

  test("logout wipes local secret keys without destroying the chat on the server", async () => {
    const api = stubApi();
    await seedRecord(keys);
    await showChatList();
    await page.viewport(1280, 800);

    await page.getByRole("button", { name: "User menu" }).first().click();
    await page.getByRole("menuitem", { name: "Log out" }).click();

    await vi.waitFor(async () => {
      expect(await loadSecretChatKeys(CHAT_ID)).toBeNull();
    });
    // Keys are wiped before handleLogout fires /api/logout, so wait for the
    // calls instead of reading them right after the wipe.
    await vi.waitFor(() => {
      const urls = api.fetchMock.mock.calls.map(([url]) => String(url));
      expect(urls.some((url) => url.includes("/api/logout"))).toBe(true);
      // The peer must learn this device abandoned the chat (discarded state),
      // but the chat itself is not destroyed for them.
      expect(urls.some((url) => url.includes(`/api/chats/secret/${CHAT_ID}/abandon`))).toBe(true);
    });
    const urls = api.fetchMock.mock.calls.map(([url]) => String(url));
    expect(urls.some((url) => url.includes(`/api/chats/secret/${CHAT_ID}/destroy`))).toBe(false);
    await page.viewport(375, 700);
  });

  test("discarded secret chat drops the composer and Delete destroys the stale server chat", async () => {
    const sockets = [];
    class MockWebSocket {
      static OPEN = 1;
      constructor() {
        this.readyState = 1;
        sockets.push(this);
        queueMicrotask(() => this.onopen?.());
      }
      send() {}
      close() {}
    }
    vi.stubGlobal("WebSocket", MockWebSocket);
    const api = stubApi();
    let discarded = false;
    api.fetchMock.mockImplementation(async (_url, _options = {}) => {
      const url = String(_url || "");
      if (url.includes("/api/chats") && !url.includes("/api/chats/")) {
        return jsonRes({
          chats: [buildSecretChat({ secret_state: discarded ? "discarded" : "active" })],
        });
      }
      return api.defaultRoute(url);
    });
    await seedRecord(keys);
    await openSecretChat({ secret_state: "active" });

    await expect.element(page.getByPlaceholder("Type a message")).toBeInTheDocument();
    discarded = true;
    await vi.waitFor(() => expect(sockets.length).toBeGreaterThan(0));
    sockets[0].onmessage({
      data: JSON.stringify({
        type: "secret_chat_state",
        chatId: CHAT_ID,
        state: "discarded",
      }),
    });

    await expect.element(page.getByRole("button", { name: "Delete" })).toBeInTheDocument();
    expect(page.getByPlaceholder("Type a message").elements().length).toBe(0);
    expect(page.getByRole("button", { name: "Accept" }).elements().length).toBe(0);

    await page.getByRole("button", { name: "Delete" }).click();
    await expect.element(page.getByText(/destroyed for both sides/i)).toBeInTheDocument();
    await page.getByRole("button", { name: "Delete" }).last().click();

    await vi.waitFor(async () => {
      expect(await loadSecretChatKeys(CHAT_ID)).toBeNull();
    });
    const urls = api.fetchMock.mock.calls.map(([url]) => String(url));
    expect(urls.some((url) => url.includes(`/api/chats/secret/${CHAT_ID}/destroy`))).toBe(true);
    await page.viewport(375, 700);
  });

  test("chat profile shows the stored key picture", async () => {
    stubApi();
    await seedRecord(keys, { keyPicture: KEY_PICTURE });
    await openSecretChat();

    await page.getByRole("button", { name: /Bob/ }).click();
    await page.getByRole("button", { name: "Show encryption key" }).click();
    await expect.element(page.getByText(KEY_PICTURE)).toBeInTheDocument();
  });

  test("initiator activates when secret_chat_state active arrives over realtime", async () => {
    const sockets = [];
    class MockWebSocket {
      static OPEN = 1;
      constructor() {
        this.readyState = 1;
        sockets.push(this);
        queueMicrotask(() => this.onopen?.());
      }
      send() {}
      close() {}
    }
    vi.stubGlobal("WebSocket", MockWebSocket);
    const initiatorPair = await generateSecretChatKeyPair();
    const responderPair = await generateSecretChatKeyPair();
    stubApi({ chatOverrides: { secret_state: "pending" } });
    await seedRecord(
      {
        privateKey: initiatorPair.privateKey,
        peerPublicKeyBase64: null,
        epochKey: null,
      },
      { keyPicture: null, epochKeys: {} },
    );
    await openSecretChat({ secret_state: "pending" });

    await expect.element(page.getByText("Waiting for the other end…")).toBeInTheDocument();
    await vi.waitFor(() => expect(sockets.length).toBeGreaterThan(0));
    sockets[0].onmessage({
      data: JSON.stringify({
        type: "secret_chat_state",
        chatId: CHAT_ID,
        state: "active",
        initiatorPublicKey: initiatorPair.publicKeyBase64,
        responderPublicKey: responderPair.publicKeyBase64,
      }),
    });

    await expect.element(page.getByPlaceholder("Type a message")).toBeInTheDocument();
    const updated = await loadSecretChatKeys(CHAT_ID);
    expect(updated.peerPublicKeyBase64).toBe(responderPair.publicKeyBase64);
    expect(updated.keyPicture).toMatch(/^[0-9a-f]{32}$/);
    expect(updated.epochKeys["0"]).toBeTruthy();
  });

  test("initiator catches up offline from active chat list fields and missing-key devices show unavailable", async () => {
    const initiatorPair = await generateSecretChatKeyPair();
    const responderPair = await generateSecretChatKeyPair();
    const activeOverrides = {
      secret_state: "active",
      secret_initiator_key: initiatorPair.publicKeyBase64,
      secret_responder_key: responderPair.publicKeyBase64,
    };
    stubApi({ chatOverrides: activeOverrides });
    await seedRecord(
      {
        privateKey: initiatorPair.privateKey,
        peerPublicKeyBase64: null,
        epochKey: null,
      },
      { keyPicture: null, epochKeys: {} },
    );
    await openSecretChat(activeOverrides);

    await expect.element(page.getByPlaceholder("Type a message")).toBeInTheDocument();
    const updated = await loadSecretChatKeys(CHAT_ID);
    expect(updated.peerPublicKeyBase64).toBe(responderPair.publicKeyBase64);
    expect(updated.epochKeys["0"]).toBeTruthy();
  });

  test("active secret chat without local keys is not shown at all", async () => {
    const activeOverrides = { secret_state: "active" };
    stubApi({ chatOverrides: activeOverrides });
    await seedChatList(activeOverrides);
    renderChatPage();

    await expect.element(page.getByText("Your chat list is empty.")).toBeInTheDocument();
    expect(page.getByRole("button", { name: /Bob/ }).elements().length).toBe(0);
    expect(
      page.getByText("Secret chat keys are not available on this device.").elements().length,
    ).toBe(0);
  });
  test("keyless secret chat adds no unread badge/title or notification", async () => {
    const sockets = [];
    class MockWebSocket {
      static OPEN = 1;
      constructor() {
        this.readyState = 1;
        sockets.push(this);
        queueMicrotask(() => this.onopen?.());
      }
      send() {}
      close() {}
    }
    vi.stubGlobal("WebSocket", MockWebSocket);
    const notifications = [];
    class MockNotification {
      static permission = "granted";
      constructor(title, options) {
        notifications.push({ title, options });
      }
    }
    vi.stubGlobal("Notification", MockNotification);
    const hasFocusSpy = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const activeOverrides = { secret_state: "active", unread_count: 3 };
    stubApi({ chatOverrides: activeOverrides });
    await seedChatList(activeOverrides);
    renderChatPage();

    // Hidden from the list; its unread count must not reach title/badge.
    await expect.element(page.getByText("Your chat list is empty.")).toBeInTheDocument();
    await vi.waitFor(() => expect(document.title).toBe("Songbird"));

    await vi.waitFor(() => expect(sockets.length).toBeGreaterThan(0));
    const envelope = await encryptSecretMessage(keys.epochKey, "hidden text", 0);
    sockets[0].onmessage({
      data: JSON.stringify({
        type: "chat_message",
        chatId: CHAT_ID,
        chatType: "secret_dm",
        username: "bob",
        body: envelope,
        messageId: "55555555-5555-4555-8555-555555555555",
      }),
    });
    expect(notifications.length).toBe(0);
    expect(document.title).toBe("Songbird");
    hasFocusSpy.mockRestore();
  });

  test("deleting a secret chat destroys it on the server before wiping local keys", async () => {
    const calls = [];
    const fetchMock = vi.fn(async (_url, _options = {}) => {
      const url = String(_url || "");
      if (url.includes(`/api/chats/secret/${CHAT_ID}/destroy`)) {
        calls.push("destroy");
        return jsonRes({ ok: true });
      }
      if (url.includes("/api/chats/hide")) {
        calls.push("hide");
        return jsonRes({ ok: true });
      }
      if (url.includes("/api/chats") && !url.includes("/api/chats/")) {
        return jsonRes({ chats: [buildSecretChat()] });
      }
      if (url.includes("/api/health")) return jsonRes({ ok: true });
      if (url.includes("/api/settings")) return jsonRes({ settings: [] });
      if (url.includes("/api/presence")) return jsonRes({});
      if (url.includes("/api/messages")) return jsonRes({ messages: [], hasMore: false });
      return jsonRes({}, true, 200);
    });
    vi.stubGlobal("fetch", fetchMock);
    await seedRecord(keys);
    await showChatList();

    await page.getByRole("button", { name: /Bob/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.getByRole("button", { name: "Delete" }).click();

    await vi.waitFor(async () => {
      expect(await loadSecretChatKeys(CHAT_ID)).toBeNull();
    });
    // The server destroy call must happen; a local wipe alone is the bug.
    expect(calls).toContain("destroy");
  });

  test("voice and video call buttons are hidden for a secret chat profile", async () => {
    stubApi();
    await seedRecord(keys, { keyPicture: KEY_PICTURE });
    render(
      <ChatProfileModal
        open
        chat={buildSecretChat()}
        targetUser={PEER}
        currentUser={ME}
        onClose={vi.fn()}
        keyPicture={KEY_PICTURE}
      />,
    );

    // Encryption key starts masked; the eye toggle reveals it, then hides it again.
    expect(page.getByText(KEY_PICTURE).elements().length).toBe(0);
    await page.getByRole("button", { name: "Show encryption key" }).click();
    await expect.element(page.getByText(KEY_PICTURE)).toBeInTheDocument();
    await page.getByRole("button", { name: "Hide encryption key" }).click();
    expect(page.getByText(KEY_PICTURE).elements().length).toBe(0);
    expect(page.getByRole("button", { name: /voice/i }).elements().length).toBe(0);
    expect(page.getByRole("button", { name: /video/i }).elements().length).toBe(0);
  });

  test("a failed secret chat start surfaces the error in the profile modal", async () => {
    // Real handler path: ChatPage loads a normal 1:1 DM (the secret chat's
    // own profile has no start action), the user opens its profile and clicks
    // Secret chat, the stubbed server 404s the handshake, and the handler's
    // error must render inside the modal — the only secret-chat entry point.
    const dmChat = {
      id: "22222222-2222-4222-8222-222222222229",
      type: "dm",
      members: [
        { ...ME, role: "member" },
        { ...PEER, role: "member", user_role: "user", user_verified: 0 },
      ],
      last_message: "",
      last_time: "2026-12-13T10:00:00.000Z",
      last_message_files: [],
      unread_count: 0,
      muted: 0,
    };
    const api = stubApi({ chatOverrides: dmChat });
    api.fetchMock.mockImplementation(async (_url, _options = {}) => {
      const url = String(_url || "");
      if (url.includes("/api/chats/secret")) {
        return jsonRes({ error: "User not found." }, false, 404);
      }
      return api.defaultRoute(url);
    });
    window.sessionStorage.setItem(OPEN_CHAT_ID_KEY, dmChat.id);
    renderChatPage();

    // Open the profile: click the chat window header title button.
    await page.getByRole("button", { name: "Bob", exact: true }).last().click();

    const secretAction = page.getByRole("button", { name: /secret chat/i });
    await expect.element(secretAction).toBeInTheDocument();
    await secretAction.click();

    // The handler caught the 404 and surfaced the server error in the modal.
    await expect.element(page.getByText(/user not found/i)).toBeInTheDocument();
    expect(
      api.fetchMock.mock.calls.some(([url]) => String(url).includes("/api/chats/secret")),
    ).toBe(true);
  });

  test("starting a secret chat exits sidebar search mode and shows the row", { timeout: 45000 }, async () => {
    // User flow: search for a user (sidebar enters search mode), open their
    // profile, click Secret chat. The sidebar must return to the chat list
    // with the new locked row visible — not stay stuck in search results.
    const secretChat = buildSecretChat();
    const dmChat = {
      ...secretChat,
      id: "33333333-3333-4333-8333-333333333333",
      type: "dm",
    };
    const api = stubApi();
    api.fetchMock.mockImplementation(async (_url, _options = {}) => {
      const url = String(_url || "");
      const method = String(_options?.method || "GET").toUpperCase();
      if (url.includes("/api/discover")) {
        return jsonRes({ users: [PEER], groups: [], channels: [] });
      }
      if (url.includes("/api/chats/secret")) {
        return jsonRes({ id: CHAT_ID }, true, 200);
      }
      if (url.endsWith("/api/chats") && method === "POST") {
        return jsonRes({ id: dmChat.id, type: "dm" }, true, 200);
      }
      if (url.includes("/api/chats") && !url.includes("/api/chats/")) {
        return jsonRes({ chats: [secretChat, dmChat] });
      }
      if (url.includes("/api/messages")) {
        return jsonRes({ messages: [], hasMore: false });
      }
      return api.defaultRoute(url);
    });
    renderChatPage();
    // Desktop viewport: the sidebar (and its search mode) must be visible.
    await page.viewport(1280, 800);

    // Enter search mode by focusing the sidebar search box.
    const searchBox = page.getByPlaceholder("Search");
    await expect.element(searchBox).toBeInTheDocument();
    await searchBox.click();
    await searchBox.fill("bob");
    await vi.waitFor(() => {
      expect(
        page.getByRole("button", { name: /bob/i }).elements().length,
      ).toBeGreaterThan(0);
    });

    // Discover row opens the DM, then the header title opens the profile.
    await page.getByRole("button", { name: /bob/i }).click();
    await page.getByRole("button", { name: "Bob", exact: true }).last().click();
    const secretAction = page.getByRole("button", { name: /secret chat/i });
    await expect.element(secretAction).toBeInTheDocument();
    await secretAction.click();

    // The sidebar left search mode: the secret row is rendered and active.
    await vi.waitFor(() => {
      const lock = page
        .getByRole("img", { name: "Secret chat" })
        .elements()[0];
      // The row highlight lives on the .group wrapper around the row button.
      const inner = lock?.closest(".group");
      expect(inner?.className.includes("emerald-400")).toBe(true);
    });
    expect(secretChat).toBeTruthy();
  });

  test("secret chat row shows the online dot for an online peer", async () => {
    const members = [
      { ...ME, role: "member" },
      { ...PEER, role: "member", status: "online" },
    ];
    stubApi({ chatOverrides: { members } });
    await seedRecord(keys);
    await seedChatList({ members });
    renderChatPage();

    await expect.element(page.getByText("Bob")).toBeInTheDocument();
    expect(page.getByRole("img", { name: "online" }).elements().length).toBe(1);
  });

  test("secret chat profile actions are same-size squares", async () => {
    render(
      <ChatProfileModal
        open
        chat={buildSecretChat()}
        targetUser={PEER}
        currentUser={ME}
        onClose={vi.fn()}
        onOpenChat={vi.fn()}
        onToggleMute={vi.fn()}
        onStartVoiceCall={vi.fn()}
        onStartVideoCall={vi.fn()}
        keyPicture={KEY_PICTURE}
      />,
    );

    const sizes = [];
    for (const label of ["Chat", "Mute"]) {
      const button = page.getByRole("button", { name: label, exact: true });
      await expect.element(button).toBeInTheDocument();
      const rect = button.elements()[0].getBoundingClientRect();
      sizes.push([Math.round(rect.width), Math.round(rect.height)]);
    }
    expect(sizes[0]).toEqual(sizes[1]);
    expect(sizes[0][0]).toBe(sizes[0][1]); // square
    expect(sizes[0][0]).toBe(88);
  });

  test("active secret chat profile shows working voice/video call buttons", async () => {
    const onStartVoiceCall = vi.fn();
    render(
      <ChatProfileModal
        open
        chat={buildSecretChat()}
        targetUser={PEER}
        currentUser={ME}
        onClose={vi.fn()}
        onOpenChat={vi.fn()}
        onToggleMute={vi.fn()}
        onStartVoiceCall={onStartVoiceCall}
        onStartVideoCall={vi.fn()}
        keyPicture={KEY_PICTURE}
        secretChatState="active"
      />,
    );

    const voiceBtn = page.getByRole("button", { name: "Voice call", exact: true });
    await expect.element(voiceBtn).toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Video call", exact: true }))
      .toBeInTheDocument();
    await userEvent.click(voiceBtn);
    expect(onStartVoiceCall).toHaveBeenCalledWith(PEER);
  });

  test("normal DM profile actions stay in one row of equal squares on a phone viewport", async () => {
    await page.viewport(375, 700);
    render(
      <ChatProfileModal
        open
        chat={{ id: "dm-1", type: "dm" }}
        targetUser={PEER}
        currentUser={ME}
        onClose={vi.fn()}
        onOpenChat={vi.fn()}
        onToggleMute={vi.fn()}
        onStartVoiceCall={vi.fn()}
        onStartVideoCall={vi.fn()}
        onStartSecretChat={vi.fn()}
      />,
    );

    const labels = ["Chat", "Voice call", "Video call", "Mute", "Secret chat"];
    const sizes = [];
    const tops = [];
    for (const label of labels) {
      const button = page.getByRole("button", { name: label, exact: true });
      await expect.element(button).toBeInTheDocument();
      const rect = button.elements()[0].getBoundingClientRect();
      sizes.push([Math.round(rect.width), Math.round(rect.height)]);
      tops.push(Math.round(rect.top));
    }
    expect(new Set(tops).size).toBe(1); // never wraps to a second row
    for (const size of sizes) {
      expect(size).toEqual(sizes[0]);
      expect(Math.abs(size[0] - size[1])).toBeLessThanOrEqual(1); // square
      // Shrunk to fit 5 across the 375px phone modal (~52px), below the 88px cap.
      expect(size[0]).toBeGreaterThanOrEqual(48);
      expect(size[0]).toBeLessThan(88);
    }
  });

  test("Chat button in a secret chat profile reopens the secret chat, not the normal DM", async () => {
    const dmChat = {
      id: "22222222-2222-4222-8222-222222222229",
      type: "dm",
      members: [
        { ...ME, role: "member" },
        { ...PEER, role: "member", status: "online" },
      ],
      last_message: "",
      last_time: "2026-12-13T10:00:00.000Z",
      last_message_files: [],
      unread_count: 0,
      muted: 0,
    };
    const api = stubApi();
    api.fetchMock.mockImplementation(async (_url, _options = {}) => {
      const url = String(_url || "");
      if (url.includes("/api/chats") && !url.includes("/api/chats/")) {
        return jsonRes({ chats: [buildSecretChat(), dmChat] });
      }
      return api.defaultRoute(url);
    });
    await seedRecord(keys);
    await openSecretChat();

    // Open the secret chat's profile from the header, then click Chat.
    await page.getByRole("button", { name: "Bob", exact: true }).last().click();
    await page.getByRole("button", { name: /^chat$/i }).click();

    await vi.waitFor(() => {
      expect(window.sessionStorage.getItem(OPEN_CHAT_ID_KEY)).toBe(CHAT_ID);
    });
    // Profile modal closed and we are back in the (secret) chat view.
    await vi.waitFor(() => {
      expect(page.getByRole("dialog").elements().length).toBe(0);
    });
  });

  test("pending recipient Accept disables itself while the handshake runs", async () => {
    let releaseAccept;
    const gate = new Promise((resolve) => {
      releaseAccept = resolve;
    });
    const api = stubApi({ initiatorPublicKey: keys.peerPublicKeyBase64 });
    // Replace the accept handler with a gated one.
    api.fetchMock.mockImplementation(async (_url, _options = {}) => {
      const url = String(_url || "");
      if (url.includes(`/api/chats/secret/${CHAT_ID}/accept`)) {
        await gate;
        return jsonRes({ ok: true, initiatorPublicKey: keys.peerPublicKeyBase64 });
      }
      return api.defaultRoute(url);
    });
    await openSecretChat();

    const accept = page.getByRole("button", { name: "Accept" });
    await expect.element(accept).toBeInTheDocument();
    // Not in flight yet: not busy, enabled.
    expect(accept.elements()[0].getAttribute("aria-busy")).toBe("false");
    expect(accept.elements()[0].disabled).toBe(false);

    await accept.click();
    await vi.waitFor(() => {
      const btn = page.getByRole("button", { name: /accept/i }).elements()[0];
      expect(btn?.getAttribute("aria-busy")).toBe("true");
      expect(btn?.disabled).toBe(true);
    });
    releaseAccept();
    await expect.element(page.getByPlaceholder("Type a message")).toBeInTheDocument();
  });

  test("sending a file in a secret chat uploads ciphertext and posts a file manifest envelope", async () => {
    const api = stubApi();
    const presignPayloads = stubPresign(api);
    const xhr = stubUploadXhr();
    await seedRecord(keys);
    await openSecretChat();

    await attachDocumentFile();
    await page.getByPlaceholder("Type a message").fill("for your eyes");
    await page.getByRole("button", { name: /send message/i }).click();

    await vi.waitFor(() => expect(xhr.posts().length).toBe(1));
    expect(page.getByText("Files cannot be sent in secret chats.").elements().length).toBe(0);

    const form = xhr.posts()[0].body;
    expect(form).toBeInstanceOf(FormData);
    const envelope = form.get("body");
    expect(String(envelope).startsWith("sb-sec-v1:")).toBe(true);
    expect(String(envelope)).not.toContain("for your eyes");
    const { plaintext } = await decryptSecretMessage(keys.epochKey, String(envelope));
    const manifest = JSON.parse(plaintext);
    expect(manifest.type).toBe("file");
    expect(manifest.text).toBe("for your eyes");
    expect(manifest.files).toHaveLength(1);
    expect(manifest.files[0]).toEqual(
      expect.objectContaining({
        name: "hello.txt",
        mimeType: "text/plain",
        kind: "document",
        storageKey: "uploads/enc-1.enc",
      }),
    );
    expect(typeof manifest.files[0].keyB64).toBe("string");
    expect(manifest.files[0].keyB64.length).toBeGreaterThan(0);

    // Presign saw only opaque fields; no plaintext filename/MIME leaked.
    expect(presignPayloads).toHaveLength(1);
    expect(presignPayloads[0]).toEqual(
      expect.objectContaining({
        filename: "encrypted.bin",
        contentType: "application/octet-stream",
        encryptionType: "e2ee",
      }),
    );
    expect(JSON.stringify(presignPayloads)).not.toContain("hello.txt");
    expect(JSON.stringify(presignPayloads)).not.toContain("text/plain");

    // The storedKeys payload (remote path) is opaque + e2ee-marked too.
    const stored = JSON.parse(String(form.get("storageKeys")));
    expect(stored[0]).toEqual(
      expect.objectContaining({
        storageKey: "uploads/enc-1.enc",
        originalName: "encrypted.bin",
        encryptionType: "e2ee",
      }),
    );
  });

  test("sender previews a sent secret document from the upload response, without waiting for the server echo", async () => {
    // Regression: the upload success transition replaced the optimistic
    // row's files with the server's opaque response row (encrypted.bin, no
    // _secretFile descriptor), so the sender saw "Media unavailable" until
    // (sometimes) the SSE echo refresh replaced the row with the decrypted
    // server row. The sender already knows the descriptor locally.
    const api = stubApi();
    const xhr = stubUploadXhr({
      responseFiles: [
        {
          id: "88888888-8888-4888-8888-888888888888",
          name: "encrypted.bin",
          originalName: "encrypted.bin",
          mimeType: "application/octet-stream",
          sizeBytes: 999,
          url: "/api/uploads/messages/enc-1.enc",
          storageKey: "uploads/enc-1.enc",
        },
      ],
    });
    stubPresign(api);
    // Serve the ciphertext captured from the presigned PUT back on the
    // file URL so the sender-side decrypt preview can succeed.
    api.fetchMock.mockImplementation(async (_url, _options = {}) => {
      const url = String(_url || "");
      if (url.includes("/api/uploads/presign")) {
        return jsonRes({
          type: "remote",
          uploadUrl: "https://storage.example/put?sig=1",
          storageKey: "uploads/enc-1.enc",
          fileId: "88888888-8888-4888-8888-888888888888",
        });
      }
      if (url.includes("/api/uploads/messages/enc-1.enc")) {
        const cipher = xhr.putBodies()[0];
        return new Response(cipher, { status: 200 });
      }
      return api.defaultRoute(_url);
    });
    await seedRecord(keys);
    await openSecretChat();

    await attachDocumentFile();
    await page.getByPlaceholder("Type a message").fill("for your eyes");
    await page.getByRole("button", { name: /send message/i }).click();

    await vi.waitFor(() => expect(xhr.posts().length).toBe(1));
    await expect
      .element(page.getByRole("button", { name: /download hello\.txt/i }))
      .toBeInTheDocument();
    expect(page.getByText("Media unavailable").elements().length).toBe(0);
    expect(page.getByText("encrypted.bin").elements().length).toBe(0);
  });

  test("ambiguous first attempt retries the identical envelope without re-presigning or burning a sequence", async () => {
    const api = stubApi();
    const presignPayloads = stubPresign(api);
    const xhr = stubUploadXhr({ postStatuses: [503, 201] });
    await seedRecord(keys);
    await openSecretChat();

    await attachDocumentFile();
    await page.getByPlaceholder("Type a message").fill("retry me");
    await page.getByRole("button", { name: /send message/i }).click();

    await vi.waitFor(() => expect(xhr.posts().length).toBeGreaterThanOrEqual(2), {
      timeout: 20000,
    });
    const [first, second] = xhr.posts();
    expect(second.body.get("body")).toBe(first.body.get("body"));
    expect(second.body.get("storageKeys")).toBe(first.body.get("storageKeys"));
    expect(second.body.get("clientRequestId")).toBe(first.body.get("clientRequestId"));
    expect(first.body.get("clientRequestId")).toBeTruthy();
    // One preparation total: single presign, single seq consumed.
    expect(presignPayloads).toHaveLength(1);
    const record = await loadSecretChatKeys(CHAT_ID);
    expect(record.seq).toBe(1);
  });

  test("failed prep before _secretPrepared retries encryption from the original plaintext", async () => {
    // Regression: the prep block used to mutate each pending item's `file` to
    // ciphertext as it went, while `_secretPrepared` is only stored after
    // prepareFilesForMessage resolves. A network death mid-prep (presigned PUT
    // throwing TypeError) left the row in "sending" with item.file already
    // ciphertext, and the retry re-encrypted the ciphertext — posting an
    // unplayable double-encrypted blob under the real filename.
    const api = stubApi();
    const presignPayloads = [];
    api.fetchMock.mockImplementation(async (_url, _options = {}) => {
      const url = String(_url || "");
      if (url.includes("/api/uploads/presign")) {
        presignPayloads.push(JSON.parse(_options.body || "{}"));
        return jsonRes({
          type: "remote",
          uploadUrl: "https://storage.example/put?sig=1",
          storageKey: "uploads/enc-1.enc",
          fileId: "88888888-8888-4888-8888-888888888888",
        });
      }
      return api.defaultRoute(_url);
    });
    const xhr = stubUploadXhr({ postStatuses: [503, 201] });
    // Attempt 1 dies mid-prep: the presigned PUT throws TypeError like a real
    // network death, so prepareFilesForMessage rejects before _secretPrepared
    // is stored and the row stays "sending" for the pending-retry machinery.
    const StubbedXHR = XMLHttpRequest;
    let putAttempts = 0;
    vi.stubGlobal(
      "XMLHttpRequest",
      class extends StubbedXHR {
        send(body) {
          if (String(this.method).toUpperCase() === "PUT" && putAttempts++ === 0) {
            throw new TypeError("Failed to fetch");
          }
          super.send(body);
        }
      },
    );

    await seedRecord(keys);
    await openSecretChat();

    await attachDocumentFile();
    await page.getByPlaceholder("Type a message").fill("retry plaintext");
    await page.getByRole("button", { name: /send message/i }).click();

    // Retry succeeds on the second transport attempt (first POST 503
    // ambiguous, retry with the stored envelope 201).
    await vi.waitFor(() => expect(xhr.posts().length).toBe(2), { timeout: 20000 });

    // One re-encryption total on retry, not one per failed attempt.
    const record = await loadSecretChatKeys(CHAT_ID);
    expect(record.seq).toBe(1);
    expect(presignPayloads.length).toBeGreaterThanOrEqual(1);

    // The retried envelope's manifest key must decrypt the uploaded ciphertext
    // back to the ORIGINAL plaintext bytes — no ciphertext-as-input reuse.
    const body = xhr.posts()[1].body;
    const { plaintext } = await decryptSecretMessage(
      keys.epochKey,
      String(body.get("body")),
    );
    const manifest = JSON.parse(plaintext);
    const descriptor = manifest.files[0];
    const putBodies = xhr.putBodies();
    expect(putBodies.length).toBe(1);
    const decrypted = await decryptSecretFile(putBodies[0], {
      keyB64: descriptor.keyB64,
      fileNonceB64: descriptor.fileNonceB64,
      chunkSize: descriptor.chunkSize,
      mimeType: descriptor.mimeType,
    });
    expect(await decrypted.text()).toBe("top secret bytes");
  });
});
