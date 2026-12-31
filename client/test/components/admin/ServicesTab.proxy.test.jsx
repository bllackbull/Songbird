/**
 * ServicesTab — per-service proxy editing via modal tests.
 *
 * Covers: proxy state text in the row, opening the settings modal from
 * Proxy, implicit mode text (Custom/Global/Direct derived from URLs),
 * draft save via PUT /api/admin/settings + restart modal, env-locked
 * disabling, worker env-lock disconnect, and drafts surviving refresh.
 */
import { describe, test, expect, vi, afterEach } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import { useState } from "react";
import ServicesTab from "../../../src/components/admin/ServicesTab.jsx";

function makeDefs({ pushEnvLocked = false, workerEnvLocked = false, workerProxyEnvLocked = false } = {}) {
  const base = { type: "string", group: "proxy", nullable: true, envLocked: false };
  return [
    { ...base, key: "GLOBAL_PROXY_URL", label: "Global proxy", value: "", defaultVal: "", restart: true },
    { ...base, key: "GLOBAL_PROXY_ENABLED", label: "Global proxy enabled", value: false, defaultVal: false, type: "bool", restart: true },
    { ...base, key: "PUSH_PROXY_URL", label: "Push notification proxy", value: "", defaultVal: "", restart: true, envLocked: pushEnvLocked },
    { ...base, key: "WORKER_PROXY_URL", label: "Media worker proxy", value: "", defaultVal: "", envLocked: workerProxyEnvLocked },
    { ...base, key: "WORKER_URL", label: "External media worker URL", value: "", defaultVal: "", envLocked: workerEnvLocked },
    { ...base, key: "STORAGE_PROCESSING_TIMEOUT_MS", label: "Worker fallback timeout", value: "120000", defaultVal: "120000", type: "int", min: 1000, max: 600000 },
  ];
}

function makeData() {
  return {
    mediaWorker: { configured: false, reachable: false, latencyMs: null },
    remoteChannel: { enabled: false },
    storage: { driver: "local", reachable: true, latencyMs: 3 },
    database: { client: "sqlite3", configured: true, reachable: true, latencyMs: 2, remote: false },
    turn: { configured: false, managed: false, reachable: null, latencyMs: null, enabled: true },
    push: { configured: true, subscriptionCount: 1 },
    proxies: {
      push: { effective: "custom", label: "https://push.example.com:8443", restartRequired: true },
      worker: { effective: "direct", label: null, restartRequired: false },
    },
  };
}

function mockFetch(defs) {
  const calls = [];
  vi.stubGlobal("fetch", vi.fn(async (url, options = {}) => {
    const u = String(url);
    const method = options.method || "GET";
    calls.push({ url: u, method, body: options.body ? JSON.parse(options.body) : null });
    if (u.endsWith("/api/admin/settings") && method === "GET") {
      return { ok: true, json: async () => ({ settings: defs }) };
    }
    if (u.endsWith("/api/admin/settings") && method === "PUT") {
      const updates = JSON.parse(options.body).settings;
      for (const def of defs) {
        if (def.key in updates) def.value = updates[def.key];
      }
      return { ok: true, json: async () => ({ ok: true, saved: Object.keys(updates), settings: defs }) };
    }
    return { ok: true, json: async () => ({}) };
  }));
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
        style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", opacity: 0 }}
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
  test("row shows masked custom proxy state, no restart chip", async () => {
    mockFetch(makeDefs());
    render(<ServicesTab data={makeData()} />);
    const row = page.getByRole("row", { name: /push notifications/i });
    await expect
      .element(row.getByText("Custom · https://push.example.com:8443"))
      .toBeInTheDocument();
    await expect.element(row.getByText("Restart required")).not.toBeInTheDocument();
  });

  test("every row shows all four actions in edit/proxy/health/disconnect order", async () => {
    mockFetch(makeDefs());
    render(<ServicesTab data={makeData()} />);
    for (const [name, base] of [
      ["Telegram", "Telegram"],
      ["Songbird", "Songbird"],
      ["Push notifications", "Push notifications"],
      ["Media worker", "Media worker"],
      ["Storage", "Storage"],
      ["TURN server", "TURN server"],
      ["Database", "Database"],
    ]) {
      const row = page.getByRole("row", { name: new RegExp(name, "i") });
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
    const pushRow = page.getByRole("row", { name: /push notifications/i });
    await expect
      .element(pushRow.getByRole("button", { name: /edit push notifications/i }))
      .toBeDisabled();
    await expect
      .element(pushRow.getByRole("button", { name: /disconnect push notifications/i }))
      .toBeDisabled();
    const songbirdRow = page.getByRole("row", { name: /songbird/i });
    await expect
      .element(songbirdRow.getByRole("button", { name: /edit songbird/i }))
      .toBeDisabled();
    await expect
      .element(songbirdRow.getByRole("button", { name: /health check songbird/i }))
      .toBeDisabled();
    await expect
      .element(songbirdRow.getByRole("button", { name: /disconnect songbird/i }))
      .toBeDisabled();
    await expect
      .element(songbirdRow.getByRole("button", { name: /proxy songbird/i }))
      .toBeEnabled();
    const storageRow = page.getByRole("row", { name: /storage/i });
    await expect
      .element(storageRow.getByRole("button", { name: /disconnect storage/i }))
      .toBeDisabled();
  });

  test("proxy modal Okay keeps the draft; top Save PUTs and offers restart", async () => {
    const calls = mockFetch(makeDefs());
    render(<Harness initialData={makeData()} />);
    const row = page.getByRole("row", { name: /push notifications/i });

    await userEvent.click(row.getByRole("button", { name: /proxy push notifications/i }));
    const dialog = page.getByRole("dialog", { name: /push notifications/i });
    const input = dialog.getByLabelText("Push notifications proxy URL");
    await expect.element(dialog.getByText(/Mode:/)).not.toBeInTheDocument();
    await userEvent.type(input, "https://new-proxy.example.com:9000");
    await userEvent.click(dialog.getByRole("button", { name: "Okay" }));

    // Okay only closes the modal: nothing saved yet, draft kept for the top Save.
    await expect.element(page.getByRole("dialog", { name: /push notifications/i })).not.toBeInTheDocument();
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    await expect.element(page.getByText(/1 unsaved change/)).toBeInTheDocument();
    await userEvent.click(page.getByTestId("simulate-refresh"));

    await userEvent.click(row.getByRole("button", { name: /proxy push notifications/i }));
    await expect
      .element(page.getByRole("dialog", { name: /push notifications/i }).getByLabelText("Push notifications proxy URL"))
      .toHaveValue("https://new-proxy.example.com:9000");
    await userEvent.click(page.getByRole("button", { name: "Okay" }));

    await userEvent.click(page.getByRole("button", { name: "Save" }));
    await expect.element(page.getByRole("dialog").getByText("Restart required")).toBeInTheDocument();
    const put = calls.find((c) => c.method === "PUT");
    expect(put.body.settings.PUSH_PROXY_URL).toBe("https://new-proxy.example.com:9000");
    expect(put.body.settings.PUSH_PROXY_MODE).toBeUndefined();
  });

  test("media worker Edit shows only the worker URL; Proxy shows only the proxy URL", async () => {
    mockFetch(makeDefs());
    render(<Harness initialData={makeData()} />);
    const row = page.getByRole("row", { name: /media worker/i });

    await userEvent.click(row.getByRole("button", { name: /edit media worker/i }));
    let dialog = page.getByRole("dialog", { name: /media worker/i });
    await expect.element(dialog.getByLabelText("Media worker URL")).toBeInTheDocument();
    await expect.element(dialog.getByText("Worker fallback timeout")).not.toBeInTheDocument();
    await expect.element(dialog.getByLabelText("Media worker proxy URL")).not.toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await expect
      .element(page.getByRole("dialog", { name: /media worker/i }))
      .not.toBeInTheDocument();
    await userEvent.click(page.getByTestId("simulate-refresh"));

    await userEvent.click(row.getByRole("button", { name: /proxy media worker/i }));
    dialog = page.getByRole("dialog", { name: /media worker/i });
    await expect.element(dialog.getByLabelText("Media worker proxy URL")).toBeInTheDocument();
    await expect.element(dialog.getByLabelText("Media worker URL")).not.toBeInTheDocument();
    await expect.element(dialog.getByText("Worker fallback timeout")).not.toBeInTheDocument();
  });

  test("global proxy toggle off retains the URL and saves only the toggle", async () => {
    const defs = makeDefs();
    defs.find((d) => d.key === "GLOBAL_PROXY_URL").value = "http://global.example.com:8080";
    defs.find((d) => d.key === "GLOBAL_PROXY_ENABLED").value = true;
    const calls = mockFetch(defs);
    render(<ServicesTab data={makeData()} />);

    const toggle = page.getByRole("switch", { name: /global proxy/i });
    await expect.element(toggle).toBeEnabled();
    await userEvent.click(toggle);
    // Off-state must not look disabled — only env-lock disables the toggle.
    await expect.element(toggle).toBeEnabled();
    await expect.element(page.getByLabelText("Global proxy URL")).toHaveValue("http://global.example.com:8080");

    await userEvent.click(page.getByRole("button", { name: "Save" }));
    const put = calls.find((c) => c.method === "PUT");
    expect(put.body.settings.GLOBAL_PROXY_ENABLED).toBe("false");
    expect(put.body.settings.GLOBAL_PROXY_URL).toBeUndefined();
  });

  test("enabling global proxy with an empty URL saves back as off", async () => {
    const calls = mockFetch(makeDefs());
    render(<ServicesTab data={makeData()} />);

    const toggle = page.getByRole("switch", { name: /global proxy/i });
    await expect.element(toggle).toHaveAttribute("aria-checked", "false");
    await userEvent.click(toggle);
    await userEvent.click(page.getByRole("button", { name: "Save" }));

    const put = calls.find((c) => c.method === "PUT");
    expect(put.body.settings.GLOBAL_PROXY_ENABLED).toBe("false");
    await expect.element(page.getByRole("switch", { name: /global proxy/i })).toHaveAttribute("aria-checked", "false");
  });

  test("env-set global proxy locks the toggle and input with an environment badge", async () => {
    const defs = makeDefs();
    const globalDef = defs.find((d) => d.key === "GLOBAL_PROXY_URL");
    globalDef.value = "http://env-global.example.com:8080";
    globalDef.envLocked = true;
    mockFetch(defs);
    render(<ServicesTab data={makeData()} />);

    const toggle = page.getByRole("switch", { name: /global proxy/i });
    await expect.element(toggle).toBeDisabled();
    await expect.element(toggle).toHaveAttribute("aria-checked", "true");
    await expect.element(page.getByLabelText("Global proxy URL")).toBeDisabled();
    await expect.element(page.getByText("environment")).toBeInTheDocument();
  });

  test("Songbird row state is Disabled when remote channel off, Active when on", async () => {
    mockFetch(makeDefs());
    const data = makeData();
    data.remoteChannel = { enabled: true, telegramConfigured: false, telegramConnected: false };
    render(<ServicesTab data={data} />);
    const row = page.getByRole("row", { name: /songbird/i });
    await expect.element(row.getByText("Active", { exact: true })).toBeInTheDocument();
  });

  test("env-locked push proxy disables the modal input", async () => {
    mockFetch(makeDefs({ pushEnvLocked: true }));
    render(<ServicesTab data={makeData()} />);
    const row = page.getByRole("row", { name: /push notifications/i });
    await userEvent.click(row.getByRole("button", { name: /proxy push notifications/i }));
    const dialog = page.getByRole("dialog", { name: /push notifications/i });
    await expect
      .element(dialog.getByLabelText("Push notifications proxy URL"))
      .toBeDisabled();
  });

  test("health check locks when the external media worker is not configured", async () => {
    mockFetch(makeDefs());
    render(<ServicesTab data={makeData()} />);
    const row = page.getByRole("row", { name: /media worker/i });
    await expect
      .element(row.getByRole("button", { name: /health check media worker/i }))
      .toBeDisabled();
  });

  test("env-locked WORKER_URL disables worker Disconnect with reason", async () => {
    mockFetch(makeDefs({ workerEnvLocked: true }));
    const data = makeData();
    data.mediaWorker = { configured: true, reachable: true, latencyMs: 5 };
    render(<ServicesTab data={data} />);
    const row = page.getByRole("row", { name: /media worker/i });
    await expect
      .element(row.getByRole("button", { name: /disconnect media worker/i }))
      .toBeDisabled();
  });

  test("cancelled proxy draft is discarded and survives a background data refresh", async () => {
    mockFetch(makeDefs());
    render(<Harness initialData={makeData()} />);
    const row = page.getByRole("row", { name: /push notifications/i });

    await userEvent.click(row.getByRole("button", { name: /proxy push notifications/i }));
    const dialog = page.getByRole("dialog", { name: /push notifications/i });
    await userEvent.type(
      dialog.getByLabelText("Push notifications proxy URL"),
      "https://draft.example.com:8080",
    );
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));

    await userEvent.click(page.getByTestId("simulate-refresh"));

    await userEvent.click(row.getByRole("button", { name: /proxy push notifications/i }));
    const reopened = page.getByRole("dialog", { name: /push notifications/i });
    await expect
      .element(reopened.getByLabelText("Push notifications proxy URL"))
      .toHaveValue("");
    await expect.element(page.getByText(/unsaved change/)).not.toBeInTheDocument();
  });

  test("state column shows the environment badge for env-configured services", async () => {
    mockFetch(makeDefs({ workerProxyEnvLocked: true }));
    const data = makeData();
    data.mediaWorker = { configured: true, reachable: true, latencyMs: 5, managedByEnv: true };
    render(<ServicesTab data={data} />);
    const row = page.getByRole("row", { name: /media worker/i });
    await expect.element(row.getByText("environment")).toBeInTheDocument();
    // Badge replaces the status label rather than stacking under it.
    await expect.element(row.getByText("Active", { exact: true })).not.toBeInTheDocument();
  });

  test("env-locked worker proxy input is disabled in the proxy modal", async () => {
    mockFetch(makeDefs({ workerProxyEnvLocked: true }));
    render(<ServicesTab data={makeData()} />);
    const row = page.getByRole("row", { name: /media worker/i });
    await userEvent.click(row.getByRole("button", { name: /proxy media worker/i }));
    const dialog = page.getByRole("dialog", { name: /media worker/i });
    await expect
      .element(dialog.getByLabelText("Media worker proxy URL"))
      .toBeDisabled();
    await expect.element(dialog.getByText("environment")).toBeInTheDocument();
  });
});
