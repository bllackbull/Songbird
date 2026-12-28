/**
 * AdminSaveBar.jsx — shared Settings/Services save top bar + restart modal.
 * See useAdminSaveFlow.js for the draft/save state behind `flow`.
 */
import { AlertCircle, Check, LoaderCircle } from "../../icons/lucide.js";
import { btnPrimary } from "./adminShared.js";
import ConfirmModal from "../modals/ConfirmModal.jsx";

/** The Settings top bar: toast or unsaved-count, optional right-side actions, Save. */
export function AdminSaveBar({ flow, rightSlot }) {
  const { toast, hasDirty, dirtyKeys, saving, save } = flow;
  return (
    <div className="flex min-h-9 items-center gap-3">
      <div className="min-w-0 flex-1">
        {toast.msg && (
          <div
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium ${
              toast.type === "error"
                ? "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"
                : "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300"
            }`}
          >
            {toast.type === "error" ? (
              <AlertCircle size={12} />
            ) : (
              <Check size={12} />
            )}
            {toast.msg}
          </div>
        )}
        {!toast.msg && hasDirty && (
          <span className="text-xs text-amber-600 dark:text-amber-400">
            {dirtyKeys.length} unsaved change
            {dirtyKeys.length !== 1 ? "s" : ""}
          </span>
        )}
      </div>

      {rightSlot}
      <button
        type="button"
        onClick={() => save()}
        disabled={saving || !hasDirty}
        className={
          btnPrimary + " disabled:cursor-not-allowed disabled:opacity-50"
        }
      >
        {saving ? (
          <LoaderCircle size={13} className="animate-spin" />
        ) : (
          <Check size={13} className="icon-anim-pop" />
        )}
        Save
      </button>
    </div>
  );
}

/** The "Restart required" confirmation shown after saving restart-flagged keys. */
export function RestartRequiredModal({ flow }) {
  const { restartOpen, restarting, confirmRestart, closeRestart } = flow;
  return (
    <ConfirmModal
      open={restartOpen}
      title="Restart required"
      message="Settings saved. One or more changes require a service restart to take effect. Restart now?"
      confirmLabel={restarting ? "Restarting…" : "Restart now"}
      busy={restarting}
      onConfirm={() => confirmRestart()}
      onClose={closeRestart}
    />
  );
}
