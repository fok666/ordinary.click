// ordinary.click — Segregated Admin Controller (/admin)
//
// Controller on top of auth.js and upload.js. Looks elements up with
// document.getElementById only and uses delegated [data-action] click listeners.

import {
  startLogin,
  logout,
  handleAuthRedirect,
  isLoggedIn,
  currentUserEmail,
  fetchAuthed,
  fetchJSON,
  getTokens,
  setTokens,
} from "./auth.js";
import { uploadFile, uploadContentType } from "./upload.js";
import { createLocationPicker } from "./location-picker.js";
import { createTagBar } from "./tag-bar.js";
import { foldTag } from "./tag-rules.js";
import { esc, SESSION_EXPIRED, errorText, isUnauthorized, showBanner, clearBanner, runBusy } from "./feedback.js";
import { createModal } from "./modal.js";
import { createUploadBatch } from "./upload-batch.js";
import { createPendingPoller } from "./pending-poll.js";

const $ = (id) => document.getElementById(id);

const CONTROL_IDS = ["upload-section", "admin-dropzone", "upload-file-input", "btn-new-collection"];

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
  pickerSelector: "#meta-location-picker",
  esc,
  storage: localStorage,
});

const uploadLocationPicker = createLocationPicker({
  els: {
    modal: $("upload-section"),
    search: $("upload-location-search"),
    searchBtn: $("upload-location-search-btn"),
    results: $("upload-location-results"),
    lat: $("upload-lat"),
    lng: $("upload-lng"),
    mapBtn: $("upload-location-map-btn"),
    map: $("upload-location-map"),
    recent: $("upload-location-recent"),
  },
  pickerSelector: "#upload-location-picker",
  esc,
  storage: localStorage,
});

const signInButton = () => $("auth-nav").querySelector?.('[data-action="login"]') ?? null;
const focusAfterClose = (opener) => (isLoggedIn() ? opener : signInButton() ?? opener);

const uploadModal = createModal({
  el: $("upload-modal"),
  cancel: $("upload-close"),
  initialFocus: $("upload-modal-title"),
  onClose: () => {
    batch.reset();
    $("upload-retry").hidden = true;
  },
  focusAfterClose,
});
const metaModal = createModal({
  el: $("meta-modal"),
  cancel: $("meta-cancel"),
  initialFocus: $("meta-desc"),
  onClose: () => {
    locationPicker.reset();
    clearBanner($("meta-error"));
  },
  focusAfterClose,
});
const collectionModal = createModal({
  el: $("collection-modal"),
  cancel: $("collection-cancel"),
  initialFocus: $("collection-title"),
  onClose: () => clearBanner($("collection-error")),
  focusAfterClose,
});
const tagRenameModal = createModal({
  el: $("tag-rename-modal"),
  cancel: $("tag-rename-cancel"),
  initialFocus: $("tag-rename-input"),
  onClose: () => clearBanner($("tag-rename-error")),
  focusAfterClose,
});
const helpModal = createModal({
  el: $("admin-help-modal"),
  cancel: $("admin-help-close"),
  initialFocus: $("admin-help-modal-title"),
  focusAfterClose,
});
const allModals = [uploadModal, metaModal, collectionModal, tagRenameModal, helpModal];
const anyModalOpen = () => allModals.some((m) => m.isOpen);
const batch = createUploadBatch({ list: $("upload-list"), upload: uploadFile });
const pendingPoller = createPendingPoller({
  onPoll: async () => {
    if (!isLoggedIn()) {
      pendingPoller.stop();
      return;
    }
    if (anyModalOpen()) {
      pendingPoller.sync(true);
      return;
    }
    await loadAdminDashboard();
  },
});

// A 401 or a client-side expired token: drop the tokens, render the signed-out view, tell the owner where they are.
function expireSession() {
  setTokens(null);
  loadAdminDashboard();
  showBanner($("dashboard-error"), SESSION_EXPIRED);
  for (const [modal, banner] of [
    [metaModal, $("meta-error")],
    [collectionModal, $("collection-error")],
    [tagRenameModal, $("tag-rename-error")],
  ]) {
    if (modal.isOpen) showBanner(banner, SESSION_EXPIRED);
  }
}

// True when signed in; an expired stored token is surfaced as session expiry, no token stays silent.
function requireSession() {
  if (isLoggedIn()) return true;
  if (getTokens()?.id_token) expireSession();
  return false;
}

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
let activeTagFilter = ""; // fold-compared tag filter for #photos-grid; "" = all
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
  const aiBadge = p.ai_tags?.length
    ? `<span class="ai-pending-badge" title="Pending AI tag suggestions">\u2728 ${p.ai_tags.length}</span>`
    : "";
  const actions = `<div class="photo-actions">
        <button type="button" class="ghost sm" data-action="edit-photo" data-id="${esc(p.id)}">Edit</button>
        <button type="button" class="danger sm" data-action="delete-photo" data-id="${esc(p.id)}">Delete</button>
      </div>`;
  if (!p.ready) {
    return `<div class="photo-card" data-id="${esc(p.id)}" data-status="${p.processingError ? "error" : "pending"}">
      <p class="photo-status">${esc(p.processingError || "Pending processing")}</p>
      <div class="photo-info">
        <p class="photo-desc">${esc(p.description || "No description")}</p>
        ${aiBadge}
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
        ${aiBadge}
        <div class="tile-tags">${tileTagsHtml(p)}</div>
      </div>
      ${actions}
    </div>`;
}

function visiblePhotos() {
  if (!activeTagFilter) return photos;
  const key = foldTag(activeTagFilter);
  return photos.filter((p) => (p.tags || p.categories || []).some((t) => foldTag(t) === key));
}

function renderFilterBar(shownCount) {
  const bar = $("photos-filter-bar");
  if (!bar) return;
  bar.hidden = !activeTagFilter;
  bar.innerHTML = activeTagFilter
    ? `<span>Filtering by <strong>#${esc(activeTagFilter)}</strong> (${shownCount} of ${photos.length})</span><button type="button" class="ghost sm" data-action="clear-tag-filter">Clear filter</button>`
    : "";
}

function renderPhotos() {
  const shown = visiblePhotos();
  renderFilterBar(shown.length);
  $("photos-grid").innerHTML = shown.length
    ? shown.map(photoCardHtml).join("")
    : activeTagFilter
      ? mutedNote(`No photos tagged #${esc(activeTagFilter)}.`)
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
      afterWrite: async () => {
        if (isLoggedIn()) await refreshTagsList();
      },
      onError: (err) =>
        isUnauthorized(err)
          ? expireSession()
          : showBanner($("dashboard-error"), `Failed to update tags: ${errorText(err)}`),
      onChange: () => {
        if (isLoggedIn()) renderPhotos();
      },
    })
  : { load() {}, reset() {}, isSelected: () => false };

function renderCollections() {
  $("collections-list").innerHTML = collections.length
    ? collections.map((c) => `<div class="collection-row">
      <div class="collection-row-main">
        ${c.cover ? `<img class="collection-cover-thumb" src="${esc(c.cover)}" alt="" loading="lazy" />` : `<span class="collection-cover-placeholder" aria-hidden="true"></span>`}
        <div>
          <strong>${esc(c.title)}</strong>
          <span style="font-size: 0.8rem; color: var(--fg-muted); margin-left: 0.5rem;">(${c.count || 0} photos)</span>
          ${c.description ? `<p style="font-size: 0.85rem; color: var(--fg-muted);">${esc(c.description)}</p>` : ""}
        </div>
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
    .map((t) => `<span class="chip">#${esc(t)} <button type="button" data-action="${removeAction}" data-tag="${esc(t)}" aria-label="Remove tag ${esc(t)}">×</button></span>`)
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
  uploadLocationPicker.reset();
  if (isLoggedIn()) uploadLocationPicker.refreshRecents();
  else $("upload-location-recent").innerHTML = "";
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
let loadedOnce = false;

export async function loadAdminDashboard() {
  renderAuthNav();
  const loggedIn = isLoggedIn();
  for (const id of CONTROL_IDS) $(id).hidden = !loggedIn;
  if (!loggedIn) {
    activeTagFilter = "";
    pendingPoller.stop();
    if (helpModal.isOpen) helpModal.close();
    clearUploadMeta();
    $("drag-drop-overlay").hidden = true;
    $("collections-list").innerHTML = "";
    $("tags-list").innerHTML = "";
    renderFilterBar(0);
    tagBar.reset();
    $("photos-grid").innerHTML = mutedNote("Please sign in above to manage photos, uploads, and collections.");
    return;
  }
  clearBanner($("dashboard-error"));
  try {
    const [adminPhotos, catalog] = await Promise.all([
      fetchAuthed("/api/admin/photos"),
      fetchJSON(`/api/catalog?t=${Date.now()}`),
    ]);
    photos = adminPhotos.photos || [];
    collections = catalog.collections || [];
    catalogTags = catalog.tags || [];
    if (activeTagFilter && !catalogTags.some((t) => foldTag(t.name) === foldTag(activeTagFilter))) {
      activeTagFilter = "";
    }
    tagBar.load(photos, catalogTags);
    renderPhotos();
    renderCollections();
    renderUploadCollections();
    renderTags(catalogTags);
    uploadLocationPicker.refreshRecents();
    loadedOnce = true;
    pendingPoller.sync(photos.some((p) => !p.ready && !p.processingError));
  } catch (err) {
    pendingPoller.stop();
    console.error("Failed to load dashboard", err);
    if (isUnauthorized(err)) {
      expireSession();
      return;
    }
    if (!loadedOnce) for (const id of ["collections-list", "tags-list", "photos-grid"]) $(id).innerHTML = "";
    showBanner(
      $("dashboard-error"),
      `Failed to load dashboard: ${errorText(err)}`,
      '<button type="button" class="ghost sm" data-action="retry-dashboard">Retry</button>',
    );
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
  if (uploadModal.busy) return;
  if (!requireSession()) return;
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
  $("upload-retry").hidden = true;
  uploadModal.open($("admin-dropzone"));
  uploadModal.setBusy(true);
  const r = await batch.run(accepted, meta, existing);
  uploadModal.setBusy(false);
  $("upload-file-input").value = "";
  if (r.expired) {
    expireSession();
    uploadModal.close();
    return;
  }
  if (gps.length && batch.failedCount() < accepted.length) {
    uploadLocationPicker.recordSave(gps[0], gps[1]);
  }
  $("upload-retry").hidden = batch.failedCount() === 0;
  await loadAdminDashboard();
}

async function retryUploads() {
  if (uploadModal.busy) return;
  $("upload-retry").hidden = true;
  uploadModal.setBusy(true);
  const r = await batch.retry();
  uploadModal.setBusy(false);
  if (r.expired) {
    expireSession();
    uploadModal.close();
    return;
  }
  $("upload-retry").hidden = batch.failedCount() === 0;
  await loadAdminDashboard();
}

// ---------------------------------------------------------------------------
// Photo metadata
// ---------------------------------------------------------------------------
function openMetaModal(id, opener) {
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
  clearBanner($("meta-error"));
  locationPicker.open();
  metaModal.open(opener);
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
  if (!editingPhoto || $("meta-save").disabled) return;
  clearBanner($("meta-error"));
  commitTagInput();
  const lat = $("meta-lat").value;
  const lng = $("meta-lng").value;
  const r = await runBusy(
    $("meta-save"),
    "Saving\u2026",
    () =>
      fetchAuthed(`/api/admin/photos/${encodeURIComponent(editingPhoto.id)}`, jsonRequest("PUT", {
        description: $("meta-desc").value,
        categories: [...editingTags],
        collectionId: $("meta-collection").value || null,
        latitude: lat ? parseFloat(lat) : null,
        longitude: lng ? parseFloat(lng) : null,
        ...(aiTouched && { ai_tags: [...pendingAiTags] }),
      })),
    (b) => metaModal.setBusy(b),
  );
  if (r.ok) {
    locationPicker.recordSave(lat, lng);
    metaModal.close();
    await loadAdminDashboard();
  } else if (isUnauthorized(r.error)) expireSession();
  else showBanner($("meta-error"), `Failed to save metadata: ${errorText(r.error)}`);
}

// Runs a delete through the busy-button guard; a 401 expires the session, other errors land in #dashboard-error.
async function runDelete(control, what, path) {
  if (control.disabled) return;
  const r = await runBusy(control, "Deleting\u2026", () => fetchAuthed(path, { method: "DELETE" }));
  if (r.ok) await loadAdminDashboard();
  else if (isUnauthorized(r.error)) expireSession();
  else showBanner($("dashboard-error"), `Failed to delete ${what}: ${errorText(r.error)}`);
}

async function deletePhoto(id, control) {
  if (control.disabled) return;
  if (!confirm(`Are you sure you want to delete photo ${id}?`)) return;
  await runDelete(control, "photo", `/api/admin/photos/${encodeURIComponent(id)}`);
}

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------
function openCollectionModal(opener, id = "") {
  if (!requireSession()) return;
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
  clearBanner($("collection-error"));
  collectionModal.open(opener);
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
  if ($("collection-save").disabled) return;
  clearBanner($("collection-error"));
  const id = $("collection-id").value;
  const body = { title: $("collection-title").value.trim(), description: $("collection-desc").value.trim() };
  if (id && coverChoices.length) body.coverPhotoId = coverChoice || null;
  const r = await runBusy(
    $("collection-save"),
    "Saving\u2026",
    () =>
      fetchAuthed(
        id ? `/api/admin/collections/${encodeURIComponent(id)}` : "/api/admin/collections",
        jsonRequest(id ? "PUT" : "POST", body),
      ),
    (b) => collectionModal.setBusy(b),
  );
  if (r.ok) {
    collectionModal.close();
    await loadAdminDashboard();
  } else if (isUnauthorized(r.error)) expireSession();
  else showBanner($("collection-error"), `Failed to save collection: ${errorText(r.error)}`);
}

async function deleteCollection(id, control) {
  if (control.disabled) return;
  if (!confirm("Delete this collection?")) return;
  await runDelete(control, "collection", `/api/admin/collections/${encodeURIComponent(id)}`);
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

function openTagRename(name, opener) {
  if (!requireSession()) return;
  $("tag-rename-title").textContent = `Rename tag "${name}"`;
  $("tag-rename-old").value = name;
  $("tag-rename-input").value = name;
  updateTagRenameMerge();
  clearBanner($("tag-rename-error"));
  tagRenameModal.open(opener);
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
  if ($("tag-rename-save").disabled) return;
  const old = $("tag-rename-old").value;
  const norm = normTagInput($("tag-rename-input").value);
  if (!norm || norm === old) {
    tagRenameModal.close();
    return;
  }
  clearBanner($("tag-rename-error"));
  const target = tagMergeTarget(old, norm);
  const r = await runBusy(
    $("tag-rename-save"),
    "Saving\u2026",
    () => fetchAuthed(`/api/admin/tags/${encodeURIComponent(old)}`, jsonRequest("PUT", { newName: target ? target.name : norm })),
    (b) => tagRenameModal.setBusy(b),
  );
  if (r.ok) {
    tagRenameModal.close();
    await loadAdminDashboard();
  } else if (isUnauthorized(r.error)) expireSession();
  else showBanner($("tag-rename-error"), `Failed to rename tag: ${errorText(r.error)}`);
}

async function deleteTag(name, control) {
  if (!requireSession()) return;
  if (control.disabled) return;
  if (!confirm(`Remove tag "${name}" from all photos? (Photos are kept; #hashtags in descriptions stay.)`)) return;
  await runDelete(control, "tag", `/api/admin/tags/${encodeURIComponent(name)}`);
}

// ---------------------------------------------------------------------------
// Event wiring
// ---------------------------------------------------------------------------
// Commits a tag input's pending text on Enter, "," or blur; Backspace on empty removes the last tag.
function onTagEntry(inputId, commit, removeLast) {
  $(inputId).addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      commit();
    } else if (e.key === "Backspace" && !$(inputId).value && removeLast) {
      removeLast();
    }
  });
  $(inputId).addEventListener("blur", commit);
}

function popLastTag(set, render) {
  const last = [...set].pop();
  if (!last) return;
  set.delete(last);
  render();
}

// Delegated click: handlers[action](dataset) for the nearest [data-action] control.
function delegate(id, handlers) {
  $(id).addEventListener("click", (e) => {
    const control = e.target.closest("[data-action]");
    if (control) handlers[control.dataset.action]?.(control.dataset, control);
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
  "edit-photo": (d, c) => openMetaModal(d.id, c),
  "delete-photo": (d, c) => deletePhoto(d.id, c),
});
delegate("collections-list", {
  "edit-collection": (d, c) => openCollectionModal(c, d.id),
  "delete-collection": (d, c) => deleteCollection(d.id, c),
});
delegate("tags-list", {
  "rename-tag": (d, c) => openTagRename(d.name, c),
  "delete-tag": (d, c) => deleteTag(d.name, c),
});
$("tags-list").addEventListener("click", (e) => {
  if (e.target.closest?.("[data-action]")) return;
  const badge = e.target.closest?.(".tag-badge");
  if (!badge) return;
  const m = /^#(.+?)\s+\(\d+\)$/.exec((badge.textContent || "").trim());
  if (!m) return;
  activeTagFilter = foldTag(activeTagFilter) === foldTag(m[1]) ? "" : m[1];
  renderPhotos();
});
delegate("photos-filter-bar", {
  "clear-tag-filter": () => {
    activeTagFilter = "";
    renderPhotos();
  },
});
delegate("dashboard-error", {
  "retry-dashboard": () => loadAdminDashboard(),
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
onTagEntry("upload-tag-input", commitUploadTag, () => popLastTag(uploadTags, renderUploadChips));
$("upload-meta-clear").addEventListener("click", clearUploadMeta);

$("admin-dropzone").addEventListener("click", () => requireSession() && $("upload-file-input").click());
$("admin-dropzone").addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  e.preventDefault();
  if (requireSession()) $("upload-file-input").click();
});
$("upload-retry").addEventListener("click", retryUploads);
$("upload-file-input").addEventListener("change", () => {
  const input = $("upload-file-input");
  const files = Array.from(input.files || []);
  input.value = "";
  uploadFiles(files);
});
$("btn-new-collection").addEventListener("click", () => openCollectionModal($("btn-new-collection")));

onTagEntry("meta-tag-input", commitTagInput, () => popLastTag(editingTags, renderChips));
$("meta-form").addEventListener("submit", saveMeta);
$("collection-form").addEventListener("submit", saveCollection);
$("collection-cover-picker")?.addEventListener("click", onCoverPickerClick);
$("tag-rename-form")?.addEventListener("submit", submitTagRename);
$("tag-rename-input")?.addEventListener("input", updateTagRenameMerge);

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
  uploadFiles(e.dataTransfer?.files || []);
});

document.addEventListener?.("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || !isLoggedIn()) return;
  const tag = (e.target?.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target?.isContentEditable) return;
  if (e.key === "?") {
    if (helpModal.isOpen) {
      e.preventDefault();
      helpModal.close();
    } else if (!anyModalOpen()) {
      e.preventDefault();
      helpModal.open(document.activeElement);
    }
    return;
  }
  if (anyModalOpen()) return;
  if (e.key === "u") {
    e.preventDefault();
    if (requireSession()) $("upload-file-input").click();
  } else if (e.key === "n") {
    e.preventDefault();
    openCollectionModal($("btn-new-collection"));
  } else if (e.key === "r") {
    e.preventDefault();
    loadAdminDashboard();
  }
});

// Init promise: handleAuthRedirect, then loadAdminDashboard.
export const ready = handleAuthRedirect().then(loadAdminDashboard);
