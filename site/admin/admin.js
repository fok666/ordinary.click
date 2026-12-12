// ordinary.click — Segregated Admin Controller (/admin)
//
// Controller on top of auth.js and upload.js. Looks elements up with
// document.getElementById only and uses delegated [data-action] click listeners.

import { startLogin, logout, handleAuthRedirect, isLoggedIn, currentUserEmail, fetchAuthed, fetchJSON } from "./auth.js";
import { uploadFile, uploadContentType } from "./upload.js";
import { createLocationPicker } from "./location-picker.js";
import { createTagBar } from "./tag-bar.js";
import { foldTag } from "./tag-rules.js";

const $ = (id) => document.getElementById(id);

const CONTROL_IDS = ["upload-section", "admin-dropzone", "upload-file-input", "btn-new-collection"];

const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const locationPicker = createLocationPicker({
  els: {
    modal: $("meta-modal"),
    search: $("meta-location-search"),
    searchBtn: $("meta-location-search-btn"),
    results: $("meta-location-results"),
    lat: $("meta-lat"),
    lng: $("meta-lng"),
    mapBtn: $("meta-location-map-btn"),
    map: $("meta-location-map"),
    recent: $("meta-location-recent"),
  },
  esc,
  storage: localStorage,
});

const mutedNote = (text) => `<p style="color: var(--fg-muted);">${text}</p>`;

// fetchAuthed options for a JSON request body.
const jsonRequest = (method, body) => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

let photos = [];
let collections = [];
let catalogTags = []; // catalog tags from the last dashboard load
let coverChoices = []; // ready member photos of the collection being edited
let coverChoice = ""; // selected cover photo id; "" = Auto
let uploadTags = new Set(); // pre-upload tags; page memory only
let editingPhoto = null;
let editingTags = new Set();
let pendingAiTags = []; // staged Rekognition suggestions not yet approved or dismissed
let aiTouched = false; // true once any AI suggestion control was used in the open modal

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
function renderAuthNav() {
  $("auth-nav").innerHTML = isLoggedIn()
    ? `<span class="who">${esc(currentUserEmail() || "admin")}</span><button type="button" class="ghost sm" data-action="logout">Sign out</button>`
    : `<button type="button" class="primary sm" data-action="login">Sign in</button>`;
}

const tileTagsHtml = (p) =>
  (p.categories || []).length
    ? p.categories
        .map(
          (t) =>
            `<span class="tile-tag" data-name="${esc(t)}" title="Select every photo tagged \u201c${esc(t)}\u201d">${esc(t)}<button type="button" class="tile-tag-del" aria-label="Remove ${esc(t)}">\u00d7</button></span>`,
        )
        .join("")
    : `<span class="tile-tags-empty">untagged</span>`;

function photoCardHtml(p) {
  const actions = `<div class="photo-actions">
        <button type="button" class="ghost sm" data-action="edit-photo" data-id="${esc(p.id)}">Edit</button>
        <button type="button" class="danger sm" data-action="delete-photo" data-id="${esc(p.id)}">Delete</button>
      </div>`;
  if (!p.ready) {
    return `<div class="photo-card" data-id="${esc(p.id)}">
      <p class="photo-status">${esc(p.processingError || "Pending processing")}</p>
      <div class="photo-info">
        <p class="photo-desc">${esc(p.description || "No description")}</p>
        <div class="photo-meta-tags">${(p.tags || []).map((t) => `<span class="tag-badge">#${esc(t)}</span>`).join("")}</div>
      </div>
      ${actions}
    </div>`;
  }
  const sel = tagBar.isSelected(p.id);
  return `<div class="photo-card${sel ? " selected" : ""}" data-id="${esc(p.id)}">
      <button type="button" class="photo-select" title="Select (shift-click for a range)" aria-pressed="${sel}">\u2713</button>
      <img src="${esc(p.thumb)}" alt="${esc(p.description || p.id)}" loading="lazy" />
      <div class="photo-info">
        <p class="photo-desc">${esc(p.description || "No description")}</p>
        <div class="tile-tags">${tileTagsHtml(p)}</div>
      </div>
      ${actions}
    </div>`;
}

function renderPhotos() {
  $("photos-grid").innerHTML = photos.length
    ? photos.map(photoCardHtml).join("")
    : mutedNote("No photos found. Drop files above to upload!");
}

async function refreshTagsList() {
  try {
    const catalog = await fetchJSON(`/api/catalog?t=${Date.now()}`);
    catalogTags = catalog.tags || [];
    renderTags(catalogTags);
  } catch (err) {
    console.error("Failed to refresh tags", err);
  }
}

const tagBarEl = $("tag-bar");
const tagBar = tagBarEl
  ? createTagBar({
      bar: tagBarEl,
      grid: $("photos-grid"),
      esc,
      savePhotoTags: (id, categories) =>
        fetchAuthed(`/api/admin/photos/${encodeURIComponent(id)}`, jsonRequest("PUT", { categories })),
      afterWrite: refreshTagsList,
      alert: (m) => alert(m),
      onChange: renderPhotos,
    })
  : { load() {}, reset() {}, isSelected: () => false };

function renderCollections() {
  $("collections-list").innerHTML = collections.length
    ? collections.map((c) => `<div style="display: flex; justify-content: space-between; align-items: center; padding: 0.6rem 0; border-bottom: 1px solid var(--border);">
      <div>
        <strong>${esc(c.title)}</strong>
        <span style="font-size: 0.8rem; color: var(--fg-muted); margin-left: 0.5rem;">(${c.count || 0} photos)</span>
        ${c.description ? `<p style="font-size: 0.85rem; color: var(--fg-muted);">${esc(c.description)}</p>` : ""}
      </div>
      <div style="display: flex; gap: 0.5rem;">
        <button type="button" class="ghost sm" data-action="edit-collection" data-id="${esc(c.id)}">Edit</button>
        <button type="button" class="danger sm" data-action="delete-collection" data-id="${esc(c.id)}">Delete</button>
      </div>
    </div>`).join("")
    : mutedNote("No collections yet.");
}

function renderTags(tags) {
  const stored = new Set(photos.flatMap((p) => (p.categories || []).map(foldTag)));
  $("tags-list").innerHTML = tags.length
    ? tags.map((t) => stored.has(foldTag(t.name))
      ? `<span class="tag-item"><span class="tag-badge">#${esc(t.name)} (${t.count})</span><button type="button" class="ghost sm" data-action="rename-tag" data-name="${esc(t.name)}">Rename</button><button type="button" class="danger sm" data-action="delete-tag" data-name="${esc(t.name)}">Delete</button></span>`
      : `<span class="tag-badge" data-hashtag-only="true" title="From description #hashtag">#${esc(t.name)} (${t.count})</span>`).join("")
    : mutedNote("No tags yet.");
}

function chipsHtml(tags, removeAction) {
  return [...tags]
    .map((t) => `<span class="chip">#${esc(t)} <button type="button" data-action="${removeAction}" data-tag="${esc(t)}">×</button></span>`)
    .join("");
}

function renderChips() {
  $("meta-chips").innerHTML = chipsHtml(editingTags, "remove-tag");
}

function renderUploadChips() {
  $("upload-chips").innerHTML = chipsHtml(uploadTags, "remove-upload-tag");
}

function renderUploadCollections() {
  const select = $("upload-collection");
  const remembered = select.value;
  select.innerHTML = `<option value="">(None)</option>` +
    collections.map((c) => `<option value="${esc(c.id)}">${esc(c.title)}</option>`).join("");
  select.value = remembered;
}

function commitUploadTag() {
  const input = $("upload-tag-input");
  const tag = input.value.trim().replace(/^#/, "");
  if (tag) uploadTags.add(tag);
  input.value = "";
  renderUploadChips();
}

function clearUploadMeta() {
  uploadTags = new Set();
  $("upload-chips").innerHTML = "";
  for (const id of ["upload-tag-input", "upload-collection", "upload-desc", "upload-lat", "upload-lng"]) $(id).value = "";
}

// Renders pending AI suggestions into #meta-ai-tags-list and toggles #meta-ai-tags-section.
function renderAiTags() {
  $("meta-ai-tags-list").innerHTML = pendingAiTags
    .map((t) => `<button type="button" class="ai-tag-chip" data-action="approve-ai-tag" data-tag="${esc(t)}">＋ ${esc(t)}</button>`)
    .join("");
  $("meta-ai-tags-section").hidden = pendingAiTags.length === 0;
}

function approveAiTag(tag) {
  const lower = tag.toLowerCase();
  if (![...editingTags].some((t) => t.toLowerCase() === lower)) editingTags.add(tag);
  pendingAiTags = pendingAiTags.filter((t) => t !== tag);
}

// Handles approve / add-all / dismiss clicks delegated from #meta-ai-tags-section.
function onAiTagsClick(e) {
  const control = e.target.closest("button");
  if (!control) return;
  if (control.id === "meta-ai-add-all") {
    for (const t of [...pendingAiTags]) approveAiTag(t);
  } else if (control.id === "meta-ai-dismiss") {
    pendingAiTags = [];
  } else if (control.dataset.action === "approve-ai-tag") {
    approveAiTag(control.dataset.tag);
  } else {
    return;
  }
  aiTouched = true;
  renderChips();
  renderAiTags();
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------
export async function loadAdminDashboard() {
  renderAuthNav();
  const loggedIn = isLoggedIn();
  for (const id of CONTROL_IDS) $(id).hidden = !loggedIn;
  if (!loggedIn) {
    clearUploadMeta();
    $("drag-drop-overlay").hidden = true;
    $("collections-list").innerHTML = "";
    $("tags-list").innerHTML = "";
    tagBar.reset();
    $("photos-grid").innerHTML = mutedNote("Please sign in above to manage photos, uploads, and collections.");
    return;
  }
  try {
    const [adminPhotos, catalog] = await Promise.all([
      fetchAuthed("/api/admin/photos"),
      fetchJSON(`/api/catalog?t=${Date.now()}`),
    ]);
    photos = adminPhotos.photos || [];
    collections = catalog.collections || [];
    catalogTags = catalog.tags || [];
    tagBar.load(photos, catalogTags);
    renderPhotos();
    renderCollections();
    renderUploadCollections();
    renderTags(catalogTags);
  } catch (err) {
    console.error("Failed to load dashboard", err);
  }
}

// ---------------------------------------------------------------------------
// Uploads
// ---------------------------------------------------------------------------
// Returns [] when both GPS fields are blank, [lat, lng] when valid, null when invalid.
function readUploadGps() {
  const fields = ["upload-lat", "upload-lng"].map((id) => $(id));
  const filled = fields.map((f) => f.value !== "" || f.validity?.badInput === true);
  if (!filled[0] && !filled[1]) return [];
  if (!filled[0] || !filled[1] || fields.some((f) => f.validity?.badInput === true)) return null;
  const [lat, lng] = fields.map((f) => Number(f.value));
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return [lat, lng];
}

async function uploadFiles(files) {
  if (!isLoggedIn()) return;
  const accepted = Array.from(files || []).filter((f) => uploadContentType(f) !== null);
  if (!accepted.length) return;
  const gps = readUploadGps();
  if (!gps) {
    alert("Enter both latitude and longitude as numbers (lat -90..90, lng -180..180), or leave both blank.");
    $("upload-file-input").value = "";
    return;
  }
  commitUploadTag();
  const meta = {};
  if (uploadTags.size) meta.categories = [...uploadTags];
  if ($("upload-collection").value) meta.collectionId = $("upload-collection").value;
  if ($("upload-desc").value.trim()) meta.description = $("upload-desc").value;
  if (gps.length) [meta.latitude, meta.longitude] = gps;
  const existing = new Set(photos.map((p) => p.id));
  $("upload-modal").hidden = false;
  const list = $("upload-list");
  list.innerHTML = "";
  for (const file of accepted) {
    try {
      let known = false;
      await uploadFile(file, (hash) => ((known = existing.has(hash)) ? {} : meta));
      list.innerHTML += known
        ? `<p class="upload-ok">✓ ${esc(file.name)} already in gallery; pre-upload metadata not applied</p>`
        : `<p class="upload-ok">✓ ${esc(file.name)} uploaded</p>`;
    } catch (err) {
      list.innerHTML += `<p class="upload-fail">✗ ${esc(file.name)}: ${esc(err.message)}</p>`;
    }
  }
  $("upload-file-input").value = "";
  await loadAdminDashboard();
}

// ---------------------------------------------------------------------------
// Photo metadata
// ---------------------------------------------------------------------------
function openMetaModal(id) {
  const photo = photos.find((p) => p.id === id);
  if (!photo) return;
  editingPhoto = photo;
  editingTags = new Set(photo.categories || []);
  pendingAiTags = [...(photo.ai_tags || [])];
  aiTouched = false;
  $("meta-desc").value = photo.description || "";
  $("meta-lat").value = photo.latitude ?? "";
  $("meta-lng").value = photo.longitude ?? "";
  $("meta-collection").innerHTML = `<option value="">(None)</option>` +
    collections.map((c) => `<option value="${esc(c.id)}"${c.id === photo.collectionId ? " selected" : ""}>${esc(c.title)}</option>`).join("");
  renderChips();
  renderAiTags();
  locationPicker.open();
  $("meta-modal").hidden = false;
}

function commitTagInput() {
  const input = $("meta-tag-input");
  const tag = input.value.trim().replace(/^#/, "");
  if (tag) editingTags.add(tag);
  input.value = "";
  renderChips();
}

async function saveMeta(e) {
  e.preventDefault();
  if (!editingPhoto) return;
  commitTagInput();
  const lat = $("meta-lat").value;
  const lng = $("meta-lng").value;
  try {
    await fetchAuthed(`/api/admin/photos/${encodeURIComponent(editingPhoto.id)}`, jsonRequest("PUT", {
      description: $("meta-desc").value,
      categories: [...editingTags],
      collectionId: $("meta-collection").value || null,
      latitude: lat ? parseFloat(lat) : null,
      longitude: lng ? parseFloat(lng) : null,
      ...(aiTouched && { ai_tags: [...pendingAiTags] }),
    }));
    locationPicker.recordSave(lat, lng);
    $("meta-modal").hidden = true;
    locationPicker.reset();
    await loadAdminDashboard();
  } catch (err) {
    alert(`Failed to save metadata: ${err.message}`);
  }
}

async function deletePhoto(id) {
  if (!confirm(`Are you sure you want to delete photo ${id}?`)) return;
  try {
    await fetchAuthed(`/api/admin/photos/${encodeURIComponent(id)}`, { method: "DELETE" });
    await loadAdminDashboard();
  } catch (err) {
    alert(`Failed to delete photo: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------
function openCollectionModal(id = "") {
  if (!isLoggedIn()) return;
  const c = collections.find((x) => x.id === id);
  $("collection-id").value = id;
  $("collection-title").value = c?.title || "";
  $("collection-desc").value = c?.description || "";
  $("collection-modal-title").textContent = id ? "Edit Collection" : "New Collection";
  $("collection-cover-field").hidden = !id;
  if (id) {
    coverChoices = photos.filter((p) => p.ready && p.collectionId === id);
    coverChoice = coverChoices.some((p) => p.id === c?.coverPhotoId) ? c.coverPhotoId : "";
    renderCoverPicker();
  } else {
    coverChoices = [];
  }
  $("collection-modal").hidden = false;
}

function renderCoverPicker() {
  const option = (id, selected, inner) =>
    `<button type="button" class="cover-option${selected ? " is-selected" : ""}" data-action="select-cover" data-id="${esc(id)}" aria-pressed="${selected}">${inner}</button>`;
  $("collection-cover-picker").innerHTML = coverChoices.length
    ? option("", coverChoice === "", "Auto") +
      coverChoices
        .map((p) => option(p.id, coverChoice === p.id, `<img src="${esc(p.thumb)}" alt="${esc(p.description || p.id)}" loading="lazy" />`))
        .join("")
    : `<p class="cover-picker-empty">Add photos to this collection to choose a cover.</p>`;
}

function onCoverPickerClick(e) {
  const control = e.target.closest('[data-action="select-cover"]');
  if (!control) return;
  coverChoice = control.dataset.id;
  renderCoverPicker();
}

async function saveCollection(e) {
  e.preventDefault();
  const id = $("collection-id").value;
  const body = { title: $("collection-title").value.trim(), description: $("collection-desc").value.trim() };
  if (id && coverChoices.length) body.coverPhotoId = coverChoice || null;
  try {
    await fetchAuthed(
      id ? `/api/admin/collections/${encodeURIComponent(id)}` : "/api/admin/collections",
      jsonRequest(id ? "PUT" : "POST", body),
    );
    $("collection-modal").hidden = true;
    await loadAdminDashboard();
  } catch (err) {
    alert(`Failed to save collection: ${err.message}`);
  }
}

async function deleteCollection(id) {
  if (!confirm("Delete this collection?")) return;
  try {
    await fetchAuthed(`/api/admin/collections/${encodeURIComponent(id)}`, { method: "DELETE" });
    await loadAdminDashboard();
  } catch (err) {
    alert(`Failed to delete collection: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Bulk tag rename / merge / delete
// ---------------------------------------------------------------------------
// Input value without surrounding whitespace and leading #.
const normTagInput = (v) => v.trim().replace(/^#+/, "").trim();

// Merge target for the modal input: the catalog tag fold-equal to it and different from the old tag, or null.
function tagMergeTarget(old, norm) {
  const key = foldTag(norm);
  return key === foldTag(old) ? null : catalogTags.find((t) => foldTag(t.name) === key) || null;
}

function openTagRename(name) {
  if (!isLoggedIn()) return;
  $("tag-rename-title").textContent = `Rename tag "${name}"`;
  $("tag-rename-old").value = name;
  $("tag-rename-input").value = name;
  updateTagRenameMerge();
  $("tag-rename-modal").hidden = false;
}

function updateTagRenameMerge() {
  const old = $("tag-rename-old").value;
  const target = tagMergeTarget(old, normTagInput($("tag-rename-input").value));
  $("tag-rename-merge-warning").hidden = !target;
  $("tag-rename-merge-warning").textContent = target
    ? `"${target.name}" already exists \u2014 saving will merge "${old}" into "${target.name}".`
    : "";
  $("tag-rename-save").textContent = target ? "Merge" : "Save";
}

async function submitTagRename(e) {
  e.preventDefault();
  const old = $("tag-rename-old").value;
  const norm = normTagInput($("tag-rename-input").value);
  if (!norm || norm === old) {
    $("tag-rename-modal").hidden = true;
    return;
  }
  const target = tagMergeTarget(old, norm);
  try {
    await fetchAuthed(`/api/admin/tags/${encodeURIComponent(old)}`, jsonRequest("PUT", { newName: target ? target.name : norm }));
    $("tag-rename-modal").hidden = true;
    await loadAdminDashboard();
  } catch (err) {
    alert(`Failed to rename tag: ${err.message}`);
  }
}

async function deleteTag(name) {
  if (!isLoggedIn()) return;
  if (!confirm(`Remove tag "${name}" from all photos? (Photos are kept; #hashtags in descriptions stay.)`)) return;
  try {
    await fetchAuthed(`/api/admin/tags/${encodeURIComponent(name)}`, { method: "DELETE" });
    await loadAdminDashboard();
  } catch (err) {
    alert(`Failed to delete tag: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Event wiring
// ---------------------------------------------------------------------------
// Commits a tag input's pending text on Enter, "," or blur.
function onTagEntry(inputId, commit) {
  $(inputId).addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      commit();
    }
  });
  $(inputId).addEventListener("blur", commit);
}

// Delegated click: handlers[action](dataset) for the nearest [data-action] control.
function delegate(id, handlers) {
  $(id).addEventListener("click", (e) => {
    const control = e.target.closest("[data-action]");
    if (control) handlers[control.dataset.action]?.(control.dataset);
  });
}

delegate("auth-nav", {
  login: async () => {
    if (await startLogin()) await loadAdminDashboard();
  },
  logout: async () => {
    if (!(await logout())) await loadAdminDashboard();
  },
});
delegate("photos-grid", {
  "edit-photo": (d) => openMetaModal(d.id),
  "delete-photo": (d) => deletePhoto(d.id),
});
delegate("collections-list", {
  "edit-collection": (d) => openCollectionModal(d.id),
  "delete-collection": (d) => deleteCollection(d.id),
});
delegate("tags-list", {
  "rename-tag": (d) => openTagRename(d.name),
  "delete-tag": (d) => deleteTag(d.name),
});
$("meta-ai-tags-section").addEventListener("click", onAiTagsClick);
delegate("meta-chips", {
  "remove-tag": (d) => {
    editingTags.delete(d.tag);
    renderChips();
  },
});

delegate("upload-chips", {
  "remove-upload-tag": (d) => {
    uploadTags.delete(d.tag);
    renderUploadChips();
  },
});
onTagEntry("upload-tag-input", commitUploadTag);
$("upload-meta-clear").addEventListener("click", clearUploadMeta);

$("admin-dropzone").addEventListener("click", () => isLoggedIn() && $("upload-file-input").click());
$("upload-file-input").addEventListener("change", () => {
  const input = $("upload-file-input");
  const files = Array.from(input.files || []);
  input.value = "";
  uploadFiles(files);
});
$("btn-new-collection").addEventListener("click", () => openCollectionModal());

onTagEntry("meta-tag-input", commitTagInput);
$("meta-form").addEventListener("submit", saveMeta);
$("collection-form").addEventListener("submit", saveCollection);
$("meta-cancel").addEventListener("click", () => {
  locationPicker.reset();
  $("meta-modal").hidden = true;
});
$("collection-cancel").addEventListener("click", () => ($("collection-modal").hidden = true));
$("upload-close").addEventListener("click", () => ($("upload-modal").hidden = true));
// Optional chaining: the e2e fake DOM may lack the tag-rename ids.
$("collection-cover-picker")?.addEventListener("click", onCoverPickerClick);
$("tag-rename-form")?.addEventListener("submit", submitTagRename);
$("tag-rename-input")?.addEventListener("input", updateTagRenameMerge);
$("tag-rename-cancel")?.addEventListener("click", () => ($("tag-rename-modal").hidden = true));

let dragDepth = 0;
window.addEventListener("dragenter", (e) => {
  e.preventDefault();
  if (!isLoggedIn()) return;
  dragDepth++;
  $("drag-drop-overlay").hidden = false;
});
window.addEventListener("dragleave", (e) => {
  e.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $("drag-drop-overlay").hidden = true;
});
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0;
  $("drag-drop-overlay").hidden = true;
  if (!isLoggedIn()) return;
  uploadFiles(e.dataTransfer?.files || []);
});

// Init promise: handleAuthRedirect, then loadAdminDashboard.
export const ready = handleAuthRedirect().then(loadAdminDashboard);
