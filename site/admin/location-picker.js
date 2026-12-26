// ordinary.click — #meta-modal location picker controller

import { createPlaceSearch } from "./place-search.js";
import { createMiniMap } from "./location-map.js";
import { loadRecents, pushRecent, RECENT_MAX } from "./recent-locations.js";

export function createLocationPicker({ els, esc, storage, search = {}, pickerSelector = "#meta-location-picker", onChange = () => {} }) {
  let touched = false;

  function renderResults(items) {
    els.results.innerHTML = items
      .map(
        (i) =>
          `<li data-action="pick-place" data-name="${esc(i.display_name)}" data-lat="${esc(i.lat)}" data-lng="${esc(i.lon)}">${esc(i.display_name)}</li>`,
      )
      .join("");
  }

  function renderRecents() {
    const list = loadRecents(storage).slice(0, RECENT_MAX);
    els.recent.innerHTML = list.length
      ? `<span class="recent-label">Recent:</span>` +
        list
          .map(
            (e) =>
              `<button type="button" class="recent-loc-chip" data-action="pick-recent" data-name="${esc(e.name)}" data-lat="${esc(e.lat)}" data-lng="${esc(e.lng)}">${esc(e.name)}</button>`,
          )
          .join("")
      : "";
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
    miniMap.focus(Number(d.lat), Number(d.lng));
  }

  const runSearch = () => placeSearch.search(() => els.search.value);
  const onPickClick = (e) => {
    const control = e.target.closest?.("[data-action]");
    if (control) pick(control.dataset);
  };

  els.search.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    runSearch();
  });
  els.searchBtn.addEventListener("click", runSearch);
  els.results.addEventListener("click", onPickClick);
  els.recent.addEventListener("click", onPickClick);
  els.mapBtn.addEventListener("click", () => {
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
  els.lat.addEventListener("input", onCoordInput);
  els.lng.addEventListener("input", onCoordInput);
  els.modal.addEventListener("click", (e) => {
    if (!e.target?.closest?.(pickerSelector)) els.results.innerHTML = "";
  });

  function reset() {
    placeSearch.cancel();
    miniMap.destroy();
    els.map.hidden = true;
    els.search.value = "";
    els.results.innerHTML = "";
    touched = false;
  }

  return {
    open() {
      reset();
      renderRecents();
    },
    refreshRecents: renderRecents,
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
      }
    },
  };
}
