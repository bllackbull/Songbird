import { memo, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  Mic,
  Video,
  Phone,
  MicOff,
  VideoOff,
  Volume2,
  VolumeX,
  Lock,
  Maximize,
  Minimize,
  ScreenShare,
  ScreenShareOff,
  SignalHigh,
  SignalMedium,
  SignalLow,
  SignalZero,
  SwitchCamera,
} from "../../icons/lucide.js";
import Avatar from "../common/Avatar.jsx";
import Tooltip from "../common/Tooltip.jsx";
import UserRoleBadge from "../common/UserRoleBadge.jsx";
import VerifiedBadge from "../common/VerifiedBadge.jsx";
import { getAvatarInitials } from "../../utils/avatarInitials.js";
import { hasPersian } from "../../utils/fontUtils.js";
import { useMobileViewport } from "../../hooks/chat/useMobileViewport.js";
import { emojisForFingerprint } from "../../crypto/callE2ee.js";

function formatDuration(seconds) {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

const SIGNAL_LEVELS = {
  1: { Icon: SignalZero, color: "text-red-400", name: "Bad" },
  2: { Icon: SignalLow, color: "text-yellow-400", name: "Medium" },
  3: { Icon: SignalMedium, color: "text-emerald-400", name: "Good" },
  4: { Icon: SignalHigh, color: "text-emerald-300", name: "Excellent" },
};

function SignalIndicator({ quality }) {
  const level = quality?.level ?? 0;
  const entry = SIGNAL_LEVELS[level];
  const parts = [];
  if (Number.isFinite(quality?.rttMs)) parts.push(`${Math.round(quality.rttMs)}ms ping`);
  if (Number.isFinite(quality?.packetLossPct))
    parts.push(`${quality.packetLossPct.toFixed(1)}% loss`);
  const label = entry
    ? `Connection ${entry.name.toLowerCase()}${parts.length ? ` — ${parts.join(", ")}` : ""}`
    : "Measuring connection…";
  return (
    <Tooltip label={label}>
      <span
        className="relative inline-flex -translate-y-[2px]"
        role="img"
        aria-label={entry ? `Connection: ${entry.name}` : "Connection: measuring"}
      >
        <SignalHigh size={22} className="text-white/20" />
        {entry ? (
          <span className="absolute inset-0 inline-flex" aria-hidden="true">
            <entry.Icon size={22} className={entry.color} />
          </span>
        ) : null}
      </span>
    </Tooltip>
  );
}

export const CallScreen = memo(function CallScreen({
  callState,
  callEndReason,
  isCallClosing,
  callType,
  callPeer,
  callDuration,
  callQuality,
  callFingerprint,
  isMuted,
  isCameraOff,
  cameraUnavailable = false,
  isRemoteCameraOff,
  isSpeakerOn,
  isScreenSharing = false,
  isRemoteScreenSharing = false,
  isScreenAudioMuted = false,
  screenShareSupported = false,
  screenShareEnabled = true,
  canFlipCamera = false,
  onFlipCamera,
  localVideoRef,
  remoteVideoRef,
  remoteAudioRef,
  screenAudioRef,
  screenAudioStreamRef,
  onAccept,
  onReject,
  onEnd,
  onToggleMute,
  onToggleCamera,
  onToggleSpeaker,
  onToggleScreenShare,
  onToggleScreenAudio,
  minimized: controlledMinimized,
  onMinimizeChange,
}) {
  const [internalMinimized, setInternalMinimized] = useState(false);
  const [showEmojiInfo, setShowEmojiInfo] = useState(false);
  const [isSlidingOut, setIsSlidingOut] = useState(false);
  const slideOutTimerRef = useRef(null);
  const minimized =
    controlledMinimized !== undefined ? controlledMinimized : internalMinimized;
  const setMinimized = useCallback(
    (val) => {
      setInternalMinimized(val);
      onMinimizeChange?.(val);
    },
    [onMinimizeChange],
  );

  const [position, setPosition] = useState(null);
  const [isDragging, setIsDragging] = useState(false);
  const [restoredFromPip, setRestoredFromPip] = useState(false);
  const [pipOriginStyle, setPipOriginStyle] = useState(undefined);
  const [remoteAspect, setRemoteAspect] = useState(3 / 4);
  const [localAspect, setLocalAspect] = useState(3 / 4);
  const { isMobileViewport } = useMobileViewport();
  const boxRef = useRef(null);
  const isDraggingRef = useRef(false);
  const remoteStreamRef = useRef(null);
  const localStreamRef = useRef(null);
  const stageRef = useRef(null);
  const remoteVideoNodeRef = useRef(null);
  const [isStageFullscreen, setIsStageFullscreen] = useState(false);

  const isVideo = callType === "video";
  const remoteCameraOff =
    isRemoteCameraOff === undefined ? !isVideo : isRemoteCameraOff;
  // While sharing, the camera is not being sent, so its preview is hidden.
  const localOn = !isCameraOff && !isScreenSharing;
  // A shared screen arrives on the remote video track even when the peer's
  // camera is off.
  const remoteOn = !remoteCameraOff || isRemoteScreenSharing;
  const screenShareLocked = !screenShareEnabled;
  const canShareScreen =
    screenShareSupported && screenShareEnabled && typeof onToggleScreenShare === "function";
  const isConnected = callState === "connected";
  const bothOn = isConnected && localOn && remoteOn;
  const pipSizing =
    localAspect >= 1
      ? "w-[45%] max-w-44 md:w-80 md:max-w-80"
      : "w-[28%] max-w-32 md:w-52 md:max-w-52";
  const peerName = callPeer?.nickname || callPeer?.username || "Unknown";
  const peerInitials = getAvatarInitials(peerName);
  const peerColor = callPeer?.color || "#10b981";
  const fingerprintEmojis = emojisForFingerprint(callFingerprint);
  const peerVerified = Boolean(callPeer?.verified ?? callPeer?.user_verified);
  const peerRole = callPeer?.role || callPeer?.user_role || null;

  const isEnding = Boolean(callEndReason);
  const endLabel =
    callEndReason === "declined"
      ? "Call declined"
      : callEndReason === "failed"
        ? "Call failed"
        : "Call ended";

  // Reset minimized state and dragged position if call disconnects
  useEffect(() => {
    if (callState !== "connected" || isEnding) {
      setRestoredFromPip(false);
      setPipOriginStyle(undefined);
      setMinimized(false);
      setPosition(null);
    }
  }, [callState, isEnding, setMinimized]);

  // Follows every way out of fullscreen, including the browser's Esc key.
  useEffect(() => {
    const handleChange = () => {
      setIsStageFullscreen(
        Boolean(stageRef.current) &&
          document.fullscreenElement === stageRef.current,
      );
    };
    document.addEventListener("fullscreenchange", handleChange);
    return () => document.removeEventListener("fullscreenchange", handleChange);
  }, []);

  // Nothing is left to watch once the peer stops sharing or the call ends.
  const canFullscreenShare = isRemoteScreenSharing && !isEnding;
  useEffect(() => {
    if (canFullscreenShare) return;
    if (stageRef.current && document.fullscreenElement === stageRef.current) {
      void document.exitFullscreen().catch(() => {});
    }
  }, [canFullscreenShare]);

  const toggleStageFullscreen = () => {
    const stage = stageRef.current;
    if (!stage) return;
    if (document.fullscreenElement === stage) {
      void document.exitFullscreen().catch(() => {});
    } else if (typeof stage.requestFullscreen === "function") {
      void stage.requestFullscreen().catch(() => {});
    } else {
      // iPhone Safari can only put a video element in fullscreen.
      remoteVideoNodeRef.current?.webkitEnterFullscreen?.();
    }
  };

  // Prevent body scroll only while call screen is in fullscreen mode
  useEffect(() => {
    if (minimized) {
      document.body.style.overflow = "";
      return;
    }
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = "";
    };
  }, [minimized]);

  // Clamp and anchor dragged box to its corner on window resize
  useEffect(() => {
    if (!position) return;
    const handleResize = () => {
      setPosition((prev) => {
        if (!prev) return null;
        const CORNER_MARGIN = 24;
        const rect = boxRef.current?.getBoundingClientRect();
        const width = rect?.width ?? 176;
        const height = rect?.height ?? 235;
        const cornerRight = Math.max(
          CORNER_MARGIN,
          window.innerWidth - width - CORNER_MARGIN,
        );
        const cornerBottom = Math.max(
          CORNER_MARGIN,
          window.innerHeight - height - CORNER_MARGIN,
        );
        return {
          x: prev.x < window.innerWidth / 2 ? CORNER_MARGIN : cornerRight,
          y: prev.y < window.innerHeight / 2 ? CORNER_MARGIN : cornerBottom,
        };
      });
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [position]);

  // Maintain active media stream references so switching between fullscreen
  // and floating PiP doesn't lose audio/video feeds.
  const trackVideoAspect = (node, set) => {
    const update = () => {
      if (node.videoWidth && node.videoHeight)
        set(node.videoWidth / node.videoHeight);
    };
    node.addEventListener("loadedmetadata", update);
    node.addEventListener("resize", update);
    update();
  };

  const handleRemoteVideoRef = (node) => {
    remoteVideoNodeRef.current = node;
    if (remoteVideoRef) {
      if (typeof remoteVideoRef === "function") {
        remoteVideoRef(node);
      } else {
        if (remoteVideoRef.current?.srcObject) {
          remoteStreamRef.current = remoteVideoRef.current.srcObject;
        }
        remoteVideoRef.current = node;
      }
    }
    if (node) {
      if (remoteStreamRef.current && node.srcObject !== remoteStreamRef.current) {
        node.srcObject = remoteStreamRef.current;
      }
      node.muted = !isSpeakerOn;
      node.play?.().catch(() => {});
      trackVideoAspect(node, setRemoteAspect);
    }
  };
  const handleRemoteAudioRef = (node) => {
    if (remoteAudioRef) {
      if (typeof remoteAudioRef === "function") {
        remoteAudioRef(node);
      } else {
        if (remoteAudioRef.current?.srcObject) {
          remoteStreamRef.current = remoteAudioRef.current.srcObject;
        }
        remoteAudioRef.current = node;
      }
    }
    if (node) {
      if (remoteStreamRef.current && node.srcObject !== remoteStreamRef.current) {
        node.srcObject = remoteStreamRef.current;
      }
      node.muted = !isSpeakerOn;
      node.play?.().catch(() => {});
    }
  };

  // Re-attaches the shared-screen audio stream whenever its element mounts.
  const handleScreenAudioRef = (node) => {
    if (!node) return;
    if (screenAudioRef && typeof screenAudioRef === "object") {
      screenAudioRef.current = node;
    }
    if (
      screenAudioStreamRef?.current &&
      node.srcObject !== screenAudioStreamRef.current
    ) {
      node.srcObject = screenAudioStreamRef.current;
    }
    node.muted = !isSpeakerOn || isScreenAudioMuted;
    node.play?.().catch(() => {});
  };

  const handleLocalVideoRef = (node) => {
    if (localVideoRef) {
      if (typeof localVideoRef === "function") {
        localVideoRef(node);
      } else {
        if (localVideoRef.current?.srcObject) {
          localStreamRef.current = localVideoRef.current.srcObject;
        }
        localVideoRef.current = node;
      }
    }
    if (node) {
      if (localStreamRef.current && node.srcObject !== localStreamRef.current) {
        node.srcObject = localStreamRef.current;
      }
      node.play?.().catch(() => {});
      trackVideoAspect(node, setLocalAspect);
    }
  };

  const handlePointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    const box = boxRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = rect.left;
    const origY = rect.top;
    const rectWidth = rect.width;
    const rectHeight = rect.height;
    let moved = false;
    let currentX = origX;
    let currentY = origY;

    const onPointerMove = (moveEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (!moved && Math.hypot(dx, dy) > 4) {
        moved = true;
        isDraggingRef.current = true;
        setIsDragging(true);
      }
      if (moved) {
        const maxX = Math.max(0, window.innerWidth - rectWidth);
        const maxY = Math.max(0, window.innerHeight - rectHeight);
        currentX = Math.min(Math.max(0, origX + dx), maxX);
        currentY = Math.min(Math.max(0, origY + dy), maxY);
        setPosition({ x: currentX, y: currentY });
      }
    };

    const onPointerUp = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      if (moved) {
        setIsDragging(false);

        // Always snap to the nearest corner on release
        const CORNER_MARGIN = 24;
        const cornerLeft = CORNER_MARGIN;
        const cornerRight = Math.max(
          CORNER_MARGIN,
          window.innerWidth - rectWidth - CORNER_MARGIN,
        );
        const cornerTop = CORNER_MARGIN;
        const cornerBottom = Math.max(
          CORNER_MARGIN,
          window.innerHeight - rectHeight - CORNER_MARGIN,
        );

        const snapX =
          currentX + rectWidth / 2 < window.innerWidth / 2
            ? cornerLeft
            : cornerRight;
        const snapY =
          currentY + rectHeight / 2 < window.innerHeight / 2
            ? cornerTop
            : cornerBottom;

        setPosition({ x: snapX, y: snapY });

        setTimeout(() => {
          isDraggingRef.current = false;
        }, 50);
      }
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
  };

  const handleBoxClick = () => {
    if (isDraggingRef.current) return;
    const box = boxRef.current;
    if (box) {
      const rect = box.getBoundingClientRect();
      const targetDeltaX = rect.left + rect.width / 2 - window.innerWidth / 2;
      const targetDeltaY = rect.top + rect.height / 2 - window.innerHeight / 2;
      setPipOriginStyle({
        "--pip-origin-x": `${targetDeltaX}px`,
        "--pip-origin-y": `${targetDeltaY}px`,
      });
    } else {
      setPipOriginStyle(undefined);
    }
    setRestoredFromPip(true);
    setMinimized(false);
  };

  const ringtoneRef = useRef(null);

  // Play ringtone while calling / ringing, stop on connected / ending / unmount
  useEffect(() => {
    if (isEnding || (callState !== "calling" && callState !== "ringing")) {
      ringtoneRef.current?.pause();
      ringtoneRef.current = null;
      return;
    }
    const audio = new Audio("/sounds/ringtone.mp3");
    audio.loop = true;
    ringtoneRef.current = audio;
    void audio.play().catch(() => {});
    return () => {
      audio.pause();
      if (ringtoneRef.current === audio) ringtoneRef.current = null;
    };
  }, [callState, isEnding]);

  // Play hangup sound once when the call ends, declined or failed
  useEffect(() => {
    if (!isEnding) return;
    const audio = new Audio("/sounds/hangup.mp3");
    void audio.play().catch(() => {});
    return () => {
      audio.pause();
    };
  }, [isEnding]);

  const stateLabel = isEnding
    ? endLabel
    : callState === "calling"
      ? "Calling..."
      : callState === "ringing"
        ? "Incoming call"
        : callState === "connected"
          ? formatDuration(callDuration)
          : "";
  const stateLabelColor = isEnding ? "text-red-400" : "text-emerald-400";
  // Controls stay mounted while the end notice shows, but are inert.
  const controlState = isEnding
    ? "opacity-40 cursor-not-allowed"
    : "cursor-pointer";

  // Back button: slide the call screen out to the right (like closing a
  // chat on mobile), then shrink to the floating PiP box.
  useEffect(
    () => () => {
      if (slideOutTimerRef.current) clearTimeout(slideOutTimerRef.current);
    },
    [],
  );
  const handleBack = () => {
    if (isEnding || isSlidingOut) return;
    setShowEmojiInfo(false);
    setIsSlidingOut(true);
    slideOutTimerRef.current = setTimeout(() => {
      setRestoredFromPip(false);
      setPipOriginStyle(undefined);
      setPosition(null);
      setMinimized(true);
      setIsSlidingOut(false);
    }, 300);
  };

  const endButton = (
    <button
      type="button"
      onClick={onEnd}
      disabled={isEnding}
      className={`flex h-16 w-16 items-center justify-center rounded-full bg-red-500 text-white shadow-lg shadow-red-500/30 transition hover:bg-red-400 ${controlState}`}
      aria-label="End call"
    >
      <Phone size={26} className="rotate-[135deg]" />
    </button>
  );
  const secondaryControls = (
    <>
      <button
        type="button"
        onClick={onToggleSpeaker}
        disabled={isEnding}
        className={`flex h-16 w-16 items-center justify-center rounded-full transition ${controlState} ${
          isSpeakerOn
            ? "bg-white/10 text-white hover:bg-white/20"
            : "bg-white text-gray-500 hover:bg-white/90"
        }`}
        aria-label={isSpeakerOn ? "Turn speaker off" : "Turn speaker on"}
      >
        {isSpeakerOn ? <Volume2 size={26} /> : <VolumeX size={26} />}
      </button>

      <button
        type="button"
        onClick={onToggleCamera}
        disabled={isEnding || cameraUnavailable}
        className={`flex h-16 w-16 items-center justify-center rounded-full transition ${controlState} ${
          isCameraOff
            ? "bg-white text-gray-500 hover:bg-white/90"
            : "bg-white/10 text-white hover:bg-white/20"
        } ${cameraUnavailable ? "opacity-40 cursor-not-allowed" : ""}`}
        aria-disabled={cameraUnavailable || undefined}
        aria-label={isCameraOff ? "Turn camera on" : "Turn camera off"}
      >
        {isCameraOff ? <VideoOff size={26} /> : <Video size={26} />}
      </button>

      <button
        type="button"
        onClick={onToggleScreenShare}
        disabled={isEnding || !canShareScreen}
        className={`flex h-16 w-16 items-center justify-center rounded-full transition ${controlState} ${
          isScreenSharing
            ? "bg-white text-gray-500 hover:bg-white/90"
            : "bg-white/10 text-white hover:bg-white/20"
        } ${canShareScreen ? "" : "opacity-40 cursor-not-allowed"}`}
        aria-disabled={!canShareScreen || undefined}
        aria-label={isScreenSharing ? "Stop sharing screen" : "Share screen"}
        aria-pressed={isScreenSharing}
        title={
          screenShareLocked
            ? "Screen sharing is disabled"
            : canShareScreen
              ? undefined
              : "Screen sharing is not supported on this device"
        }
      >
        {isScreenSharing ? (
          <ScreenShareOff size={26} />
        ) : (
          <ScreenShare size={26} />
        )}
      </button>

      <button
        type="button"
        onClick={onToggleMute}
        disabled={isEnding}
        className={`flex h-16 w-16 items-center justify-center rounded-full transition ${controlState} ${
          isMuted
            ? "bg-white text-gray-500 hover:bg-white/90"
            : "bg-white/10 text-white hover:bg-white/20"
        }`}
        aria-label={isMuted ? "Unmute" : "Mute"}
      >
        {isMuted ? <MicOff size={26} /> : <Mic size={26} />}
      </button>
    </>
  );

  return createPortal(
    minimized && !isEnding ? (
      <div
        ref={boxRef}
        data-testid="floating-call-box"
        role="button"
        tabIndex={0}
        aria-label="Return to call"
        title="Click to expand"
        onPointerDown={handlePointerDown}
        onClick={handleBoxClick}
        className={`fixed z-[9999] sb-pip-enter select-none touch-none ${
          remoteAspect >= 1 ? "w-48 sm:w-64" : "w-36 sm:w-44"
        } rounded-2xl border-2 border-white/20 shadow-2xl overflow-hidden bg-slate-900 cursor-grab active:cursor-grabbing ${
          isDragging
            ? "transition-none"
            : "transition-[left,top] duration-200 ease-out"
        } ${position ? "" : "top-6 right-6"}`}
        style={{
          aspectRatio: `${remoteAspect}`,
          ...(position ? { left: `${position.x}px`, top: `${position.y}px` } : {}),
        }}
      >
        {remoteOn ? (
          <video
            ref={handleRemoteVideoRef}
            autoPlay
            playsInline
            aria-label="Remote video"
            className="h-full w-full object-cover pointer-events-none"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-b from-slate-800 to-slate-900 p-3 select-none pointer-events-none">
            <Avatar
              src={callPeer?.avatar || ""}
              alt={peerName}
              name={peerName}
              color={peerColor}
              initials={peerInitials}
              className="h-16 w-16 text-xl shadow-lg"
            />
            <div className="mt-2 flex max-w-[90%] items-center justify-center gap-0.5 min-w-0">
              <span
                className={`truncate text-xs font-semibold text-white/90 ${
                  hasPersian(peerName) ? "font-fa sb-fa-baseline-fix" : ""
                }`}
                dir="auto"
              >
                {peerName}
              </span>
              {Boolean(peerVerified) && <VerifiedBadge size={13} />}
              <UserRoleBadge role={peerRole} size={13} />
            </div>
          </div>
        )}
        {!remoteOn ? (
          <audio ref={handleRemoteAudioRef} autoPlay playsInline className="hidden" />
        ) : null}
        <audio ref={handleScreenAudioRef} autoPlay playsInline className="hidden" />
      </div>
    ) : (
      <div
        className={`fixed inset-0 z-[9999] flex items-center justify-center ${
          isConnected ? "" : "md:bg-black/45 md:px-5"
        } ${restoredFromPip ? "sb-backdrop-enter" : ""} ${
          isCallClosing ? "sb-call-exit-backdrop" : ""
        }`}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Call"
          className={`relative flex h-full w-full flex-col items-center justify-between overflow-hidden bg-gradient-to-b from-slate-900 via-slate-800 to-slate-900 ${
            isConnected
              ? "md:rounded-none"
              : "md:aspect-square md:h-auto md:w-[400px] md:rounded-3xl md:shadow-xl"
          } ${
            restoredFromPip ? "sb-call-modal-enter" : ""
          } ${isCallClosing ? "sb-call-exit" : ""} ${
            isSlidingOut ? "sb-call-slide-out" : ""
          }`}
          style={restoredFromPip ? pipOriginStyle : undefined}
        >
        {isConnected && !remoteOn ? (
          <audio ref={handleRemoteAudioRef} autoPlay playsInline className="hidden" />
        ) : null}
        {isConnected ? (
          <audio ref={handleScreenAudioRef} autoPlay playsInline className="hidden" />
        ) : null}

        {/* E2EE verification emojis - very top; click for details */}
        <div className="absolute inset-x-0 top-0 z-30 flex justify-center pt-4">
          {fingerprintEmojis.length ? (
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowEmojiInfo((v) => !v)}
                aria-expanded={showEmojiInfo}
                aria-label="Verify end-to-end encryption"
                className="flex items-center gap-1 rounded-full px-2 py-1 text-xl leading-none transition hover:bg-white/10"
              >
                {fingerprintEmojis.map((emoji, i) => (
                  <span key={i} aria-hidden="true">{emoji}</span>
                ))}
              </button>
              {showEmojiInfo ? (
                <div
                  role="tooltip"
                  className="absolute left-1/2 top-full z-50 mt-2 w-64 -translate-x-1/2 rounded-xl border border-white/15 bg-slate-900/95 p-3 text-center text-xs leading-relaxed text-white shadow-xl"
                >
                  This call is end-to-end encrypted. Compare the four emojis
                  above with what {peerName} sees — if they match, no one in
                  the middle can listen in.
                </div>
              ) : null}
            </div>
          ) : (
            <Tooltip label="Peer-to-peer encrypted">
              <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400">
                <Lock size={12} />
                Secure
              </span>
            </Tooltip>
          )}
        </div>

        {/* Top section - peer info */}
        {callState === "connected" ? (
          // Spacer preserving the original header height (pt-14 + h-14 + pb-6)
          // so the video stage below keeps its exact previous size. The peer
          // avatar/name/status render centered inside the stage instead.
          <div className="relative z-20 h-[136px] w-full shrink-0">
            <Tooltip
              label="Back to chats"
              className="absolute left-6 top-[18px] z-30"
            >
              <button
                type="button"
                onClick={handleBack}
                disabled={isEnding}
                className={`inline-flex h-9 w-9 items-center justify-center rounded-full border border-emerald-500/30 bg-slate-950/80 text-emerald-200 transition hover:border-emerald-300 hover:shadow-md ${controlState}`}
                aria-label="Back to chats"
              >
                <ArrowLeft size={18} />
              </button>
            </Tooltip>
          </div>
        ) : (
        <div className="relative z-20 flex shrink-0 flex-col items-center pt-14">
          <Avatar
            src={callPeer?.avatar || ""}
            alt={peerName}
            name={peerName}
            color={peerColor}
            initials={peerInitials}
            className="h-24 w-24 text-2xl shadow-xl"
          />
          <div className="mt-4 flex max-w-[20rem] items-center justify-center gap-0.5 px-4 min-w-0">
            <h2
              className={`max-w-[20rem] truncate text-xl font-semibold text-white ${
                hasPersian(peerName) ? "font-fa sb-fa-baseline-fix" : ""
              }`}
              dir="auto"
            >
              {peerName}
            </h2>
            {Boolean(peerVerified) && <VerifiedBadge size={18} />}
            <UserRoleBadge role={peerRole} size={18} />
          </div>
          <p className="mt-1 flex items-center gap-1.5 text-sm text-white/60">
            {isVideo ? <Video size={14} /> : <Phone size={14} />}
            {isVideo ? "Video call" : "Voice call"}
          </p>
          <p className={`mt-2 text-sm font-medium ${stateLabelColor}`}>
            {stateLabel}
          </p>
        </div>
      )}

      {/* Video stage - always shown once connected; main video letterboxes
          to its stream orientation. */}
      {isConnected ? (
        <div
          ref={stageRef}
          className={`relative z-0 mx-2 min-h-0 w-[calc(100%-1rem)] flex-1 overflow-hidden [container-type:size] ${
            isStageFullscreen ? "bg-black" : "rounded-2xl"
          }`}
        >
          {/* Peer identity centered in the stage area; the remote video
              element below paints over it when video is on. */}
          {!remoteOn ? (
            <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center px-6">
              <Avatar
                src={callPeer?.avatar || ""}
                alt={peerName}
                name={peerName}
                color={peerColor}
                initials={peerInitials}
                className="h-24 w-24 text-2xl shadow-xl"
              />
              <div className="mt-4 flex max-w-[20rem] items-center justify-center gap-0.5 px-4 min-w-0">
                <h2
                  className={`max-w-[20rem] truncate text-xl font-semibold text-white ${
                    hasPersian(peerName) ? "font-fa sb-fa-baseline-fix" : ""
                  }`}
                  dir="auto"
                >
                  {peerName}
                </h2>
                {Boolean(peerVerified) && <VerifiedBadge size={18} />}
                <UserRoleBadge role={peerRole} size={18} />
              </div>
              <p
                className={`mt-1.5 flex items-center justify-center gap-1.5 text-sm font-medium ${stateLabelColor}`}
              >
                {isEnding ? null : <SignalIndicator quality={callQuality} />}
                {stateLabel}
              </p>
            </div>
          ) : null}
          <video
            ref={handleRemoteVideoRef}
            autoPlay
            playsInline
            aria-label="Remote video"
            className={
              remoteOn
                ? `absolute inset-0 h-full w-full object-contain ${
                    isStageFullscreen ? "" : "rounded-2xl"
                  }`
                : "hidden"
            }
          />
          <div
            className={
              isStageFullscreen
                ? "hidden"
                : bothOn
                  ? `absolute bottom-4 right-4 z-10 overflow-hidden rounded-xl border-2 border-white/20 shadow-lg ${pipSizing}`
                  : localOn
                    ? "absolute inset-0 h-full w-full rounded-2xl"
                    : "hidden"
            }
            style={{ aspectRatio: `${localAspect}` }}
          >
            <video
              ref={handleLocalVideoRef}
              autoPlay
              playsInline
              muted
              aria-label="Local video"
              className={
                bothOn
                  ? "absolute inset-0 h-full w-full object-cover"
                  : "h-full w-full rounded-2xl object-contain"
              }
            />
            {canFlipCamera && !isStageFullscreen ? (
              <button
                type="button"
                onClick={onFlipCamera}
                className="pointer-events-auto absolute right-3 top-3 z-10 flex h-10 w-10 cursor-pointer items-center justify-center rounded-full bg-black/55 text-white transition hover:bg-black/75"
                aria-label="Flip camera"
              >
                <SwitchCamera size={20} />
              </button>
            ) : null}
          </div>
          {canFullscreenShare ? (
            // Matches the letterboxed picture so the button sits on its corner.
            <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
              <div
                className="relative"
                style={{
                  width: `min(100cqw, calc(100cqh * ${remoteAspect}))`,
                  aspectRatio: `${remoteAspect}`,
                }}
              >
                <button
                  type="button"
                  onClick={toggleStageFullscreen}
                  className="pointer-events-auto absolute right-3 top-3 flex h-10 w-10 cursor-pointer items-center justify-center rounded-full bg-black/55 text-white transition hover:bg-black/75"
                  aria-label={isStageFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
                >
                  {isStageFullscreen ? <Minimize size={20} /> : <Maximize size={20} />}
                </button>
                {/* Mute the audio riding the shared screen, not the mic. */}
                <button
                  type="button"
                  onClick={onToggleScreenAudio}
                  disabled={isEnding}
                  className={`pointer-events-auto absolute left-3 top-3 flex h-10 w-10 cursor-pointer items-center justify-center rounded-full bg-black/55 text-white transition hover:bg-black/75 ${controlState}`}
                  aria-label={isScreenAudioMuted ? "Unmute screen audio" : "Mute screen audio"}
                  aria-pressed={isScreenAudioMuted}
                >
                  {isScreenAudioMuted ? <VolumeX size={20} /> : <Volume2 size={20} />}
                </button>
              </div>
            </div>
          ) : null}
          {(isScreenSharing || isRemoteScreenSharing) && !isStageFullscreen ? (
            <div
              role="status"
              className="absolute left-1/2 top-3 z-20 inline-flex max-w-full -translate-x-1/2 items-center gap-1.5 truncate rounded-full bg-black/55 px-3 py-1 text-xs font-medium text-white whitespace-nowrap"
            >
              <ScreenShare size={14} className="text-emerald-400" />
              {isScreenSharing
                ? "You're sharing your screen"
                : `${peerName} is sharing their screen`}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Controls */}
      <div
        className={`relative z-20 flex shrink-0 flex-col items-center gap-6 ${
          callState === "connected" ? "pb-8 pt-6" : "pb-48 md:pb-12"
        }`}
      >
        {/* Incoming call: accept + reject with wide gap */}
        {callState === "ringing" ? (
          <div className="flex items-center gap-24">
            <button
              type="button"
              onClick={onAccept}
              disabled={isEnding}
              className={`flex h-16 w-16 items-center justify-center rounded-full bg-emerald-500 text-white shadow-lg shadow-emerald-500/30 transition hover:bg-emerald-400 ${controlState}`}
              aria-label="Accept call"
            >
              <Phone size={26} />
            </button>
            <button
              type="button"
              onClick={onReject}
              disabled={isEnding}
              className={`flex h-16 w-16 items-center justify-center rounded-full bg-red-500 text-white shadow-lg shadow-red-500/30 transition hover:bg-red-400 ${controlState}`}
              aria-label="Reject call"
            >
              <Phone size={26} className="rotate-[135deg]" />
            </button>
          </div>
        ) : callState === "connected" && !isMobileViewport ? (
          /* Desktop: all four controls in one row, End call to the right */
          <div className="flex items-center gap-6">
            {secondaryControls}
            {endButton}
          </div>
        ) : (
          <>
            {isConnected ? (
              <div className="flex items-center gap-6">{secondaryControls}</div>
            ) : null}
            {endButton}
          </>
        )}
      </div>
      </div>
    </div>
    ),
    document.body,
  );
});
