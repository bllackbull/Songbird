import { describe, test, expect, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { useAppContextMenu } from "../../../src/components/context-menu/useAppContextMenu.js";
import AppContextMenu from "../../../src/components/context-menu/AppContextMenu.jsx";
import DeleteMessageScopeModal from "../../../src/components/modals/DeleteMessageScopeModal.jsx";

function ContextMenuHarness({ onDeleteMessage }) {
  const { contextMenu, closeContextMenu, openContextMenu } = useAppContextMenu({
    activeChatId: "chat-1",
    chats: [],
    currentUsername: "alice",
    canReplyToMessage: true,
    canEditMessage: () => false,
    canDeleteMessageForEveryone: () => false,
    onReplyToMessage: vi.fn(),
    onDeleteMessage,
    onForwardMessage: vi.fn(),
    onDeleteChats: vi.fn(),
    isSecretChat: true,
  });
  const message = { id: "msg-1", body: "hello", username: "bob" };
  return (
    <>
      <button
        type="button"
        onClick={(event) =>
          openContextMenu({
            kind: "message",
            data: { message },
            targetEl: event.currentTarget,
            event,
          })
        }
      >
        Open menu
      </button>
      <AppContextMenu menu={contextMenu} onClose={closeContextMenu} />
    </>
  );
}

describe("Secret chat message delete", () => {
  test("context menu shows Delete in a secret chat and asks for everyone scope", async () => {
    const onDeleteMessage = vi.fn();
    render(<ContextMenuHarness onDeleteMessage={onDeleteMessage} />);

    await page.getByRole("button", { name: "Open menu" }).click();
    const deleteItem = page.getByRole("menuitem", { name: "Delete" });
    await expect.element(deleteItem).toBeVisible();
    await deleteItem.click();
    expect(onDeleteMessage).toHaveBeenCalledWith(expect.anything(), {
      allowDeleteForEveryone: true,
    });
  });

  test("forced delete-for-everyone modal shows the toggle locked on and confirms true", async () => {
    const onConfirm = vi.fn();
    render(
      <DeleteMessageScopeModal
        open={true}
        allowDeleteForEveryone={true}
        forceDeleteForEveryone={true}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    );

    const toggle = page.getByRole("switch", { name: /delete for everyone/i });
    await expect.element(toggle).toBeVisible();
    await expect.element(toggle).toBeDisabled();
    await expect.element(toggle).toHaveAttribute("aria-checked", "true");
    await page.getByRole("button", { name: /^delete$/i }).click();
    expect(onConfirm).toHaveBeenCalledWith(true);
  });
});
