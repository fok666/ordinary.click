// ordinary.click — #tag-bar controller: palette, selection clicks, painting

import { createSelection } from "./photo-selection.js";
import { approveAiPhotos, paintTag } from "./tag-paint.js";
import { chipState, countLabel, foldTag, normalizeTagName, paletteNames } from "./tag-rules.js";

export function createTagBar({
  bar,
  grid,
  esc,
  savePhotoTags,
  approveAiTags = async () => ({}),
  afterApprove = async () => {},
  afterWrite,
  onError = () => {},
  onChange,
} = {}) {
  let photos = [];
  let names = [];
  const selection = createSelection();
  let busy = false;
  let draft = "";

  // Selected photos that still carry AI tag suggestions.
  const withAi = (sel) => sel.filter((p) => p.ai_tags?.length);

  function render() {
    const sel = selection.selected(photos);
    const n = sel.length;
    const chips = names
      .map(
        (x) =>
          `<button type="button" class="tag-chip ${chipState(sel, x)}" data-name="${esc(x)}">${esc(x)}</button>`,
      )
      .join("");
    const aiCount = withAi(sel).length;
    const approve = aiCount
      ? `<button type="button" class="ghost sm" data-action="approve-ai">Approve AI tags (${aiCount})</button>`
      : "";
    bar.className = busy ? "tag-bar busy" : "tag-bar";
    bar.innerHTML =
      `<div class="tag-bar-head"><span class="tag-bar-count">${esc(countLabel(n))}</span>` +
      `<button type="button" class="ghost sm" data-action="select-all">Select all</button>` +
      `<button type="button" class="ghost sm" data-action="clear-selection">Clear</button>${approve}</div>` +
      `<div class="tag-palette${n ? "" : " idle"}">${chips}` +
      `<input type="text" class="tag-new" placeholder="+ new tag" aria-label="New tag" value="${esc(draft)}" /></div>`;
  }

  async function paint(sel, name, add) {
    busy = true;
    render();
    let result = { changed: 0, error: null };
    try {
      result = await paintTag({
        photos: sel,
        name,
        add,
        save: savePhotoTags,
        onUpdate: () => onChange(),
      });
      if (result.error) onError(result.error);
    } finally {
      busy = false;
      render();
      onChange();
    }
    if (result.changed > 0) await afterWrite();
  }

  async function approve(list) {
    busy = true;
    render();
    let result = { changed: 0, error: null };
    try {
      result = await approveAiPhotos({
        photos: list,
        approve: approveAiTags,
        onUpdate: () => onChange(),
      });
      if (result.error) onError(result.error);
    } finally {
      busy = false;
      render();
      onChange();
    }
    if (result.changed > 0) await afterApprove();
  }

  bar.addEventListener("click", (e) => {
    const a = e.target.closest?.("[data-action]");
    if (a) {
      if (a.dataset.action === "approve-ai") {
        const list = withAi(selection.selected(photos));
        if (list.length && !busy) approve(list);
        return;
      }
      if (a.dataset.action === "select-all") selection.selectAll(photos);
      else if (a.dataset.action === "clear-selection") selection.clear();
      render();
      onChange();
      return;
    }
    const chip = e.target.closest?.(".tag-chip");
    if (!chip) return;
    const sel = selection.selected(photos);
    if (sel.length && !busy) paint(sel, chip.dataset.name, chipState(sel, chip.dataset.name) !== "on");
  });

  bar.addEventListener("input", (e) => {
    const t = e.target.closest?.(".tag-new");
    if (t) draft = t.value;
  });

  bar.addEventListener("keydown", (e) => {
    const input = e.target.closest?.(".tag-new");
    if (!input || (e.key !== "Enter" && e.key !== ",")) return;
    e.preventDefault();
    if (busy) return;
    const name = normalizeTagName(input.value);
    if (name === null) return;
    const existing = names.find((x) => foldTag(x) === foldTag(name));
    if (existing === undefined) names.push(name);
    const final = existing ?? name;
    input.value = "";
    draft = "";
    const sel = selection.selected(photos);
    if (sel.length) paint(sel, final, true);
    else render();
  });

  grid.addEventListener("click", (e) => {
    const closest = (selector) => e.target.closest?.(selector);
    if (closest(".tile-tag-del")) {
      const id = closest(".photo-card")?.dataset.id;
      const tag = closest(".tile-tag")?.dataset.name;
      const photo = photos.find((p) => p.ready && p.id === id);
      if (photo && !busy) paint([photo], tag, false);
      return;
    }
    const chip = closest(".tile-tag");
    if (chip) {
      selection.addTagged(photos, chip.dataset.name);
      render();
      onChange();
      return;
    }
    if (closest(".photo-select")) {
      const id = closest(".photo-card")?.dataset.id;
      selection.toggleAt(
        photos,
        photos.findIndex((p) => p.id === id),
        e.shiftKey === true,
      );
      render();
      onChange();
    }
  });

  return {
    load(ps, catalogTags) {
      photos = ps;
      names = paletteNames(photos, catalogTags);
      selection.clear();
      busy = false;
      draft = "";
      bar.hidden = !photos.some((p) => p.ready);
      render();
    },
    reset() {
      photos = [];
      names = [];
      selection.clear();
      busy = false;
      draft = "";
      bar.hidden = true;
      bar.className = "tag-bar";
      bar.innerHTML = "";
    },
    isSelected: (id) => selection.has(id),
  };
}
