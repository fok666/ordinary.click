// ordinary.click — #bulk-location dialog controller (one coordinate pair for every selected photo)

import { createLocationPicker } from "./location-picker.js";
import { createModal } from "./modal.js";
import { showBanner, clearBanner } from "./feedback.js";
import { parseCoordinatePair } from "./ig-archive.js";
import { pushRecent } from "./recent-locations.js";

export const BULK_LOCATION_MESSAGE = "Enter both latitude and longitude (lat -90..90, lng -180..180)";

// els = { dialog, title, form, error, search, searchBtn, results, lat, lng, mapBtn, map, recent, cancel }
// run(lat, lng) resolves the tag bar's { changed, total, error }.
export function createBulkLocationForm({ els, esc, storage, search = {}, run, focusAfterClose, doc } = {}) {
  const picker = createLocationPicker({
    els: { ...els, modal: els.dialog },
    esc,
    storage,
    search,
    pickerSelector: "#bulk-location-picker",
  });

  function clearForm() {
    els.lat.value = "";
    els.lng.value = "";
    clearBanner(els.error);
  }

  const modal = createModal({
    el: els.dialog,
    cancel: els.cancel,
    initialFocus: els.search,
    onClose() {
      picker.reset();
      clearForm();
    },
    focusAfterClose,
    doc,
  });

  els.form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const parsed = parseCoordinatePair(els.lat.value, els.lng.value);
    if (els.lat.validity?.badInput || els.lng.validity?.badInput || !parsed.ok || !parsed.value) {
      showBanner(els.error, BULK_LOCATION_MESSAGE);
      return;
    }
    const [lat, lng] = parsed.value;
    const name = els.search.value;
    modal.close();
    const result = await run(lat, lng);
    if (result?.changed > 0 || result?.error === null) pushRecent(storage, { name, lat, lng });
  });

  return {
    open(count, opener) {
      els.title.textContent = `Set location for ${count} ${count === 1 ? "photo" : "photos"}`;
      clearForm();
      picker.open();
      modal.open(opener);
    },
    modal,
  };
}
