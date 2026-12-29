/**
 * useAdminSaveFlow.jsx — shared draft/save/restart flow for admin tabs that
 * edit settings (Settings tab, Services tab proxy editors).
 *
 * Extracted from SettingsTab: dirty tracking against server defs, the
 * "N unsaved changes" + Save top bar, PUT /api/admin/settings, and the
 * "Restart required" modal flow. Drafts (localVals) are never cleared by
 * incoming defs refreshes — only by a successful save or explicit reset.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "./adminShared.js";

export function useAdminSaveFlow({ defs = [], onSaved, onSaveExtra } = {}) {
  const [localVals, setLocalVals] = useState({});
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState({ msg: "", type: "ok" });
  const [restartOpen, setRestartOpen] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const toastRef = useRef(null);
  useEffect(
    () => () => {
      if (toastRef.current) clearTimeout(toastRef.current);
    },
    [],
  );

  const flash = (msg, type = "ok") => {
    if (toastRef.current) clearTimeout(toastRef.current);
    setToast({ msg, type });
    toastRef.current = setTimeout(
      () => setToast({ msg: "", type: "ok" }),
      4000,
    );
  };

  const defsByKey = useMemo(
    () => Object.fromEntries(defs.map((d) => [d.key, d])),
    [defs],
  );

  const dirtyKeys = defs
    .filter((def) => {
      const local = localVals[def.key];
      if (local === undefined) return false;
      return local !== String(def.value ?? def.defaultVal ?? "");
    })
    .map((def) => def.key);

  const hasDirty = dirtyKeys.length > 0;

  const setValue = (key, val) => {
    // Never track changes for env-locked keys — they can't be saved
    if (defsByKey[key]?.envLocked) return;
    setLocalVals((prev) => ({ ...prev, [key]: val }));
  };

  const clearDraft = () => setLocalVals({});

  // Drop draft edits for specific keys only (e.g. a modal's Cancel button),
  // leaving other pending changes untouched.
  const discardKeys = (keys) => {
    if (!keys?.length) return;
    setLocalVals((prev) => {
      const next = { ...prev };
      for (const key of keys) delete next[key];
      return next;
    });
  };

  const effectiveValue = (def) =>
    localVals[def.key] !== undefined
      ? localVals[def.key]
      : String(def.value ?? def.defaultVal ?? "");

  const save = async () => {
    if (!hasDirty) return { restartNeeded: false };
    setSaving(true);
    const savedKeys = dirtyKeys;
    const updates = {};
    for (const key of savedKeys) updates[key] = localVals[key];
    // Global proxy: enabling it with an empty URL is a no-op — persist it
    // back off so the toggle never stays on with nothing to use.
    if (updates.GLOBAL_PROXY_ENABLED === "true") {
      const urlVal =
        updates.GLOBAL_PROXY_URL ??
        String(defsByKey.GLOBAL_PROXY_URL?.value ?? defsByKey.GLOBAL_PROXY_URL?.defaultVal ?? "");
      if (!String(urlVal).trim()) updates.GLOBAL_PROXY_ENABLED = "false";
    }
    try {
      const r = await api.put("/api/admin/settings", { settings: updates });
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        const firstError = d.errors ? Object.values(d.errors)[0] : d.error;
        flash(firstError || "Save failed.", "error");
        if (d.settings) {
          onSaved?.(d.settings);
          setLocalVals({});
        }
        return { restartNeeded: false };
      }
      const d = await r.json();
      onSaved?.(d.settings ?? defs);
      onSaveExtra?.(savedKeys);
      setLocalVals({});

      const needsRestart = savedKeys.some((key) => defsByKey[key]?.restart);
      if (needsRestart) {
        setRestartOpen(true);
      } else {
        flash("Settings saved.");
      }
      return { restartNeeded: needsRestart };
    } catch {
      flash("Save failed.", "error");
      return { restartNeeded: false };
    } finally {
      setSaving(false);
    }
  };

  const confirmRestart = async () => {
    setRestarting(true);
    try {
      await api.post("/api/admin/service/restart", {});
      flash("Restarting… the app will be briefly unavailable.");
    } catch {
      flash("Restart failed.", "error");
    } finally {
      setRestarting(false);
      setRestartOpen(false);
    }
  };

  const closeRestart = () => {
    if (!restarting) {
      setRestartOpen(false);
      flash("Settings saved. Restart the service when ready.");
    }
  };

  return {
    localVals,
    dirtyKeys,
    hasDirty,
    saving,
    toast,
    flash,
    defsByKey,
    setValue,
    clearDraft,
    discardKeys,
    effectiveValue,
    save,
    restartOpen,
    restarting,
    confirmRestart,
    closeRestart,
  };
}
