import { describe, test, expect, vi } from "vitest";
import request from "supertest";
import bcrypt from "bcryptjs";
import { makeApp, makeUserStore } from "../helpers/makeApp.js";

async function loginCookie(app) {
  const res = await request(app)
    .post("/api/login")
    .send({ username: "alice", password: "secret123" });
  return res.headers["set-cookie"];
}

describe("GET /api/groups/invite/:token", () => {
  test("includes the verified state of the invited chat", async () => {
    const userStore = makeUserStore([
      {
        id: "11111111-1111-4111-8111-111111111111",
        username: "alice",
        password_hash: bcrypt.hashSync("secret123", 4),
        nickname: "Alice",
        avatar_url: null,
        color: "#10b981",
        status: "online",
        role: "user",
        banned: false,
      },
    ]);
    const { app } = makeApp({
      userStore,
      deps: {
        findChatByInviteToken: (token) =>
          token === "invite-token"
            ? {
                id: "12121212-1212-4212-8212-121212121212",
                type: "group",
                name: "Verified Group",
                group_username: "verified_group",
                verified: 1,
              }
            : null,
      },
    });

    const res = await request(app)
      .get("/api/groups/invite/invite-token")
      .set("Cookie", await loginCookie(app));

    expect(res.status).toBe(200);
    expect(res.body.group.verified).toBe(true);
  });

  test("awaits the membership check and preserves false for a non-member", async () => {
    const userStore = makeUserStore([
      {
        id: "11111111-1111-4111-8111-111111111111",
        username: "alice",
        password_hash: bcrypt.hashSync("secret123", 4),
        nickname: "Alice",
        avatar_url: null,
        color: "#10b981",
        status: "online",
        role: "user",
        banned: false,
      },
    ]);
    const { app } = makeApp({
      userStore,
      deps: {
        findChatByInviteToken: async () => ({
          id: "12121212-1212-4212-8212-121212121212",
          type: "group",
          name: "Invite Group",
          group_username: "invite_group",
        }),
        isMember: async () => false,
      },
    });

    const res = await request(app)
      .get("/api/groups/invite/invite-token")
      .set("Cookie", await loginCookie(app));

    expect(res.status).toBe(200);
    expect(res.body.alreadyMember).toBe(false);
  });

  test("resolves an async public username fallback when the token lookup is empty", async () => {
    const userStore = makeUserStore([
      {
        id: "11111111-1111-4111-8111-111111111111",
        username: "alice",
        password_hash: bcrypt.hashSync("secret123", 4),
        nickname: "Alice",
        avatar_url: null,
        color: "#10b981",
        status: "online",
        role: "user",
        banned: false,
      },
    ]);
    const { app } = makeApp({
      userStore,
      deps: {
        findChatByInviteToken: async () => null,
        findChatByGroupUsername: async (username) =>
          username === "public_group"
            ? {
                id: "13131313-1313-4313-8313-131313131313",
                type: "group",
                name: "Public Group",
                group_username: "public_group",
                group_visibility: "public",
              }
            : null,
        isMember: async () => false,
      },
    });

    const res = await request(app)
      .get("/api/groups/invite/public_group")
      .set("Cookie", await loginCookie(app));

    expect(res.status).toBe(200);
    expect(res.body.group.id).toBe("13131313-1313-4313-8313-131313131313");
    expect(res.body.alreadyMember).toBe(false);
  });

  test("resolves async invite lookups and joins a non-member", async () => {
    const userStore = makeUserStore([
      {
        id: "11111111-1111-4111-8111-111111111111",
        username: "alice",
        password_hash: bcrypt.hashSync("secret123", 4),
        nickname: "Alice",
        avatar_url: null,
        color: "#10b981",
        status: "online",
        role: "user",
        banned: false,
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        username: "bob",
        nickname: "Bob",
        avatar_url: null,
        color: "#3b82f6",
      },
    ]);
    const members = [];
    let systemMessageArgs = null;
    const chat = {
      id: "12121212-1212-4212-8212-121212121212",
      type: "group",
      name: "Invite Group",
      group_username: "invite_group",
      invite_token: "invite-token",
    };
    const { app } = makeApp({
      userStore,
      deps: {
        findChatByInviteToken: async () => chat,
        isMember: async () => false,
        listChatMembers: () => members,
        addChatMember: (chatId, userId, role) => {
          members.push({ id: userId, username: "alice", role, chat_id: chatId });
        },
        findChatById: () => chat,
        createMessage: (...args) => {
          systemMessageArgs = args;
          return "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
        },
      },
    });

    const res = await request(app)
      .post("/api/groups/invite/invite-token/join")
      .set("Cookie", await loginCookie(app))
      .send({ username: "alice" });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, id: "12121212-1212-4212-8212-121212121212", alreadyMember: false });
    expect(members).toHaveLength(1);
    expect(systemMessageArgs?.slice(0, 3)).toEqual([
      "12121212-1212-4212-8212-121212121212",
      "11111111-1111-4111-8111-111111111111",
      "[[system:joined:Alice]]",
    ]);
  });
});

describe("GET /api/users effective presence", () => {
  test("marks connected users online and disconnected users offline", async () => {
    const { app, sessionStore } = makeApp({
      userStore: makeUserStore([
        { id: "11111111-1111-4111-8111-111111111111", username: "alice", status: "online" },
        { id: "22222222-2222-4222-8222-222222222222", username: "bob", status: "online" },
      ]),
      deps: {
        listUsers: () => [
          { id: "11111111-1111-4111-8111-111111111111", username: "alice", status: "online", nickname: null, avatar_url: null, color: null, role: "user", verified: 0 },
          { id: "22222222-2222-4222-8222-222222222222", username: "bob", status: "online", nickname: null, avatar_url: null, color: null, role: "user", verified: 0 },
        ],
        isConnected: (username) => username === "alice",
      },
    });
    sessionStore.createSession("11111111-1111-4111-8111-111111111111", "tok");
    const res = await request(app).get("/api/users").set("Cookie", "sid=tok");
    expect(res.status).toBe(200);
    const byName = Object.fromEntries(res.body.users.map((u) => [u.username, u]));
    expect(byName.alice.status).toBe("online");
    expect(byName.bob.status).toBe("offline");
  });
});


describe("PostgreSQL Promise chat membership mutations", () => {
  const users = [
    {
      id: "11111111-1111-4111-8111-111111111111",
      username: "alice",
      password_hash: bcrypt.hashSync("secret123", 4),
      nickname: "Alice",
      avatar_url: null,
      color: "#10b981",
      status: "online",
      role: "user",
      banned: false,
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      username: "bob",
      nickname: "Bob",
      avatar_url: null,
      color: "#3b82f6",
      status: "online",
      role: "user",
      banned: false,
    },
  ];

  const group = {
    id: "12121212-1212-4212-8212-121212121212",
    type: "group",
    name: "Async Group",
    group_username: "async_group",
    group_visibility: "public",
    allow_member_invites: 1,
  };

  test("joins a public chat when membership dependencies return Promises", async () => {
    const addChatMember = vi.fn().mockResolvedValue(true);
    const createMessage = vi.fn().mockResolvedValue("dddddddd-dddd-4ddd-8ddd-dddddddddddd");
    const { app } = makeApp({
      userStore: makeUserStore(users),
      deps: {
        findUserByUsername: async (username) => users.find((user) => user.username === username) || null,
        findChatById: async () => group,
        isGroupMemberRemoved: async () => false,
        isMember: async () => false,
        unhideChat: async () => {},
        clearChatMemberLeft: async () => {},
        addChatMember,
        createMessage,
      },
    });

    const res = await request(app)
      .post("/api/chats/group/12121212-1212-4212-8212-121212121212/join-public")
      .set("Cookie", await loginCookie(app))
      .send({ username: "alice" });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, id: "12121212-1212-4212-8212-121212121212", alreadyMember: false });
    expect(addChatMember).toHaveBeenCalledWith("12121212-1212-4212-8212-121212121212", "11111111-1111-4111-8111-111111111111", "member");
    expect(createMessage).toHaveBeenCalledWith(
      "12121212-1212-4212-8212-121212121212",
      "11111111-1111-4111-8111-111111111111",
      "[[system:joined:Alice]]",
      null,
      null,
      null,
      { allowPlaintextSystemMessage: true },
    );
  });

  test("leaves a chat when membership dependencies return Promises", async () => {
    const removeChatMember = vi.fn().mockResolvedValue(true);
    const createMessage = vi.fn().mockResolvedValue("dddddddd-dddd-4ddd-8ddd-dddddddddddd");
    const { app } = makeApp({
      userStore: makeUserStore(users),
      deps: {
        findUserByUsername: async (username) => users.find((user) => user.username === username) || null,
        findChatById: async () => group,
        isMember: async () => true,
        listChatMembers: async () => [
          { id: "11111111-1111-4111-8111-111111111111", username: "alice", role: "owner" },
          { id: "22222222-2222-4222-8222-222222222222", username: "bob", role: "member" },
        ],
        setChatMemberRole: async () => {},
        removeChatMember,
        markChatMemberLeft: async () => {},
        createMessage,
      },
    });

    const res = await request(app)
      .post("/api/chats/group/12121212-1212-4212-8212-121212121212/leave")
      .set("Cookie", await loginCookie(app))
      .send({ username: "alice" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(removeChatMember).toHaveBeenCalledWith("12121212-1212-4212-8212-121212121212", "11111111-1111-4111-8111-111111111111");
    expect(createMessage).toHaveBeenCalledWith(
      "12121212-1212-4212-8212-121212121212",
      "11111111-1111-4111-8111-111111111111",
      "[[system:left:Alice]]",
      null,
      null,
      null,
      { allowPlaintextSystemMessage: true },
    );
  });

  test("removes a member when membership dependencies return Promises", async () => {
    const removeChatMember = vi.fn().mockResolvedValue(true);
    const createMessage = vi.fn().mockResolvedValue("dddddddd-dddd-4ddd-8ddd-dddddddddddd");
    const { app } = makeApp({
      userStore: makeUserStore(users),
      deps: {
        findUserByUsername: async (username) => users.find((user) => user.username === username) || null,
        findChatById: async () => group,
        listChatMembers: async () => [
          { id: "11111111-1111-4111-8111-111111111111", username: "alice", role: "owner" },
          { id: "22222222-2222-4222-8222-222222222222", username: "bob", role: "member" },
        ],
        removeChatMember,
        markGroupMemberRemoved: async () => {},
        createMessage,
      },
    });

    const res = await request(app)
      .post("/api/chats/group/12121212-1212-4212-8212-121212121212/remove-member")
      .set("Cookie", await loginCookie(app))
      .send({ username: "alice", targetUsername: "bob" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(removeChatMember).toHaveBeenCalledWith("12121212-1212-4212-8212-121212121212", "22222222-2222-4222-8222-222222222222");
    expect(createMessage).toHaveBeenCalledWith(
      "12121212-1212-4212-8212-121212121212",
      "11111111-1111-4111-8111-111111111111",
      "[[system:removed:Bob]]",
      null,
      null,
      null,
      { allowPlaintextSystemMessage: true },
    );
  });
});

describe("GET /api/chats/:chatId/preview missing-chat compatibility", () => {
  const alice = {
    id: "11111111-1111-4111-8111-111111111111",
    username: "alice",
    password_hash: bcrypt.hashSync("secret123", 4),
    nickname: "Alice",
    avatar_url: null,
    color: "#10b981",
    status: "online",
    role: "user",
    banned: false,
  };

  test("keeps the normal missing-chat response as a 404", async () => {
    const { app } = makeApp({
      userStore: makeUserStore([alice]),
      deps: {
        findChatById: async () => null,
      },
    });

    const res = await request(app)
      .get("/api/chats/99999999-9999-4999-8999-999999999999/preview?username=alice")
      .set("Cookie", await loginCookie(app));

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Chat not found." });
  });

  test("returns a successful missing marker for background previews", async () => {
    const { app } = makeApp({
      userStore: makeUserStore([alice]),
      deps: {
        findChatById: async () => null,
      },
    });

    const res = await request(app)
      .get("/api/chats/99999999-9999-4999-8999-999999999999/preview?username=alice&allowMissing=1")
      .set("Cookie", await loginCookie(app));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ missing: true });
  });

  test("returns a successful missing marker for a private chat the user cannot access", async () => {
    const { app } = makeApp({
      userStore: makeUserStore([alice]),
      deps: {
        findChatById: async () => ({
          id: "99999999-9999-4999-8999-999999999999",
          type: "group",
          group_visibility: "private",
        }),
        isMember: async () => false,
      },
    });

    const res = await request(app)
      .get("/api/chats/99999999-9999-4999-8999-999999999999/preview?username=alice&allowMissing=true")
      .set("Cookie", await loginCookie(app));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ missing: true });
  });
});

describe("GET /api/channels/:username/messages", () => {
  test("awaits getMessages when it returns a Promise (Postgres mode)", async () => {
    const { app } = makeApp({
      deps: {
        findChatByGroupUsername: async (username) =>
          username === "news"
            ? {
                id: "12121212-1212-4212-8212-121212121212",
                type: "channel",
                group_username: "news",
                is_public: 1,
              }
            : null,
        getMessages: async () => ({
          messages: [
            {
              id: "msg-1",
              body: "Breaking news",
              created_at: "2026-09-22T10:00:00.000Z",
              client_request_id: null,
            },
          ],
          hasMore: false,
        }),
      },
    });

    const res = await request(app).get("/api/channels/news/messages");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      channelUsername: "news",
      messages: [
        {
          id: "msg-1",
          body: "Breaking news",
          createdAt: "2026-09-22T10:00:00.000Z",
          clientRequestId: null,
        },
      ],
      hasMore: false,
    });
  });

  test("passes the anchor created_at so afterId pages oldest-first", async () => {
    const seen = {};
    const { app } = makeApp({
      deps: {
        findChatByGroupUsername: async (username) =>
          username === "news"
            ? {
                id: "12121212-1212-4212-8212-121212121212",
                type: "channel",
                group_username: "news",
                is_public: 1,
              }
            : null,
        findMessageById: async (id) =>
          String(id) === "50"
            ? {
                id: 50,
                chat_id: "12121212-1212-4212-8212-121212121212",
                created_at: "2026-09-22 10:00:00",
              }
            : null,
        getMessages: async (chatId, options) => {
          Object.assign(seen, options || {});
          return { messages: [], hasMore: false };
        },
      },
    });

    const res = await request(app).get("/api/channels/news/messages?afterId=50&limit=50");

    expect(res.status).toBe(200);
    // Without afterCreatedAt, getMessages silently ignores afterId and
    // returns the newest window (cursor jump → permanent gap on backlog).
    expect(seen.afterId).toBe("50");
    expect(seen.afterCreatedAt).toBe("2026-09-22 10:00:00");
  });

  test("falls back gracefully when the afterId anchor is gone", async () => {
    const seen = {};
    const { app } = makeApp({
      deps: {
        findChatByGroupUsername: async () => ({
          id: "12121212-1212-4212-8212-121212121212",
          type: "channel",
          group_username: "news",
          is_public: 1,
        }),
        findMessageById: async () => null,
        getMessages: async (chatId, options) => {
          Object.assign(seen, options || {});
          return { messages: [], hasMore: false };
        },
      },
    });

    const res = await request(app).get("/api/channels/news/messages?afterId=50&limit=50");

    expect(res.status).toBe(200);
    expect(seen.afterId).toBe("50");
    expect(seen.afterCreatedAt || null).toBeNull();
  });
});


describe("GHSA-85pv-32p3-3mh5: invite token exposure", () => {
  const OWNER_ID = "11111111-1111-4111-8111-111111111111";
  const MEMBER_ID = "22222222-2222-4222-8222-222222222222";
  const CHAT_ID = "12121212-1212-4212-8212-121212121212";
  const TOKEN = "secret-token-1";

  const users = [
    {
      id: OWNER_ID,
      username: "alice",
      password_hash: bcrypt.hashSync("secret123", 4),
      nickname: "Alice",
      avatar_url: null,
      color: "#10b981",
      status: "online",
      role: "user",
      banned: false,
    },
    {
      id: MEMBER_ID,
      username: "bob",
      password_hash: bcrypt.hashSync("secret123", 4),
      nickname: "Bob",
      avatar_url: null,
      color: "#3b82f6",
      status: "online",
      role: "user",
      banned: false,
    },
  ];

  // Private group: owner alice, member bob, member invites OFF.
  const privateGroup = {
    id: CHAT_ID,
    type: "group",
    name: "Private",
    group_username: "priv_group",
    group_visibility: "private",
    invite_token: TOKEN,
    allow_member_invites: 0,
    created_by_user_id: OWNER_ID,
  };

  const memberChats = (viewerId) => [
    {
      ...privateGroup,
      muted: 0,
      members: viewerId === OWNER_ID
        ? [{ id: OWNER_ID, username: "alice", role: "owner" }]
        : [{ id: MEMBER_ID, username: "bob", role: "member" }],
    },
  ];

  async function login(app, username) {
    const res = await request(app)
      .post("/api/login")
      .send({ username, password: "secret123" });
    return res.headers["set-cookie"];
  }

  function inviteApp() {
    return makeApp({
      userStore: makeUserStore(users),
      deps: {
        listChatsForUser: (userId) => memberChats(userId),
        listChatMembersForChats: (chatIds) =>
          new Map(
            chatIds.map((chatId) => [
              chatId,
              [
                { id: OWNER_ID, chat_id: CHAT_ID, username: "alice", role: "owner" },
                { id: MEMBER_ID, chat_id: CHAT_ID, username: "bob", role: "member" },
              ],
            ]),
          ),
        findChatById: () => privateGroup,
        listChatMembers: () => [
          { id: OWNER_ID, username: "alice", role: "owner" },
          { id: MEMBER_ID, username: "bob", role: "member" },
        ],
        isMember: () => true,
        findChatByGroupUsername: () => privateGroup,
        searchPublicGroups: () => [
          { ...privateGroup, members_count: 2, is_member: 1, is_owner: 0 },
        ],
        searchPublicChannels: () => [],
      },
    });
  }

  test("member with invites off gets no token from GET /api/chats", async () => {
    const { app } = inviteApp();
    const res = await request(app)
      .get("/api/chats?username=bob")
      .set("Cookie", await login(app, "bob"));
    expect(res.status).toBe(200);
    const chat = res.body.chats.find((c) => c.id === CHAT_ID);
    expect(chat).toBeTruthy();
    expect(chat.invite_token).toBeNull();
    expect(chat.inviteToken).toBeNull();
  });

  test("owner still gets the token from GET /api/chats", async () => {
    const { app } = inviteApp();
    const res = await request(app)
      .get("/api/chats?username=alice")
      .set("Cookie", await login(app, "alice"));
    expect(res.status).toBe(200);
    const chat = res.body.chats.find((c) => c.id === CHAT_ID);
    expect(chat.invite_token).toBe(TOKEN);
  });

  test("member with invites off gets no token from GET /api/chats/:id/preview", async () => {
    const { app } = inviteApp();
    const res = await request(app)
      .get(`/api/chats/${CHAT_ID}/preview?username=bob`)
      .set("Cookie", await login(app, "bob"));
    expect(res.status).toBe(200);
    expect(res.body.inviteToken).toBe("");
  });

  test("member with invites off gets no token from POST /api/mentions/resolve", async () => {
    const { app } = inviteApp();
    const res = await request(app)
      .post("/api/mentions/resolve")
      .set("Cookie", await login(app, "bob"))
      .send({ username: "bob", mentions: ["priv_group"] });
    expect(res.status).toBe(200);
    const mention = res.body.mentions.find((m) => m.chatId === CHAT_ID);
    expect(mention).toBeTruthy();
    expect(mention.inviteToken).toBe("");
  });

  test("member with invites off gets no token from GET /api/discover", async () => {
    const { app } = inviteApp();
    const res = await request(app)
      .get("/api/discover?username=bob&query=priv")
      .set("Cookie", await login(app, "bob"));
    expect(res.status).toBe(200);
    expect(res.body.groups[0].inviteToken).toBe("");
  });

  test("member with invites ON still gets the token", async () => {
    const { app } = makeApp({
      userStore: makeUserStore(users),
      deps: {
        findChatById: () => ({ ...privateGroup, allow_member_invites: 1 }),
        listChatMembers: () => [
          { id: OWNER_ID, username: "alice", role: "owner" },
          { id: MEMBER_ID, username: "bob", role: "member" },
        ],
        isMember: () => true,
      },
    });
    const res = await request(app)
      .get(`/api/chats/${CHAT_ID}/preview?username=bob`)
      .set("Cookie", await login(app, "bob"));
    expect(res.status).toBe(200);
    expect(res.body.inviteToken).toBe(TOKEN);
  });

  test("public chat keeps the token for every member", async () => {
    const { app } = makeApp({
      userStore: makeUserStore(users),
      deps: {
        findChatById: () => ({ ...privateGroup, group_visibility: "public" }),
        listChatMembers: () => [
          { id: OWNER_ID, username: "alice", role: "owner" },
          { id: MEMBER_ID, username: "bob", role: "member" },
        ],
        isMember: () => true,
      },
    });
    const res = await request(app)
      .get(`/api/chats/${CHAT_ID}/preview?username=bob`)
      .set("Cookie", await login(app, "bob"));
    expect(res.status).toBe(200);
    expect(res.body.inviteToken).toBe(TOKEN);
  });
});
