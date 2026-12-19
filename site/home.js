// ordinary.click — Chronological Home Stream & 2D Grid Keyboard Navigation
//
// Pure, read-only visitor helpers for `#/` (#home-controls, #home-stream,
// pagination, logical-AND collection/tag filtering, and 2D keyboard traversal).

export const HOME_PAGE_SIZE = 24;

export function escHome(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[c]));
}

export function foldHomeTag(s) {
  return String(s || "").normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().trim();
}

function plural(n, singular) {
  return `${n} ${n === 1 ? singular : `${singular}s`}`;
}

export function filterHomePhotos(photos, { collectionId = "", tag = "" } = {}) {
  const ready = (photos || []).filter((p) => p && p.ready !== false);
  const foldedTag = tag ? foldHomeTag(tag) : "";
  return ready.filter((p) => {
    if (collectionId && p.collectionId !== collectionId) return false;
    if (foldedTag) {
      const photoTags = Array.isArray(p.tags) && p.tags.length ? p.tags : (p.categories || []);
      if (!photoTags.some((t) => foldHomeTag(t) === foldedTag)) return false;
    }
    return true;
  });
}

export function formatHomeSummary({ totalPhotos = 0, matchedPhotos = 0, isFiltered = false, catalog = null } = {}) {
  if (isFiltered) {
    return `${matchedPhotos} of ${plural(totalPhotos, "photo")}`;
  }
  if (catalog) {
    const totals = catalog.totals || {};
    const collectionsCount = typeof totals.collections === "number"
      ? totals.collections
      : (catalog.collections || []).length;
    const tagsCount = typeof totals.tags === "number"
      ? totals.tags
      : (catalog.tags || []).length;
    return `${plural(totalPhotos, "photo")} · ${plural(collectionsCount, "collection")} · ${plural(tagsCount, "tag")}`;
  }
  return plural(totalPhotos, "photo");
}

export function buildHomeControlsHtml({
  totalPhotos = 0,
  matchedPhotos = 0,
  isFiltered = false,
  catalog = null,
  selectedCollection = "",
  selectedTag = "",
  selectedAdded = "",
  galleryControlsHtml = "",
} = {}) {
  const summaryText = formatHomeSummary({ totalPhotos, matchedPhotos, isFiltered, catalog });
  const collections = Array.isArray(catalog?.collections) ? catalog.collections : [];
  const visibleTags = Array.isArray(catalog?.tags) ? catalog.tags.filter((t) => !t.hidden) : [];

  const collectionSelect = collections.length
    ? `<select id="home-filter-collection" aria-label="Filter by collection">
        <option value="">All collections</option>
        ${collections.map((c) => {
          const sel = selectedCollection === c.id ? " selected" : "";
          return `<option value="${escHome(c.id)}"${sel}>${escHome(c.title)} (${Number(c.count) || 0})</option>`;
        }).join("")}
      </select>`
    : "";

  const tagSelect = visibleTags.length
    ? `<select id="home-filter-tag" aria-label="Filter by tag">
        <option value="">All tags</option>
        ${visibleTags.map((t) => {
          const sel = selectedTag === t.name ? " selected" : "";
          return `<option value="${escHome(t.name)}"${sel}>#${escHome(t.name)} (${Number(t.count) || 0})</option>`;
        }).join("")}
      </select>`
    : "";

  const addedSelect = `<select id="home-filter-added" aria-label="Filter by upload time">
        ${[["", "Added any time"], ["day", "Added in the past 24 hours"], ["week", "Added in the past 7 days"], ["month", "Added in the past 30 days"]]
          .map(([v, label]) => `<option value="${v}"${selectedAdded === v ? " selected" : ""}>${label}</option>`).join("")}
      </select>`;

  const clearBtn = `<button type="button" id="home-filter-clear"${isFiltered ? "" : " hidden"}>Clear filters</button>`;

  return `
    <section id="home-controls" class="home-controls" aria-label="Gallery filters and controls">
      <div class="home-controls-top">
        <div id="home-summary" class="home-summary" aria-live="polite">${escHome(summaryText)}</div>
        <div class="home-filters">
          ${collectionSelect}
          ${tagSelect}
          ${addedSelect}
          ${clearBtn}
        </div>
      </div>
      ${galleryControlsHtml || ""}
    </section>
  `;
}

export function buildHomeStreamHtml({
  visiblePhotos = [],
  totalMatched = 0,
  layout = "grid",
  renderTile,
  selectedAdded = "",
  selectedCollection = "",
  selectedTag = "",
} = {}) {
  if (totalMatched === 0) {
    const phrase = {
      day: "the past 24 hours",
      week: "the past 7 days",
      month: "the past 30 days",
    }[selectedAdded];
    if (!phrase) {
      return `<div class="home-filter-empty"><p>No photos match the selected filters.</p></div>`;
    }
    const otherFilters = Boolean(selectedCollection || selectedTag);
    const msg = otherFilters
      ? `No photos uploaded in ${phrase} match the selected filters.`
      : `No photos were uploaded in ${phrase}.`;
    const btnLabel = otherFilters ? "Clear filters" : "Show all photos";
    return `<div class="home-filter-empty"><p>${msg}</p><p class="home-filter-empty-actions"><button type="button" id="home-empty-clear">${btnLabel}</button></p></div>`;
  }
  const layoutClass = layout && layout !== "grid" ? ` photo-grid-${escHome(layout)}` : "";
  const remaining = Math.max(0, totalMatched - visiblePhotos.length);
  const moreBtn = remaining > 0
    ? `<div class="home-stream-actions"><button type="button" id="home-stream-more">Show more photos (${remaining} remaining)</button></div>`
    : "";
  return `
    <div class="photo-grid${layoutClass}">
      ${visiblePhotos.map((p, i) => renderTile(p, i)).join("")}
    </div>
    ${moreBtn}
  `;
}

function measureRect(el) {
  const r = el?.getBoundingClientRect ? el.getBoundingClientRect() : null;
  if (!r) return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  const width = r.width ?? Math.max(0, (r.right ?? 0) - (r.left ?? 0));
  const height = r.height ?? Math.max(0, (r.bottom ?? 0) - (r.top ?? 0));
  const left = r.left ?? 0;
  const top = r.top ?? 0;
  const right = r.right ?? left + width;
  const bottom = r.bottom ?? top + height;
  return { left, top, right, bottom, width, height };
}

/**
 * Returns `.photo-item` elements in visual reading order (row-by-row top-to-bottom,
 * left-to-right), falling back to DOM order in zero-rect headless environments.
 */
export function getVisualTileOrder(tiles) {
  const list = Array.from(tiles || []);
  if (list.length <= 1) return list;
  const measured = list.map((el, domIndex) => ({ el, domIndex, rect: measureRect(el) }));
  const allZero = measured.every((m) => m.rect.width === 0 && m.rect.height === 0);
  if (allZero) return list;

  const heights = measured.map((m) => m.rect.height).filter((h) => h > 0);
  const minHeight = heights.length ? Math.min(...heights) : 0;
  const rowTolerance = Math.max(15, minHeight * 0.35);

  measured.sort((a, b) => {
    if (Math.abs(a.rect.top - b.rect.top) <= rowTolerance) {
      if (a.rect.left !== b.rect.left) return a.rect.left - b.rect.left;
      return a.domIndex - b.domIndex;
    }
    return a.rect.top - b.rect.top;
  });

  return measured.map((m) => m.el);
}

/**
 * Computes the next focused tile for 2D keyboard navigation (`ArrowLeft`, `ArrowRight`,
 * `ArrowUp`, `ArrowDown`) using the three-step column-aware geometric rule:
 *   1. Same-column vertical neighbor (horizontal overlap + strictly below/above),
 *      minimizing |cand.cy - cur.cy| (tie-break by |cand.cx - cur.cx|).
 *   2. Ragged-row fallback (strictly below/above cur edge), narrowed to nearest
 *      vertical band within rowTolerance, minimizing |cand.cx - cur.cx|.
 *   3. Boundary clamp (stay on current tile); headless zero-rect fallback steps
 *      visual index +/- 1 clamped to [0, len - 1].
 */
export function findGridTarget(orderedTiles, currentTile, key) {
  const list = Array.from(orderedTiles || []);
  const currentIndex = list.indexOf(currentTile);
  if (currentIndex === -1 || list.length === 0) return null;

  if (key === "ArrowRight") {
    return list[Math.min(currentIndex + 1, list.length - 1)];
  }
  if (key === "ArrowLeft") {
    return list[Math.max(currentIndex - 1, 0)];
  }
  if (key !== "ArrowDown" && key !== "ArrowUp") {
    return null;
  }

  const entries = list.map((el) => {
    const rect = measureRect(el);
    return {
      el,
      rect,
      cx: rect.left + rect.width / 2,
      cy: rect.top + rect.height / 2,
    };
  });

  // Step 3 (headless / zero-rect DOM): fall back to visual index stepping
  if (entries.every((e) => e.rect.width === 0 && e.rect.height === 0)) {
    const nextIdx = key === "ArrowDown"
      ? Math.min(currentIndex + 1, list.length - 1)
      : Math.max(currentIndex - 1, 0);
    return list[nextIdx];
  }

  const cur = entries[currentIndex];
  const isDown = key === "ArrowDown";

  // Step 1: Same-column vertical neighbor (horizontal spans overlap)
  const sameCol = entries.filter((cand) => {
    if (cand.el === cur.el) return false;
    const overlap = Math.min(cur.rect.right, cand.rect.right) - Math.max(cur.rect.left, cand.rect.left);
    if (overlap <= 0) return false;
    return isDown ? cand.cy > cur.cy + 4 : cand.cy < cur.cy - 4;
  });

  if (sameCol.length > 0) {
    sameCol.sort((a, b) => {
      const dy = Math.abs(a.cy - cur.cy) - Math.abs(b.cy - cur.cy);
      if (dy !== 0) return dy;
      return Math.abs(a.cx - cur.cx) - Math.abs(b.cx - cur.cx);
    });
    return sameCol[0].el;
  }

  // Step 2: Ragged-row fallback
  const heights = entries.map((e) => e.rect.height).filter((h) => h > 0);
  const minHeight = heights.length ? Math.min(...heights) : 0;
  const rowTolerance = Math.max(15, minHeight * 0.35);

  const verticalCands = entries.filter((cand) => {
    if (cand.el === cur.el) return false;
    return isDown ? cand.rect.top >= cur.rect.bottom - 4 : cand.rect.bottom <= cur.rect.top + 4;
  });

  if (verticalCands.length > 0) {
    let band;
    if (isDown) {
      const minTop = Math.min(...verticalCands.map((c) => c.rect.top));
      band = verticalCands.filter((c) => c.rect.top <= minTop + rowTolerance);
    } else {
      const maxBottom = Math.max(...verticalCands.map((c) => c.rect.bottom));
      band = verticalCands.filter((c) => c.rect.bottom >= maxBottom - rowTolerance);
    }
    band.sort((a, b) => {
      const dx = Math.abs(a.cx - cur.cx) - Math.abs(b.cx - cur.cx);
      if (dx !== 0) return dx;
      return Math.abs(a.cy - cur.cy) - Math.abs(b.cy - cur.cy);
    });
    return band[0].el;
  }

  // Step 3: Boundary clamp
  return cur.el;
}

const GRID_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Enter", " ", "Spacebar"]);
const FORM_TAGS = new Set(["input", "select", "textarea"]);

/**
 * Wires 2D keyboard navigation on `#home-stream`.
 * Fires ONLY when `event.target` is a `.photo-item` tile itself (never on interactive
 * descendants like `button.photo-fav` or `.photo-caption a.tag-link`, never inside
 * form fields, never on `document.body`, and never while an overlay/modal is open).
 */
export function wireHomeGridKeyboard({ container, onOpenTile, isOverlayOpen, targetDoc = document }) {
  function onKeyDown(e) {
    if (!GRID_KEYS.has(e.key)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (isOverlayOpen?.()) return;

    const target = e.target;
    if (!target) return;
    const tag = String(target.tagName || "").toLowerCase();
    if (FORM_TAGS.has(tag) || target.isContentEditable) return;

    // Must be the `.photo-item` tile element itself inside `container`
    if (!target.classList?.contains("photo-item")) return;
    if (container && typeof container.contains === "function" && !container.contains(target)) return;

    if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
      e.preventDefault();
      onOpenTile?.(target);
      return;
    }

    const rawTiles = container ? container.querySelectorAll(".photo-item[data-id]") : [];
    const ordered = getVisualTileOrder(rawTiles);
    if (!ordered.length) return;

    e.preventDefault();
    const next = findGridTarget(ordered, target, e.key);
    if (next) {
      next.focus?.();
      next.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
  }

  targetDoc.addEventListener("keydown", onKeyDown);
  return () => targetDoc.removeEventListener("keydown", onKeyDown);
}
