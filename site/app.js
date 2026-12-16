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
//   #/tags                  all tags            (#/categories = legacy alias)
//   #/t/<tag>               one tag             (#/c/<tag> = legacy alias)
//   #/collections           all collections
//   #/collection/<id>       one collection
//   #/map                   geo-tagged photos
//   #/near/<lat>,<lng>,<km>  photos within a radius of a point
//   #/when/<YYYY-MM-DD>,<day|week|month>  photos taken around a date
//
import { Flags } from "./flags.js";
import { events, themes, layouts, widgets, options } from "./plugins.js";
import { initTagCloud } from "./tagcloud.js";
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
const THEME_ICONS = {
  light: "🌙",
  dark: "☀️",
  monochrome: "◐",
  sepia: "📜",
  nordic: "❄️",
  oled: "⬛",
};

function currentTheme() {
  const set = document.documentElement.dataset.theme;
  if (set && themes.has(set)) return set;
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function themeLabel() {
  return `Theme: ${themes.get(currentTheme())?.name || currentTheme()}`;
}

function applyThemeButton() {
  const curr = currentTheme();
  const themeObj = themes.get(curr);
  const icon = THEME_ICONS[curr] || "🎨";
  const label = themeObj?.name || curr;

  const btn = document.getElementById("theme-toggle");
  if (btn) {
    btn.textContent = icon;
    btn.title = `Theme: ${label} (Click to change)`;
  }

  const menuIcon = document.getElementById("menu-theme-icon");
  const menuLabel = document.getElementById("menu-theme-label");
  if (menuIcon) menuIcon.textContent = icon;
  if (menuLabel) menuLabel.textContent = themeLabel();
}

function populateThemeModal() {
  const grid = document.getElementById("theme-grid");
  if (!grid) return;
  const curr = currentTheme();
  grid.innerHTML = themes.getAll().map((t) => `
    <button type="button" class="theme-card-btn ${t.id === curr ? "active" : ""}" data-theme-id="${esc(t.id)}" style="display: flex; align-items: center; gap: .7rem; padding: .65rem .85rem; border: 2px solid ${t.id === curr ? "var(--accent)" : "var(--border)"}; border-radius: var(--radius-sm); background: var(--surface); color: var(--fg); cursor: pointer; text-align: left; transition: all .15s ease;">
      <span style="width: 22px; height: 22px; border-radius: 999px; background: ${esc(t.previewColor)}; border: 1px solid rgba(128,128,128,.4); display: inline-block; flex-shrink: 0;"></span>
      <div>
        <div style="font-weight: 600; font-size: .9rem;">${esc(t.name)}</div>
        <div style="font-size: .75rem; color: var(--muted);">${esc(t.description || "")}</div>
      </div>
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
  }
  // Sync with tile in visible grid if present
  const tileFav = document.querySelector(`.photo-fav[data-id="${item.id}"]`);
  if (tileFav) {
    tileFav.textContent = isNowFav ? "♥" : "♡";
    tileFav.classList.toggle("active", isNowFav);
    tileFav.title = isNowFav ? "Remove from favorites" : "Add to favorites";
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
    html += `<div class="lb-header" style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.4rem; font-size:0.78rem; color:#aaa;">` +
      (dateStr ? `<span>📅 ${esc(dateStr)}</span>` : "<span></span>") +
      (dimStr ? `<span>${dimStr}</span>` : "") +
      `</div>`;
  }
  if (item.description) html += `<div class="lb-desc">${descHtml(item.description)}</div>`;
  if (photoTags(item).length) {
    html += `<div class="lb-row">` + photoTags(item).map((c) =>
      `<a class="chip" href="#/t/${encodeURIComponent(c)}">${esc(c)}</a>`).join("") + `</div>`;
  }
  if (item.collectionId) {
    html += `<div class="lb-row"><a class="chip" href="#/collection/${encodeURIComponent(item.collectionId)}">◆ collection</a></div>`;
  }
  if (item.latitude != null && item.longitude != null) {
    const lat = Number(item.latitude).toFixed(5);
    const lon = Number(item.longitude).toFixed(5);
    html += `<div class="lb-geo">📍 ${esc(lat)}, ${esc(lon)} — <a href="#/near/${lat},${lon},${NEAR_DEFAULT_KM}">🧭 nearby</a> · <a href="https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=15/${lat}/${lon}" target="_blank" rel="noopener">map</a></div>`;
  }
  const hasDate = parseTakenAt(item.takenAt) !== null;
  if (hasDate) html += `<div class="lb-when"></div>`;
  lightboxMeta.innerHTML = html;
  if (hasDate) fillLightboxWhen(item);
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
  box.innerHTML = `🗓 around ${forks.map((f) =>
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
function markActiveNav(route) {
  document.querySelectorAll("#site-nav a").forEach((a) => {
    a.classList.toggle("active", a.dataset.route === route);
  });
}

function photoTile(photo, i) {
  if (!photo.ready) {
    return `<div class="photo-item pending"><div class="pending-badge">processing…</div></div>`;
  }
  const caption = photo.description
    ? descHtml(photo.description)
    : (photo.latitude != null ? `📍 ${Number(photo.latitude).toFixed(2)}, ${Number(photo.longitude).toFixed(2)}` : "");
  const isFav = Flags.isEnabled("favorites") && Favorites.has(photo.id);
  const favBtnHtml = Flags.isEnabled("favorites")
    ? `<button type="button" class="photo-fav ${isFav ? "active" : ""}" data-id="${esc(photo.id)}" data-index="${i}" title="${isFav ? "Remove from favorites (F)" : "Add to favorites (F)"}" aria-label="Toggle favorite">${isFav ? "♥" : "♡"}</button>`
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
      <label for="gallery-sort">Sort:</label>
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
      <label>Layout:</label>
      <button type="button" class="layout-btn ${layoutStrategy === "grid" ? "active" : ""}" data-layout="grid" title="Square Grid">▦</button>
      <button type="button" class="layout-btn ${layoutStrategy === "masonry" ? "active" : ""}" data-layout="masonry" title="Masonry">▤</button>
      <button type="button" class="layout-btn ${layoutStrategy === "justified" ? "active" : ""}" data-layout="justified" title="Justified">▬</button>
      <button type="button" class="layout-btn ${layoutStrategy === "compact" ? "active" : ""}" data-layout="compact" title="Compact List">☰</button>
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
      container.querySelectorAll(".layout-btn").forEach((b) => b.classList.toggle("active", b.dataset.layout === lay));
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
        next.className = `photo-grid ${currentLayout !== "grid" ? `photo-grid-${currentLayout}` : ""}`;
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
        if (grid) grid.className = `photo-grid ${newLayout !== "grid" ? `photo-grid-${newLayout}` : ""}`;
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

async function renderHome(navRoute = "/") {
  const seq = ++homeRenderSeq;
  markActiveNav(navRoute);
  if (spatialCleanup) {
    spatialCleanup();
    spatialCleanup = null;
  }
  cleanupHome();
  document.body.classList.remove("is-spatial");

  render(`<section class="loading"><p>Loading photos…</p></section>`);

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
      renderHome();
    });
    return;
  }

  if (!photos.length) {
    render(`<section class="empty"><p>Nothing here yet. Visit the <a href="/admin/">Admin Portal</a> to upload your first photos.</p></section>`);
    return;
  }

  let selectedCollection = "";
  let selectedTag = "";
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
    galleryControlsHtml: galleryControlsHtml(sortStrategy, layoutStrategy),
  });

  render(`${controlsHtml}<section id="home-stream" class="home-stream" aria-label="Photo stream"></section>`);

  const summaryEl = document.getElementById("home-summary");
  const collectionSelect = document.getElementById("home-filter-collection");
  const tagSelect = document.getElementById("home-filter-tag");
  const clearBtn = document.getElementById("home-filter-clear");
  const streamEl = document.getElementById("home-stream");

  async function renderStream() {
    const isFiltered = Boolean(selectedCollection || selectedTag);
    const filtered = filterHomePhotos(photos, { collectionId: selectedCollection, tag: selectedTag });
    const sorted = Flags.isEnabled("photoSorting")
      ? sortPhotos(filtered, sortStrategy)
      : sortPhotos(filtered, "date-desc");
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
      });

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

  clearBtn?.addEventListener("click", () => {
    selectedCollection = "";
    selectedTag = "";
    if (collectionSelect) collectionSelect.value = "";
    if (tagSelect) tagSelect.value = "";
    pageSize = HOME_PAGE_SIZE;
    renderStream();
  });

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
        if (grid) grid.className = `photo-grid${newLayout !== "grid" ? ` photo-grid-${newLayout}` : ""}`;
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
// Tags index
// ---------------------------------------------------------------------------
function tagCard(c) {
  const cover = c.cover
    ? `<img loading="lazy" decoding="async" src="${esc(c.cover)}" alt="${esc(c.name)}" data-fb="${esc(c.coverFallback || c.cover)}"
         onerror="if(this.dataset.done!=='1'){this.dataset.done='1';this.src=this.dataset.fb;}">`
    : `<div class="placeholder">🏷️</div>`;
  return `
    <a class="cover-card" href="#/t/${encodeURIComponent(c.name)}">
      ${cover}
      <span class="label"><strong>${esc(c.name)}</strong><span class="count">${c.count}</span></span>
    </a>`;
}

async function renderTags() {
  markActiveNav("/tags");
  render(`<section class="loading"><p>Loading tags…</p></section>`);
  try {
    const cat = await getCatalog(true);
    // Single-photo tags whose photo has other tags are server-marked hidden.
    const tags = cat.tags.filter((t) => !t.hidden);
    // Skip a card whose cover repeats the previous card's.
    const cards = tags.map((c, i) =>
      c.cover && i > 0 && c.cover === tags[i - 1].cover ? "" : tagCard(c)).join("");
    render(`
      <div class="page-head"><h2>Tags</h2><p>${tags.length
        ? "Overlapping themes — a photo can carry several. #hashtags in descriptions count too." : "No tags yet."}</p></div>
      ${tags.length ? `<div class="card-grid">${cards}</div>`
        : `<section class="empty"><p>No tags yet.</p></section>`}
    `);
  } catch (err) {
    render(`<section class="empty"><p>Couldn't load tags: ${esc(err.message)}</p></section>`);
  }
}

// ---------------------------------------------------------------------------
// Single tag
// ---------------------------------------------------------------------------
async function renderTag(name) {
  markActiveNav("/tags");
  render(`<div class="page-head"><div class="breadcrumb"><a href="#/tags">Tags</a> / ${esc(name)}</div><h2>${esc(name)}</h2></div><section class="loading"><p>Loading…</p></section>`);
  try {
    const data = await fetchJSON(`/api/tags/${encodeURIComponent(name)}`);
    const photos = data.images || [];
    const sorted = sortPhotos(photos, currentSort);
    const tiles = sorted.map((p, i) => photoTile(p, i)).join("");

    render(`
      <div class="page-head">
        <div class="breadcrumb"><a href="#/tags">Tags</a> / ${esc(name)}</div>
        <h2>${esc(name)}</h2>
        <p>${photos.length} photo${photos.length === 1 ? "" : "s"}</p>
        ${DRILLDOWN_HTML}
      </div>
      ${galleryControlsHtml(currentSort, currentLayout)}
      ${photos.length ? `<div class="photo-grid ${currentLayout !== "grid" ? `photo-grid-${currentLayout}` : ""}">${tiles}</div>` : `<section class="empty"><p>No photos with this tag yet.</p></section>`}
    `);

    await mountDrilldown(photos, name);
  } catch (err) {
    render(`<section class="empty"><a class="breadcrumb" href="#/tags">← Tags</a><p>Couldn't load tag: ${esc(err.message)}</p></section>`);
  }
}

// ---------------------------------------------------------------------------
// Collections index
// ---------------------------------------------------------------------------
function collectionCard(c) {
  const cover = c.cover
    ? `<img loading="lazy" decoding="async" src="${esc(c.cover)}" alt="${esc(c.title)}" data-fb="${esc(c.coverFallback || c.cover)}"
         onerror="if(this.dataset.done!=='1'){this.dataset.done='1';this.src=this.dataset.fb;}">`
    : `<div class="placeholder">◆</div>`;
  return `
    <a class="cover-card" href="#/collection/${encodeURIComponent(c.id)}">
      ${cover}
      <span class="label"><strong>${esc(c.title)}</strong><span class="count">${c.count}</span></span>
    </a>`;
}

async function renderCollections() {
  markActiveNav("/collections");
  render(`<section class="loading"><p>Loading collections…</p></section>`);
  try {
    const cat = await getCatalog(true);
    const cards = cat.collections.map(collectionCard).join("");
    render(`
      <div class="page-head">
        <div class="section-title"><h2>Collections</h2></div>
        <p>Curated sets of photos that belong together.</p>
      </div>
      ${cat.collections.length ? `<div class="card-grid">${cards}</div>`
        : `<section class="empty"><p>No collections yet.</p></section>`}
    `);
  } catch (err) {
    render(`<section class="empty"><p>Couldn't load collections: ${esc(err.message)}</p></section>`);
  }
}

// ---------------------------------------------------------------------------
// Single collection
// ---------------------------------------------------------------------------
async function renderCollection(id) {
  markActiveNav("/collections");
  render(`<section class="loading"><p>Loading…</p></section>`);
  try {
    const data = await fetchJSON(`/api/collections/${encodeURIComponent(id)}`);
    const photos = data.images || [];
    const sorted = sortPhotos(photos, currentSort);
    const tiles = sorted.map((p, i) => photoTile(p, i)).join("");
    render(`
      <div class="page-head">
        <div class="breadcrumb"><a href="#/collections">Collections</a> / ${esc(data.title)}</div>
        <h2>${esc(data.title)}</h2>
        ${data.description ? `<p>${descHtml(data.description)}</p>` : `<p>${photos.length} photo${photos.length === 1 ? "" : "s"}</p>`}
        ${DRILLDOWN_HTML}
      </div>
      ${galleryControlsHtml(currentSort, currentLayout)}
      ${photos.length ? `<div class="photo-grid ${currentLayout !== "grid" ? `photo-grid-${currentLayout}` : ""}">${tiles}</div>` : `<section class="empty"><p>No photos in this collection yet.</p></section>`}
    `);
    await mountDrilldown(photos);
  } catch (err) {
    render(`<section class="empty"><a class="breadcrumb" href="#/collections">← Collections</a><p>Couldn't load collection: ${esc(err.message)}</p></section>`);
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
  render(`<section class="loading"><p>Loading…</p></section>`);
  try {
    const photos = await getPhotos();
    const list = photosInWindow(photos, windowAround(date, unit));
    const forks = timeForks(photos, date);
    const units = Object.keys(TIME_UNITS).filter((u) => u === unit || forks.some((f) => f.unit === u));
    const chips = units.map((u) => {
      const count = u === unit ? list.length : forks.find((f) => f.unit === u).count;
      return `<a class="chip${u === unit ? " on" : ""}" href="${esc(whenHref(date, u))}">${esc(WHEN_LABELS[u])} (${count})</a>`;
    }).join("");
    const span = { day: "on this day", week: "within 3 days either side", month: "within 15 days either side" }[unit];
    render(`
      <div class="page-head">
        <div class="breadcrumb"><a href="#/">Home</a> / around a date</div>
        <h2>Around ${esc(formatDay(date))}</h2>
        <p>${list.length} photo${list.length === 1 ? "" : "s"} taken ${span}</p>
        <div class="chip-row when-units">${chips}</div>
        ${DRILLDOWN_HTML}
      </div>
      ${list.length
        ? `<div class="photo-grid">${list.map((p, i) => photoTile(p, i)).join("")}</div>`
        : `<section class="empty"><p>No dated photos in this window.</p></section>`}
    `);
    await mountDrilldown(list, null, false);
  } catch (err) {
    render(`<section class="empty"><a class="breadcrumb" href="#/">← Home</a><p>Couldn't load photos: ${esc(err.message)}</p></section>`);
  }
}

// ponytail: filters the /api/geo payload client-side — a personal gallery's
// geo list is a few hundred rows. Add a server-side geohash query if it grows.
async function renderNearby(lat, lng, km) {
  markActiveNav("/map");
  render(`<section class="loading"><p>Loading…</p></section>`);
  try {
    const { images } = await fetchJSON("/api/geo");
    const photos = images
      .map((p) => ({ p, d: haversineKm(lat, lng, Number(p.latitude), Number(p.longitude)) }))
      .filter((x) => Number.isFinite(x.d) && x.d <= km)
      .sort((a, b) => a.d - b.d)
      .map((x) => x.p);
    const chips = NEAR_RADII.map((r) =>
      `<a class="chip${r === km ? " on" : ""}" href="#/near/${lat.toFixed(5)},${lng.toFixed(5)},${r}">${r} km</a>`).join("");
    const here = `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
    render(`
      <div class="page-head">
        <div class="breadcrumb"><a href="#/map">Map</a> / this place</div>
        <h2>Around ${esc(here)}</h2>
        <p>${photos.length} photo${photos.length === 1 ? "" : "s"} within ${km} km —
          <a href="https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=12/${lat}/${lng}" target="_blank" rel="noopener">see on OSM</a></p>
        <div class="chip-row near-radii">${chips}</div>
        ${DRILLDOWN_HTML}
      </div>
      ${photos.length
        ? `<div class="photo-grid">${photos.map((p, i) => photoTile(p, i)).join("")}</div>`
        : `<section class="empty"><p>No photos within ${km} km. Try a wider radius.</p></section>`}
    `);
    await mountDrilldown(photos, null, false);
  } catch (err) {
    render(`<section class="empty"><a class="breadcrumb" href="#/map">← Map</a><p>Couldn't load nearby photos: ${esc(err.message)}</p></section>`);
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
      ? `<a class="chip" href="#/collection/${encodeURIComponent(img.collectionId)}">◆ ${esc(collTitles[img.collectionId] || "collection")}</a>`
      : "",
  ].join("");
  return `
    <div class="map-popup">
      <a href="${link}" class="map-popup-thumb"><img src="${esc(img.thumb)}" alt="${esc(img.filename)}" loading="lazy" /></a>
      <div class="map-popup-info">
        <div class="map-popup-desc">${img.description ? descHtml(img.description) : esc(img.filename)}</div>
        ${links ? `<div class="map-popup-links">${links}</div>` : ""}
        <a class="map-popup-explore" href="#/near/${lat.toFixed(5)},${lng.toFixed(5)},${NEAR_DEFAULT_KM}">🧭 Explore this place</a>
      </div>
    </div>`;
}

async function renderMap() {
  markActiveNav("/map");
  render(`<div class="page-head"><h2>Map</h2><p>Geo-tagged photos</p></div><div id="geo-map"></div>`);
  try {
    if (typeof L === "undefined") {
      throw new Error("Map library (Leaflet) is offline or unavailable. Check internet connection.");
    }
    const { images } = await fetchJSON("/api/geo");
    const collTitles = await collectionTitles();
    if (!images.length) {
      render(`<div class="page-head"><h2>Map</h2></div><section class="empty"><p>No geo-tagged photos yet. Add coordinates to your photos to see them here.</p></section>`);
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
    if (bounds.length === 1) mapInstance.setView(bounds[0], 14);
    else if (bounds.length > 1) mapInstance.fitBounds(bounds, { padding: [40, 40], maxZoom: 15 });
    else mapInstance.setView([20, 0], 2);
  } catch (err) {
    render(`<div class="page-head"><h2>Map</h2></div><section class="empty"><p>Couldn't load geo-tagged photos: ${esc(err.message)}</p></section>`);
  }
}

// ---------------------------------------------------------------------------
// Random Route (#/random)
// ---------------------------------------------------------------------------
async function renderRandom() {
  markActiveNav("/random");
  render(`<div class="page-head"><h2>Random Discovery</h2><p>Picking a surprise photo…</p></div><section class="loading"><p>Loading…</p></section>`);
  try {
    const cat = await getCatalog();
    const tagList = (cat.tags || []).filter((t) => t.count > 0);
    if (!tagList.length) {
      render(`<div class="page-head"><h2>Random Discovery</h2></div><section class="empty"><p>No photos available in the gallery yet.</p></section>`);
      return;
    }
    const chosenTag = tagList[Math.floor(Math.random() * tagList.length)];
    const data = await fetchJSON(`/api/tags/${encodeURIComponent(chosenTag.name)}`);
    const photos = data.images || [];
    if (!photos.length) {
      render(`<div class="page-head"><h2>Random Discovery</h2></div><section class="empty"><p>No photos found.</p></section>`);
      return;
    }
    const randomIdx = Math.floor(Math.random() * photos.length);
    const photo = photos[randomIdx];

    render(`
      <div class="page-head">
        <h2>🎲 Random Discovery</h2>
        <p>A surprise moment from <a class="tag-link" href="#/t/${encodeURIComponent(chosenTag.name)}">#${esc(chosenTag.name)}</a></p>
        <div style="margin-top: .8rem; display: flex; gap: .6rem; justify-content: center; flex-wrap: wrap;">
          <button type="button" id="another-random" class="primary">🎲 Show another random photo</button>
          <a href="#/t/${encodeURIComponent(chosenTag.name)}" class="ghost button">Explore #${esc(chosenTag.name)} →</a>
        </div>
      </div>
      <div class="photo-grid" style="max-width: 640px; margin: 1.5rem auto;">
        ${photoTile(photo, 0)}
      </div>
    `);

    document.getElementById("another-random")?.addEventListener("click", () => renderRandom());
    await mountPhotoGrid([photo]);
  } catch (err) {
    render(`<section class="empty"><p>Couldn't load random photo: ${esc(err.message)}</p></section>`);
  }
}

// ---------------------------------------------------------------------------
// Tag Cloud Dedicated Tab View (#/cloud)
// Full fly-by 3D canvas with zoom, dolly, pan, and HUD navigation
// ---------------------------------------------------------------------------
let activeCloudCleanup = null;
async function renderTagCloud() {
  markActiveNav("/cloud");
  if (activeCloudCleanup) {
    activeCloudCleanup();
    activeCloudCleanup = null;
  }
  render(`
    <div class="page-head">
      <h2>3D Tag Cloud</h2>
      <p>Fly-by interactive tag discovery across the archive</p>
    </div>
    <section class="loading"><p>Generating 3D tag space…</p></section>
  `);
  try {
    const cat = await getCatalog();
    const tags = cat.tags || [];
    if (!tags.length) {
      render(`
        <div class="page-head">
          <h2>3D Tag Cloud</h2>
        </div>
        <section class="empty"><p>No tags available yet.</p></section>
      `);
      return;
    }

    render(`
      <div class="page-head">
        <h2>3D Tag Cloud</h2>
        <p>Explore <strong>${tags.length}</strong> tags • Drag to rotate, scroll/pinch to fly through, click tag to view</p>
      </div>
      <div class="tagcloud-page-view">
        <canvas id="tagcloud-fullscreen-canvas" class="tagcloud-canvas-fullscreen"></canvas>
        <div class="tagcloud-hud">
          <button type="button" class="tagcloud-hud-btn" id="cloud-zoom-in" title="Zoom In (Fly forward)">＋</button>
          <button type="button" class="tagcloud-hud-btn" id="cloud-zoom-out" title="Zoom Out (Fly backward)">−</button>
          <button type="button" class="tagcloud-hud-btn" id="cloud-reset" title="Reset Camera">↺</button>
          <span class="tagcloud-hud-hint">Scroll to fly through • Drag to orbit</span>
        </div>
      </div>
    `);

    const canvas = document.getElementById("tagcloud-fullscreen-canvas");
    if (canvas) {
      const maxTags = options.getValue("tagCloudMaxTags") || 60;
      activeCloudCleanup = initTagCloud(
        canvas,
        tags,
        (tagName) => {
          location.hash = `#/t/${encodeURIComponent(tagName)}`;
        },
        { maxTags: Math.max(maxTags, 50) }
      );

      document.getElementById("cloud-zoom-in")?.addEventListener("click", () => activeCloudCleanup?.zoomIn?.());
      document.getElementById("cloud-zoom-out")?.addEventListener("click", () => activeCloudCleanup?.zoomOut?.());
      document.getElementById("cloud-reset")?.addEventListener("click", () => activeCloudCleanup?.reset?.());
    }
  } catch (err) {
    render(`<section class="empty"><p>Couldn't load tag cloud: ${esc(err.message)}</p></section>`);
  }
}

// ---------------------------------------------------------------------------
// Recent Photos Route (#/recent) with Day/Week/Month selector
// ---------------------------------------------------------------------------
let currentRecentTimeframe = "week"; // 'day' | 'week' | 'month'

async function renderRecent() {
  markActiveNav("/recent");
  render(`<div class="page-head"><h2>Recent Moments</h2><p>Locating recent photos…</p></div><section class="loading"><p>Loading…</p></section>`);
  try {
    const photos = await getPhotos();
  
    if (!photos.length) {
      render(`<div class="page-head"><h2>Recent Moments</h2></div><section class="empty"><p>No photos found in catalog.</p></section>`);
      return;
    }

    const filtered = filterPhotosByTimeframe(photos, currentRecentTimeframe);
    const sorted = sortPhotos(filtered, currentSort, { basis: "upload" });

    const timeframeLabels = {
      day: "Past 24 Hours",
      week: "Past 7 Days",
      month: "Past 30 Days",
    };

    render(`
      <div class="page-head">
        <h2>✨ Recent Moments</h2>
        <p>${sorted.length ? `Showing <strong>${sorted.length}</strong> photo${sorted.length === 1 ? "" : "s"} from the ${esc(timeframeLabels[currentRecentTimeframe].toLowerCase())}.` : `No photos uploaded in the selected timeframe.`}</p>
      </div>

      <div class="timeframe-bar">
        <div class="timeframe-selector" role="group" aria-label="Filter photos by timeframe">
          <button type="button" class="timeframe-btn ${currentRecentTimeframe === "day" ? "active" : ""}" data-timeframe="day">Day</button>
          <button type="button" class="timeframe-btn ${currentRecentTimeframe === "week" ? "active" : ""}" data-timeframe="week">Week</button>
          <button type="button" class="timeframe-btn ${currentRecentTimeframe === "month" ? "active" : ""}" data-timeframe="month">Month</button>
        </div>
        ${sorted.length ? galleryControlsHtml(currentSort, currentLayout) : ""}
      </div>

      <div id="recent-photo-container">
        ${sorted.length
          ? `<div class="photo-grid ${currentLayout !== "grid" ? `photo-grid-${currentLayout}` : ""}">
              ${sorted.map((p, i) => photoTile(p, i)).join("")}
            </div>`
          : `<section class="empty">
              <p>No photos were added in the past ${currentRecentTimeframe}.</p>
              <div style="margin-top: .8rem; display: flex; gap: .6rem; justify-content: center;">
                ${currentRecentTimeframe !== "week" ? `<button type="button" class="btn" id="switch-to-week">View Past Week</button>` : ""}
                ${currentRecentTimeframe !== "month" ? `<button type="button" class="btn primary" id="switch-to-month">View Past Month</button>` : ""}
              </div>
            </section>`}
      </div>
    `);

    // Wire timeframe buttons
    document.querySelectorAll(".timeframe-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tf = btn.dataset.timeframe;
        if (tf && tf !== currentRecentTimeframe) {
          currentRecentTimeframe = tf;
          renderRecent();
        }
      });
    });

    document.getElementById("switch-to-week")?.addEventListener("click", () => {
      currentRecentTimeframe = "week";
      renderRecent();
    });
    document.getElementById("switch-to-month")?.addEventListener("click", () => {
      currentRecentTimeframe = "month";
      renderRecent();
    });

    const controls = document.querySelector(".gallery-controls");
    if (controls) {
      wireGalleryControls(
        controls,
        (newSort) => { currentSort = newSort; renderRecent(); },
        (newLayout) => {
          currentLayout = newLayout;
          const grid = document.querySelector(".photo-grid");
          if (grid) grid.className = `photo-grid ${newLayout !== "grid" ? `photo-grid-${newLayout}` : ""}`;
        }
      );
    }

    if (sorted.length) {
      await mountPhotoGrid(sorted);
    }
  } catch (err) {
    render(`<section class="empty"><p>Couldn't load recent photos: ${esc(err.message)}</p></section>`);
  }
}
const renderLatest = renderRecent;

// ---------------------------------------------------------------------------
// User Favorites (#/favorites)
// ---------------------------------------------------------------------------
async function renderFavorites() {
  markActiveNav("/favorites");
  const favs = Favorites.getAll();
  const sorted = sortPhotos(favs, currentSort);
  const count = sorted.length;

  render(`
    <div class="page-head">
      <h2>♥ Favorites</h2>
      <p>${count ? `${count} photo${count === 1 ? "" : "s"} saved in this browser.` : "Bookmark photos with the heart button to view them here."}</p>
    </div>
    <div class="favorites-bar">
      ${galleryControlsHtml(currentSort, currentLayout)}
      <div class="favorites-actions">
        <button type="button" id="fav-export" class="ghost button" title="Export favorites as JSON">⬇ Export JSON</button>
        <button type="button" id="fav-import" class="ghost button" title="Import favorites JSON">⬆ Import JSON</button>
        ${count ? `<button type="button" id="fav-clear" class="danger ghost button" title="Remove all favorites">🗑 Clear all</button>` : ""}
      </div>
    </div>
    ${count
      ? `<div class="photo-grid ${currentLayout !== "grid" ? `photo-grid-${currentLayout}` : ""}">${sorted.map((p, i) => photoTile(p, i)).join("")}</div>`
      : `<section class="empty"><p>No favorites yet. Click the ♡ icon on any photo in the gallery or in the lightbox to save it here.</p></section>`}
  `);

  const controls = document.querySelector(".gallery-controls");
  if (controls) {
    wireGalleryControls(
      controls,
      (newSort) => { currentSort = newSort; renderFavorites(); },
      (newLayout) => {
        currentLayout = newLayout;
        const grid = document.querySelector(".photo-grid");
        if (grid) grid.className = `photo-grid ${newLayout !== "grid" ? `photo-grid-${newLayout}` : ""}`;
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
  render(`<div class="page-head"><h2>Search</h2><p>Indexing catalog…</p></div><section class="loading"><p>Loading…</p></section>`);
  try {
    const [cat, collTitles, uniquePhotos] = await Promise.all([
      getCatalog(),
      collectionTitles(),
      getPhotos(),
    ]);
  
    const hashParams = new URLSearchParams(location.hash.split("?")[1] || "");
    const initialQuery = hashParams.get("q") || "";

    const popularTags = (cat.tags || []).slice(0, 8).map((t) =>
      `<button type="button" class="chip tag-pill" data-query="#${esc(t.name)}">#${esc(t.name)} <span class="count">${t.count}</span></button>`
    ).join("");

    render(`
      <div class="page-head">
        <h2>Search Catalog</h2>
        <p>Instant search across <strong>${uniquePhotos.length}</strong> photos</p>
      </div>
      <div class="search-container">
        <div class="search-bar-wrap">
          <input type="search" id="search-input" class="search-input" placeholder="Search tags, #hashtags, keywords, places… (Press /)" value="${esc(initialQuery)}" autofocus />
          <button type="button" id="search-clear" class="search-clear-btn" title="Clear search" ${initialQuery ? "" : 'style="display:none;"'}>×</button>
        </div>
        <div class="search-stats" id="search-stats"></div>
        <div class="search-suggestions" id="search-suggestions" ${initialQuery ? 'style="display:none;"' : ""}>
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

      if (clearBtn) clearBtn.style.display = cleanQ ? "" : "none";
      if (suggestionsEl) suggestionsEl.style.display = cleanQ ? "none" : "";

      if (statsEl) {
        statsEl.innerHTML = `
          <span>${cleanQ ? `Found <strong>${count}</strong> match${count === 1 ? "" : "es"}` : "Popular tags to explore:"}</span>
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
              if (grid) grid.className = `photo-grid ${newLayout !== "grid" ? `photo-grid-${newLayout}` : ""}`;
            }
          );
        }
      }

      if (resultsEl) {
        if (!cleanQ) {
          resultsEl.innerHTML = `
            <div style="text-align: center; color: var(--muted); margin: 3rem 0;">
              <p>Type to search across tags, #hashtags, filenames, descriptions, and places.</p>
            </div>
          `;
        } else if (!count) {
          resultsEl.innerHTML = `<section class="empty"><p>No photos matched “${esc(cleanQ)}”. Try other keywords or tags.</p></section>`;
        } else {
          resultsEl.innerHTML = `
            <div class="photo-grid ${currentLayout !== "grid" ? `photo-grid-${currentLayout}` : ""}">
              ${sorted.map((p, i) => photoTile(p, i)).join("")}
            </div>
          `;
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
    render(`<section class="empty"><p>Couldn't load search: ${esc(err.message)}</p></section>`);
  }
}

// ---------------------------------------------------------------------------
// Dynamic Navigation & UI Helpers
// ---------------------------------------------------------------------------
function syncNavWithFlags() {
  const nav = document.getElementById("site-nav");
  if (!nav) return;
  const flagMap = {
    "/cloud": "tagCloud",
    "/recent": "recentRoute",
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
  if (hash === "/tags" || hash === "/categories") return renderTags();
  if (hash === "/cloud" && Flags.isEnabled("tagCloud")) return renderTagCloud();
  if (hash === "/collections") return renderCollections();
  if (hash === "/map") return renderMap();
  if (hash === "/random" && Flags.isEnabled("randomRoute")) return renderRandom();
  if (hash === "/latest" && Flags.isEnabled("latestRoute")) return renderLatest();
  if (hash === "/recent" && Flags.isEnabled("recentRoute")) return renderRecent();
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

  document.getElementById("theme-toggle")?.addEventListener("click", toggleTheme);
  applyThemeButton();
  wireHeaderMenu();
  wireThemeModal();
  wireHelpModal();
  syncNavWithFlags();

  route();
})();
