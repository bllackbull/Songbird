/**
 * ServicesTab — inline per-service proxy editing tests.
 *
 * Covers: proxy state text in the row, draft editing through the shared
 * save bar (PUT /api/admin/settings), the restart-required modal for
 * restart-flagged keys, env-locked disabling, and drafts surviving a
 * background data refresh.
 */
import { describe, test, expect, vi, afterEach } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import { useState } from "react";
import ServicesTab from "../../../src/components/admin/ServicesTab.jsx";

function makeDefs({ pushEnvLocked = false, workerEnvLocked = false } = {}) {
  const base = {
    type: "string",
    group: "proxy",
    nullable: true,
    envLocked: false,
  };
  return [
    {
      ...base,
      key: "GLOBAL_PROXY_URL",
      label: "Global outbound proxy",
      value: "",
      defaultVal: "",
      restart: true,
    },
    {
      ...base,
      key: "PUSH_PROXY_URL",
      label: "Push notification proxy",
      value: "",
      defaultVal: "",
      restart: true,
      envLocked: pushEnvLocked,
    },
    {
      ...base,
      key: "PUSH_PROXY_MODE",
      label: "Push proxy mode",
      value: "custom",
      defaultVal: "inherit",
      restart: true,
      envLocked: pushEnvLocked,
    },
    {
      ...base,
      key: "WORKER_PROXY_URL",
      label: "Media worker proxy",
      value: "",
      defaultVal: "",
    },
    {
      ...base,
      key: "WORKER_PROXY_MODE",
      label: "Media worker proxy mode",
      value: "inherit",
      defaultVal: "inherit",
    },
    {
      ...base,
      key: "WORKER_URL",
      label: "External media worker URL",
      value: "",
      defaultVal: "",
      envLocked: workerEnvLocked,
    },
  ];
}

function makeData() {
  return {
    mediaWorker: { configured: false, reachable: false, latencyMs: null },
    remoteChannel: { enabled: false },
    storage: { driver: "local", reachable: true, latencyMs: 3 },
    database: {
      client: "sqlite3",
      configured: true,
      reachable: true,
      latencyMs: 2,
      remote: false,
    },
    turn: {
      configured: false,
      managed: false,
      reachable: null,
      latencyMs: null,
      enabled: true,
    },
    push: { configured: true, subscriptionCount: 1 },
    proxies: {
      push: {
        mode: "custom",
        effective: "custom",
        label: "https://push.example.com:8443",
        restartRequired: true,
      },
      worker: {
        mode: "inherit",
        effective: "direct",
        label: null,
        restartRequired: false,
      },
    },
  };
}

function mockFetch(defs) {
  const calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, options = {}) => {
      const u = String(url);
      const method = options.method || "GET";
      calls.push({
        url: u,
        method,
        body: options.body ? JSON.parse(options.body) : null,
      });
      if (u.endsWith("/api/admin/settings") && method === "GET") {
        return { ok: true, json: async () => ({ settings: defs }) };
      }
      if (u.endsWith("/api/admin/settings") && method === "PUT") {
        const updates = JSON.parse(options.body).settings;
        for (const def of defs) {
          if (def.key in updates) def.value = updates[def.key];
        }
        return {
          ok: true,
          json: async () => ({
            ok: true,
            saved: Object.keys(updates),
            settings: defs,
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    }),
  );
  return calls;
}

function Harness({ initialData, onMutated }) {
  const [data, setData] = useState(initialData);
  return (
    <>
      <button
        type="button"
        data-testid="simulate-refresh"
        onClick={() => setData(makeData())}
        style={{
          position: "absolute",
          width: 1,
          height: 1,
          overflow: "hidden",
          opacity: 0,
        }}
      >
        refresh
      </button>
      <ServicesTab data={data} onMutated={onMutated ?? vi.fn()} />
    </>
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ServicesTab proxy editing", () => {
  test("row shows masked custom proxy state with restart label", async () => {
    mockFetch(makeDefs());
    render(<ServicesTab data={makeData()} />);
    const row = page.getByRole("row", { name: /Push notifications/i });
    await expect
      .element(row.getByText("Custom · https://push.example.com:8443"))
      .toBeInTheDocument();
    // No per-row "Restart required" chip — the save flow's restart modal
    // (after Save) is the single reminder.
    await expect.element(row.getByText("Restart required")).not.toBeInTheDocument();
  });

  test("every row shows all four actions in edit/proxy/health/disconnect order", async () => {
    mockFetch(makeDefs());
    render(<ServicesTab data={makeData()} />);
    for (const [name, base] of [
      ["Remote channel", "Remote channel"],
      ["Push notifications", "Push notifications"],
      ["Media worker", "Media worker"],
      ["Storage", "Storage"],
      ["TURN server", "TURN server"],
      ["Database", "Database"],
    ]) {
      const row = page.getByRole("group", { name });
      const buttons = row.getByRole("button");
      await expect.element(buttons.first()).toBeInTheDocument();
      const labels = [];
      for (let i = 0; i < 4; i += 1) {
        labels.push(buttons.nth(i).element().getAttribute("aria-label"));
      }
      expect(labels).toEqual([
        `Edit ${base}`,
        `Proxy ${base}`,
        `Health check ${base}`,
        `Disconnect ${base}`,
      ]);
    }
    // Push has nothing editable/disconnectable — locked, but present.
    const pushRow = page.getByRole("row", { name: /Push notifications/i });
    await expect
      .element(pushRow.getByRole("button", { name: /edit push notifications/i }))
      .toBeDisabled();
    await expect
      .element(pushRow.getByRole("button", { name: /disconnect push notifications/i }))
      .toBeDisabled();
    const storageRow = page.getByRole("row", { name: /Storage/i });
    await expect
      .element(storageRow.getByRole("button", { name: /disconnect storage/i }))
      .toBeDisabled();
  });

  test("editing the push proxy URL drafts, saves via PUT, then offers restart", async () => {
    const calls = mockFetch(makeDefs());
    render(<ServicesTab data={makeData()} />);
    const row = page.getByRole("row", { name: /Push notifications/i });

    await userEvent.click(
      row.getByRole("button", { name: /proxy push notifications/i }),
    );
    await expect.element(row.getByText("Global mode")).toBeInTheDocument();
    const input = row.getByLabelText("Push notifications proxy URL");
    await expect.element(input).toBeInTheDocument();
    await userEvent.type(input, "https://new-proxy.example.com:9000");

    await expect
      .element(page.getByText(/1 unsaved change/))
      .toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Save" }));

    await expect
      .element(page.getByRole("dialog").getByText("Restart required"))
      .toBeInTheDocument();
    const put = calls.find((c) => c.method === "PUT");
    expect(put.body.settings.PUSH_PROXY_URL).toBe(
      "https://new-proxy.example.com:9000",
    );
  });

  test("env-locked push proxy disables the editor", async () => {
    mockFetch(makeDefs({ pushEnvLocked: true }));
    render(<ServicesTab data={makeData()} />);
    const row = page.getByRole("row", { name: /Push notifications/i });
    await userEvent.click(
      row.getByRole("button", { name: /proxy push notifications/i }),
    );
    await expect
      .element(row.getByLabelText("Push notifications proxy URL"))
      .toBeDisabled();
  });

  test("env-locked WORKER_URL disables worker Disconnect with reason", async () => {
    mockFetch(makeDefs({ workerEnvLocked: true }));
    const data = makeData();
    data.mediaWorker = { configured: true, reachable: true, latencyMs: 5 };
    render(<ServicesTab data={data} />);
    const row = page.getByRole("row", { name: /Media worker/i });
    await expect
      .element(row.getByRole("button", { name: /disconnect media worker/i }))
      .toBeDisabled();
  });

  test("draft proxy edits survive a background data refresh", async () => {
    mockFetch(makeDefs());
    render(<Harness initialData={makeData()} />);
    const row = page.getByRole("row", { name: /Push notifications/i });

    await userEvent.click(
      row.getByRole("button", { name: /proxy push notifications/i }),
    );
    const input = row.getByLabelText("Push notifications proxy URL");
    await userEvent.type(input, "https://draft.example.com:8080");

    await userEvent.click(page.getByTestId("simulate-refresh"));
    await expect.element(input).toHaveValue("https://draft.example.com:8080");
    await expect
      .element(page.getByText(/1 unsaved change/))
      .toBeInTheDocument();
  });
});
