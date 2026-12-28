import { describe, test, expect } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import InstallGuideModal from "../../../src/components/pwa/InstallGuideModal.jsx";
import { NotificationsSettingsModal } from "../../../src/components/settings/modals/NotificationsSettingsModal.jsx";
import { Modal } from "../../../src/components/admin/AdminCommon.jsx";

describe("popup modal dialog roles", () => {
  test("InstallGuideModal exposes role=dialog", async () => {
    render(<InstallGuideModal open={true} onClose={() => {}} />);
    await expect
      .element(page.getByRole("dialog", { name: /install songbird/i }))
      .toBeInTheDocument();
  });

  test("NotificationsSettingsModal exposes role=dialog", async () => {
    render(
      <NotificationsSettingsModal
        open={true}
        onClose={() => {}}
        notificationsActive={false}
        notificationsDisabled={false}
        notificationStatusLabel=""
        onToggleNotifications={() => {}}
        messagePreviewEnabled={false}
        onToggleMessagePreview={() => {}}
      />,
    );
    await expect
      .element(page.getByRole("dialog", { name: /notifications/i }))
      .toBeInTheDocument();
  });

  test("admin Modal exposes role=dialog labelled by its title", async () => {
    render(
      <Modal title="TURN server" onClose={() => {}}>
        <p>body</p>
      </Modal>,
    );
    await expect
      .element(page.getByRole("dialog", { name: /turn server/i }))
      .toBeInTheDocument();
  });
});
