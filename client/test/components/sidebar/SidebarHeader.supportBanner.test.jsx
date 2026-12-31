import { describe, test, expect, vi, beforeEach } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import SidebarHeader from "../../../src/components/sidebar/header/SidebarHeader.jsx";

const BASE_PROPS = {
  mobileTab: "chats",
  editMode: false,
  isConnected: true,
  isUpdating: false,
  hasChats: true,
  selectedChatsCount: 0,
  onExitEdit: vi.fn(),
  onEnterEdit: vi.fn(),
  onDeleteChats: vi.fn(),
  onNewChat: vi.fn(),
  onNewGroup: vi.fn(),
  onNewChannel: vi.fn(),
  chatsSearchQuery: "",
  chatsSearchFocused: false,
  onChatsSearchChange: vi.fn(),
  onChatsSearchFocus: vi.fn(),
  onChatsSearchBlur: vi.fn(),
  onCloseSearch: vi.fn(),
};

const KEY = "songbird-support-dismissed-at";
const FOUR_DAYS_MS = 4 * 24 * 60 * 60 * 1000;

beforeEach(() => {
  window.localStorage.removeItem(KEY);
});

// Existing user whose 4-day snooze has expired, so the bar may show.
function seedExpiredSnooze() {
  window.localStorage.setItem(KEY, String(Date.now() - FOUR_DAYS_MS - 1000));
}

describe("SidebarHeader support banner", () => {
  test("renders and clicking it opens About and snoozes it", async () => {
    seedExpiredSnooze();
    const onOpenAbout = vi.fn();
    render(<SidebarHeader {...BASE_PROPS} onOpenAbout={onOpenAbout} />);

    const bar = page.getByRole("button", { name: /Support the project/i });
    await expect.element(bar).toBeVisible();

    await userEvent.click(bar);
    expect(onOpenAbout).toHaveBeenCalledTimes(1);
    await expect.element(bar).not.toBeInTheDocument();
    expect(Number(window.localStorage.getItem(KEY))).toBeGreaterThan(0);
  });

  test("dismiss hides and snoozes without opening About", async () => {
    seedExpiredSnooze();
    const onOpenAbout = vi.fn();
    render(<SidebarHeader {...BASE_PROPS} onOpenAbout={onOpenAbout} />);

    const barText = page.getByText("Support the project");
    await expect.element(barText).toBeVisible();

    await userEvent.click(
      page.getByRole("button", { name: "Dismiss support banner" }),
    );

    expect(onOpenAbout).not.toHaveBeenCalled();
    await expect.element(barText).not.toBeInTheDocument();
    expect(Number(window.localStorage.getItem(KEY))).toBeGreaterThan(0);
  });

  test("hidden when dismissed within the last 4 days", async () => {
    window.localStorage.setItem(KEY, String(Date.now() - 60 * 60 * 1000));
    render(<SidebarHeader {...BASE_PROPS} onOpenAbout={vi.fn()} />);

    await expect
      .element(page.getByText("Support the project"))
      .not.toBeInTheDocument();
  });

  test("reappears after 4 days", async () => {
    window.localStorage.setItem(KEY, String(Date.now() - FOUR_DAYS_MS - 1000));
    render(<SidebarHeader {...BASE_PROPS} onOpenAbout={vi.fn()} />);

    await expect.element(page.getByText("Support the project")).toBeVisible();
  });

  test("hidden while the permissions prompt is showing", async () => {
    seedExpiredSnooze();
    render(
      <SidebarHeader
        {...BASE_PROPS}
        onOpenAbout={vi.fn()}
        permissionsPrompt={{
          show: true,
          mode: "notification",
          notification: { show: true, status: "default", onRequest: vi.fn() },
          microphone: { show: false, status: "granted", onRequest: vi.fn() },
          onDismiss: vi.fn(),
        }}
      />,
    );

    await expect
      .element(page.getByText("Support the project"))
      .not.toBeInTheDocument();
    await expect.element(page.getByText("Enable notifications")).toBeVisible();
  });

  test("hidden while the insecure connection banner is showing", async () => {
    seedExpiredSnooze();
    render(
      <SidebarHeader
        {...BASE_PROPS}
        onOpenAbout={vi.fn()}
        insecureConnection={true}
        isLocalhost={false}
      />,
    );

    await expect.element(page.getByText("Connection is not secure")).toBeVisible();
    await expect.element(page.getByText("Support the project")).not.toBeInTheDocument();

    await userEvent.click(page.getByRole("button", { name: "Dismiss", exact: true }));

    await expect.element(page.getByText("Connection is not secure")).not.toBeInTheDocument();
    await expect.element(page.getByText("Support the project")).toBeVisible();
  });

  test("hidden on first ever visit and seeds the 4-day snooze", async () => {
    const before = Date.now();
    render(<SidebarHeader {...BASE_PROPS} onOpenAbout={vi.fn()} />);

    await expect
      .element(page.getByText("Support the project"))
      .not.toBeInTheDocument();
    const seededAt = Number(window.localStorage.getItem(KEY));
    expect(seededAt).toBeGreaterThanOrEqual(before);
    expect(seededAt).toBeLessThanOrEqual(Date.now());
  });

  test("does not render on calls tab", async () => {
    render(
      <SidebarHeader {...BASE_PROPS} mobileTab="calls" onOpenAbout={vi.fn()} />,
    );

    await expect
      .element(page.getByText("Support the project"))
      .not.toBeInTheDocument();
  });
});
