// ordinary.click — inline banner, error-text and busy-button helpers

export const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

export const SESSION_EXPIRED = "Session expired. Please sign in again.";

export const errorText = (err) => String(err?.message ?? "").trim();

export const isUnauthorized = (err) => err?.status === 401;

export function showBanner(el, text, actionHtml = "") {
  el.innerHTML = esc(text) + (actionHtml ? ` ${actionHtml}` : "");
  el.hidden = false;
}

export function clearBanner(el) {
  el.innerHTML = "";
  el.textContent = "";
  el.hidden = true;
}

export async function runBusy(button, busyLabel, task, onBusy = () => {}) {
  if (button.disabled) return { skipped: true };
  const label = button.textContent;
  button.disabled = true;
  button.textContent = busyLabel;
  onBusy(true);
  try {
    await task();
    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  } finally {
    onBusy(false);
    button.disabled = false;
    button.textContent = label;
  }
}
