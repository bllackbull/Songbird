/**
 * Telegram connection card tests for the admin ServicesTab.
 *
 * The card shows an "environment" badge and is locked when Telegram
 * credentials are set in .env.
 */
import { describe, test, expect, vi, afterEach } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import ServicesTab from "../../../src/components/admin/ServicesTab.jsx";

function makeData(remoteChannel) {
  return {
    mediaWorker: { configured: false, reachable: false, latencyMs: null },
    remoteChannel,
    storage: { driver: "local", reachable: true, latencyMs: 3 },
    database: { client: "sqlite3", configured: false },
    turn: {
      configured: false,
      managed: false,
      reachable: null,
      latencyMs: null,
    },
  };
}

function mockFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) => {
      if (String(url).endsWith("/status")) {
        return {
          ok: true,
          json: async () => ({ managedByEnv: {}, hasSession: false }),
        };
      }
      return { ok: true, json: async () => ({}) };
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ServicesTab Telegram connection card", () => {
  test("env-managed Telegram credentials show an environment badge", async () => {
    mockFetch();
    render(
      <ServicesTab
        data={makeData({
          enabled: true,
          telegramConfigured: true,
          telegramConnected: false,
          telegramManagedByEnv: true,
        })}
      />,
    );
    const card = page.getByRole("button", { name: /telegram connection/i });
    await expect.element(card).toBeInTheDocument();
    await expect.element(card).toBeDisabled();
    await expect.element(card.getByText("environment")).toBeInTheDocument();
    await expect
      .element(card.getByText("Telegram credentials are set in .env"))
      .toBeInTheDocument();
  });
});
