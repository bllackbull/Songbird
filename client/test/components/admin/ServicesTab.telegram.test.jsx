/**
 * Remote channel row tests for the admin ServicesTab.
 *
 * The row shows an "environment" badge and locks Edit/Disconnect when
 * Telegram credentials are set in .env.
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
    push: { configured: false, subscriptionCount: null },
    proxies: {},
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

describe("ServicesTab Telegram row", () => {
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
    const row = page.getByRole("row", { name: /telegram/i });
    await expect.element(row.getByText("Telegram", { exact: true })).toBeInTheDocument();
    await expect
      .element(row.getByRole("button", { name: /edit telegram/i }))
      .toBeDisabled();
    await expect
      .element(row.getByRole("button", { name: /disconnect telegram/i }))
      .toBeDisabled();
    await expect.element(row.getByText("environment")).toBeInTheDocument();
    await expect
      .element(row.getByText("Telegram credentials are set in .env"))
      .toBeInTheDocument();
  });

  test("unlinked Telegram locks Disconnect", async () => {
    mockFetch();
    render(
      <ServicesTab
        data={makeData({
          enabled: true,
          telegramConfigured: false,
          telegramConnected: false,
          telegramManagedByEnv: false,
        })}
      />,
    );
    const row = page.getByRole("row", { name: /telegram/i });
    await expect
      .element(row.getByRole("button", { name: /disconnect telegram/i }))
      .toBeDisabled();
    await expect
      .element(row.getByRole("button", { name: /edit telegram/i }))
      .not.toBeDisabled();
    await expect
      .element(row.getByRole("button", { name: /health check telegram/i }))
      .toBeDisabled();
  });
});
