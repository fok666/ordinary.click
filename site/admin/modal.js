// ordinary.click — shared dialog lifecycle for the admin modals

export function createModal({
  el,
  cancel,
  initialFocus,
  onClose = () => {},
  focusAfterClose = (opener) => opener,
  doc = globalThis.document ?? null,
}) {
  let opener = null;
  let busy = false;

  const modal = {
    open(o) {
      opener = o ?? null;
      el.hidden = false;
      initialFocus?.focus?.();
    },
    close() {
      if (busy) return false;
      el.hidden = true;
      onClose();
      const target = focusAfterClose(opener);
      opener = null;
      target?.focus?.();
      return true;
    },
    setBusy(b) {
      busy = Boolean(b);
      if (cancel) cancel.disabled = busy;
    },
    get busy() {
      return busy;
    },
    get isOpen() {
      return !el.hidden;
    },
  };

  el.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !el.hidden) modal.close();
  });
  cancel?.addEventListener("click", () => modal.close());
  // Fallback for Escape pressed once focus has fallen to <body>; any other target is el's own listener's job.
  const focusIsOnPage = (target) => target === doc || target === doc.body || target === doc.documentElement;
  doc?.addEventListener?.("keydown", (e) => {
    if (e.key === "Escape" && !e.defaultPrevented && !el.hidden && focusIsOnPage(e.target)) {
      if (modal.close()) e.preventDefault();
    }
  });

  return modal;
}
