// ordinary.click — admin "Replace photo": upload the new file, then ask the API to move the
// old photo's metadata onto it and delete the old one. The route answers 409 {retry:true}
// while the new photo is still being processed, so poll it. Thrown errors carry the original as
// `.cause`, so a caller can still see its `.status` (a 401 means the session expired).
import { fetchAuthed } from "./auth.js";
import { uploadFile } from "./upload.js";

const UPLOAD_PREFIX = "Upload failed: ";

// Server reasons, as sentences for the owner. Unknown reasons are shown as sent.
const REASONS = {
  "instagram link conflict": "Both photos are linked to different Instagram posts. Nothing was changed.",
  "instagram ledger changed": "The Instagram archive entry for this photo changed. Nothing was changed; check the archive screen.",
  "photo not found": "This photo no longer exists. It may already have been replaced; reload the page.",
};
const PROCESSING_FAILED = "processing failed";
const UNFINISHED = "Replace did not finish. Choose the same file again to complete it.";

function routeErrorText(err) {
  const status = err?.status;
  if (status == null || status >= 500) return UNFINISHED; // network error or server failure part-way
  const reason = err?.body?.error;
  if (typeof reason === "string" && reason.startsWith(PROCESSING_FAILED)) {
    const detail = reason.slice(PROCESSING_FAILED.length).replace(/^:\s*/, "");
    return `The new file could not be processed (${detail}). The old photo is unchanged.`;
  }
  return REASONS[reason] ?? reason ?? err?.message;
}

const defaultPost = (path, body) =>
  fetchAuthed(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function replacePhoto(
  oldId,
  file,
  { upload = uploadFile, post = defaultPost, sleep = defaultSleep, attempts = 40, delayMs = 3000, onStage = () => {} } = {},
) {
  onStage("uploading");
  let newId;
  try {
    newId = await upload(file);
  } catch (err) {
    const msg = err?.message ?? String(err);
    throw new Error(msg.startsWith(UPLOAD_PREFIX) ? msg : UPLOAD_PREFIX + msg, { cause: err });
  }
  if (newId === oldId) throw new Error("That is the same file.");

  onStage("processing");
  for (let i = 1; i <= attempts; i++) {
    try {
      return await post(`/api/admin/photos/${oldId}/replace`, { newId });
    } catch (err) {
      if (err?.status !== 409 || err?.body?.retry !== true) throw new Error(routeErrorText(err), { cause: err });
      if (i < attempts) await sleep(delayMs);
    }
  }
  throw new Error("Still processing after 2 minutes. The old photo is unchanged; try again later.");
}
