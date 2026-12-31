import { describe, test, expect } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import ForwardMessageModal from "../../../src/components/modals/ForwardMessageModal.jsx";

const chats = [
  {
    id: "chat-1",
    type: "dm",
    members: [{ username: "me" }, { username: "peer", nickname: "Peer" }],
  },
];

describe("ForwardMessageModal", () => {
  test("portals the overlay to document.body so it covers the safe-area fills", async () => {
    render(
      <div style={{ position: "relative", zIndex: 20 }}>
        <ForwardMessageModal
          open={true}
          chats={chats}
          savedChat={null}
          currentUser={{ id: "me-id", username: "me" }}
          sourceChatId="source"
          onClose={() => {}}
          onSubmit={() => {}}
        />
      </div>,
    );

    const dialog = page.getByRole("dialog", { name: /send to/i });
    await expect.element(dialog).toBeInTheDocument();
    expect(dialog.element().parentElement.parentElement).toBe(document.body);
  });
});
