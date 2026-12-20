// ordinary.click — admin photo upload (SHA-256 hash, presign, S3 multipart POST).
import { fetchAuthed } from "./auth.js";

export function uploadContentType(file) {
  if (file.type === "") return "image/jpeg";
  return file.type.startsWith("image/") ? file.type : null;
}

async function sha256Hex(file) {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function uploadFile(file, metaFor = () => ({})) {
  const hash = await sha256Hex(file);
  const presign = await fetchAuthed("/api/admin/uploads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ hash, filename: file.name, contentType: uploadContentType(file), ...metaFor(hash) }),
  });
  const form = new FormData();
  for (const [k, v] of Object.entries(presign.fields)) form.append(k, v);
  form.append("file", file);
  const res = await fetch(presign.url, { method: "POST", body: form });
  if (!res.ok) throw new Error(`Upload failed: ${res.status} ${res.statusText}`);
  return hash;
}
