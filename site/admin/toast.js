// ordinary.click — undo-before-delete toasts. A delete hides its item at once; the DELETE is
// sent only when the undo window expires. Several pending deletes run independently.

import { esc as escText } from "./feedback.js";

export const UNDO_MS = 5000;

export function createUndoToasts({
  root,
  esc = escText,
  onChange = () => {},
  ms = UNDO_MS,
  setTimer = (fn, delay) => globalThis.setTimeout(fn, delay),
  clearTimer = (id) => globalThis.clearTimeout(id),
  focusedUndoId = () => globalThis.document?.activeElement?.dataset?.undoId ?? null,
} = {}) {
  const entries = new Map(); // id -> { key, label, commit, onError, timer, sending }
  let nextId = 1;

  // Re-renders the toasts. Keyboard focus on an Undo button (or the one named by focusId) survives the rewrite.
  function render(focusId = focusedUndoId()) {
    root.innerHTML = [...entries.entries()]
      .map(
        ([id, e]) =>
          `<div class="undo-toast"><span class="undo-toast-text">Deleted ${esc(e.label)}.</span>` +
          (e.sending ? "" : ` <button type="button" class="ghost sm" data-undo-id="${id}">Undo</button>`) +
          `</div>`,
      )
      .join("");
    if (focusId != null) root.querySelector?.(`[data-undo-id="${focusId}"]`)?.focus?.();
  }

  function forget(id) {
    entries.delete(id);
    render();
    onChange();
  }

  async function fire(id) {
    const e = entries.get(id);
    if (!e) return;
    e.timer = null;
    e.sending = true;
    render();
    try {
      await e.commit();
    } catch (err) {
      e.onError?.(err);
    } finally {
      forget(id);
    }
  }

  function undo(id) {
    const e = entries.get(id);
    if (!e || e.sending) return false;
    clearTimer(e.timer);
    forget(id);
    return true;
  }

  root.addEventListener("click", (event) => {
    const button = event.target?.closest?.("[data-undo-id]");
    if (button) undo(Number(button.dataset.undoId));
  });

  return {
    // { key, label, commit, onError }: hides the item now and calls commit() after UNDO_MS unless undone.
    schedule({ key, label, commit, onError }) {
      if ([...entries.values()].some((e) => e.key === key)) return false;
      const id = nextId++;
      const entry = { key, label, commit, onError, timer: null, sending: false };
      entry.timer = setTimer(() => fire(id), ms);
      entries.set(id, entry);
      render(String(id)); // focus moves to the new Undo button so keyboard users can reach it
      onChange();
      return true;
    },
    undo,
    // Drops every delete whose DELETE has not been sent (sign-out, session expiry): nothing fires without a session.
    cancelPending() {
      let dropped = false;
      for (const [id, e] of [...entries.entries()]) {
        if (e.sending) continue;
        clearTimer(e.timer);
        entries.delete(id);
        dropped = true;
      }
      if (!dropped) return;
      render();
      onChange();
    },
    isPending(key) {
      return [...entries.values()].some((e) => e.key === key);
    },
  };
}
