// Unit tests for site/admin/tag-bar.js: the #tag-bar controller (palette, selection clicks, painting, + new tag, inline remove).
// Run: node --test tests/test_admin_tag_bar.js

import test from "node:test";
import assert from "node:assert/strict";

import { createTagBar } from "../site/admin/tag-bar.js";

const flush = () => new Promise((r) => setImmediate(r));

// Copy of admin.js's esc.
const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

// Plain fake element: listeners + observable innerHTML / className / hidden.
const makeEl = () => ({
  hidden: false,
  className: "tag-bar",
  innerHTML: "",
  listeners: {},
  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  },
  dispatch(type, extra = {}) {
    const event = {
      type,
      target: null,
      shiftKey: false,
      key: undefined,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...extra,
    };
    for (const fn of this.listeners[type] || []) fn(event);
    return event;
  },
});

// Click targets: plain objects whose closest(sel) answers from a map, null otherwise.
const target = (map) => {
  const t = {
    closest: (sel) => (Object.hasOwn(map, sel) ? (map[sel] === "self" ? t : map[sel]) : null),
  };
  return t;
};
const selectBox = (id) => target({ ".photo-select": "self", ".photo-card": { dataset: { id } } });
const tileChip = (id, name) =>
  target({ ".tile-tag": { dataset: { name } }, ".photo-card": { dataset: { id } } });
const tileDel = (id, name) =>
  target({
    ".tile-tag-del": "self",
    ".tile-tag": { dataset: { name } },
    ".photo-card": { dataset: { id } },
  });
const paletteChip = (name) => target({ ".tag-chip": { dataset: { name } } });
const actionBtn = (action) => target({ "[data-action]": { dataset: { action } } });
const tagInput = (value) => {
  const t = { value };
  t.closest = (sel) => (sel === ".tag-new" ? t : null);
  return t;
};

const recorder = () => {
  const f = (...args) => {
    f.calls.push(args);
  };
  f.calls = [];
  return f;
};

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const mk = (id, categories = [], extra = {}) => ({ id, ready: true, categories, ...extra });
const echo = async (id, categories) => ({ categories });

// Builds bar + grid + recording fakes, creates the controller and loads the photos.
const setup = ({ photos, catalogTags = [], respond = echo, barHidden } = {}) => {
  const bar = makeEl();
  const grid = makeEl();
  if (barHidden !== undefined) bar.hidden = barHidden;
  const saves = [];
  const defs = [];
  const savePhotoTags = (id, categories) => {
    saves.push({ id, categories });
    return respond(id, categories, saves.length - 1, defs);
  };
  const afterWrite = recorder();
  const onError = recorder();
  const onChange = recorder();
  const tb = createTagBar({ bar, grid, esc, savePhotoTags, afterWrite, onError, onChange });
  tb.load(photos, catalogTags);
  const pick = (id, extra = {}) => grid.dispatch("click", { target: selectBox(id), ...extra });
  return { bar, grid, tb, saves, defs, afterWrite, onError, onChange, photos, pick };
};

// respond() that hands out one deferred per PUT.
const pending = (id, categories, n, defs) => {
  const d = deferred();
  defs[n] = d;
  return d.promise;
};

const chips = (bar) =>
  [...bar.innerHTML.matchAll(/<button type="button" class="(tag-chip [a-z]+)" data-name="([^"]*)">/g)].map(
    (m) => ({ cls: m[1], name: m[2] }),
  );
const chipClass = (bar, name) => chips(bar).find((c) => c.name === name)?.cls ?? null;
const countText = (bar) => bar.innerHTML.match(/<span class="tag-bar-count">([^<]*)<\/span>/)?.[1] ?? null;

const IDLE = "Select photos, then click a tag to paint it on";

test("load shows the bar with a sorted, deduplicated, canonical-spelling palette", () => {
  const photos = [
    mk("p1", ["nature", "Alpine"], { description: "Pine #sunlight" }),
    mk("p2", ["cafe"]),
  ];
  const { bar } = setup({
    photos,
    catalogTags: [
      { name: "Nature", count: 2 },
      { name: "café", count: 1 },
      { name: "sunlight", count: 1 },
    ],
    barHidden: true,
  });
  assert.equal(bar.hidden, false);
  assert.equal(bar.className, "tag-bar");
  assert.equal(
    bar.innerHTML,
    '<div class="tag-bar-head"><span class="tag-bar-count">Select photos, then click a tag to paint it on</span>' +
      '<button type="button" class="ghost sm" data-action="select-all">Select all</button>' +
      '<button type="button" class="ghost sm" data-action="clear-selection">Clear</button></div>' +
      '<div class="tag-palette idle">' +
      '<button type="button" class="tag-chip off" data-name="Alpine">Alpine</button>' +
      '<button type="button" class="tag-chip off" data-name="café">café</button>' +
      '<button type="button" class="tag-chip off" data-name="Nature">Nature</button>' +
      '<input type="text" class="tag-new" placeholder="+ new tag" aria-label="New tag" value="" /></div>',
  );
});

test("load hides the bar when no photo is ready", () => {
  const { bar } = setup({
    photos: [{ id: "p1", ready: false, processingError: "cannot identify image file", categories: [] }],
    barHidden: false,
  });
  assert.equal(bar.hidden, true);
});

test("clicking a .photo-select toggles selection, the count and the idle palette state", () => {
  const { bar, tb, onChange, pick } = setup({ photos: [mk("p0"), mk("p1")] });
  const before = onChange.calls.length;

  pick("p0");
  assert.equal(tb.isSelected("p0"), true);
  assert.ok(bar.innerHTML.includes('<span class="tag-bar-count">1 photo selected</span>'));
  assert.ok(bar.innerHTML.includes('<div class="tag-palette">'));
  assert.ok(onChange.calls.length > before);

  pick("p0");
  assert.equal(tb.isSelected("p0"), false);
  assert.ok(bar.innerHTML.includes(`<span class="tag-bar-count">${IDLE}</span>`));
  assert.ok(bar.innerHTML.includes('<div class="tag-palette idle">'));
});

test("shift-click selects the inclusive range over ready photos only", () => {
  const photos = [mk("p0"), mk("p1", [], { ready: false }), mk("p2"), mk("p3")];
  const { bar, tb, pick } = setup({ photos });
  pick("p0");
  pick("p3", { shiftKey: true });
  assert.deepEqual(
    ["p0", "p1", "p2", "p3"].map((id) => tb.isSelected(id)),
    [true, false, true, true],
  );
  assert.ok(bar.innerHTML.includes('<span class="tag-bar-count">3 photos selected</span>'));
});

test("Select all, Clear and a later shift-click without an anchor", () => {
  const photos = [mk("p0"), mk("p1", [], { ready: false }), mk("p2")];
  const { bar, tb, pick } = setup({ photos });

  bar.dispatch("click", { target: actionBtn("select-all") });
  assert.deepEqual(
    ["p0", "p1", "p2"].map((id) => tb.isSelected(id)),
    [true, false, true],
  );
  assert.equal(countText(bar), "2 photos selected");

  bar.dispatch("click", { target: actionBtn("clear-selection") });
  assert.deepEqual(
    ["p0", "p1", "p2"].map((id) => tb.isSelected(id)),
    [false, false, false],
  );
  assert.equal(countText(bar), IDLE);

  pick("p2", { shiftKey: true });
  assert.deepEqual(
    ["p0", "p1", "p2"].map((id) => tb.isSelected(id)),
    [false, false, true],
  );
  assert.equal(countText(bar), "1 photo selected");
});

test("chip classes reflect the selection: off, partial and on", () => {
  const photos = [mk("p1", ["Nature", "Alpine"]), mk("p2", ["nature"]), mk("p3", ["café"])];
  const { bar, pick } = setup({ photos });
  pick("p1");
  pick("p2");
  assert.deepEqual(chips(bar), [
    { cls: "tag-chip partial", name: "Alpine" },
    { cls: "tag-chip off", name: "café" },
    { cls: "tag-chip on", name: "Nature" },
  ]);
  assert.ok(!bar.innerHTML.includes("tag-palette idle"));
});

test("a chip click with nothing selected sends nothing", async () => {
  const photos = [mk("p1"), mk("p2", ["Nature"])];
  const { bar, saves, afterWrite, onError } = setup({
    photos,
    catalogTags: [{ name: "Nature", count: 1 }],
  });
  bar.dispatch("click", { target: paletteChip("Nature") });
  await flush();
  assert.equal(saves.length, 0);
  assert.equal(afterWrite.calls.length, 0);
  assert.equal(onError.calls.length, 0);
});

test("a partial chip adds the tag only to photos lacking it, goes busy while pending and keeps the selection", async () => {
  const p1 = mk("p1", ["Nature"]);
  const p2 = mk("p2", ["Alpine"]);
  const { bar, tb, saves, defs, afterWrite, onChange } = setup({
    photos: [p1, p2],
    respond: pending,
  });
  bar.dispatch("click", { target: actionBtn("select-all") });

  bar.dispatch("click", { target: paletteChip("Nature") });
  await flush();
  assert.equal(bar.className, "tag-bar busy");
  assert.deepEqual(saves, [{ id: "p2", categories: ["Alpine", "Nature"] }]);

  const before = onChange.calls.length;
  defs[0]?.resolve({ id: "p2", categories: ["Alpine", "Nature"] });
  await flush();
  assert.equal(bar.className, "tag-bar");
  assert.equal(chipClass(bar, "Nature"), "tag-chip on");
  assert.equal(tb.isSelected("p1"), true);
  assert.equal(tb.isSelected("p2"), true);
  assert.deepEqual(p2.categories, ["Alpine", "Nature"]);
  assert.equal(afterWrite.calls.length, 1);
  assert.ok(onChange.calls.length > before);
});

test("an on chip removes every fold-equal spelling from each selected photo", async () => {
  const p1 = mk("p1", ["Nature", "Alpine"]);
  const p2 = mk("p2", ["nature"]);
  const { bar, tb, saves, afterWrite } = setup({ photos: [p1, p2] });
  bar.dispatch("click", { target: actionBtn("select-all") });

  bar.dispatch("click", { target: paletteChip("Nature") });
  await flush();
  assert.deepEqual(saves, [
    { id: "p1", categories: ["Alpine"] },
    { id: "p2", categories: [] },
  ]);
  assert.equal(chipClass(bar, "Nature"), "tag-chip off");
  assert.equal(tb.isSelected("p1"), true);
  assert.equal(tb.isSelected("p2"), true);
  assert.equal(afterWrite.calls.length, 1);
});

test("a paint whose first PUT fails hands the error to onError and does not refresh the catalog", async () => {
  const p1 = mk("p1");
  const err = Object.assign(new Error("500 Internal Server Error"), { status: 500 });
  const respond = async () => {
    throw err;
  };
  const { bar, saves, onError, afterWrite, pick } = setup({
    photos: [p1],
    catalogTags: [{ name: "Nature", count: 0 }],
    respond,
  });
  pick("p1");

  bar.dispatch("click", { target: paletteChip("Nature") });
  await flush();
  assert.equal(saves.length, 1);
  assert.deepEqual(onError.calls, [[err]]);
  assert.equal(afterWrite.calls.length, 0);
  assert.equal(bar.className, "tag-bar");
});

test("a failed PUT stops the paint, reports the error once, still refreshes after a partial success and keeps the selection", async () => {
  const p1 = mk("p1");
  const p2 = mk("p2");
  const p3 = mk("p3");
  const err = Object.assign(new Error("401 "), { status: 401 });
  const respond = async (id) => {
    if (id === "p1") return { categories: ["Nature"] };
    throw err;
  };
  const { bar, tb, saves, onError, afterWrite, pick } = setup({ photos: [p1, p2, p3], respond });

  bar.dispatch("keydown", { key: "Enter", target: tagInput("Nature") });
  pick("p3");
  pick("p1");
  pick("p2");

  bar.dispatch("click", { target: paletteChip("Nature") });
  await flush();
  assert.deepEqual(saves, [
    { id: "p1", categories: ["Nature"] },
    { id: "p2", categories: ["Nature"] },
  ]);
  assert.equal(onError.calls.length, 1);
  assert.equal(onError.calls[0][0], err);
  assert.equal(onError.calls[0][0].status, 401);
  assert.equal(afterWrite.calls.length, 1);
  assert.equal(bar.className, "tag-bar");
  assert.deepEqual(
    ["p1", "p2", "p3"].map((id) => tb.isSelected(id)),
    [true, true, true],
  );
  assert.equal(chipClass(bar, "Nature"), "tag-chip partial");
});

test("a palette chip click while a paint is in flight starts no second paint", async () => {
  const { bar, saves, defs, pick } = setup({
    photos: [mk("p1"), mk("p2", ["Alpine"])],
    respond: pending,
  });
  pick("p1");
  pick("p2");
  bar.dispatch("click", { target: paletteChip("Alpine") });
  await flush();
  assert.equal(bar.className, "tag-bar busy");
  assert.equal(saves.length, 1);

  bar.dispatch("click", { target: paletteChip("Alpine") });
  await flush();
  assert.equal(saves.length, 1);

  defs[0]?.resolve({ categories: ["Alpine"] });
  await flush();
});

test("a .tile-tag-del click while a paint is in flight starts no second paint", async () => {
  const p1 = mk("p1", ["Nature"]);
  const p2 = mk("p2", ["Alpine"]);
  const { bar, grid, saves, defs, pick } = setup({ photos: [p1, p2], respond: pending });
  pick("p1");
  pick("p2");
  bar.dispatch("click", { target: paletteChip("Alpine") });
  await flush();
  assert.equal(bar.className, "tag-bar busy");
  assert.equal(saves.length, 1);

  grid.dispatch("click", { target: tileDel("p1", "Nature") });
  await flush();
  assert.equal(saves.length, 1);
  assert.deepEqual(p1.categories, ["Nature"]);

  defs[0]?.resolve({ categories: ["Alpine"] });
  await flush();
});

test("Enter in .tag-new strips the #, paints the new tag on the selection and keeps the new chip last", async () => {
  const p1 = mk("p1", ["Nature"]);
  const { bar, saves, afterWrite, pick } = setup({ photos: [p1] });
  pick("p1");

  const input = tagInput("#sunset");
  const event = bar.dispatch("keydown", { key: "Enter", target: input });
  assert.equal(event.defaultPrevented, true);
  assert.equal(input.value, "");

  await flush();
  const list = chips(bar);
  assert.deepEqual(list.at(-1), { cls: "tag-chip on", name: "sunset" });
  assert.ok(
    bar.innerHTML.includes('data-name="sunset">sunset</button><input type="text" class="tag-new"'),
  );
  assert.deepEqual(saves, [{ id: "p1", categories: ["Nature", "sunset"] }]);
  assert.equal(afterWrite.calls.length, 1);
});

test("comma in .tag-new reuses the spelling of a fold-equal chip instead of adding a duplicate", async () => {
  const p1 = mk("p1");
  const p2 = mk("p2", ["Nature"]);
  const { bar, saves, pick } = setup({ photos: [p1, p2] });
  pick("p1");

  const input = tagInput("nature");
  bar.dispatch("keydown", { key: ",", target: input });
  assert.equal(input.value, "");

  await flush();
  assert.deepEqual(
    chips(bar).filter((c) => c.name.toLowerCase() === "nature"),
    [{ cls: "tag-chip on", name: "Nature" }],
  );
  assert.deepEqual(saves, [{ id: "p1", categories: ["Nature"] }]);
});

test("a new tag with nothing selected becomes an off chip appended after the sorted ones and sends nothing", async () => {
  const { bar, saves, afterWrite } = setup({ photos: [mk("p1", ["Zoo"])] });

  const input = tagInput("autumn");
  bar.dispatch("keydown", { key: "Enter", target: input });
  assert.equal(input.value, "");

  await flush();
  assert.deepEqual(chips(bar), [
    { cls: "tag-chip off", name: "Zoo" },
    { cls: "tag-chip off", name: "autumn" },
  ]);
  assert.equal(saves.length, 0);
  assert.equal(afterWrite.calls.length, 0);
});

test("an invalid new tag name keeps the input, adds no chip and sends nothing", async () => {
  const { bar, saves, pick } = setup({ photos: [mk("p1")] });
  pick("p1");
  const chipsBefore = chips(bar).length;

  const bad = tagInput("!!!");
  const tooLong = tagInput("a".repeat(65));
  const e1 = bar.dispatch("keydown", { key: "Enter", target: bad });
  const e2 = bar.dispatch("keydown", { key: "Enter", target: tooLong });
  assert.equal(e1.defaultPrevented, true);
  assert.equal(e2.defaultPrevented, true);

  await flush();
  assert.equal(bad.value, "!!!");
  assert.equal(tooLong.value, "a".repeat(65));
  assert.equal(chips(bar).length, chipsBefore);
  assert.equal(saves.length, 0);
});

test("Enter in .tag-new while a paint is in flight keeps the value and adds nothing", async () => {
  const { bar, saves, defs, pick } = setup({
    photos: [mk("p1"), mk("p2", ["Alpine"])],
    respond: pending,
  });
  pick("p1");
  pick("p2");
  bar.dispatch("click", { target: paletteChip("Alpine") });
  await flush();
  const classWhilePending = bar.className;

  const input = tagInput("sunset");
  const event = bar.dispatch("keydown", { key: "Enter", target: input });
  assert.equal(event.defaultPrevented, true);
  assert.equal(input.value, "sunset");
  assert.equal(chipClass(bar, "sunset"), null);
  assert.equal(saves.length, 1);
  assert.equal(classWhilePending, "tag-bar busy");

  defs[0]?.resolve({ categories: ["Alpine"] });
  await flush();
});

test("typed .tag-new text survives a re-render", () => {
  const { bar, pick } = setup({ photos: [mk("p0")] });
  bar.dispatch("input", { target: tagInput("sun") });
  pick("p0");
  assert.ok(
    bar.innerHTML.includes(
      '<input type="text" class="tag-new" placeholder="+ new tag" aria-label="New tag" value="sun" />',
    ),
  );
});

test("a .tile-tag-del click removes the tag from that photo alone while the selection stays", async () => {
  const p1 = mk("p1", ["Nature", "Alpine"]);
  const p2 = mk("p2", ["Nature"]);
  const { bar, grid, tb, saves, defs, afterWrite, pick } = setup({
    photos: [p1, p2],
    respond: pending,
  });
  pick("p2");

  grid.dispatch("click", { target: tileDel("p1", "Nature") });
  await flush();
  assert.equal(bar.className, "tag-bar busy");
  assert.deepEqual(saves, [{ id: "p1", categories: ["Alpine"] }]);

  defs[0]?.resolve({ categories: ["Alpine"] });
  await flush();
  assert.equal(bar.className, "tag-bar");
  assert.deepEqual(p1.categories, ["Alpine"]);
  assert.equal(tb.isSelected("p1"), false);
  assert.equal(tb.isSelected("p2"), true);
  assert.equal(afterWrite.calls.length, 1);
});

test("a .tile-tag body click adds every ready photo with a fold-equal tag to the selection", async () => {
  const photos = [
    mk("p1", ["Nature"]),
    mk("p2", ["nature"]),
    mk("p3", ["Alpine"]),
    mk("p4", ["Nature"], { ready: false }),
  ];
  const { bar, grid, tb, saves, pick } = setup({ photos });
  pick("p3");

  grid.dispatch("click", { target: tileChip("p1", "Nature") });
  await flush();
  assert.deepEqual(
    ["p1", "p2", "p3", "p4"].map((id) => tb.isSelected(id)),
    [true, true, true, false],
  );
  assert.equal(countText(bar), "3 photos selected");
  assert.equal(saves.length, 0);
});

test("tag names are escaped in chip text and data-name", () => {
  const { bar } = setup({ photos: [mk("p1", ['<b>"x"</b>'])] });
  assert.ok(
    bar.innerHTML.includes(
      '<button type="button" class="tag-chip off" data-name="&lt;b&gt;&quot;x&quot;&lt;/b&gt;">&lt;b&gt;&quot;x&quot;&lt;/b&gt;</button>',
    ),
  );
  assert.ok(!bar.innerHTML.includes("<b>"));
});

test("reset hides and empties the bar and forgets the selection", () => {
  const { bar, tb, pick } = setup({ photos: [mk("p0")], barHidden: false });
  pick("p0");

  tb.reset();
  assert.equal(bar.hidden, true);
  assert.equal(bar.innerHTML, "");
  assert.equal(tb.isSelected("p0"), false);
});

// --- Bulk approve of AI tag suggestions ---------------------------------------------------------

// Like setup(), plus the approve PUT and the post-approve reload.
const setupApprove = ({ photos, approve, afterApprove = recorder() }) => {
  const bar = makeEl();
  const grid = makeEl();
  const saves = [];
  const approved = [];
  const onError = recorder();
  const onChange = recorder();
  const tb = createTagBar({
    bar,
    grid,
    esc,
    savePhotoTags: async (id, categories) => {
      saves.push({ id, categories });
      return { categories };
    },
    approveAiTags: async (id) => {
      approved.push(id);
      return approve ? approve(id) : { categories: [] };
    },
    afterApprove,
    afterWrite: recorder(),
    onError,
    onChange,
  });
  tb.load(photos, []);
  const pick = (id, extra = {}) => grid.dispatch("click", { target: selectBox(id), ...extra });
  const approveBtn = () => bar.dispatch("click", { target: target({ "[data-action]": { dataset: { action: "approve-ai" } } }) });
  return { bar, tb, saves, approved, onError, afterApprove, pick, approveBtn };
};

const approveLabel = (bar) => bar.innerHTML.match(/<button type="button" class="ghost sm" data-action="approve-ai">([^<]*)<\/button>/)?.[1] ?? null;

test("the approve button is absent when no selected photo has AI suggestions", () => {
  const { bar, pick } = setupApprove({ photos: [mk("p1"), mk("p2", [], { ai_tags: [] })] });
  pick("p1");
  pick("p2");
  assert.equal(approveLabel(bar), null);
});

test("the approve button counts only the selected photos that have AI suggestions", () => {
  const photos = [mk("p1", [], { ai_tags: ["sky"] }), mk("p2", [], { ai_tags: ["sea", "sand"] }), mk("p3", [], { ai_tags: ["x"] })];
  const { bar, pick } = setupApprove({ photos });
  pick("p1");
  assert.equal(approveLabel(bar), "Approve AI tags (1)");
  pick("p2");
  assert.equal(approveLabel(bar), "Approve AI tags (2)");
  pick("p3", { shiftKey: false });
  assert.equal(approveLabel(bar), "Approve AI tags (3)");
});

test("the approve button disappears when the selection is cleared", () => {
  const { bar, pick, tb } = setupApprove({ photos: [mk("p1", [], { ai_tags: ["sky"] })] });
  pick("p1");
  assert.equal(approveLabel(bar), "Approve AI tags (1)");
  pick("p1");
  assert.equal(tb.isSelected("p1"), false);
  assert.equal(approveLabel(bar), null);
});

test("approve sends one approveAiTags PUT per selected photo with suggestions, in order, then reloads", async () => {
  const photos = [mk("p1", [], { ai_tags: ["sky"] }), mk("p2"), mk("p3", [], { ai_tags: ["sea"] })];
  const afterApprove = recorder();
  const { bar, approved, saves, pick, approveBtn } = setupApprove({
    photos,
    approve: async (id) => ({ categories: [id] }),
    afterApprove,
  });
  pick("p1");
  pick("p2", { shiftKey: true });
  pick("p3", { shiftKey: true });

  approveBtn();
  await flush();
  await flush();

  assert.deepEqual(approved, ["p1", "p3"]);
  assert.deepEqual(saves, []);
  assert.equal(afterApprove.calls.length, 1);
  assert.equal(bar.className, "tag-bar");
  assert.deepEqual(photos[0].ai_tags, []);
  assert.deepEqual(photos[0].categories, ["p1"]);
  assert.deepEqual(photos[2].categories, ["p3"]);
});

test("approve goes busy while the PUTs are in flight and ignores a second click", async () => {
  const defs = [];
  const { bar, approved, pick, approveBtn } = setupApprove({
    photos: [mk("p1", [], { ai_tags: ["sky"] })],
    approve: () => new Promise((resolve) => defs.push(resolve)),
  });
  pick("p1");
  approveBtn();
  await flush();
  assert.equal(bar.className, "tag-bar busy");
  approveBtn();
  await flush();
  assert.deepEqual(approved, ["p1"]);
  defs[0]({ categories: ["sky"] });
  await flush();
  await flush();
  assert.equal(bar.className, "tag-bar");
});

test("a failed approve reports the error once, still reloads after a partial success and keeps the selection", async () => {
  const err = Object.assign(new Error("500 Internal Server Error"), { status: 500 });
  const afterApprove = recorder();
  const { tb, onError, approved, pick, approveBtn } = setupApprove({
    photos: [mk("p1", [], { ai_tags: ["sky"] }), mk("p2", [], { ai_tags: ["sea"] }), mk("p3", [], { ai_tags: ["sun"] })],
    approve: async (id) => {
      if (id === "p2") throw err;
      return { categories: [id] };
    },
    afterApprove,
  });
  pick("p1");
  pick("p2", { shiftKey: true });
  pick("p3", { shiftKey: true });

  approveBtn();
  await flush();
  await flush();

  assert.deepEqual(approved, ["p1", "p2"]);
  assert.equal(onError.calls.length, 1);
  assert.equal(onError.calls[0][0], err);
  assert.equal(afterApprove.calls.length, 1);
  assert.equal(tb.isSelected("p3"), true);
});
