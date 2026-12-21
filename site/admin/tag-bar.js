// ordinary.click — #tag-bar controller: stamp palette, click-to-stamp queue, bulk actions

import { createSelection } from "./photo-selection.js";
import { createDoubleTapDetector } from "./tag-manager.js";
import { approveAiPhotos, setCollection, setLocation as setPhotoLocation, stampTags } from "./tag-paint.js";
import {
  countLabel,
  foldTag,
  hasAllTags,
  nextCategoriesForStamp,
  normalizeTagName,
  paletteNames,
} from "./tag-rules.js";

export function createTagBar({
  bar,
  grid,
  esc,
  savePhotoTags,
  savePhotoCollection = async () => ({}),
  afterCollectionWrite = async () => {},
  approveAiTags = async () => ({}),
  afterApprove = async () => {},
  savePhotoLocation = async () => ({}),
  onSetLocation = () => {},
  onEdit = () => {},
  onDelete = () => {},
  onFilterTag = null,
  onRenameTag = null,
  onMergeTags = null,
  onDeleteTags = null,
  activeTagFilter = () => "",
  isTagHidden = () => false,
  afterWrite,
  onError = () => {},
  onChange,
  visible: visibleOpt, // getter for the photos the grid shows
} = {}) {
  let photos = [];
  const visible = visibleOpt || (() => photos); // default: the loaded list
  let names = [];
  let tagCounts = new Map(); // folded name -> count from catalogTags
  let hashtagOnly = []; // catalogTags present only via description #hashtags
  let colls = [];
  let collChoice = ""; // the picker's value; only the Add button writes, so arrow keys never move photos
  let armed = [];
  let anchorName = null; // last clicked stored tag for Shift-click range selection
  let typedNew = []; // names added via .tag-new that no photo carries yet
  const selection = createSelection();
  const doubleTap = createDoubleTapDetector();
  let draft = "";
  let collapsed = false;
  let gen = 0;
  let batchBusy = false;
  let queueRunning = false;
  const queue = [];
  const inFlightIds = new Set();
  let writes = 0; // every write adopted onto a photo; admin.js uses it to spot a read that may predate one
  const runningNames = new Set(); // name lists the running job or batch still stamps; load() trims them in place

  let baseline = null; // what the last render reflected of the visible set: { ids, untagged }
  const isUntagged = (p) => p.ready && !p.categories?.length;
  const anyUntagged = () => visible().some(isUntagged);
  function scopeState() {
    const ids = visible().filter((p) => p.ready).map((p) => p.id).join("\n");
    return { ids, untagged: anyUntagged() };
  }

  const isBusy = () => batchBusy || queueRunning;
  const isArmed = (name) => armed.some((x) => foldTag(x) === foldTag(name));
  const isTypedNew = (name) => typedNew.some((x) => foldTag(x) === foldTag(name));
  const storedNames = () => names.filter((x) => !isTypedNew(x));
  const armedStored = () => names.filter((x) => isArmed(x) && !isTypedNew(x));
  // Selected photos that still carry AI tag suggestions.
  const withAi = (sel) => sel.filter((p) => p.ai_tags?.length);

  function toggleArmed(name) {
    const f = foldTag(name);
    const idx = armed.findIndex((x) => foldTag(x) === f);
    if (idx >= 0) armed.splice(idx, 1);
    else armed.push(name);
  }

  function toggleArmedRange(name) {
    const list = names;
    const targetIdx = list.findIndex((x) => foldTag(x) === foldTag(name));
    const anchorIdx = anchorName !== null ? list.findIndex((x) => foldTag(x) === foldTag(anchorName)) : -1;
    if (targetIdx < 0 || anchorIdx < 0) {
      toggleArmed(name);
      anchorName = name;
      return;
    }
    const lo = Math.min(anchorIdx, targetIdx);
    const hi = Math.max(anchorIdx, targetIdx);
    for (let i = lo; i <= hi; i++) armTag(list[i]);
  }

  function armTag(name) {
    if (!isArmed(name)) armed.push(name);
  }

  function paletteChipsHtml() {
    const q = foldTag(draft.trim().replace(/^#/, ""));
    const filtered = q ? names.filter((x) => foldTag(x).includes(q)) : names;
    const filterKey = foldTag(activeTagFilter?.() || "");
    const storedHtml = filtered
      .map((x) => {
        const on = isArmed(x);
        const cnt = tagCounts.get(foldTag(x));
        const cntHtml = typeof cnt === "number" ? `<span class="tag-chip-count">(${cnt})</span>` : "";
        const isFiltered = Boolean(filterKey && foldTag(x) === filterKey);
        const filterAttr = isFiltered ? ' data-filtered="true"' : "";
        return `<button type="button" class="tag-chip ${on ? "on" : "off"}" data-name="${esc(x)}" aria-pressed="${on}"${filterAttr}>${esc(x)}${cntHtml}</button>`;
      })
      .join("");
    const filteredHash = q ? hashtagOnly.filter((t) => foldTag(t.name).includes(q)) : hashtagOnly;
    const hashHtml = filteredHash
      .map((t) => {
        const isFiltered = Boolean(filterKey && foldTag(t.name) === filterKey);
        const filterAttr = isFiltered ? ' data-filtered="true"' : "";
        const cntHtml = typeof t.count === "number" ? `<span class="tag-chip-count">(${t.count})</span>` : "";
        return `<button type="button" class="tag-chip tag-chip-hashtag" data-name="${esc(t.name)}" data-hashtag-only="true"${filterAttr} title="From description #hashtag — click to filter">#${esc(t.name)}${cntHtml}</button>`;
      })
      .join("");
    return storedHtml + hashHtml;
  }

  function tagManageActionsHtml() {
    if (!onFilterTag && !onRenameTag && !onMergeTags && !onDeleteTags) return "";
    const stored = storedNames();
    const selStored = armedStored();
    const m = selStored.length;
    const filterKey = foldTag(activeTagFilter?.() || "");
    const isFiltered = m === 1 && Boolean(filterKey && foldTag(selStored[0]) === filterKey);
    const btns = [
      onFilterTag && m === 1
        ? `<button type="button" class="ghost sm" data-action="filter-tag" aria-pressed="${isFiltered}">${isFiltered ? "Clear filter" : "Filter"}</button>`
        : "",
      onRenameTag && m === 1
        ? `<button type="button" class="ghost sm" data-action="rename-tag">Rename</button>`
        : "",
      onMergeTags && m >= 2
        ? `<button type="button" class="ghost sm" data-action="merge-tags">Merge\u2026</button>`
        : "",
      onDeleteTags && m >= 1
        ? `<button type="button" class="danger sm" data-action="delete-tags">${m === 1 ? "Delete tag" : `Delete tags (${m})`}</button>`
        : "",
      (onMergeTags || onDeleteTags) && stored.length > 1 && m < stored.length
        ? `<button type="button" class="ghost sm" data-action="select-all-tags">Select all tags</button>`
        : "",
    ].join("");
    return btns ? `<div class="tag-manage-actions" role="toolbar" aria-label="Tag actions">${btns}</div>` : "";
  }

  // Pick a collection, then Add moves every selected photo into it (a photo has one collection).
  function collectionPickHtml(sel) {
    const all = (cid) => sel.every((p) => (p.collectionId || "") === cid);
    const opt = (value, label) =>
      `<option value="${esc(value)}"${value === collChoice ? " selected" : ""}>${label}</option>`;
    const opts = colls.map((c) => opt(c.id, `${esc(c.title)}${all(c.id) ? " \u2713" : ""}`)).join("");
    const none = sel.some((p) => p.collectionId) ? opt("-", "Remove from collection") : "";
    return (
      `<span class="coll-pick-row"><select class="coll-pick" aria-label="Collection for selected photos">` +
      `${opt("", "Collection\u2026")}${opts}${none}</select>` +
      `<button type="button" class="ghost sm" data-action="move-to-collection"${collChoice ? "" : " disabled"}>Add</button></span>`
    );
  }

  function render() {
    const sel = selection.selected(photos);
    const n = sel.length;
    const aiCount = withAi(sel).length;
    const allSelStamped = n > 0 && armed.length > 0 && sel.every((p) => hasAllTags(p.categories || [], armed));

    const actions = [
      armed.length ? `<button type="button" class="ghost sm" data-action="clear-armed">Clear tags</button>` : "",
      n && armed.length
        ? allSelStamped
          ? `<button type="button" class="ghost sm" data-action="unstamp-selected">Remove from selected (${n})</button>`
          : `<button type="button" class="primary sm" data-action="stamp-selected">Stamp selected (${n})</button>`
        : "",
      n === 1 ? `<button type="button" class="ghost sm" data-action="edit-selected">Edit</button>` : "",
      n && colls.length ? collectionPickHtml(sel) : "",
      n ? `<button type="button" class="ghost sm" data-action="set-location">Set location (${n})</button>` : "",
      aiCount ? `<button type="button" class="ghost sm" data-action="approve-ai">Approve AI tags (${aiCount})</button>` : "",
      n >= 1 ? `<button type="button" class="danger sm" data-action="delete-selected">${n === 1 ? "Delete" : `Delete (${n})`}</button>` : "",
      `<button type="button" class="ghost sm" data-action="select-all">Select all</button>`,
      anyUntagged()
        ? `<button type="button" class="ghost sm" data-action="select-untagged">Select untagged</button>`
        : "",
      n ? `<button type="button" class="ghost sm" data-action="clear-selection">Clear selection</button>` : "",
      `<button type="button" class="ghost sm" data-action="toggle-palette" aria-expanded="${!collapsed}">${collapsed ? "Show tags" : "Hide tags"}</button>`,
    ].join("");

    const body = collapsed
      ? armed.length
        ? `<div class="tag-armed-strip">${armed
            .map(
              (x) =>
                `<button type="button" class="tag-chip on" data-name="${esc(x)}" aria-pressed="true" title="Remove ${esc(x)} from stamp">${esc(x)} \u00d7</button>`,
            )
            .join("")}</div>`
        : ""
      : `<div class="tag-palette-wrap">` +
        `<div class="tag-new-row">` +
        `<input type="text" class="tag-new" placeholder="Filter or + new tag" aria-label="Filter or add new tag" value="${esc(draft)}" />` +
        `<button type="button" class="ghost sm" data-action="add-new-tag">+ Add</button>` +
        `${tagManageActionsHtml()}` +
        `</div>` +
        `<div class="tag-palette">${paletteChipsHtml()}</div>` +
        `</div>`;

    bar.className = `tag-bar${isBusy() ? " busy" : ""}${collapsed ? " collapsed" : ""}`;
    bar.innerHTML =
      `<div class="tag-bar-head"><span class="tag-bar-count">${esc(countLabel(armed.length, n))}</span>` +
      `<div class="tag-bar-actions">${actions}</div></div>${body}`;
  }

  // A reload replaces the photo objects; copy what a write produced onto the current object with the same id.
  function adopt(p, fields) {
    writes += 1;
    const cur = photos.find((x) => x.id === p.id);
    if (!cur || cur === p) return;
    for (const f of fields) {
      if (f === "collectionId" && !p.collectionId) delete cur.collectionId;
      else cur[f] = p[f];
    }
  }

  function commitNewTag(raw, inputEl) {
    if (isBusy()) return;
    const name = normalizeTagName(raw);
    if (name === null) return;
    const existing = names.find((x) => foldTag(x) === foldTag(name));
    if (existing === undefined) {
      names.push(name);
      typedNew.push(name);
    }
    const final = existing ?? name;
    armTag(final);
    draft = "";
    if (inputEl) inputEl.value = "";
    render();
    onChange();
  }

  async function drainQueue() {
    const myGen = gen;
    queueRunning = true;
    render();
    onChange();
    let totalChanged = 0;
    let firstError = null;
    try {
      while (queue.length && myGen === gen) {
        const job = queue.shift();
        runningNames.add(job.names);
        const result = await stampTags({
          photos: [job.photo],
          names: job.names,
          add: job.add,
          save: savePhotoTags,
          onUpdate: (p) => {
            adopt(p, ["categories"]);
            if (myGen === gen) onChange();
          },
        });
        runningNames.delete(job.names);
        inFlightIds.delete(job.photo.id);
        totalChanged += result.changed;
        if (result.error) {
          firstError = result.error;
          queue.length = 0;
          inFlightIds.clear();
          break;
        }
      }
    } finally {
      if (myGen === gen) {
        queueRunning = false;
        if (firstError) onError(firstError);
        if (myGen === gen) {
          render();
          onChange();
        }
      }
    }
    if (myGen === gen && totalChanged > 0) await afterWrite();
  }

  function enqueueStamp(photo, tagNames, add) {
    if (batchBusy || inFlightIds.has(photo.id) || !tagNames.length) return;
    if (nextCategoriesForStamp(photo.categories || [], tagNames, add) === null) return;
    inFlightIds.add(photo.id);
    queue.push({ photo, names: tagNames, add });
    if (!queueRunning) drainQueue();
    else onChange();
  }

  // Runs one batch while the bar is busy; a reset (gen bump, sign-out) mid-run drops its follow-ups.
  async function runJob(runner, after, what, fields) {
    const myGen = gen;
    batchBusy = true;
    render();
    let result = { changed: 0, error: null };
    try {
      result = await runner((p) => {
        adopt(p, fields);
        if (myGen === gen) onChange();
      });
    } finally {
      if (myGen === gen) {
        batchBusy = false;
        if (result.error) {
          if (what === "location") onError(result.error, what, { changed: result.changed, total: result.total });
          else onError(result.error, what);
        }
        render();
        onChange();
      }
    }
    if (myGen === gen && result.changed > 0) await after?.();
    return result;
  }

  const runBatch = (sel, tagNames, add) => {
    runningNames.add(tagNames);
    return runJob(
      (onUpdate) => stampTags({ photos: sel, names: tagNames, add, save: savePhotoTags, onUpdate }),
      afterWrite,
      "tags",
      ["categories"],
    ).finally(() => runningNames.delete(tagNames));
  };

  const approve = (list) =>
    runJob(
      (onUpdate) => approveAiPhotos({ photos: list, approve: approveAiTags, onUpdate }),
      afterApprove,
      "tags",
      ["categories", "ai_tags"],
    );

  const moveToCollection = (sel, collectionId) =>
    runJob(
      (onUpdate) => setCollection({ photos: sel, collectionId, save: savePhotoCollection, onUpdate }),
      afterCollectionWrite,
      "collection",
      ["collectionId"],
    );

  // No after-callback: a location write needs no catalog refresh.
  const writeLocation = (sel, lat, lng) =>
    runJob(
      (onUpdate) => setPhotoLocation({ photos: sel, lat, lng, save: savePhotoLocation, onUpdate }),
      undefined,
      "location",
      ["latitude", "longitude"],
    );

  bar.addEventListener("click", (e) => {
    if (isBusy()) return;
    const a = e.target.closest?.("[data-action]");
    if (a) {
      const action = a.dataset.action;
      if (action === "clear-armed") {
        armed = [];
        anchorName = null;
      } else if (action === "filter-tag") {
        const sel = armedStored();
        if (sel.length === 1) {
          const target = sel[0];
          armed = [];
          anchorName = null;
          onFilterTag?.(target);
        }
        render();
        onChange();
        return;
      } else if (action === "rename-tag") {
        const sel = armedStored();
        if (sel.length === 1) onRenameTag?.(sel[0], a);
        return;
      } else if (action === "merge-tags") {
        const sel = armedStored();
        if (sel.length >= 2) onMergeTags?.(sel, a);
        return;
      } else if (action === "delete-tags") {
        const sel = armedStored();
        if (sel.length >= 1) onDeleteTags?.(sel);
        return;
      } else if (action === "select-all-tags") {
        for (const x of storedNames()) armTag(x);
      } else if (action === "stamp-selected") {
        const sel = selection.selected(photos);
        if (sel.length && armed.length) runBatch(sel, [...armed], true);
        return;
      } else if (action === "unstamp-selected") {
        const sel = selection.selected(photos);
        if (sel.length && armed.length) runBatch(sel, [...armed], false);
        return;
      } else if (action === "move-to-collection") {
        const sel = selection.selected(photos);
        if (sel.length && collChoice) moveToCollection(sel, collChoice === "-" ? null : collChoice);
        collChoice = "";
        return;
      } else if (action === "edit-selected") {
        const sel = selection.selected(photos);
        if (sel.length === 1) onEdit(sel[0].id, a);
        return;
      } else if (action === "delete-selected") {
        const sel = selection.selected(photos);
        if (sel.length) onDelete(sel.map((p) => p.id), a);
        return;
      } else if (action === "set-location") {
        const n = selection.selected(photos).length;
        if (n) onSetLocation(n, a);
        return;
      } else if (action === "approve-ai") {
        const list = withAi(selection.selected(photos));
        if (list.length) approve(list);
        return;
      } else if (action === "select-all") {
        selection.selectAll(visible());
      } else if (action === "select-untagged") {
        selection.addUntagged(visible());
      } else if (action === "clear-selection") {
        selection.clear();
      } else if (action === "toggle-palette") {
        collapsed = !collapsed;
      } else if (action === "add-new-tag") {
        commitNewTag(draft, bar.querySelector?.(".tag-new"));
        return;
      } else {
        return;
      }
      render();
      onChange();
      return;
    }
    const chip = e.target.closest?.(".tag-chip");
    if (!chip) return;
    if (chip.dataset?.hashtagOnly === "true") {
      onFilterTag?.(chip.dataset.name);
      render();
      return;
    }
    if (e.shiftKey) toggleArmedRange(chip.dataset.name);
    else {
      toggleArmed(chip.dataset.name);
      anchorName = chip.dataset.name;
    }
    render();
    onChange();
  });

  bar.addEventListener("dblclick", (e) => {
    if (isBusy() || !onRenameTag) return;
    const chip = e.target.closest?.(".tag-chip");
    if (!chip?.dataset?.name || chip.dataset.hashtagOnly === "true" || isTypedNew(chip.dataset.name)) return;
    doubleTap.reset();
    onRenameTag(chip.dataset.name, chip);
  });

  bar.addEventListener("touchstart", (e) => {
    if (e.touches?.length === 1) doubleTap.onTouchStart(e.touches[0]);
    else doubleTap.reset();
  });

  bar.addEventListener("touchend", (e) => {
    if (isBusy() || !onRenameTag || e.changedTouches?.length !== 1) return;
    const chip = e.target.closest?.(".tag-chip");
    if (!chip?.dataset?.name || chip.dataset.hashtagOnly === "true" || isTypedNew(chip.dataset.name)) return;
    if (doubleTap.onTouchEnd(chip.dataset.name, e.changedTouches[0])) {
      e.preventDefault?.();
      toggleArmed(chip.dataset.name);
      render();
      onChange();
      onRenameTag(chip.dataset.name, chip);
    }
  });

  bar.addEventListener("change", (e) => {
    const pick = e.target.closest?.(".coll-pick");
    if (!pick) return;
    collChoice = pick.value;
    // No re-render: keyboard users keep focus on the select while browsing.
    const add = bar.querySelector?.('[data-action="move-to-collection"]');
    if (add) add.disabled = !collChoice;
  });

  bar.addEventListener("input", (e) => {
    const t = e.target.closest?.(".tag-new");
    if (!t) return;
    draft = t.value;
    const pal = bar.querySelector?.(".tag-palette");
    if (pal) pal.innerHTML = paletteChipsHtml();
  });

  bar.addEventListener("keydown", (e) => {
    if (e.key === "F2" && !isBusy() && onRenameTag) {
      const chip = e.target.closest?.(".tag-chip");
      if (chip?.dataset?.name && chip.dataset.hashtagOnly !== "true" && !isTypedNew(chip.dataset.name)) {
        e.preventDefault?.();
        onRenameTag(chip.dataset.name, chip);
        return;
      }
    }
    const input = e.target.closest?.(".tag-new");
    if (!input || (e.key !== "Enter" && e.key !== ",")) return;
    e.preventDefault();
    commitNewTag(input.value, input);
  });

  grid.addEventListener("click", (e) => {
    const closest = (selector) => e.target.closest?.(selector);
    if (closest(".tile-tag-del")) {
      const id = closest(".photo-card")?.dataset.id;
      const tag = closest(".tile-tag")?.dataset.name;
      const photo = photos.find((p) => p.ready && p.id === id);
      if (photo && !isBusy()) runBatch([photo], [tag], false);
      return;
    }
    if (closest("[data-action]")) return;
    if (closest(".photo-select")) {
      const id = closest(".photo-card")?.dataset.id;
      const v = visible();
      selection.toggleAt(
        v,
        v.findIndex((p) => p.id === id),
        e.shiftKey === true,
      );
      render();
      onChange();
      return;
    }
    if (armed.length > 0) {
      const id = closest(".photo-card")?.dataset.id;
      const photo = photos.find((p) => p.ready && p.id === id);
      if (!photo) return;
      const add = !hasAllTags(photo.categories || [], armed);
      enqueueStamp(photo, [...armed], add);
      return;
    }
    const chip = closest(".tile-tag");
    if (chip) {
      selection.addTagged(visible(), chip.dataset.name);
      render();
      onChange();
    }
  });

  return {
    load(ps, catalogTags, collections = []) {
      photos = ps;
      colls = collections;
      collChoice = colls.some((c) => c.id === collChoice) || collChoice === "-" ? collChoice : "";
      const fresh = paletteNames(photos, catalogTags).filter((x) => !isTagHidden(x));
      const same = (list, x) => list.find((n) => foldTag(n) === foldTag(x));
      typedNew = typedNew.filter((x) => same(armed, x) && !same(fresh, x));
      names = [...fresh, ...typedNew];
      tagCounts = new Map();
      hashtagOnly = [];
      for (const t of catalogTags || []) {
        if (!t?.name || isTagHidden(t.name)) continue;
        const k = foldTag(t.name);
        if (typeof t.count === "number") tagCounts.set(k, t.count);
        if (!same(fresh, t.name)) hashtagOnly.push(t);
      }
      armed = armed.filter((x) => same(names, x)).map((x) => same(names, x));
      if (anchorName !== null && !same(names, anchorName)) anchorName = null;
      selection.prune(visible());
      // A queued or running stamp keeps only the names the reloaded palette still spells (a renamed, merged or deleted tag drops out).
      const keepNames = (list) => list.splice(0, list.length, ...list.map((x) => same(names, x)).filter(Boolean));
      for (const list of runningNames) keepNames(list);
      const byId = new Map(photos.map((p) => [p.id, p]));
      for (let i = queue.length - 1; i >= 0; i--) {
        keepNames(queue[i].names);
        const cur = byId.get(queue[i].photo.id);
        if (cur?.ready && queue[i].names.length) queue[i].photo = cur;
        else {
          inFlightIds.delete(queue[i].photo.id);
          queue.splice(i, 1);
        }
      }
      bar.hidden = !photos.some((p) => p.ready) && !hashtagOnly.length;
      render();
      baseline = scopeState();
    },
    // Re-scopes the selection to the visible photos; re-renders only when something the bar shows changed.
    rescope() {
      const pruned = selection.prune(visible());
      if (!baseline) return; // nothing loaded (or reset): there is no bar to refresh
      const now = scopeState();
      if (pruned || now.ids !== baseline.ids || now.untagged !== baseline.untagged) render();
      baseline = now;
    },
    reset() {
      gen += 1;
      photos = [];
      colls = [];
      collChoice = "";
      names = [];
      tagCounts = new Map();
      hashtagOnly = [];
      typedNew = [];
      armed = [];
      anchorName = null;
      doubleTap.reset();
      selection.clear();
      baseline = null;
      queue.length = 0;
      inFlightIds.clear();
      runningNames.clear();
      batchBusy = false;
      queueRunning = false;
      draft = "";
      collapsed = false;
      bar.hidden = true;
      bar.className = "tag-bar";
      bar.innerHTML = "";
    },
    writeCount: () => writes,
    isSelected: (id) => selection.has(id),
    hasArmed: () => armed.length > 0,
    isStamped: (photo) => armed.length > 0 && hasAllTags(photo?.categories || [], armed),
    isStamping: (id) => inFlightIds.has(id),
    clearArmed() {
      armed = [];
      anchorName = null;
      render();
      onChange();
    },
    disarm(name) {
      const f = foldTag(name);
      armed = armed.filter((x) => foldTag(x) !== f);
      if (anchorName !== null && foldTag(anchorName) === f) anchorName = null;
      render();
      onChange();
    },
    refresh() {
      if (!bar.hidden) render();
    },
    // Writes one latitude/longitude pair onto every selected photo; null while another job runs.
    setLocation: async (lat, lng) => (isBusy() ? null : writeLocation(selection.selected(photos), lat, lng)),
  };
}
