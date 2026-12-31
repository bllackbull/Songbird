/**
 * Secret chat rows in the chats list — both members must see the row.
 */
import "../../../src/index.css";
import { describe, test, expect } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import ChatsListPanel from "../../../src/components/sidebar/list/ChatsListPanel.jsx";

function makeSecretChat(
  id,
  myUsername,
  otherUsername,
  otherNickname,
  secretState,
) {
  return {
    id,
    type: "secret_dm",
    secret_state: secretState,
    members: [
      {
        id: "me-1",
        username: myUsername,
        nickname: "Me",
        color: "#10b981",
        status: "offline",
        role: "member",
        user_role: "user",
        user_verified: 0,
      },
      {
        id: "other-1",
        username: otherUsername,
        nickname: otherNickname,
        avatar_url: null,
        color: "#3b82f6",
        status: "offline",
        role: "member",
        user_role: "user",
        user_verified: 0,
      },
    ],
    last_message: null,
    last_message_files: [],
    last_time: null,
    unread_count: 0,
    _muted: false,
  };
}

const BASE_PROPS = {
  loadingChats: false,
  user: { id: "me-1", username: "alice", nickname: "Alice", color: "#10b981" },
  editMode: false,
  activeChatId: null,
  selectedChats: [],
  formatChatTimestamp: () => "",
  requestDeleteChats: () => {},
  toggleSelectChat: () => {},
  setActiveChatId: () => {},
  setActivePeer: () => {},
  setMobileTab: () => {},
  setUnreadInChat: () => {},
  lastMessageIdRef: { current: null },
  chatsSearchQuery: "",
  chatsSearchFocused: false,
  discoverLoading: false,
  discoverUsers: [],
  discoverGroups: [],
  discoverChannels: [],
  discoverSaved: false,
  isSavedChatActive: false,
};

describe("ChatsListPanel — secret chat rows", () => {
  test("initiator sees a locked row while the secret chat is pending", async () => {
    const chats = [makeSecretChat("sc-1", "alice", "bob", "Bob", "pending")];
    render(<ChatsListPanel {...BASE_PROPS} visibleChats={chats} />);
    await expect.element(page.getByText("Bob")).toBeInTheDocument();
    const lock = page.getByRole("img", { name: "Secret chat" });
    await expect.element(lock).toBeInTheDocument();
  });

  test("recipient sees the same locked row while the secret chat is pending", async () => {
    // Same row data, viewed by the other member.
    const chats = [makeSecretChat("sc-1", "bob", "alice", "Alice", "pending")];
    render(
      <ChatsListPanel
        {...BASE_PROPS}
        user={{
          id: "other-1",
          username: "bob",
          nickname: "Bob",
          color: "#3b82f6",
        }}
        visibleChats={chats}
      />,
    );
    await expect.element(page.getByText("Alice")).toBeInTheDocument();
    const lock = page.getByRole("img", { name: "Secret chat" });
    await expect.element(lock).toBeInTheDocument();
  });

  test("active secret chats keep the lock icon", async () => {
    const chats = [makeSecretChat("sc-2", "alice", "bob", "Bob", "active")];
    render(<ChatsListPanel {...BASE_PROPS} visibleChats={chats} />);
    const lock = page.getByRole("img", { name: "Secret chat" });
    await expect.element(lock).toBeInTheDocument();
  });
});
