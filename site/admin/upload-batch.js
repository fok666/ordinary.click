// ordinary.click — one-file-at-a-time upload batch with in-place rows

import { esc, isUnauthorized } from "./feedback.js";

function row(entry) {
  const name = esc(entry.file.name);
  if (entry.state === "pending") return `<p class="upload-pending">Uploading ${name}…</p>`;
  if (entry.state === "ok") {
    return entry.known
      ? `<p class="upload-ok">✓ ${name} already in gallery; pre-upload metadata not applied</p>`
      : `<p class="upload-ok">✓ ${name} uploaded</p>`;
  }
  return `<p class="upload-fail">✗ ${name}: ${esc(entry.message)}</p>`;
}

export function createUploadBatch({ list, upload }) {
  let entries = [];

  const render = () => {
    list.innerHTML = entries.map(row).join("");
  };

  async function attempt(entry) {
    entry.state = "pending";
    render();
    try {
      await upload(entry.file, (hash) => {
        entry.known = entry.existing.has(hash);
        if (entry.known) return {};
        return entry.edits ? { ...entry.meta, edits: entry.edits } : entry.meta;
      });
      entry.state = "ok";
    } catch (err) {
      entry.state = "fail";
      entry.message = err?.message;
      if (isUnauthorized(err)) {
        render();
        return "expired";
      }
    }
    render();
  }

  return {
    async run(files, meta, existing, editsList = null) {
      entries = [];
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const fileMeta = Array.isArray(meta) ? meta[i] || {} : meta;
        const edits = Array.isArray(editsList) ? editsList[i] || null : null;
        const entry = { file, meta: fileMeta, existing, edits, state: "pending", known: false, message: "" };
        entries.push(entry);
        if ((await attempt(entry)) === "expired") return { expired: true };
      }
      return { expired: false };
    },
    async retry() {
      for (const entry of entries.filter((e) => e.state === "fail")) {
        if ((await attempt(entry)) === "expired") return { expired: true };
      }
      return { expired: false };
    },
    failedCount: () => entries.filter((e) => e.state === "fail").length,
    reset() {
      entries = [];
      list.innerHTML = "";
    },
  };
}
