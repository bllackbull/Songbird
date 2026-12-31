import { describe, test, expect } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import NewCallModal from "../../../src/components/modals/NewCallModal.jsx";

const chats = [
  {
    id: "chat-1",
    type: "dm",
    members: [{ username: "me" }, { username: "peer", nickname: "Peer" }],
  },
];

describe("NewCallModal", () => {
  test("portals the overlay to document.body so it covers the safe-area fills", async () => {
    render(
      <div style={{ position: "relative", zIndex: 20 }}>
        <NewCallModal
          open={true}
          chats={chats}
          currentUser={{ username: "me" }}
          onClose={() => {}}
          onSubmit={() => {}}
        />
      </div>,
    );

    const dialog = page.getByRole("dialog", { name: /start voice call/i });
    await expect.element(dialog).toBeInTheDocument();

    const overlay = dialog.element().parentElement;
    expect(overlay.parentElement).toBe(document.body);
  });
});
