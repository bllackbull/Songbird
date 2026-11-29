import { describe, test, expect, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import SettingsTab from "../../../src/components/admin/SettingsTab.jsx";

const boolDef = (key, label, value) => ({
  key,
  label,
  description: "Test description.",
  type: "bool",
  value,
  defaultVal: "true",
  group: "calls",
  envLocked: false,
  nullable: false,
});

describe("SettingsTab — screen sharing sub-option", () => {
  test("renders under Calls and is disabled when calls are off", async () => {
    const settings = [
      boolDef("CALL", "Calls", "false"),
      boolDef("CALL_SCREEN_SHARE", "Screen sharing", "true"),
    ];
    render(
      <SettingsTab
        cachedData={{ settings }}
        isLoading={false}
        hasData={true}
        onMutated={vi.fn()}
      />,
    );

    const label = page.getByText("Screen sharing");
    await expect.element(label).toBeInTheDocument();
    const row = label.element().closest(".settings-row");
    expect(row?.className).toContain("border-t");
    const toggle = row?.querySelector('[role="switch"]');
    expect(toggle?.hasAttribute("disabled")).toBe(true);
  });
});
