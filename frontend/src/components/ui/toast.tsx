"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

import { Icon, type IconName } from "./icons";

export type ToastKind = "success" | "error" | "info";
type Toast = { id: number; message: string; kind: ToastKind };
type ShowToast = (message: string, kind?: ToastKind) => void;

const ToastContext = createContext<ShowToast>(() => {});

const ICON: Record<ToastKind, IconName> = { success: "check", error: "x", info: "message" };

/** The notification card under the nav (one at a time, like the prototype). */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null);
  const [visible, setVisible] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const nextId = useRef(0);

  const show = useCallback<ShowToast>((message, kind = "info") => {
    clearTimeout(timer.current);
    setToast({ id: ++nextId.current, message, kind });
    setVisible(false);
    // Restart the slide-in on the next frame.
    requestAnimationFrame(() => setVisible(true));
    timer.current = setTimeout(() => setVisible(false), kind === "error" ? 5000 : 3200);
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div
        className={`toast${toast ? ` toast--${toast.kind}` : ""}${visible ? " is-on" : ""}`}
        role={toast?.kind === "error" ? "alert" : "status"}
        aria-live="polite"
      >
        {toast && (
          <>
            <span className="toast__ic">
              <Icon name={ICON[toast.kind]} />
            </span>
            <p className="toast__msg">{toast.message}</p>
            <button
              className="toast__close"
              type="button"
              aria-label="Dismiss"
              onClick={() => setVisible(false)}
            >
              <Icon name="x" />
            </button>
          </>
        )}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ShowToast {
  return useContext(ToastContext);
}
