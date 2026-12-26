// ordinary.click — #meta-modal location picker controller

import { createPlaceSearch } from "./place-search.js";
import { createMiniMap } from "./location-map.js";
import { loadRecents, pushRecent, RECENT_MAX } from "./recent-locations.js";

export function createLocationPicker({ els, esc, storage, search = {}, pickerSelector = "#meta-location-picker", onChange = () => {} }) {
  let touched = false;
  let suppressNextFocusOpen = false;

  function closeRecents() {
    els.recent.hidden = true;
  }

  closeRecents();

  function renderResults(items) {
    els.results.innerHTML = items
      .map(
        (i) =>
          `<li data-action="pick-place" data-name="${esc(i.display_name)}" data-lat="${esc(i.lat)}" data-lng="${esc(i.lon)}">${esc(i.display_name)}</li>`,
      )
      .join("");
    if (items.length > 0) closeRecents();
  }

  function renderRecents(filter = "") {
    const all = loadRecents(storage).slice(0, RECENT_MAX);
    const q = String(filter ?? "").trim().toLowerCase();
    const list = q ? all.filter((e) => String(e.name ?? "").toLowerCase().includes(q)) : all;
    els.recent.innerHTML = list.length
      ? `<span class="recent-label">Recent</span>` +
        list
          .map(
            (e) =>
              `<button type="button" class="recent-loc-chip" data-action="pick-recent" data-name="${esc(e.name)}" data-lat="${esc(e.lat)}" data-lng="${esc(e.lng)}">${esc(e.name)}</button>`,
          )
          .join("")
      : "";
    return list;
  }

  function openRecents(filter = "") {
    if (els.results.innerHTML) return;
    const list = renderRecents(filter);
    els.recent.hidden = list.length === 0;
  }

  function setCoords(lat, lng) {
    els.lat.value = Number(lat).toFixed(6);
    els.lng.value = Number(lng).toFixed(6);
    touched = true;
    onChange(els.lat.value, els.lng.value);
  }

  const placeSearch = createPlaceSearch({ ...search, onResults: renderResults });
  const miniMap = createMiniMap(els.map, (lat, lng) => setCoords(lat, lng));

  function pick(d) {
    setCoords(d.lat, d.lng);
    els.search.value = d.name;
    els.results.innerHTML = "";
    closeRecents();
    miniMap.focus(Number(d.lat), Number(d.lng));
  }

  const runSearch = () => placeSearch.search(() => els.search.value);
  const onPickClick = (e) => {
    const control = e.target.closest?.("[data-action]");
    if (control) pick(control.dataset);
  };

  els.search.addEventListener("focus", () => {
    if (suppressNextFocusOpen) {
      suppressNextFocusOpen = false;
      return;
    }
    openRecents("");
  });
  els.search.addEventListener("click", () => {
    if (els.recent.hidden && !els.results.innerHTML) openRecents("");
  });
  els.search.addEventListener("input", () => {
    els.results.innerHTML = "";
    openRecents(els.search.value);
  });
  els.search.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      closeRecents();
      runSearch();
    } else if (e.key === "Escape") {
      if (!els.recent.hidden || els.results.innerHTML !== "") {
        closeRecents();
        els.results.innerHTML = "";
        e.stopPropagation?.();
      }
    } else if (e.key === "ArrowDown" && !els.recent.hidden) {
      const first = els.recent.querySelector?.(".recent-loc-chip");
      if (first) {
        e.preventDefault();
        first.focus?.();
      }
    }
  });
  els.searchBtn.addEventListener("click", () => {
    closeRecents();
    runSearch();
  });
  els.results.addEventListener("click", onPickClick);
  els.recent.addEventListener("mousedown", (e) => {
    e.preventDefault();
  });
  els.recent.addEventListener("click", onPickClick);
  els.recent.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeRecents();
      e.stopPropagation?.();
      suppressNextFocusOpen = true;
      els.search.focus?.();
      suppressNextFocusOpen = false;
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const chips = [...(els.recent.querySelectorAll?.(".recent-loc-chip") ?? [])];
      if (!chips.length) return;
      e.preventDefault();
      const idx = chips.indexOf(e.target);
      const next =
        e.key === "ArrowDown"
          ? (idx + 1) % chips.length
          : idx <= 0
            ? chips.length - 1
            : idx - 1;
      chips[next]?.focus?.();
    }
  });
  els.mapBtn.addEventListener("click", () => {
    closeRecents();
    if (els.map.hidden) {
      els.map.hidden = false;
      miniMap.expand(els.lat.value, els.lng.value);
    } else {
      els.map.hidden = true;
    }
  });
  const onCoordInput = () => {
    touched = true;
    miniMap.sync(els.lat.value, els.lng.value);
    onChange(els.lat.value, els.lng.value);
  };
  els.lat.addEventListener("focus", closeRecents);
  els.lng.addEventListener("focus", closeRecents);
  els.mapBtn.addEventListener("focus", closeRecents);
  els.lat.addEventListener("input", onCoordInput);
  els.lng.addEventListener("input", onCoordInput);
  const onOutsideDismiss = (e) => {
    if (!e.target?.closest?.(pickerSelector)) {
      els.results.innerHTML = "";
      closeRecents();
    }
  };
  els.modal.addEventListener("click", onOutsideDismiss);
  const doc = els.modal?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
  if (doc && doc !== els.modal && typeof doc.addEventListener === "function") {
    doc.addEventListener("click", onOutsideDismiss);
    doc.addEventListener("focusin", onOutsideDismiss);
  }

  function reset() {
    placeSearch.cancel();
    miniMap.destroy();
    els.map.hidden = true;
    els.search.value = "";
    els.results.innerHTML = "";
    closeRecents();
    touched = false;
  }

  return {
    open() {
      reset();
      renderRecents();
      closeRecents();
    },
    refreshRecents() {
      renderRecents();
      closeRecents();
    },
    sync(lat, lng) {
      miniMap.sync(lat, lng);
    },
    reset,
    recordSave(lat, lng) {
      const a = parseFloat(lat);
      const b = parseFloat(lng);
      if (touched && Number.isFinite(a) && Number.isFinite(b)) {
        pushRecent(storage, { name: els.search.value, lat: a, lng: b });
        renderRecents();
        closeRecents();
      }
    },
  };
}
