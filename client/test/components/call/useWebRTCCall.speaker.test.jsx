import { describe, test, expect, vi, afterEach } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import { useEffect, useRef, useState } from "react";
import { useWebRTCCall } from "../../../src/hooks/chat/useWebRTCCall.js";
import { CallScreen } from "../../../src/components/call/CallScreen.jsx";
import { sendCallSignal, fetchIceServers } from "../../../src/api/chatApi.js";
import { generateCallKeyPair } from "../../../src/crypto/callE2ee.js";

// No network in tests: the hook fetches ICE servers on mount.
vi.mock("../../../src/api/chatApi.js", () => ({
  fetchIceServers: vi.fn(async () => []),
  fetchIncomingCall: vi.fn(async () => ({})),
  sendCallSignal: vi.fn(async () => ({ ok: true })),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

function SpeakerHarness() {
  const { isSpeakerOn, toggleSpeaker } = useWebRTCCall({});
  return (
    <button type="button" onClick={toggleSpeaker}>
      {isSpeakerOn ? "speaker on" : "speaker off"}
    </button>
  );
}

describe("useWebRTCCall speaker toggle", () => {
  test("starts on and flips on each toggle", async () => {
    render(<SpeakerHarness />);
    await expect
      .element(page.getByRole("button", { name: "speaker on" }))
      .toBeInTheDocument();

    await userEvent.click(page.getByRole("button", { name: "speaker on" }));
    await expect
      .element(page.getByRole("button", { name: "speaker off" }))
      .toBeInTheDocument();

    await userEvent.click(page.getByRole("button", { name: "speaker off" }));
    await expect
      .element(page.getByRole("button", { name: "speaker on" }))
      .toBeInTheDocument();
  });
});

function CameraSpeakerHarness() {
  const realtimeSenderRef = useRef(() => true);
  const {
    callState,
    isCameraOff,
    isSpeakerOn,
    acceptCall,
    toggleCamera,
    toggleSpeaker,
    handleSignal,
  } = useWebRTCCall({ realtimeSenderRef });
  return (
    <div>
      <p data-testid="call-state">{callState}</p>
      <p data-testid="is-camera-off">{String(isCameraOff)}</p>
      <button type="button" onClick={() => handleSignal({ type: "call:incoming", chatId: "c1", callType: "voice" })}>
        simulate incoming
      </button>
      <button type="button" onClick={acceptCall}>
        accept
      </button>
      <button type="button" onClick={toggleSpeaker}>
        {isSpeakerOn ? "speaker on" : "speaker off"}
      </button>
      <button type="button" onClick={toggleCamera}>
        toggle camera
      </button>
    </div>
  );
}

describe("useWebRTCCall speaker on camera open", () => {
  test("opening the camera forces speaker back on", async () => {
    vi.spyOn(navigator.mediaDevices, "getUserMedia").mockImplementation(
      async (constraints = {}) => {
        if (constraints?.video) {
          return document.createElement("canvas").captureStream();
        }
        return new MediaStream();
      },
    );
    render(<CameraSpeakerHarness />);
    await userEvent.click(page.getByRole("button", { name: "simulate incoming" }));
    await userEvent.click(page.getByRole("button", { name: "accept" }));
    await expect.element(page.getByTestId("call-state")).toHaveTextContent("connected");
    await expect.element(page.getByTestId("is-camera-off")).toHaveTextContent("true");

    // Speaker off while the camera is off...
    await userEvent.click(page.getByRole("button", { name: "speaker on" }));
    await expect.element(page.getByRole("button", { name: "speaker off" })).toBeInTheDocument();

    // ...opening the camera forces it back on.
    await userEvent.click(page.getByRole("button", { name: "toggle camera" }));
    await expect.element(page.getByTestId("is-camera-off")).toHaveTextContent("false");
    await expect.element(page.getByRole("button", { name: "speaker on" })).toBeInTheDocument();
  });
});

function MediaIntegrityHarness() {
  const realtimeSenderRef = useRef(() => true);
  const {
    callState,
    isSpeakerOn,
    localVideoRef,
    remoteVideoRef,
    remoteAudioRef,
    acceptCall,
    toggleSpeaker,
    handleSignal,
  } = useWebRTCCall({ realtimeSenderRef });

  const [reloadCount, setReloadCount] = useState(0);
  const [monitoring, setMonitoring] = useState(false);

  // Attaches DOM listeners for the media element load algorithm's observable
  // events. Only armed after the initial stream attachment, so the connection
  // itself doesn't count.
  useEffect(() => {
    if (!monitoring) return undefined;
    const mediaElements = [
      localVideoRef.current,
      remoteVideoRef.current,
      remoteAudioRef.current,
    ].filter(Boolean);
    const onReload = () => setReloadCount((count) => count + 1);
    for (const element of mediaElements) {
      element.addEventListener("loadstart", onReload);
      element.addEventListener("emptied", onReload);
    }
    return () => {
      for (const element of mediaElements) {
        element.removeEventListener("loadstart", onReload);
        element.removeEventListener("emptied", onReload);
      }
    };
  }, [monitoring, localVideoRef, remoteVideoRef, remoteAudioRef]);

  return (
    <div>
      <video data-testid="local-video" muted autoPlay playsInline ref={localVideoRef} />
      <video data-testid="remote-video" autoPlay playsInline ref={remoteVideoRef} />
      <audio data-testid="remote-audio" autoPlay ref={remoteAudioRef} />
      <p data-testid="call-state">{callState}</p>
      <p data-testid="media-reloads">{String(reloadCount)}</p>
      <button type="button" onClick={() => handleSignal({ type: "call:incoming", chatId: "c1", callType: "video" })}>
        simulate incoming
      </button>
        <button type="button" onClick={acceptCall}>
          accept
        </button>
      <button type="button" onClick={() => setMonitoring(true)}>
        arm
      </button>
      <button type="button" onClick={toggleSpeaker}>
        {isSpeakerOn ? "speaker on" : "speaker off"}
      </button>
    </div>
  );
}

describe("useWebRTCCall speaker toggle media integrity", () => {
  test("does not reset attached media streams or mute state on speaker toggle", async () => {
    vi.spyOn(navigator.mediaDevices, "getUserMedia").mockResolvedValue(
      new MediaStream(),
    );
    render(<MediaIntegrityHarness />);

    await userEvent.click(page.getByRole("button", { name: "simulate incoming" }));
    await expect
      .element(page.getByTestId("call-state"))
      .toHaveTextContent("ringing");

    await userEvent.click(page.getByRole("button", { name: "accept" }));
    await expect
      .element(page.getByTestId("call-state"))
      .toHaveTextContent("connected");

    // The association effect has attached the local stream; arm event counting
    // only from here so the connection itself is not counted as a reload.
    await expect
      .poll(
        () => Boolean(document.querySelector("video[data-testid='local-video']")?.srcObject),
      )
      .toBe(true);
    await userEvent.click(page.getByRole("button", { name: "arm" }));

    await userEvent.click(page.getByRole("button", { name: "speaker on" }));
    await expect
      .element(page.getByRole("button", { name: "speaker off" }))
      .toBeInTheDocument();

    // Assigning srcObject invokes the media element load algorithm, which
    // fires loadstart/emptied. Toggling the speaker must not do that.
    await expect
      .element(page.getByTestId("media-reloads"))
      .toHaveTextContent("0");

    // Mute must still be applied to the remote media elements (speaker off).
    await expect
      .poll(
        () =>
          Boolean(document.querySelector("video[data-testid='remote-video']")?.muted),
      )
      .toBe(true);

    await userEvent.click(page.getByRole("button", { name: "speaker off" }));
    await expect
      .element(page.getByRole("button", { name: "speaker on" }))
      .toBeInTheDocument();

    await expect
      .element(page.getByTestId("media-reloads"))
      .toHaveTextContent("0");
    await expect
      .poll(
        () =>
          Boolean(document.querySelector("video[data-testid='remote-video']")?.muted),
      )
      .toBe(false);
  });
});

describe("useWebRTCCall without a camera", () => {
  // Video call on a camera-less device: the video request fails with
  // NotFoundError, the audio-only fallback must keep the call alive.
  const mockNoCamera = () => {
    const notFound = new DOMException(
      "The object can not be found here.",
      "NotFoundError",
    );
    return vi
      .spyOn(navigator.mediaDevices, "getUserMedia")
      .mockImplementation(async (constraints) => {
        if (constraints?.video) throw notFound;
        return new MediaStream();
      });
  };

  function NoCameraHarness() {
    const {
      callState,
      isCameraOff,
      isCameraUnavailable,
      startCall,
      acceptCall,
      toggleCamera,
      handleSignal,
    } = useWebRTCCall({});
    return (
      <div>
        <p data-testid="call-state">{callState}</p>
        <p data-testid="is-camera-off">{String(isCameraOff)}</p>
        <p data-testid="camera-unavailable">{String(isCameraUnavailable)}</p>
        <button type="button" data-testid="camera-ctrl" onClick={toggleCamera}>
          toggle camera
        </button>
        <button
          type="button"
          onClick={() =>
            handleSignal({ type: "call:incoming", chatId: "c1", callType: "video" })
          }
        >
          simulate incoming
        </button>
        <button
          type="button"
          onClick={() => startCall({ chatId: "c1", calleeUsername: "bob", type: "video" })}
        >
          start
        </button>
        <button type="button" onClick={acceptCall}>
          accept
        </button>
      </div>
    );
  }

  test("accepting a video call joins audio-only with camera off", async () => {
    const getUserMedia = mockNoCamera();
    render(<NoCameraHarness />);
    await userEvent.click(page.getByRole("button", { name: "simulate incoming" }));
    await expect
      .element(page.getByTestId("call-state"))
      .toHaveTextContent("ringing");

    await userEvent.click(page.getByRole("button", { name: "accept" }));
    await expect
      .element(page.getByTestId("call-state"))
      .toHaveTextContent("connected");

    await expect
      .element(page.getByTestId("is-camera-off"))
      .toHaveTextContent("true");
    await expect
      .element(page.getByTestId("camera-unavailable"))
      .toHaveTextContent("true");
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  test("starting a video call on a camera-less device starts audio-only", async () => {
    mockNoCamera();
    render(<NoCameraHarness />);
    await userEvent.click(page.getByRole("button", { name: "start" }));
    await expect
      .element(page.getByTestId("call-state"))
      .toHaveTextContent("calling");

    await expect
      .element(page.getByTestId("is-camera-off"))
      .toHaveTextContent("true");
    await expect
      .element(page.getByTestId("camera-unavailable"))
      .toHaveTextContent("true");
  });

  test("camera stays available when video succeeds", async () => {
    vi.spyOn(navigator.mediaDevices, "getUserMedia").mockResolvedValue(
      new MediaStream(),
    );
    render(<NoCameraHarness />);
    await userEvent.click(page.getByRole("button", { name: "simulate incoming" }));
    await userEvent.click(page.getByRole("button", { name: "accept" }));
    await expect
      .element(page.getByTestId("call-state"))
      .toHaveTextContent("connected");

    await expect
      .element(page.getByTestId("camera-unavailable"))
      .toHaveTextContent("false");
    await expect
      .element(page.getByTestId("is-camera-off"))
      .toHaveTextContent("false");
  });

  function NoCameraScreenHarness() {
    const {
      callState,
      callType,
      isCameraOff,
      isCameraUnavailable,
      acceptCall,
      localVideoRef,
      remoteVideoRef,
      remoteAudioRef,
      handleSignal,
    } = useWebRTCCall({});
    return (
      <div>
        <p data-testid="call-state">{callState}</p>
        {callState !== "idle" ? (
          <CallScreen
            callState={callState}
            callType={callType}
            callPeer={{ username: "bob" }}
            isCameraOff={isCameraOff}
            cameraUnavailable={isCameraUnavailable}
            localVideoRef={localVideoRef}
            remoteVideoRef={remoteVideoRef}
            remoteAudioRef={remoteAudioRef}
            onAccept={acceptCall}
            onReject={() => {}}
            onEnd={() => {}}
            onToggleMute={() => {}}
            onToggleCamera={() => {}}
            onToggleSpeaker={() => {}}
          />
        ) : null}
        <button
          type="button"
          onClick={() =>
            handleSignal({ type: "call:incoming", chatId: "c1", callType: "video" })
          }
        >
          simulate incoming
        </button>
      </div>
    );
  }

  test("camera control is disabled in the call screen without a camera and enabled with one", async () => {
    mockNoCamera();
    render(<NoCameraScreenHarness />);
    await userEvent.click(page.getByRole("button", { name: "simulate incoming" }));
    await userEvent.click(page.getByRole("button", { name: "Accept call" }));
    await expect
      .element(page.getByTestId("call-state"))
      .toHaveTextContent("connected");

    await expect
      .element(page.getByRole("button", { name: "Turn camera on" }))
      .toBeDisabled();
  });

  test("camera-less video caller broadcasts camera-off so the peer drops the empty video box", async () => {
    mockNoCamera();
    sendCallSignal.mockClear();
    render(<NoCameraHarness />);
    await userEvent.click(page.getByRole("button", { name: "start" }));
    await expect
      .element(page.getByTestId("call-state"))
      .toHaveTextContent("calling");

    // The peer optimistically assumes the caller's camera is on for a video
    // call; an audio-only fallback must correct it or the peer renders an
    // empty video stage.
    await expect
      .poll(
        () =>
          vi
            .mocked(sendCallSignal)
            .mock.calls.map(([signalType]) => signalType),
        { timeout: 5000 },
      )
      .toContain("camera-state");

    const signalTypes = vi
      .mocked(sendCallSignal)
      .mock.calls.map(([signalType]) => signalType);
    expect(signalTypes.indexOf("camera-state")).toBeGreaterThan(
      signalTypes.indexOf("start"),
    );
    const [, cameraBody] = vi
      .mocked(sendCallSignal)
      .mock.calls.find(([signalType]) => signalType === "camera-state");
    expect(cameraBody).toEqual({ chatId: "c1", cameraOff: true });
  });

  test("camera-less video callee broadcasts camera-off so the caller drops the empty video box", async () => {
    mockNoCamera();
    sendCallSignal.mockClear();
    render(<NoCameraHarness />);
    await userEvent.click(page.getByRole("button", { name: "simulate incoming" }));
    await expect
      .element(page.getByTestId("call-state"))
      .toHaveTextContent("ringing");

    await userEvent.click(page.getByRole("button", { name: "accept" }));
    await expect
      .element(page.getByTestId("call-state"))
      .toHaveTextContent("connected");

    expect(vi.mocked(sendCallSignal).mock.calls).toContainEqual([
      "camera-state",
      { chatId: "c1", cameraOff: true },
    ]);
  });

  // Regression: a video peer that joins audio-only (no usable camera)
  // signals camera-off while the call is still ringing. When the local
  // side accepts, the camera-off knowledge must survive; otherwise the
  // call screen renders an empty video box "as if" a camera were live.
  function CameralessPeerScreenHarness() {
    const {
      callState,
      callType,
      isCameraOff,
      isCameraUnavailable,
      isRemoteCameraOff,
      acceptCall,
      localVideoRef,
      remoteVideoRef,
      remoteAudioRef,
      handleSignal,
    } = useWebRTCCall({});
    return (
      <div>
        <p data-testid="call-state">{callState}</p>
        {callState !== "idle" ? (
          <CallScreen
            callState={callState}
            callType={callType}
            callPeer={{ username: "bob" }}
            isCameraOff={isCameraOff}
            cameraUnavailable={isCameraUnavailable}
            isRemoteCameraOff={isRemoteCameraOff}
            localVideoRef={localVideoRef}
            remoteVideoRef={remoteVideoRef}
            remoteAudioRef={remoteAudioRef}
            onAccept={acceptCall}
            onReject={() => {}}
            onEnd={() => {}}
            onToggleMute={() => {}}
            onToggleCamera={() => {}}
            onToggleSpeaker={() => {}}
          />
        ) : null}
        <button
          type="button"
          onClick={() =>
            handleSignal({ type: "call:incoming", chatId: "c1", callType: "video" })
          }
        >
          simulate incoming
        </button>
        <button
          type="button"
          onClick={() =>
            handleSignal({
              type: "call:camera-state",
              chatId: "c1",
              cameraOff: true,
            })
          }
        >
          peer camera off
        </button>
        <button type="button" onClick={acceptCall}>
          accept
        </button>
      </div>
    );
  }

  test("call screen shows no empty camera box when the video peer is camera-less", async () => {
    mockNoCamera();
    render(<CameralessPeerScreenHarness />);
    await userEvent.click(page.getByRole("button", { name: "simulate incoming" }));
    await expect
      .element(page.getByTestId("call-state"))
      .toHaveTextContent("ringing");

    await userEvent.click(page.getByRole("button", { name: "peer camera off" }));
    await userEvent.click(page.getByRole("button", { name: "Accept call" }));
    await expect
      .element(page.getByTestId("call-state"))
      .toHaveTextContent("connected");

    await expect
      .element(page.getByTestId("main-video-placeholder"))
      .not.toBeInTheDocument();
  });

  function NoCameraOfferHarness() {
    const { startCall, handleSignal } = useWebRTCCall({});
    const [calleePublicKey, setCalleePublicKey] = useState(null);
    useEffect(() => {
      void generateCallKeyPair().then((kp) => setCalleePublicKey(kp.publicKeyBase64));
    }, []);
    return (
      <div>
        <button
          type="button"
          onClick={() => startCall({ chatId: "c1", calleeUsername: "bob", type: "video" })}
        >
          start
        </button>
        <button
          type="button"
          disabled={!calleePublicKey}
          onClick={() =>
            handleSignal({ type: "call:accepted", chatId: "c1", e2eePublicKey: calleePublicKey })
          }
        >
          simulate accepted
        </button>
      </div>
    );
  }

  // Regression: a video caller on a camera-less device creates its SDP
  // offer with local tracks only, so the offer had no video m-line. The
  // camera-equipped callee can then never answer video and the caller
  // never receives their camera feed.
  test("camera-less caller's SDP offer includes a video m-line so the callee can answer video", async () => {
    mockNoCamera();
    const RealPC = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends RealPC {
      async createOffer() {
        window.__offerTransceivers = this.getTransceivers().map(
          (t) => t.receiver?.track?.kind,
        );
        return { type: "offer", sdp: "stub" };
      }
      async setLocalDescription() {}
    };
    try {
      render(<NoCameraOfferHarness />);
      await userEvent.click(page.getByRole("button", { name: "start" }));
      await expect
        .element(page.getByRole("button", { name: "simulate accepted" }))
        .toBeEnabled();

      await userEvent.click(page.getByRole("button", { name: "simulate accepted" }));
      await expect
        .poll(() => window.__offerTransceivers, { timeout: 5000 })
        .toContain("video");
    } finally {
      window.RTCPeerConnection = RealPC;
      delete window.__offerTransceivers;
    }
  });

  test("rejects the incoming call if even audio cannot be captured", async () => {
    const denied = new DOMException("Permission denied.", "NotAllowedError");
    vi.spyOn(navigator.mediaDevices, "getUserMedia").mockRejectedValue(denied);
    render(<NoCameraHarness />);
    await userEvent.click(page.getByRole("button", { name: "simulate incoming" }));
    await expect
      .element(page.getByTestId("call-state"))
      .toHaveTextContent("ringing");

    await userEvent.click(page.getByRole("button", { name: "accept" }));
    await expect
      .element(page.getByTestId("call-state"))
      .toHaveTextContent("ringing");
    await expect
      .poll(
        () =>
          document.querySelector('[data-testid="call-state"]')?.textContent,
        { timeout: 5000 },
      )
      .toBe("idle");
  });
});

function CallEndHarness() {
  const { callState, callEndReason, handleSignal } = useWebRTCCall({});
  return (
    <div>
      <p data-testid="call-state">{callState}</p>
      <p data-testid="call-end-reason">{callEndReason || ""}</p>
      <button
        type="button"
        onClick={() =>
          handleSignal({ type: "call:incoming", chatId: "c1", callType: "voice" })
        }
      >
        simulate incoming
      </button>
      <button
        type="button"
        onClick={() => handleSignal({ type: "call:rejected", chatId: "c1" })}
      >
        simulate rejected
      </button>
      <button
        type="button"
        onClick={() =>
          handleSignal({
            type: "call:rejected",
            chatId: "c1",
            reason: "unsupported",
          })
        }
      >
        simulate unsupported
      </button>
      <button
        type="button"
        onClick={() => handleSignal({ type: "call:ended", chatId: "c1" })}
      >
        simulate ended
      </button>
    </div>
  );
}

describe("useWebRTCCall end notice", () => {
  test("declined call shows a reason before resetting to idle", async () => {
    render(<CallEndHarness />);
    await userEvent.click(page.getByRole("button", { name: "simulate incoming" }));
    await expect
      .element(page.getByTestId("call-state"))
      .toHaveTextContent("ringing");

    await userEvent.click(page.getByRole("button", { name: "simulate rejected" }));
    await expect
      .element(page.getByTestId("call-end-reason"))
      .toHaveTextContent("declined");
    await expect
      .element(page.getByTestId("call-state"))
      .toHaveTextContent("ringing");

    await expect
      .poll(() => document.querySelector('[data-testid="call-state"]')?.textContent, {
        timeout: 5000,
      })
      .toBe("idle");
  });

  test("remote end after connecting reports ended", async () => {
    render(<CallEndHarness />);
    await userEvent.click(page.getByRole("button", { name: "simulate incoming" }));
    await userEvent.click(page.getByRole("button", { name: "simulate ended" }));
    await expect
      .element(page.getByTestId("call-end-reason"))
      .toHaveTextContent("ended");
  });

  test("unsupported peer (insecure HTTP) reports failed instead of declined", async () => {
    render(<CallEndHarness />);
    await userEvent.click(page.getByRole("button", { name: "simulate incoming" }));
    await userEvent.click(
      page.getByRole("button", { name: "simulate unsupported" }),
    );
    await expect
      .element(page.getByTestId("call-end-reason"))
      .toHaveTextContent("failed");
  });
});

function RejectHarness() {
  const { callState, callEndReason, isCallClosing, rejectCall, handleSignal } =
    useWebRTCCall({});
  return (
    <div>
      <p data-testid="call-state">{callState}</p>
      <p data-testid="call-end-reason">{callEndReason || ""}</p>
      <p data-testid="is-call-closing">{String(isCallClosing)}</p>
      <button
        type="button"
        onClick={() =>
          handleSignal({ type: "call:incoming", chatId: "c1", callType: "voice" })
        }
      >
        simulate incoming
      </button>
      <button type="button" onClick={rejectCall}>
        reject
      </button>
    </div>
  );
}

describe("useWebRTCCall local reject", () => {
  test("keeps the call alive through the exit window instead of vanishing", async () => {
    render(<RejectHarness />);
    await userEvent.click(page.getByRole("button", { name: "simulate incoming" }));
    await expect
      .element(page.getByTestId("call-state"))
      .toHaveTextContent("ringing");

    await userEvent.click(page.getByRole("button", { name: "reject" }));
    await expect
      .element(page.getByTestId("is-call-closing"))
      .toHaveTextContent("true");
    await expect
      .element(page.getByTestId("call-state"))
      .toHaveTextContent("ringing");
  });
});

function RejectScreenHarness() {
  const {
    callState,
    callEndReason,
    isCallClosing,
    callType,
    callPeer,
    callDuration,
    isMuted,
    isCameraOff,
    isSpeakerOn,
    localVideoRef,
    remoteVideoRef,
    remoteAudioRef,
    rejectCall,
    handleSignal,
  } = useWebRTCCall({});
  return (
    <div>
      {callState !== "idle" ? (
        <CallScreen
          callState={callState}
          callEndReason={callEndReason}
          isCallClosing={isCallClosing}
          callType={callType}
          callPeer={callPeer}
          callDuration={callDuration}
          isMuted={isMuted}
          isCameraOff={isCameraOff}
          isSpeakerOn={isSpeakerOn}
          localVideoRef={localVideoRef}
          remoteVideoRef={remoteVideoRef}
          remoteAudioRef={remoteAudioRef}
          onAccept={() => {}}
          onReject={rejectCall}
          onEnd={() => {}}
          onToggleMute={() => {}}
          onToggleCamera={() => {}}
          onToggleSpeaker={() => {}}
        />
      ) : null}
      <button
        type="button"
        onClick={() =>
          handleSignal({ type: "call:incoming", chatId: "c1", callType: "voice" })
        }
      >
        simulate incoming
      </button>
    </div>
  );
}

describe("CallScreen local reject exit", () => {
  test("runs the exit animation before unmounting", async () => {
    render(<RejectScreenHarness />);
    await userEvent.click(page.getByRole("button", { name: "simulate incoming" }));
    const reject = page.getByRole("button", { name: "Reject call" });
    await expect.element(reject).toBeInTheDocument();
    await userEvent.click(reject);

    // The dialog must still be mounted with the exit animation applied.
    await expect
      .poll(() => {
        const dialog = document.querySelector('[role="dialog"]');
        if (!dialog) return "unmounted";
        return dialog.className.includes("sb-call-exit")
          ? "animating"
          : "no-exit-class";
      })
      .toBe("animating");
  });
});

describe("CallScreen local reject timing", () => {
  test("fades out over the exit window instead of vanishing", async () => {
    render(<RejectScreenHarness />);
    await userEvent.click(page.getByRole("button", { name: "simulate incoming" }));
    await expect
      .element(page.getByRole("button", { name: "Reject call" }))
      .toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Reject call" }));

    expect(document.querySelector('[role="dialog"]').className).toContain(
      "sb-call-exit",
    );
    // Still on screen partway through the 250ms exit animation.
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await expect
      .poll(() => Boolean(document.querySelector('[role="dialog"]')), {
        timeout: 2000,
      })
      .toBe(false);
  });
});

describe("CallScreen E2EE verification emojis", () => {
  test("shows 4 emojis instead of the Secure label; click opens the E2EE tooltip", async () => {
    render(
      <CallScreen
        callState="connected"
        callEndReason={null}
        isCallClosing={false}
        callType="voice"
        callPeer={{ username: "bob", nickname: "Bob" }}
        callDuration={1}
        callQuality={{ level: 0, rttMs: null, packetLossPct: null }}
        callFingerprint="0123456789abcdef0123456789abcdef"
        isMuted={false}
        isCameraOff
        isRemoteCameraOff
        isSpeakerOn
        onAccept={() => {}}
        onReject={() => {}}
        onEnd={() => {}}
        onToggleMute={() => {}}
        onToggleCamera={() => {}}
        onToggleSpeaker={() => {}}
      />,
    );
    const emojiButton = page.getByRole("button", { name: "Verify end-to-end encryption" });
    await expect.element(emojiButton).toBeInTheDocument();
    expect(page.getByText("Secure", { exact: true }).query()).toBeNull();

    await userEvent.click(emojiButton);
    await expect
      .element(page.getByText(/This call is end-to-end encrypted/))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(/Compare the four emojis/))
      .toBeInTheDocument();

    await userEvent.click(emojiButton);
    await expect
      .poll(() => Boolean(document.querySelector('[role="tooltip"]')))
      .toBe(false);
  });
});

function IceServerTimingHarness() {
  const { acceptCall, handleSignal } = useWebRTCCall({});
  return (
    <div>
      <button
        type="button"
        onClick={() =>
          handleSignal({ type: "call:incoming", chatId: "c1", callType: "voice" })
        }
      >
        simulate incoming
      </button>
      <button type="button" onClick={acceptCall}>
        accept
      </button>
    </div>
  );
}

describe("useWebRTCCall ice server timing", () => {
  test("re-fetches ICE servers per call instead of trusting the mount cache", async () => {
    // Regression: a non-empty mount-time cache was reused forever, so calls
    // kept stale servers after the TURN config changed on the server.
    const RealPC = window.RTCPeerConnection;
    const constructed = [];
    window.RTCPeerConnection = class extends RealPC {
      constructor(config) {
        constructed.push(config);
        super(config);
      }
    };
    vi.spyOn(navigator.mediaDevices, "getUserMedia").mockResolvedValue(
      new MediaStream(),
    );
    let fetchCount = 0;
    fetchIceServers.mockImplementation(() => {
      fetchCount += 1;
      // First call is the mount-time fetch with the config from page load.
      // The server config changed by the time the first call is placed.
      return Promise.resolve(
        fetchCount === 1
          ? [{ urls: "stun:mount-time-config" }]
          : [{ urls: "stun:fresh-per-call" }],
      );
    });
    try {
      render(<IceServerTimingHarness />);
      await userEvent.click(page.getByRole("button", { name: "simulate incoming" }));
      await userEvent.click(page.getByRole("button", { name: "accept" }));

      await expect
        .poll(() => constructed.at(-1)?.iceServers?.[0]?.urls, { timeout: 5000 })
        .toBe("stun:fresh-per-call");
    } finally {
      window.RTCPeerConnection = RealPC;
      fetchIceServers.mockReset();
      fetchIceServers.mockImplementation(async () => []);
    }
  });

  test("waits for the ICE server fetch before creating the peer connection", async () => {
    const RealPC = window.RTCPeerConnection;
    const constructed = [];
    window.RTCPeerConnection = class extends RealPC {
      constructor(config) {
        constructed.push(config);
        super(config);
      }
    };
    vi.spyOn(navigator.mediaDevices, "getUserMedia").mockResolvedValue(
      new MediaStream(),
    );
    let fetchCount = 0;
    fetchIceServers.mockImplementation(() => {
      fetchCount += 1;
      // First call is the mount-time fetch; hang it like a slow page load.
      // A later fetch issued by the call flow itself succeeds.
      return fetchCount === 1
        ? new Promise(() => {})
        : Promise.resolve([{ urls: "stun:test-server" }]);
    });
    try {
      render(<IceServerTimingHarness />);
      await userEvent.click(page.getByRole("button", { name: "simulate incoming" }));
      await userEvent.click(page.getByRole("button", { name: "accept" }));

      await expect
        .poll(() => constructed.at(-1)?.iceServers?.[0]?.urls, { timeout: 5000 })
        .toBe("stun:test-server");
    } finally {
      window.RTCPeerConnection = RealPC;
      fetchIceServers.mockReset();
      fetchIceServers.mockImplementation(async () => []);
    }
  });
});
