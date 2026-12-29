import { Fragment, forwardRef, useEffect, useImperativeHandle, useState } from "react";
import {
  AlertCircle,
  Bell,
  Check,
  Clapper,
  Database,
  Globe,
  HeartPulse,
  KeyRound,
  Link,
  Clock12,
  LoaderCircle,
  PackageOpen,
  Pencil,
  PhoneCall,
  Unplug,
} from "../../icons/lucide.js";
import { TelegramIcon } from "../../icons/BrandIcons.jsx";
import Tooltip from "../common/Tooltip.jsx";
import ConfirmModal from "../modals/ConfirmModal.jsx";
import { api, btnPrimary, btnSecondary, cardCls, iconBtn } from "./adminShared.js";
import { apiFetch } from "../../api/chatApi.js";
import { Modal, NumberInput } from "./AdminCommon.jsx";
import { useAdminSaveFlow } from "./useAdminSaveFlow.js";
import { AdminSaveBar, RestartRequiredModal } from "./AdminSaveBar.jsx";
import RemoteChannelSetupModal from "./RemoteChannelSetupModal.jsx";
import TurnSetupModal from "./TurnSetupModal.jsx";

// ─── Proxy metadata (mirrors server/lib/outboundProxy.js PROXY_SERVICES) ─────

const PROXY_META = {
  telegram: { urlKey: "REMOTE_CHANNEL_TELEGRAM_PROXY_URL", label: "Telegram (MTProto) Proxy" },
  songbirdRemote: { urlKey: "REMOTE_CHANNEL_SONGBIRD_PROXY_URL", label: "Songbird Proxy" },
  push: { urlKey: "PUSH_PROXY_URL", label: "Push notifications Proxy" },
  storage: { urlKey: "STORAGE_PROXY_URL", label: "Object storage Proxy" },
  worker: { urlKey: "WORKER_PROXY_URL", label: "Media worker Proxy" },
  turnApi: { urlKey: "TURN_PROXY_URL", label: "Cloudflare TURN Proxy" },
  database: { urlKey: "DATABASE_PROXY_URL", label: "Database Proxy" },
};

// ─── Status badge — mirrors ActionsTab ───────────────────────────────────────

function StatusBadge({ status }) {
  if (!status) return null;
  if (status.type === "env") {
    return (
      <Tooltip label="Managed via environment variables">
        <span
          tabIndex={0}
          className="inline-flex cursor-help items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-500 dark:bg-white/10 dark:text-slate-400"
        >
          <KeyRound size={9} /> environment
        </span>
      </Tooltip>
    );
  }
  const { type, label } = status;
  if (label) {
    const cls =
      type === "error"
        ? "text-rose-600 dark:text-rose-300"
        : "text-emerald-600 dark:text-emerald-300";
    return (
      <span className={`inline-flex items-center gap-1 text-[11px] font-semibold ${cls}`}>
        {type === "busy" ? (
          <LoaderCircle size={13} className="animate-spin" />
        ) : type === "error" ? (
          <AlertCircle size={13} />
        ) : (
          <Check size={13} />
        )}
        {label}
      </span>
    );
  }
  return null;
}

function proxyStateText(proxy) {
  if (!proxy) return "—";
  if (proxy.effective === "direct") return "Direct";
  const source = proxy.effective === "global" ? "Global" : "Custom";
  return proxy.label ? `${source} · ${proxy.label}` : source;
}

// ─── Inline proxy editor (draft-backed by useAdminSaveFlow) ──────────────────

function ProxyUrlField({ service, flow }) {
  const meta = PROXY_META[service];
  const urlDef = flow.defsByKey[meta.urlKey];
  if (!urlDef) {
    return <p className="text-xs text-slate-400 dark:text-slate-500">Loading settings…</p>;
  }
  const envLocked = Boolean(urlDef.envLocked);
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">{meta.label}</span>
        {envLocked && (
          <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-500 dark:bg-white/10 dark:text-slate-400">
            <KeyRound size={9} /> environment
          </span>
        )}
      </div>
      <input
        type="text"
        value={flow.effectiveValue(urlDef)}
        disabled={envLocked}
        onChange={(e) => flow.setValue(meta.urlKey, e.target.value)}
        placeholder="http://proxy.example.com:8080"
        aria-label={meta.label.endsWith("Proxy") ? `${meta.label} URL` : `${meta.label} proxy URL`}
        className="w-full rounded-xl border border-emerald-200/70 bg-white/90 px-3 py-2 text-sm text-slate-700 outline-hidden transition placeholder:text-slate-300 hover:border-emerald-300 focus:border-emerald-400 focus:ring-2 focus:ring-emerald-300/40 disabled:cursor-not-allowed disabled:opacity-50 dark:border-emerald-500/30 dark:bg-slate-900/50 dark:text-slate-200 dark:placeholder-slate-600"
      />
    </div>
  );
}

// ─── Action button (Users/Chats tab iconBtn pattern) ─────────────────────────

function ActionButton({ label, icon: Icon, onClick, disabled = false, reason = null, danger = false }) {
  const btn = (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className={iconBtn(danger ? "rose" : "slate")}
    >
      <Icon size={16} />
    </button>
  );
  if (disabled && reason) {
    return (
      <Tooltip label={reason}>
        <span tabIndex={0}>{btn}</span>
      </Tooltip>
    );
  }
  return <Tooltip label={reason || label}>{btn}</Tooltip>;
}

function ServiceActions({ actions }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {actions.map((a) => (
        <ActionButton key={a.id} {...a} />
      ))}
    </div>
  );
}

// ─── Main tab ─────────────────────────────────────────────────────────────────

const ServicesTab = forwardRef(function ServicesTab({ data, onMutated }, ref) {
  const [rowStatus, setRowStatus] = useState({});
  const [setupOpen, setSetupOpen] = useState(false);
  const [turnSetupOpen, setTurnSetupOpen] = useState(false);
  const [defs, setDefs] = useState([]);
  const [settingsModal, setSettingsModal] = useState(null); // { id, kind: 'edit' | 'proxy' }
  const [confirmDisconnect, setConfirmDisconnect] = useState(null);
  const [busyAction, setBusyAction] = useState(null);
  const [statusTimers] = useState(() => new Map());

  const flow = useAdminSaveFlow({
    defs,
    onSaved: (nextSettings) => {
      if (Array.isArray(nextSettings)) setDefs(nextSettings);
      onMutated?.();
    },
  });

  const fetchDefs = async () => {
    try {
      const payload = await api.get("/api/admin/settings");
      setDefs(payload?.settings ?? []);
    } catch {
      // Editors show "Loading settings…" until defs arrive; rows still render.
    }
  };

  useEffect(() => {
    fetchDefs();
  }, []);

  const flashStatus = (key, type, label, ms = 3000) => {
    if (statusTimers.has(key)) clearTimeout(statusTimers.get(key));
    setRowStatus((prev) => ({ ...prev, [key]: { type, label } }));
    if (type !== "busy") {
      statusTimers.set(key, setTimeout(() => {
        setRowStatus((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }, ms));
    }
  };

  useImperativeHandle(ref, () => ({
    refresh: () => Promise.allSettled([
      api.get("/api/admin/services"),
      fetchDefs(),
    ]).then(() => {}),
  }), []);

  const mediaWorker = data?.mediaWorker || null;
  const remoteChannel = data?.remoteChannel || null;
  const storage = data?.storage || null;
  const database = data?.database || null;
  const turn = data?.turn || null;
  const push = data?.push || null;
  const proxies = data?.proxies || {};

  const workerDescription = mediaWorker?.configured
    ? mediaWorker.reachable
      ? `Reachable${mediaWorker.latencyMs != null ? ` · ${mediaWorker.latencyMs}ms` : ""}`
      : "Configured but unreachable."
    : "Local fallback mode — no external worker configured.";

  const remoteFeatureOn = Boolean(remoteChannel?.enabled);
  const remoteLinked = Boolean(remoteChannel?.telegramConfigured);
  const remoteEnvManaged = Boolean(remoteChannel?.telegramManagedByEnv);
  const remoteDescription = !remoteFeatureOn
    ? "Remote channel is disabled"
    : remoteEnvManaged
      ? "Telegram credentials are set in .env"
      : remoteLinked
        ? `Telegram linked${remoteChannel.telegramConnected ? " · connected" : ""}`
        : "Not linked — set up to link Telegram.";

  const storageReachable = storage?.reachable;
  const storageDescription =
    `Driver: ${storage?.driver || "local"}` +
    (storageReachable && storage?.latencyMs != null ? ` · ${storage.latencyMs}ms` : "");

  const isPostgres = database?.client === "postgres";
  const isDatabaseConfigured = database?.configured !== false;
  const databaseRemote = Boolean(database?.remote);
  const databaseDescription = !isDatabaseConfigured
    ? "Database disabled."
    : isPostgres
      ? database?.reachable === false
        ? "PostgreSQL configured but unreachable."
        : `PostgreSQL` +
          (database?.reachable && database?.latencyMs != null ? ` · ${database.latencyMs}ms` : "")
      : database?.reachable === false
        ? "SQLite unreachable."
        : `SQLite · local` +
          (database?.reachable && database?.latencyMs != null ? ` · ${database.latencyMs}ms` : "");

  const isTurnConfigured = Boolean(turn?.configured);
  const turnEnvManaged = Boolean(
    turn?.managedByEnv && Object.values(turn.managedByEnv).some(Boolean),
  );
  const turnDisabled = turn?.enabled === false;
  const turnDescription = turnDisabled
    ? "TURN is disabled in settings."
    : !isTurnConfigured
      ? "STUN only — no TURN relay configured."
      : turnEnvManaged
        ? "TURN settings are set in .env"
        : turn.reachable === false
          ? "Configured but unreachable."
          : (turn.managed ? "Cloudflare TURN" : "TURN relay") +
            (turn.reachable && turn.latencyMs != null ? ` · ${turn.latencyMs}ms` : "");

  // ── Test handlers ──────────────────────────────────────────────────────────

  const testByRefresh = (key, pick) => async () => {
    flashStatus(key, "busy", "Checking…");
    try {
      const payload = await api.get("/api/admin/services");
      const result = pick(payload);
      flashStatus(key, result.ok ? "success" : "error", result.label);
    } catch {
      flashStatus(key, "error", "Check failed");
    }
    onMutated?.();
  };

  const testViaPost = (key, url, okLabel) => async () => {
    flashStatus(key, "busy", "Testing…");
    try {
      const res = await apiFetch(url, { method: "POST" });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || "Test failed.");
      flashStatus(key, "success", payload.deliveredTo ? `${okLabel} (${payload.deliveredTo})` : okLabel);
    } catch (e) {
      flashStatus(key, "error", e.message || "Test failed.");
    }
    onMutated?.();
  };

  // ── Disconnect handlers ────────────────────────────────────────────────────

  const runDisconnect = async (kind) => {
    setBusyAction(kind);
    try {
      if (kind === "remote") {
        const res = await apiFetch("/api/admin/remote-channel/session", { method: "DELETE" });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(payload.error || "Disconnect failed.");
      } else if (kind === "turn") {
        const res = await apiFetch("/api/admin/turn/config", { method: "DELETE" });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(payload.error || "Disconnect failed.");
      } else if (kind === "worker") {
        const r = await api.put("/api/admin/settings", { settings: { WORKER_URL: "" } });
        if (!r.ok) throw new Error("Disconnect failed.");
        const payload = await r.json().catch(() => ({}));
        if (Array.isArray(payload.settings)) setDefs(payload.settings);
      }
      flashStatus(kind === "remote" ? "remote" : kind, "success", "Disconnected");
    } catch (e) {
      flashStatus(kind === "remote" ? "remote" : kind, "error", e.message || "Disconnect failed.");
    } finally {
      setBusyAction(null);
      setConfirmDisconnect(null);
      onMutated?.();
    }
  };

  const disconnectCopy = {
    remote: {
      title: "Disconnect Telegram?",
      message: "This unlinks the Telegram session. Remote channel mirroring from Telegram will stop until you link again.",
      confirmLabel: "Disconnect",
    },
    turn: {
      title: "Clear TURN configuration?",
      message: "This removes the saved TURN relay. Calls will fall back to STUN only.",
      confirmLabel: "Clear configuration",
    },
    worker: {
      title: "Clear worker URL?",
      message: "This removes the external media worker URL. Media processing will fall back to the local worker.",
      confirmLabel: "Clear URL",
    },
  };

  const openSettings = (rowId, kind = "proxy") => setSettingsModal({ id: rowId, kind });
  const handleModalSave = async () => {
    await flow.save();
    setSettingsModal(null);
  };

  // ── Row descriptors (single model for mobile cards + desktop table) ───────

  const rows = [
    {
      id: "remoteChannel",
      icon: TelegramIcon,
      label: "Remote channel",
      description: remoteDescription,
      proxy: proxies.telegram,
      status: !remoteFeatureOn
        ? { type: "error", label: "Disabled" }
        : remoteEnvManaged
          ? { type: "env" }
          : rowStatus.remote ||
            (remoteChannel
              ? remoteLinked
                ? { type: "success", label: "Connected" }
                : { type: "error", label: "Not configured" }
              : null),
      actions: [
        { id: "edit", label: "Edit Remote channel", icon: Pencil, disabled: !remoteFeatureOn || remoteEnvManaged, reason: remoteEnvManaged ? "Managed via environment variables" : null, onClick: () => setSetupOpen(true) },
        { id: "proxy", label: "Proxy Remote channel", icon: Globe, onClick: () => openSettings("remoteChannel") },
        { id: "health", label: "Health check Remote channel", icon: HeartPulse, disabled: !remoteFeatureOn, reason: !remoteFeatureOn ? "Remote channel is disabled" : null, onClick: testViaPost("remote", "/api/admin/remote-channel/test", "Connected") },
        { id: "disconnect", label: "Disconnect Remote channel", icon: Unplug, danger: true, disabled: !remoteFeatureOn || remoteEnvManaged || !remoteLinked || busyAction === "remote", reason: remoteEnvManaged ? "Managed via environment variables" : !remoteLinked ? "Telegram is not linked" : null, onClick: () => setConfirmDisconnect("remote") },
      ],
      proxyContent: (
        <div className="space-y-4">
          <ProxyUrlField service="telegram" flow={flow} />
          <ProxyUrlField service="songbirdRemote" flow={flow} />
        </div>
      ),
    },
    {
      id: "push",
      icon: Bell,
      iconAnim: "icon-anim-beat",
      label: "Push notifications",
      description: push?.configured
        ? push.subscriptionCount != null
          ? `${push.subscriptionCount} subscribed device${push.subscriptionCount === 1 ? "" : "s"}`
          : "VAPID configured."
        : "Not configured — set VAPID keys in .env.",
      proxy: proxies.push,
      status: rowStatus.push ||
        (push
          ? push.configured
            ? { type: "success", label: "Active" }
            : { type: "error", label: "Not configured" }
          : null),
      actions: [
        { id: "edit", label: "Edit Push notifications", icon: Pencil, disabled: true, reason: "No editable settings", onClick: () => {} },
        { id: "proxy", label: "Proxy Push notifications", icon: Globe, onClick: () => openSettings("push") },
        { id: "health", label: "Health check Push notifications", icon: HeartPulse, disabled: !push?.configured, reason: !push?.configured ? "Push notifications are not configured" : null, onClick: testViaPost("push", "/api/admin/push/test", "Sent") },
        { id: "disconnect", label: "Disconnect Push notifications", icon: Unplug, danger: true, disabled: true, reason: "Nothing to disconnect", onClick: () => {} },
      ],
      proxyContent: <ProxyUrlField service="push" flow={flow} />,
    },
    {
      id: "mediaWorker",
      icon: Clapper,
      iconAnim: "icon-anim-beat",
      label: "Media worker",
      description: workerDescription,
      proxy: proxies.worker,
      status: rowStatus.worker ||
        (mediaWorker
          ? mediaWorker.reachable || !mediaWorker.configured
            ? { type: "success", label: "Active" }
            : { type: "error", label: "Inactive" }
          : null),
      actions: [
        { id: "edit", label: "Edit Media worker", icon: Pencil, onClick: () => openSettings("mediaWorker", "edit") },
        { id: "proxy", label: "Proxy Media worker", icon: Globe, onClick: () => openSettings("mediaWorker") },
        { id: "health", label: "Health check Media worker", icon: HeartPulse, onClick: testByRefresh("worker", (p) => p?.mediaWorker?.reachable || !p?.mediaWorker?.configured ? { ok: true, label: "Active" } : { ok: false, label: "Inactive" }) },
        { id: "disconnect", label: "Disconnect Media worker", icon: Unplug, danger: true, disabled: !mediaWorker?.configured || flow.defsByKey.WORKER_URL?.envLocked || busyAction === "worker", reason: flow.defsByKey.WORKER_URL?.envLocked ? "Managed via environment variables" : !mediaWorker?.configured ? "No external worker configured" : null, onClick: () => setConfirmDisconnect("worker") },
      ],
      editContent: flow.defsByKey.WORKER_URL ? (
        <div className="space-y-3">
          <div className={cardCls}>
          <div className="settings-row flex items-start gap-3 p-4">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center text-slate-400 dark:text-slate-500">
              <Link size={20} className="icon-anim-swing" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">Worker URL</p>
                {flow.defsByKey.WORKER_URL.envLocked && (
                  <Tooltip label="WORKER_URL">
                    <span tabIndex={0} className="inline-flex cursor-help items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-500 dark:bg-white/10 dark:text-slate-400">
                      <KeyRound size={9} /> environment
                    </span>
                  </Tooltip>
                )}
              </div>
              <p className="mt-0.5 text-[11px] text-slate-400 dark:text-slate-500">Base URL of the external media worker.</p>
              <input
                type="text"
                value={flow.effectiveValue(flow.defsByKey.WORKER_URL)}
                disabled={flow.defsByKey.WORKER_URL.envLocked}
                onChange={(e) => flow.setValue("WORKER_URL", e.target.value)}
                placeholder="https://worker.example.com"
                aria-label="Media worker URL"
                className="mt-2 w-full rounded-xl border border-emerald-200/70 bg-white/90 px-3 py-2 text-sm text-slate-700 outline-hidden transition placeholder:text-slate-300 hover:border-emerald-300 focus:border-emerald-400 focus:ring-2 focus:ring-emerald-300/40 disabled:cursor-not-allowed dark:border-emerald-500/30 dark:bg-slate-900/50 dark:text-slate-200 dark:placeholder-slate-600"
              />
            </div>
          </div>
          </div>
          {flow.defsByKey.STORAGE_PROCESSING_TIMEOUT_MS && (
            <div className={cardCls}>
            <div className="settings-row flex items-center gap-3 p-4">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center text-slate-400 dark:text-slate-500">
                <Clock12 size={20} className="icon-anim-swing" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">Worker fallback timeout</p>
                  {flow.defsByKey.STORAGE_PROCESSING_TIMEOUT_MS.envLocked && (
                    <Tooltip label="STORAGE_PROCESSING_TIMEOUT_MS">
                      <span tabIndex={0} className="inline-flex cursor-help items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-500 dark:bg-white/10 dark:text-slate-400">
                        <KeyRound size={9} /> environment
                      </span>
                    </Tooltip>
                  )}
                </div>
                <p className="mt-0.5 text-[11px] text-slate-400 dark:text-slate-500">
                  Milliseconds before the local worker handles media in auto mode. (ms)
                </p>
              </div>
              <div className="shrink-0">
                <NumberInput
                  ariaLabel="Worker fallback timeout"
                  value={flow.effectiveValue(flow.defsByKey.STORAGE_PROCESSING_TIMEOUT_MS)}
                  onChange={(v) => flow.setValue("STORAGE_PROCESSING_TIMEOUT_MS", v)}
                  min={flow.defsByKey.STORAGE_PROCESSING_TIMEOUT_MS.min}
                  max={flow.defsByKey.STORAGE_PROCESSING_TIMEOUT_MS.max}
                  disabled={flow.defsByKey.STORAGE_PROCESSING_TIMEOUT_MS.envLocked}
                />
              </div>
            </div>
            </div>
          )}
        </div>
      ) : (
        <p className="text-xs text-slate-400 dark:text-slate-500">Loading settings…</p>
      ),
      proxyContent: <ProxyUrlField service="worker" flow={flow} />
    },
    {
      id: "storage",
      icon: PackageOpen,
      iconAnim: "icon-anim-drop",
      label: "Storage",
      description: storageDescription,
      proxy: proxies.storage,
      status: rowStatus.storage ||
        (storage
          ? storageReachable === false
            ? { type: "error", label: "Unreachable" }
            : { type: "success", label: "Active" }
          : null),
      actions: [
        { id: "edit", label: "Edit Storage", icon: Pencil, disabled: true, reason: "Configured via environment variables", onClick: () => {} },
        { id: "proxy", label: "Proxy Storage", icon: Globe, onClick: () => openSettings("storage") },
        { id: "health", label: "Health check Storage", icon: HeartPulse, onClick: testByRefresh("storage", (p) => p?.storage?.reachable === false ? { ok: false, label: "Unreachable" } : { ok: true, label: "Active" }) },
        { id: "disconnect", label: "Disconnect Storage", icon: Unplug, danger: true, disabled: true, reason: "Configured via environment variables", onClick: () => {} },
      ],
      proxyContent: <ProxyUrlField service="storage" flow={flow} />,
    },
    {
      id: "turn",
      icon: PhoneCall,
      label: "TURN server",
      description: turnDescription,
      proxy: proxies.turnApi,
      status: turnDisabled
        ? { type: "error", label: "Disabled" }
        : !isTurnConfigured
          ? { type: "error", label: "Not configured" }
          : turnEnvManaged
            ? { type: "env" }
            : rowStatus.turn ||
              (turn
                ? turn.reachable === false
                  ? { type: "error", label: "Unreachable" }
                  : { type: "success", label: "Active" }
                : null),
      actions: [
        { id: "edit", label: "Edit TURN server", icon: Pencil, disabled: turnDisabled, reason: turnDisabled ? "TURN is disabled in settings" : null, onClick: () => setTurnSetupOpen(true) },
        { id: "proxy", label: "Proxy TURN server", icon: Globe, onClick: () => openSettings("turn") },
        { id: "health", label: "Health check TURN server", icon: HeartPulse, disabled: turnDisabled || !isTurnConfigured, reason: turnDisabled ? "TURN is disabled in settings" : !isTurnConfigured ? "No TURN relay configured" : null, onClick: testViaPost("turn", "/api/admin/turn/test", "Reachable") },
        { id: "disconnect", label: "Disconnect TURN server", icon: Unplug, danger: true, disabled: turnDisabled || !isTurnConfigured || turnEnvManaged || busyAction === "turn", reason: turnEnvManaged ? "Managed via environment variables" : !isTurnConfigured ? "No TURN relay configured" : null, onClick: () => setConfirmDisconnect("turn") },
      ],
      proxyContent: <ProxyUrlField service="turnApi" flow={flow} />,
    },
    {
      id: "database",
      icon: Database,
      iconAnim: "icon-anim-drop",
      label: "Database",
      description: databaseDescription,
      proxy: proxies.database,
      status: !isDatabaseConfigured
        ? { type: "error", label: "Disabled" }
        : rowStatus.database ||
          (database
            ? database.reachable === false
              ? { type: "error", label: "Unreachable" }
              : { type: "success", label: "Active" }
            : null),
      actions: [
        { id: "edit", label: "Edit Database", icon: Pencil, disabled: true, reason: "Configured via environment variables", onClick: () => {} },
        { id: "proxy", label: "Proxy Database", icon: Globe, disabled: !databaseRemote, reason: "Proxy applies to remote PostgreSQL only", onClick: () => openSettings("database") },
        { id: "health", label: "Health check Database", icon: HeartPulse, disabled: !isDatabaseConfigured, onClick: testByRefresh("database", (p) => p?.database?.reachable === false ? { ok: false, label: "Unreachable" } : { ok: true, label: "Active" }) },
        { id: "disconnect", label: "Disconnect Database", icon: Unplug, danger: true, disabled: true, reason: "Database cannot be disconnected", onClick: () => {} },
      ],
      proxyContent: <ProxyUrlField service="database" flow={flow} />,
    },
  ];

  const globalDef = flow.defsByKey.GLOBAL_PROXY_URL;
  const thCls = "px-4 py-3 text-left text-xs font-semibold text-slate-500 dark:text-slate-400";
  const tdCls = "px-4 py-2.5";

  return (
    <div className="space-y-5">
      <AdminSaveBar flow={flow} />

      <div className="space-y-2 rounded-2xl border border-emerald-200/70 bg-white/90 p-4 dark:border-emerald-500/30 dark:bg-slate-950/50">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-700 dark:text-slate-200">
            <Globe size={16} className="text-emerald-600 dark:text-emerald-400" /> Global proxy
          </span>
          {globalDef?.envLocked && (
            <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-500 dark:bg-white/10 dark:text-slate-400">
              <KeyRound size={9} /> environment
            </span>
          )}
        </div>
        {globalDef ? (
          <>
            <input
              type="text"
              value={flow.effectiveValue(globalDef)}
              disabled={globalDef.envLocked}
              onChange={(e) => flow.setValue("GLOBAL_PROXY_URL", e.target.value)}
              placeholder="http://proxy.example.com:8080"
              aria-label="Global proxy URL"
              className="w-full rounded-xl border border-emerald-200/70 bg-white/90 px-3 py-2 text-sm text-slate-700 outline-hidden transition placeholder:text-slate-300 hover:border-emerald-300 focus:border-emerald-400 focus:ring-2 focus:ring-emerald-300/40 disabled:cursor-not-allowed disabled:opacity-50 dark:border-emerald-500/30 dark:bg-slate-900/50 dark:text-slate-200 dark:placeholder-slate-600"
            />
            <p className="text-[11px] text-slate-400 dark:text-slate-500">
              Services without their own proxy URL use this (http/https/socks4/socks5). Local targets always bypass it.
            </p>
          </>
        ) : (
          <p className="text-xs text-slate-400 dark:text-slate-500">Loading settings…</p>
        )}
      </div>

      {/* Mobile cards */}
      <div className="space-y-2 sm:hidden">
        {rows.map((row) => {
          const Icon = row.icon;
          return (
            <div
              key={row.id}
              role="group"
              aria-label={row.label}
              data-service-row={row.id}
              className="rounded-2xl border border-emerald-200/70 bg-white/90 dark:border-emerald-500/30 dark:bg-slate-950/50"
            >
              <div className="p-4">
                <div className="flex items-start gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center text-emerald-600 dark:text-emerald-400">
                    <Icon size={22} className={row.iconAnim || "icon-anim-sway"} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-slate-700 dark:text-slate-200">{row.label}</p>
                        {row.description && (
                          <p className="truncate text-[11px] text-slate-400 dark:text-slate-500 max-[420px]:hidden">{row.description}</p>
                        )}
                      </div>
                      <div className="shrink-0">
                        <ServiceActions actions={row.actions} />
                      </div>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
                      {row.status && <StatusBadge status={row.status} />}
                      <span className="text-slate-500 dark:text-slate-400">{proxyStateText(row.proxy)}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Desktop table (Users/Chats pattern) */}
      <div className={"hidden overflow-hidden sm:block " + cardCls}>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-100 dark:border-white/5">
              <tr>
                <th className={thCls}>Service</th>
                <th className={thCls + " w-[150px]"}>State</th>
                <th className={thCls + " w-[210px]"}>Proxy</th>
                <th className={thCls}>Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50 dark:divide-white/4">
              {rows.map((row) => {
                const Icon = row.icon;
                      return (
                  <Fragment key={row.id}>
                    <tr key={row.id} className="hover:bg-emerald-50/30 dark:hover:bg-emerald-500/5">
                      <td className={tdCls}>
                        <div className="flex min-w-0 items-center gap-2.5">
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center text-emerald-600 dark:text-emerald-400">
                            <Icon size={22} className={row.iconAnim || "icon-anim-sway"} />
                          </div>
                          <div className="min-w-0">
                            <p className="truncate text-xs font-semibold text-slate-700 dark:text-slate-200">{row.label}</p>
                            {row.description && (
                              <p className="truncate text-[11px] text-slate-400 dark:text-slate-500">{row.description}</p>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className={tdCls}>
                        {row.status && <StatusBadge status={row.status} />}
                      </td>
                      <td className={tdCls + " text-[11px] text-slate-500 dark:text-slate-400"}>
                        {proxyStateText(row.proxy)}
                      </td>
                      <td className={tdCls}>
                        <ServiceActions actions={row.actions} />
                      </td>
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {settingsModal && (() => {
        const row = rows.find((r) => r.id === settingsModal.id);
        if (!row) return null;
        const content = settingsModal.kind === "edit" ? row.editContent : row.proxyContent;
        return (
          <Modal title={`${row.label} settings`} onClose={() => setSettingsModal(null)}>
            <div className="space-y-4">
              {content}
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setSettingsModal(null)}
                  className={btnSecondary + " disabled:cursor-not-allowed disabled:opacity-50"}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleModalSave}
                  disabled={flow.saving || !flow.hasDirty}
                  className={btnPrimary + " disabled:cursor-not-allowed disabled:opacity-50"}
                >
                  {flow.saving ? "Saving…" : "Save"}
                </button>
              </div>
            </div>
          </Modal>
        );
      })()}

      <RemoteChannelSetupModal
        open={setupOpen}
        onClose={() => setSetupOpen(false)}
        onChanged={() => onMutated?.()}
      />
      <TurnSetupModal
        open={turnSetupOpen}
        onClose={() => setTurnSetupOpen(false)}
        onChanged={() => onMutated?.()}
      />
      {confirmDisconnect && (
        <ConfirmModal
          open
          title={disconnectCopy[confirmDisconnect].title}
          message={disconnectCopy[confirmDisconnect].message}
          confirmLabel={disconnectCopy[confirmDisconnect].confirmLabel}
          busy={busyAction === confirmDisconnect}
          onConfirm={() => runDisconnect(confirmDisconnect)}
          onClose={() => setConfirmDisconnect(null)}
        />
      )}
      <RestartRequiredModal flow={flow} />
    </div>
  );
});

export default ServicesTab;
