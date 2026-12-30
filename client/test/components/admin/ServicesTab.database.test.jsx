/**
 * Database row tests for the admin ServicesTab.
 *
 * The Database row pings PostgreSQL when one is configured; the proxy
 * action stays disabled for SQLite/local databases.
 */
import { describe, test, expect, vi, afterEach } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import ServicesTab from "../../../src/components/admin/ServicesTab.jsx";

function makeData(database) {
  return {
    mediaWorker: { configured: false, reachable: false, latencyMs: null },
    remoteChannel: { enabled: false },
    storage: { driver: "local", reachable: true, latencyMs: 3 },
    database,
    turn: { configured: false, managed: false, reachable: null, latencyMs: null, enabled: true },
    push: { configured: false, subscriptionCount: null },
    proxies: {},
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ServicesTab database row", () => {
  test("health check result shows in Health column, State stays Active", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url) => {
      if (String(url).includes("/api/admin/settings")) {
        return { ok: true, json: async () => ({ settings: [] }) };
      }
      return {
        ok: true,
        json: async () => ({
          mediaWorker: {},
          remoteChannel: {},
          storage: {},
          database: { client: "sqlite3", configured: true, reachable: true, latencyMs: 7 },
          turn: {},
          push: {},
          proxies: {},
        }),
      };
    }));
    render(
      <ServicesTab
        data={makeData({ client: "sqlite3", configured: true, reachable: true, latencyMs: 2 })}
      />,
    );
    const row = page.getByRole("row", { name: /database/i });
    await expect.element(row.getByText("2ms")).toBeInTheDocument();
    await userEvent.click(row.getByRole("button", { name: /health check database/i }));
    // Result lands in Health as "OK" (never "Active" — that's State vocabulary);
    // State keeps the inherent Active.
    await expect.element(row.getByText("OK", { exact: true })).toBeInTheDocument();
    await expect.element(row.getByText("Active", { exact: true })).toBeInTheDocument();
    await expect.element(row.getByText("2ms")).not.toBeInTheDocument();
  });
  test("sqlite mode renders an active Database row with latency", async () => {
    render(
      <ServicesTab
        data={makeData({
          client: "sqlite3",
          configured: true,
          reachable: true,
          latencyMs: 2,
        })}
      />,
    );
    const row = page.getByRole("row", { name: /Database/i });
    await expect.element(row.getByText("Database")).toBeInTheDocument();
    await expect
      .element(row.getByRole("button", { name: /health check database/i }))
      .toBeEnabled();
    await expect
      .element(row.getByText("SQLite · local"))
      .toBeInTheDocument();
    await expect.element(row.getByText("2ms")).toBeInTheDocument();
    await expect.element(row.getByText("SQLite · local · 2ms")).not.toBeInTheDocument();
    await expect
      .element(row.getByText("Active", { exact: true }))
      .toBeInTheDocument();
    await expect
      .element(row.getByRole("button", { name: /proxy database/i }))
      .toBeDisabled();
    // All four actions render on every row; inapplicable ones are locked.
    await expect
      .element(row.getByRole("button", { name: /edit database/i }))
      .toBeDisabled();
    await expect
      .element(row.getByRole("button", { name: /disconnect database/i }))
      .toBeDisabled();
  });

  test("unreachable sqlite reports Unreachable", async () => {
    render(
      <ServicesTab
        data={makeData({
          client: "sqlite3",
          configured: true,
          reachable: false,
          latencyMs: 5,
        })}
      />,
    );
    const row = page.getByRole("row", { name: /Database/i });
    await expect
      .element(row.getByText("SQLite unreachable."))
      .toBeInTheDocument();
    await expect
      .element(row.getByText("Unreachable", { exact: true }))
      .toBeInTheDocument();
  });

  test("postgres mode renders an enabled Database row with latency", async () => {
    render(
      <ServicesTab
        data={makeData({
          client: "postgres",
          configured: true,
          reachable: true,
          latencyMs: 12,
          remote: true,
        })}
      />,
    );
    const row = page.getByRole("row", { name: /Database/i });
    await expect
      .element(row.getByRole("button", { name: /health check database/i }))
      .toBeEnabled();
    await expect
      .element(row.getByRole("button", { name: /proxy database/i }))
      .toBeEnabled();
    await expect
      .element(row.getByText("PostgreSQL"))
      .toBeInTheDocument();
    await expect.element(row.getByText("12ms")).toBeInTheDocument();
    await expect.element(row.getByText("PostgreSQL · 12ms")).not.toBeInTheDocument();
  });

  test("unconfigured database locks the health check", async () => {
    render(
      <ServicesTab data={makeData({ client: "sqlite3", configured: false, reachable: null, latencyMs: null })} />,
    );
    const row = page.getByRole("row", { name: /database/i });
    await expect
      .element(row.getByRole("button", { name: /health check database/i }))
      .toBeDisabled();
    await expect.element(row.getByText("Disabled", { exact: true })).toBeInTheDocument();
  });

  test("unreachable postgres reports Unreachable", async () => {
    render(
      <ServicesTab
        data={makeData({
          client: "postgres",
          configured: true,
          reachable: false,
          latencyMs: 3001,
        })}
      />,
    );
    const row = page.getByRole("row", { name: /Database/i });
    await expect
      .element(row.getByText("PostgreSQL configured but unreachable."))
      .toBeInTheDocument();
    await expect
      .element(row.getByText("Unreachable", { exact: true }))
      .toBeInTheDocument();
  });
});
