// ordinary.click client-side app.
//
// Tag-based model:
//   - Photos carry any number of overlapping tags. A photo's effective tags
//     are its stored set plus any #hashtags in its description (the server
//     merges the two into `photo.tags`; `photo.categories` is the stored,
//     editable set — the wire/DB field name is legacy).
//   - Photos may belong to one first-class collection (a curated, titled set).
//   - Content-hash ids give free dedup: re-uploading a photo merges its new
//     tags/collection into the existing record.
//
// Routes (hash-based):
//   #/                      cover / home
//   #/stream                every photo, filterable (#/recent, #/latest = legacy aliases)
//   #/index                 collections and tags (#/collections, #/tags, #/categories open it at a section)
//   #/t/<tag>               one tag             (#/c/<tag> = legacy alias)
//   #/collection/<id>       one collection
//   #/map                   geo-tagged photos
//   #/near/<lat>,<lng>,<km>  photos within a radius of a point
//   #/when/<YYYY-MM-DD>,<day|week|month>  photos taken around a date
//
import { Flags } from "./flags.js";
import { events, themes, layouts } from "./plugins.js";
import { Favorites } from "./favorites.js";
import { sortPhotos, filterPhotosByTimeframe, groupPhotosByDate, getPhotosInVisualOrder, formatCaptureDate, parseTakenAt } from "./sorter.js";
import { tokenizeQuery, searchPhotos, highlightMatches } from "./search.js";
import { initSpatialScene } from "./spatial.js";
import { TIME_UNITS, parseWhenRoute, whenHref, windowAround, photosInWindow, timeForks, formatDay } from "./time-forks.js";
import {
  HOME_PAGE_SIZE,
  filterHomePhotos,
  formatHomeSummary,
  buildHomeControlsHtml,
  buildHomeStreamHtml,
  wireHomeGridKeyboard,
} from "./home.js";
import { foldTag } from "./route-data.js";
import { esc } from "./route-panel.js";
import { routeClaims, hashAction } from "./route-router.js";
import { mountRoute } from "./route-view.js";
import { cachedCity, resolveCity } from "./geo-place.js";

const app = document.getElementById("app");

// esc() and foldTag() are imported above (one definition each).
// Effective tags of a photo: server-merged stored set + description hashtags.
const photoTags = (p) => p.tags || p.categories || [];
// foldTag (imported): comparison key for tag names, mirrors server _fold().

// "#cars" in a description becomes a link to the cars tag. Mirrors the server
// regex. Escape first — the lookbehind also skips esc()'s "&#39;" entities.
const TAG_RE = /(?<![&\p{L}\p{N}_])#([\p{L}\p{N}](?:[\p{L}\p{N}_.-]*[\p{L}\p{N}])?)/gu;
const descHtml = (s) =>
  esc(s).replace(TAG_RE, (m, t) => `<a class="tag-link" href="#/t/${encodeURIComponent(t)}">${m}</a>`);

// ---------------------------------------------------------------------------
// Theme toggle & multi-theme presets
// ---------------------------------------------------------------------------
function currentTheme() {
  const set = document.documentElement.dataset.theme;
  if (set && themes.has(set)) return set;
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function themeLabel() {
  return `Theme: ${themes.get(currentTheme())?.name || currentTheme()}`;
}

function applyThemeButton() {
  const label = themeLabel();
  const menuLabel = document.getElementById("menu-theme-label");
  if (menuLabel) menuLabel.textContent = label;
  const themeBtn = document.getElementById("menu-theme-btn");
  if (themeBtn) {
    themeBtn.title = label;
    themeBtn.setAttribute("aria-label", label);
  }
}

function populateThemeModal() {
  const grid = document.getElementById("theme-grid");
  if (!grid) return;
  const curr = currentTheme();
  grid.innerHTML = themes.getAll().map((t) => `
    <button type="button" class="theme-card-btn${t.id === curr ? " active" : ""}" data-theme-id="${esc(t.id)}" aria-pressed="${t.id === curr}">
      <span class="theme-swatch" style="background: ${esc(t.previewColor)};"></span>
      <span class="theme-card-text"><strong>${esc(t.name)}</strong><span>${esc(t.description || "")}</span></span>
    </button>
  `).join("");

  grid.querySelectorAll(".theme-card-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      themes.apply(btn.dataset.themeId);
      applyThemeButton();
      populateThemeModal();
    });
  });
}

function openThemeModal() {
  const modal = document.getElementById("theme-modal");
  if (!modal) return;
  populateThemeModal();
  modal.hidden = false;
  document.getElementById("theme-modal-close")?.focus();
}

function closeThemeModal() {
  const modal = document.getElementById("theme-modal");
  if (modal) modal.hidden = true;
  (document.getElementById("route-menu-btn") || document.getElementById("header-menu-btn"))?.focus();
}

function wireThemeModal() {
  const modal = document.getElementById("theme-modal");
  const closeBtn = document.getElementById("theme-modal-close");
  if (!modal) return;

  closeBtn?.addEventListener("click", closeThemeModal);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) closeThemeModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modal.hidden) {
      closeThemeModal();
    }
  });
}

function toggleTheme() {
  if (Flags.isEnabled("customThemes")) {
    openThemeModal();
  } else {
    const next = currentTheme() === "dark" ? "light" : "dark";
    themes.apply(next);
    applyThemeButton();
  }
}

function wireHeaderMenu() {
  const menuBtn = document.getElementById("header-menu-btn");
  const dropdown = document.getElementById("header-menu-dropdown");
  const themeBtn = document.getElementById("menu-theme-btn");
  const helpBtn = document.getElementById("menu-help-btn");

  if (!menuBtn || !dropdown) return;

  function toggleMenu(force) {
    const isHidden = typeof force === "boolean" ? !force : !dropdown.hidden;
    dropdown.hidden = isHidden;
    menuBtn.setAttribute("aria-expanded", String(!isHidden));
  }

  menuBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleMenu();
  });

  themeBtn?.addEventListener("click", () => {
    toggleMenu(false);
    toggleTheme();
  });

  helpBtn?.addEventListener("click", () => {
    toggleMenu(false);
    openHelpModal(menuBtn);
  });

  // Close when keyboard focus leaves the menu
  menuBtn.parentElement.addEventListener("focusout", (e) => {
    if (!dropdown.hidden && e.relatedTarget && !menuBtn.parentElement.contains(e.relatedTarget)) toggleMenu(false);
  });

  // Close on outside click
  document.addEventListener("click", (e) => {
    if (!dropdown.hidden && !dropdown.contains(e.target) && e.target !== menuBtn && !menuBtn.contains(e.target)) {
      toggleMenu(false);
    }
  });

  // Close on Escape
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !dropdown.hidden) {
      toggleMenu(false);
      menuBtn.focus();
    }
  });
}

// ---------------------------------------------------------------------------
// Fetch helpers
// ---------------------------------------------------------------------------
async function fetchJSON(path, opts = {}) {
  const headers = { accept: "application/json", ...(opts.headers || {}) };
  const res = await fetch(path, { ...opts, headers });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.status === 204 ? null : res.json();
}
// Catalog cache (tags + collections + totals) — powers home + selects.
let catalogPromise = null;
function getCatalog(force = false) {
  if (force) catalogPromise = null;
  if (!catalogPromise) {
    catalogPromise = fetchJSON("/api/catalog").catch((err) => { catalogPromise = null; throw err; });
  }
  return catalogPromise;
}

// Photos cache (all photos with metadata) — powers timeline, latest, and search.
let photosPromise = null;
function getPhotos(force = false) {
  if (force) photosPromise = null;
  if (!photosPromise) {
    photosPromise = fetchJSON("/api/photos")
      .then((data) => data.photos || [])
      .catch(async (err) => {
        // Fallback: if /api/photos is unavailable, construct photo list from tags
        try {
          const cat = await getCatalog();
          const all = [];
          for (const t of (cat.tags || [])) {
            try {
              const res = await fetchJSON(`/api/tags/${encodeURIComponent(t.name)}`);
              all.push(...(res.images || []));
            } catch {}
          }
          return Array.from(new Map(all.map((p) => [p.id, p])).values());
        } catch {
          photosPromise = null;
          throw err;
        }
      });
  }
  return photosPromise;
}

// ---------------------------------------------------------------------------
// Lightbox
// ---------------------------------------------------------------------------
const lightbox = document.getElementById("lightbox");
const lightboxImg = lightbox.querySelector("img");
const lightboxMeta = document.getElementById("lightbox-meta");
const lightboxBackdrop = lightbox.querySelector(".lightbox-backdrop");
const lightboxFavBtn = lightbox.querySelector(".lightbox-fav");
let lightboxItems = [];
let lightboxIndex = 0;
let lightboxOpener = null;

function toggleLightboxFavorite() {
  if (!lightboxItems.length) return;
  const item = lightboxItems[lightboxIndex];
  const isNowFav = Favorites.toggle(item);
  if (lightboxFavBtn) {
    lightboxFavBtn.textContent = isNowFav ? "♥" : "♡";
    lightboxFavBtn.classList.toggle("active", isNowFav);
    lightboxFavBtn.title = isNowFav ? "Remove from favorites (F)" : "Add to favorites (F)";
    lightboxFavBtn.setAttribute("aria-pressed", String(isNowFav));
  }
  // Sync with tile in visible grid if present
  const tileFav = document.querySelector(`.photo-fav[data-id="${item.id}"]`);
  if (tileFav) {
    tileFav.textContent = isNowFav ? "♥" : "♡";
    tileFav.classList.toggle("active", isNowFav);
    tileFav.title = isNowFav ? "Remove from favorites" : "Add to favorites";
    tileFav.setAttribute("aria-pressed", String(isNowFav));
  }
}

function openLightbox(items, index, openerEl = null) {
  lightboxOpener = openerEl || (document.activeElement && document.activeElement !== document.body ? document.activeElement : null);
  lightboxItems = items;
  lightboxIndex = index;
  showLightbox();
  lightbox.hidden = false;
  document.body.style.overflow = "hidden";
}

function closeLightbox({ restoreFocus = true } = {}) {
  const activeId = lightboxItems[lightboxIndex]?.id || null;
  const opener = lightboxOpener;
  lightboxOpener = null;
  lightbox.hidden = true;
  lightboxImg.src = "";
  lightboxMeta.innerHTML = "";
  if (lightboxBackdrop) {
    lightboxBackdrop.classList.remove("active");
    lightboxBackdrop.style.backgroundImage = "";
  }
  document.body.style.overflow = "";
  if (restoreFocus) {
    const activeTile = activeId
      ? Array.from(document.querySelectorAll("#home-stream .photo-item[data-id]")).find((el) => el.dataset.id === activeId)
      : null;
    if (activeTile) {
      activeTile.focus?.();
    } else if (opener && opener.isConnected !== false) {
      opener.focus?.();
    }
  }
}

function showLightbox() {
  if (!lightboxItems.length) return;
  lightboxIndex = (lightboxIndex + lightboxItems.length) % lightboxItems.length;
  const item = lightboxItems[lightboxIndex];
  lightboxImg.src = item.url;
  lightboxImg.alt = item.filename || "";

  // Blurred Backdrop
  if (Flags.isEnabled("blurredLightbox") && lightboxBackdrop) {
    lightboxBackdrop.style.backgroundImage = `url("${item.url}")`;
    lightboxBackdrop.classList.add("active");
  } else if (lightboxBackdrop) {
    lightboxBackdrop.classList.remove("active");
    lightboxBackdrop.style.backgroundImage = "";
  }

  // Favorite status
  if (Flags.isEnabled("favorites") && lightboxFavBtn) {
    const isFav = Favorites.has(item.id);
    lightboxFavBtn.textContent = isFav ? "♥" : "♡";
    lightboxFavBtn.classList.toggle("active", isFav);
    lightboxFavBtn.title = isFav ? "Remove from favorites (F)" : "Add to favorites (F)";
    lightboxFavBtn.setAttribute("aria-pressed", String(isFav));
    lightboxFavBtn.hidden = false;
  } else if (lightboxFavBtn) {
    lightboxFavBtn.hidden = true;
  }

  // Warm the neighbors so arrows/swipes feel instant.
  [lightboxIndex + 1, lightboxIndex - 1].forEach((i) => {
    const n = lightboxItems[(i + lightboxItems.length) % lightboxItems.length];
    if (n?.url) new Image().src = n.url;
  });

  let html = "";
  const dateStr = formatCaptureDate(item.takenAt); // capture time, never the upload time
  const dimStr = item.width && item.height ? `${item.width}×${item.height}` : "";
  if (dateStr || dimStr) {
    html += `<div class="lb-header">` +
      (dateStr ? `<span>${esc(dateStr)}</span>` : "<span></span>") +
      (dimStr ? `<span>${dimStr}</span>` : "") +
      `</div>`;
  }
  if (item.description) html += `<div class="lb-desc">${descHtml(item.description)}</div>`;
  if (photoTags(item).length) {
    html += `<div class="lb-row">` + photoTags(item).map((c) =>
      `<a class="chip" href="#/t/${encodeURIComponent(c)}">${esc(c)}</a>`).join("") + `</div>`;
  }
  if (item.collectionId) {
    html += `<div class="lb-row"><a class="chip" href="#/collection/${encodeURIComponent(item.collectionId)}">collection</a></div>`;
  }
  const hasGeo = item.latitude != null && item.longitude != null;
  const cachedGeo = hasGeo ? cachedCity(item.latitude, item.longitude) : null;
  if (hasGeo) {
    const lat = Number(item.latitude).toFixed(5);
    const lon = Number(item.longitude).toFixed(5);
    const geoLabel = cachedGeo ? esc(cachedGeo) : `${esc(lat)}, ${esc(lon)}`;
    html += `<div class="lb-geo"><span class="lb-geo-name" title="${esc(lat)}, ${esc(lon)}">${geoLabel}</span> — <a href="#/near/${lat},${lon},${NEAR_DEFAULT_KM}">nearby</a> · <a href="https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=15/${lat}/${lon}" target="_blank" rel="noopener">map</a></div>`;
  }
  const hasDate = parseTakenAt(item.takenAt) !== null;
  if (hasDate) html += `<div class="lb-when"></div>`;
  lightboxMeta.innerHTML = html;
  if (hasGeo && !cachedGeo) fillLightboxGeo(item);
  if (hasDate) fillLightboxWhen(item);
}

async function fillLightboxGeo(item) {
  const city = await resolveCity(item.latitude, item.longitude, { priority: true });
  if (!city) return;
  const el = lightboxMeta.querySelector(".lb-geo-name");
  if (!el || lightboxItems[lightboxIndex]?.id !== item.id) return;
  el.textContent = city;
}

// "Around that day / week / month" forks, with counts. The lightbox only holds
// the current view, so counts come from the full photo list, filled in once it loads.
const WHEN_LABELS = { day: "that day", week: "that week", month: "that month" };
async function fillLightboxWhen(item) {
  let photos;
  try { photos = await getPhotos(); } catch { return; }
  const box = lightboxMeta.querySelector(".lb-when");
  // Skip if the lightbox moved to another photo, or the meta was re-rendered, meanwhile.
  if (!box || lightboxItems[lightboxIndex]?.id !== item.id) return;
  const forks = timeForks(photos, item.takenAt.slice(0, 10));
  if (!forks.length) { box.remove(); return; }
  box.innerHTML = `around ${forks.map((f) =>
    `<a href="${esc(whenHref(f.date, f.unit))}">${esc(WHEN_LABELS[f.unit])} (${f.count})</a>`).join(" · ")}`;
}

lightbox.querySelector(".lightbox-close").addEventListener("click", closeLightbox);
lightbox.querySelector(".lightbox-prev").addEventListener("click", (e) => { e.stopPropagation(); lightboxIndex--; showLightbox(); });
lightbox.querySelector(".lightbox-next").addEventListener("click", (e) => { e.stopPropagation(); lightboxIndex++; showLightbox(); });
if (lightboxFavBtn) {
  lightboxFavBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleLightboxFavorite();
  });
}
lightbox.addEventListener("click", (e) => { if (e.target === lightbox || e.target === lightboxImg) closeLightbox(); });

document.addEventListener("keydown", (e) => {
  if (lightbox.hidden) return;
  if (e.key === "Escape") closeLightbox();
  else if (e.key === "ArrowLeft") { lightboxIndex--; showLightbox(); }
  else if (e.key === "ArrowRight") { lightboxIndex++; showLightbox(); }
  else if (e.key === "f" || e.key === "F") { toggleLightboxFavorite(); }
});

// Swipe left/right on touch screens; a plain tap (dx below threshold) still
// falls through to the click handler and closes.
let _swipeX = null;
lightbox.addEventListener("touchstart", (e) => { _swipeX = e.touches[0].clientX; }, { passive: true });
lightbox.addEventListener("touchend", (e) => {
  if (_swipeX == null) return;
  const dx = e.changedTouches[0].clientX - _swipeX;
  _swipeX = null;
  if (Math.abs(dx) < 40) return;
  lightboxIndex += dx < 0 ? 1 : -1;
  showLightbox();
});

// ---------------------------------------------------------------------------
// Rendering shell
// ---------------------------------------------------------------------------
let mapInstance = null;
function render(html) {
  if (mapInstance) { mapInstance.remove(); mapInstance = null; }
  app.innerHTML = html;
}
// Page head in Home's voice: mono kicker, serif title, italic sub.
// `kicker`, `sub` and `extra` are HTML (callers escape); `title` is text.
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
function pageHead({ kicker = "", title, sub = "", extra = "" }) {
  return `
    <div class="page-head">
      ${kicker ? `<div class="kicker">${kicker}</div>` : ""}
      <h2>${esc(title)}</h2>
      ${sub ? `<p>${sub}</p>` : ""}
      ${extra}
    </div>`;
}
const LOADING_HTML = `<section class="loading"><p>Loading…</p></section>`;
const gridClass = (layout) => `photo-grid${layout && layout !== "grid" ? ` photo-grid-${layout}` : ""}`;

function markActiveNav(route) {
  document.querySelectorAll("#site-nav a").forEach((a) => {
    a.classList.toggle("active", a.dataset.route === route);
    if (a.dataset.route === route) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
}

const photoGridHtml = (photos, layout = "grid") =>
  `<div class="${gridClass(layout)}">${photos.map((p, i) => photoTile(p, i)).join("")}</div>`;

function photoTile(photo, i) {
  if (!photo.ready) {
    return `<div class="photo-item pending"><div class="pending-badge">processing…</div></div>`;
  }
  const place = photo.latitude != null && photo.longitude != null ? cachedCity(photo.latitude, photo.longitude) : null;
  const caption = photo.description
    ? descHtml(photo.description)
    : (photo.latitude != null
        ? `<span class="coord" title="${Number(photo.latitude).toFixed(2)}, ${Number(photo.longitude).toFixed(2)}">${place ? esc(place) : `${Number(photo.latitude).toFixed(2)}, ${Number(photo.longitude).toFixed(2)}`}</span>`
        : "");
  const isFav = Flags.isEnabled("favorites") && Favorites.has(photo.id);
  const favBtnHtml = Flags.isEnabled("favorites")
    ? `<button type="button" class="photo-fav ${isFav ? "active" : ""}" data-id="${esc(photo.id)}" data-index="${i}" title="${isFav ? "Remove from favorites (F)" : "Add to favorites (F)"}" aria-label="Favorite" aria-pressed="${isFav}">${isFav ? "♥" : "♡"}</button>`
    : "";

  return `
    <div class="photo-item" tabindex="0" data-index="${i}" data-id="${esc(photo.id)}">
      <div class="photo-frame">
        <img loading="lazy" decoding="async" src="${esc(photo.thumb || photo.url)}" alt="${esc(photo.filename)}"
             data-url="${esc(photo.url)}"
             onerror="if(this.dataset.fb!=='1'){this.dataset.fb='1';this.src=this.dataset.url;}" />
        ${favBtnHtml}
        ${caption ? `<div class="photo-caption">${caption}</div>` : ""}
      </div>
    </div>`;
}

async function mountPhotoGrid(photos) {
  document.querySelectorAll(".photo-item img").forEach((node) => {
    node.addEventListener("click", () => {
      const itemEl = node.closest(".photo-item");
      const id = itemEl?.dataset.id;
      const gridEl = itemEl?.closest(".photo-grid") || document.querySelector(".photo-grid");
      const activePhotos = getPhotosInVisualOrder(gridEl, photos);
      let idx = id ? activePhotos.findIndex((p) => p.id === id) : -1;
      if (idx === -1) {
        idx = parseInt(itemEl?.dataset.index || "0", 10);
      }
      openLightbox(activePhotos, Math.max(0, idx), itemEl);
    });
  });

  document.querySelectorAll(".photo-fav").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = btn.dataset.id;
      const idx = parseInt(btn.dataset.index, 10);
      const photo = (id ? photos.find((p) => p.id === id) : null) || photos[idx];
      if (photo) {
        const nextState = Favorites.toggle(photo);
        btn.textContent = nextState ? "♥" : "♡";
        btn.classList.toggle("active", nextState);
        btn.title = nextState ? "Remove from favorites (F)" : "Add to favorites (F)";
        btn.setAttribute("aria-pressed", String(nextState));
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Gallery Controls (Sorting & Layouts)
// ---------------------------------------------------------------------------
let currentSort = "date-desc";
try {
  const s = localStorage.getItem("oc.sort");
  if (s) currentSort = s;
} catch {}

let currentLayout = layouts.current() || "grid";

function galleryControlsHtml(sortStrategy = currentSort, layoutStrategy = currentLayout) {
  const showSort = Flags.isEnabled("photoSorting");
  const showLayout = Flags.isEnabled("customLayouts");
  if (!showSort && !showLayout) return "";

  const sortPart = showSort ? `
    <div class="control-group">
      <label for="gallery-sort">Sort</label>
      <select id="gallery-sort" class="gallery-sort">
        <option value="date-desc" ${sortStrategy === "date-desc" ? "selected" : ""}>Newest first</option>
        <option value="date-asc" ${sortStrategy === "date-asc" ? "selected" : ""}>Oldest first</option>
        <option value="name-asc" ${sortStrategy === "name-asc" ? "selected" : ""}>Title (A–Z)</option>
        <option value="name-desc" ${sortStrategy === "name-desc" ? "selected" : ""}>Title (Z–A)</option>
        <option value="tags-desc" ${sortStrategy === "tags-desc" ? "selected" : ""}>Most tags</option>
      </select>
    </div>` : "";

  const layoutPart = showLayout ? `
    <div class="control-group layout-control">
      <span class="control-label" id="gallery-layout-label">Layout</span>
      ${[["grid", "Square grid", "▦"], ["masonry", "Masonry", "▤"], ["justified", "Justified rows", "▬"], ["compact", "Compact list", "☰"]]
        .map(([id, name, glyph]) => `<button type="button" class="layout-btn${layoutStrategy === id ? " active" : ""}" data-layout="${id}" title="${name}" aria-label="${name} layout" aria-pressed="${layoutStrategy === id}">${glyph}</button>`).join("")}
    </div>` : "";

  return `<div class="gallery-controls">${sortPart}${layoutPart}</div>`;
}

function wireGalleryControls(container, onSortChange, onLayoutChange) {
  if (!container) return;
  const sortSelect = container.querySelector("#gallery-sort");
  if (sortSelect) {
    sortSelect.addEventListener("change", () => {
      const val = sortSelect.value;
      try { localStorage.setItem("oc.sort", val); } catch {}
      currentSort = val;
      if (typeof onSortChange === "function") onSortChange(val);
    });
  }
  container.querySelectorAll(".layout-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const lay = btn.dataset.layout;
      layouts.set(lay);
      currentLayout = lay;
      container.querySelectorAll(".layout-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.layout === lay);
        b.setAttribute("aria-pressed", String(b.dataset.layout === lay));
      });
      if (typeof onLayoutChange === "function") onLayoutChange(lay);
    });
  });
}

// ---------------------------------------------------------------------------
// Tag drill-down — additive AND filter over an already-loaded photo list.
// Chips show the tags present in the current (filtered) set, so every click
// narrows to a non-empty result; clicking a selected chip widens again.
// `baseTag` (a tag page's own tag) is on every photo and is left out.
// Owns the grid wiring: pages call this INSTEAD of mountPhotoGrid.
// ---------------------------------------------------------------------------
const DRILLDOWN_HTML = `<div id="tag-drilldown" class="chip-row drilldown"></div>`;

async function mountDrilldown(photos, baseTag = null, sortStrategy = null) {
  const box = document.getElementById("tag-drilldown");
  const selected = new Set();

  async function apply(rebuild) {
    // `selected` and data-tag hold fold keys; chips display the first-seen spelling.
    const filtered = photos.filter((p) => [...selected].every((k) => photoTags(p).some((x) => foldTag(x) === k)));
    const sorted = sortStrategy === false
      ? filtered
      : sortPhotos(filtered, sortStrategy || currentSort);

    if (box) {
      const counts = new Map(); // fold key -> { name, n }
      filtered.forEach((p) => photoTags(p).forEach((t) => {
        const k = foldTag(t);
        if (k === foldTag(baseTag)) return;
        const e = counts.get(k) || { name: t, n: 0 };
        e.n += 1;
        counts.set(k, e);
      }));
      const keys = [...counts.keys()].sort((a, b) => counts.get(a).name.toLowerCase().localeCompare(counts.get(b).name.toLowerCase()));
      box.innerHTML = keys.map((k) => {
        const { name, n } = counts.get(k);
        return selected.has(k)
          ? `<button type="button" class="chip on" data-tag="${esc(k)}" title="Remove filter">${esc(name)} ×</button>`
          : `<button type="button" class="chip" data-tag="${esc(k)}" title="Narrow to photos also tagged “${esc(name)}”">${esc(name)} <span class="count">${n}</span></button>`;
      }).join("");
    }
    if (rebuild) {
      const grid = document.querySelector(".photo-grid");
      if (grid) {
        // Fresh node, so mountPhotoGrid's listeners don't stack up on re-filter.
        const next = document.createElement("div");
        next.className = gridClass(currentLayout);
        next.innerHTML = sorted.map((p, i) => photoTile(p, i)).join("");
        grid.replaceWith(next);
      }
    }
    await mountPhotoGrid(sorted);
  }

  box?.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-tag]");
    if (!chip) return;
    if (selected.has(chip.dataset.tag)) selected.delete(chip.dataset.tag);
    else selected.add(chip.dataset.tag);
    apply(true);
  });

  const controls = document.querySelector(".gallery-controls");
  if (controls) {
    wireGalleryControls(
      controls,
      (newSort) => { currentSort = newSort; sortStrategy = newSort; apply(true); },
      (newLayout) => {
        currentLayout = newLayout;
        const grid = document.querySelector(".photo-grid");
        if (grid) grid.className = gridClass(newLayout);
      }
    );
  }

  await apply(false);
}

// ---------------------------------------------------------------------------
// Home (Chronological Photo Stream) & Demoted Spatial Lab Route (#/spatial)
// ---------------------------------------------------------------------------
let spatialCleanup = null;
let homeCleanup = null;
let homeRenderSeq = 0;

function cleanupHome() {
  if (homeCleanup) {
    homeCleanup();
    homeCleanup = null;
  }
}

function isAnyOverlayOpen() {
  const helpModal = document.getElementById("help-modal");
  const themeModal = document.getElementById("theme-modal");
  return (
    (lightbox && !lightbox.hidden) ||
    (helpModal && !helpModal.hidden) ||
    (themeModal && !themeModal.hidden)
  );
}

function setHeaderVar() {
  const header = document.querySelector(".site-header");
  document.documentElement.style.setProperty("--header-h", `${header.offsetHeight}px`);
}

let routeView = null;

function renderRoute(fullHash) {
  let storage;
  try {
    storage = localStorage;
  } catch {
    storage = { getItem: () => null, setItem() {}, removeItem() {} };
  }
  routeView = mountRoute({
    doc: document,
    win: window,
    app,
    body: document.body,
    hash: fullHash,
    getPhotos,
    getCatalog,
    history,
    location,
    clock: { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (t) => clearTimeout(t) },
    raf: { request: (f) => requestAnimationFrame(f), cancel: (id) => cancelAnimationFrame(id) },
    storage,
    events,
    readToken: (n) => getComputedStyle(document.documentElement).getPropertyValue(n),
    loadImage: (url, onload) => {
      const img = new Image();
      img.onload = () => onload(img);
      img.src = url;
      return img;
    },
    themeLabel,
    onTheme: toggleTheme,
    onHelp: openHelpModal,
    isOverlayOpen: isAnyOverlayOpen,
    onLeave: setHeaderVar,
  });
}

async function renderHome(navRoute = "/", added = "") {
  const seq = ++homeRenderSeq;
  markActiveNav(navRoute);
  if (spatialCleanup) {
    spatialCleanup();
    spatialCleanup = null;
  }
  cleanupHome();
  document.body.classList.remove("is-spatial");

  render(pageHead({ title: "Stream" }) + `<section class="loading"><p>Loading photos…</p></section>`);

  let photos;
  let catalog = null;
  try {
    const [loadedPhotos, loadedCatalog] = await Promise.all([
      getPhotos(),
      getCatalog().catch(() => null),
    ]);
    if (seq !== homeRenderSeq) return;
    photos = (loadedPhotos || []).filter((p) => p && p.ready !== false);
    catalog = loadedCatalog;
  } catch (err) {
    if (seq !== homeRenderSeq) return;
    render(`
      <section class="empty" id="home-error">
        <p>Couldn't load photos: ${esc(err.message)}</p>
        <p><button type="button" id="home-retry" class="primary">Retry</button></p>
      </section>
    `);
    document.getElementById("home-retry")?.addEventListener("click", () => {
      photosPromise = null;
      catalogPromise = null;
      renderHome(navRoute, added);
    });
    return;
  }

  if (!photos.length) {
    render(`<section class="empty"><p>Nothing here yet. Visit the <a href="/admin/">Admin Portal</a> to upload your first photos.</p></section>`);
    return;
  }

  let selectedCollection = "";
  let selectedTag = "";
  let selectedAdded = added; // "" | day | week | month, by upload time
  let pageSize = HOME_PAGE_SIZE;
  let sortStrategy = currentSort;
  let layoutStrategy = currentLayout;
  let visiblePhotos = [];

  const controlsHtml = buildHomeControlsHtml({
    totalPhotos: photos.length,
    matchedPhotos: photos.length,
    isFiltered: false,
    catalog,
    selectedCollection,
    selectedTag,
    selectedAdded,
    galleryControlsHtml: galleryControlsHtml(sortStrategy, layoutStrategy),
  });

  render(`${pageHead({ title: "Stream" })}${controlsHtml}<section id="home-stream" class="home-stream" aria-label="Photo stream"></section>`);

  const summaryEl = document.getElementById("home-summary");
  const collectionSelect = document.getElementById("home-filter-collection");
  const tagSelect = document.getElementById("home-filter-tag");
  const addedSelect = document.getElementById("home-filter-added");
  const clearBtn = document.getElementById("home-filter-clear");
  const streamEl = document.getElementById("home-stream");

  function clearFilters() {
    selectedCollection = "";
    selectedTag = "";
    selectedAdded = "";
    if (collectionSelect) collectionSelect.value = "";
    if (tagSelect) tagSelect.value = "";
    if (addedSelect) addedSelect.value = "";
    pageSize = HOME_PAGE_SIZE;
    renderStream();
  }

  async function renderStream() {
    const isFiltered = Boolean(selectedCollection || selectedTag || selectedAdded);
    const pool = selectedAdded ? filterPhotosByTimeframe(photos, selectedAdded) : photos;
    const filtered = filterHomePhotos(pool, { collectionId: selectedCollection, tag: selectedTag });
    // "Added" narrows by upload time, so date sorts follow upload time too.
    const sorted = sortPhotos(filtered, Flags.isEnabled("photoSorting") ? sortStrategy : "date-desc",
      { basis: selectedAdded ? "upload" : "capture" });
    visiblePhotos = sorted.slice(0, pageSize);

    if (summaryEl) {
      summaryEl.textContent = formatHomeSummary({
        totalPhotos: photos.length,
        matchedPhotos: sorted.length,
        isFiltered,
        catalog,
      });
    }
    if (clearBtn) {
      clearBtn.hidden = !isFiltered;
    }

    if (streamEl) {
      streamEl.innerHTML = buildHomeStreamHtml({
        visiblePhotos,
        totalMatched: sorted.length,
        layout: layoutStrategy,
        renderTile: photoTile,
        selectedAdded,
        selectedCollection,
        selectedTag,
      });

      document.getElementById("home-empty-clear")?.addEventListener("click", clearFilters);

      const moreBtn = document.getElementById("home-stream-more");
      moreBtn?.addEventListener("click", () => {
        pageSize += HOME_PAGE_SIZE;
        renderStream();
      });

      await mountPhotoGrid(visiblePhotos);
    }
  }

  collectionSelect?.addEventListener("change", () => {
    selectedCollection = collectionSelect.value;
    pageSize = HOME_PAGE_SIZE;
    renderStream();
  });

  tagSelect?.addEventListener("change", () => {
    selectedTag = tagSelect.value;
    pageSize = HOME_PAGE_SIZE;
    renderStream();
  });

  addedSelect?.addEventListener("change", () => {
    selectedAdded = addedSelect.value;
    pageSize = HOME_PAGE_SIZE;
    renderStream();
  });

  clearBtn?.addEventListener("click", clearFilters);

  const galleryControlsEl = document.querySelector("#home-controls .gallery-controls");
  if (galleryControlsEl) {
    wireGalleryControls(
      galleryControlsEl,
      (newSort) => {
        currentSort = newSort;
        sortStrategy = newSort;
        pageSize = HOME_PAGE_SIZE;
        renderStream();
      },
      (newLayout) => {
        currentLayout = newLayout;
        layoutStrategy = newLayout;
        const grid = streamEl?.querySelector(".photo-grid");
        if (grid) grid.className = gridClass(newLayout);
      }
    );
  }

  homeCleanup = wireHomeGridKeyboard({
    container: streamEl,
    isOverlayOpen: isAnyOverlayOpen,
    onOpenTile: (tileEl) => {
      const id = tileEl?.dataset.id;
      const gridEl = tileEl?.closest(".photo-grid") || streamEl?.querySelector(".photo-grid");
      const activePhotos = getPhotosInVisualOrder(gridEl, visiblePhotos);
      let idx = id ? activePhotos.findIndex((p) => p.id === id) : -1;
      if (idx === -1) idx = parseInt(tileEl?.dataset.index || "0", 10);
      openLightbox(activePhotos, Math.max(0, idx), tileEl);
    },
  });

  await renderStream();
}

async function renderSpatial() {
  markActiveNav("/");
  if (spatialCleanup) {
    spatialCleanup();
    spatialCleanup = null;
  }
  cleanupHome();
  document.body.classList.add("is-spatial");

  render(`
    <div id="spatial-viewport" class="spatial-viewport" role="region" aria-label="3D Photo Landscape">
      <div class="spatial-world" id="spatial-world"></div>
      <div class="spatial-hud" id="spatial-hud">
        <div class="hud-pill">
          <button type="button" id="hud-reset-cam" title="Reset Camera to Latest Photo (Home / 0)">🎯 Latest</button>
          <div class="hud-divider"></div>
          <div class="hud-step-group" role="group" aria-label="Photo timeline navigation">
            <button type="button" id="hud-prev-photo" title="Step to Newer Photo ([)" aria-label="Newer photo"><span class="hud-step-label-full">‹ Newer</span><span class="hud-step-label-short">‹</span></button>
            <span id="hud-photo-counter" class="hud-counter" title="Current position in timeline">1 / 1</span>
            <button type="button" id="hud-next-photo" title="Walk Down Line to Past Photo (])" aria-label="Past photos"><span class="hud-step-label-full">Past Photos ›</span><span class="hud-step-label-short">›</span></button>
          </div>
          <div class="hud-divider"></div>
          <label class="hud-select-label">
            <span>Layout:</span>
            <select id="hud-preset-select" title="Change Axis Grouping Preset">
              <option value="landscape">Landscape Valley (Day X / Month Y / Year Z)</option>
              <option value="seasonal">Seasonal Arch (Month X / Day Y / Year Z)</option>
              <option value="ribbon">Linear Sinuous Ribbon</option>
            </select>
          </label>
          <div class="hud-divider"></div>
          <label class="hud-slider-label" title="Golden Ratio Coarseness Multiplier">
            <span>φ:</span>
            <input type="range" id="hud-golden-scale" min="0.8" max="2.2" step="0.2" value="1.0" />
          </label>
          <div class="hud-divider"></div>
          <button type="button" id="hud-fullscreen-btn" title="Toggle Fullscreen">⛶ Fullscreen</button>
        </div>
      </div>
    </div>
  `);

  try {
    const photos = await getPhotos();
    if (!photos.length) {
      const cat = await getCatalog().catch(() => null);
      if (!cat?.totals?.photos) {
        render(`<section class="empty"><p>Nothing here yet. Visit the <a href="/admin/">Admin Portal</a> to upload your first photos.</p></section>`);
        return;
      }
    }

    const vp = document.getElementById("spatial-viewport");
    if (vp) {
      spatialCleanup = initSpatialScene(vp, photos, {}, (photo, index) => {
        openLightbox(photos, index);
      });
    }
  } catch (err) {
    render(`<section class="empty"><p>Couldn't load photos: ${esc(err.message)}</p></section>`);
  }
}

// ---------------------------------------------------------------------------
// Index: collections (covers) and tags (list) on one page.
// #/index is the page; #/collections and #/tags (#/categories) open it at
// their section, so breadcrumbs and old links keep working.
// ---------------------------------------------------------------------------
async function renderIndex(section = "", note = "") {
  markActiveNav("/index");
  render(pageHead({ title: "Index" }) + LOADING_HTML);
  const noteHtml = note ? `<p class="index-note">${esc(note)}</p>` : "";
  try {
    const cat = await getCatalog(true);
    const collections = cat.collections || [];
    // Single-photo tags whose photo has other tags are server-marked hidden.
    const tags = (cat.tags || []).filter((t) => !t.hidden);
    if (!collections.length && !tags.length) {
      render(`${pageHead({ title: "Index" })}${noteHtml}<section class="empty"><p>No collections or tags yet.</p></section>`);
      return;
    }
    render(`
      ${pageHead({
        kicker: `${plural(collections.length, "collection")} · ${plural(tags.length, "tag")}`,
        title: "Index",
        sub: "Curated collections, and the tags that run through the archive.",
      })}
      ${collections.length && !tags.length ? noteHtml : ""}
      ${collections.length ? `
      <section id="index-collections" class="index-section" aria-labelledby="index-collections-h">
        <h3 id="index-collections-h" class="section-label">Collections</h3>
        <div class="card-grid">${collections.map(collectionCard).join("")}</div>
      </section>` : ""}
      ${tags.length ? `
      <section id="index-tags" class="index-section" aria-labelledby="index-tags-h">
        <h3 id="index-tags-h" class="section-label">Tags</h3>
        ${noteHtml}
        <div class="index-list">${tags.map((t) => `
          <a class="index-row" href="#/t/${encodeURIComponent(t.name)}"><span class="lbl">${esc(t.name)}</span><span class="count">${Number(t.count) || 0}</span></a>`).join("")}
        </div>
      </section>` : ""}
    `);
    if (section) document.getElementById(`index-${section}`)?.scrollIntoView();
  } catch (err) {
    render(`${pageHead({ title: "Index" })}<section class="empty"><p>Couldn't load the index: ${esc(err.message)}</p></section>`);
  }
}

// ---------------------------------------------------------------------------
// Single tag
// ---------------------------------------------------------------------------
async function renderTag(name) {
  markActiveNav("/index");
  const crumb = `<a href="#/tags">Tags</a>`;
  render(pageHead({ kicker: crumb, title: name }) + LOADING_HTML);
  try {
    const data = await fetchJSON(`/api/tags/${encodeURIComponent(name)}`);
    const photos = data.images || [];
    render(`
      ${pageHead({ kicker: `${crumb} · ${plural(photos.length, "photo")}`, title: name, extra: DRILLDOWN_HTML })}
      ${photos.length
        ? galleryControlsHtml(currentSort, currentLayout) + photoGridHtml(sortPhotos(photos, currentSort), currentLayout)
        : `<section class="empty"><p>No photos with this tag yet.</p></section>`}
    `);
    await mountDrilldown(photos, name);
  } catch (err) {
    render(`${pageHead({ kicker: crumb, title: name })}<section class="empty"><p>Couldn't load tag: ${esc(err.message)}</p></section>`);
  }
}

// ---------------------------------------------------------------------------
// Collection cover card (Index page)
// ---------------------------------------------------------------------------
function collectionCard(c) {
  const cover = c.cover
    ? `<img loading="lazy" decoding="async" src="${esc(c.cover)}" alt="" data-fb="${esc(c.coverFallback || c.cover)}"
         onerror="if(this.dataset.done!=='1'){this.dataset.done='1';this.src=this.dataset.fb;}">`
    : `<div class="placeholder"></div>`;
  return `
    <a class="cover-card" href="#/collection/${encodeURIComponent(c.id)}">
      ${cover}
      <span class="label"><strong>${esc(c.title)}</strong><span class="count">${Number(c.count) || 0}</span></span>
    </a>`;
}

// ---------------------------------------------------------------------------
// Single collection
// ---------------------------------------------------------------------------
async function renderCollection(id) {
  markActiveNav("/index");
  const crumb = `<a href="#/collections">Collections</a>`;
  render(pageHead({ kicker: crumb, title: "…" }) + LOADING_HTML);
  try {
    const data = await fetchJSON(`/api/collections/${encodeURIComponent(id)}`);
    const photos = data.images || [];
    render(`
      ${pageHead({
        kicker: `${crumb} · ${plural(photos.length, "photo")}`,
        title: data.title,
        sub: data.description ? descHtml(data.description) : "",
        extra: DRILLDOWN_HTML,
      })}
      ${photos.length
        ? galleryControlsHtml(currentSort, currentLayout) + photoGridHtml(sortPhotos(photos, currentSort), currentLayout)
        : `<section class="empty"><p>No photos in this collection yet.</p></section>`}
    `);
    await mountDrilldown(photos);
  } catch (err) {
    render(`${pageHead({ kicker: crumb, title: "Collection" })}<section class="empty"><p>Couldn't load collection: ${esc(err.message)}</p></section>`);
  }
}

// ---------------------------------------------------------------------------
// Map page
// ---------------------------------------------------------------------------
const NEAR_RADII = [1, 5, 25, 100, 500];
const NEAR_DEFAULT_KM = 25;

async function collectionTitles() {
  try {
    return Object.fromEntries((await getCatalog()).collections.map((c) => [c.id, c.title]));
  } catch { return {}; }
}

// Great-circle distance. ponytail: flat-earth approximation would be shorter but
// wrong near the poles and across the antimeridian, for the same three lines.
function haversineKm(aLat, aLng, bLat, bLng) {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad, dLng = (bLng - aLng) * rad;
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

// #/when/<date>,<unit>: photos whose takenAt falls in the window around the date,
// oldest first. The chips list the other windows that hold enough photos.
async function renderWhen(date, unit) {
  markActiveNav("");
  const crumb = `<a href="#/">Home</a>`;
  const title = `Around ${formatDay(date)}`;
  render(pageHead({ kicker: crumb, title }) + LOADING_HTML);
  try {
    const photos = await getPhotos();
    const list = photosInWindow(photos, windowAround(date, unit));
    const forks = timeForks(photos, date);
    const units = Object.keys(TIME_UNITS).filter((u) => u === unit || forks.some((f) => f.unit === u));
    const chips = units.map((u) => {
      const count = u === unit ? list.length : forks.find((f) => f.unit === u).count;
      return `<a class="chip${u === unit ? " on" : ""}" href="${esc(whenHref(date, u))}"${u === unit ? ' aria-current="true"' : ""}>${esc(WHEN_LABELS[u])} <span class="count">${count}</span></a>`;
    }).join("");
    const span = { day: "on this day", week: "within 3 days either side", month: "within 15 days either side" }[unit];
    render(`
      ${pageHead({
        kicker: `${crumb} · ${plural(list.length, "photo")} taken ${span}`,
        title,
        extra: `<div class="chip-row when-units">${chips}</div>${DRILLDOWN_HTML}`,
      })}
      ${list.length
        ? photoGridHtml(list)
        : `<section class="empty"><p>No dated photos in this window.</p></section>`}
    `);
    await mountDrilldown(list, null, false);
  } catch (err) {
    render(`${pageHead({ kicker: crumb, title })}<section class="empty"><p>Couldn't load photos: ${esc(err.message)}</p></section>`);
  }
}

// ponytail: filters the /api/geo payload client-side — a personal gallery's
// geo list is a few hundred rows. Add a server-side geohash query if it grows.
async function renderNearby(lat, lng, km) {
  markActiveNav("/map");
  const crumb = `<a href="#/map">Map</a>`;
  const cachedPlace = cachedCity(lat, lng);
  const title = `Around ${cachedPlace || `${lat.toFixed(4)}, ${lng.toFixed(4)}`}`;
  render(pageHead({ kicker: crumb, title }) + LOADING_HTML);
  try {
    const { images } = await fetchJSON("/api/geo");
    const photos = images
      .map((p) => ({ p, d: haversineKm(lat, lng, Number(p.latitude), Number(p.longitude)) }))
      .filter((x) => Number.isFinite(x.d) && x.d <= km)
      .sort((a, b) => a.d - b.d)
      .map((x) => x.p);
    const chips = NEAR_RADII.map((r) =>
      `<a class="chip${r === km ? " on" : ""}" href="#/near/${lat.toFixed(5)},${lng.toFixed(5)},${r}"${r === km ? ' aria-current="true"' : ""}>${r} km</a>`).join("");
    render(`
      ${pageHead({
        kicker: `${crumb} · ${plural(photos.length, "photo")} within ${km} km`,
        title,
        sub: `Nearest first. <a href="https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=12/${lat}/${lng}" target="_blank" rel="noopener">See this place on OpenStreetMap</a>`,
        extra: `<div class="chip-row near-radii">${chips}</div>${DRILLDOWN_HTML}`,
      })}
      ${photos.length
        ? photoGridHtml(photos)
        : `<section class="empty"><p>No photos within ${km} km. Try a wider radius.</p></section>`}
    `);
    if (!cachedPlace) {
      const routeAtStart = location.hash;
      resolveCity(lat, lng, { priority: true }).then((city) => {
        if (!city || location.hash !== routeAtStart) return;
        const h2 = app.querySelector(".page-head h2");
        if (h2) h2.textContent = `Around ${city}`;
      });
    }
    await mountDrilldown(photos, null, false);
  } catch (err) {
    render(`${pageHead({ kicker: crumb, title })}<section class="empty"><p>Couldn't load nearby photos: ${esc(err.message)}</p></section>`);
  }
}
// Popup body: description first (filename is a fallback, not a headline),
// then tag/collection links and a radius search around the marker.
function mapPopupHtml(img, collTitles) {
  const lat = Number(img.latitude), lng = Number(img.longitude);
  const tags = photoTags(img);
  const link = tags[0]
    ? `#/t/${encodeURIComponent(tags[0])}`
    : (img.collectionId ? `#/collection/${encodeURIComponent(img.collectionId)}` : "#/");
  const links = [
    ...tags.map((c) => `<a class="chip" href="#/t/${encodeURIComponent(c)}">${esc(c)}</a>`),
    img.collectionId
      ? `<a class="chip" href="#/collection/${encodeURIComponent(img.collectionId)}">${esc(collTitles[img.collectionId] || "collection")}</a>`
      : "",
  ].join("");
  return `
    <div class="map-popup">
      <a href="${link}" class="map-popup-thumb"><img src="${esc(img.thumb)}" alt="${esc(img.filename)}" loading="lazy" /></a>
      <div class="map-popup-info">
        <div class="map-popup-desc">${img.description ? descHtml(img.description) : esc(img.filename)}</div>
        ${links ? `<div class="map-popup-links">${links}</div>` : ""}
        <a class="map-popup-explore" href="#/near/${lat.toFixed(5)},${lng.toFixed(5)},${NEAR_DEFAULT_KM}">Explore this place →</a>
      </div>
    </div>`;
}

async function renderMap() {
  markActiveNav("/map");
  render(`${pageHead({ kicker: "Geo-tagged photos", title: "Map" })}<div id="geo-map"></div>`);
  try {
    if (typeof L === "undefined") {
      throw new Error("Map library (Leaflet) is offline or unavailable. Check internet connection.");
    }
    const { images } = await fetchJSON("/api/geo");
    const collTitles = await collectionTitles();
    if (!images.length) {
      render(`${pageHead({ title: "Map" })}<section class="empty"><p>No geo-tagged photos yet.</p></section>`);
      return;
    }
    if (mapInstance) { mapInstance.remove(); mapInstance = null; }
    mapInstance = L.map("geo-map");
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(mapInstance);

    const markers = L.markerClusterGroup ? L.markerClusterGroup() : L.layerGroup();
    const bounds = [];
    for (const img of images) {
      const lat = Number(img.latitude), lng = Number(img.longitude);
      if (Number.isNaN(lat) || Number.isNaN(lng)) continue;
      bounds.push([lat, lng]);
      markers.addLayer(L.marker([lat, lng]).bindPopup(mapPopupHtml(img, collTitles), { maxWidth: 300, minWidth: 180 }));
    }
    mapInstance.addLayer(markers);
    const kicker = document.querySelector(".page-head .kicker");
    if (kicker) kicker.textContent = plural(bounds.length, "geo-tagged photo");
    if (bounds.length === 1) mapInstance.setView(bounds[0], 14);
    else if (bounds.length > 1) mapInstance.fitBounds(bounds, { padding: [40, 40], maxZoom: 15 });
    else mapInstance.setView([20, 0], 2);
  } catch (err) {
    render(`${pageHead({ title: "Map" })}<section class="empty"><p>Couldn't load geo-tagged photos: ${esc(err.message)}</p></section>`);
  }
}

// ---------------------------------------------------------------------------
// Random Route (#/random)
// ---------------------------------------------------------------------------
async function renderRandom() {
  markActiveNav("/random");
  const head = (kicker = "") => pageHead({ kicker, title: "Random" });
  render(head() + LOADING_HTML);
  try {
    const cat = await getCatalog();
    const tagList = (cat.tags || []).filter((t) => t.count > 0);
    const chosenTag = tagList[Math.floor(Math.random() * tagList.length)];
    const photos = chosenTag ? (await fetchJSON(`/api/tags/${encodeURIComponent(chosenTag.name)}`)).images || [] : [];
    if (!photos.length) {
      render(`${head()}<section class="empty"><p>No photos in the gallery yet.</p></section>`);
      return;
    }
    const photo = photos[Math.floor(Math.random() * photos.length)];
    const tagHref = `#/t/${encodeURIComponent(chosenTag.name)}`;
    render(`
      ${head(`A surprise from <a href="${tagHref}">${esc(chosenTag.name)}</a>`)}
      <div class="head-actions">
        <button type="button" id="another-random">Show another</button>
        <a href="${tagHref}" class="btn">Explore ${esc(chosenTag.name)} →</a>
      </div>
      <div class="photo-grid photo-single">${photoTile(photo, 0)}</div>
    `);
    document.getElementById("another-random")?.addEventListener("click", () => renderRandom());
    await mountPhotoGrid([photo]);
  } catch (err) {
    render(`${head()}<section class="empty"><p>Couldn't load a random photo: ${esc(err.message)}</p></section>`);
  }
}

// ---------------------------------------------------------------------------
// User Favorites (#/favorites)
// ---------------------------------------------------------------------------
async function renderFavorites() {
  markActiveNav("/favorites");
  // Stored snapshots carry no `ready`; only a ready photo can be favorited.
  const favs = Favorites.getAll().map((p) => ({ ...p, ready: true }));
  const sorted = sortPhotos(favs, currentSort);
  const count = sorted.length;

  render(`
    ${pageHead({ kicker: `${plural(count, "photo")} · saved in this browser`, title: "Favorites" })}
    <div class="favorites-bar">
      ${count ? galleryControlsHtml(currentSort, currentLayout) : ""}
      <div class="favorites-actions">
        <button type="button" id="fav-export" class="text-btn">Export JSON</button>
        <button type="button" id="fav-import" class="text-btn">Import JSON</button>
        ${count ? `<button type="button" id="fav-clear" class="text-btn danger">Clear all</button>` : ""}
      </div>
    </div>
    ${count
      ? photoGridHtml(sorted, currentLayout)
      : `<section class="empty"><p>No favorites yet. The ♡ on any photo, in a grid or in the viewer, saves it here.</p></section>`}
  `);

  const controls = document.querySelector(".gallery-controls");
  if (controls) {
    wireGalleryControls(
      controls,
      (newSort) => { currentSort = newSort; renderFavorites(); },
      (newLayout) => {
        currentLayout = newLayout;
        const grid = document.querySelector(".photo-grid");
        if (grid) grid.className = gridClass(newLayout);
      }
    );
  }

  document.getElementById("fav-export")?.addEventListener("click", () => {
    const blob = new Blob([Favorites.exportJSON()], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ordinary-favorites-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  document.getElementById("fav-import")?.addEventListener("click", () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const text = await file.text();
      const added = Favorites.importJSON(text);
      alert(`Imported ${added} favorite(s).`);
      renderFavorites();
    };
    input.click();
  });

  document.getElementById("fav-clear")?.addEventListener("click", () => {
    if (confirm("Clear all your saved favorites?")) {
      Favorites.clear();
      renderFavorites();
    }
  });

  if (count) {
    await mountPhotoGrid(sorted);
  }
}

// ---------------------------------------------------------------------------
// Instant Search (#/search)
// ---------------------------------------------------------------------------
async function renderSearch() {
  markActiveNav("/search");
  render(pageHead({ title: "Search" }) + LOADING_HTML);
  try {
    const [cat, collTitles, uniquePhotos] = await Promise.all([
      getCatalog(),
      collectionTitles(),
      getPhotos(),
    ]);
  
    const hashParams = new URLSearchParams(location.hash.split("?")[1] || "");
    const initialQuery = hashParams.get("q") || "";

    const popularTags = (cat.tags || []).filter((t) => !t.hidden).slice(0, 8).map((t) =>
      `<button type="button" class="chip tag-pill" data-query="#${esc(t.name)}">${esc(t.name)} <span class="count">${Number(t.count) || 0}</span></button>`
    ).join("");

    render(`
      ${pageHead({ kicker: plural(uniquePhotos.length, "photo"), title: "Search" })}
      <div class="search-container">
        <div class="search-bar-wrap">
          <input type="search" id="search-input" class="search-input" aria-label="Search photos" placeholder="Tags, #hashtags, words, places" value="${esc(initialQuery)}" autofocus />
          <button type="button" id="search-clear" class="search-clear-btn" title="Clear search" aria-label="Clear search"${initialQuery ? "" : " hidden"}>×</button>
        </div>
        <div class="search-stats" id="search-stats"></div>
        <div class="search-suggestions chip-row" id="search-suggestions"${initialQuery ? " hidden" : ""}>
          ${popularTags}
        </div>
      </div>
      <div id="search-results"></div>
    `);

    const input = document.getElementById("search-input");
    const clearBtn = document.getElementById("search-clear");
    const statsEl = document.getElementById("search-stats");
    const suggestionsEl = document.getElementById("search-suggestions");
    const resultsEl = document.getElementById("search-results");

    function execute(q) {
      const cleanQ = (q || "").trim();
      const filtered = cleanQ ? searchPhotos(uniquePhotos, cleanQ, new Map(Object.entries(collTitles))) : [];
      const count = filtered.length;
      const sorted = sortPhotos(filtered, currentSort);

      if (clearBtn) clearBtn.hidden = !cleanQ;
      if (suggestionsEl) suggestionsEl.hidden = Boolean(cleanQ);

      if (statsEl) {
        statsEl.innerHTML = `
          <span class="kicker">${cleanQ ? `${count} match${count === 1 ? "" : "es"}` : (popularTags ? "Popular tags" : "")}</span>
          ${cleanQ ? galleryControlsHtml(currentSort, currentLayout) : ""}
        `;
        const controls = statsEl.querySelector(".gallery-controls");
        if (controls) {
          wireGalleryControls(
            controls,
            (newSort) => { currentSort = newSort; execute(input?.value || cleanQ); },
            (newLayout) => {
              currentLayout = newLayout;
              const grid = resultsEl?.querySelector(".photo-grid");
              if (grid) grid.className = gridClass(newLayout);
            }
          );
        }
      }

      if (resultsEl) {
        if (!cleanQ) {
          resultsEl.innerHTML = `<section class="empty"><p>Type to search across tags, #hashtags, filenames, descriptions and places.</p></section>`;
        } else if (!count) {
          resultsEl.innerHTML = `<section class="empty"><p>No photos matched “${esc(cleanQ)}”. Try other keywords or tags.</p></section>`;
        } else {
          resultsEl.innerHTML = photoGridHtml(sorted, currentLayout);
          mountPhotoGrid(sorted);
        }
      }
    }

    if (input) {
      input.focus();
      let debounceTimer;
      input.addEventListener("input", (e) => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          const nextQ = e.target.value;
          history.replaceState(null, "", `#/search${nextQ.trim() ? `?q=${encodeURIComponent(nextQ.trim())}` : ""}`);
          execute(nextQ);
        }, 80);
      });
    }

    clearBtn?.addEventListener("click", () => {
      if (input) {
        input.value = "";
        input.focus();
      }
      history.replaceState(null, "", "#/search");
      execute("");
    });

    suggestionsEl?.querySelectorAll(".tag-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        const qStr = btn.dataset.query;
        if (input) {
          input.value = qStr;
          input.focus();
        }
        history.replaceState(null, "", `#/search?q=${encodeURIComponent(qStr)}`);
        execute(qStr);
      });
    });

    execute(initialQuery);
  } catch (err) {
    render(`${pageHead({ title: "Search" })}<section class="empty"><p>Couldn't load search: ${esc(err.message)}</p></section>`);
  }
}

// ---------------------------------------------------------------------------
// Dynamic Navigation & UI Helpers
// ---------------------------------------------------------------------------
function syncNavWithFlags() {
  const nav = document.getElementById("site-nav");
  if (!nav) return;
  const flagMap = {
    "/random": "randomRoute",
    "/favorites": "favorites",
    "/search": "instantSearch",
  };
  nav.querySelectorAll("a").forEach((a) => {
    const routeKey = a.dataset.route;
    if (flagMap[routeKey] && !Flags.isEnabled(flagMap[routeKey])) {
      a.hidden = true;
    } else {
      a.hidden = false;
    }
  });
}

let helpOpener = null;

function openHelpModal(openerEl = null) {
  const helpModal = document.getElementById("help-modal");
  if (!helpModal) return;
  helpOpener = openerEl || (document.activeElement && document.activeElement !== document.body ? document.activeElement : null);
  helpModal.hidden = false;
}

function closeHelpModal() {
  const helpModal = document.getElementById("help-modal");
  if (!helpModal) return;
  helpModal.hidden = true;
  const opener = helpOpener;
  helpOpener = null;
  const routeMenuBtn = document.getElementById("route-menu-btn");
  if (routeMenuBtn) {
    routeMenuBtn.focus();
    return;
  }
  if (opener && opener.isConnected !== false) {
    opener.focus?.();
  }
}

function wireHelpModal() {
  const helpModal = document.getElementById("help-modal");
  const helpToggle = document.getElementById("help-toggle");
  const helpClose = document.getElementById("help-close");
  const helpShowTips = document.getElementById("help-show-tips");

  if (helpToggle && helpModal) {
    helpToggle.addEventListener("click", () => openHelpModal(helpToggle));
  }
  helpClose?.addEventListener("click", () => closeHelpModal());
  helpModal?.addEventListener("click", (e) => { if (e.target === helpModal) closeHelpModal(); });

  if (helpShowTips) {
    helpShowTips.checked = localStorage.getItem("oc.showTips") === "true";
    helpShowTips.addEventListener("change", (e) => {
      localStorage.setItem("oc.showTips", String(e.target.checked));
      document.querySelectorAll(".help-tip-badge").forEach((el) => {
        el.style.display = e.target.checked ? "inline-flex" : "none";
      });
    });
  }

  // Keyboard shortcuts: Escape (close help modal), ? (toggle help), / (jump to search)
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && helpModal && !helpModal.hidden) {
      e.preventDefault();
      closeHelpModal();
      return;
    }
    const tag = (e.target.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select" || e.target.isContentEditable) return;
    if (e.key === "?" && lightbox.hidden) {
      if (helpModal) {
        if (helpModal.hidden) openHelpModal();
        else closeHelpModal();
      }
    } else if (e.key === "/" && lightbox.hidden) {
      e.preventDefault();
      location.hash = "#/search";
    }
  });
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------
function route() {
  const fullHash = location.hash.replace(/^#/, "") || "/";
  events.emit("route:change", { hash: fullHash });
  if (routeView) {
    routeView.destroy();
    routeView = null;
  }
  const [hash] = fullHash.split("?");
  const isSpatial = hash === "/spatial" && Flags.isEnabled("spatialHome");
  if (!isSpatial && spatialCleanup) {
    spatialCleanup();
    spatialCleanup = null;
  }
  cleanupHome();
  homeRenderSeq += 1;
  document.body.classList.toggle("is-spatial", isSpatial);

  if (isSpatial) return renderSpatial();
  if (routeClaims(fullHash, (n) => Flags.isEnabled(n))) return renderRoute(fullHash);
  if (hash === "/stream") return renderHome("/stream");
  // Legacy aliases: "recent" is the stream narrowed to the past week's uploads.
  if (hash === "/recent" || hash === "/latest") return renderHome("/stream", "week");
  if (hash === "/index") return renderIndex();
  if (hash === "/cloud") return renderIndex("tags", "The tag cloud has been retired \u2014 browse tags here.");
  if (hash === "/tags" || hash === "/categories") return renderIndex("tags");
  if (hash === "/collections") return renderIndex("collections");
  if (hash === "/map") return renderMap();
  if (hash === "/random" && Flags.isEnabled("randomRoute")) return renderRandom();
  if (hash === "/favorites" && Flags.isEnabled("favorites")) return renderFavorites();
  if (hash === "/search" && Flags.isEnabled("instantSearch")) return renderSearch();

  let m = hash.match(/^\/near\/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(\d+(?:\.\d+)?)$/);
  if (m) return renderNearby(Number(m[1]), Number(m[2]), Number(m[3]));
  m = hash.match(/^\/when\/(.+)$/);
  const when = m && parseWhenRoute(m[1]);
  if (when) return renderWhen(when.date, when.unit);
  m = hash.match(/^\/(?:t|c)\/(.+)$/);
  if (m) return renderTag(decodeURIComponent(m[1]));
  m = hash.match(/^\/collection\/(.+)$/);
  if (m) return renderCollection(decodeURIComponent(m[1]));
  return renderHome();
}

function onHashChange() {
  const fullHash = location.hash.replace(/^#/, "") || "/";
  // Back/Forward between two Route hashes: Route restores in place.
  if (hashAction({ routeShown: Boolean(routeView), fullHash, isEnabled: (n) => Flags.isEnabled(n) }) === "handoff") {
    routeView.handleHash(fullHash);
    return;
  }
  // In-lightbox links (tag chips, nearby) navigate under the overlay —
  // close it and reset scroll so the new page is actually visible.
  if (!lightbox.hidden) closeLightbox({ restoreFocus: false });
  scrollTo(0, 0);
  route();
}
window.addEventListener("hashchange", onHashChange);

(async function main() {
  // Expose the header height to CSS — it isn't a constant.
  setHeaderVar();
  addEventListener("resize", setHeaderVar);

  applyThemeButton();
  wireHeaderMenu();
  wireThemeModal();
  wireHelpModal();
  syncNavWithFlags();

  route();
})();
