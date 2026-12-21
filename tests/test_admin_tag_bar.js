// Unit tests for site/admin/tag-bar.js: inverted stamp palette, click-to-stamp queue, bulk actions, + new tag, collapse, inline remove.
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
  querySelector(sel) {
    if (sel === ".tag-palette") return this._palette || null;
    if (sel === ".tag-new") return this._input || null;
    return null;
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
const cardBody = (id) => target({ ".photo-card": { dataset: { id } } });
const cardAction = (id, action) =>
  target({ "[data-action]": { dataset: { action } }, ".photo-card": { dataset: { id } } });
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
const setup = ({ photos, catalogTags = [], collections, respond = echo, barHidden, onError: customOnError, saveCollection, visible, rescopeOnChange = false } = {}) => {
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
  const onError = customOnError || recorder();
  let tb;
  const onChange = rescopeOnChange
    ? (...args) => {
        onChange.calls.push(args);
        tb.rescope();
      }
    : recorder();
  if (rescopeOnChange) onChange.calls = [];
  const afterCollectionWrite = recorder();
  const collSaves = [];
  const savePhotoCollection = (id, cid) => {
    collSaves.push([id, cid]);
    return saveCollection ? saveCollection(id, cid) : Promise.resolve({});
  };
  tb = createTagBar({ bar, grid, esc, savePhotoTags, savePhotoCollection, afterWrite, afterCollectionWrite, onError, onChange, visible });
  tb.load(photos, catalogTags, collections);
  const pick = (id, extra = {}) => grid.dispatch("click", { target: selectBox(id), ...extra });
  const arm = (name) => bar.dispatch("click", { target: paletteChip(name) });
  const clickCard = (id) => grid.dispatch("click", { target: cardBody(id) });
  return { bar, grid, tb, saves, defs, afterWrite, onError, onChange, photos, pick, arm, clickCard, collSaves, afterCollectionWrite };
};

const pending = (id, categories, n, defs) => {
  const d = deferred();
  defs[n] = d;
  return d.promise;
};

const chips = (bar) =>
  [...bar.innerHTML.matchAll(/<button type="button" class="(tag-chip [a-z]+)" data-name="([^"]*)" aria-pressed="(true|false)"/g)].map(
    (m) => ({ cls: m[1], name: m[2], pressed: m[3] }),
  );
const chipClass = (bar, name) => chips(bar).find((c) => c.name === name)?.cls ?? null;
const countText = (bar) => bar.innerHTML.match(/<span class="tag-bar-count">([^<]*)<\/span>/)?.[1] ?? null;

const IDLE = "Select tags, then click photos to stamp";

test("load shows the bar with live sorted, deduplicated, canonical-spelling chips, Hide tags and no idle class", () => {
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
  assert.ok(!bar.innerHTML.includes("tag-palette idle"));
  assert.equal(countText(bar), IDLE);
  assert.deepEqual(chips(bar), [
    { cls: "tag-chip off", name: "Alpine", pressed: "false" },
    { cls: "tag-chip off", name: "café", pressed: "false" },
    { cls: "tag-chip off", name: "Nature", pressed: "false" },
  ]);
  assert.ok(bar.innerHTML.includes('data-action="add-new-tag">+ Add</button>'));
  assert.ok(bar.innerHTML.includes('data-action="toggle-palette" aria-expanded="true">Hide tags</button>'));
  assert.ok(bar.innerHTML.includes('data-action="select-all">Select all</button>'));
  assert.ok(!bar.innerHTML.includes('data-action="clear-selection"'));
});

test("load hides the bar when no photo is ready", () => {
  const { bar } = setup({
    photos: [{ id: "p1", ready: false, processingError: "cannot identify image file", categories: [] }],
    barHidden: false,
  });
  assert.equal(bar.hidden, true);
});

test("clicking chips arms multiple tags without sending PUTs; clicking a photo stamps all armed tags in one PUT", async () => {
  const p1 = mk("p1", ["Alpine"]);
  const p2 = mk("p2", ["Nature"]);
  const { bar, tb, saves, afterWrite, arm, clickCard } = setup({ photos: [p1, p2] });

  arm("Alpine");
  arm("Nature");
  await flush();
  assert.equal(saves.length, 0);
  assert.equal(tb.hasArmed(), true);
  assert.equal(countText(bar), "2 tags armed — click photos to stamp");
  assert.equal(chipClass(bar, "Alpine"), "tag-chip on");
  assert.equal(chipClass(bar, "Nature"), "tag-chip on");
  assert.ok(bar.innerHTML.includes('data-action="clear-armed">Clear tags</button>'));
  assert.equal(tb.isStamped(p1), false);

  clickCard("p1");
  await flush();
  assert.deepEqual(saves, [{ id: "p1", categories: ["Alpine", "Nature"] }]);
  assert.equal(tb.isStamped(p1), true);
  assert.equal(afterWrite.calls.length, 1);

  // Clicking a card that already holds all armed tags removes them in one PUT
  clickCard("p1");
  await flush();
  assert.deepEqual(saves[1], { id: "p1", categories: [] });
  assert.equal(tb.isStamped(p1), false);
  assert.equal(afterWrite.calls.length, 2);
});

test("clicking Edit or Delete ([data-action]) on a card does not stamp even when tags are armed", async () => {
  const { grid, saves, arm } = setup({ photos: [mk("p1", ["Alpine"])] });
  arm("Alpine");
  grid.dispatch("click", { target: cardAction("p1", "edit-photo") });
  grid.dispatch("click", { target: cardAction("p1", "delete-photo") });
  await flush();
  assert.equal(saves.length, 0);
});

test("rapid clicks on two cards queue sequentially, mark cards stamping, ignore double-click in flight, and call afterWrite once", async () => {
  const p1 = mk("p1", ["Alpine"]);
  const p2 = mk("p2", ["Nature"]);
  const { bar, tb, saves, defs, afterWrite, arm, clickCard } = setup({ photos: [p1, p2], respond: pending });
  arm("Alpine");
  arm("Nature");

  clickCard("p1");
  clickCard("p1"); // ignored while in flight
  clickCard("p2");
  await flush();

  assert.equal(bar.className, "tag-bar busy");
  assert.equal(tb.isStamping("p1"), true);
  assert.equal(tb.isStamping("p2"), true);
  assert.deepEqual(saves, [{ id: "p1", categories: ["Alpine", "Nature"] }]);

  defs[0].resolve({ categories: ["Alpine", "Nature"] });
  await flush();
  assert.equal(tb.isStamping("p1"), false);
  assert.equal(tb.isStamping("p2"), true);
  assert.deepEqual(saves[1], { id: "p2", categories: ["Nature", "Alpine"] });

  defs[1].resolve({ categories: ["Nature", "Alpine"] });
  await flush();
  assert.equal(bar.className, "tag-bar");
  assert.equal(tb.isStamping("p2"), false);
  assert.equal(afterWrite.calls.length, 1);
});

test("a photo at the 25-tag cap is skipped on click-to-stamp without busy state or PUT", async () => {
  const full = Array.from({ length: 25 }, (_, i) => `t${i + 1}`);
  const { bar, saves, arm, clickCard } = setup({
    photos: [mk("p1", full), mk("p2", ["Extra"])],
  });
  arm("Extra");
  clickCard("p1");
  await flush();
  assert.equal(saves.length, 0);
  assert.equal(bar.className, "tag-bar");
});

test("a queued stamp failure stops the queue, reports the error once, refreshes after partial success and keeps armed tags", async () => {
  const err = Object.assign(new Error("500 Internal Server Error"), { status: 500 });
  const respond = async (id) => {
    if (id === "p1") return { categories: ["Alpine"] };
    throw err;
  };
  const { tb, saves, onError, afterWrite, arm, clickCard } = setup({
    photos: [mk("p1"), mk("p2"), mk("p3")],
    catalogTags: [{ name: "Alpine", count: 0 }],
    respond,
  });
  arm("Alpine");

  clickCard("p1");
  clickCard("p2");
  clickCard("p3");
  await flush();
  await flush();

  assert.deepEqual(saves.map((s) => s.id), ["p1", "p2"]);
  assert.equal(onError.calls.length, 1);
  assert.equal(onError.calls[0][0], err);
  assert.equal(afterWrite.calls.length, 1);
  assert.equal(tb.hasArmed(), true);
  assert.equal(tb.isStamping("p3"), false);
});

test("a failed first stamp reports the error once and skips afterWrite", async () => {
  const err = new Error("500");
  const { bar, onError, afterWrite, arm, clickCard } = setup({
    photos: [mk("p1", ["Alpine"]), mk("p2")],
    respond: async () => {
      throw err;
    },
  });
  arm("Alpine");
  clickCard("p2");
  await flush();
  assert.deepEqual(onError.calls, [[err]]);
  assert.equal(afterWrite.calls.length, 0);
  assert.equal(bar.className, "tag-bar");
});

test("a 401 reset inside onError prevents repainting over the cleared bar", async () => {
  let tb;
  const bar = makeEl();
  const grid = makeEl();
  const onChange = recorder();
  const afterWrite = recorder();
  const err = Object.assign(new Error("401"), { status: 401 });
  tb = createTagBar({
    bar,
    grid,
    esc,
    savePhotoTags: async () => {
      throw err;
    },
    afterWrite,
    onError: () => tb.reset(),
    onChange,
  });
  tb.load([mk("p1", ["Alpine"]), mk("p2")], []);
  bar.dispatch("click", { target: paletteChip("Alpine") });
  const changesBefore = onChange.calls.length;
  grid.dispatch("click", { target: cardBody("p2") });
  await flush();
  await flush();
  assert.equal(bar.hidden, true);
  assert.equal(bar.innerHTML, "");
  assert.equal(afterWrite.calls.length, 0);
  assert.equal(onChange.calls.length, changesBefore + 1); // only the initial queue-start render
});

test("typing in .tag-new live-filters .tag-palette without re-rendering bar.innerHTML", () => {
  const { bar } = setup({ photos: [mk("p1", ["Alpine", "Nature", "café"])] });
  const pal = { innerHTML: "" };
  bar._palette = pal;
  const before = bar.innerHTML;

  bar.dispatch("input", { target: tagInput("ca") });
  assert.equal(bar.innerHTML, before);
  assert.ok(pal.innerHTML.includes('data-name="café"'));
  assert.ok(!pal.innerHTML.includes('data-name="Alpine"'));
  assert.ok(!pal.innerHTML.includes('data-name="Nature"'));
});

test("Enter, comma, and + Add in .tag-new create and arm the tag without sending a PUT", async () => {
  const { bar, saves, afterWrite, tb } = setup({ photos: [mk("p1", ["Nature"])] });

  const input1 = tagInput("#sunset");
  const e1 = bar.dispatch("keydown", { key: "Enter", target: input1 });
  assert.equal(e1.defaultPrevented, true);
  assert.equal(input1.value, "");
  assert.equal(chipClass(bar, "sunset"), "tag-chip on");
  assert.equal(saves.length, 0);

  // Comma reuses fold-equal spelling and arms it without duplicating
  const input2 = tagInput("nature");
  bar.dispatch("keydown", { key: ",", target: input2 });
  assert.equal(input2.value, "");
  assert.equal(chips(bar).filter((c) => c.name.toLowerCase() === "nature").length, 1);
  assert.equal(chipClass(bar, "Nature"), "tag-chip on");
  assert.equal(saves.length, 0);

  // + Add button commits current draft
  bar.dispatch("input", { target: tagInput("dawn") });
  const inputRef = { value: "dawn" };
  bar._input = inputRef;
  bar.dispatch("click", { target: actionBtn("add-new-tag") });
  assert.equal(inputRef.value, "");
  assert.equal(chipClass(bar, "dawn"), "tag-chip on");
  assert.equal(tb.hasArmed(), true);
  assert.equal(saves.length, 0);
  assert.equal(afterWrite.calls.length, 0);
});

test("an invalid new tag name keeps the input, adds no chip and arms nothing", () => {
  const { bar, tb } = setup({ photos: [mk("p1")] });
  const bad = tagInput("!!!");
  const tooLong = tagInput("a".repeat(65));
  const e1 = bar.dispatch("keydown", { key: "Enter", target: bad });
  const e2 = bar.dispatch("keydown", { key: "Enter", target: tooLong });
  assert.equal(e1.defaultPrevented, true);
  assert.equal(e2.defaultPrevented, true);
  assert.equal(bad.value, "!!!");
  assert.equal(tooLong.value, "a".repeat(65));
  assert.equal(chips(bar).length, 0);
  assert.equal(tb.hasArmed(), false);
});

test("Hide tags collapses the palette and shows armed tags in .tag-armed-strip where clicking disarms them", () => {
  const { bar, arm } = setup({ photos: [mk("p1", ["Alpine", "Nature", "City"])] });
  arm("Alpine");
  arm("City");

  bar.dispatch("click", { target: actionBtn("toggle-palette") });
  assert.equal(bar.className, "tag-bar collapsed");
  assert.ok(bar.innerHTML.includes('aria-expanded="false">Show tags</button>'));
  assert.ok(!bar.innerHTML.includes("tag-palette-wrap"));
  assert.ok(bar.innerHTML.includes('class="tag-armed-strip"'));
  assert.ok(bar.innerHTML.includes('data-name="Alpine"'));
  assert.ok(bar.innerHTML.includes('data-name="City"'));
  assert.ok(!bar.innerHTML.includes('data-name="Nature"'));

  // Clicking a chip in the armed strip disarms it
  arm("Alpine");
  assert.ok(!bar.innerHTML.includes('data-name="Alpine"'));
  assert.ok(bar.innerHTML.includes('data-name="City"'));

  // Disarming the last tag hides the strip
  arm("City");
  assert.ok(!bar.innerHTML.includes("tag-armed-strip"));

  // Expanding restores palette wrap
  bar.dispatch("click", { target: actionBtn("toggle-palette") });
  assert.equal(bar.className, "tag-bar");
  assert.ok(bar.innerHTML.includes("tag-palette-wrap"));
});

test("Clear tags disarms every tag while keeping the photo selection", () => {
  const { bar, tb, arm, pick } = setup({ photos: [mk("p1", ["Alpine"])] });
  pick("p1");
  arm("Alpine");
  assert.equal(countText(bar), "1 tag armed · 1 photo selected");

  bar.dispatch("click", { target: actionBtn("clear-armed") });
  assert.equal(tb.hasArmed(), false);
  assert.equal(tb.isSelected("p1"), true);
  assert.equal(countText(bar), "1 photo selected");
});

test("Stamp selected and Remove from selected act in batch using one PUT per changed photo", async () => {
  const p1 = mk("p1", ["Alpine"]);
  const p2 = mk("p2", ["Nature"]);
  const { bar, saves, afterWrite, arm, pick } = setup({ photos: [p1, p2] });
  pick("p1");
  pick("p2");
  arm("Alpine");
  arm("Nature");

  assert.ok(bar.innerHTML.includes('data-action="stamp-selected">Stamp selected (2)</button>'));
  bar.dispatch("click", { target: actionBtn("stamp-selected") });
  await flush();
  await flush();

  assert.deepEqual(saves, [
    { id: "p1", categories: ["Alpine", "Nature"] },
    { id: "p2", categories: ["Nature", "Alpine"] },
  ]);
  assert.equal(afterWrite.calls.length, 1);
  // Now every selected photo has all armed tags -> button flips to Remove from selected
  assert.ok(bar.innerHTML.includes('data-action="unstamp-selected">Remove from selected (2)</button>'));

  bar.dispatch("click", { target: actionBtn("unstamp-selected") });
  await flush();
  await flush();
  assert.deepEqual(saves.slice(2), [
    { id: "p1", categories: [] },
    { id: "p2", categories: [] },
  ]);
  assert.equal(afterWrite.calls.length, 2);
});

test("clicking a .photo-select toggles selection, shift-click selects range, Select all and Clear selection work", () => {
  const photos = [mk("p0"), mk("p1", [], { ready: false }), mk("p2"), mk("p3")];
  const { bar, tb, pick } = setup({ photos });
  pick("p0");
  assert.equal(tb.isSelected("p0"), true);
  assert.equal(countText(bar), "1 photo selected");
  assert.ok(bar.innerHTML.includes('data-action="clear-selection">Clear selection</button>'));

  pick("p3", { shiftKey: true });
  assert.deepEqual(
    ["p0", "p1", "p2", "p3"].map((id) => tb.isSelected(id)),
    [true, false, true, true],
  );
  assert.equal(countText(bar), "3 photos selected");

  bar.dispatch("click", { target: actionBtn("clear-selection") });
  assert.equal(countText(bar), IDLE);

  bar.dispatch("click", { target: actionBtn("select-all") });
  assert.deepEqual(
    ["p0", "p1", "p2", "p3"].map((id) => tb.isSelected(id)),
    [true, false, true, true],
  );
});

test("a .tile-tag body click selects tagged photos when idle, and stamps the card when tags are armed", async () => {
  const photos = [
    mk("p1", ["Nature"]),
    mk("p2", ["nature"]),
    mk("p3", ["Alpine"]),
  ];
  const { grid, tb, saves, arm } = setup({ photos });
  grid.dispatch("click", { target: tileChip("p1", "Nature") });
  assert.deepEqual(
    ["p1", "p2", "p3"].map((id) => tb.isSelected(id)),
    [true, true, false],
  );
  assert.equal(saves.length, 0);

  arm("Alpine");
  grid.dispatch("click", { target: tileChip("p1", "Nature") });
  await flush();
  assert.deepEqual(saves, [{ id: "p1", categories: ["Nature", "Alpine"] }]);
});

test("a .tile-tag-del click removes the tag from that photo alone while selection and armed tags stay", async () => {
  const p1 = mk("p1", ["Nature", "Alpine"]);
  const p2 = mk("p2", ["Nature"]);
  const { bar, grid, tb, saves, defs, afterWrite, pick, arm } = setup({
    photos: [p1, p2],
    respond: pending,
  });
  pick("p2");
  arm("Alpine");

  grid.dispatch("click", { target: tileDel("p1", "Nature") });
  await flush();
  assert.equal(bar.className, "tag-bar busy");
  assert.deepEqual(saves, [{ id: "p1", categories: ["Alpine"] }]);

  // Palette click while busy is ignored
  arm("Nature");
  assert.equal(saves.length, 1);

  defs[0].resolve({ categories: ["Alpine"] });
  await flush();
  assert.equal(bar.className, "tag-bar");
  assert.deepEqual(p1.categories, ["Alpine"]);
  assert.equal(tb.isSelected("p2"), true);
  assert.equal(tb.hasArmed(), true);
  assert.equal(afterWrite.calls.length, 1);
});

test("tag names are escaped in chip text and data-name", () => {
  const { bar } = setup({ photos: [mk("p1", ['<b>"x"</b>'])] });
  assert.ok(
    bar.innerHTML.includes(
      '<button type="button" class="tag-chip off" data-name="&lt;b&gt;&quot;x&quot;&lt;/b&gt;" aria-pressed="false">&lt;b&gt;&quot;x&quot;&lt;/b&gt;</button>',
    ),
  );
  assert.ok(!bar.innerHTML.includes("<b>"));
});

test("reset hides and empties the bar and forgets armed tags and selection", () => {
  const { bar, tb, pick, arm } = setup({ photos: [mk("p0", ["Alpine"])], barHidden: false });
  pick("p0");
  arm("Alpine");

  tb.reset();
  assert.equal(bar.hidden, true);
  assert.equal(bar.innerHTML, "");
  assert.equal(tb.isSelected("p0"), false);
  assert.equal(tb.hasArmed(), false);
});

// --- Bulk approve of AI tag suggestions ---------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Add to collection
// ---------------------------------------------------------------------------
const COLLS = [
  { id: "c1", title: "Summer <2024>" },
  { id: "c2", title: "Alps" },
];
const collPick = (value) => {
  const t = { value };
  t.closest = (sel) => (sel === ".coll-pick" ? t : null);
  return t;
};

const addBtn = '<button type="button" class="ghost sm" data-action="move-to-collection"';
const choose = (bar, value) => bar.dispatch("change", { target: collPick(value) });
const add = (bar) => bar.dispatch("click", { target: actionBtn("move-to-collection") });

test("the collection picker appears only with a selection and collections, escaped, with a check for the shared one", () => {
  const photos = [mk("p1", [], { collectionId: "c2" }), mk("p2", [], { collectionId: "c2" })];
  const { bar, pick } = setup({ photos, collections: COLLS });
  assert.ok(!bar.innerHTML.includes("coll-pick"));
  pick("p1");
  pick("p2");
  assert.ok(bar.innerHTML.includes('<select class="coll-pick" aria-label="Collection for selected photos">'));
  assert.ok(bar.innerHTML.includes('<option value="c1">Summer &lt;2024&gt;</option>'));
  assert.ok(bar.innerHTML.includes('<option value="c2">Alps \u2713</option>'));
  assert.ok(bar.innerHTML.includes('<option value="-">Remove from collection</option>'));
  assert.ok(bar.innerHTML.includes(`${addBtn} disabled>Add</button>`));

  const none = setup({ photos: [mk("p1")], collections: [] });
  none.pick("p1");
  assert.ok(!none.bar.innerHTML.includes("coll-pick"));
});

test("choosing in the select writes nothing (arrow keys fire change); Add moves only photos not already there", async () => {
  const photos = [mk("p1", [], { collectionId: "c1" }), mk("p2"), mk("p3")];
  const { bar, pick, collSaves, afterCollectionWrite, afterWrite } = setup({ photos, collections: COLLS });
  pick("p1");
  pick("p2");
  choose(bar, "c2");
  choose(bar, "c1");
  await flush();
  assert.deepEqual(collSaves, []);
  add(bar);
  await flush();
  assert.deepEqual(collSaves, [["p2", "c1"]]);
  assert.equal(photos[1].collectionId, "c1");
  assert.equal(photos[2].collectionId, undefined);
  assert.equal(afterCollectionWrite.calls.length, 1);
  assert.equal(afterWrite.calls.length, 0);
  assert.equal(bar.className, "tag-bar");
  assert.ok(bar.innerHTML.includes(`${addBtn} disabled>Add</button>`), "choice resets after Add");
});

test("Remove from collection clears it; Add with the placeholder does nothing", async () => {
  const photos = [mk("p1", [], { collectionId: "c1" }), mk("p2")];
  const { bar, pick, collSaves } = setup({ photos, collections: COLLS });
  pick("p1");
  pick("p2");
  choose(bar, "");
  add(bar);
  await flush();
  assert.deepEqual(collSaves, []);
  choose(bar, "-");
  add(bar);
  await flush();
  assert.deepEqual(collSaves, [["p1", null]]);
  assert.ok(!("collectionId" in photos[0]));
});

test("a failed collection PUT reports the error as a collection failure and skips afterCollectionWrite", async () => {
  const err = new Error("boom");
  const photos = [mk("p1"), mk("p2")];
  const { bar, pick, onError, afterCollectionWrite, collSaves } = setup({
    photos,
    collections: COLLS,
    saveCollection: () => Promise.reject(err),
  });
  pick("p1");
  pick("p2");
  choose(bar, "c2");
  add(bar);
  await flush();
  assert.deepEqual(collSaves, [["p1", "c2"]]);
  assert.deepEqual(onError.calls, [[err, "collection"]]);
  assert.equal(afterCollectionWrite.calls.length, 0);
  assert.equal(bar.className, "tag-bar");
});

test("load keeps the photos that survive selected and drops the rest", () => {
  const { bar, tb, pick } = setup({ photos: [mk("p0"), mk("p1"), mk("p2")] });
  pick("p0");
  pick("p2");

  tb.load([mk("p0"), mk("p2")], []);

  assert.equal(tb.isSelected("p0"), true);
  assert.equal(tb.isSelected("p2"), true);
  assert.equal(countText(bar), "2 photos selected");
});

test("load drops a selected photo that is no longer ready", () => {
  const { tb, pick } = setup({ photos: [mk("p0"), mk("p2")] });
  pick("p0");
  pick("p2");

  tb.load([mk("p0"), { id: "p2", ready: false, categories: [] }], []);

  assert.equal(tb.isSelected("p0"), true);
  assert.equal(tb.isSelected("p2"), false);
});

test("load keeps Hide tags (collapsed)", () => {
  const { bar, tb } = setup({ photos: [mk("p0")] });
  bar.dispatch("click", { target: actionBtn("toggle-palette") });

  tb.load([mk("p0")], []);

  assert.ok(bar.className.includes("collapsed"));
});

test("load keeps the typed .tag-new draft", () => {
  const { bar, tb } = setup({ photos: [mk("p0")] });
  bar.dispatch("input", { target: tagInput("nat") });

  tb.load([mk("p0")], []);

  assert.ok(bar.innerHTML.includes('value="nat"'));
});

test("load keeps an armed stored tag that is still in the palette, spelled as the palette spells it", () => {
  const { bar, tb } = setup({ photos: [mk("p0", ["Nature"])] });
  bar.dispatch("click", { target: paletteChip("nature") });
  assert.equal(tb.hasArmed(), true);

  tb.load([mk("p0", ["Nature"])], []);

  assert.equal(tb.hasArmed(), true);
  assert.equal(chipClass(bar, "Nature"), "tag-chip on");
  assert.equal(chips(bar).length, 1);
});

test("load drops an armed stored tag that vanished (renamed or deleted)", () => {
  const { bar, tb } = setup({ photos: [mk("p0", ["Old"])] });
  bar.dispatch("click", { target: paletteChip("Old") });

  tb.load([mk("p0", ["New"])], []);

  assert.equal(tb.hasArmed(), false);
  assert.ok(!bar.innerHTML.includes('data-name="Old"'));
  assert.equal(chipClass(bar, "New"), "tag-chip off");
});

test("load keeps an armed new tag that no photo carries yet", () => {
  const { bar, tb } = setup({ photos: [mk("p0", ["Alpine"])] });
  bar.dispatch("keydown", { key: "Enter", target: tagInput("autumn") });

  tb.load([mk("p0", ["Alpine"])], []);

  assert.equal(tb.hasArmed(), true);
  assert.equal(chipClass(bar, "autumn"), "tag-chip on");
});

test("load drops a typed new tag once it is disarmed", () => {
  const { bar, tb } = setup({ photos: [mk("p0", ["Alpine"])] });
  bar.dispatch("keydown", { key: "Enter", target: tagInput("autumn") });
  bar.dispatch("click", { target: paletteChip("autumn") });

  tb.load([mk("p0", ["Alpine"])], []);

  assert.ok(!bar.innerHTML.includes('data-name="autumn"'));
});

test("load drops a typed new tag once a photo carries it, and keeps one chip for it", () => {
  const { bar, tb } = setup({ photos: [mk("p0", ["Alpine"])] });
  bar.dispatch("keydown", { key: "Enter", target: tagInput("autumn") });

  tb.load([mk("p0", ["autumn"])], []);

  assert.equal(chips(bar).filter((c) => c.name === "autumn").length, 1);
  assert.equal(chipClass(bar, "autumn"), "tag-chip on");
  assert.equal(tb.hasArmed(), true);
});

test("a reload during a batch keeps busy and refuses a second run", async () => {
  const d = deferred();
  const { bar, tb, saves, pick, arm } = setup({
    photos: [mk("p0"), mk("p1"), mk("p2", ["Alpine"])],
    respond: (id) => (id === "p0" ? d.promise : echo(id)),
  });
  pick("p0");
  pick("p1");
  arm("Alpine");
  bar.dispatch("click", { target: actionBtn("stamp-selected") });
  assert.equal(saves.length, 1);

  tb.load([mk("p0"), mk("p1"), mk("p2", ["Alpine"])], []);
  assert.ok(bar.className.includes("busy"));
  bar.dispatch("click", { target: actionBtn("stamp-selected") });
  assert.equal(saves.length, 1);

  d.resolve({ categories: ["Alpine"] });
  await flush();
  await flush();
  assert.ok(!bar.className.includes("busy"));
  assert.deepEqual(
    saves.map((s) => s.id),
    ["p0", "p1"],
  );
});

test("a late reply after a reload updates the reloaded photo object", async () => {
  const d = deferred();
  const { tb, pick, arm, bar } = setup({
    photos: [mk("p0"), mk("p2", ["Alpine"])],
    respond: () => d.promise,
  });
  pick("p0");
  arm("Alpine");
  bar.dispatch("click", { target: actionBtn("stamp-selected") });
  const freshP0 = mk("p0");

  tb.load([freshP0, mk("p2", ["Alpine"])], []);
  d.resolve({ categories: ["Alpine"] });
  await flush();
  await flush();

  assert.deepEqual(freshP0.categories, ["Alpine"]);
  assert.equal(bar.className.includes("busy"), false);
});

test("a queued job for a photo removed by a reload is dropped and the others use the reloaded object", async () => {
  const d = deferred();
  const { saves, tb, arm, bar, clickCard } = setup({
    photos: [mk("p0"), mk("p1"), mk("p2", ["Alpine"]), mk("p3")],
    respond: (id) => (id === "p0" ? d.promise : echo(id)),
  });
  arm("Alpine");
  clickCard("p0");
  clickCard("p3");
  clickCard("p1");
  assert.equal(saves.length, 1);

  const freshP1 = mk("p1", ["Zebra"]);
  tb.load([freshP1, mk("p2", ["Alpine"])], []);
  d.resolve({ categories: ["Alpine"] });
  await flush();
  await flush();
  await flush();

  assert.deepEqual(
    saves.map((s) => s.id),
    ["p0", "p1"],
  );
  assert.deepEqual(saves[1].categories, ["Zebra", "Alpine"]);
  assert.deepEqual(freshP1.categories, ["Zebra", "Alpine"]);
  assert.equal(bar.className.includes("busy"), false);
});

test("reset still wipes everything and a late reply after reset changes nothing", async () => {
  const d = deferred();
  const { bar, tb, pick, arm, afterWrite } = setup({
    photos: [mk("p0"), mk("p2", ["Alpine"])],
    respond: () => d.promise,
  });
  pick("p0");
  arm("Alpine");
  bar.dispatch("click", { target: actionBtn("stamp-selected") });

  tb.reset();
  d.resolve({ categories: ["Alpine"] });
  await flush();
  await flush();

  assert.equal(bar.hidden, true);
  assert.equal(bar.innerHTML, "");
  assert.equal(bar.className, "tag-bar");
  assert.equal(afterWrite.calls.length, 0);
});

test("R13/D10: a queued stamp drops a tag name that a reload renamed away, and never re-creates it", async () => {
  // GIVEN "Old" armed, p0 stamping (PUT held) and p1 queued behind it with ["Old"]
  const d = deferred();
  let n = 0;
  const { tb, saves, pick, arm, clickCard } = setup({
    photos: [mk("p0"), mk("p1"), mk("keep", ["Old"])],
    catalogTags: ["Old"],
    respond: (id, categories) => (n++ === 0 ? d.promise : echo(id, categories)),
  });
  arm("Old");
  clickCard("p0");
  clickCard("p1");

  // WHEN a reload renames Old to New before the held PUT resolves
  tb.load([mk("p0", ["New"]), mk("p1", ["New"]), mk("keep", ["New"])], ["New"]);
  d.resolve({ categories: ["Old"] });
  await flush();
  await flush();

  // THEN only p0's PUT was sent: p1's job lost its only name and nothing re-creates Old
  assert.deepEqual(
    saves.map((s) => s.id),
    ["p0"],
  );
});

test("R13/D10: an in-flight batch stops stamping a tag name that a reload renamed away", async () => {
  // GIVEN "Old" armed and a stamp of p0 and p1 whose first PUT is held
  const d = deferred();
  let n = 0;
  const { tb, saves, pick, arm, bar } = setup({
    photos: [mk("p0"), mk("p1"), mk("keep", ["Old"])],
    catalogTags: ["Old"],
    respond: (id, categories) => (n++ === 0 ? d.promise : echo(id, categories)),
  });
  pick("p0");
  pick("p1");
  arm("Old");
  bar.dispatch("click", { target: actionBtn("stamp-selected") });

  // WHEN a reload renames Old to New while the batch is still writing
  tb.load([mk("p0", ["New"]), mk("p1", ["New"]), mk("keep", ["New"])], ["New"]);
  d.resolve({ categories: ["Old"] });
  await flush();
  await flush();

  // THEN p1 is not written with the renamed-away name
  assert.deepEqual(
    saves.map((s) => s.id),
    ["p0"],
  );
});

// ---- Selection scope: bulk selection acts only on the photos the grid shows (visible getter) ----

const scopeSetup = (photos, getVisible, extra = {}) => {
  const state = { visible: getVisible(photos) };
  const ctx = setup({ photos, catalogTags: ["nature", "water", "sunset"], visible: () => state.visible, ...extra });
  return { ...ctx, state };
};
const selectedIds = (tb, ids) => ids.map((id) => tb.isSelected(id));
const click = (bar, action) => bar.dispatch("click", { target: actionBtn(action) });

test("scope R1/R8: Select all adds only visible ready photos while the palette keeps every loaded tag", () => {
  const p = [mk("p0", ["nature"]), mk("p1", ["water"]), mk("p2", ["nature"]), mk("p3", ["nature"], { ready: false })];
  // The palette is built from the loaded photos' stored tags, so "water" appears only because hidden p1 is in the loaded list.
  const { bar, tb } = scopeSetup(p, (l) => [l[0], l[2], l[3]], { catalogTags: [] });
  click(bar, "select-all");
  assert.deepEqual(selectedIds(tb, ["p0", "p1", "p2", "p3"]), [true, false, true, false]);
  assert.equal(countText(bar), "2 photos selected");
  assert.ok(bar.innerHTML.includes('class="tag-chip off" data-name="water"'));
  assert.ok(bar.innerHTML.includes('class="tag-chip off" data-name="nature"'));
});

test("scope R2: shift-click selects the run between anchor and click in the visible list only", () => {
  const p = [mk("p0", ["nature"]), mk("p1", ["water"]), mk("p2", ["nature"]), mk("p3", ["nature"])];
  const { bar, tb, pick } = scopeSetup(p, (l) => [l[0], l[2], l[3]]);
  pick("p0");
  pick("p3", { shiftKey: true });
  assert.deepEqual(selectedIds(tb, ["p0", "p1", "p2", "p3"]), [true, false, true, true]);
  assert.equal(countText(bar), "3 photos selected");
});

test("scope R2/R9a: after the visible list changes, rescope drops the stale anchor and re-renders, so a shift-click is a plain toggle", () => {
  const p = [mk("p0", ["nature"]), mk("p1", ["water"]), mk("p2", ["nature"]), mk("p3", ["nature"])];
  const { bar, tb, pick, state } = scopeSetup(p, (l) => [l[0], l[2], l[3]]);
  pick("p2");
  state.visible = [p[0], p[1], p[2], p[3]];
  bar.innerHTML = "stale";
  tb.rescope();
  assert.notEqual(bar.innerHTML, "stale");
  pick("p3", { shiftKey: true });
  assert.deepEqual(selectedIds(tb, ["p0", "p1", "p2", "p3"]), [false, false, true, true]);
});

test("scope R3: a tile chip body with no tag armed selects only visible photos carrying the tag", () => {
  const p = [mk("p0", ["Nature", "woods"]), mk("p1", ["nature"]), mk("p2", ["woods"])];
  const { grid, tb } = scopeSetup(p, (l) => [l[0], l[2]]);
  grid.dispatch("click", { target: tileChip("p0", "Nature") });
  assert.equal(tb.isSelected("p0"), true);
  assert.equal(tb.isSelected("p1"), false);
});

test("scope R4: rescope prunes selected photos that left the view and re-adds nothing when the view widens", () => {
  const p = [mk("p0", ["nature"]), mk("p1", ["water"])];
  const { bar, tb, state } = scopeSetup(p, (l) => l);
  click(bar, "select-all");
  state.visible = [p[0]];
  tb.rescope();
  assert.equal(tb.isSelected("p1"), false);
  assert.equal(countText(bar), "1 photo selected");
  state.visible = [p[0], p[1]];
  tb.rescope();
  assert.equal(tb.isSelected("p1"), false);
  assert.equal(countText(bar), "1 photo selected");
});

test("scope R4: Stamp selected after a rescope writes only the photos still in view", async () => {
  const p = [mk("p0", ["nature"]), mk("p1", ["water"])];
  const { bar, tb, state, saves, arm } = scopeSetup(p, (l) => l);
  click(bar, "select-all");
  state.visible = [p[0]];
  tb.rescope();
  arm("sunset");
  assert.ok(bar.innerHTML.includes('data-action="stamp-selected">Stamp selected (1)</button>'));
  click(bar, "stamp-selected");
  await flush();
  await flush();
  assert.deepEqual(saves, [{ id: "p0", categories: ["nature", "sunset"] }]);
});

test("scope R5: load prunes the selection against the visible list under the filter in force after the reload", () => {
  let loaded = [mk("p0", ["nature"]), mk("p1", ["nature"]), mk("p2", ["nature"])];
  const hasNature = (p) => (p.tags || p.categories || []).includes("nature");
  const { bar, tb, pick } = setup({ photos: loaded, catalogTags: ["nature"], visible: () => loaded.filter(hasNature) });
  pick("p0");
  pick("p2");
  loaded = [mk("p0", [], { tags: [] }), mk("p1", ["nature"]), mk("p2", ["nature"])];
  tb.load(loaded, ["nature"]);
  assert.deepEqual(selectedIds(tb, ["p0", "p2"]), [false, true]);
  assert.equal(countText(bar), "1 photo selected");
});

test("scope R6: pruning mid-batch never shrinks the running batch", async () => {
  const p = [mk("p0", ["nature"]), mk("p1", ["water"]), mk("p2", ["nature"])];
  const { bar, tb, state, saves, defs, arm } = scopeSetup(p, (l) => [l[0], l[2]], { respond: pending });
  click(bar, "select-all");
  arm("sunset");
  click(bar, "stamp-selected");
  assert.equal(saves.length, 1);
  state.visible = [p[1]];
  tb.rescope();
  assert.deepEqual(selectedIds(tb, ["p0", "p2"]), [false, false]);
  defs[0].resolve({ categories: ["nature", "sunset"] });
  await flush();
  await flush();
  defs[1]?.resolve({ categories: ["nature", "sunset"] });
  await flush();
  await flush();
  assert.deepEqual(saves.map((s) => s.id), ["p0", "p2"]);
});

const untaggedSet = () => [
  mk("p0", []),
  mk("p1", ["nature"]),
  mk("p2", [], { ready: false }),
  mk("p3", []),
];

test("scope R7: the bar shows Select untagged directly after Select all when a visible ready photo has no stored tags", () => {
  const { bar } = setup({ photos: untaggedSet() });
  assert.ok(
    bar.innerHTML.includes(
      'data-action="select-all">Select all</button><button type="button" class="ghost sm" data-action="select-untagged">Select untagged</button>',
    ),
  );
});

test("scope R7: Select untagged adds every ready photo with empty stored categories", () => {
  const { bar, tb } = setup({ photos: untaggedSet() });
  click(bar, "select-untagged");
  assert.deepEqual(selectedIds(tb, ["p0", "p1", "p2", "p3"]), [true, false, false, true]);
  assert.equal(countText(bar), "2 photos selected");
});

test("scope R7: Select untagged keeps existing selection and the shift anchor", () => {
  const p = [mk("p0", []), mk("p1", ["nature"]), mk("p2", ["water"]), mk("p3", [])];
  const { bar, tb, pick } = setup({ photos: p });
  pick("p1");
  click(bar, "select-untagged");
  pick("p3", { shiftKey: true });
  assert.deepEqual(selectedIds(tb, ["p0", "p1", "p2", "p3"]), [true, true, true, true]);
});

test("scope R7/R9c: the Select untagged button follows the visible list, and is absent when every ready photo is tagged", () => {
  const p = [mk("p0", []), mk("p1", ["nature"])];
  const { bar, tb, state } = scopeSetup(p, (l) => l);
  assert.ok(bar.innerHTML.includes('data-action="select-untagged"'));
  state.visible = [p[1]];
  tb.rescope();
  assert.ok(!bar.innerHTML.includes('data-action="select-untagged"'));
  const tagged = setup({ photos: [mk("p0", ["nature"]), mk("p1", ["water"])] });
  assert.ok(!tagged.bar.innerHTML.includes('data-action="select-untagged"'));
});

test("scope R7: Select untagged skips untagged photos the filter hides", () => {
  const p = [mk("p0", []), mk("p1", []), mk("p2", ["nature"]), mk("p3", [])];
  const { bar, tb } = scopeSetup(p, (l) => [l[0], l[2], l[3]]);
  click(bar, "select-untagged");
  assert.deepEqual(selectedIds(tb, ["p0", "p1", "p2", "p3"]), [true, false, false, true]);
  assert.equal(countText(bar), "2 photos selected");
});

test("scope R7/A6: a photo untagged only in its stored categories counts as untagged even with hashtags in its description", () => {
  const p = [mk("p0", [], { tags: ["beach"], description: "Shore #beach" }), mk("p1", ["beach"])];
  const { bar, tb } = scopeSetup(p, (l) => l);
  click(bar, "select-untagged");
  assert.equal(tb.isSelected("p0"), true);
  assert.equal(tb.isSelected("p1"), false);
});

test("scope R9: a save that changes nothing visible causes no extra bar render and keeps the typed draft", async () => {
  const p = [mk("p0", ["nature"]), mk("p1", ["water"])];
  const { bar, arm, clickCard, defs } = scopeSetup(p, (l) => l, { respond: pending, rescopeOnChange: true });
  arm("sunset");
  bar.dispatch("input", { target: tagInput("sun") });
  let html = bar.innerHTML;
  let sets = 0;
  Object.defineProperty(bar, "innerHTML", {
    get: () => html,
    set(v) {
      html = v;
      sets += 1;
    },
  });
  clickCard("p0");
  const before = sets;
  defs[0].resolve({ categories: ["nature", "sunset"] });
  await flush();
  await flush();
  assert.equal(sets - before, 1, "only the drain's final render touches the bar");
});

test("scope R9c: the Select untagged button disappears as soon as the last visible untagged photo is stamped, while the queue still drains", async () => {
  const p = [mk("p0", []), mk("p1", ["water"])];
  const { bar, arm, clickCard, defs, saves } = scopeSetup(p, (l) => l, { respond: pending, rescopeOnChange: true });
  arm("sunset");
  clickCard("p0");
  clickCard("p1");
  assert.ok(bar.innerHTML.includes('data-action="select-untagged"'));
  defs[0].resolve({ categories: ["sunset"] });
  await flush();
  await flush();
  assert.ok(!bar.innerHTML.includes('data-action="select-untagged"'));
  assert.equal(saves.length, 2);
});

// Counts every innerHTML assignment on the bar from now on.
const countRenders = (bar) => {
  let html = bar.innerHTML;
  const c = { n: 0 };
  Object.defineProperty(bar, "innerHTML", {
    get: () => html,
    set(v) {
      html = v;
      c.n += 1;
    },
  });
  return c;
};

test("scope R7: the Select untagged button is absent when the only untagged visible photo is not ready", () => {
  const p = [mk("p0", ["nature"]), mk("p1", [], { ready: false }), mk("p2", ["water"])];
  const { bar, tb, state } = scopeSetup(p, (l) => l);
  assert.ok(!bar.innerHTML.includes('data-action="select-untagged"'));
  state.visible = [p[1], p[2]];
  tb.rescope();
  assert.ok(!bar.innerHTML.includes('data-action="select-untagged"'));
});

test("scope R9: rescope re-renders when only the order of the visible ready ids changed", () => {
  const p = [mk("p0", ["nature"]), mk("p1", ["water"])];
  const { bar, tb, state } = scopeSetup(p, (l) => l);
  const renders = countRenders(bar);
  state.visible = [p[1], p[0]];
  tb.rescope();
  assert.equal(renders.n, 1);
});

test("scope R9: rescope does not re-render when a visible photo that is not ready comes or goes", () => {
  const p = [mk("p0", ["nature"]), mk("p1", ["water"]), mk("p2", ["nature"], { ready: false })];
  const { bar, tb, state } = scopeSetup(p, (l) => [l[0], l[1]]);
  const renders = countRenders(bar);
  state.visible = [p[0], p[1], p[2]];
  tb.rescope();
  state.visible = [p[0], p[2], p[1]];
  tb.rescope();
  state.visible = [p[0], p[1]];
  tb.rescope();
  assert.equal(renders.n, 0);
});

test("scope R9: a rescope that follows an absorbed visible-set change renders nothing", () => {
  const p = [mk("p0", ["nature"]), mk("p1", ["water"])];
  const { bar, tb, state } = scopeSetup(p, (l) => l);
  const renders = countRenders(bar);
  state.visible = [p[0]];
  tb.rescope();
  assert.equal(renders.n, 1);
  tb.rescope();
  tb.rescope();
  assert.equal(renders.n, 1);
});

// ---------------------------------------------------------------------------
// Set location (bulk latitude/longitude)
// ---------------------------------------------------------------------------
const LAT = 46.6242;
const LNG = 8.0414;
const LOC_BTN = '<button type="button" class="ghost sm" data-action="set-location">Set location (3)</button>';

// Bar + fakes for the location job. locationRespond(id, lat, lng, n, defs) decides each PUT's outcome (default: resolves at once);
// collectionRespond(id, cid, null, n, defs) does the same for collection PUTs.
const setupLoc = ({ photos, collections, catalogTags = [], locationRespond, collectionRespond } = {}) => {
  const bar = makeEl();
  const grid = makeEl();
  const locSaves = [];
  const locDefs = [];
  const tagSaves = [];
  const collSaves = [];
  const collDefs = [];
  const afterWrite = recorder();
  const afterCollectionWrite = recorder();
  const afterApprove = recorder();
  const onError = recorder();
  const onChange = recorder();
  const onSetLocation = recorder();
  const tb = createTagBar({
    bar,
    grid,
    esc,
    savePhotoTags: (id, categories) => {
      tagSaves.push([id, categories]);
      return Promise.resolve({ categories });
    },
    savePhotoCollection: (id, cid) => {
      collSaves.push([id, cid]);
      return collectionRespond ? collectionRespond(id, cid, null, collSaves.length - 1, collDefs) : Promise.resolve({});
    },
    savePhotoLocation: (id, lat, lng) => {
      locSaves.push([id, lat, lng]);
      return locationRespond ? locationRespond(id, lat, lng, locSaves.length - 1, locDefs) : Promise.resolve({});
    },
    onSetLocation,
    afterWrite,
    afterCollectionWrite,
    afterApprove,
    onError,
    onChange,
  });
  tb.load(photos, catalogTags, collections);
  const pick = (id, extra = {}) => grid.dispatch("click", { target: selectBox(id), ...extra });
  const clickSetLocation = (btn = { dataset: { action: "set-location" } }) =>
    bar.dispatch("click", { target: target({ "[data-action]": btn }) });
  return {
    bar,
    grid,
    tb,
    photos,
    pick,
    clickSetLocation,
    locSaves,
    locDefs,
    tagSaves,
    collSaves,
    collDefs,
    afterWrite,
    afterCollectionWrite,
    afterApprove,
    onError,
    onChange,
    onSetLocation,
  };
};

// A PUT outcome that stays pending until the test settles defs[n].
const hold = (id, a, b, n, defs) => {
  const d = deferred();
  defs[n] = d;
  return d.promise;
};

const pickAll = (pick, ids) => ids.forEach((id, i) => pick(id, { shiftKey: i > 0 }));

test("with photos selected the Set location (N) button follows the collection picker and precedes Approve AI tags", () => {
  // GIVEN ready photos p1-p3 all selected, one collection loaded and p1 carrying ai_tags
  const photos = [mk("p1", [], { ai_tags: ["sky"] }), mk("p2"), mk("p3")];
  const { bar, pick } = setupLoc({ photos, collections: COLLS.slice(0, 1) });
  pickAll(pick, ["p1", "p2", "p3"]);

  // WHEN the bar has rendered
  const html = bar.innerHTML.slice(bar.innerHTML.indexOf('class="tag-bar-actions"'));

  // THEN the button sits right after the closing </span> of .coll-pick-row and before the approve button
  const pickIdx = html.indexOf("coll-pick-row");
  const btnIdx = html.indexOf(LOC_BTN);
  const approveIdx = html.indexOf('data-action="approve-ai"');
  assert.ok(pickIdx >= 0 && approveIdx >= 0);
  assert.ok(btnIdx >= 0, "Set location (3) button is rendered");
  assert.ok(html.includes(`</span>${LOC_BTN}`), "directly after the picker's closing span");
  assert.ok(pickIdx < btnIdx && btnIdx < approveIdx);
});

test("with nothing selected the bar has no Set location button", () => {
  const { bar } = setupLoc({ photos: [mk("p1"), mk("p2"), mk("p3")], collections: COLLS });
  assert.ok(!bar.innerHTML.includes('data-action="set-location"'));
});

test("clicking Set location while idle calls onSetLocation once with the selected count and the button", () => {
  // GIVEN 3 of 4 ready photos selected (p4 stays unselected, so the count differs from the grid total), not busy
  const { pick, clickSetLocation, onSetLocation } = setupLoc({ photos: [mk("p1"), mk("p2"), mk("p3"), mk("p4")] });
  pickAll(pick, ["p1", "p2", "p3"]);
  const btn = { dataset: { action: "set-location" } };

  // WHEN the button is clicked
  clickSetLocation(btn);

  // THEN the form opens for 3 photos
  assert.equal(onSetLocation.calls.length, 1);
  assert.equal(onSetLocation.calls[0][0], 3);
  assert.equal(onSetLocation.calls[0][1], btn);
});

test("clicking Set location while a collection Add is in flight does nothing", async () => {
  // GIVEN 3 selected photos whose collection Add job is held in flight
  const { bar, pick, clickSetLocation, onSetLocation, collSaves } = setupLoc({
    photos: [mk("p1"), mk("p2"), mk("p3")],
    collections: COLLS,
    collectionRespond: hold,
  });
  pickAll(pick, ["p1", "p2", "p3"]);
  choose(bar, "c1");
  add(bar);
  await flush();
  assert.equal(collSaves.length, 1);
  assert.ok(bar.className.includes("busy"));

  // WHEN the Set location button is clicked
  clickSetLocation();

  // THEN onSetLocation is not called
  assert.equal(onSetLocation.calls.length, 0);
});

test("setLocation writes one PUT per selected photo in order, busy while running, selection kept, resolves the runner result", async () => {
  // GIVEN p1-p3 selected without a location and every PUT held
  const photos = [mk("p1"), mk("p2"), mk("p3")];
  const { bar, tb, pick, locSaves, locDefs } = setupLoc({ photos, locationRespond: hold });
  pickAll(pick, ["p1", "p2", "p3"]);

  // WHEN setLocation runs and the saves resolve one by one
  const run = tb.setLocation(LAT, LNG);
  await flush();
  assert.deepEqual(locSaves, [["p1", LAT, LNG]], "only the first PUT is out");
  locDefs[0].resolve({});
  await flush();
  assert.deepEqual(locSaves, [
    ["p1", LAT, LNG],
    ["p2", LAT, LNG],
  ]);
  assert.ok(bar.className.includes("busy"), "busy while p2 is pending");
  locDefs[1].resolve({});
  await flush();
  assert.equal(locSaves.length, 3);
  locDefs[2].resolve({});
  const result = await run;

  // THEN the order was p1, p2, p3, the bar is idle, the selection stays, and the runner's result comes back
  assert.deepEqual(locSaves, [
    ["p1", LAT, LNG],
    ["p2", LAT, LNG],
    ["p3", LAT, LNG],
  ]);
  assert.ok(!bar.className.includes("busy"));
  assert.equal(countText(bar), "3 photos selected");
  assert.ok(["p1", "p2", "p3"].every((id) => tb.isSelected(id)));
  assert.deepEqual(result, { changed: 3, total: 3, error: null });
});

test("setLocation never writes an unselected photo", async () => {
  const photos = [mk("p1"), mk("p2"), mk("p3"), mk("p4")];
  const { tb, pick, locSaves } = setupLoc({ photos });
  pickAll(pick, ["p1", "p2", "p3"]);
  await tb.setLocation(LAT, LNG);
  assert.ok(!locSaves.some(([id]) => id === "p4"));
});

test("setLocation while a collection Add is in flight writes nothing and resolves null", async () => {
  const { bar, tb, pick, locSaves } = setupLoc({
    photos: [mk("p1"), mk("p2"), mk("p3")],
    collections: COLLS,
    collectionRespond: hold,
  });
  pickAll(pick, ["p1", "p2", "p3"]);
  choose(bar, "c1");
  add(bar);
  await flush();
  assert.ok(bar.className.includes("busy"));

  const result = await tb.setLocation(LAT, LNG);

  assert.equal(locSaves.length, 0);
  assert.equal(result, null);
});

test("a reload during a location run keeps busy and later writes land on the reloaded photos", async () => {
  // GIVEN p1-p3 selected and a run with p2's save pending
  const photos = [mk("p1"), mk("p2"), mk("p3"), mk("p4")];
  const { bar, tb, pick, locSaves, locDefs } = setupLoc({
    photos,
    locationRespond: hold,
  });
  pickAll(pick, ["p1", "p2", "p3"]);
  const writesBefore = tb.writeCount();
  const run = tb.setLocation(LAT, LNG);
  await flush();
  assert.equal(locSaves.length, 1);
  locDefs[0].resolve({});
  await flush();
  assert.equal(locSaves.length, 2);

  // WHEN load() swaps in fresh copies and then p2's and p3's saves resolve
  const fresh = [mk("p1"), mk("p2"), mk("p3"), mk("p4")];
  tb.load(fresh, []);
  const busyAfterLoad = bar.className.includes("busy");
  locDefs[1].resolve({});
  await flush();
  locDefs[2].resolve({});
  await run;

  // THEN the bar stayed busy through the load and the reloaded objects carry the pair, one write counted each
  assert.ok(busyAfterLoad);
  assert.equal(fresh[1].latitude, LAT);
  assert.equal(fresh[1].longitude, LNG);
  assert.equal(fresh[2].latitude, LAT);
  assert.equal(fresh[2].longitude, LNG);
  assert.equal(tb.writeCount() - writesBefore, 3);
});

test("a failed location PUT stops the run and reports (err, 'location', { changed, total }) once", async () => {
  // GIVEN 5 selected photos and a third PUT that rejects
  const err = new Error("boom");
  const photos = ["p1", "p2", "p3", "p4", "p5"].map((id) => mk(id));
  const { bar, tb, pick, locSaves, onError } = setupLoc({
    photos,
    locationRespond: (id, lat, lng, n) => (n === 2 ? Promise.reject(err) : Promise.resolve({})),
  });
  pickAll(pick, ["p1", "p2", "p3", "p4", "p5"]);

  // WHEN setLocation completes
  await tb.setLocation(LAT, LNG);

  // THEN it stopped after 3 calls and reported the partial count
  assert.equal(locSaves.length, 3);
  assert.deepEqual(onError.calls, [[err, "location", { changed: 2, total: 5 }]]);
  assert.ok(!bar.className.includes("busy"));
});

test("a successful location run refreshes nothing: no afterWrite, afterCollectionWrite or afterApprove", async () => {
  const { tb, pick, afterWrite, afterCollectionWrite, afterApprove } = setupLoc({
    photos: [mk("p1"), mk("p2"), mk("p3")],
  });
  pickAll(pick, ["p1", "p2", "p3"]);
  await tb.setLocation(LAT, LNG);
  await flush();
  assert.equal(afterWrite.calls.length, 0);
  assert.equal(afterCollectionWrite.calls.length, 0);
  assert.equal(afterApprove.calls.length, 0);
});

test("a PUT that fails after reset() reports nothing and leaves the bar idle", async () => {
  // GIVEN a location run with p1's save pending
  const err = new Error("late");
  const { bar, tb, pick, locDefs, onError } = setupLoc({
    photos: [mk("p1"), mk("p2")],
    locationRespond: hold,
  });
  pickAll(pick, ["p1", "p2"]);
  const run = tb.setLocation(LAT, LNG);
  await flush();

  // WHEN reset() runs and then p1's save rejects
  tb.reset();
  locDefs[0]?.reject(err);
  await run;
  await flush();

  // THEN nothing is reported and the bar is not busy
  assert.equal(onError.calls.length, 0);
  assert.ok(!bar.className.includes("busy"));
});

test("while a location run is pending, collection Add, Stamp selected and a card click start nothing", async () => {
  // GIVEN p1-p3 selected, p4 not, collection c1 loaded, 'alps' armed, and a location run with p1's save pending
  const photos = [mk("p1"), mk("p2"), mk("p3"), mk("p4")];
  const { bar, grid, tb, pick, locSaves, locDefs, tagSaves, collSaves } = setupLoc({
    photos,
    collections: COLLS.slice(0, 1),
    catalogTags: ["alps"],
    locationRespond: hold,
  });
  pickAll(pick, ["p1", "p2", "p3"]);
  bar.dispatch("click", { target: paletteChip("alps") });
  const run = tb.setLocation(LAT, LNG);
  await flush();
  assert.equal(locSaves.length, 1);

  // WHEN the picker is set to c1 and Add clicked, Stamp selected (3) clicked, and p4's card clicked
  choose(bar, "c1");
  add(bar);
  assert.ok(bar.innerHTML.includes('data-action="stamp-selected">Stamp selected (3)</button>'));
  bar.dispatch("click", { target: actionBtn("stamp-selected") });
  grid.dispatch("click", { target: cardBody("p4") });
  await flush();

  // THEN no tag or collection write started and the bar is still busy
  assert.equal(tagSaves.length, 0);
  assert.equal(collSaves.length, 0);
  assert.ok(bar.className.includes("busy"));

  // AND after the saves resolve exactly 3 location PUTs went out and p4 was never stamped
  locDefs[0].resolve({});
  await flush();
  locDefs[1].resolve({});
  await flush();
  locDefs[2].resolve({});
  await run;
  assert.equal(locSaves.length, 3);
  assert.ok(!(photos[3].categories || []).includes("alps"));
  assert.equal(tagSaves.length, 0);
  assert.equal(collSaves.length, 0);
});

test("tag-bar streamlined actions: Edit shows for 1 selected photo and Delete shows for 1+ selected photos", () => {
  const bar = makeEl();
  const grid = makeEl();
  const edited = [];
  const deleted = [];
  const tb = createTagBar({
    bar,
    grid,
    esc: (s) => String(s),
    savePhotoTags: async () => ({}),
    onEdit: (id) => edited.push(id),
    onDelete: (ids) => deleted.push(ids),
    onChange: () => {},
  });
  tb.load([mk("p1"), mk("p2")], []);

  assert.ok(!bar.innerHTML.includes('data-action="edit-selected"'));
  assert.ok(!bar.innerHTML.includes('data-action="delete-selected"'));

  // Select p1
  grid.dispatch("click", { target: selectBox("p1") });
  assert.ok(bar.innerHTML.includes('data-action="edit-selected">Edit</button>'));
  assert.ok(bar.innerHTML.includes('data-action="delete-selected">Delete</button>'));

  bar.dispatch("click", { target: actionBtn("edit-selected") });
  assert.deepEqual(edited, ["p1"]);

  // Select p2 too -> Edit hides, Delete shows count
  grid.dispatch("click", { target: selectBox("p2") });
  assert.ok(!bar.innerHTML.includes('data-action="edit-selected"'));
  assert.ok(bar.innerHTML.includes('data-action="delete-selected">Delete (2)</button>'));

  bar.dispatch("click", { target: actionBtn("delete-selected") });
  assert.deepEqual(deleted, [["p1", "p2"]]);
});

test("unified tag-bar: displays counts, hashtag-only filter chips, contextual tag actions, shift-range, and dblclick/F2 rename", () => {
  const bar = makeEl();
  const grid = makeEl();
  const filtered = [];
  const renamed = [];
  const merged = [];
  const deleted = [];
  let activeFilter = "";
  const tb = createTagBar({
    bar,
    grid,
    esc,
    savePhotoTags: async () => ({}),
    onFilterTag: (name) => {
      activeFilter = activeFilter === name ? "" : name;
      filtered.push(name);
    },
    onRenameTag: (name) => renamed.push(name),
    onMergeTags: (names) => merged.push(names),
    onDeleteTags: (names) => deleted.push(names),
    activeTagFilter: () => activeFilter,
    onChange: () => {},
  });
  tb.load(
    [mk("p1", ["alps", "nature"]), mk("p2", ["water"])],
    [
      { name: "alps", count: 1 },
      { name: "nature", count: 1 },
      { name: "water", count: 1 },
      { name: "sun", count: 2 },
    ],
  );

  // Counts and hashtag-only chip render
  assert.ok(bar.innerHTML.includes('<span class="tag-chip-count">(1)</span>'));
  assert.ok(bar.innerHTML.includes('data-name="sun" data-hashtag-only="true"'));
  assert.ok(bar.innerHTML.includes('data-action="select-all-tags"'));
  assert.ok(!bar.innerHTML.includes('data-action="rename-tag"'));

  // Clicking hashtag-only chip filters without arming
  bar.dispatch("click", { target: target({ ".tag-chip": { dataset: { name: "sun", hashtagOnly: "true" } } }) });
  assert.deepEqual(filtered, ["sun"]);
  assert.equal(tb.hasArmed(), false);
  assert.ok(bar.innerHTML.includes('data-name="sun" data-hashtag-only="true" data-filtered="true"'));

  // Clicking 1 stored tag shows Filter, Rename, Delete tag
  bar.dispatch("click", { target: paletteChip("alps") });
  assert.ok(bar.innerHTML.includes('data-action="filter-tag"'));
  assert.ok(bar.innerHTML.includes('data-action="rename-tag">Rename</button>'));
  assert.ok(bar.innerHTML.includes('data-action="delete-tags">Delete tag</button>'));
  assert.ok(!bar.innerHTML.includes('data-action="merge-tags"'));

  bar.dispatch("click", { target: actionBtn("filter-tag") });
  assert.deepEqual(filtered, ["sun", "alps"]);
  assert.equal(tb.hasArmed(), false, "filtering disarms so clicking filtered photos won't unstamp them");
  // Re-arm alps for rename and range-select checks
  bar.dispatch("click", { target: paletteChip("alps") });
  bar.dispatch("click", { target: actionBtn("rename-tag") });
  assert.deepEqual(renamed, ["alps"]);

  // Shift-click range from alps to water arms alps, nature, water -> Merge… and Delete tags (3)
  bar.dispatch("click", { target: paletteChip("water"), shiftKey: true });
  assert.ok(bar.innerHTML.includes('data-action="merge-tags">Merge\u2026</button>'));
  assert.ok(bar.innerHTML.includes('data-action="delete-tags">Delete tags (3)</button>'));
  assert.ok(!bar.innerHTML.includes('data-action="rename-tag"'));
  bar.dispatch("click", { target: actionBtn("merge-tags") });
  assert.deepEqual(merged, [["alps", "nature", "water"]]);
  bar.dispatch("click", { target: actionBtn("delete-tags") });
  assert.deepEqual(deleted, [["alps", "nature", "water"]]);

  // Double-click and F2 on stored chip trigger rename; hashtag-only does not
  bar.dispatch("dblclick", { target: paletteChip("nature") });
  bar.dispatch("keydown", { key: "F2", target: paletteChip("water") });
  bar.dispatch("dblclick", { target: target({ ".tag-chip": { dataset: { name: "sun", hashtagOnly: "true" } } }) });
  assert.deepEqual(renamed, ["alps", "nature", "water"]);
});

test("unified tag-bar: isTagHidden hides pending-delete tags and restores them when no longer hidden", () => {
  const bar = makeEl();
  const grid = makeEl();
  const hidden = new Set(["alps"]);
  const tb = createTagBar({
    bar,
    grid,
    esc,
    savePhotoTags: async () => ({}),
    isTagHidden: (name) => hidden.has(name),
    onChange: () => {},
  });
  const ps = [mk("p1", ["alps", "nature"])];
  tb.load(ps, [{ name: "alps", count: 1 }, { name: "nature", count: 1 }]);
  assert.ok(!bar.innerHTML.includes('data-name="alps"'));
  assert.ok(bar.innerHTML.includes('data-name="nature"'));

  hidden.clear();
  tb.load(ps, [{ name: "alps", count: 1 }, { name: "nature", count: 1 }]);
  assert.ok(bar.innerHTML.includes('data-name="alps"'));
});
