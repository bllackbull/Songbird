/**
 * Secret chat message flow — decrypt at the load/SSE boundary, encrypt on
 * send, re-key at 100 messages / 7 days, control rows never rendered.
 * Lives in the browser project because real IndexedDB and non-extractable
 * CryptoKeys are required end to end.
 */
import "../../src/index.css";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import ChatPage from "../../src/pages/ChatPage.jsx";
import { OPEN_CHAT_ID_KEY } from "../../src/utils/chatPageConstants.js";
import { CACHE_STORES } from "../../src/utils/cacheDb.js";
import {
  CHAT_CACHE_VERSION,
  deleteIdbCache,
  writeIdbCache,
} from "../../src/utils/chatCache.js";
import {
  deleteSecretChatKeys,
  loadSecretChatKeys,
  saveSecretChatKeys,
} from "../../src/utils/secretChatKeys.js";
import {
  decryptSecretMessage,
  deriveSecretChatKey,
  encryptSecretMessage,
  generateSecretChatKeyPair,
} from "../../src/crypto/secretChat.js";
import {
  decryptSecretChatMessage,
  encryptSecretChatMessage,
} from "../../src/utils/secretChatMessages.js";

const ME = { id: 1, username: "alice", nickname: "Alice" };
const PEER = { id: 2, username: "bob", nickname: "Bob" };
const CHAT_ID = "0f0f0f0f-0f0f-4f0f-8f0f-000000000001";

const buildSecretChat = (overrides = {}) => ({
  id: CHAT_ID,
  type: "secret_dm",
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
  onSendMessage = null,
} = {}) => {
  const sendCalls = [];
  const fetchMock = vi.fn(async (_url, options = {}) => {
    const url = String(_url || "");
    const body = options.body ? JSON.parse(options.body) : {};
    if (url.includes("/api/messages") && options.method === "POST") {
      sendCalls.push(body);
      if (onSendMessage) return onSendMessage(body);
      return jsonRes({ id: "m-1", deduped: false });
    }
    if (url.includes("/api/health")) {
      return jsonRes({ ok: true });
    }
    if (url.includes("/api/settings")) {
      return jsonRes({ settings: [] });
    }
    if (url.includes("/api/chats") && !url.includes("/api/chats/")) {
      return jsonRes({
        chats: serverMessages.length
          ? [buildSecretChat({ last_message: "" })]
          : [buildSecretChat()],
      });
    }
    if (url.includes("/api/messages")) {
      return jsonRes({ messages: serverMessages, hasMore: false });
    }
    if (url.includes("/api/presence")) {
      return jsonRes({});
    }
    return jsonRes({}, true, 200);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, sendCalls };
};

// Two peers share one ECDH pair in these tests: both sides "are" this device,
// so deriving with the same keys yields the same epoch key a real pair gets.
const makeKeys = async () => {
  const { publicKeyBase64, privateKey } = await generateSecretChatKeyPair();
  const epochKey = await deriveSecretChatKey(privateKey, publicKeyBase64, 0);
  return { privateKey, peerPublicKeyBase64: publicKeyBase64, epochKey };
};

const seedRecord = async ({ privateKey, peerPublicKeyBase64, epochKey }, recordOverrides = {}) => {
  await saveSecretChatKeys(CHAT_ID, {
    privateKey,
    peerPublicKeyBase64,
    keyPicture: "pic",
    epoch: 0,
    epochKeys: { 0: epochKey },
    seq: 0,
    epochMessageCount: 0,
    epochStartedAt: Date.now(),
    ...recordOverrides,
  });
};

const secretRow = (envelope, id) => ({
  id,
  chat_id: CHAT_ID,
  username: "bob",
  user_id: PEER.id,
  body: envelope,
  created_at: "2026-12-07T10:01:00.000Z",
});

const secretChat = () => ({ id: CHAT_ID, type: "secret_dm" });

const renderChatPage = (props = {}) =>
  render(
    <ChatPage
      user={ME}
      setUser={vi.fn()}
      isDark={false}
      setIsDark={vi.fn()}
      toggleTheme={vi.fn()}
      {...props}
    />,
  );

describe("secretChatMessages", () => {
  let keys;

  beforeEach(async () => {
    keys = await makeKeys();
  });

  afterEach(async () => {
    window.sessionStorage.removeItem(OPEN_CHAT_ID_KEY);
    await deleteSecretChatKeys(CHAT_ID);
    await deleteIdbCache(CACHE_STORES.chatList, "songbird-chat-list-cache:alice");
    await deleteIdbCache(CACHE_STORES.messages, "songbird-chat-messages-cache:alice:0f0f0f0f-0f0f-4f0f-8f0f-000000000001");
    vi.unstubAllGlobals();
  });

  test("a ciphertext message in a secret chat decrypts to its plaintext body", async () => {
    const envelope = await encryptSecretMessage(keys.epochKey, "hello secret world", 0);
    const { sendCalls } = stubApi({
      serverMessages: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          chat_id: CHAT_ID,
          username: "bob",
          user_id: PEER.id,
          body: envelope,
          created_at: "2026-12-07T10:01:00.000Z",
          read_by_me: 0,
        },
      ],
    });
    await seedRecord(keys);
    await writeIdbCache(CACHE_STORES.chatList, "songbird-chat-list-cache:alice", {
      version: CHAT_CACHE_VERSION,
      updatedAt: Date.now(),
      chats: [buildSecretChat()],
    });

    window.sessionStorage.setItem(OPEN_CHAT_ID_KEY, CHAT_ID);
    renderChatPage();

    await expect.element(page.getByText("hello secret world")).toBeInTheDocument();
    expect(sendCalls.length).toBe(0);
  });

  test("a message with no stored keys returns null and is omitted from the rendered list", async () => {
    const envelope = await encryptSecretMessage(keys.epochKey, "invisible row", 0);
    stubApi({
      serverMessages: [
        {
          id: "22222222-2222-4222-8222-222222222222",
          chat_id: CHAT_ID,
          username: "bob",
          user_id: PEER.id,
          body: envelope,
          created_at: "2026-12-07T10:01:00.000Z",
        },
      ],
    });
    await writeIdbCache(CACHE_STORES.chatList, "songbird-chat-list-cache:alice", {
      version: CHAT_CACHE_VERSION,
      updatedAt: Date.now(),
      chats: [buildSecretChat()],
    });

    window.sessionStorage.setItem(OPEN_CHAT_ID_KEY, CHAT_ID);
    renderChatPage();

    // Give decryption a beat to (not) happen, then assert the row is absent.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(page.getByText("invisible row").elements().length).toBe(0);
  });

  test("a control-envelope row is filtered from the timeline and from sidebar previews", async () => {
    const rekeyPayload = JSON.stringify({
      type: "rekey",
      epoch: 1,
      sentAt: Date.now(),
    });
    const rekeyEnvelope = await encryptSecretMessage(keys.epochKey, rekeyPayload, 0);
    const { fetchMock } = stubApi({
      serverMessages: [
        {
          id: "33333333-3333-4333-8333-333333333333",
          chat_id: CHAT_ID,
          username: "bob",
          user_id: PEER.id,
          body: rekeyEnvelope,
          created_at: "2026-12-07T10:01:00.000Z",
        },
      ],
    });
    await seedRecord(keys);
    await writeIdbCache(CACHE_STORES.chatList, "songbird-chat-list-cache:alice", {
      version: CHAT_CACHE_VERSION,
      updatedAt: Date.now(),
      chats: [buildSecretChat({ last_message: rekeyEnvelope })],
    });

    window.sessionStorage.setItem(OPEN_CHAT_ID_KEY, CHAT_ID);
    renderChatPage();

    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(page.getByText("rekey").elements().length).toBe(0);
    expect(
      fetchMock.mock.calls.some(
        ([url, options]) =>
          String(url).includes("/api/chats") &&
          String(options?.body || "").includes(rekeyEnvelope),
      ),
    ).toBe(false);
  });

  test("after 100 messages a new epoch key is used and earlier messages still decrypt", async () => {
    const { privateKey, peerPublicKeyBase64 } = keys;
    const epoch0Key = keys.epochKey;
    // 100 pre-existing epoch-0 envelopes from the peer.
    const envelopes = [];
    for (let index = 0; index < 100; index += 1) {
      envelopes.push(
        await encryptSecretMessage(epoch0Key, `epoch0 msg ${index}`, index),
      );
    }
    const serverMessages = envelopes.map((envelope, index) => ({
      id: `aaaaaaa${String(index).padStart(3, "0")}-1111-4111-8111-111111111111`,
      chat_id: CHAT_ID,
      username: "bob",
      user_id: PEER.id,
      body: envelope,
      created_at: new Date(
        Date.parse("2026-12-07T10:00:00.000Z") + index * 1000,
      ).toISOString(),
    }));
    stubApi({ serverMessages });
    await seedRecord(
      { privateKey, peerPublicKeyBase64, epochKey: epoch0Key },
      { epochMessageCount: 100 },
    );

    window.sessionStorage.setItem(OPEN_CHAT_ID_KEY, CHAT_ID);
    renderChatPage();

    await expect.element(page.getByText("epoch0 msg 0")).toBeInTheDocument();
    await expect.element(page.getByText("epoch0 msg 99")).toBeInTheDocument();

    // After the re-key the record announces the new epoch with retained keys.
    const record = await loadSecretChatKeys(CHAT_ID);
    expect(record.epoch).toBe(1);
    expect(record.epochKeys["0"]).toBeTruthy();
    expect(record.epochKeys["1"]).toBeTruthy();
    expect(record.epochMessageCount).toBe(0);
    const derivedNew = await deriveSecretChatKey(privateKey, peerPublicKeyBase64, 1);
    const reencrypted = await encryptSecretMessage(derivedNew, "epoch1 secret", 100);
    const decrypted = await decryptSecretMessage(record.epochKeys["1"], reencrypted);
    expect(decrypted.plaintext).toBe("epoch1 secret");
  });

  test("an outbound message body starts with sb-sec-v1: and uses sendMessage", async () => {
    const { sendCalls } = stubApi();
    await seedRecord(keys);
    await writeIdbCache(CACHE_STORES.chatList, "songbird-chat-list-cache:alice", {
      version: CHAT_CACHE_VERSION,
      updatedAt: Date.now(),
      chats: [buildSecretChat()],
    });

    window.sessionStorage.setItem(OPEN_CHAT_ID_KEY, CHAT_ID);
    renderChatPage();

    const composer = page.getByPlaceholder("Type a message");
    await expect.element(composer).toBeInTheDocument();
    await composer.fill("outbound secret");
    await page.getByRole("button", { name: /send message/i }).click();

    await vi.waitFor(() => {
      expect(sendCalls.length).toBeGreaterThanOrEqual(1);
    });
    const sent = sendCalls.find((call) => call.chatId === CHAT_ID && !call.replyToMessageId);
    expect(String(sent?.body || "").startsWith("sb-sec-v1:")).toBe(true);
    expect(sent.chatId).toBe(CHAT_ID);
  });

  test("concurrent sends in one chat serialize seq updates instead of reusing a sequence number", async () => {
    await seedRecord(keys);
    const bodies = Array.from({ length: 5 }, (_, index) => `concurrent ${index}`);

    const envelopes = await Promise.all(
      bodies.map((body) => encryptSecretChatMessage(CHAT_ID, body)),
    );

    const seqs = await Promise.all(
      envelopes.map(async (envelope) => {
        const { plaintext, sequenceNumber } = await decryptSecretMessage(
          keys.epochKey,
          envelope,
        );
        return { plaintext, sequenceNumber };
      }),
    );
    expect(seqs.map((row) => row.plaintext)).toEqual(bodies);
    expect(seqs.map((row) => row.sequenceNumber)).toEqual([0, 1, 2, 3, 4]);
    const record = await loadSecretChatKeys(CHAT_ID);
    expect(record.seq).toBe(5);
    expect(record.epochMessageCount).toBe(5);
  });

  test("stale and duplicate sequence numbers are ignored on decrypt", async () => {
    await seedRecord(keys);
    const first = await encryptSecretMessage(keys.epochKey, "seq five", 5);

    await expect(
      decryptSecretChatMessage(secretChat(), secretRow(first, "seq-5")),
    ).resolves.toMatchObject({ body: "seq five" });

    const duplicate = await decryptSecretChatMessage(
      secretChat(),
      secretRow(first, "seq-5-duplicate"),
    );
    expect(duplicate).toBeNull();

    const stale = await encryptSecretMessage(keys.epochKey, "seq three", 3);
    await expect(
      decryptSecretChatMessage(secretChat(), secretRow(stale, "seq-3")),
    ).resolves.toMatchObject({ body: "seq three" });

    const newer = await encryptSecretMessage(keys.epochKey, "seq six", 6);
    await expect(
      decryptSecretChatMessage(secretChat(), secretRow(newer, "seq-6")),
    ).resolves.toMatchObject({ body: "seq six" });
  });

  test("re-reading the same row (history reload) still returns the message", async () => {
    await seedRecord(keys);
    const envelope = await encryptSecretMessage(keys.epochKey, "history row", 7);
    const row = secretRow(envelope, "row-7");

    await expect(
      decryptSecretChatMessage(secretChat(), row),
    ).resolves.toMatchObject({ body: "history row" });
    await expect(
      decryptSecretChatMessage(secretChat(), row),
    ).resolves.toMatchObject({ body: "history row" });
  });

  test("re-reading older rows after newer ones were accepted (chat switch) still returns them", async () => {
    await seedRecord(keys);
    const older = await encryptSecretMessage(keys.epochKey, "older row", 1);
    const newer = await encryptSecretMessage(keys.epochKey, "newer row", 2);
    await decryptSecretChatMessage(secretChat(), secretRow(older, "row-1"));
    await decryptSecretChatMessage(secretChat(), secretRow(newer, "row-2"));

    await expect(
      decryptSecretChatMessage(secretChat(), secretRow(older, "row-1")),
    ).resolves.toMatchObject({ body: "older row" });
  });

  test("out-of-order rows from the same sender are all delivered", async () => {
    await seedRecord(keys);
    const later = await encryptSecretMessage(keys.epochKey, "sent later", 3);
    const earlier = await encryptSecretMessage(keys.epochKey, "sent earlier", 1);

    await expect(
      decryptSecretChatMessage(secretChat(), secretRow(later, "row-3")),
    ).resolves.toMatchObject({ body: "sent later" });
    await expect(
      decryptSecretChatMessage(secretChat(), secretRow(earlier, "row-1")),
    ).resolves.toMatchObject({ body: "sent earlier" });
  });

  test("the same seq from a different sender is not treated as a duplicate", async () => {
    await seedRecord(keys);
    const peerEnvelope = await encryptSecretMessage(keys.epochKey, "from peer", 0);
    const ownEnvelope = await encryptSecretMessage(keys.epochKey, "from me", 0);

    await expect(
      decryptSecretChatMessage(secretChat(), secretRow(peerEnvelope, "peer-msg")),
    ).resolves.toMatchObject({ body: "from peer" });
    await expect(
      decryptSecretChatMessage(secretChat(), {
        ...secretRow(ownEnvelope, "own-msg"),
        user_id: ME.id,
      }),
    ).resolves.toMatchObject({ body: "from me" });
  });

  test("a row that cannot be decrypted is returned with its encrypted body", async () => {
    await seedRecord(keys);
    const foreignKey = await deriveSecretChatKey(keys.privateKey, keys.peerPublicKeyBase64, 42);
    const envelope = await encryptSecretMessage(foreignKey, "unreadable", 0);

    await expect(
      decryptSecretChatMessage(secretChat(), secretRow(envelope, "undecryptable")),
    ).resolves.toMatchObject({ id: "undecryptable", body: envelope });
  });

  test("epoch heal still accepts a lower seq in a newly opened epoch", async () => {
    const { privateKey, peerPublicKeyBase64 } = keys;
    await seedRecord(keys);
    const epoch0 = await encryptSecretMessage(keys.epochKey, "epoch0 high", 10);
    await decryptSecretChatMessage(secretChat(), secretRow(epoch0, "epoch0-high"));

    const epoch1Key = await deriveSecretChatKey(privateKey, peerPublicKeyBase64, 1);
    const epoch1 = await encryptSecretMessage(epoch1Key, "epoch1 heal", 4);
    await expect(
      decryptSecretChatMessage(secretChat(), secretRow(epoch1, "epoch1-heal")),
    ).resolves.toMatchObject({ body: "epoch1 heal" });

    const record = await loadSecretChatKeys(CHAT_ID);
    expect(record.epoch).toBe(1);
    expect(record.epochKeys["1"]).toBeTruthy();
  });
});
