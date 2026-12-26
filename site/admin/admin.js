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
  getConfig,
} from "./auth.js";
import { uploadFile, uploadContentType } from "./upload.js";
import { replacePhoto } from "./replace.js";
import { createGooglePhotos } from "./google-photos.js";
import { createLocationPicker } from "./location-picker.js";
import { createTagBar } from "./tag-bar.js";
import { createBulkLocationForm } from "./bulk-location.js";
import { foldTag, MAX_TAGS_PER_PHOTO } from "./tag-rules.js";
import { esc, SESSION_EXPIRED, errorText, isUnauthorized, showBanner, clearBanner, runBusy } from "./feedback.js";
import { createModal } from "./modal.js";
import { createUploadBatch } from "./upload-batch.js";
import { createPendingPoller } from "./pending-poll.js";
import { createUndoToasts } from "./toast.js";
import { createPhotoEditor } from "./photo-editor.js";
import { cachedCity } from "../geo-place.js";
import {
  PAGE_SIZE,
  parseCoordinatePair,
  parseTagInput,
  validateZipFiles,
  chunkIds,
  summarizeResults,
  summarizeState,
  cleanArchive,
  cleanPost,
  cleanUploadTarget,
  previewSrc,
  archiveNameOk,
  indexFailureText,
  previewFailure,
  rememberPreview,
  uploadForm,
  runImport,
  zipNeedsReupload,
  createPendingZips,
  createIgSelection,
  importDoneIds,
  hiddenPrefix,
} from "./ig-archive.js";

const $ = (id) => document.getElementById(id);

const CONTROL_IDS = ["upload-section", "admin-dropzone", "upload-file-input", "btn-new-collection", "ig-section"];
const TAB_PANELS = { upload: "upload-section", collections: "collections-section", ig: "ig-section" };
const TAB_BUTTONS = { upload: "tab-upload", collections: "tab-collections", ig: "tab-ig" };
const TAB_ORDER = ["upload", "collections", "ig"];
let activeTab = "upload";
let tabsCollapsed = false;

function applyActiveTab() {
  const shell = $("admin-tabs-shell");
  if (!isLoggedIn()) {
    if (shell) shell.hidden = true;
    for (const id of Object.values(TAB_PANELS)) {
      const panel = $(id);
      if (panel) panel.hidden = true;
    }
    return;
  }
  if (shell) {
    shell.hidden = false;
    shell.classList?.toggle("collapsed", tabsCollapsed);
  }
  const toggle = $("admin-tabs-toggle");
  if (toggle) {
    toggle.setAttribute?.("aria-expanded", String(!tabsCollapsed));
    toggle.textContent = tabsCollapsed ? "Show" : "Hide";
    toggle.title = tabsCollapsed ? "Show tools panel" : "Hide tools panel";
  }
  if (!$("admin-tablist")) return;
  for (const key of TAB_ORDER) {
    const panel = $(TAB_PANELS[key]);
    if (panel) panel.hidden = tabsCollapsed || key !== activeTab;
    const btn = $(TAB_BUTTONS[key]);
    if (btn) btn.setAttribute?.("aria-selected", String(key === activeTab));
  }
}

function selectTab(name) {
  if (!TAB_PANELS[name]) return;
  activeTab = name;
  tabsCollapsed = false;
  applyActiveTab();
}

function updateTabCounts() {
  const colEl = $("tab-count-collections");
  if (colEl) colEl.textContent = isLoggedIn() && shownCollections().length ? String(shownCollections().length) : "";
  const igEl = $("tab-count-ig");
  if (igEl) igEl.textContent = isLoggedIn() && igArchives.length ? String(igArchives.length) : "";
}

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

const photoPreviewEl = $("photo-preview-modal");
const photoPreviewModal = photoPreviewEl
  ? createModal({
      el: photoPreviewEl,
      cancel: $("photo-preview-close"),
      initialFocus: $("photo-preview-close"),
      onClose: () => {
        const img = $("photo-preview-img");
        if (img) {
          img.src = "";
          img.alt = "";
        }
        const caption = $("photo-preview-caption");
        if (caption) {
          caption.textContent = "";
          caption.hidden = true;
        }
      },
      focusAfterClose,
    })
  : null;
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
const replaceModal = createModal({
  el: $("replace-modal"),
  cancel: $("replace-cancel"),
  initialFocus: $("replace-file-input"),
  onClose: () => {
    replacingId = null;
    gpReplacePick?.abort(); // closing while Google Photos waits stops the pick; it settles without touching the dialog
    gpReplacePick = null;
    $("replace-status").textContent = "";
    $("replace-file-input").value = "";
    $("replace-thumb").src = "";
  },
  focusAfterClose,
});
const metaModal = createModal({
  el: $("meta-modal"),
  cancel: $("meta-cancel"),
  initialFocus: $("meta-desc"),
  onClose: () => {
    const thumbWrap = $("meta-thumb-wrap");
    const thumbImg = $("meta-thumb");
    if (thumbImg) {
      thumbImg.src = "";
      thumbImg.alt = "";
    }
    if (thumbWrap) thumbWrap.hidden = true;
    const placeEl = $("meta-location-place");
    if (placeEl) {
      placeEl.textContent = "";
      placeEl.hidden = true;
    }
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
  onClose: () => {
    renamingTags = [];
    clearBanner($("tag-rename-error"));
  },
  focusAfterClose,
});
const helpModal = createModal({
  el: $("admin-help-modal"),
  cancel: $("admin-help-close"),
  initialFocus: $("admin-help-modal-title"),
  focusAfterClose,
});
const bulkForm = createBulkLocationForm({
  els: {
    dialog: $("bulk-location"),
    title: $("bulk-location-title"),
    form: $("bulk-location-form"),
    error: $("bulk-location-error"),
    search: $("bulk-location-search"),
    searchBtn: $("bulk-location-search-btn"),
    results: $("bulk-location-results"),
    lat: $("bulk-lat"),
    lng: $("bulk-lng"),
    mapBtn: $("bulk-location-map-btn"),
    map: $("bulk-location-map"),
    recent: $("bulk-location-recent"),
    cancel: $("bulk-location-cancel"),
  },
  esc,
  storage: localStorage,
  run: (lat, lng) => tagBar.setLocation(lat, lng),
  focusAfterClose,
});
const photoEditEl = $("photo-edit-modal");
let photoEditor = null;
const editLocationPicker =
  photoEditEl && $("photo-edit-lat")
    ? createLocationPicker({
        els: {
          modal: photoEditEl,
          search: $("photo-edit-location-search"),
          searchBtn: $("photo-edit-location-search-btn"),
          results: $("photo-edit-location-results"),
          lat: $("photo-edit-lat"),
          lng: $("photo-edit-lng"),
          mapBtn: $("photo-edit-location-map-btn"),
          map: $("photo-edit-location-map"),
          recent: $("photo-edit-location-recent"),
        },
        pickerSelector: "#photo-edit-location-picker",
        esc,
        storage: localStorage,
        onChange: (lat, lng) => photoEditor?.setLocation(lat, lng),
      })
    : null;
const photoEditModal = photoEditEl
  ? createModal({
      el: photoEditEl,
      cancel: $("photo-edit-cancel"),
      initialFocus: $("photo-edit-title"),
      onClose: () => {
        photoEditor?.cleanup();
        const input = $("upload-file-input");
        if (input) input.value = "";
      },
      focusAfterClose,
    })
  : null;
if (photoEditModal) {
  photoEditor = createPhotoEditor({
    els: {
      title: $("photo-edit-title"),
      error: $("photo-edit-error"),
      canvas: $("photo-edit-canvas"),
      metaSection: $("photo-edit-meta"),
      descInput: $("photo-edit-desc"),
      chipsEl: $("photo-edit-chips"),
      tagInput: $("photo-edit-tag-input"),
      collectionSelect: $("photo-edit-collection"),
      latInput: $("photo-edit-lat"),
      lngInput: $("photo-edit-lng"),
      locationPlace: $("photo-edit-location-place"),
      presetToggle: $("photo-edit-preset-ifok"),
      adjustmentsGroup: $("photo-edit-adjustments"),
      beforeBtn: $("photo-edit-before"),
      resetBtn: $("photo-edit-reset"),
      aspectGroup: $("photo-edit-aspects"),
      rotateLeft: $("photo-edit-rot-left"),
      rotateRight: $("photo-edit-rot-right"),
      straighten: $("photo-edit-straighten"),
      straightenVal: $("photo-edit-straighten-val"),
      zoom: $("photo-edit-zoom"),
      zoomVal: $("photo-edit-zoom-val"),
      filmstrip: $("photo-edit-filmstrip"),
      applyBtn: $("photo-edit-apply"),
    },
    modal: photoEditModal,
    esc,
    resolvePlace: cachedCity,
    onLocationOpen: () => editLocationPicker?.open(),
    onLocationSync: (lat, lng) => editLocationPicker?.sync(lat, lng),
    onLocationReset: () => editLocationPicker?.reset(),
  });
  photoEditEl.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        $("photo-edit-apply")?.click();
      }
    },
    true,
  );
}

const allModals = [
  uploadModal,
  replaceModal,
  metaModal,
  collectionModal,
  tagRenameModal,
  helpModal,
  bulkForm.modal,
  ...(photoPreviewModal ? [photoPreviewModal] : []),
  ...(photoEditModal ? [photoEditModal] : []),
];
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
const pendingTagGroups = new Map(); // undoKey -> Set<foldedName> for multi-tag delete
const pendingPhotoGroups = new Map(); // undoKey -> Set<photoId> for multi-photo delete
let renamingTags = []; // 1 tag for rename, 2+ tags for multi-tag merge
let coverChoices = []; // ready member photos of the collection being edited
let coverChoice = ""; // selected cover photo id; "" = Auto
let uploadTags = new Set(); // pre-upload tags; page memory only
let editingPhoto = null;
let replacingId = null; // id of the photo the Replace dialog is open on
let editingTags = new Set();
let pendingAiTags = []; // staged Rekognition suggestions not yet approved or dismissed
let metaSession = 0; // bumped per openMetaModal, so a late Enhance reply never lands in a reopened modal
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

const collectionLabelHtml = (p) => {
  const c = p.collectionId && collections.find((x) => x.id === p.collectionId);
  return c ? `<p class="tile-collection">in ${esc(c.title)}</p>` : "";
};

function photoCardHtml(p) {
  const aiBadge = p.ai_tags?.length
    ? `<span class="ai-pending-badge" title="Pending AI tag suggestions">\u2728 ${p.ai_tags.length}</span>`
    : "";
  if (!p.ready) {
    const actions = `<div class="photo-actions">
        <button type="button" class="ghost sm" data-action="edit-photo" data-id="${esc(p.id)}">Edit</button>
        <button type="button" class="ghost sm" data-action="replace-photo" data-id="${esc(p.id)}">Replace</button>
        <button type="button" class="danger sm" data-action="delete-photo" data-id="${esc(p.id)}">Delete</button>
      </div>`;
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
  const armed = Boolean(tagBar.hasArmed?.());
  const stamped = armed && Boolean(tagBar.isStamped?.(p));
  const stamping = Boolean(tagBar.isStamping?.(p.id));
  const stampBtn = armed
    ? `<button type="button" class="photo-stamp${stamped ? " is-stamped" : ""}" aria-pressed="${stamped}">${stamping ? "Saving\u2026" : stamped ? "\u2713 Stamped" : "+ Stamp"}</button>`
    : `<button type="button" class="photo-edit photo-replace" data-action="replace-photo" data-id="${esc(p.id)}" title="Replace photo" aria-label="Replace photo"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 6h10l-3-3M13.5 10h-10l3 3"/></svg></button>
      <button type="button" class="photo-edit" data-action="edit-photo" data-id="${esc(p.id)}" title="Edit photo" aria-label="Edit photo"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.5 2.5l2 2L5 13H3v-2l8.5-8.5z"/></svg></button>`;
  return `<div class="photo-card${sel ? " selected" : ""}${stamped ? " stamped" : ""}${stamping ? " stamping" : ""}" data-id="${esc(p.id)}">
      <button type="button" class="photo-select" title="Select (shift-click for a range)" aria-pressed="${sel}">\u2713</button>
      ${stampBtn}
      <img src="${esc(p.thumb)}" alt="${esc(p.description || p.id)}" loading="lazy" />
      <div class="photo-info" title="Double-click to edit">
        <p class="photo-desc">${esc(p.description || "No description")}</p>
        ${aiBadge}
        ${collectionLabelHtml(p)}
        <div class="tile-tags">${tileTagsHtml(p)}</div>
      </div>
    </div>`;
}

// Items whose delete is still inside the undo window are hidden from every view.
const isTagDeletePending = (name) => {
  if (undo.isPending(`tag:${name}`)) return true;
  const f = foldTag(name);
  for (const [k, names] of pendingTagGroups) {
    if (!undo.isPending(k)) pendingTagGroups.delete(k);
    else if (names.has(f)) return true;
  }
  return false;
};
const isPhotoDeletePending = (id) => {
  if (undo.isPending(`photo:${id}`)) return true;
  for (const [k, ids] of pendingPhotoGroups) {
    if (!undo.isPending(k)) pendingPhotoGroups.delete(k);
    else if (ids.has(id)) return true;
  }
  return false;
};
const shownPhotos = () => photos.filter((p) => !isPhotoDeletePending(p.id));
const shownCollections = () => collections.filter((c) => !undo.isPending(`collection:${c.id}`));
const shownTags = () => catalogTags.filter((t) => !isTagDeletePending(t.name));

function visiblePhotos() {
  const base = shownPhotos();
  if (!activeTagFilter) return base;
  const key = foldTag(activeTagFilter);
  return base.filter((p) => (p.tags || p.categories || []).some((t) => foldTag(t) === key));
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
  tagBar.rescope?.();
  const shown = visiblePhotos();
  renderFilterBar(shown.length);
  $("photos-grid").classList?.toggle("stamp-mode", Boolean(tagBar.hasArmed?.()));
  $("photos-grid").innerHTML = shown.length
    ? shown.map(photoCardHtml).join("")
    : activeTagFilter
      ? mutedNote(`No photos tagged #${esc(activeTagFilter)}.`)
      : mutedNote("No photos found. Drop files above to upload!");
}

// Re-reads tag and collection counts after a batch write, keeping the bar's selection.
async function refreshCatalogLists() {
  try {
    const catalog = await fetchJSON(`/api/catalog?t=${Date.now()}`);
    catalogTags = catalog.tags || [];
    collections = catalog.collections || collections;
    tagBar.load(shownPhotos(), shownTags(), shownCollections());
    renderTags(shownTags());
    renderCollections();
  } catch (err) {
    console.error("Failed to refresh catalog", err);
  }
}

const undo = createUndoToasts({ root: $("undo-toasts"), esc, onChange: () => renderViews() });
const tagBarEl = $("tag-bar");
const tagBar = tagBarEl
  ? createTagBar({
      bar: tagBarEl,
      grid: $("photos-grid"),
      esc,
      visible: visiblePhotos,
      savePhotoTags: (id, categories) =>
        fetchAuthed(`/api/admin/photos/${encodeURIComponent(id)}`, jsonRequest("PUT", { categories })),
      approveAiTags: (id) =>
        fetchAuthed(`/api/admin/photos/${encodeURIComponent(id)}`, jsonRequest("PUT", { approveAiTags: true })),
      afterApprove: () => loadAdminDashboard(),
      savePhotoCollection: (id, collectionId) =>
        fetchAuthed(`/api/admin/photos/${encodeURIComponent(id)}`, jsonRequest("PUT", { collectionId })),
      // A failed write reads as the API's own message ("Internal error"), not the bare "500 Internal Server Error".
      savePhotoLocation: (id, latitude, longitude) =>
        fetchAuthed(`/api/admin/photos/${encodeURIComponent(id)}`, jsonRequest("PUT", { latitude, longitude })).catch((err) => {
          if (typeof err?.body?.error !== "string" || !err.body.error) throw err;
          throw Object.assign(new Error(err.body.error), { status: err.status, body: err.body });
        }),
      onSetLocation: (n, opener) => bulkForm.open(n, opener),
      onEdit: (id, opener) => openMetaModal(id, opener),
      onDelete: (ids) => deletePhotos(ids),
      activeTagFilter: () => activeTagFilter,
      onFilterTag: (name) => {
        activeTagFilter = foldTag(activeTagFilter) === foldTag(name) ? "" : name;
        renderPhotos();
        tagBar.refresh?.();
      },
      onRenameTag: (name, opener) => openTagRename(name, opener),
      onMergeTags: (names, opener) => openTagMerge(names, opener),
      onDeleteTags: (names) => deleteTags(names),
      isTagHidden: isTagDeletePending,
      afterWrite: async () => {
        if (isLoggedIn()) await refreshCatalogLists();
      },
      afterCollectionWrite: async () => {
        if (isLoggedIn()) await refreshCatalogLists();
      },
      onError: (err, what = "tags", counts) =>
        isUnauthorized(err)
          ? expireSession()
          : showBanner(
              $("dashboard-error"),
              `Failed to update ${what}: ${errorText(err)}${counts ? ` (${counts.changed} of ${counts.total} photos updated)` : ""}`,
            ),
      onChange: () => {
        if (isLoggedIn()) renderPhotos();
      },
    })
  : {
      load() {},
      reset() {},
      isSelected: () => false,
      hasArmed: () => false,
      isStamped: () => false,
      isStamping: () => false,
      setLocation: async () => null,
    };

function renderCollections() {
  const list = shownCollections();
  $("collections-list").innerHTML = list.length
    ? list.map((c) => `<div class="collection-row">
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
  updateTabCounts();
}

function renderTags(tags) {
  $("admin-tag-options").innerHTML = tags.map((t) => `<option value="${esc(t.name)}"></option>`).join("");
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
    shownCollections().map((c) => `<option value="${esc(c.id)}">${esc(c.title)}</option>`).join("");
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

// "Tag with AI": fresh Rekognition labels merged into the unsaved chips (Save keeps them).
// Matching pending suggestions are dropped, since they are now chips.
async function enhanceTags() {
  const photo = editingPhoto;
  if (!photo) return;
  const session = metaSession;
  const note = $("meta-enhance-note");
  clearBanner($("meta-error"));
  note.textContent = "";
  note.classList?.remove("is-error");
  let labels = [];
  const r = await runBusy($("meta-enhance"), "Tagging\u2026", async () => {
    const res = await fetchAuthed(`/api/admin/photos/${encodeURIComponent(photo.id)}/labels`, jsonRequest("POST", {}));
    labels = Array.isArray(res?.labels) ? res.labels : [];
  });
  if (r.skipped || !metaModal.isOpen || session !== metaSession) return; // closed or reopened meanwhile
  if (!r.ok) {
    if (isUnauthorized(r.error)) return expireSession();
    // Shown beside the button, where the admin is looking (the banner sits above the fold).
    // A 404 means the site was deployed without the API Lambda that serves this route.
    note.classList?.add("is-error");
    note.textContent =
      r.error?.status === 404
        ? "AI tagging isn't available on the server yet (the API needs a deploy)."
        : `AI tagging failed: ${errorText(r.error)}`;
    return;
  }
  const held = new Set([...editingTags].map(foldTag));
  let added = 0;
  for (const t of labels) {
    if (editingTags.size >= MAX_TAGS_PER_PHOTO) break;
    if (held.has(foldTag(t))) continue;
    editingTags.add(t);
    held.add(foldTag(t));
    added += 1;
  }
  const pending = pendingAiTags.filter((t) => !held.has(foldTag(t)));
  if (pending.length !== pendingAiTags.length) {
    pendingAiTags = pending;
    aiTouched = true;
  }
  renderChips();
  renderAiTags();
  note.textContent = added
    ? `Added ${added} AI tag${added === 1 ? "" : "s"}. Save to keep them.`
    : labels.length
      ? "AI found nothing new."
      : "AI found no labels.";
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

// Re-renders every list from the loaded data, minus pending deletes.
function renderViews() {
  tagBar.load(shownPhotos(), shownTags(), shownCollections());
  renderPhotos();
  renderCollections();
  renderUploadCollections();
  renderTags(shownTags());
}

export async function loadAdminDashboard() {
  renderAuthNav();
  const loggedIn = isLoggedIn();
  for (const id of CONTROL_IDS) $(id).hidden = !loggedIn;
  if (!loggedIn) {
    activeTagFilter = "";
    tabsCollapsed = false;
    applyActiveTab();
    undo.cancelPending(); // sign-out or expiry: a pending DELETE must not fire without a session
    pendingPoller.stop();
    clearBanner($("dashboard-notice"));
    if (helpModal.isOpen) helpModal.close();
    if (bulkForm.modal.isOpen) bulkForm.modal.close();
    if (photoPreviewModal?.isOpen) photoPreviewModal.close();
    clearUploadMeta();
    $("drag-drop-overlay").hidden = true;
    $("collections-list").innerHTML = "";
    $("admin-tag-options").innerHTML = "";
    renderFilterBar(0);
    tagBar.reset();
    igArchives = [];
    $("ig-archives-list").innerHTML = "";
    updateTabCounts();
    if (igModal?.isOpen) {
      igModal.setBusy(false);
      igModal.close();
    }
    $("photos-grid").innerHTML = mutedNote("Please sign in above to manage photos, uploads, and collections.");
    return;
  }
  applyActiveTab();
  clearBanner($("dashboard-error"));
  try {
    const writesBefore = tagBar.writeCount?.() ?? 0;
    const [adminPhotos, catalog] = await Promise.all([
      fetchAuthed("/api/admin/photos"),
      fetchJSON(`/api/catalog?t=${Date.now()}`),
    ]);
    // A batch write landed while this read was in flight, so the answer may predate it: read again.
    if ((tagBar.writeCount?.() ?? 0) !== writesBefore) return loadAdminDashboard();
    photos = adminPhotos.photos || [];
    collections = catalog.collections || [];
    catalogTags = catalog.tags || [];
    if (activeTagFilter && !catalogTags.some((t) => foldTag(t.name) === foldTag(activeTagFilter))) {
      activeTagFilter = "";
    }
    renderViews();
    uploadLocationPicker.refreshRecents();
    await loadArchives();
    loadedOnce = true;
    pendingPoller.sync(photos.some((p) => !p.ready && !p.processingError));
  } catch (err) {
    pendingPoller.stop();
    console.error("Failed to load dashboard", err);
    if (isUnauthorized(err)) {
      expireSession();
      return;
    }
    if (!loadedOnce) for (const id of ["collections-list", "photos-grid"]) $(id).innerHTML = "";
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

async function runUploadBatch(accepted, meta, gps, editsList = null) {
  const existing = new Set(photos.map((p) => p.id));
  $("upload-retry").hidden = true;
  uploadModal.open($("admin-dropzone"));
  uploadModal.setBusy(true);
  const r = await batch.run(accepted, meta, existing, editsList);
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

async function uploadFiles(files, { opener = $("admin-dropzone") } = {}) {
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
  const collectionId = $("upload-collection").value;
  const initialTags = [...uploadTags];
  const initialDescription = $("upload-desc").value;
  const meta = {};
  if (initialTags.length) meta.categories = initialTags;
  if (collectionId) meta.collectionId = collectionId;
  if (initialDescription.trim()) meta.description = initialDescription;
  if (gps.length) [meta.latitude, meta.longitude] = gps;

  const presetToggle = $("upload-preset-ifok");
  const defaultPreset = presetToggle?.checked ? "ifok" : null;
  const reviewToggle = $("upload-review-edits");
  if (photoEditor && (!reviewToggle || reviewToggle.checked)) {
    await photoEditor.openBatch(accepted, {
      defaultPreset,
      initialTags,
      initialDescription,
      initialCollectionId: collectionId,
      collections: shownCollections(),
      initialLat: gps.length ? gps[0] : "",
      initialLng: gps.length ? gps[1] : "",
      opener,
      onConfirm: (plan) => {
        const metaList = plan.map((p) => {
          const itemMeta = {};
          if (p.tags?.length) itemMeta.categories = p.tags;
          if (p.collectionId) itemMeta.collectionId = p.collectionId;
          if (p.description?.trim()) itemMeta.description = p.description;
          if (p.latitude !== null && p.longitude !== null) {
            itemMeta.latitude = p.latitude;
            itemMeta.longitude = p.longitude;
          }
          if (p.gpsTouched && p.latitude !== null && p.longitude !== null) {
            editLocationPicker?.recordSave(p.latitude, p.longitude);
          }
          return itemMeta;
        });
        return runUploadBatch(
          plan.map((p) => p.file),
          metaList,
          gps,
          plan.map((p) => p.edits),
        );
      },
    });
    return;
  }

  const editsList = defaultPreset ? accepted.map(() => ({ preset: defaultPreset })) : null;
  await runUploadBatch(accepted, meta, gps, editsList);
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
// Photo preview & metadata
// ---------------------------------------------------------------------------
function openPhotoPreview(id, opener) {
  if (!photoPreviewModal) return;
  const photo = photos.find((p) => p.id === id);
  if (!photo || !photo.ready) return;
  const src = photo.url || photo.thumb;
  if (!src) return;
  const img = $("photo-preview-img");
  img.src = src;
  img.alt = photo.description || photo.filename || photo.id;
  const caption = $("photo-preview-caption");
  const parts = [];
  if (photo.width && photo.height) parts.push(`${photo.width}\u00d7${photo.height}`);
  if (photo.description) parts.push(photo.description);
  else if (photo.filename) parts.push(photo.filename);
  const text = parts.join(" \u00b7 ");
  caption.textContent = text;
  caption.hidden = !text;
  photoPreviewModal.open(opener);
}

function updateMetaLocationPlace() {
  const placeEl = $("meta-location-place");
  if (!placeEl) return;
  const lat = $("meta-lat").value;
  const lng = $("meta-lng").value;
  const city = lat !== "" && lng !== "" ? cachedCity(lat, lng) : null;
  placeEl.textContent = city ? `Near ${city}` : "";
  placeEl.hidden = !city;
}

function openMetaModal(id, opener) {
  const photo = photos.find((p) => p.id === id);
  if (!photo) return;
  editingPhoto = photo;
  metaSession += 1;
  editingTags = new Set(photo.categories || []);
  pendingAiTags = [...(photo.ai_tags || [])];
  aiTouched = false;
  const previewBtn = $("meta-preview");
  if (previewBtn) previewBtn.hidden = !(photo.ready && (photo.url || photo.thumb));
  const editLookBtn = $("meta-edit-look");
  if (editLookBtn) editLookBtn.hidden = !(photo.ready && photoEditor);
  const thumbWrap = $("meta-thumb-wrap");
  const thumbImg = $("meta-thumb");
  const thumbSrc = photo.ready ? (photo.thumb || photo.url || "") : "";
  if (thumbWrap && thumbImg) {
    thumbImg.src = thumbSrc;
    thumbImg.alt = photo.description || photo.filename || photo.id;
    thumbWrap.hidden = !thumbSrc;
  }
  $("meta-desc").value = photo.description || "";
  $("meta-lat").value = photo.latitude ?? "";
  $("meta-lng").value = photo.longitude ?? "";
  updateMetaLocationPlace();
  $("meta-collection").innerHTML = `<option value="">(None)</option>` +
    collections.map((c) => `<option value="${esc(c.id)}"${c.id === photo.collectionId ? " selected" : ""}>${esc(c.title)}</option>`).join("");
  renderChips();
  renderAiTags();
  clearBanner($("meta-error"));
  $("meta-enhance-note").textContent = "";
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

// Cmd/Ctrl+Enter anywhere in the editor form submits it (capture phase, so field handlers never see it)
function onMetaFormShortcut(e) {
  if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
  e.preventDefault();
  e.stopPropagation();
  $("meta-form").requestSubmit();
}

async function saveMeta(e) {
  e.preventDefault();
  if (!editingPhoto || $("meta-save").disabled) return;
  clearBanner($("meta-error"));
  commitTagInput();
  const lat = $("meta-lat").value;
  const lng = $("meta-lng").value;
  // Both blank clears the location; one blank or invalid would make the server erase both coordinates
  const badInput = $("meta-lat").validity?.badInput || $("meta-lng").validity?.badInput;
  if (badInput || !parseCoordinatePair(lat, lng).ok) {
    showBanner($("meta-error"), "Enter both latitude and longitude, or clear both");
    return;
  }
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

// Hides the item now; its DELETE is sent when the undo window closes. A failed DELETE restores the item and shows the error.
function scheduleDelete(key, label, what, path) {
  undo.schedule({
    key,
    label,
    commit: async () => {
      await fetchAuthed(path, { method: "DELETE" });
      await loadAdminDashboard();
    },
    onError: (err) => {
      if (isUnauthorized(err)) expireSession();
      else showBanner($("dashboard-error"), `Failed to delete ${what}: ${errorText(err)}`);
    },
  });
}

function openReplaceModal(id, opener) {
  const photo = photos.find((p) => p.id === id);
  if (!photo || !requireSession()) return;
  replacingId = id;
  clearBanner($("dashboard-notice"));
  const thumbSrc = photo.ready ? (photo.thumb || photo.url || "") : "";
  $("replace-thumb").src = thumbSrc;
  $("replace-thumb-wrap").hidden = !thumbSrc;
  $("replace-status").textContent = "";
  $("replace-file-input").value = "";
  $("replace-file-input").disabled = false;
  const gpButton = $("gphotos-replace");
  if (gpButton) gpButton.disabled = !googlePhotos;
  setGpLabels();
  replaceModal.open(opener);
}

// Choosing a file starts the replace at once.
function onReplaceFileChange() {
  if (replaceModal.busy) return;
  runReplace($("replace-file-input").files?.[0]);
}

// Replaces the photo in the dialog with `file`. The dialog stays open (and cannot be closed) until it ends.
async function runReplace(file) {
  const input = $("replace-file-input");
  const oldId = replacingId;
  if (!file || !oldId) return;
  const status = $("replace-status");
  const stages = { uploading: "Uploading\u2026", processing: "Processing\u2026" };
  input.disabled = true;
  replaceModal.setBusy(true);
  let failure = null;
  try {
    await replacePhoto(oldId, file, { onStage: (stage) => (status.textContent = stages[stage] ?? "") });
  } catch (err) {
    failure = err;
  }
  replaceModal.setBusy(false);
  input.disabled = false;
  input.value = "";
  if (!failure) {
    replaceModal.close();
    await loadAdminDashboard();
    showBanner($("dashboard-notice"), "Photo replaced");
  } else if (isUnauthorized(failure.cause ?? failure)) {
    replaceModal.close();
    expireSession();
  } else {
    status.textContent = errorText(failure) || "Replace failed.";
  }
}

// ---------------------------------------------------------------------------
// From Google Photos (upload box and Replace dialog)
// ---------------------------------------------------------------------------
// Shown only when /api/config has googleClientId; enabled once the GIS script has loaded.
const GIS_SRC = "https://accounts.google.com/gsi/client";
const GP_KNOWN_ERROR =
  /^(Google Photos sign-in expired\. Connect again\.|No photos were chosen in Google Photos\.|Google Photos failed: (\d+|bad picker address)|Google sign-in was cancelled\.)$/;
const GP_STAGES = {
  opening: "Opening Google Photos\u2026",
  waiting: "Waiting for Google Photos\u2026",
  downloading: "Downloading from Google Photos\u2026",
};
const GP_BUSY = "An upload is already running; choose from Google Photos again when it finishes.";
const gpDownloadingText = ({ current, total }) => `Downloading ${current} of ${total} from Google Photos\u2026`;
let googlePhotos = null;
let gpUpload = null; // { ctrl: AbortController, waiting } while the upload box picks
let gpReplacePick = null; // AbortController while the Replace dialog picks

const gpButtons = () => ["gphotos-upload", "gphotos-replace"].map($).filter(Boolean);
// An aborted pick shows nothing.
const gpErrorText = (err) =>
  err?.name === "AbortError"
    ? ""
    : GP_KNOWN_ERROR.test(err?.message ?? "")
      ? err.message
      : "Google Photos could not be reached. Try again.";
const gpSkippedText = (n) => `Skipped ${n} item(s): videos or unsupported files.`;

function setGpLabels() {
  const label = googlePhotos?.connected() ? "Choose from Google Photos" : "Connect Google Photos";
  for (const b of gpButtons()) {
    b.textContent = b.id === "gphotos-upload" && gpUpload?.waiting ? "Stop waiting for Google Photos" : label;
  }
}

async function setupGooglePhotos() {
  if (!gpButtons().length) return;
  const clientId = (await getConfig().catch(() => null))?.googleClientId;
  if (!clientId || typeof document.createElement !== "function") return;
  setGpLabels();
  for (const b of gpButtons()) {
    b.hidden = false;
    b.disabled = true; // connect() needs the GIS script
  }
  const script = document.createElement("script");
  script.src = GIS_SRC;
  script.async = true;
  script.addEventListener("load", () => {
    googlePhotos = createGooglePhotos({ clientId });
    setGpLabels();
    for (const b of gpButtons()) b.disabled = false;
  });
  script.addEventListener("error", () => {
    for (const b of gpButtons()) b.hidden = true;
  });
  document.head.appendChild(script);
}

// pick() callbacks writing the stage to `say`; while waiting, `status` also holds an Open Google Photos link
// (the window may be blocked, or lost behind this one). `onDownloading` runs when the download starts.
function gpPickCallbacks(status, say, onDownloading = () => {}) {
  let link = "";
  return {
    onSession: (url) => {
      link = `<a href="${esc(url)}" target="_blank" rel="noopener">Open Google Photos</a>`;
    },
    onStage: (stage, progress) => {
      if (stage === "downloading") onDownloading();
      if (stage === "waiting" && link) {
        status.innerHTML = `${esc(GP_STAGES.waiting)} ${link}`;
        status.hidden = false;
      } else {
        say(progress ? gpDownloadingText(progress) : (GP_STAGES[stage] ?? ""));
      }
    },
  };
}

// connect() opens Google's sign-in, so it runs synchronously inside the tap.
async function connectGooglePhotos(say) {
  try {
    await googlePhotos.connect();
    say("");
  } catch (err) {
    say(gpErrorText(err));
  }
  setGpLabels();
}

// While waiting for the owner's choice the button reads "Stop waiting for Google Photos" and a tap aborts.
async function googlePhotosUpload() {
  if (gpUpload) {
    if (gpUpload.waiting) gpUpload.ctrl.abort();
    return;
  }
  if (!googlePhotos || uploadModal.busy || !requireSession()) return;
  const status = $("gphotos-upload-status");
  const say = (text) => {
    status.textContent = text;
    status.hidden = !text;
  };
  if (!googlePhotos.connected()) return connectGooglePhotos(say);
  const button = $("gphotos-upload");
  const run = { ctrl: new AbortController(), waiting: true };
  gpUpload = run;
  setGpLabels();
  say("");
  const onDownloading = () => {
    run.waiting = false;
    button.disabled = true;
    setGpLabels();
  };
  let picked = null;
  try {
    picked = await googlePhotos.pick({ max: 50, signal: run.ctrl.signal, ...gpPickCallbacks(status, say, onDownloading) });
  } catch (err) {
    say(gpErrorText(err));
  }
  gpUpload = null;
  button.disabled = false;
  setGpLabels();
  if (!picked) return;
  if (uploadModal.busy && picked.files.length) return say(GP_BUSY);
  say(picked.skipped > 0 ? gpSkippedText(picked.skipped) : "");
  await uploadFiles(picked.files, { opener: button });
}

// While waiting the dialog can be closed, which aborts the pick; from the download until the replace ends it is busy.
async function googlePhotosReplace() {
  if (!googlePhotos || !replacingId || replaceModal.busy || gpReplacePick) return;
  const status = $("replace-status");
  const say = (text) => (status.textContent = text);
  if (!googlePhotos.connected()) return connectGooglePhotos(say);
  const input = $("replace-file-input");
  const button = $("gphotos-replace");
  const ctrl = new AbortController();
  gpReplacePick = ctrl;
  input.disabled = true;
  button.disabled = true;
  say("");
  let picked = null;
  try {
    picked = await googlePhotos.pick({
      max: 1,
      signal: ctrl.signal,
      ...gpPickCallbacks(status, say, () => replaceModal.setBusy(true)),
    });
  } catch (err) {
    // Aborted by closing the dialog: it may already be open again for another replace, so touch nothing.
    if (ctrl.signal.aborted) return;
    say(gpErrorText(err));
  }
  gpReplacePick = null;
  setGpLabels();
  const file = picked?.files[0];
  if (file && replacingId) {
    await runReplace(file);
  } else {
    if (picked) say(picked.skipped > 0 ? gpSkippedText(picked.skipped) : "No photos were chosen in Google Photos.");
    replaceModal.setBusy(false);
    input.disabled = false;
  }
  button.disabled = false;
}

function deletePhoto(id) {
  scheduleDelete(`photo:${id}`, `photo ${id.slice(0, 8)}`, "photo", `/api/admin/photos/${encodeURIComponent(id)}`);
}

function deletePhotos(ids) {
  if (!requireSession() || !ids.length) return;
  if (ids.length === 1) {
    deletePhoto(ids[0]);
    return;
  }
  const key = `photos:${[...ids].sort().join(",")}`;
  pendingPhotoGroups.set(key, new Set(ids));
  undo.schedule({
    key,
    label: `${ids.length} photos`,
    commit: async () => {
      try {
        for (const id of ids) {
          await fetchAuthed(`/api/admin/photos/${encodeURIComponent(id)}`, { method: "DELETE" });
        }
      } finally {
        await loadAdminDashboard();
      }
    },
    onError: (err) => {
      if (isUnauthorized(err)) expireSession();
      else showBanner($("dashboard-error"), `Failed to delete photos: ${errorText(err)}`);
    },
  });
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

function deleteCollection(id) {
  const c = collections.find((x) => x.id === id);
  scheduleDelete(`collection:${id}`, `collection ${c?.title || id}`, "collection", `/api/admin/collections/${encodeURIComponent(id)}`);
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
  renamingTags = [name];
  $("tag-rename-title").textContent = `Rename tag "${name}"`;
  $("tag-rename-old").value = name;
  $("tag-rename-input").value = name;
  updateTagRenameMerge();
  clearBanner($("tag-rename-error"));
  tagRenameModal.open(opener);
}

function openTagMerge(names, opener) {
  if (!requireSession() || names.length < 2) return;
  renamingTags = [...names];
  $("tag-rename-title").textContent = `Merge ${names.length} tags`;
  $("tag-rename-old").value = names[0];
  $("tag-rename-input").value = names[0];
  updateTagRenameMerge();
  clearBanner($("tag-rename-error"));
  tagRenameModal.open(opener);
}

function updateTagRenameMerge() {
  if (renamingTags.length > 1) {
    const norm = normTagInput($("tag-rename-input").value);
    const existing = norm ? catalogTags.find((t) => foldTag(t.name) === foldTag(norm)) : null;
    const dest = existing ? existing.name : norm;
    $("tag-rename-merge-warning").hidden = !dest;
    $("tag-rename-merge-warning").textContent = dest
      ? `All ${renamingTags.length} selected tags will be merged into "${dest}".`
      : "";
    $("tag-rename-save").textContent = "Merge";
    return;
  }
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
  const norm = normTagInput($("tag-rename-input").value);
  if (renamingTags.length > 1) {
    if (!norm) {
      tagRenameModal.close();
      return;
    }
    const existing = catalogTags.find((t) => foldTag(t.name) === foldTag(norm));
    const dest = existing ? existing.name : norm;
    const sources = renamingTags.filter((name) => name !== dest);
    if (!sources.length) {
      tagRenameModal.close();
      return;
    }
    clearBanner($("tag-rename-error"));
    const r = await runBusy(
      $("tag-rename-save"),
      "Saving\u2026",
      async () => {
        const out = await fetchAuthed("/api/admin/tags/bulk", jsonRequest("POST", { op: "merge", names: sources, into: dest }));
        if (out?.done === false) throw new Error("not finished, run the merge again");
      },
      (b) => tagRenameModal.setBusy(b),
    );
    await loadAdminDashboard();
    if (r.ok) {
      tagBar.clearArmed?.();
      tagRenameModal.close();
    } else if (isUnauthorized(r.error)) expireSession();
    else showBanner($("tag-rename-error"), `Failed to merge tags: ${errorText(r.error)}`);
    return;
  }
  const old = $("tag-rename-old").value;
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
    tagBar.disarm?.(old);
    tagRenameModal.close();
    await loadAdminDashboard();
  } else if (isUnauthorized(r.error)) expireSession();
  else showBanner($("tag-rename-error"), `Failed to rename tag: ${errorText(r.error)}`);
}

function deleteTag(name) {
  if (!requireSession()) return;
  tagBar.disarm?.(name);
  scheduleDelete(`tag:${name}`, `tag "${name}"`, "tag", `/api/admin/tags/${encodeURIComponent(name)}`);
}

function deleteTags(names) {
  if (!requireSession() || !names.length) return;
  if (names.length === 1) {
    deleteTag(names[0]);
    return;
  }
  for (const name of names) tagBar.disarm?.(name);
  const key = `tags:${names.map(foldTag).sort().join(",")}`;
  pendingTagGroups.set(key, new Set(names.map(foldTag)));
  undo.schedule({
    key,
    label: `${names.length} tags`,
    commit: async () => {
      try {
        const out = await fetchAuthed("/api/admin/tags/bulk", jsonRequest("POST", { op: "delete", names }));
        if (out?.done === false) throw new Error("not finished, delete them again");
      } finally {
        await loadAdminDashboard();
      }
    },
    onError: (err) => {
      if (isUnauthorized(err)) expireSession();
      else showBanner($("dashboard-error"), `Failed to delete tags: ${errorText(err)}`);
    },
  });
}

// ---------------------------------------------------------------------------
// Instagram archives (spec docs/specs/admin-ig-import.md)
// ---------------------------------------------------------------------------
const IG_STATE_LABELS = { new: "New", imported: "Imported", skipped: "Skipped", removed: "Removed" };
const IG_COUNT_KEYS = ["new", "imported", "skipped", "removed", "unavailable"];
const IG_MAX_PREVIEWS = 4;
const IG_PREVIEW_CACHE = PAGE_SIZE; // previews kept (base64 data URLs up to ~5.3 MB each); older ones reload when seen again

let igModal = null; // created on first open, so pages without the archive modal never touch it
let igArchives = [];
let igArchive = null; // the archive open in #ig-archive-modal
let igIndexed = false;
let igPosts = []; // cleaned posts of the loaded pages, shaped for card rendering ({id, ready})
let igTotal = 0;
let igNextOffset = 0;
let igCounts = null;
let igIndexFailure = ""; // why the last index write was refused (503), until the next index succeeds
let igZipRows = [];
let igGen = 0; // bumped when the open archive changes; stale responses are dropped
let igLoadSeq = 0;
let igSearchTimer = null;
let igObserver = null;
let igPreviewQueue = [];
const igPreviewsLoading = new Set(); // `${igGen}:${mediaId}` of requests in flight
const igPreviews = new Map(); // mediaId -> {src} | {note} (final notes only), see rememberPreview
const igSelection = createIgSelection();
const igPendingZips = createPendingZips(localStorage); // uploaded zips awaiting `complete`, survive expiry

// Error text from the route's {error} body when present.
const apiError = (err) => (typeof err?.body?.error === "string" ? err.body.error : errorText(err));
const igPath = (suffix = "") => `/api/admin/archives/${igArchive.id}${suffix}`;
const fmtEpoch = (s) => (s ? new Date(s * 1000).toLocaleString() : "");
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function renderArchives() {
  $("ig-archives-list").innerHTML = igArchives.length
    ? igArchives
        .map(
          (a) => `<div class="collection-row">
      <div>
        <strong>${esc(a.name)}</strong>
        <span class="ig-muted">${plural(a.zipCount, "zip")} · ${a.indexedAt ? `${plural(a.postCount ?? 0, "post")} · indexed ${esc(fmtEpoch(a.indexedAt))}` : "not indexed"}</span>
      </div>
      <button type="button" class="ghost sm" data-action="ig-open" data-id="${esc(a.id)}">Open</button>
    </div>`,
        )
        .join("")
    : mutedNote("No archives yet. Create one, then add the zips of an Instagram export.");
  updateTabCounts();
}

async function loadArchives() {
  try {
    const r = await fetchAuthed("/api/admin/archives");
    igArchives = (Array.isArray(r?.archives) ? r.archives : []).map(cleanArchive).filter(Boolean);
    igPendingZips.keepArchives(igArchives.map((a) => a.id));
    renderArchives();
  } catch (err) {
    if (isUnauthorized(err)) {
      expireSession();
      return;
    }
    $("ig-archives-list").innerHTML = mutedNote(`Failed to load archives: ${esc(apiError(err))}`);
  }
}

async function newArchive() {
  if (!requireSession()) return;
  const name = (prompt("Archive name (for example: Instagram 2025)") ?? "").trim();
  if (!name) return;
  if (!archiveNameOk(name)) {
    showBanner($("dashboard-error"), "Archive names are 1 to 120 characters.");
    return;
  }
  try {
    const created = await fetchAuthed("/api/admin/archives", jsonRequest("POST", { name }));
    await loadArchives();
    if (igArchives.some((a) => a.id === created?.id)) await openArchive(created.id, $("ig-new-archive"));
  } catch (err) {
    if (isUnauthorized(err)) expireSession();
    else showBanner($("dashboard-error"), `Failed to create archive: ${apiError(err)}`);
  }
}

function resetIgView() {
  igGen += 1;
  igArchive = null;
  igIndexed = false;
  igPosts = [];
  igTotal = 0;
  igNextOffset = 0;
  igCounts = null;
  igIndexFailure = "";
  igZipRows = [];
  igSelection.clear();
  igPreviews.clear();
  igPreviewQueue = [];
  igObserver?.disconnect();
  igObserver = null;
  clearTimeout(igSearchTimer);
  clearBanner($("ig-banner"));
}

function ensureIgModal() {
  if (igModal) return igModal;
  igModal = createModal({
    el: $("ig-archive-modal"),
    cancel: $("ig-close"),
    initialFocus: $("ig-archive-title"),
    onClose: resetIgView,
    focusAfterClose,
  });
  allModals.push(igModal);
  delegate("ig-archive-modal", {
    "ig-delete-archive": (d, c) => igDeleteArchive(c),
    "ig-reindex": (d, c) => igReindex(c),
    "ig-import": (d, c) => igImport(c),
    "ig-edit-photo": (d, c) => igEditPhoto(d.id, c),
    "ig-retry-zip": (d) => {
      const row = igZipRows[Number(d.index)];
      if (row?.state === "fail" && row.file instanceof Blob) igRunZipRows([row]);
    },
  });
  $("ig-select-new").addEventListener("click", () => {
    igSelection.selectNew(igPosts);
    syncIgSelection();
  });
  $("ig-clear-selection").addEventListener("click", () => {
    igSelection.clear();
    syncIgSelection();
  });
  $("ig-skip").addEventListener("click", () => igSetState("skipped", $("ig-skip")));
  $("ig-unskip").addEventListener("click", () => igSetState("new", $("ig-unskip")));
  $("ig-zip-input").addEventListener("change", () => {
    const files = Array.from($("ig-zip-input").files || []);
    $("ig-zip-input").value = "";
    igUploadZips(files);
  });
  $("ig-status-filter").addEventListener("change", () => loadArchivePage(true));
  $("ig-search").addEventListener("input", () => {
    clearTimeout(igSearchTimer);
    igSearchTimer = setTimeout(() => loadArchivePage(true), 300);
  });
  $("ig-more").addEventListener("click", () => loadArchivePage(false));
  $("ig-grid").addEventListener("click", (e) => {
    const card = e.target.closest(".photo-select")?.closest(".photo-card");
    if (!card) return;
    igSelection.toggleAt(igPosts, Number(card.dataset.index), e.shiftKey);
    syncIgSelection();
  });
  return igModal;
}

async function openArchive(id, opener) {
  if (!requireSession()) return;
  const archive = igArchives.find((a) => a.id === id);
  if (!archive) return;
  ensureIgModal();
  resetIgView();
  igArchive = { ...archive };
  $("ig-status-filter").value = "all";
  $("ig-search").value = "";
  for (const fid of ["ig-import-tags", "ig-import-lat", "ig-import-lng"]) $(fid).value = "";
  $("ig-reimport-removed").checked = false;
  $("ig-import-collection").innerHTML = `<option value="">(None)</option>` +
    collections.map((c) => `<option value="${esc(c.id)}">${esc(c.title)}</option>`).join("");
  renderIgView();
  igModal.open(opener);
  await loadArchivePage(true);
  await igResumePendingZips(id);
}

// Zips uploaded before a session expiry: re-send only `complete`, then index as after an upload.
async function igResumePendingZips(id) {
  const pending = igPendingZips.forArchive(id);
  if (!pending.length || igArchive?.id !== id) return;
  const rows = pending.map((p) => ({ file: { name: p.name, size: p.size }, state: "queued", zipId: p.zipId }));
  igZipRows.push(...rows);
  renderZipRows();
  await igRunZipRows(rows);
}

function cleanCounts(c) {
  if (!c || typeof c !== "object") return null;
  return Object.fromEntries(IG_COUNT_KEYS.map((k) => [k, Number.isInteger(c[k]) && c[k] >= 0 ? c[k] : 0]));
}

async function loadArchivePage(reset) {
  if (!igArchive) return;
  const seq = ++igLoadSeq;
  const gen = igGen;
  const qs = new URLSearchParams({
    status: $("ig-status-filter").value || "all",
    q: $("ig-search").value.trim().slice(0, 100),
    offset: String(reset ? 0 : igNextOffset),
    limit: String(PAGE_SIZE),
  });
  try {
    const r = await fetchAuthed(igPath(`?${qs}`));
    if (seq !== igLoadSeq || gen !== igGen) return;
    const info = cleanArchive(r?.archive);
    if (info) Object.assign(igArchive, info);
    igCounts = cleanCounts(r?.archive?.counts);
    const page = (Array.isArray(r?.posts) ? r.posts : [])
      .map(cleanPost)
      .filter(Boolean)
      .map((p) => ({ ...p, id: p.mediaId, ready: true }));
    igPosts = reset ? page : igPosts.concat(page);
    const offset = Number.isInteger(r?.offset) ? r.offset : 0;
    igNextOffset = offset + PAGE_SIZE;
    igTotal = Number.isInteger(r?.total) ? r.total : igPosts.length;
    igIndexed = true;
  } catch (err) {
    if (seq !== igLoadSeq || gen !== igGen) return;
    if (isUnauthorized(err)) {
      expireSession();
      return;
    }
    if (err?.status === 409) {
      igIndexed = false;
      igPosts = [];
      igCounts = null;
    } else {
      showBanner($("ig-banner"), `Failed to load posts: ${apiError(err)}`);
    }
  }
  renderIgView();
}

const igNoteThumb = (note) => `<div class="ig-thumb"><p class="photo-status">${esc(note)}</p></div>`;

function igThumbHtml(p) {
  if (!p.available) return `<p class="photo-status">Not in uploaded zips</p>`;
  const cached = igPreviews.get(p.mediaId);
  if (!cached) return `<div class="ig-thumb" data-media="${esc(p.mediaId)}" data-pending="1"><p class="photo-status">Loading preview…</p></div>`;
  return cached.src
    ? `<div class="ig-thumb"><img src="${esc(cached.src)}" alt="${esc(p.caption || "Instagram post")}" /></div>`
    : igNoteThumb(cached.note);
}

function igCardHtml(p, i) {
  const sel = igSelection.has(p.id);
  const state = p.state === "new" && !p.available ? "unavailable" : p.state;
  const label = state === "unavailable" ? "Not in zips" : IG_STATE_LABELS[p.state];
  const where = p.latitude !== null
    ? (cachedCity(p.latitude, p.longitude) || `${p.latitude.toFixed(4)}, ${p.longitude.toFixed(4)}`)
    : "no location";
  const edit = p.photoId
    ? `<div class="photo-actions"><button type="button" class="ghost sm" data-action="ig-edit-photo" data-id="${esc(p.photoId)}">Edit</button></div>`
    : "";
  return `<div class="photo-card${sel ? " selected" : ""}" data-id="${esc(p.mediaId)}" data-index="${i}">
      <button type="button" class="photo-select" title="Select (shift-click for a range)" aria-pressed="${sel}">✓</button>
      ${igThumbHtml(p)}
      <div class="photo-info">
        <span class="ig-state" data-state="${state}">${label}</span>
        <p class="photo-desc">${esc(p.caption || "No caption")}</p>
        <p class="ig-muted">${esc(p.takenAt ? p.takenAt.replace("T", " ") : "no date")} · ${esc(where)}</p>
      </div>
      ${edit}
    </div>`;
}

function renderZipRows() {
  $("ig-zip-list").innerHTML = igZipRows
    .map((r, i) => {
      const name = esc(r.file.name);
      if (r.state === "queued") return `<p class="upload-pending">${name}: waiting</p>`;
      if (r.state === "pending") return `<p class="upload-pending">Uploading ${name}…</p>`;
      if (r.state === "ok") return `<p class="upload-ok">✓ ${name} added</p>`;
      if (r.state === "duplicate") return `<p class="upload-ok">✓ ${name} already added</p>`;
      const retry = r.file instanceof Blob
        ? ` <button type="button" class="ghost sm" data-action="ig-retry-zip" data-index="${i}">Retry</button>`
        : "";
      return `<p class="upload-fail">✗ ${name}: ${esc(r.message)}${retry}</p>`;
    })
    .join("");
}

function igWarningText() {
  const lines = igIndexFailure ? [igIndexFailure.replace(/\.$/, "")] : [];
  if (igArchive.unresolved) {
    lines.push(`${igArchive.unresolved} posts reference media not in the uploaded zips; add the missing part and re-index`);
  }
  for (const w of igArchive.warnings ?? []) if (!lines.includes(w)) lines.push(w);
  return lines.join(". ");
}

function renderIgView() {
  if (!igArchive) return;
  const a = igArchive;
  $("ig-archive-title").textContent = a.name;
  $("ig-zip-count").textContent = `${plural(a.zipCount, "zip")} recorded · ${a.indexedAt ? `indexed ${fmtEpoch(a.indexedAt)}` : "not indexed"}`;
  renderZipRows();
  const warning = igWarningText();
  $("ig-warnings").textContent = warning;
  $("ig-warnings").hidden = !warning;
  $("ig-browse").hidden = !igIndexed;
  $("ig-empty").hidden = igIndexed;
  if (!igIndexed) {
    $("ig-grid").innerHTML = "";
    return;
  }
  const c = igCounts;
  $("ig-total").textContent = `${plural(igTotal, "post")}` +
    (c ? ` · new ${c.new} · imported ${c.imported} · skipped ${c.skipped} · removed ${c.removed} · not in zips ${c.unavailable}` : "");
  $("ig-grid").innerHTML = igPosts.length ? igPosts.map(igCardHtml).join("") : mutedNote("No posts match.");
  $("ig-more").hidden = igNextOffset >= igTotal;
  syncIgSelection();
  observePreviews();
}

function syncIgSelection() {
  for (const card of $("ig-grid").querySelectorAll?.(".photo-card") ?? []) {
    const sel = igSelection.has(card.dataset.id);
    card.classList.toggle("selected", sel);
    card.querySelector(".photo-select")?.setAttribute("aria-pressed", String(sel));
  }
  $("ig-selected-count").textContent = igSelection.countText(igPosts);
}

// Previews load for visible cards only, at most IG_MAX_PREVIEWS requests in flight.
function observePreviews() {
  igObserver?.disconnect();
  igObserver = null;
  const slots = [...($("ig-grid").querySelectorAll?.(".ig-thumb[data-pending]") ?? [])];
  if (!slots.length) return;
  if (typeof IntersectionObserver === "undefined") {
    for (const s of slots) queuePreview(s.dataset.media);
    return;
  }
  igObserver = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        igObserver.unobserve(e.target);
        queuePreview(e.target.dataset.media);
      }
    },
    { root: $("ig-archive-modal").querySelector(".modal-card"), rootMargin: "300px" },
  );
  for (const s of slots) igObserver.observe(s);
}

function queuePreview(mediaId) {
  if (igPreviews.has(mediaId) || igPreviewQueue.includes(mediaId) || igPreviewsLoading.has(`${igGen}:${mediaId}`)) return;
  igPreviewQueue.push(mediaId);
  pumpPreviews();
}

function pumpPreviews() {
  while (igArchive && igPreviewsLoading.size < IG_MAX_PREVIEWS && igPreviewQueue.length) {
    const mediaId = igPreviewQueue.shift();
    const key = `${igGen}:${mediaId}`;
    igPreviewsLoading.add(key);
    fetchAuthed(igPath(`/media/${encodeURIComponent(mediaId)}`))
      .then((r) => {
        const src = previewSrc(r);
        return src ? { src, final: true } : { note: "Not a supported image", final: true };
      })
      .catch((err) => {
        if (isUnauthorized(err)) expireSession();
        return previewFailure(err);
      })
      .then(({ final, ...value }) => {
        igPreviewsLoading.delete(key);
        if (key === `${igGen}:${mediaId}`) {
          // A transient failure is not cached: the card asks again on its next render.
          if (final) rememberPreview(igPreviews, mediaId, value, IG_PREVIEW_CACHE);
          const slot = $("ig-grid").querySelector?.(`.ig-thumb[data-media="${mediaId}"]`);
          const post = igPosts.find((p) => p.mediaId === mediaId);
          if (slot && post) slot.outerHTML = final ? igThumbHtml(post) : igNoteThumb(value.note);
        }
        pumpPreviews();
      });
  }
}

async function igUploadZips(files) {
  if (!igArchive || !requireSession()) return;
  if (igModal.busy) {
    showBanner($("ig-banner"), "Another job is still running; pick the zips again when it finishes.");
    return;
  }
  const { ok, errors } = validateZipFiles(files);
  for (const e of errors) igZipRows.push({ file: { name: e.name }, state: "fail", message: e.message });
  const rows = ok.map((file) => ({ file, state: "queued", zipId: null }));
  igZipRows.push(...rows);
  renderZipRows();
  if (rows.length) await igRunZipRows(rows);
}

// Uploads rows one at a time, then indexes once if any zip was newly recorded.
async function igRunZipRows(rows) {
  if (igModal.busy) return;
  const gen = igGen;
  igModal.setBusy(true);
  $("ig-zip-input").disabled = true;
  let added = 0;
  let expired = false;
  for (const row of rows) {
    const r = await igUploadZip(row);
    if (r === "expired") {
      expired = true;
      break;
    }
    if (r === "added") added += 1;
  }
  igModal.setBusy(false);
  $("ig-zip-input").disabled = false;
  if (expired) {
    expireSession();
    return;
  }
  if (gen !== igGen) return;
  if (added) await igReindex($("ig-reindex"));
  else await refreshIgArchive();
}

async function igUploadZip(row) {
  row.state = "pending";
  renderZipRows();
  const meta = { name: row.file.name, size: row.file.size };
  // Fixed at the start: a session expiry closes the view (igArchive null) while the upload runs on.
  const archiveId = igArchive.id;
  const base = `/api/admin/archives/${archiveId}`;
  try {
    // A row whose bytes already reached storage only retries `complete` (no second multi-GB upload).
    if (!row.zipId) {
      const r = await fetchAuthed(`${base}/zips`, jsonRequest("POST", meta));
      if (r?.duplicate === true) {
        row.state = "duplicate"; // already recorded: the server gave no upload target
        return "duplicate";
      }
      const target = cleanUploadTarget(r);
      if (!target) throw new Error("invalid upload target from server");
      const res = await fetch(target.url, { method: "POST", body: uploadForm(target.fields, row.file) });
      if (!res.ok) throw new Error(`Upload failed: ${res.status} ${res.statusText}`);
      row.zipId = target.zipId;
      igPendingZips.add({ archiveId, zipId: row.zipId, ...meta });
    }
    const done = await fetchAuthed(`${base}/zips/${row.zipId}/complete`, jsonRequest("POST", meta));
    igPendingZips.remove(row.zipId);
    row.state = done?.duplicate === true ? "duplicate" : "ok";
    return row.state === "ok" ? "added" : "duplicate";
  } catch (err) {
    row.state = "fail";
    row.message = apiError(err);
    if (row.zipId && zipNeedsReupload(err)) {
      igPendingZips.remove(row.zipId);
      row.zipId = null;
    }
    return isUnauthorized(err) ? "expired" : "fail";
  } finally {
    renderZipRows();
  }
}

// Reloads the archive list and the open archive's page.
async function refreshIgArchive() {
  await loadArchives();
  const fresh = igArchive && igArchives.find((a) => a.id === igArchive.id);
  if (fresh) Object.assign(igArchive, fresh);
  await loadArchivePage(true);
}

async function igReindex(control) {
  if (!igArchive || igModal.busy) return;
  clearBanner($("ig-banner"));
  let message = "";
  const r = await runBusy(
    control,
    "Indexing…",
    async () => {
      const out = await fetchAuthed(igPath("/index"), jsonRequest("POST", {}));
      igIndexFailure = "";
      const posts = Number.isInteger(out?.postCount) ? out.postCount : 0;
      message = `Indexed ${plural(posts, "post")}.`;
    },
    (b) => igModal.setBusy(b),
  );
  if (!r.ok) {
    if (isUnauthorized(r.error)) {
      expireSession();
      return;
    }
    if (r.error?.status === 503 && r.error.body?.written === false) {
      igIndexFailure = indexFailureText(r.error.body);
      message = igIndexFailure;
    } else {
      message = `Index failed: ${apiError(r.error)}`;
    }
  }
  if (message) showBanner($("ig-banner"), message);
  await refreshIgArchive();
}

async function igImport(control) {
  if (!igArchive || igModal.busy) return;
  clearBanner($("ig-banner"));
  const ids = igSelection.ids();
  if (!ids.length) {
    showBanner($("ig-banner"), "Select posts to import first.");
    return;
  }
  const hidden = igSelection.hiddenCount(igPosts);
  const latEl = $("ig-import-lat");
  const lngEl = $("ig-import-lng");
  const coords = latEl.validity?.badInput || lngEl.validity?.badInput
    ? { ok: false, message: "Latitude and longitude must be numbers." }
    : parseCoordinatePair(latEl.value, lngEl.value);
  if (!coords.ok) {
    showBanner($("ig-banner"), coords.message);
    return;
  }
  const base = { tags: parseTagInput($("ig-import-tags").value), force: $("ig-reimport-removed").checked };
  if ($("ig-import-collection").value) base.collectionId = $("ig-import-collection").value;
  if (coords.value) [base.latitude, base.longitude] = coords.value;
  const results = [];
  const r = await runBusy(
    control,
    "Importing…",
    () => runImport(ids, (pending) => fetchAuthed(igPath("/import"), jsonRequest("POST", { ...base, mediaIds: pending })), { results }),
    (b) => igModal.setBusy(b),
  );
  if (!r.ok && isUnauthorized(r.error)) {
    expireSession();
    return;
  }
  const summary = summarizeResults(results).text;
  showBanner($("ig-banner"), hiddenPrefix(hidden) + (r.ok ? summary : `Import stopped: ${apiError(r.error)}. ${results.length ? summary : ""}`));
  igSelection.drop(importDoneIds(results));
  await loadAdminDashboard();
  await loadArchivePage(true);
}

async function igSetState(state, control) {
  if (!igArchive || igModal.busy) return;
  clearBanner($("ig-banner"));
  const ids = igSelection.ids();
  if (!ids.length) {
    showBanner($("ig-banner"), "Select posts first.");
    return;
  }
  const hidden = igSelection.hiddenCount(igPosts);
  const updated = [];
  const refused = [];
  const r = await runBusy(
    control,
    "Saving…",
    async () => {
      for (const chunk of chunkIds(ids, 10)) {
        const out = await fetchAuthed(igPath("/state"), jsonRequest("POST", { mediaIds: chunk, state }));
        updated.push(...(Array.isArray(out?.updated) ? out.updated : []).filter((id) => chunk.includes(id)));
        refused.push(...(Array.isArray(out?.refused) ? out.refused : []).filter((x) => chunk.includes(x?.mediaId)));
      }
    },
    (b) => igModal.setBusy(b),
  );
  if (!r.ok && isUnauthorized(r.error)) {
    expireSession();
    return;
  }
  const summary = summarizeState({ updated, refused });
  showBanner($("ig-banner"), hiddenPrefix(hidden) + (r.ok ? summary : `Update stopped: ${apiError(r.error)}. ${summary}`));
  igSelection.drop(updated);
  await loadArchivePage(true);
}

async function igDeleteArchive(control) {
  if (!igArchive || igModal.busy) return;
  const a = igArchive;
  const c = igCounts;
  const note = c
    ? `${plural(c.new + c.unavailable + c.skipped + c.removed, "post")} of this archive are not in the gallery.`
    : "This archive is not indexed.";
  const typed = prompt(`${note} Imported photos stay in the gallery.\nType the archive name "${a.name}" to delete the archive and its zips.`);
  if (typed === null) return;
  if (typed !== a.name) {
    showBanner($("ig-banner"), "The name did not match; nothing was deleted.");
    return;
  }
  const r = await runBusy(
    control,
    "Deleting…",
    () => fetchAuthed(igPath(), jsonRequest("DELETE", { confirm: typed })),
    (b) => igModal.setBusy(b),
  );
  if (r.ok) {
    igModal.close();
    await loadArchives();
  } else if (isUnauthorized(r.error)) expireSession();
  else showBanner($("ig-banner"), `Failed to delete archive: ${apiError(r.error)}`);
}

// Opens the gallery photo editor for an imported post; loads the photo list first when it is not in it yet.
async function igEditPhoto(id, control) {
  if (!photos.some((p) => p.id === id)) await loadAdminDashboard();
  if (!isLoggedIn()) return;
  if (!photos.some((p) => p.id === id)) {
    showBanner($("ig-banner"), "That photo is not in the gallery list yet; try again in a moment.");
    return;
  }
  openMetaModal(id, control);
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
  "preview-photo": (d, c) => openPhotoPreview(d.id, c),
  "edit-photo": (d, c) => openMetaModal(d.id, c),
  "replace-photo": (d, c) => openReplaceModal(d.id, c),
  "delete-photo": (d) => deletePhoto(d.id),
});
$("replace-file-input").addEventListener("change", onReplaceFileChange);
$("photos-grid").addEventListener("click", (e) => {
  if (tagBar.hasArmed?.()) return;
  const img = e.target.closest?.(".photo-card img");
  if (!img) return;
  const card = e.target.closest?.(".photo-card");
  if (card?.dataset?.id) openPhotoPreview(card.dataset.id, img);
});
$("photos-grid").addEventListener("dblclick", (e) => {
  if (tagBar.hasArmed?.()) return;
  if (e.target.closest?.(".tile-tag-del, .photo-select, .photo-stamp, [data-action]")) return;
  const info = e.target.closest?.(".photo-info");
  if (!info) return;
  const card = info.closest?.(".photo-card") || e.target.closest?.(".photo-card");
  if (card?.dataset?.id) openMetaModal(card.dataset.id, info);
});
$("meta-preview")?.addEventListener("click", () => {
  if (editingPhoto) openPhotoPreview(editingPhoto.id, $("meta-preview"));
});
$("meta-edit-look")?.addEventListener("click", () => {
  if (!editingPhoto || !photoEditor || !requireSession()) return;
  const target = editingPhoto;
  photoEditor.openPhoto(target, {
    opener: $("meta-edit-look"),
    fetchOriginal: (id) => fetchAuthed(`/api/admin/photos/${encodeURIComponent(id)}/original`),
    saveEdits: (id, edits) =>
      fetchAuthed(`/api/admin/photos/${encodeURIComponent(id)}/edits`, jsonRequest("PUT", { edits })),
    onSaved: async (updated) => {
      if (updated) {
        const idx = photos.findIndex((p) => p.id === updated.id);
        if (idx >= 0) photos[idx] = { ...photos[idx], ...updated };
        if (editingPhoto && editingPhoto.id === updated.id) {
          editingPhoto = { ...editingPhoto, ...updated };
          const thumbImg = $("meta-thumb");
          if (thumbImg && (updated.thumb || updated.url)) {
            thumbImg.src = updated.thumb || updated.url;
          }
        }
      }
      await loadAdminDashboard();
    },
  });
});
$("meta-thumb")?.addEventListener("click", () => {
  if (editingPhoto) openPhotoPreview(editingPhoto.id, $("meta-thumb"));
});
photoPreviewEl?.addEventListener("click", (e) => {
  if (e.target === photoPreviewEl || e.target.classList?.contains("photo-preview-shell")) {
    photoPreviewModal.close();
  }
});
delegate("collections-list", {
  "edit-collection": (d, c) => openCollectionModal(c, d.id),
  "delete-collection": (d) => deleteCollection(d.id),
});
$("admin-tablist")?.addEventListener("click", (e) => {
  const tab = e.target.closest?.("[data-tab]");
  if (tab?.dataset?.tab) selectTab(tab.dataset.tab);
});
$("admin-tablist")?.addEventListener("keydown", (e) => {
  const tab = e.target.closest?.("[data-tab]");
  if (!tab) return;
  const idx = TAB_ORDER.indexOf(tab.dataset.tab);
  if (idx < 0) return;
  let next = -1;
  if (e.key === "ArrowRight") next = (idx + 1) % TAB_ORDER.length;
  else if (e.key === "ArrowLeft") next = (idx - 1 + TAB_ORDER.length) % TAB_ORDER.length;
  else if (e.key === "Home") next = 0;
  else if (e.key === "End") next = TAB_ORDER.length - 1;
  if (next < 0) return;
  e.preventDefault();
  const nextKey = TAB_ORDER[next];
  selectTab(nextKey);
  $(TAB_BUTTONS[nextKey])?.focus?.();
});
$("admin-tabs-toggle")?.addEventListener("click", () => {
  if (!isLoggedIn()) return;
  tabsCollapsed = !tabsCollapsed;
  applyActiveTab();
});
delegate("photos-filter-bar", {
  "clear-tag-filter": () => {
    activeTagFilter = "";
    renderPhotos();
    tagBar.refresh?.();
  },
});
delegate("dashboard-error", {
  "retry-dashboard": () => loadAdminDashboard(),
});
$("meta-ai-tags-section").addEventListener("click", onAiTagsClick);
$("meta-enhance").addEventListener("click", enhanceTags);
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
$("gphotos-upload")?.addEventListener("click", googlePhotosUpload);
$("gphotos-replace")?.addEventListener("click", googlePhotosReplace);
$("upload-file-input").addEventListener("change", () => {
  const input = $("upload-file-input");
  const files = Array.from(input.files || []);
  input.value = "";
  uploadFiles(files);
});
$("btn-new-collection").addEventListener("click", () => openCollectionModal($("btn-new-collection")));
delegate("ig-section", {
  "ig-new-archive": () => newArchive(),
  "ig-open": (d, c) => openArchive(d.id, c),
});

onTagEntry("meta-tag-input", commitTagInput, () => popLastTag(editingTags, renderChips));
$("meta-form").addEventListener("submit", saveMeta);
$("meta-form").addEventListener("keydown", onMetaFormShortcut, true);
$("meta-lat").addEventListener("input", updateMetaLocationPlace);
$("meta-lng").addEventListener("input", updateMetaLocationPlace);
$("meta-location-picker")?.addEventListener("click", updateMetaLocationPlace);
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

// Init promise: handleAuthRedirect, then loadAdminDashboard; alongside, the From Google Photos setup.
export const ready = Promise.all([handleAuthRedirect().then(loadAdminDashboard), setupGooglePhotos()]).then(() => undefined);
