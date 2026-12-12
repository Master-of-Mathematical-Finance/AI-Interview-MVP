"use client";

import { useEffect, useRef } from "react";

import { Icon } from "./icons";

interface ModalProps {
  onClose: () => void;
  /** id of the element that names the dialog. */
  labelledBy?: string;
  label?: string;
  children: React.ReactNode;
}

/**
 * The prototype's modal: a blurred backdrop and a scrolling panel. Esc and the
 * backdrop close it; focus moves into the panel and back to the opener on close.
 */
export function Modal({ onClose, labelledBy, label, children }: ModalProps) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);

  useEffect(() => {
    close.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panel.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close.current();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      opener?.focus?.({ preventScroll: true });
    };
  }, []);

  return (
    <div className="modal">
      <div className="modal__backdrop" onClick={() => close.current()} />
      <div
        className="modal__panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-label={labelledBy ? undefined : label}
        tabIndex={-1}
        ref={panel}
      >
        <button className="icon-btn modal__close" type="button" aria-label="Close" onClick={() => close.current()}>
          <Icon name="x" />
        </button>
        <div className="modal__scroll">{children}</div>
      </div>
    </div>
  );
}
