import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useOverlayBack } from "../../hooks/chat/useOverlayBack.js";

const SCREEN_GAP = 12;

export default function AppContextMenu({ menu, onClose }) {
  const menuRef = useRef(null);
  const [desktopPosition, setDesktopPosition] = useState({ x: 0, y: 0 });
  const [verticalPlacement, setVerticalPlacement] = useState("below");
  const [focusedIndex, setFocusedIndex] = useState(-1);
  // System back dismisses the menu instead of exiting.
  useOverlayBack(Boolean(menu), onClose, "sbContextMenu");

  useEffect(() => {
    if (!menu) return undefined;
    // Reset focused index and move focus into the menu
    setFocusedIndex(0);
    return undefined;
  }, [menu]);

  // Focus the active menu item whenever focusedIndex changes
  useEffect(() => {
    if (!menu || focusedIndex < 0) return;
    const container = menuRef.current;
    if (!container) return;
    const items = container.querySelectorAll('[role="menuitem"]');
    const target = items[focusedIndex];
    if (target) {
      try {
        target.focus({ preventScroll: true });
      } catch {
        target.focus();
      }
    }
  }, [focusedIndex, menu]);

  useEffect(() => {
    if (!menu) return undefined;
    const itemCount = menu.items.length + (menu.reactions?.length || 0);
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        onClose?.();
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowRight") {
        event.preventDefault();
        setFocusedIndex((prev) => (prev + 1) % itemCount);
        return;
      }
      if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
        event.preventDefault();
        setFocusedIndex((prev) => (prev - 1 + itemCount) % itemCount);
        return;
      }
      if (event.key === "Home") {
        event.preventDefault();
        setFocusedIndex(0);
        return;
      }
      if (event.key === "End") {
        event.preventDefault();
        setFocusedIndex(itemCount - 1);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [menu, onClose]);

  useEffect(() => {
    const targetEl = menu?.targetEl;
    if (!menu || !targetEl || typeof MutationObserver === "undefined") return undefined;
    if (!targetEl.isConnected) {
      onClose?.();
      return undefined;
    }
    const observer = new MutationObserver(() => {
      if (!targetEl.isConnected) {
        observer.disconnect();
        onClose?.();
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });
    return () => observer.disconnect();
  }, [menu, onClose]);

  useLayoutEffect(() => {
    if (!menu || !menuRef.current || typeof window === "undefined") return;
    const rect = menuRef.current.getBoundingClientRect();
    const nextX = Math.min(
      Math.max(SCREEN_GAP, Number(menu.point?.x || 0)),
      window.innerWidth - rect.width - SCREEN_GAP,
    );
    const preferY = Number(menu.point?.y || 0);
    const fitsBelow = preferY + rect.height + SCREEN_GAP <= window.innerHeight;
    const nextY = fitsBelow
      ? preferY
      : Math.max(SCREEN_GAP, preferY - rect.height);
    setDesktopPosition({ x: nextX, y: nextY });
    setVerticalPlacement(fitsBelow ? "below" : "above");
  }, [menu]);

  if (!menu || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 z-200"
      onContextMenu={(event) => event.preventDefault()}
    >
      <button
        type="button"
        aria-label="Close context menu"
        className="absolute inset-0 h-full w-full cursor-default border-0 bg-transparent p-0"
        onClick={() => onClose?.()}
      />

      <div
        ref={menuRef}
        role="menu"
        aria-label="Context menu"
        className={`fixed max-h-[calc(100dvh-1.5rem)] overflow-y-auto rounded-[1.25rem] border border-slate-300/80 bg-white text-slate-900 shadow-[0_18px_46px_rgba(15,23,42,0.2)] dark:border-white/10 dark:bg-slate-800 dark:text-slate-100 ${
          verticalPlacement === "below"
            ? "sb-context-menu-open-down"
            : "sb-context-menu-open-up"
        }`}
        style={{
          top: `${desktopPosition.y}px`,
          left: `${desktopPosition.x}px`,
          minWidth: "220px",
          width: menu.reactions?.length ? "318px" : undefined,
          maxWidth: menu.reactions?.length ? "calc(100vw - 24px)" : "min(280px, calc(100vw - 24px))",
          transformOrigin:
            verticalPlacement === "below" ? "top left" : "bottom left",
        }}
      >
        {menu.reactions?.length > 0 && (
          <div className="grid grid-cols-7 border-b border-slate-200 p-1 dark:border-white/10" aria-label="Reactions" role="group">
            {menu.reactions.map((item, index) => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                aria-label={`${item.selected ? "Remove" : "React with"} ${item.label}`}
                tabIndex={focusedIndex === index ? 0 : -1}
                onFocus={() => setFocusedIndex(index)}
                onClick={() => {
                  item.onSelect();
                  onClose?.();
                }}
                className={`flex h-11 w-full items-center justify-center rounded-full text-xl transition hover:bg-emerald-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-500 dark:hover:bg-emerald-500/20 ${
                  item.selected ? "bg-emerald-100 dark:bg-emerald-500/30" : ""
                }`}
              >
                {item.emoji}
              </button>
            ))}
          </div>
        )}
        <div className="py-1.5">
          {menu.items.map((item, index) => {
            const itemIndex = index + (menu.reactions?.length || 0);
            const Icon = item.icon;
            const isDisabled = Boolean(item.disabled);
            return (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                disabled={isDisabled}
                tabIndex={focusedIndex === itemIndex ? 0 : -1}
                onClick={() => {
                  if (isDisabled) return;
                  item.onSelect?.();
                  onClose?.();
                }}
                onFocus={() => setFocusedIndex(itemIndex)}
                className={`flex w-full items-center gap-3 px-4 py-3 text-left text-sm transition ${
                  isDisabled
                    ? "cursor-not-allowed opacity-50 text-slate-400 dark:text-slate-500"
                    : item.danger
                      ? "text-rose-600 dark:text-rose-300 hover:bg-black/5 dark:hover:bg-white/10"
                      : "hover:bg-black/5 dark:hover:bg-white/10"
                }`}
              >
                {Icon ? (
                  <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center" aria-hidden="true">
                    <Icon size={16} />
                  </span>
                ) : null}
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
}
