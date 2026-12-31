/**
 * TURN server row tests for the admin ServicesTab.
 *
 * Edit opens the setup modal (even when unconfigured), and the row shows
 * an "environment" badge when TURN values are set in .env.
 */
import { describe, test, expect, vi, afterEach } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import ServicesTab from "../../../src/components/admin/ServicesTab.jsx";

function makeData(turn) {
  return {
    mediaWorker: { configured: false, reachable: false, latencyMs: null },
    remoteChannel: { enabled: false },
    storage: { driver: "local", reachable: true, latencyMs: 3 },
    database: { client: "sqlite3", configured: false },
    turn,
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
          json: async () => ({
            mode: "stun-only",
            stunUrl: "",
            turnUrl: "",
            username: "",
            tokenId: "",
            hasCredential: false,
            hasApiToken: false,
            managedByEnv: {},
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ServicesTab TURN server row", () => {
  test("unconfigured row Edit opens the setup modal", async () => {
    mockFetch();
    render(
      <ServicesTab
        data={makeData({
          configured: false,
          managed: false,
          reachable: null,
          latencyMs: null,
        })}
      />,
    );
    const row = page.getByRole("row", { name: /TURN server/i });
    await expect.element(row.getByText("TURN server")).toBeInTheDocument();
    const edit = row.getByRole("button", { name: /edit turn server/i });
    await expect.element(edit).not.toBeDisabled();
    await expect
      .element(row.getByText("STUN only — no TURN relay configured."))
      .toBeInTheDocument();
    await expect
      .element(row.getByText("Not configured", { exact: true }))
      .toBeInTheDocument();

    await userEvent.click(edit);
    const dialog = page.getByRole("dialog");
    await expect
      .element(dialog.getByRole("button", { name: "Save" }))
      .toBeInTheDocument();
  });

  test("env-set STUN URL without a relay still shows Not configured", async () => {
    mockFetch();
    render(
      <ServicesTab
        data={makeData({
          configured: false,
          managed: false,
          reachable: null,
          latencyMs: null,
          managedByEnv: { stunUrl: true },
        })}
      />,
    );
    const row = page.getByRole("row", { name: /TURN server/i });
    await expect
      .element(row.getByText("Not configured", { exact: true }))
      .toBeInTheDocument();
    await expect
      .element(row.getByText("STUN only — no TURN relay configured."))
      .toBeInTheDocument();
  });

  test("env-managed TURN config shows an environment badge", async () => {
    mockFetch();
    render(
      <ServicesTab
        data={makeData({
          configured: true,
          managed: false,
          reachable: true,
          latencyMs: 8,
          mode: "self-hosted",
          managedByEnv: { turnUrl: true },
        })}
      />,
    );
    const row = page.getByRole("row", { name: /TURN server/i });
    await expect.element(row.getByText("environment")).toBeInTheDocument();
    await expect
      .element(row.getByText("TURN settings are set in .env"))
      .toBeInTheDocument();
  });

  test("configured and reachable renders an enabled TURN row with latency", async () => {
    render(
      <ServicesTab
        data={makeData({
          configured: true,
          managed: false,
          reachable: true,
          latencyMs: 18,
        })}
      />,
    );
    const row = page.getByRole("row", { name: /TURN server/i });
    await expect.element(row.getByText("TURN server")).toBeInTheDocument();
    await expect
      .element(row.getByRole("button", { name: /edit turn server/i }))
      .not.toBeDisabled();
    await expect
      .element(row.getByText("TURN relay"))
      .toBeInTheDocument();
    await expect.element(row.getByText("18ms")).toBeInTheDocument();
    await expect.element(row.getByText("TURN relay · 18ms")).not.toBeInTheDocument();
    await expect
      .element(row.getByText("Active", { exact: true }))
      .toBeInTheDocument();
  });

  test("configured but unreachable renders Unreachable status", async () => {
    render(
      <ServicesTab
        data={makeData({
          configured: true,
          managed: true,
          reachable: false,
          latencyMs: null,
        })}
      />,
    );
    const row = page.getByRole("row", { name: /TURN server/i });
    await expect.element(row.getByText("TURN server")).toBeInTheDocument();
    await expect
      .element(row.getByRole("button", { name: /edit turn server/i }))
      .not.toBeDisabled();
    await expect
      .element(row.getByText("Configured but unreachable."))
      .toBeInTheDocument();
    await expect
      .element(row.getByText("Unreachable", { exact: true }))
      .toBeInTheDocument();
  });

  test("disabled TURN row is locked and labelled Disabled", async () => {
    mockFetch();
    render(
      <ServicesTab
        data={makeData({
          enabled: false,
          configured: true,
          managed: false,
          reachable: true,
          latencyMs: 8,
        })}
      />,
    );
    const row = page.getByRole("row", { name: /TURN server/i });
    await expect
      .element(row.getByRole("button", { name: /edit turn server/i }))
      .toBeDisabled();
    await expect
      .element(row.getByText("Disabled", { exact: true }))
      .toBeInTheDocument();
    await expect
      .element(row.getByText("TURN is disabled in settings."))
      .toBeInTheDocument();
  });
});
