import {
  describe,
  test,
  expect,
  vi,
  beforeEach,
  afterEach,
  beforeAll,
  afterAll,
} from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import { CallScreen } from "../../../src/components/call/CallScreen.jsx";

function makeProps(overrides = {}) {
  return {
    callState: "ringing",
    callType: "voice",
    callPeer: { username: "alice", nickname: "Alice" },
    callDuration: 65,
    isMuted: false,
    isCameraOff: false,
    isSpeakerOn: true,
    localVideoRef: { current: null },
    remoteVideoRef: { current: null },
    remoteAudioRef: { current: null },
    onAccept: vi.fn(),
    onReject: vi.fn(),
    onEnd: vi.fn(),
    onToggleMute: vi.fn(),
    onToggleCamera: vi.fn(),
    onToggleSpeaker: vi.fn(),
    ...overrides,
  };
}

function buttonLabels() {
  const buttons = document.querySelectorAll("button");
  return [...buttons].map((b) => b.getAttribute("aria-label"));
}

describe("CallScreen controls layout", () => {
  beforeEach(() => {
    // Must be a constructable function since the component uses `new Audio()`.
    // (Arrow functions cannot be constructed and crash the render.)
    vi.stubGlobal(
      "Audio",
      vi.fn(function MockAudio() {
        return {
          loop: false,
          play: () => Promise.resolve(),
          pause: () => {},
        };
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("ringing (incoming call)", () => {
    test("shows accept + reject with a wide gap and no mute/camera", async () => {
      render(<CallScreen {...makeProps()} />);
      await expect
        .element(page.getByRole("button", { name: "Accept call" }))
        .toBeInTheDocument();
      await expect
        .element(page.getByRole("button", { name: "Reject call" }))
        .toBeInTheDocument();
      await expect
        .element(page.getByRole("button", { name: "Mute" }))
        .not.toBeInTheDocument();

      // Wide gap between accept and decline
      const container = page
        .getByRole("button", { name: "Accept call" })
        .element().parentElement;
      expect(container.className).toContain("gap-24");

      // Accept comes before reject in DOM order
      expect(buttonLabels()).toEqual(["Accept call", "Reject call"]);
    });

    test("identity block is vertically centered and buttons share the connected call's bottom row", async () => {
      render(<CallScreen {...makeProps()} />);
      await expect
        .element(page.getByRole("button", { name: "Accept call" }))
        .toBeInTheDocument();

      // Identity column fills the available height and centers its content;
      // the 54px top padding shifts that center down to the midpoint
      // between the top row (54px) and the controls.
      const heading = page.getByRole("heading", { name: "Alice" }).element();
      let node = heading;
      while (node && !node.className.includes("flex-1")) node = node.parentElement;
      expect(node).not.toBeNull();
      expect(node.className).toContain("justify-center");
      expect(node.className).toContain("pt-[54px]");

      // Controls sit at pb-8 — the same bottom distance as the
      // connected End call button.
      const controls = page
        .getByRole("button", { name: "Accept call" })
        .element().parentElement.parentElement;
      expect(controls.className).toContain("pb-8");
      expect(controls.className).not.toContain("pb-48");
    });

    test("accept and reject fire their handlers", async () => {
      const props = makeProps();
      render(<CallScreen {...props} />);
      await userEvent.click(page.getByRole("button", { name: "Accept call" }));
      expect(props.onAccept).toHaveBeenCalledTimes(1);
      await userEvent.click(page.getByRole("button", { name: "Reject call" }));
      expect(props.onReject).toHaveBeenCalledTimes(1);
    });
  });

  describe("calling (outgoing call)", () => {
    test("identity block is vertically centered like ringing and End button sits on the same bottom row", async () => {
      render(<CallScreen {...makeProps({ callState: "calling" })} />);
      await expect
        .element(page.getByRole("button", { name: "End call" }))
        .toBeInTheDocument();

      const heading = page.getByRole("heading", { name: "Alice" }).element();
      let node = heading;
      while (node && !node.className.includes("flex-1")) node = node.parentElement;
      expect(node).not.toBeNull();
      expect(node.className).toContain("justify-center");
      expect(node.className).toContain("pt-[54px]");

      let controls = page.getByRole("button", { name: "End call" }).element();
      while (controls && !controls.className.includes("pb-8")) controls = controls.parentElement;
      expect(controls).not.toBeNull();
      expect(controls.className).not.toContain("pb-48");
    });
  });

  describe("connected video call", () => {
    test("all four controls sit in one row with End call to their right", async () => {
      render(
        <CallScreen
          {...makeProps({ callState: "connected", callType: "video" })}
        />,
      );
      await expect
        .element(page.getByRole("button", { name: "End call" }))
        .toBeInTheDocument();

      expect(buttonLabels()).toEqual([
        "Back to chats",
        "Turn speaker off",
        "Turn camera off",
        "Share screen",
        "Mute",
        "End call",
      ]);

      // Speaker / camera / share / mute / End call share one row, End call rightmost
      const row = page.getByRole("button", { name: "End call" }).element()
        .parentElement;
      expect(row.className).toContain("gap-6");
      expect(
        [...row.querySelectorAll("button")].map((b) =>
          b.getAttribute("aria-label"),
        ),
      ).toEqual([
        "Turn speaker off",
        "Turn camera off",
        "Share screen",
        "Mute",
        "End call",
      ]);
      const endBtn = page.getByRole("button", { name: "End call" }).element();
      expect(row.lastElementChild).toBe(endBtn);
    });

    test("speaker toggle fires its handler", async () => {
      const props = makeProps({
        callState: "connected",
        callType: "video",
      });
      render(<CallScreen {...props} />);
      await userEvent.click(
        page.getByRole("button", { name: "Turn speaker off" }),
      );
      expect(props.onToggleSpeaker).toHaveBeenCalledTimes(1);
    });
  });

  describe("connected voice call", () => {
    test("control row holds speaker, camera, mute, and End call in one row", async () => {
      const props = makeProps({
        callState: "connected",
        callType: "voice",
        isCameraOff: true,
      });
      render(<CallScreen {...props} />);
      await expect
        .element(page.getByRole("button", { name: "End call" }))
        .toBeInTheDocument();

      // Camera starts off in voice calls, but the toggle is still shown
      expect(buttonLabels()).toEqual([
        "Back to chats",
        "Turn speaker off",
        "Turn camera on",
        "Share screen",
        "Mute",
        "End call",
      ]);
      const endBtn = page.getByRole("button", { name: "End call" }).element();
      expect(
        [...endBtn.parentElement.querySelectorAll("button")].map((b) =>
          b.getAttribute("aria-label"),
        ),
      ).toEqual([
        "Turn speaker off",
        "Turn camera on",
        "Share screen",
        "Mute",
        "End call",
      ]);
    });

    test("camera toggle fires its handler in voice calls", async () => {
      const props = makeProps({
        callState: "connected",
        callType: "voice",
        isCameraOff: true,
      });
      render(<CallScreen {...props} />);
      await userEvent.click(
        page.getByRole("button", { name: "Turn camera on" }),
      );
      expect(props.onToggleCamera).toHaveBeenCalledTimes(1);
    });

    test("mobile viewport keeps the legacy two-row layout (End call centered below)", async () => {
      const original = window.matchMedia;
      window.matchMedia = (q) =>
        q.includes("max-width: 767")
          ? {
              matches: true,
              addEventListener() {},
              removeEventListener() {},
              addListener() {},
              removeListener() {},
            }
          : original(q);
      try {
        render(
          <CallScreen
            {...makeProps({ callState: "connected", callType: "video" })}
          />,
        );
        await expect
          .element(page.getByRole("button", { name: "End call" }))
          .toBeInTheDocument();

        expect(buttonLabels()).toEqual([
          "Back to chats",
          "Turn speaker off",
          "Turn camera off",
          "Share screen",
          "Mute",
          "End call",
        ]);

        // End button is alone in its flex-col slot (centered below the row)
        const endBtn = page.getByRole("button", { name: "End call" }).element();
        const row = endBtn.previousElementSibling;
        expect(
          [...row.querySelectorAll("button")].map((b) =>
            b.getAttribute("aria-label"),
          ),
        ).toEqual([
          "Turn speaker off",
          "Turn camera off",
          "Share screen",
          "Mute",
        ]);
      } finally {
        window.matchMedia = original;
      }
    });
  });

  describe("calling (outgoing)", () => {
    test("shows only the end button", async () => {
      render(<CallScreen {...makeProps({ callState: "calling" })} />);
      await expect
        .element(page.getByRole("button", { name: "End call" }))
        .toBeInTheDocument();
      expect(buttonLabels()).toEqual(["End call"]);
    });
  });

  describe("call ending notice", () => {
    test("declined call shows red 'Call declined' and disables controls", async () => {
      render(
        <CallScreen
          {...makeProps({ callState: "calling", callEndReason: "declined" })}
        />,
      );
      await expect.element(page.getByText("Call declined")).toBeInTheDocument();
      expect(page.getByText("Call declined").element().className).toContain(
        "text-red-400",
      );
      expect(buttonLabels()).toEqual(["End call"]);
      expect(page.getByRole("button", { name: "End call" }).element()).toBeDisabled();
    });

    test("ended call shows red 'Call ended' and disables controls", async () => {
      render(
        <CallScreen
          {...makeProps({ callState: "connected", callEndReason: "ended" })}
        />,
      );
      await expect.element(page.getByText("Call ended")).toBeInTheDocument();
      expect(page.getByText("Call ended").element().className).toContain(
        "text-red-400",
      );
      expect(buttonLabels()).toEqual([
        "Back to chats",
        "Turn speaker off",
        "Turn camera off",
        "Share screen",
        "Mute",
        "End call",
      ]);
      for (const label of buttonLabels()) {
        expect(page.getByRole("button", { name: label }).element()).toBeDisabled();
      }
    });

    test("failed call shows red 'Call failed'", async () => {
      render(
        <CallScreen
          {...makeProps({ callState: "calling", callEndReason: "failed" })}
        />,
      );
      await expect.element(page.getByText("Call failed")).toBeInTheDocument();
      expect(page.getByText("Call failed").element().className).toContain(
        "text-red-400",
      );
    });

    test("applies the exit animation class while closing", async () => {
      render(
        <CallScreen
          {...makeProps({
            callState: "connected",
            callEndReason: "ended",
            isCallClosing: true,
          })}
        />,
      );
      await expect.element(page.getByRole("dialog")).toBeInTheDocument();
      expect(page.getByRole("dialog").element().className).toContain(
        "sb-call-exit",
      );
    });
  });

  describe("connected video layout", () => {
    function videos() {
      return {
        remote: document.querySelector('video[aria-label="Remote video"]'),
        local: document.querySelector('video[aria-label="Local video"]'),
      };
    }

    test("both cameras on: remote fullscreen with local PiP", async () => {
      render(
        <CallScreen
          {...makeProps({
            callState: "connected",
            callType: "video",
            isCameraOff: false,
            isRemoteCameraOff: false,
          })}
        />,
      );
      await expect
        .element(page.getByRole("button", { name: "End call" }))
        .toBeInTheDocument();
      const { remote, local } = videos();
      expect(remote).not.toBeNull();
      expect(local).not.toBeNull();
      expect(remote.className).toContain("inset-0");
      expect(remote.className).toContain("rounded-2xl");
      // Positioning lives on the tile wrapper that contains the local video.
      expect(local.parentElement.className).toContain("bottom-4 right-4");
    });

    test("only remote camera on: remote fullscreen, local hidden", async () => {
      render(
        <CallScreen
          {...makeProps({
            callState: "connected",
            callType: "video",
            isCameraOff: true,
            isRemoteCameraOff: false,
          })}
        />,
      );
      await expect
        .element(page.getByRole("button", { name: "End call" }))
        .toBeInTheDocument();
      const { remote, local } = videos();
      expect(remote).not.toBeNull();
      expect(local).not.toBeNull();
      expect(remote.className).toContain("inset-0");
      expect(remote.className).toContain("object-contain");
      expect(local.parentElement.className).toContain("hidden");
    });

    test("only local camera on: local fullscreen, remote hidden", async () => {
      render(
        <CallScreen
          {...makeProps({
            callState: "connected",
            callType: "video",
            isCameraOff: false,
            isRemoteCameraOff: true,
          })}
        />,
      );
      await expect
        .element(page.getByRole("button", { name: "End call" }))
        .toBeInTheDocument();
      const { remote, local } = videos();
      expect(remote).not.toBeNull();
      expect(local).not.toBeNull();
      expect(remote.className).toContain("hidden");
      // Positioning lives on the tile wrapper that contains the local video.
      // It must stack above the centered identity overlay (z-10) so the
      // peer avatar/name don't paint over your own camera preview.
      expect(local.parentElement.className).toContain("inset-0");
      expect(local.parentElement.className).toContain("rounded-2xl");
      expect(local.parentElement.className).toContain("z-20");
    });

    test("both cameras off: no visible video, element stays mounted hidden", async () => {
      render(
        <CallScreen
          {...makeProps({
            callState: "connected",
            callType: "video",
            isCameraOff: true,
            isRemoteCameraOff: true,
          })}
        />,
      );
      await expect
        .element(page.getByRole("button", { name: "End call" }))
        .toBeInTheDocument();
      const { remote, local } = videos();
      expect(remote).not.toBeNull();
      expect(remote.className).toContain("hidden");
      expect(local).not.toBeNull();
      expect(local.parentElement.className).toContain("hidden");
    });

    test("PiP scales up for landscape (laptop) cameras", async () => {
      render(
        <CallScreen
          {...makeProps({
            callState: "connected",
            callType: "video",
            isCameraOff: false,
            isRemoteCameraOff: false,
          })}
        />,
      );
      await expect
        .element(page.getByRole("button", { name: "End call" }))
        .toBeInTheDocument();

      // Fake a 16:9 laptop camera for the local stream
      const local = document.querySelector('video[aria-label="Local video"]');
      Object.defineProperty(local, "videoWidth", { value: 1280 });
      Object.defineProperty(local, "videoHeight", { value: 720 });
      local.dispatchEvent(new Event("loadedmetadata"));

      // style.aspectRatio is CSS-serialized ("0.75 / 1"-style), so compare
      // resolved numbers instead of raw strings.
      const styleRatio = (el) => {
        const [w, h = "1"] = el.style.aspectRatio
          .split("/")
          .map((s) => parseFloat(s));
        return w / h;
      };
      await expect
        .poll(() => styleRatio(local.parentElement))
        .toBeCloseTo(1280 / 720, 5);
      expect(local.parentElement.className).toContain("md:w-80");
      expect(local.parentElement.className).toContain("w-[45%]");
    });

    test("vertical (mobile) cameras keep portrait dimensions on the floating box", async () => {
      render(
        <CallScreen
          {...makeProps({
            callState: "connected",
            callType: "video",
            isCameraOff: true,
            isRemoteCameraOff: false,
          })}
        />,
      );
      await expect
        .element(page.getByRole("button", { name: "End call" }))
        .toBeInTheDocument();

      const remote = document.querySelector('video[aria-label="Remote video"]');
      Object.defineProperty(remote, "videoWidth", { value: 720 });
      Object.defineProperty(remote, "videoHeight", { value: 1280 });
      remote.dispatchEvent(new Event("loadedmetadata"));

      // Minimize into the floating box and check it follows the remote ratio
      await userEvent.click(page.getByRole("button", { name: "Back to chats" }));
      const box = page.getByTestId("floating-call-box");
      await expect.element(box).toBeInTheDocument();
      const styleRatio = (el) => {
        const [w, h = "1"] = el.style.aspectRatio
          .split("/")
          .map((s) => parseFloat(s));
        return w / h;
      };
      await expect
        .poll(() => styleRatio(box.element()))
        .toBeCloseTo(720 / 1280, 5);
      expect(box.element().className).toContain("w-36");
    });
  });

  describe("Emoji badge popover stacking", () => {
    // Tailwind is not loaded in browser tests, so declare the utilities the
    // stacking assertion depends on: the call screen overlay's and the
    // tooltip pill's (bracketed class names are CSS-escaped in selectors).
    const CSS = `
      .fixed{position:fixed}
      .z-\\[9999\\]{z-index:9999}
      .z-\\[100000\\]{z-index:100000}
      .z-20{z-index:20}
      .z-30{z-index:30}
    `;
    let styleEl;
    beforeAll(() => {
      styleEl = document.createElement("style");
      styleEl.textContent = CSS;
      document.head.appendChild(styleEl);
    });
    afterAll(() => styleEl.remove());

    test("no Secure label on ringing or connected screens; emojis appear once the fingerprint exists", async () => {
      render(
        <CallScreen
          {...makeProps({
            callState: "ringing",
            callType: "voice",
            callFingerprint: "0123456789abcdef0123456789abcdef",
          })}
        />,
      );
      await expect
        .element(page.getByRole("button", { name: "Accept call" }))
        .toBeInTheDocument();
      expect(page.getByText("Secure", { exact: true }).query()).toBeNull();
    });

    test("connected header is a 136px spacer so the video stage keeps its original size", async () => {
      render(
        <CallScreen
          {...makeProps({ callState: "connected", callType: "voice" })}
        />,
      );
      const name = page.getByText("Alice");
      await expect.element(name).toBeInTheDocument();
      const dialog = page.getByRole("dialog").element();
      // Original header height (pt-14 + h-14 avatar + pb-6) preserved as a
      // spacer; peer identity now centers inside the stage below it.
      const spacer = [...dialog.querySelectorAll("div")].find((el) =>
        el.className.includes("h-[136px]"),
      );
      expect(spacer).toBeTruthy();
      expect(dialog.querySelector('video[aria-label="Remote video"]')).not.toBeNull();
      // Avatar block is vertically centered (justify-center) in the stage.
      let node = name.element();
      while (node && !node.className.includes("inset-0")) node = node.parentElement;
      expect(node).not.toBeNull();
      expect(node.className).toContain("justify-center");
    });

    test("Emoji badge zone outstacks the peer-info bar for hit-testing", async () => {
      render(
        <CallScreen
          {...makeProps({
            callState: "connected",
            callType: "voice",
            callFingerprint: "0123456789abcdef0123456789abcdef",
          })}
        />,
      );
      const name = page.getByText("Alice");
      await expect.element(name).toBeInTheDocument();

      // The badge hovering zone must sit strictly above the peer-info
      // overlay (now a centered block inside the stage) for hit-testing.
      const badgeZone = page
        .getByRole("button", { name: "Verify end-to-end encryption" })
        .element()
        .closest("div.absolute");
      const bar = name.element().closest(".inset-0");
      // Computed z-index is "auto" in the isolated test stylesheet, so
      // compare the stacking classes directly (z-30 badge over z-10 overlay).
      expect(badgeZone.className).toContain("z-30");
      expect(bar.className).toContain("z-10");
    });
  });

  describe("peer name length handling", () => {
    // There is no character-count cap on display names anywhere in the app
    // (the chat list elides via CSS `truncate`, not a char slice). The call
    // screen must match that: NICKNAME_MAX is admin-configurable up to 64,
    // so the ringing screen's centered name must clip instead of wrapping
    // and pushing the state labels down.
    test("ringing screen truncates a long peer name like the chat list", async () => {
      render(
        <CallScreen
          {...makeProps({
            callPeer: {
              username: "alice",
              nickname: "An Extremely Long Nickname That Overflows The Row",
            },
          })}
        />,
      );
      const name = page.getByText("An Extremely Long Nickname That Overflows");
      await expect.element(name).toBeInTheDocument();
      const nameEl = name.element();
      expect(nameEl.className).toContain("truncate");
      expect(nameEl.className).toContain("max-w-[20rem]");
    });

    test("connected peer-info bar name keeps its truncate", async () => {
      render(
        <CallScreen
          {...makeProps({
            callState: "connected",
            callPeer: {
              username: "alice",
              nickname: "An Extremely Long Nickname That Overflows The Row",
            },
          })}
        />,
      );
      const name = page.getByText("An Extremely Long Nickname That Overflows");
      await expect.element(name).toBeInTheDocument();
      expect(name.element().className).toContain("truncate");
    });
  });

  describe("install bar stacking trap", () => {
    // The app shell renders `position: relative; z-index: var(--app-z, 20)`
    // (App.jsx), which creates a stacking context at level 20. CallScreen
    // renders inside that shell, so its z-[9999] is clamped to 20 while the
    // fixed InstallBar sibling sits at z=40 - the call modal painted below
    // the bar. It must portal to document.body like Tooltip.
    function stackingShell() {
      // Mimic the app shell's stacking context: relative + z-index + overflow.
      const ctx = document.createElement("div");
      Object.assign(ctx.style, {
        position: "relative",
        zIndex: "20",
        overflow: "hidden",
      });
      document.body.appendChild(ctx);
      return ctx;
    }

    test("call dialog escapes the shell stacking context to body", async () => {
      const ctx = stackingShell();
      render(<CallScreen {...makeProps({ callState: "connected", callType: "voice" })} />, {
        container: ctx,
      });
      await expect.element(page.getByRole("dialog")).toBeInTheDocument();

      const dialog = page.getByRole("dialog").element();
      expect(ctx.contains(dialog)).toBe(false);
      expect(document.body.contains(dialog)).toBe(true);
    });
  });

  describe("Connected call peer header layout", () => {
    test("avatar is large and centered, name under it, status line under the name", async () => {
      render(
        <CallScreen
          {...makeProps({
            callState: "connected",
            callType: "voice",
            callDuration: 0,
            callPeer: { username: "bob", nickname: "Bob" },
          })}
        />,
      );
      const heading = page.getByRole("heading", { name: "Bob" });
      await expect.element(heading).toBeInTheDocument();
      // Name + status share the centered column under the avatar.
      const nameRow = heading.element().parentElement;
      expect(nameRow.className).toContain("justify-center");
      const column = nameRow.parentElement;
      expect(column.className).toContain("flex-col");
      expect(column.className).toContain("items-center");
      // Centered in height too: the overlay fills the stage and centers content.
      expect(column.className).toContain("justify-center");
      expect(column.className).toContain("inset-0");
      // The large centered avatar sits in the column above the name.
      const avatarEl = [...column.children].find((el) =>
        el.className.includes("h-24"),
      );
      expect(avatarEl).toBeTruthy();
      expect(avatarEl.className).toContain("h-24");
      expect(avatarEl.className).toContain("w-24");
      // Status/timer line is the next sibling under the name.
      expect(column.textContent).toContain("00:00");
    });
  });

  describe("Back button and floating PiP mode", () => {
    test("Back button keeps phone size/placement with the old chat button look", async () => {
      render(
        <CallScreen
          {...makeProps({
            callState: "connected",
            callType: "voice",
            callFingerprint: "0123456789abcdef0123456789abcdef",
          })}
        />,
      );
      const backBtn = page.getByRole("button", { name: "Back to chats" });
      await expect.element(backBtn).toBeInTheDocument();
      const el = backBtn.element();
      expect(el.className).toContain("h-9");
      expect(el.className).toContain("w-9");
      expect(el.className).toContain("rounded-full");
      expect(el.className).toContain("bg-transparent");
      expect(el.className).not.toContain("border");
      // Absolute positioning lives on the Tooltip wrapper around the button.
      expect(el.parentElement.className).toContain("absolute");
      expect(el.parentElement.className).toContain("left-6");
      expect(el.querySelector("svg")).not.toBeNull();
      expect(el.textContent.trim()).toBe("");
      // The full-width emoji/Secure strip at the top must be click-through
      // (only the badge itself re-enables events) or it swallows clicks
      // meant for the back button underneath it.
      const badgeZone = page
        .getByRole("button", { name: "Verify end-to-end encryption" })
        .element()
        .closest("div.absolute");
      expect(badgeZone.className).toContain("pointer-events-none");
      // Same row as the back button: 36px tall starting at the same 18px top.
      expect(badgeZone.className).toContain("top-[18px]");
      expect(badgeZone.className).toContain("h-9");
      expect(badgeZone.className).toContain("items-center");
    });

    test("Back button is not shown during ringing state", async () => {
      render(<CallScreen {...makeProps({ callState: "ringing" })} />);
      await expect
        .element(page.getByRole("button", { name: "Back to chats" }))
        .not.toBeInTheDocument();
    });

    test("Back button is not shown during calling state", async () => {
      render(<CallScreen {...makeProps({ callState: "calling" })} />);
      await expect
        .element(page.getByRole("button", { name: "Back to chats" }))
        .not.toBeInTheDocument();
    });

    test("clicking Back button renders floating box in top right corner by default", async () => {
      render(
        <CallScreen
          {...makeProps({
            callState: "connected",
            callType: "video",
            isRemoteCameraOff: false,
          })}
        />,
      );
      await expect.element(page.getByRole("dialog")).toBeInTheDocument();
      await userEvent.click(page.getByRole("button", { name: "Back to chats" }));

      // Fullscreen dialog is gone (PiP box animates into the corner)
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

      // Floating box is in the document with top-right positioning and smooth entrance animation
      const box = page.getByTestId("floating-call-box");
      await expect.element(box).toBeInTheDocument();
      expect(box.element().className).toContain("top-6");
      expect(box.element().className).toContain("right-6");
      expect(box.element().className).toContain("sb-pip-enter");
      expect(box.element().getAttribute("role")).toBe("button");
      expect(box.element().getAttribute("aria-label")).toBe("Return to call");

      // Remote video is rendered inside the floating box
      const video = box.element().querySelector('video[aria-label="Remote video"]');
      expect(video).not.toBeNull();
    });

    test("floating box shows avatar when remote camera is not available", async () => {
      render(
        <CallScreen
          {...makeProps({
            callState: "connected",
            callType: "voice",
            isRemoteCameraOff: true,
            callPeer: { username: "alice", nickname: "Alice" },
          })}
        />,
      );
      await userEvent.click(page.getByRole("button", { name: "Back to chats" }));

      const box = page.getByTestId("floating-call-box");
      await expect.element(box).toBeInTheDocument();

      // Video element is NOT present
      const video = box.element().querySelector('video[aria-label="Remote video"]');
      expect(video).toBeNull();

      // Avatar with peer name and initial is shown
      expect(box.element().textContent).toContain("Alice");
      expect(box.element().textContent).toContain("A");
    });

    test("clicking on the floating box enters fullscreen mode again with reverse expansion animation", async () => {
      render(
        <CallScreen
          {...makeProps({ callState: "connected", callType: "voice" })}
        />,
      );
      await userEvent.click(page.getByRole("button", { name: "Back to chats" }));
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

      const box = page.getByTestId("floating-call-box");
      await expect.element(box).toBeInTheDocument();

      // Click the box to expand back to fullscreen
      await userEvent.click(box);

      // Fullscreen dialog is back with reverse expansion animation
      await expect.element(page.getByRole("dialog")).toBeInTheDocument();
      expect(page.getByRole("dialog").element().className).toContain("sb-call-modal-enter");
      await expect.element(page.getByTestId("floating-call-box")).not.toBeInTheDocument();
    });

    test("dragging the floating box moves it without entering fullscreen", async () => {
      render(
        <CallScreen
          {...makeProps({ callState: "connected", callType: "voice" })}
        />,
      );
      await userEvent.click(page.getByRole("button", { name: "Back to chats" }));
      const box = page.getByTestId("floating-call-box");
      await expect.element(box).toBeInTheDocument();

      const boxEl = box.element();
      // Simulate drag
      boxEl.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 200, clientY: 200, button: 0 }));
      window.dispatchEvent(new PointerEvent("pointermove", { clientX: 250, clientY: 270, button: 0 }));
      window.dispatchEvent(new PointerEvent("pointerup", { clientX: 250, clientY: 270, button: 0 }));

      // Box should still be in document (did not restore fullscreen)
      await expect.element(page.getByTestId("floating-call-box")).toBeInTheDocument();
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
      // Style left and top should be set after drag commit
      await expect.poll(() => boxEl.style.left).toBeTruthy();
      await expect.poll(() => boxEl.style.top).toBeTruthy();
    });

    test("floating box always snaps to the nearest corner on drag release", async () => {
      render(
        <CallScreen
          {...makeProps({ callState: "connected", callType: "voice" })}
        />,
      );
      await userEvent.click(page.getByRole("button", { name: "Back to chats" }));
      const box = page.getByTestId("floating-call-box");
      await expect.element(box).toBeInTheDocument();
      const boxEl = box.element();

      // Drag towards upper-left
      boxEl.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 200, clientY: 200, button: 0 }));
      window.dispatchEvent(new PointerEvent("pointermove", { clientX: 80, clientY: 80, button: 0 }));
      window.dispatchEvent(new PointerEvent("pointerup", { clientX: 80, clientY: 80, button: 0 }));

      // Snaps to CORNER_MARGIN (24px) in the top-left
      await expect.poll(() => boxEl.style.left).toBe("24px");
      await expect.poll(() => boxEl.style.top).toBe("24px");
    });

    test("body overflow is hidden in fullscreen and restored when minimized", async () => {
      render(
        <CallScreen
          {...makeProps({ callState: "connected", callType: "voice" })}
        />,
      );
      await expect.poll(() => document.body.style.overflow).toBe("hidden");

      await userEvent.click(page.getByRole("button", { name: "Back to chats" }));
      await expect.poll(() => document.body.style.overflow).toBe("");

      await userEvent.click(page.getByTestId("floating-call-box"));
      await expect.poll(() => document.body.style.overflow).toBe("hidden");
    });
  });

  describe("peer avatar accent color", () => {
    test("uses peer accent color for non-video call avatar when callPeer.color is provided", async () => {
      render(
        <CallScreen
          {...makeProps({
            callState: "calling",
            callType: "voice",
            callPeer: { username: "alice", nickname: "Alice", color: "#f97316" },
          })}
        />,
      );
      await expect.element(page.getByRole("dialog")).toBeInTheDocument();
      const dialog = page.getByRole("dialog").element();
      const avatarEl = dialog.querySelector(".rounded-full");
      expect(avatarEl.style.backgroundColor).toBe("rgb(249, 115, 22)");
    });

    test("uses peer accent color in connected header avatar", async () => {
      render(
        <CallScreen
          {...makeProps({
            callState: "connected",
            callType: "voice",
            callPeer: { username: "alice", nickname: "Alice", color: "#8b5cf6" },
          })}
        />,
      );
      await expect.element(page.getByRole("dialog")).toBeInTheDocument();
      const dialog = page.getByRole("dialog").element();
      const avatarEl = dialog.querySelector(".h-24");
      expect(avatarEl.style.backgroundColor).toBe("rgb(139, 92, 246)");
    });

    test("uses peer accent color in floating minimized call box", async () => {
      render(
        <CallScreen
          {...makeProps({
            callState: "connected",
            callType: "voice",
            callPeer: { username: "alice", nickname: "Alice", color: "#ef4444" },
          })}
        />,
      );
      await userEvent.click(page.getByRole("button", { name: "Back to chats" }));
      const box = page.getByTestId("floating-call-box");
      await expect.element(box).toBeInTheDocument();
      const avatarEl = box.element().querySelector(".rounded-full");
      expect(avatarEl.style.backgroundColor).toBe("rgb(239, 68, 68)");
    });
  });

  describe("peer badges", () => {
    test("renders verified badge and owner role badge when peer has them", async () => {
      render(
        <CallScreen
          {...makeProps({
            callState: "calling",
            callType: "voice",
            callPeer: {
              username: "alice",
              nickname: "Alice",
              verified: true,
              role: "owner",
            },
          })}
        />,
      );
      await expect.element(page.getByRole("img", { name: "Verified" })).toBeInTheDocument();
      await expect.element(page.getByRole("img", { name: "Server Owner" })).toBeInTheDocument();
    });

    test("renders verified badge and admin role badge in connected header", async () => {
      render(
        <CallScreen
          {...makeProps({
            callState: "connected",
            callType: "voice",
            callPeer: {
              username: "alice",
              nickname: "Alice",
              verified: true,
              role: "admin",
            },
          })}
        />,
      );
      await expect.element(page.getByRole("img", { name: "Verified" })).toBeInTheDocument();
      await expect.element(page.getByRole("img", { name: "Server Admin" })).toBeInTheDocument();
    });

    test("renders badges in floating minimized call box", async () => {
      render(
        <CallScreen
          {...makeProps({
            callState: "connected",
            callType: "voice",
            callPeer: {
              username: "alice",
              nickname: "Alice",
              user_verified: 1,
              user_role: "owner",
            },
          })}
        />,
      );
      await userEvent.click(page.getByRole("button", { name: "Back to chats" }));
      const box = page.getByTestId("floating-call-box");
      await expect.element(box).toBeInTheDocument();
      expect(box.element().querySelector('[aria-label="Verified"]')).not.toBeNull();
      expect(box.element().querySelector('[aria-label="Server Owner"]')).not.toBeNull();
    });
  });

  describe("desktop fullscreen vs square modal", () => {
    test("answered call renders fullscreen on desktop", async () => {
      render(
        <CallScreen
          {...makeProps({ callState: "connected", callType: "video" })}
        />,
      );
      await expect.element(page.getByRole("dialog")).toBeInTheDocument();
      const dialog = page.getByRole("dialog").element();
      expect(dialog.className).toContain("md:rounded-none");
      expect(dialog.className).not.toContain("md:aspect-square");
      expect(dialog.className).not.toContain("md:w-[400px]");
      // No desktop backdrop padding around the fullscreen dialog
      expect(dialog.parentElement.className).not.toContain("md:px-5");
      expect(dialog.parentElement.className).not.toContain("md:bg-black/45");
    });

    test("unanswered call renders a square modal on desktop", async () => {
      render(
        <CallScreen {...makeProps({ callState: "calling", callType: "voice" })} />,
      );
      await expect.element(page.getByRole("dialog")).toBeInTheDocument();
      const dialog = page.getByRole("dialog").element();
      expect(dialog.className).toContain("md:aspect-square");
      expect(dialog.className).toContain("md:h-auto");
      expect(dialog.className).toContain("md:w-[400px]");
      expect(dialog.className).toContain("md:rounded-3xl");
      expect(dialog.parentElement.className).toContain("md:px-5");
      expect(dialog.parentElement.className).toContain("md:bg-black/45");
    });
  });
});

describe("CallScreen screen sharing", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "Audio",
      vi.fn(function MockAudio() {
        return { loop: false, play: () => Promise.resolve(), pause: () => {} };
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("disables the share button when the device cannot share its screen", async () => {
    render(
      <CallScreen
        {...makeProps({
          callState: "connected",
          onToggleScreenShare: vi.fn(),
          screenShareSupported: false,
        })}
      />,
    );
    const button = page.getByRole("button", { name: "Share screen" });
    await expect.element(button).toBeInTheDocument();
    await expect.element(button).toBeDisabled();
    await expect.element(button).toHaveAttribute("aria-disabled", "true");
  });

  test("locks the share button when screen sharing is disabled by an administrator", async () => {
    render(
      <CallScreen
        {...makeProps({
          callState: "connected",
          onToggleScreenShare: vi.fn(),
          screenShareSupported: true,
          screenShareEnabled: false,
        })}
      />,
    );
    const button = page.getByRole("button", { name: "Share screen" });
    await expect.element(button).toBeDisabled();
    await expect.element(button).toHaveAttribute("aria-disabled", "true");
    await expect
      .element(button)
      .toHaveAttribute("title", "Screen sharing is disabled");
  });

  test("shows the share button next to the other controls and fires its handler", async () => {
    const onToggleScreenShare = vi.fn();
    render(
      <CallScreen
        {...makeProps({
          callState: "connected",
          onToggleScreenShare,
          screenShareSupported: true,
        })}
      />,
    );
    const button = page.getByRole("button", { name: "Share screen" });
    await expect.element(button).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(button);
    expect(onToggleScreenShare).toHaveBeenCalledTimes(1);
  });

  test("while sharing, the button stops the share and a status shows it", async () => {
    render(
      <CallScreen
        {...makeProps({
          callState: "connected",
          callType: "video",
          isScreenSharing: true,
          onToggleScreenShare: vi.fn(),
          screenShareSupported: true,
        })}
      />,
    );
    await expect
      .element(page.getByRole("button", { name: "Stop sharing screen" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent("You're sharing your screen");
    // The camera is not being sent while sharing, so its preview is hidden
    // (the "hidden" class sits on the tile wrapper).
    expect(page.getByLabelText("Local video").element().parentElement.className).toContain("hidden");
  });

  describe("fullscreen for a shared screen", () => {
    function stubFullscreen() {
      let current = null;
      vi.spyOn(document, "fullscreenElement", "get").mockImplementation(() => current);
      const change = () => document.dispatchEvent(new Event("fullscreenchange"));
      const request = vi
        .spyOn(Element.prototype, "requestFullscreen")
        .mockImplementation(async function requestFullscreen() {
          current = this;
          change();
        });
      const exit = vi.spyOn(document, "exitFullscreen").mockImplementation(async () => {
        current = null;
        change();
      });
      return { request, exit };
    }

    const sharingProps = {
      callState: "connected",
      callType: "voice",
      isCameraOff: true,
      isRemoteCameraOff: true,
      isRemoteScreenSharing: true,
    };

    afterEach(() => {
      vi.restoreAllMocks();
    });

    test("only offers fullscreen while the peer is sharing", async () => {
      const { rerender } = await render(
        <CallScreen {...makeProps({ ...sharingProps, isRemoteScreenSharing: false })} />,
      );
      expect(buttonLabels()).not.toContain("Enter fullscreen");

      await rerender(<CallScreen {...makeProps(sharingProps)} />);
      await expect
        .element(page.getByRole("button", { name: "Enter fullscreen" }))
        .toBeInTheDocument();
    });

    test("does not offer fullscreen for your own share", async () => {
      await render(
        <CallScreen
          {...makeProps({
            ...sharingProps,
            isRemoteScreenSharing: false,
            isScreenSharing: true,
          })}
        />,
      );
      expect(buttonLabels()).not.toContain("Enter fullscreen");
    });

    test("toggles fullscreen on the video stage and hides the banner", async () => {
      const { request, exit } = stubFullscreen();
      await render(<CallScreen {...makeProps(sharingProps)} />);

      await userEvent.click(page.getByRole("button", { name: "Enter fullscreen" }));
      expect(request).toHaveBeenCalledTimes(1);
      expect(request.mock.instances[0].contains(page.getByLabelText("Remote video").element())).toBe(true);
      await expect
        .element(page.getByRole("button", { name: "Exit fullscreen" }))
        .toBeInTheDocument();
      expect(document.querySelector('[role="status"]')).toBeNull();

      await userEvent.click(page.getByRole("button", { name: "Exit fullscreen" }));
      expect(exit).toHaveBeenCalledTimes(1);
      await expect
        .element(page.getByRole("button", { name: "Enter fullscreen" }))
        .toBeInTheDocument();
    });

    test("leaves fullscreen when the peer stops sharing", async () => {
      const { exit } = stubFullscreen();
      const { rerender } = await render(<CallScreen {...makeProps(sharingProps)} />);
      await userEvent.click(page.getByRole("button", { name: "Enter fullscreen" }));

      await rerender(
        <CallScreen {...makeProps({ ...sharingProps, isRemoteScreenSharing: false })} />,
      );
      await vi.waitFor(() => expect(exit).toHaveBeenCalledTimes(1));
    });

    test("falls back to native video fullscreen on iPhone Safari", async () => {
      const original = Element.prototype.requestFullscreen;
      Element.prototype.requestFullscreen = undefined;
      const webkitEnterFullscreen = vi.fn();
      HTMLVideoElement.prototype.webkitEnterFullscreen = webkitEnterFullscreen;
      try {
        await render(<CallScreen {...makeProps(sharingProps)} />);
        await userEvent.click(page.getByRole("button", { name: "Enter fullscreen" }));
        expect(webkitEnterFullscreen).toHaveBeenCalledTimes(1);
      } finally {
        Element.prototype.requestFullscreen = original;
        delete HTMLVideoElement.prototype.webkitEnterFullscreen;
      }
    });
  });

  test("shows the peer's shared screen even when their camera is off", async () => {
    render(
      <CallScreen
        {...makeProps({
          callState: "connected",
          callType: "voice",
          isCameraOff: true,
          isRemoteCameraOff: true,
          isRemoteScreenSharing: true,
        })}
      />,
    );
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent("Alice is sharing their screen");
    expect(page.getByLabelText("Remote video").element().className).not.toContain(
      "hidden",
    );
  });
});

describe("camera flip button", () => {
  test("takes the speaker button's slot while the camera is open and calls onFlipCamera", async () => {
    const onFlipCamera = vi.fn();
    const props = makeProps({
      callState: "connected",
      callType: "video",
      isCameraOff: false,
      isRemoteCameraOff: true, // local video takes the full stage
      canFlipCamera: true,
      onFlipCamera,
    });
    render(<CallScreen {...props} />);
    const flip = page.getByRole("button", { name: "Flip camera" });
    await expect.element(flip).toBeInTheDocument();
    // Same 64px control family as the other control-row buttons.
    expect(flip.element().className).toContain("h-16 w-16");
    // The speaker toggle is replaced while flipping is available.
    await expect
      .element(page.getByRole("button", { name: "Turn speaker off" }))
      .not.toBeInTheDocument();
    await userEvent.click(flip);
    expect(onFlipCamera).toHaveBeenCalledTimes(1);
  });

  test("speaker button shows instead when canFlipCamera is false", async () => {
    render(
      <CallScreen
        {...makeProps({
          callState: "connected",
          callType: "video",
          isCameraOff: false,
          isRemoteCameraOff: true,
        })}
      />,
    );
    await expect
      .element(page.getByRole("button", { name: "Flip camera" }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Turn speaker off" }))
      .toBeInTheDocument();
  });

  test("speaker button shows instead while the camera is off", async () => {
    render(
      <CallScreen
        {...makeProps({
          callState: "connected",
          callType: "video",
          isCameraOff: true,
          canFlipCamera: true,
        })}
      />,
    );
    await expect
      .element(page.getByRole("button", { name: "Flip camera" }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Turn speaker off" }))
      .toBeInTheDocument();
  });

  test("local video fills its PiP box", async () => {
    render(
      <CallScreen
        {...makeProps({
          callState: "connected",
          callType: "video",
          isCameraOff: false,
          isRemoteCameraOff: false,
        })}
      />,
    );
    // WebKit does not resolve height:100% inside an aspect-ratio box, which
    // left a gap between the preview and the PiP border; the video must fill
    // the box via insets instead.
    const video = page.getByLabelText("Local video");
    await expect.element(video).toBeInTheDocument();
    expect(video.element().className).toContain("absolute inset-0");
  });
});
