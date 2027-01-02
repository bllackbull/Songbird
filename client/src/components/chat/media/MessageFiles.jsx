import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, File, Pause, Play, WifiOff } from "../../../icons/lucide.js";
import { CHAT_PAGE_CONFIG } from "../../../settings/chatPageConfig.js";
import { CACHE_STORES } from "../../../utils/cacheDb.js";
import { canUseIdb, readIdbCache, writeIdbCache } from "../../../utils/chatCache.js";
import {
  decryptSecretFileObjectUrl,
  releaseSecretFileObjectUrl,
  saveSecretFile,
} from "../../../utils/secretFileDownload.js";
import { isCrossOriginUrl, saveMedia } from "../../../utils/fileDownload.js";

const VOICE_WAVEFORM_CACHE_KEY = "voice-waveform-cache-v1";
const VOICE_WAVEFORM_CACHE_MAX = 160;
const VOICE_WAVEFORM_CACHE = new Map();
const VOICE_WAVEFORM_PROMISES = new Map();
const VOICE_AUDIO_POOL = new Map();
const VOICE_AUDIO_LAST_USED_AT = new Map();
const VOICE_AUDIO_POSITIONS = new Map();
const VOICE_WAVEFORM_BARS_PER_SECOND = 3;
const VOICE_WAVEFORM_MAX_BARS = 36;
const VOICE_WAVEFORM_MAX_DECODE_BYTES = Math.max(
  64 * 1024,
  Number(CHAT_PAGE_CONFIG.voiceWaveformMaxDecodeBytes || 5 * 1024 * 1024),
);
const VOICE_WAVEFORM_MAX_DECODE_SECONDS = Math.max(
  10,
  Number(CHAT_PAGE_CONFIG.voiceWaveformMaxDecodeSeconds || 8 * 60),
);
const VOICE_WAVEFORM_MAX_PARALLEL = 1;
const VOICE_AUDIO_POOL_MAX = 10;

let waveformCacheLoaded = false;
let waveformCachePromise = null;
let activeWaveformDecodes = 0;
const waveformDecodeQueue = [];

const ensureWaveformCacheLoaded = () => {
  if (waveformCacheLoaded) return Promise.resolve();
  if (waveformCachePromise) return waveformCachePromise;
  waveformCachePromise = (async () => {
    if (!canUseIdb()) {
      waveformCacheLoaded = true;
      return;
    }
    try {
      const cached = await readIdbCache(
        CACHE_STORES.voiceWaveforms,
        VOICE_WAVEFORM_CACHE_KEY,
      );
      if (cached?.v === 1 && Array.isArray(cached.entries)) {
        cached.entries.forEach(([key, peaks]) => {
          if (!key || !Array.isArray(peaks)) return;
          upsertWaveformCache(key, peaks);
        });
      }
    } catch {
      // ignore
    } finally {
      waveformCacheLoaded = true;
    }
  })();
  return waveformCachePromise;
};

const persistWaveformCache = async () => {
  if (!canUseIdb()) return;
  try {
    const entries = Array.from(VOICE_WAVEFORM_CACHE.entries()).slice(
      -VOICE_WAVEFORM_CACHE_MAX,
    );
    await writeIdbCache(CACHE_STORES.voiceWaveforms, VOICE_WAVEFORM_CACHE_KEY, {
      v: 1,
      updatedAt: Date.now(),
      entries,
    });
  } catch {
    // ignore
  }
};

const formatSeconds = (value) => {
  const totalSeconds = Math.max(0, Number(value || 0));
  if (!Number.isFinite(totalSeconds)) return "0:00";
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.floor(totalSeconds % 60);
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
};

const buildFallbackWaveform = (seed, count = 20) => {
  const seedValue = Array.from(String(seed || "audio")).reduce(
    (acc, ch) => acc + ch.charCodeAt(0),
    0,
  );
  return Array.from({ length: count }, (_, idx) => {
    const wave = Math.sin((idx + 1) * 0.55 + seedValue * 0.02);
    const jitter = (seedValue % 7) * 0.02;
    const normalized = Math.min(1, Math.max(0.12, Math.abs(wave) + jitter));
    return normalized;
  });
};

const getWaveformPeaks = (buffer, count = 20) => {
  const channel = buffer.getChannelData(0);
  const blockSize = Math.floor(channel.length / count) || 1;
  const peaks = [];
  for (let i = 0; i < count; i += 1) {
    const start = i * blockSize;
    const end = Math.min(channel.length, start + blockSize);
    let sum = 0;
    for (let j = start; j < end; j += 1) {
      sum += Math.abs(channel[j]);
    }
    const avg = sum / Math.max(1, end - start);
    peaks.push(Math.min(1, Math.max(0.12, avg * 2.4)));
  }
  return peaks;
};

const runNextWaveformDecode = () => {
  if (activeWaveformDecodes >= VOICE_WAVEFORM_MAX_PARALLEL) return;
  const next = waveformDecodeQueue.shift();
  if (!next) return;
  activeWaveformDecodes += 1;
  next()
    .catch(() => null)
    .finally(() => {
      activeWaveformDecodes = Math.max(0, activeWaveformDecodes - 1);
      runNextWaveformDecode();
    });
};

const queueWaveformDecode = (task) =>
  new Promise((resolve, reject) => {
    waveformDecodeQueue.push(async () => {
      try {
        const result = await task();
        resolve(result);
      } catch (error) {
        reject(error);
      }
    });
    runNextWaveformDecode();
  });

const upsertWaveformCache = (cacheKey, peaks) => {
  if (!cacheKey || !Array.isArray(peaks) || !peaks.length) return;
  VOICE_WAVEFORM_CACHE.set(cacheKey, peaks);
  if (VOICE_WAVEFORM_CACHE.size > 1) {
    const recent = VOICE_WAVEFORM_CACHE.get(cacheKey);
    VOICE_WAVEFORM_CACHE.delete(cacheKey);
    VOICE_WAVEFORM_CACHE.set(cacheKey, recent);
  }
  while (VOICE_WAVEFORM_CACHE.size > VOICE_WAVEFORM_CACHE_MAX) {
    const oldestKey = VOICE_WAVEFORM_CACHE.keys().next().value;
    if (oldestKey === undefined) break;
    VOICE_WAVEFORM_CACHE.delete(oldestKey);
  }
};

const destroyPooledAudio = (poolKey) => {
  if (!poolKey) return;
  const pooled = VOICE_AUDIO_POOL.get(poolKey);
  if (pooled) {
    try {
      pooled.pause();
      pooled.currentTime = 0;
      pooled.removeAttribute("src");
    } catch (_) {
      // ignore cleanup issues
    }
  }
  VOICE_AUDIO_POOL.delete(poolKey);
  VOICE_AUDIO_LAST_USED_AT.delete(poolKey);
};

const touchPooledAudio = (poolKey) => {
  if (!poolKey) return;
  VOICE_AUDIO_LAST_USED_AT.set(poolKey, Date.now());
  if (VOICE_AUDIO_LAST_USED_AT.size > 1) {
    const value = VOICE_AUDIO_LAST_USED_AT.get(poolKey);
    VOICE_AUDIO_LAST_USED_AT.delete(poolKey);
    VOICE_AUDIO_LAST_USED_AT.set(poolKey, value);
  }
};

const trimVoiceAudioPool = (keepKey = null) => {
  const keep = keepKey ? String(keepKey) : "";
  while (VOICE_AUDIO_POOL.size > VOICE_AUDIO_POOL_MAX) {
    const oldestKey = VOICE_AUDIO_LAST_USED_AT.keys().next().value;
    if (oldestKey === undefined) break;
    if (keep && String(oldestKey) === keep && VOICE_AUDIO_POOL.size > 1) {
      const keepValue = VOICE_AUDIO_LAST_USED_AT.get(oldestKey);
      VOICE_AUDIO_LAST_USED_AT.delete(oldestKey);
      VOICE_AUDIO_LAST_USED_AT.set(oldestKey, keepValue);
      continue;
    }
    destroyPooledAudio(oldestKey);
  }
};

const loadAudioWaveform = async (
  audioUrl,
  cacheKey,
  countOverride,
  options = {},
) => {
  if (!audioUrl || typeof window === "undefined") return null;
  if (VOICE_WAVEFORM_CACHE.has(cacheKey)) {
    return VOICE_WAVEFORM_CACHE.get(cacheKey);
  }
  const declaredBytes = Number(options?.sizeBytes || 0);
  if (
    Number.isFinite(declaredBytes) &&
    declaredBytes > VOICE_WAVEFORM_MAX_DECODE_BYTES
  ) {
    return null;
  }
  const declaredDuration = Number(options?.durationSeconds || 0);
  if (
    Number.isFinite(declaredDuration) &&
    declaredDuration > VOICE_WAVEFORM_MAX_DECODE_SECONDS
  ) {
    return null;
  }
  try {
    return await queueWaveformDecode(async () => {
      const response = await fetch(audioUrl);
      if (!response.ok) return null;
      const headerLength = Number(response.headers.get("content-length") || 0);
      if (
        Number.isFinite(headerLength) &&
        headerLength > VOICE_WAVEFORM_MAX_DECODE_BYTES
      ) {
        return null;
      }
      const arrayBuffer = await response.arrayBuffer();
      if (arrayBuffer.byteLength > VOICE_WAVEFORM_MAX_DECODE_BYTES) {
        return null;
      }
      const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextCtor) return null;
      const context = new AudioContextCtor();
      try {
        const buffer = await context.decodeAudioData(arrayBuffer.slice(0));
        const duration = Number(buffer?.duration || 0);
        if (
          Number.isFinite(duration) &&
          duration > VOICE_WAVEFORM_MAX_DECODE_SECONDS
        ) {
          return null;
        }
        const peaks = getWaveformPeaks(buffer, countOverride || 20);
        upsertWaveformCache(cacheKey, peaks);
        return peaks;
      } finally {
        if (typeof context.close === "function") {
          void context.close().catch(() => null);
        }
      }
    });
  } catch (_) {
    return null;
  }
};

// Preview/save for one secret (E2EE) file. Fetches ciphertext, decrypts with
// the per-file descriptor and renders only from the minted blob: URL — the
// server URL of a secret file never reaches img/video/audio/anchor.
const SecretFilePreview = ({ file, unavailable, openFocusMedia }) => {
  const [objectUrl, setObjectUrl] = useState("");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let isActive = true;
    if (unavailable || !file?._secretFile) {
      setObjectUrl("");
      setFailed(true);
      return () => {};
    }
    setFailed(false);
    setObjectUrl("");
    decryptSecretFileObjectUrl(file).then((url) => {
      if (!isActive) return;
      if (!url) {
        setFailed(true);
        return;
      }
      setObjectUrl(url);
    });
    return () => {
      isActive = false;
      releaseSecretFileObjectUrl(file);
    };
  }, [file, unavailable]);

  const handleSave = useCallback(() => {
    void saveSecretFile(file);
  }, [file]);

  const mimeType = String(file?.mimeType || "").toLowerCase();
  // Send intent rides in `kind` (media/document/voice): a photo sent as a
  // document stays a download chip even though its MIME is image/*.
  const isDocumentKind = String(file?.kind || "").toLowerCase() === "document";
  const isPlayableImage =
    objectUrl && !isDocumentKind && mimeType.startsWith("image/");
  // Container heuristics: browsers cannot play raw Matroska/AVI. Unplayable
  // MIME falls to the download chip without mounting a <video> at all; a
  // playable-typed video that still fails decode falls back via onError.
  const isPlayableVideo =
    objectUrl &&
    !isDocumentKind &&
    mimeType.startsWith("video/") &&
    !/x-matroska|avi|quicktime-format/.test(mimeType);
  const isPlayableAudio = objectUrl && mimeType.startsWith("audio/");
  // Same icon swap as the normal document chip: file at rest, download on hover.
  const fileIconSwap = (
    <span className="relative inline-flex h-5 w-5 shrink-0 items-center justify-center">
      <File
        size={18}
        className="absolute text-emerald-600 transition-opacity duration-150 group-hover:opacity-0 dark:text-emerald-300"
      />
      <Download
        size={18}
        className="absolute text-emerald-600 opacity-0 transition-opacity duration-150 group-hover:opacity-100 dark:text-emerald-300"
      />
    </span>
  );

  if (!objectUrl) {
    // Loading ("Decrypting..."), then unavailable/failed: chip with download
    // affordance per DESIGN.md states; unplayable-after-decrypt stays here too.
    return (
      <button
        type="button"
        onClick={failed ? handleSave : undefined}
        className="group inline-flex w-full min-w-0 max-w-full items-center gap-2 rounded-xl border border-emerald-200/70 bg-white/70 px-3 py-2.5 text-xs text-slate-700 transition hover:border-emerald-300 hover:bg-white hover:shadow-[0_0_16px_rgba(16,185,129,0.18)] dark:border-emerald-500/30 dark:bg-slate-900/50 dark:text-slate-200 dark:hover:bg-slate-900/70 dark:hover:shadow-[0_0_16px_rgba(16,185,129,0.14)]"
        aria-label={`Download ${file?.name || "file"}`}
        data-testid="secret-file-unavailable"
      >
        {fileIconSwap}
        <span className="min-w-0 flex-1 text-left">
          <span className="block truncate" dir="auto">
            {file?.name || "file"}
          </span>
          <span className="mt-0.5 block text-[10px] text-slate-500 dark:text-slate-400">
            {failed ? "Media unavailable — tap to download" : "Decrypting..."}
          </span>
        </span>
      </button>
    );
  }

  if (isPlayableImage) {
    return (
      <button
        type="button"
        data-chat-image=""
        onClick={() =>
          openFocusMedia?.({
            url: objectUrl,
            downloadUrl: objectUrl,
            name: file?.name || "media",
            type: "image",
            width: file?.width,
            height: file?.height,
            expiresAt: file?.expiresAt || null,
          })
        }
        className="relative block w-full overflow-hidden rounded-xl border border-emerald-200/70 bg-white/70 p-0 leading-none dark:border-emerald-500/30 dark:bg-slate-900/50"
      >
        <img
          src={objectUrl}
          alt={file?.name || "image"}
          className="block h-auto max-h-72 w-full max-w-full"
        />
      </button>
    );
  }

  if (isPlayableVideo) {
    return (
      <button
        type="button"
        data-chat-video={objectUrl}
        data-video-type={mimeType}
        onClick={() =>
          openFocusMedia?.({
            url: objectUrl,
            downloadUrl: objectUrl,
            name: file?.name || "media",
            type: "video",
            width: file?.width,
            height: file?.height,
            poster: null,
            expiresAt: file?.expiresAt || null,
          })
        }
        className="relative block w-full overflow-hidden rounded-xl border border-emerald-200/70 bg-black/60 p-0 leading-none dark:border-emerald-500/30"
        aria-label={`Open video ${file?.name || ""}`.trim()}
      >
        <video
          src={objectUrl}
          muted
          playsInline
          preload="metadata"
          onError={() => {
            // Codec unsupported in this browser: fall back to download-only.
            setObjectUrl("");
            setFailed(true);
          }}
          className="block h-auto max-h-72 w-full max-w-full"
        />
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <span className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/40 bg-black/45 text-white">
            <Play size={18} className="translate-x-px" />
          </span>
        </span>
      </button>
    );
  }

  if (isPlayableAudio) {
    // Existing voice player (waveform/duration/resume) fed the decrypted
    // blob: URL via prop; the server URL never reaches the chip.
    return <VoiceMessageChip file={file} decryptedUrl={objectUrl} />;
  }

  // Decrypted but not browser-playable (e.g. .mkv): download affordance.
  return (
    <button
      type="button"
      onClick={handleSave}
      className="group inline-flex w-full min-w-0 max-w-full items-center gap-2 rounded-xl border border-emerald-200/70 bg-white/70 px-3 py-2.5 text-xs text-slate-700 transition hover:border-emerald-300 hover:bg-white hover:shadow-[0_0_16px_rgba(16,185,129,0.18)] dark:border-emerald-500/30 dark:bg-slate-900/50 dark:text-slate-200 dark:hover:bg-slate-900/70 dark:hover:shadow-[0_0_16px_rgba(16,185,129,0.14)]"
      aria-label={`Download ${file?.name || "file"}`}
    >
      {fileIconSwap}
      <span className="min-w-0 flex-1 text-left">
        <span className="block truncate" dir="auto">
          {file?.name || "file"}
        </span>
        <span className="mt-0.5 block text-[10px] text-slate-500 dark:text-slate-400">
          {formatFileSizeShort(file.sizeBytes)}
        </span>
      </span>
    </button>
  );
};

const formatFileSizeShort = (sizeBytes) => {
  const bytes = Number(sizeBytes || 0);
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
};

const VoiceMessageChip = memo(
  ({ file, decryptedUrl }) => {
    const serverUrl =
      file?.url && !String(file.url).startsWith("blob:")
        ? String(file.url)
        : "";
    // Secret files: the decrypted blob: URL rides in as a prop; the server
    // URL never reaches the chip's audio element.
    const audioUrl = decryptedUrl || serverUrl || String(file?._localUrl || file?.url || "");
    const canPlay = Boolean(audioUrl);
    const audioRef = useRef(null);
    const stableSrcRef = useRef(audioUrl);
    const [stableSrc, setStableSrc] = useState(audioUrl);
    const [isPlaying, setIsPlaying] = useState(false);
    const [isStarting, setIsStarting] = useState(false);
    const [progress, setProgress] = useState(0);
    const [debugInfo, setDebugInfo] = useState(null);
    // Stable cache key computed once for the lifetime of this component.
    const [cacheKey] = useState(
      () =>
        serverUrl ||
        file?._localId ||
        file?.id ||
        file?.storedName ||
        file?.originalName ||
        file?.name ||
        audioUrl ||
        (typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `voice-${Math.random().toString(36).slice(2)}`),
    );
    const fileDuration = Number.isFinite(Number(file?.durationSeconds))
      ? Number(file.durationSeconds)
      : 0;
    const fileDurationRef = useRef(fileDuration);
    const [duration, setDuration] = useState(fileDuration);
    const getStoredResumeTime = () =>
      Math.max(
        0,
        Number(VOICE_AUDIO_POSITIONS.get(cacheKey) || resumeTimeRef.current || 0),
      );
    const getTargetBars = (value) =>
      Math.max(
        12,
        Math.min(
          VOICE_WAVEFORM_MAX_BARS,
          Math.round((value || 3) * VOICE_WAVEFORM_BARS_PER_SECOND),
        ),
      );
    const [peaks, setPeaks] = useState(() => {
      const cached = VOICE_WAVEFORM_CACHE.get(cacheKey);
      return cached && cached.length
        ? cached
        : buildFallbackWaveform(
            cacheKey,
            getTargetBars(fileDuration || duration),
          );
    });
    const pendingPeaksRef = useRef(null);
    const rafRef = useRef(0);
    const playStartRef = useRef(null);
    const resumeTimeRef = useRef(0);
    const userPausedRef = useRef(false);
    const autoResumeAttemptsRef = useRef(0);
    const playRequestTokenRef = useRef(0);
    const playInFlightRef = useRef(false);
    const waveformRequestedRef = useRef(false);
    const waveformWarmupTimerRef = useRef(0);
    const fileSizeBytes = Number(file?.sizeBytes || 0);
    const canDecodeWaveform =
      Number(fileDuration || duration || 0) <= VOICE_WAVEFORM_MAX_DECODE_SECONDS &&
      (!Number.isFinite(fileSizeBytes) ||
        fileSizeBytes <= 0 ||
        fileSizeBytes <= VOICE_WAVEFORM_MAX_DECODE_BYTES);

    const ensureWaveform = () => {
      if (!audioUrl) return;
      if (VOICE_WAVEFORM_CACHE.has(cacheKey)) return;
      if (VOICE_WAVEFORM_PROMISES.has(cacheKey)) return;
      if (!canDecodeWaveform) return;
      const targetBars = getTargetBars(duration);
      const promise = loadAudioWaveform(audioUrl, cacheKey, targetBars, {
        sizeBytes: fileSizeBytes,
        durationSeconds: fileDuration || duration || 0,
      }).then((loaded) => {
        VOICE_WAVEFORM_PROMISES.delete(cacheKey);
        if (!loaded?.length) return;
        upsertWaveformCache(cacheKey, loaded);
        void persistWaveformCache();
        if (isPlaying) {
          pendingPeaksRef.current = loaded;
          return;
        }
        setPeaks(loaded);
      });
      VOICE_WAVEFORM_PROMISES.set(cacheKey, promise);
    };

    const scheduleWaveformWarmup = () => {
      if (waveformRequestedRef.current) return;
      if (typeof window === "undefined") {
        waveformRequestedRef.current = true;
        ensureWaveform();
        return;
      }
      if (waveformWarmupTimerRef.current) {
        window.clearTimeout(waveformWarmupTimerRef.current);
      }
      waveformWarmupTimerRef.current = window.setTimeout(() => {
        waveformWarmupTimerRef.current = 0;
        if (waveformRequestedRef.current) return;
        waveformRequestedRef.current = true;
        if (typeof window.requestIdleCallback === "function") {
          window.requestIdleCallback(
            () => {
              ensureWaveform();
            },
            { timeout: 1200 },
          );
          return;
        }
        ensureWaveform();
      }, 700);
    };

    useEffect(() => {
      let isActive = true;
      void ensureWaveformCacheLoaded().then(() => {
        if (!isActive) return;
        const cached = VOICE_WAVEFORM_CACHE.get(cacheKey);
        if (cached && cached.length) {
          setPeaks(cached);
          return;
        }
        setPeaks(
          buildFallbackWaveform(
            cacheKey,
            getTargetBars(fileDuration || duration),
          ),
        );
      });
      return () => {
        isActive = false;
      };
    }, [cacheKey, duration, fileDuration]);

    useEffect(() => {
      if (!audioUrl) return;
      if (audioUrl === stableSrcRef.current) return;
      if (isPlaying) return;
      stableSrcRef.current = audioUrl;
      setStableSrc(audioUrl);
    }, [audioUrl, isPlaying]);

    const getOrCreateAudio = () => {
      const currentSrc = stableSrcRef.current || stableSrc;
      if (!currentSrc) return null;
      const existing = VOICE_AUDIO_POOL.get(cacheKey);
      if (existing) {
        if (existing._sbSourceKey !== currentSrc) {
          try {
            existing.pause();
            existing.currentTime = 0;
            existing.src = currentSrc;
            existing.preload = "none";
            existing._sbSourceKey = currentSrc;
          } catch (_) {
            // ignore cleanup errors
          }
        }
        audioRef.current = existing;
        touchPooledAudio(cacheKey);
        return existing;
      }
      const nextAudio = new Audio(currentSrc);
      nextAudio.preload = "none";
      nextAudio._sbSourceKey = currentSrc;
      const resumeTime = getStoredResumeTime();
      if (Number.isFinite(resumeTime) && resumeTime > 0) {
        const applyResumeTime = () => {
          try {
            nextAudio.currentTime = resumeTime;
          } catch (_) {
            // ignore seek errors before metadata is available
          }
        };
        nextAudio.addEventListener("loadedmetadata", applyResumeTime, {
          once: true,
        });
      }
      VOICE_AUDIO_POOL.set(cacheKey, nextAudio);
      touchPooledAudio(cacheKey);
      trimVoiceAudioPool(cacheKey);
      audioRef.current = nextAudio;
      return nextAudio;
    };

    useEffect(() => {
      fileDurationRef.current = fileDuration;
      if (!Number.isFinite(duration) || duration <= 0) {
        if (fileDuration > 0) {
          setDuration(fileDuration);
        }
      }
    }, [fileDuration, duration, setDuration]);

    const getEffectiveTotal = (audio) => {
      if (!audio) return fileDurationRef.current || 0;
      const total = Number(audio.duration || 0);
      if (Number.isFinite(total) && total > 0 && total < 1000000) return total;
      return fileDurationRef.current || 0;
    };

    const getCurrentTimeEstimate = (audio) => {
      if (!audio) return 0;
      const base = Number(audio.currentTime || 0);
      if (playInFlightRef.current || isStarting) {
        return base;
      }
      const total = getEffectiveTotal(audio);
      if (!total) return base;
      const durationVal = Number(audio.duration || 0);
      if (
        Number.isFinite(durationVal) &&
        durationVal > 0 &&
        durationVal < 1000000
      ) {
        return base;
      }
      return base;
    };

    const startProgressLoop = (audio) => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
      }
      const tick = () => {
        if (!audio) return;
        const total = getEffectiveTotal(audio);
        if (total > 0) {
          const currentTime = getCurrentTimeEstimate(audio);
          setProgress(Math.min(1, Math.max(0, currentTime / total)));
        }
        if (
          typeof window !== "undefined" &&
          window.localStorage?.getItem("sb-debug-voice") === "1"
        ) {
          setDebugInfo({
            ct: Number(getCurrentTimeEstimate(audio) || 0),
            dur: Number(audio.duration || 0),
            rs: Number(audio.readyState || 0),
            paused: audio.paused,
          });
        }
        if (!audio.paused) {
          rafRef.current = requestAnimationFrame(tick);
        }
      };
      rafRef.current = requestAnimationFrame(tick);
    };

    const stopProgressLoop = () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };

    const tryAutoResumePlayback = (audio) => {
      if (!audio) return;
      const maxAttempts = 2;
      if (autoResumeAttemptsRef.current >= maxAttempts) return;
      autoResumeAttemptsRef.current += 1;
      window.setTimeout(() => {
        if (!audio || !audio.paused) return;
        playInFlightRef.current = true;
        setIsStarting(true);
        audio.play().catch(() => {
          playInFlightRef.current = false;
          setIsStarting(false);
        });
      }, 140);
    };

    useEffect(() => {
      const audio = getOrCreateAudio();
      if (!audio) return () => {};
      const isCurrentAudio = () => audioRef.current === audio;
      const handleTime = () => {
        if (!isCurrentAudio()) return;
        const total = getEffectiveTotal(audio);
        if (!Number.isFinite(total) || total <= 0) {
          setProgress(0);
          return;
        }
        const currentTime = getCurrentTimeEstimate(audio);
        resumeTimeRef.current = Math.min(total, Math.max(0, currentTime));
        VOICE_AUDIO_POSITIONS.set(cacheKey, resumeTimeRef.current);
        setProgress(Math.min(1, Math.max(0, currentTime / total)));
      };
      const applyPendingPeaks = () => {
        if (pendingPeaksRef.current?.length) {
          setPeaks(pendingPeaksRef.current);
          pendingPeaksRef.current = null;
        }
      };
      const handleEnded = () => {
        if (!isCurrentAudio()) return;
        const total = getEffectiveTotal(audio);
        const currentTime = getCurrentTimeEstimate(audio);
        if (total > 0 && currentTime + 0.05 < total) {
          return;
        }
        setIsPlaying(false);
        setIsStarting(false);
        resumeTimeRef.current = 0;
        VOICE_AUDIO_POSITIONS.set(cacheKey, 0);
        setProgress(1);
        stopProgressLoop();
        applyPendingPeaks();
      };
      const handlePlay = () => {
        if (!isCurrentAudio()) return;
        userPausedRef.current = false;
        autoResumeAttemptsRef.current = 0;
        playInFlightRef.current = false;
        setIsStarting(false);
        playStartRef.current =
          typeof performance !== "undefined"
            ? performance.now() - Number(audio.currentTime || 0) * 1000
            : null;
        setIsPlaying(true);
        startProgressLoop(audio);
        scheduleWaveformWarmup();
      };
      const handlePlaying = () => {
        if (!isCurrentAudio()) return;
        userPausedRef.current = false;
        autoResumeAttemptsRef.current = 0;
        playInFlightRef.current = false;
        setIsStarting(false);
        playStartRef.current =
          typeof performance !== "undefined"
            ? performance.now() - Number(audio.currentTime || 0) * 1000
            : null;
        setIsPlaying(true);
        startProgressLoop(audio);
        scheduleWaveformWarmup();
      };
      const handlePause = () => {
        if (!isCurrentAudio()) return;
        const total = getEffectiveTotal(audio);
        const currentTime = getCurrentTimeEstimate(audio);
        if (
          playInFlightRef.current &&
          !userPausedRef.current &&
          Number(currentTime || 0) <= 0.05
        ) {
          return;
        }
        const endedNaturally =
          Number.isFinite(total) && total > 0 && currentTime + 0.18 >= total;
        const shouldAutoResume =
          !userPausedRef.current &&
          !endedNaturally &&
          !audio.ended &&
          !audio.seeking &&
          Number(currentTime || 0) > 0.02;
        resumeTimeRef.current = endedNaturally
          ? 0
          : Math.max(0, Number(currentTime || 0));
        VOICE_AUDIO_POSITIONS.set(cacheKey, resumeTimeRef.current);
        if (Number.isFinite(total) && total > 0) {
          setProgress(
            endedNaturally
              ? 1
              : Math.min(1, Math.max(0, Number(currentTime || 0) / total)),
          );
        }
        if (shouldAutoResume) {
          tryAutoResumePlayback(audio);
        }
        playStartRef.current = null;
        setIsPlaying(false);
        setIsStarting(false);
        stopProgressLoop();
        applyPendingPeaks();
      };
      const handleLoaded = () => {
        if (!isCurrentAudio()) return;
        const total = Number(audio.duration || 0);
        const effectiveTotal =
          Number.isFinite(total) && total > 0 && total < 1000000
            ? total
            : fileDurationRef.current || 0;
        if (effectiveTotal > 0) {
          setDuration(effectiveTotal);
        }
      };
      audio.addEventListener("timeupdate", handleTime);
      audio.addEventListener("ended", handleEnded);
      audio.addEventListener("play", handlePlay);
      audio.addEventListener("playing", handlePlaying);
      audio.addEventListener("pause", handlePause);
      audio.addEventListener("loadedmetadata", handleLoaded);
      return () => {
        audio.removeEventListener("timeupdate", handleTime);
        audio.removeEventListener("ended", handleEnded);
        audio.removeEventListener("play", handlePlay);
        audio.removeEventListener("playing", handlePlaying);
        audio.removeEventListener("pause", handlePause);
        audio.removeEventListener("loadedmetadata", handleLoaded);
        stopProgressLoop();
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cacheKey, stableSrc]);

    const togglePlay = () => {
      const audio = getOrCreateAudio();
      if (!audio || !audioUrl) return;
      if (isPlaying || isStarting) {
        playRequestTokenRef.current += 1;
        playInFlightRef.current = false;
        userPausedRef.current = true;
        const total = getEffectiveTotal(audio);
        const currentTime = getCurrentTimeEstimate(audio);
        resumeTimeRef.current =
          Number.isFinite(total) && total > 0 && currentTime + 0.05 >= total
            ? 0
            : Math.max(0, Number(currentTime || 0));
        VOICE_AUDIO_POSITIONS.set(cacheKey, resumeTimeRef.current);
        audio.pause();
        setIsPlaying(false);
        setIsStarting(false);
        stopProgressLoop();
      } else {
        userPausedRef.current = false;
        autoResumeAttemptsRef.current = 0;
        if (!waveformRequestedRef.current) {
          scheduleWaveformWarmup();
        }
        const releaseKeys = [];
        VOICE_AUDIO_POOL.forEach((pooledAudio, pooledKey) => {
          if (pooledKey === cacheKey) return;
          try {
            pooledAudio.pause();
          } catch (_) {
            // ignore
          }
          releaseKeys.push(pooledKey);
        });
        releaseKeys.forEach((poolKey) => {
          destroyPooledAudio(poolKey);
        });
        const requestToken = playRequestTokenRef.current + 1;
        playRequestTokenRef.current = requestToken;
        playInFlightRef.current = true;
        audio.preload = "auto";
        setIsStarting(true);
        const currentTime = Number(audio.currentTime || 0);
        const total = getEffectiveTotal(audio);
        const resumeTime = getStoredResumeTime();
        if (
          Number.isFinite(total) &&
          total > 0 &&
          currentTime + 0.05 >= total
        ) {
          try {
            audio.currentTime = 0;
          } catch (_) {
            // ignore seek errors
          }
          resumeTimeRef.current = 0;
          VOICE_AUDIO_POSITIONS.set(cacheKey, 0);
        } else if (
          Number.isFinite(resumeTime) &&
          resumeTime > 0 &&
          currentTime <= 0.05
        ) {
          try {
            audio.currentTime = resumeTime;
          } catch (_) {
            // ignore seek errors
          }
        }
        audio
          .play()
          .then(() => {
            if (requestToken !== playRequestTokenRef.current || userPausedRef.current) {
              try {
                audio.pause();
              } catch (_) {
                // ignore
              }
              setIsStarting(false);
              setIsPlaying(false);
              stopProgressLoop();
              return;
            }
            playInFlightRef.current = false;
          })
          .catch(() => {
            if (requestToken !== playRequestTokenRef.current) return;
            playInFlightRef.current = false;
            setIsStarting(false);
            setIsPlaying(false);
            stopProgressLoop();
          });
      }
    };

    const playedBars = useMemo(() => {
      if (!peaks.length) return 0;
      return Math.max(0, Math.floor(progress * peaks.length));
    }, [peaks.length, progress]);

    useEffect(() => {
      return () => {
        if (
          waveformWarmupTimerRef.current &&
          typeof window !== "undefined"
        ) {
          window.clearTimeout(waveformWarmupTimerRef.current);
          waveformWarmupTimerRef.current = 0;
        }
        destroyPooledAudio(cacheKey);
      };
    }, [cacheKey]);

    const hasActivePlayback = isPlaying || isStarting;
    // `resumeTimeRef` mirrors VOICE_AUDIO_POSITIONS at every write, so read the
    // persisted position here instead of the ref to stay render-safe.
    const hasProgressPosition =
      progress > 0 || Number(VOICE_AUDIO_POSITIONS.get(cacheKey) || 0) > 0;
    const waveformMaxHeight = 32;
    return (
      <div className="inline-flex w-max max-w-full items-center gap-2 rounded-xl border border-emerald-200/70 bg-white px-3 py-2 text-xs text-slate-900 transition hover:border-emerald-300 hover:bg-white/90 hover:shadow-[0_0_16px_rgba(16,185,129,0.18)] dark:border-emerald-500/30 dark:bg-slate-900/50 dark:text-slate-200 dark:hover:bg-slate-900/70 dark:hover:shadow-[0_0_16px_rgba(16,185,129,0.14)]">
        <button
          type="button"
          onClick={togglePlay}
          disabled={!canPlay}
          className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-emerald-200 bg-emerald-100 text-emerald-700 transition hover:border-emerald-300 hover:bg-emerald-200/70 disabled:cursor-not-allowed disabled:opacity-60 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200"
          aria-label={
            hasActivePlayback ? "Pause voice message" : "Play voice message"
          }
        >
          {hasActivePlayback ? (
            <Pause size={14} />
          ) : (
            <Play size={14} className="translate-x-px" />
          )}
        </button>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div
            className="flex items-center gap-[4px]"
            style={{ height: `${waveformMaxHeight}px` }}
          >
            {peaks.map((height, idx) => {
              const barHeight = Math.round(
                6 + height * (waveformMaxHeight - 6),
              );
              const isPlayed = idx < playedBars;
              return (
                <span
                  key={`wave-${cacheKey}-${idx}`}
                  className={`w-[4px] rounded-full transition-colors duration-150 ${isPlayed ? "bg-emerald-600" : "bg-emerald-200/90 dark:bg-emerald-500/30"}`}
                  style={{ height: `${barHeight}px` }}
                />
              );
            })}
          </div>
          <span className="text-[10px] text-slate-900/80 dark:text-emerald-200/80">
            {canPlay
              ? hasActivePlayback || hasProgressPosition
                ? `${formatSeconds((progress || 0) * (duration || file?.durationSeconds || 0))} / ${formatSeconds(duration || file?.durationSeconds || 0)}`
                : formatSeconds(duration || file?.durationSeconds || 0)
              : "Processing..."}
          </span>
          {debugInfo ? (
            <span className="text-[9px] text-slate-500">
              {`ct:${debugInfo.ct.toFixed(2)} dur:${debugInfo.dur.toFixed(2)} rs:${debugInfo.rs} paused:${debugInfo.paused ? "1" : "0"}`}
            </span>
          ) : null}
        </div>
      </div>
    );
  },
  (prev, next) => {
    const prevFile = prev.file || {};
    const nextFile = next.file || {};
    return (
      prevFile._localId === nextFile._localId &&
      prevFile.id === nextFile.id &&
      prevFile.url === nextFile.url &&
      prevFile._localUrl === nextFile._localUrl &&
      prevFile.mimeType === nextFile.mimeType &&
      prevFile.name === nextFile.name &&
      prevFile.durationSeconds === nextFile.durationSeconds &&
      prevFile.sizeBytes === nextFile.sizeBytes &&
      prev.decryptedUrl === next.decryptedUrl
    );
  },
);

export function MessageFiles({
  files = [],
  isDesktop,
  isOffline = false,
  _docFullWidth = false,
  loadedMediaThumbs,
  setLoadedMediaThumbs,
  mediaAspectByKey,
  setMediaAspectByKey,
  videoPosterByUrl,
  setVideoPosterByUrl,
  videoPosterCacheKey,
  mediaThumbCacheKey,
  mediaCacheVersion = 1,
  openFocusMedia,
  onMessageMediaLoaded,
  handleVideoThumbLoadedMetadata,
  getFileRenderType,
  isSecretChat = false,
}) {
  const resolveFileRenderType = useMemo(
    () => getFileRenderType || (() => "document"),
    [getFileRenderType],
  );
  const thumbFallbackTimersRef = useRef(new Map());
  const [failedMediaKeys, setFailedMediaKeys] = useState({});

  const canPersistMediaCache = () => {
    if (typeof window === "undefined") return false;
    if (!canUseIdb()) return false;
    return true;
  };

  const writeMediaCache = useCallback(async (store, key, payload) => {
    if (typeof window === "undefined") return;
    if (!canPersistMediaCache()) return;
    try {
      await writeIdbCache(store, key, payload);
    } catch (_) {
      // ignore storage failures
    }
  }, []);

  const getMediaAspectRatio = (file) => {
    const key = file?.id || `${file?.name || ""}-${file?.sizeBytes || 0}`;
    const cached = Number(mediaAspectByKey[key]);
    if (Number.isFinite(cached) && cached > 0) {
      return Math.min(2.4, Math.max(0.42, cached));
    }
    const width = Number(file?.width);
    const height = Number(file?.height);
    if (
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0
    ) {
      const renderType = getFileRenderType(file);
      // Stable fallback boxes on mobile to avoid layout shifts while media metadata loads.
      return renderType === "video" ? 16 / 9 : 1;
    }
    const ratio = width / height;
    // Clamp extreme values to keep bubble layout usable.
    return Math.min(2.4, Math.max(0.42, ratio));
  };

  const cacheMediaAspectRatio = (file, width, height) => {
    const w = Number(width);
    const h = Number(height);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return;
    const ratio = Math.min(2.4, Math.max(0.42, w / h));
    const key = file?.id || `${file?.name || ""}-${file?.sizeBytes || 0}`;
    setMediaAspectByKey((prev) => {
      if (prev[key] === ratio) return prev;
      return { ...prev, [key]: ratio };
    });
  };

  const formatFileSize = (sizeBytes) => {
    const bytes = Number(sizeBytes || 0);
    if (!Number.isFinite(bytes) || bytes <= 0) return "";
    const kb = 1024;
    const mb = kb * 1024;
    const gb = mb * 1024;
    if (bytes >= gb) return `${(bytes / gb).toFixed(2)} GB`;
    if (bytes >= mb) return `${(bytes / mb).toFixed(2)} MB`;
    return `${Math.max(1, Math.round(bytes / kb))} KB`;
  };

  const getFileNameParts = (name, maxBaseChars = 14) => {
    const fullName = String(name || "document");
    const lastDot = fullName.lastIndexOf(".");
    if (lastDot <= 0 || lastDot === fullName.length - 1) {
      const base =
        fullName.length > maxBaseChars + 3
          ? `${fullName.slice(0, maxBaseChars)}...`
          : fullName;
      return { base, ext: "" };
    }
    const baseRaw = fullName.slice(0, lastDot);
    const extRaw = fullName.slice(lastDot + 1);
    const base =
      baseRaw.length > maxBaseChars
        ? `${baseRaw.slice(0, maxBaseChars)}...`
        : baseRaw;
    return { base, ext: `.${extRaw}` };
  };

  const getStableFileKey = (file) => {
    const stableId = file?._localId || file?.id || "";
    return stableId || `${file?.name || "file"}-${file?.sizeBytes || 0}`;
  };

  const cacheVideoPoster = (videoUrl, videoEl) => {
    if (!videoUrl || !videoEl || videoPosterByUrl[videoUrl]) return;
    try {
      if (Number(videoEl.readyState || 0) < 2) return;
      const sourceWidth = Number(videoEl.videoWidth || 0);
      const sourceHeight = Number(videoEl.videoHeight || 0);
      if (sourceWidth <= 0 || sourceHeight <= 0) return;
      const maxWidth = 320;
      const scale = Math.min(1, maxWidth / sourceWidth);
      const targetWidth = Math.max(1, Math.round(sourceWidth * scale));
      const targetHeight = Math.max(1, Math.round(sourceHeight * scale));
      const canvas = document.createElement("canvas");
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(videoEl, 0, 0, targetWidth, targetHeight);
      const posterDataUrl = canvas.toDataURL("image/jpeg", 0.62);
      setVideoPosterByUrl((prev) => {
        if (prev[videoUrl]) return prev;
        const next = { ...prev, [videoUrl]: posterDataUrl };
        if (typeof window !== "undefined") {
          try {
            const compact = Object.fromEntries(Object.entries(next).slice(-80));
            void writeMediaCache(CACHE_STORES.mediaPosters, videoPosterCacheKey, {
              version: mediaCacheVersion,
              updatedAt: Date.now(),
              posters: compact,
            });
            return compact;
          } catch (_) {
            return prev;
          }
        }
        return next;
      });
    } catch (_) {
      // no-op
    }
  };

  const markMediaThumbLoaded = useCallback((thumbKey) => {
    const timerId = thumbFallbackTimersRef.current.get(thumbKey);
    if (timerId) {
      window.clearTimeout(timerId);
      thumbFallbackTimersRef.current.delete(thumbKey);
    }
    setLoadedMediaThumbs((prev) => {
      if (prev.has(thumbKey)) return prev;
      const next = new Set(prev);
      next.add(thumbKey);
      if (typeof window !== "undefined") {
        try {
          const persisted = Array.from(next);
          void writeMediaCache(CACHE_STORES.mediaThumbs, mediaThumbCacheKey, {
            version: mediaCacheVersion,
            updatedAt: Date.now(),
            items: persisted.slice(-250),
          });
        } catch (_) {
          // ignore cache failures
        }
      }
      return next;
    });
    onMessageMediaLoaded?.();
  }, [setLoadedMediaThumbs, mediaThumbCacheKey, mediaCacheVersion, onMessageMediaLoaded, writeMediaCache]);

  const handleMediaError = useCallback(
    (key, thumbKey) => {
      setFailedMediaKeys((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
      markMediaThumbLoaded(thumbKey);
    },
    [markMediaThumbLoaded],
  );

  const scheduleThumbFallback = useCallback((thumbKey, delayMs) => {
    if (typeof window === "undefined") return;
    if (loadedMediaThumbs.has(thumbKey)) return;
    if (thumbFallbackTimersRef.current.has(thumbKey)) return;
    const fallbackDelay =
      typeof delayMs === "number" ? delayMs : isDesktop ? 2200 : 1500;
    const timerId = window.setTimeout(() => {
      thumbFallbackTimersRef.current.delete(thumbKey);
      markMediaThumbLoaded(thumbKey);
    }, fallbackDelay);
    thumbFallbackTimersRef.current.set(thumbKey, timerId);
  }, [loadedMediaThumbs, isDesktop, markMediaThumbLoaded]);

  useEffect(() => {
    const activeThumbs = new Set();
    files.forEach((file) => {
      const renderType = resolveFileRenderType(file);
      if (renderType !== "image" && renderType !== "video") return;
      if (!file?.url) return;
      const key = getStableFileKey(file);
      const thumbKey = `thumb-${key}`;
      activeThumbs.add(thumbKey);
      const cachedPoster =
        renderType === "video" && file.url ? videoPosterByUrl[file.url] : "";
      const thumbLoaded =
        loadedMediaThumbs.has(thumbKey) || Boolean(cachedPoster);
      if (!thumbLoaded) {
        scheduleThumbFallback(thumbKey);
      }
    });
    const timers = thumbFallbackTimersRef.current;
    Array.from(timers.keys()).forEach((thumbKey) => {
      if (!activeThumbs.has(thumbKey)) {
        window.clearTimeout(timers.get(thumbKey));
        timers.delete(thumbKey);
      }
    });
  }, [
    files,
    loadedMediaThumbs,
    resolveFileRenderType,
    videoPosterByUrl,
    isDesktop,
    scheduleThumbFallback,
  ]);

  if (!files.length) return null;

  const handleVideoThumbReady = (event, thumbKey, videoUrl) => {
    const video = event.currentTarget;
    if (!video) return;
    cacheVideoPoster(videoUrl, video);
    // Mobile Safari sometimes paints first frame only after a decode/play step.
    if (!isDesktop) {
      const playPromise = video.play?.();
      if (playPromise && typeof playPromise.then === "function") {
        playPromise
          .then(() => {
            const duration = Number(video.duration || 0);
            if (Number.isFinite(duration) && duration > 0) {
              const target = Math.min(0.16, Math.max(duration * 0.02, 0.02));
              if (video.currentTime < target) {
                try {
                  video.currentTime = target;
                } catch (_) {
                  // no-op
                }
              }
            }
            video.pause?.();
            cacheVideoPoster(videoUrl, video);
            markMediaThumbLoaded(thumbKey);
          })
          .catch(() => {
            // Even when autoplay is blocked, try to finalize poster from current decoded frame.
            cacheVideoPoster(videoUrl, video);
            markMediaThumbLoaded(thumbKey);
          });
        return;
      }
    }
    markMediaThumbLoaded(thumbKey);
  };

  const hasMediaFiles = files.some((file) => {
    const type = resolveFileRenderType(file);
    return type === "image" || type === "video";
  });
  const containerClass = hasMediaFiles
    ? "mt-1 flex w-full max-w-full flex-col gap-2"
    : "mt-1 inline-grid w-max max-w-full grid-cols-1 gap-2 justify-items-stretch";

  return (
    <div className={containerClass}>
      {files.map((file, fileIndex) => {
        const renderType = resolveFileRenderType(file);
        const isImage = renderType === "image";
        const isVideo = renderType === "video";
        const isAudio = renderType === "audio";
        // Secret (E2EE) files branch before any media/anchor rendering: only
        // the decrypted blob: URL may reach img/video/audio/anchor. Files in a
        // secret message without a descriptor are unavailable (never the raw
        // server URL).
        const isSecretFile = Boolean(
          file?._secretFile || (isSecretChat && !file?._localUrl && file?.url && file?.id && !String(file.url).startsWith("blob:")),
        );
        if (isSecretFile) {
          return (
            <SecretFilePreview
              key={getStableFileKey(file)}
              file={file}
              unavailable={!file?._secretFile}
              openFocusMedia={openFocusMedia}
            />
          );
        }
        const videoUrl = String(file?.url || "");
        const isTranscodedOutput = videoUrl.includes("-h264-");
        const isProcessingVideo =
          isVideo && file?.processing === true && !isTranscodedOutput;
        const key = getStableFileKey(file);
        const mediaDownloadName =
          file?.name ||
          file?.originalName ||
          file?.original_name ||
          file?.storedName ||
          file?.stored_name ||
          (file?.url ? String(file.url).split("?")[0].split("/").pop() : "") ||
          "media";
        const thumbKey = `thumb-${key}`;
        const cachedPoster =
          (isVideo && file.url ? videoPosterByUrl[file.url] : "") ||
          file?.thumbUrl ||
          file?.posterUrl ||
          "";
        const thumbLoaded =
          loadedMediaThumbs.has(thumbKey) || Boolean(cachedPoster);
        const mediaAspectRatio = getMediaAspectRatio(file);
        const mediaFrameStyle = mediaAspectRatio
          ? { aspectRatio: `${mediaAspectRatio}` }
          : { minHeight: isDesktop ? "190px" : "160px" };
        const imageFrameClass =
          "relative flex w-full items-center justify-center overflow-hidden";
        const imageClass = isDesktop
          ? `absolute inset-0 block h-full w-full object-cover transition-opacity duration-150 ${
              thumbLoaded ? "opacity-100" : "opacity-0"
            }`
          : "absolute inset-0 block h-full w-full object-cover";
        const videoFrameClass =
          "relative flex w-full items-center justify-center overflow-hidden";
        const videoClass = isDesktop
          ? `absolute inset-0 block h-full w-full object-cover transition-opacity duration-150 ${
              thumbLoaded ? "opacity-100" : "opacity-0"
            }`
          : "absolute inset-0 block h-full w-full object-cover";

        if (isAudio) {
          return <VoiceMessageChip key={key} file={file} />;
        }

        if (isImage && file.url) {
          if (isOffline && failedMediaKeys[key]) {
            return (
              <button
                type="button"
                key={key}
                onClick={() => {
                  if (
                    typeof navigator !== "undefined" &&
                    navigator.onLine &&
                    !isOffline
                  ) {
                    setFailedMediaKeys((prev) => {
                      const next = { ...prev };
                      delete next[key];
                      return next;
                    });
                  }
                }}
                className="relative block w-full overflow-hidden rounded-xl border border-slate-200/80 bg-slate-100/70 text-left transition hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900/70"
                data-testid="offline-media-placeholder"
                aria-label={`Image unavailable offline: ${file.name || ""}`.trim()}
              >
                <div className={imageFrameClass} style={mediaFrameStyle}>
                  <div className="flex flex-col items-center justify-center gap-2 p-4 text-center">
                    <div className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-slate-200/80 bg-white/90 text-slate-500 shadow-xs dark:border-slate-800 dark:bg-slate-800/90 dark:text-slate-400">
                      <WifiOff size={18} className="shrink-0" />
                    </div>
                    <span className="max-w-[220px] text-xs font-medium text-slate-600 dark:text-slate-400">
                      Media unavailable offline — tap to retry when online
                    </span>
                  </div>
                </div>
              </button>
            );
          }

          return (
            <button
              type="button"
              key={key}
              data-chat-image=""
              onClick={() =>
                openFocusMedia({
                  url: file.url,
                  downloadUrl: `${file.url}${file.url.includes("?") ? "&" : "?"}download=1`,
                  name: mediaDownloadName,
                  type: "image",
                  width: file.width,
                  height: file.height,
                  expiresAt: file.expiresAt || null,
                })
              }
              className="relative block w-full overflow-hidden rounded-xl border border-emerald-200/70 bg-white/70 dark:border-emerald-500/30 dark:bg-slate-900/50"
            >
              <div className={imageFrameClass} style={mediaFrameStyle}>
                <img
                  src={file.url}
                  alt={file.name || "image"}
                  referrerPolicy="no-referrer"
                  onLoad={(event) => {
                    cacheMediaAspectRatio(
                      file,
                      event.currentTarget?.naturalWidth,
                      event.currentTarget?.naturalHeight,
                    );
                    markMediaThumbLoaded(thumbKey);
                  }}
                  onError={() => handleMediaError(key, thumbKey)}
                  loading={isDesktop ? "lazy" : "eager"}
                  decoding={isDesktop ? "async" : "sync"}
                  fetchPriority={
                    !isDesktop && fileIndex === 0 ? "high" : "auto"
                  }
                  className={imageClass}
                />
                {isDesktop && !thumbLoaded ? (
                  <div className="pointer-events-none absolute inset-0 animate-pulse bg-emerald-100/70 dark:bg-slate-800/80" />
                ) : null}
                {!mediaAspectRatio && !thumbLoaded ? (
                  <div
                    className="pointer-events-none w-full animate-pulse bg-emerald-100/70 dark:bg-slate-800/80"
                    style={{ height: "180px" }}
                  />
                ) : null}
              </div>
            </button>
          );
        }

        if (isProcessingVideo) {
          return (
            <div
              key={key}
              className="relative block w-full overflow-hidden rounded-xl border border-emerald-200/70 bg-slate-200/70 dark:border-emerald-500/30 dark:bg-slate-800/70"
            >
              <div className={videoFrameClass} style={mediaFrameStyle}>
                <div className="absolute inset-0 animate-pulse bg-slate-200/80 dark:bg-slate-800/80" />
              </div>
            </div>
          );
        }

        if (isVideo && file.url) {
          if (isOffline && failedMediaKeys[key]) {
            return (
              <button
                type="button"
                key={key}
                onClick={() => {
                  if (
                    typeof navigator !== "undefined" &&
                    navigator.onLine &&
                    !isOffline
                  ) {
                    setFailedMediaKeys((prev) => {
                      const next = { ...prev };
                      delete next[key];
                      return next;
                    });
                  }
                }}
                className="relative block w-full overflow-hidden rounded-xl border border-slate-200/80 bg-slate-100/70 text-left transition hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900/70"
                data-testid="offline-media-placeholder"
                aria-label={`Video unavailable offline: ${file.name || ""}`.trim()}
              >
                <div className={videoFrameClass} style={mediaFrameStyle}>
                  <div className="flex flex-col items-center justify-center gap-2 p-4 text-center">
                    <div className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-slate-200/80 bg-white/90 text-slate-500 shadow-xs dark:border-slate-800 dark:bg-slate-800/90 dark:text-slate-400">
                      <WifiOff size={18} className="shrink-0" />
                    </div>
                    <span className="max-w-[220px] text-xs font-medium text-slate-600 dark:text-slate-400">
                      Media unavailable offline — tap to retry when online
                    </span>
                  </div>
                </div>
              </button>
            );
          }

          return (
            <button
              type="button"
              key={key}
              data-chat-video={isProcessingVideo ? undefined : file.url}
              data-video-type={file.mimeType}
              onClick={() =>
                openFocusMedia({
                  url: file.url,
                  downloadUrl: `${file.url}${file.url.includes("?") ? "&" : "?"}download=1`,
                  name: mediaDownloadName,
                  type: "video",
                  processing: Boolean(isProcessingVideo),
                  width: file.width,
                  height: file.height,
                  poster: cachedPoster || file.thumbUrl || null,
                  expiresAt: file.expiresAt || null,
                })
              }
              className="relative block w-full overflow-hidden rounded-xl border border-emerald-200/70 bg-black/60 dark:border-emerald-500/30"
              aria-label={`Open video ${file.name || ""}`.trim()}
            >
              <div className={videoFrameClass} style={mediaFrameStyle}>
                {cachedPoster ? (
                  <img
                    src={cachedPoster}
                    alt={file.name || "video thumbnail"}
                    onLoad={() => markMediaThumbLoaded(thumbKey)}
                    onError={() => handleMediaError(key, thumbKey)}
                    className={videoClass}
                  />
                ) : (
                  <video
                    key={file.url}
                    autoPlay={!isDesktop}
                    loop={!isDesktop}
                    muted
                    playsInline
                    preload={isDesktop ? "auto" : "auto"}
                    poster={videoPosterByUrl[file.url] || undefined}
                    onLoadedMetadata={(event) => {
                      cacheMediaAspectRatio(
                        file,
                        event.currentTarget?.videoWidth,
                        event.currentTarget?.videoHeight,
                      );
                      handleVideoThumbLoadedMetadata(event);
                      markMediaThumbLoaded(thumbKey);
                    }}
                    onLoadStart={() => scheduleThumbFallback(thumbKey)}
                    onCanPlay={(event) =>
                      handleVideoThumbReady(event, thumbKey, file.url)
                    }
                    onLoadedData={(event) =>
                      handleVideoThumbReady(event, thumbKey, file.url)
                    }
                    onError={() => handleMediaError(key, thumbKey)}
                    src={file.url}
                    className={videoClass}
                  />
                )}
                {!thumbLoaded && isDesktop ? (
                  <div className="pointer-events-none absolute inset-0 animate-pulse bg-slate-200/80 dark:bg-slate-800/80" />
                ) : null}
                {!mediaAspectRatio && !thumbLoaded ? (
                  <div
                    className="pointer-events-none w-full animate-pulse bg-slate-200/80 dark:bg-slate-800/80"
                    style={{ height: "180px" }}
                  />
                ) : null}
              </div>
              <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/40 bg-black/45 text-white">
                  <Play size={18} className="translate-x-px" />
                </span>
              </span>
            </button>
          );
        }

        const docChipClass = isDesktop
          ? "inline-flex w-full min-w-0 max-w-full overflow-hidden"
          : "inline-flex w-full min-w-0 max-w-full overflow-hidden";

        return file.url ? (
          <a
            key={key}
            href={file.url}
            download={file.name || undefined}
            rel="noopener noreferrer"
            onClick={(event) => {
              if (isCrossOriginUrl(file.url)) {
                event.preventDefault();
                void saveMedia(file.url, file.name);
              }
            }}
            className={`group ${docChipClass} items-center gap-2 rounded-xl border border-emerald-200/70 bg-white/70 px-3 py-2.5 text-xs text-slate-700 transition hover:border-emerald-300 hover:bg-white hover:shadow-[0_0_16px_rgba(16,185,129,0.18)] dark:border-emerald-500/30 dark:bg-slate-900/50 dark:text-slate-200 dark:hover:bg-slate-900/70 dark:hover:shadow-[0_0_16px_rgba(16,185,129,0.14)]`}
          >
            <span className="relative inline-flex h-5 w-5 shrink-0 items-center justify-center">
              <File
                size={18}
                className="absolute text-emerald-600 transition-opacity duration-150 group-hover:opacity-0 dark:text-emerald-300"
              />
              <Download
                size={18}
                className="absolute text-emerald-600 opacity-0 transition-opacity duration-150 group-hover:opacity-100 dark:text-emerald-300"
              />
            </span>
            <span className="min-w-0 flex-1">
              {(() => {
                const { base, ext } = getFileNameParts(file.name || "document");
                return (
                  <span className="flex min-w-0 items-center" dir="auto">
                    <span className="min-w-0 truncate whitespace-nowrap">
                      {base}
                    </span>
                    {ext ? <span className="shrink-0">{ext}</span> : null}
                  </span>
                );
              })()}
              <span className="mt-0.5 block text-[10px] text-slate-500 dark:text-slate-400">
                {formatFileSize(file.sizeBytes)}
              </span>
            </span>
          </a>
        ) : (
          <div
            key={key}
            className={`${docChipClass} items-center gap-2 rounded-xl border border-emerald-200/70 bg-white/70 px-3 py-2.5 text-xs text-slate-700 dark:border-emerald-500/30 dark:bg-slate-900/50 dark:text-slate-200`}
          >
            <File
              size={18}
              className="shrink-0 text-emerald-600 dark:text-emerald-300"
            />
            <span className="min-w-0 flex-1">
              {(() => {
                const { base, ext } = getFileNameParts(file.name || "document");
                return (
                  <span className="flex min-w-0 items-center" dir="auto">
                    <span className="min-w-0 truncate whitespace-nowrap">
                      {base}
                    </span>
                    {ext ? <span className="shrink-0">{ext}</span> : null}
                  </span>
                );
              })()}
              <span className="mt-0.5 block text-[10px] text-slate-500 dark:text-slate-400">
                {formatFileSize(file.sizeBytes)}
              </span>
            </span>
          </div>
        );
      })}
    </div>
  );
}
