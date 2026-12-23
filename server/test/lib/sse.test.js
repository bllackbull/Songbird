import { describe, test, expect, vi } from "vitest";
import { createSseHub } from "../../lib/sse.js";
import { generateUuid } from "../../lib/uuidUtils.js";

function makeHub(members = []) {
  return createSseHub({ listChatMembers: () => members });
}

describe("sse hub secret_chat_state events", () => {
  test("delivers secret_chat_state to chat members and chat listeners", () => {
    const chatId = generateUuid();
    const hub = makeHub([{ username: "alice" }, { username: "bob" }]);
    const writes = [];
    hub.addSseClient("alice", { write: (msg) => writes.push(msg) });
    const listener = vi.fn();
    hub.onChatEvent(listener);

    const payload = { type: "secret_chat_state", chatId, state: "active" };
    hub.emitChatEvent(chatId, payload);

    expect(writes).toContain(`data: ${JSON.stringify(payload)}\n\n`);
    expect(listener).toHaveBeenCalledWith(chatId, payload);
  });

  test("drops secret_chat_state with a malformed chatId", () => {
    const hub = makeHub([{ username: "alice" }]);
    const write = vi.fn();
    hub.addSseClient("alice", { write });

    hub.emitSseEvent("alice", {
      type: "secret_chat_state",
      chatId: "not-a-uuid",
      state: "active",
    });

    expect(write).not.toHaveBeenCalled();
  });
});
