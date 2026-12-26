// Static markup tests for the admin page: site/admin/admin.css and site/admin/index.html.
// Reads the real files; no DOM is needed because admin.js addresses elements by stable ids.
// Run: node --test tests/test_admin_markup.js

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ADMIN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "site", "admin");
const read = (name) => fs.readFileSync(path.join(ADMIN_DIR, name), "utf8");

// Returns { tag, start, end } for the opening tag carrying id="<id>", or null.
function openingTag(html, id) {
  const m = new RegExp(`<([a-zA-Z0-9]+)\\b[^>]*\\bid="${id}"[^>]*>`).exec(html);
  return m ? { name: m[1], tag: m[0], start: m.index, end: m.index + m[0].length } : null;
}

// Markup between the opening tag with id="<id>" and the next closing tag `closer`.
function enclosed(html, id, closer) {
  const open = openingTag(html, id);
  if (!open) return null;
  const close = html.indexOf(closer, open.end);
  return close === -1 ? null : html.slice(open.end, close);
}

test("admin.css forces [hidden] elements to display none", () => {
  // GIVEN the admin stylesheet
  const css = read("admin.css");
  // WHEN its text is searched for the hidden rule
  // The selector must be bare: `.modal[hidden] { ... }` does not count.
  const found = /(^|[\s,}/])\[hidden\]\s*\{\s*display:\s*none\s*!important;?\s*\}/.test(css);
  // THEN the rule is present
  assert.equal(found, true);
});

test("admin markup has the upload section, stable tag-editor ids and a hidden AI section", () => {
  // GIVEN the admin page markup
  const html = read("index.html");
  // WHEN the upload section is located
  const section = openingTag(html, "upload-section");
  // THEN it is a <section> tag
  assert.ok(section, 'element id="upload-section" exists');
  assert.equal(section.name, "section");
  // AND, before the next </section>, it encloses the dropzone and the file input
  const uploadBody = enclosed(html, "upload-section", "</section>");
  assert.ok(uploadBody, "upload-section is closed by </section>");
  assert.ok(openingTag(uploadBody, "admin-dropzone"), "dropzone is inside upload-section");
  const input = openingTag(uploadBody, "upload-file-input");
  assert.ok(input, "file input is inside upload-section");
  assert.equal(input.name, "input");
  assert.match(input.tag, /style="display: none;"/);

  // WHEN the tags container is located
  const tagsBody = enclosed(html, "meta-categories", "</div>");
  // THEN it encloses #meta-chips and the #meta-tag-input text input
  assert.ok(tagsBody, 'element id="meta-categories" exists and is closed');
  const chips = openingTag(tagsBody, "meta-chips");
  assert.ok(chips, "meta-chips is inside meta-categories");
  assert.equal(chips.name, "span");
  const tagInput = openingTag(tagsBody, "meta-tag-input");
  assert.ok(tagInput, "meta-tag-input is inside meta-categories");
  assert.equal(tagInput.name, "input");
  assert.match(tagInput.tag, /type="text"/);

  // WHEN the AI suggestions section is located
  const aiSection = openingTag(html, "meta-ai-tags-section");
  // THEN its opening tag carries the hidden attribute
  assert.ok(aiSection, 'element id="meta-ai-tags-section" exists');
  assert.match(aiSection.tag, /\shidden(?=[\s>=])/);
});

test("admin.css gives .ai-tag-chip a readable foreground color", () => {
  // GIVEN the admin stylesheet
  const css = read("admin.css");
  // WHEN the .ai-tag-chip rule without :hover is located
  const rule = /(^|[\s,}])\.ai-tag-chip\s*\{([^}]*)\}/.exec(css);
  // THEN it declares color: var(--fg)
  assert.ok(rule, ".ai-tag-chip rule exists");
  assert.match(rule[2], /(^|[;\s])color:\s*var\(--fg\)\s*;?/);
});

// Markup of the <div> carrying id="<id>", up to its balanced closing </div>.
function divBody(html, id) {
  const open = openingTag(html, id);
  if (!open || open.name !== "div") return null;
  let depth = 1;
  const re = /<(\/?)div\b[^>]*>/g;
  re.lastIndex = open.end;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(open.end, m.index);
  }
  return null;
}

test("admin markup has a hidden tag rename modal with its form, input, warning and buttons", () => {
  // GIVEN the admin page markup
  const html = read("index.html");
  // WHEN the element with id tag-rename-modal is located
  const modal = openingTag(html, "tag-rename-modal");
  // THEN it is a <div class="modal"> carrying the hidden attribute
  assert.ok(modal, 'element id="tag-rename-modal" exists');
  assert.equal(modal.name, "div");
  assert.match(modal.tag, /\bclass="modal"/);
  assert.match(modal.tag, /\shidden(?=[\s>=])/);

  // AND it encloses the title, the form and the form's fields and buttons
  const body = divBody(html, "tag-rename-modal");
  assert.ok(body, "tag-rename-modal is closed by a balanced </div>");
  assert.ok(openingTag(body, "tag-rename-title"), "title inside the modal");
  assert.equal(openingTag(body, "tag-rename-form")?.name, "form");
  const old = openingTag(body, "tag-rename-old");
  assert.equal(old?.name, "input");
  assert.match(old.tag, /type="hidden"/);
  const input = openingTag(body, "tag-rename-input");
  assert.equal(input?.name, "input");
  assert.match(input.tag, /type="text"/);
  assert.match(input.tag, /maxlength="64"/);
  const warning = openingTag(body, "tag-rename-merge-warning");
  assert.ok(warning, "merge warning inside the modal");
  assert.match(warning.tag, /\shidden(?=[\s>=])/);
  const cancel = openingTag(body, "tag-rename-cancel");
  assert.equal(cancel?.name, "button");
  assert.match(cancel.tag, /type="button"/);
  assert.match(cancel.tag, /class="ghost"/);
  assert.equal(enclosed(body, "tag-rename-cancel", "</button>").trim(), "Cancel");
  const save = openingTag(body, "tag-rename-save");
  assert.equal(save?.name, "button");
  assert.match(save.tag, /type="submit"/);
  assert.match(save.tag, /class="primary"/);
  assert.equal(enclosed(body, "tag-rename-save", "</button>").trim(), "Save");
});

test("admin markup has a hidden cover field with an empty picker inside the collection form", () => {
  // GIVEN the admin page markup
  const html = read("index.html");
  // WHEN the element with id collection-cover-field is located
  const field = openingTag(html, "collection-cover-field");
  // THEN it is a <div class="field"> carrying the hidden attribute
  assert.ok(field, 'element id="collection-cover-field" exists');
  assert.equal(field.name, "div");
  assert.match(field.tag, /\bclass="field"/);
  assert.match(field.tag, /\shidden(?=[\s>=])/);

  // AND it sits inside #collection-form
  const form = enclosed(html, "collection-form", "</form>");
  assert.ok(form, "collection-form is closed by </form>");
  assert.ok(openingTag(form, "collection-cover-field"), "cover field is inside collection-form");

  // AND it encloses the label span and an empty picker div
  const body = divBody(html, "collection-cover-field");
  assert.ok(body, "collection-cover-field is closed by a balanced </div>");
  assert.match(body, /<span class="field-label">Cover Photo<\/span>/);
  const picker = openingTag(body, "collection-cover-picker");
  assert.equal(picker?.name, "div");
  assert.match(picker.tag, /\bclass="cover-picker"/);
  assert.equal(enclosed(body, "collection-cover-picker", "</div>"), "");
});

// Attribute map of an opening tag string.
function tagAttrs(tag) {
  const out = {};
  for (const m of tag.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) out[m[1]] = m[2] ?? true;
  return out;
}

test("admin markup has the pre-upload metadata panel above the dropzone", () => {
  // GIVEN the admin page markup
  const html = read("index.html");
  // WHEN the upload section body up to its </section> is inspected
  const body = enclosed(html, "upload-section", "</section>");
  assert.ok(body, "upload-section is closed by </section>");
  const dropzone = openingTag(body, "admin-dropzone");
  assert.ok(dropzone, "dropzone is inside upload-section");
  const before = body.slice(0, dropzone.start);

  // THEN the panel elements appear before the dropzone in the documented order
  const ids = ["upload-categories", "upload-chips", "upload-tag-input", "upload-collection", "upload-desc", "upload-lat", "upload-lng", "upload-meta-clear"];
  const tags = ids.map((id) => {
    const t = openingTag(before, id);
    assert.ok(t, `#${id} precedes the dropzone`);
    return t;
  });
  for (let i = 1; i < tags.length; i++) assert.ok(tags[i].start > tags[i - 1].start, `#${ids[i]} follows #${ids[i - 1]}`);

  // AND the tag editor encloses the chips span and the text input
  const [categories, chips, tagInput, collection, desc, lat, lng, clear] = tags;
  assert.equal(categories.name, "div");
  assert.equal(tagAttrs(categories.tag).class, "chips-input");
  const editor = divBody(before, "upload-categories");
  assert.ok(editor, "upload-categories is closed by a balanced </div>");
  assert.equal(openingTag(editor, "upload-chips")?.name, "span");
  assert.equal(openingTag(editor, "upload-tag-input")?.name, "input");
  assert.equal(chips.name, "span");
  assert.equal(tagInput.name, "input");
  assert.equal(tagAttrs(tagInput.tag).type, "text");
  assert.equal(tagAttrs(tagInput.tag).placeholder, "Add tag…");

  // AND the select, textarea, number inputs and Clear button carry their attributes
  assert.equal(collection.name, "select");
  assert.equal(desc.name, "textarea");
  assert.deepEqual(
    { rows: tagAttrs(desc.tag).rows, maxlength: tagAttrs(desc.tag).maxlength, placeholder: tagAttrs(desc.tag).placeholder },
    { rows: "2", maxlength: "2000", placeholder: "Photo caption or story (#hashtags automatically become tags)" },
  );
  assert.equal(lat.name, "input");
  assert.deepEqual(
    { type: tagAttrs(lat.tag).type, step: tagAttrs(lat.tag).step, min: tagAttrs(lat.tag).min, max: tagAttrs(lat.tag).max, placeholder: tagAttrs(lat.tag).placeholder },
    { type: "number", step: "any", min: "-90", max: "90", placeholder: "Latitude" },
  );
  assert.equal(lng.name, "input");
  assert.deepEqual(
    { type: tagAttrs(lng.tag).type, step: tagAttrs(lng.tag).step, min: tagAttrs(lng.tag).min, max: tagAttrs(lng.tag).max, placeholder: tagAttrs(lng.tag).placeholder },
    { type: "number", step: "any", min: "-180", max: "180", placeholder: "Longitude" },
  );
  assert.equal(clear.name, "button");
  assert.deepEqual(
    { type: tagAttrs(clear.tag).type, class: tagAttrs(clear.tag).class },
    { type: "button", class: "ghost sm" },
  );
  assert.equal(enclosed(before, "upload-meta-clear", "</button>").trim(), "Clear");

  // AND the field labels are present
  for (const label of ["Tags", "Collection", "Description", "Location (GPS)"]) assert.ok(before.includes(label), `label ${label}`);

  // AND Slice 1 shape is intact: a <section> around the dropzone and the hidden file input, AI section hidden
  assert.equal(openingTag(html, "upload-section").name, "section");
  assert.match(openingTag(body, "upload-file-input").tag, /style="display: none;"/);
  assert.match(openingTag(html, "meta-ai-tags-section").tag, /\shidden(?=[\s>=])/);
});

// ---------------------------------------------------------------------------
// Location picker in #meta-modal (admin-location-modal #1-#3)
// ---------------------------------------------------------------------------
const SITE_DIR = path.join(ADMIN_DIR, "..");
const readSite = (name) => fs.readFileSync(path.join(SITE_DIR, name), "utf8");

test("admin-location-modal #1: the #meta-modal Location (GPS) field holds the location picker markup in order", () => {
  // GIVEN the admin page markup
  const html = read("index.html");
  // WHEN #meta-modal and the picker inside it are located
  const modalBody = divBody(html, "meta-modal");
  assert.ok(modalBody, "meta-modal is closed by a balanced </div>");
  const picker = openingTag(modalBody, "meta-location-picker");
  assert.ok(picker, "#meta-location-picker is inside #meta-modal");
  assert.equal(picker.name, "div");
  assert.equal(tagAttrs(picker.tag).class, "location-picker");
  assert.match(modalBody.slice(0, picker.start), /<span class="field-label">Location \(GPS\)<\/span>\s*$/);

  // THEN the picker encloses its parts in order
  const body = divBody(modalBody, "meta-location-picker");
  assert.ok(body, "#meta-location-picker is closed by a balanced </div>");
  const search = openingTag(body, "meta-location-search");
  assert.equal(search?.name, "input");
  const searchAttrs = tagAttrs(search.tag);
  assert.deepEqual(
    { type: searchAttrs.type, class: searchAttrs.class, placeholder: searchAttrs.placeholder, autocomplete: searchAttrs.autocomplete },
    { type: "text", class: "location-search", placeholder: "Search city or place…", autocomplete: "off" },
  );
  const searchBtn = openingTag(body, "meta-location-search-btn");
  assert.equal(searchBtn?.name, "button");
  assert.deepEqual(
    { type: tagAttrs(searchBtn.tag).type, title: tagAttrs(searchBtn.tag).title },
    { type: "button", title: "Search place" },
  );
  assert.equal(enclosed(body, "meta-location-search-btn", "</button>"), "🔍");
  const results = openingTag(body, "meta-location-results");
  assert.equal(results?.name, "ul");
  assert.equal(tagAttrs(results.tag).class, "location-results");
  const recent = openingTag(body, "meta-location-recent");
  assert.equal(recent?.name, "div");
  assert.equal(tagAttrs(recent.tag).class, "recent-locations");
  assert.match(recent.tag, /\shidden(?=[\s>=])/);
  const searchWrapOpen = /<div\b[^>]*class="location-search-wrap"[^>]*>/.exec(body);
  assert.ok(searchWrapOpen, ".location-search-wrap exists");
  const searchWrapEnd = body.indexOf("</div>", recent.end);
  assert.ok(searchWrapOpen.index < results.start && results.start < recent.start && recent.start < searchWrapEnd, "#meta-location-recent sits inside .location-search-wrap after results");
  const attribution = openingTag(body, "meta-location-attribution");
  assert.equal(attribution?.name, "small");
  assert.equal(enclosed(body, "meta-location-attribution", "</small>"), "Search © OpenStreetMap contributors");

  const coordsOpen = /<div\b[^>]*class="location-coords"[^>]*>/.exec(body);
  assert.ok(coordsOpen, ".location-coords exists");
  const coordsBody = body.slice(coordsOpen.index + coordsOpen[0].length, body.indexOf("</div>", coordsOpen.index));
  const lat = openingTag(coordsBody, "meta-lat");
  const lng = openingTag(coordsBody, "meta-lng");
  const mapBtn = openingTag(coordsBody, "meta-location-map-btn");
  assert.ok(lat && lng && mapBtn, "lat, lng and map button are inside .location-coords");
  assert.ok(lat.start < lng.start && lng.start < mapBtn.start, "lat, lng, map button order");
  assert.deepEqual(
    { type: tagAttrs(lat.tag).type, step: tagAttrs(lat.tag).step, min: tagAttrs(lat.tag).min, max: tagAttrs(lat.tag).max, placeholder: tagAttrs(lat.tag).placeholder },
    { type: "number", step: "any", min: "-90", max: "90", placeholder: "Latitude" },
  );
  assert.deepEqual(
    { type: tagAttrs(lng.tag).type, step: tagAttrs(lng.tag).step, min: tagAttrs(lng.tag).min, max: tagAttrs(lng.tag).max, placeholder: tagAttrs(lng.tag).placeholder },
    { type: "number", step: "any", min: "-180", max: "180", placeholder: "Longitude" },
  );
  assert.equal(mapBtn.name, "button");
  assert.deepEqual(
    { type: tagAttrs(mapBtn.tag).type, title: tagAttrs(mapBtn.tag).title },
    { type: "button", title: "Pick on map" },
  );
  assert.equal(enclosed(coordsBody, "meta-location-map-btn", "</button>"), "📍");

  const map = openingTag(body, "meta-location-map");
  assert.equal(map?.name, "div");
  assert.equal(tagAttrs(map.tag).class, "location-picker-map");
  assert.match(map.tag, /\shidden(?=[\s>=])/);

  const order = [search, searchBtn, results, recent, attribution, coordsOpen, map].map((t) => t.start ?? t.index);
  for (let i = 1; i < order.length; i++) assert.ok(order[i] > order[i - 1], `picker part ${i} follows part ${i - 1}`);

  // AND #meta-form has no novalidate and the Leaflet 1.9.4 tags keep their SRI
  assert.ok(!/\bnovalidate\b/.test(openingTag(html, "meta-form").tag), "#meta-form has no novalidate");
  const leaflet = [...html.matchAll(/<(link|script)\b[^>]*leaflet[^>]*>/g)].map((m) => m[0]);
  assert.equal(leaflet.length, 2, "one Leaflet <link> and one <script>");
  for (const tag of leaflet) {
    assert.match(tag, /1\.9\.4/);
    assert.match(tag, /\bintegrity="sha256-[^"]+"/);
  }
});

test("admin-location-modal #2: admin.css styles the picker with isolation, z-index and the admin tokens only", () => {
  // GIVEN the admin stylesheet
  const css = read("admin.css");
  // WHEN the picker rules are located
  const rule = (sel) => new RegExp(`(^|[\\s,}])${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`).exec(css);
  const map = rule(".location-picker-map");
  const results = rule(".location-results");
  // THEN the map rule isolates and sets its height, the results rule sets z-index 50
  assert.ok(map, ".location-picker-map rule exists");
  assert.match(map[2], /(^|[;\s])isolation:\s*isolate\s*;?/);
  assert.match(map[2], /(^|[;\s])height:\s*240px\s*;?/);
  assert.ok(results, ".location-results rule exists");
  assert.match(results[2], /(^|[;\s])z-index:\s*50\s*;?/);
  // AND no .location- or .recent- rule uses --surface or --accent
  const picked = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => /\.location-|\.recent-/.test(m[1]));
  assert.ok(picked.length > 0, "location rules exist");
  for (const m of picked) assert.doesNotMatch(m[2], /var\(--(surface|accent)\)/, m[1].trim());
  // AND the bare [hidden] rule is still present
  assert.match(css, /(^|[\s,}/])\[hidden\]\s*\{\s*display:\s*none\s*!important;?\s*\}/);
});

test("admin-location-modal #3: the visitor site ships no picker styles and never touches oc.recent-locations", () => {
  // GIVEN the visitor stylesheet, scripts and page
  const files = ["styles.css", "app.js", "flags.js", "plugins.js", "search.js", "sorter.js", "spatial.js", "favorites.js", "index.html"];
  // WHEN they are read
  const texts = files.map((f) => [f, readSite(f)]);
  // THEN styles.css has no .location-picker selector and no file mentions the recents key
  assert.equal(readSite("styles.css").includes(".location-picker"), false);
  for (const [f, text] of texts) assert.equal(text.includes("oc.recent-locations"), false, f);
});

// ---------------------------------------------------------------------------
// Batch tag bar markup and styles (admin-batch-tagging #11-#12)
// ---------------------------------------------------------------------------
test("admin-batch-tagging #11: #tag-bar sits between the Photo Catalog heading and #photos-grid in the same admin-card", () => {
  // GIVEN the admin page markup
  const html = read("index.html");
  // WHEN the tag bar element is searched for
  const bar = '<div id="tag-bar" class="tag-bar" hidden></div>';
  // THEN it occurs exactly once
  assert.equal(html.split(bar).length - 1, 1);
  // AND it follows the Photo Catalog heading and precedes the photos grid
  const heading = html.indexOf("<h2>📸 Photo Catalog</h2>");
  const at = html.indexOf(bar);
  const grid = openingTag(html, "photos-grid");
  assert.ok(heading >= 0, "Photo Catalog <h2> exists");
  assert.ok(grid, "#photos-grid exists");
  assert.ok(heading < at && at < grid.start, "heading, then #tag-bar, then #photos-grid");
  // AND all three sit in the same <section class="admin-card">
  const sectionStart = html.lastIndexOf('<section class="admin-card"', heading);
  assert.ok(sectionStart >= 0, "the heading is inside an admin-card section");
  const sectionEnd = html.indexOf("</section>", sectionStart);
  assert.ok(grid.start < sectionEnd, "#photos-grid is inside the same section");
});

test("admin-batch-tagging #12: admin.css styles the tag bar, selection and tile tags with the admin tokens only", () => {
  // GIVEN the admin stylesheet
  const css = read("admin.css");
  const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
  const rule = (sel) => rules.find((r) => r.sel.split(",").map((s) => s.trim()).includes(sel));

  // WHEN the .tag-bar rules are located
  const bar = rule(".tag-bar");
  const busy = rule(".tag-bar.busy");
  // THEN the bar is sticky below the header and the busy state disables pointer events
  assert.ok(bar, ".tag-bar rule exists");
  assert.match(bar.body, /(^|[;\s])position:\s*sticky\s*;?/);
  const z = /(^|[;\s])z-index:\s*(\d+)\s*;?/.exec(bar.body);
  assert.ok(z && Number(z[2]) < 100, "z-index below 100");
  // AND it sticks below header.admin-header (which is top: 0, 1rem padding top and bottom), not over it
  const top = /(^|[;\s])top:\s*(\d*\.?\d+)(rem|px)\s*;?/.exec(bar.body);
  assert.ok(top, ".tag-bar sets a rem or px top offset");
  const topPx = Number(top[2]) * (top[3] === "rem" ? 16 : 1);
  assert.ok(topPx >= 64, `top offset ${top[2]}${top[3]} clears the sticky header (>= 4rem)`);
  assert.ok(busy, ".tag-bar.busy rule exists");
  assert.match(busy.body, /(^|[;\s])pointer-events:\s*none\s*;?/);

  // AND the selection, stamp and tile tag rules exist
  for (const sel of [".photo-select", ".photo-card.selected", ".photo-card.stamped", ".photo-stamp", ".tile-tags", ".tile-tag-del", ".tag-chip.on"]) {
    assert.ok(rule(sel), `${sel} rule exists`);
  }

  // AND mobile rules unstick the header and cap the tag bar and palette height
  const mobile = /@media\s*\(max-width:\s*640px\)\s*\{([\s\S]*?)\n\}/.exec(css);
  assert.ok(mobile, "@media (max-width: 640px) block exists");
  const mobileRules = [...mobile[1].replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
  const mRule = (sel) => mobileRules.find((r) => r.sel.split(",").map((s) => s.trim()).includes(sel));
  assert.match(mRule("header.admin-header")?.body ?? "", /position:\s*static/);
  assert.match(mRule(".tag-bar")?.body ?? "", /top:\s*0\b/);
  assert.match(mRule(".tag-bar")?.body ?? "", /max-height:/);
  assert.match(mRule(".tag-palette")?.body ?? "", /max-height:/);
  assert.match(rule(".tag-palette")?.body ?? "", /overflow-y:\s*auto/);

  // AND none of the new rules uses the visitor-site tokens
  const mine = rules.filter((r) => /tag-bar|tag-chip|tag-palette|tag-new|tag-armed|photo-select|photo-stamp|\.selected|\.stamped|\.stamping|tile-tag/.test(r.sel));
  assert.ok(mine.length > 0, "tag bar rules exist");
  for (const r of mine) assert.doesNotMatch(r.body, /var\(--(surface|accent|muted)\)/, r.sel);
  // AND every custom property they use is one of the listed admin tokens, so an undefined token fails
  const allowed = new Set(["bg", "bg-surface", "bg-card", "fg", "fg-muted", "border", "primary", "danger", "success", "radius-sm"]);
  for (const r of mine) {
    for (const m of r.body.matchAll(/var\(\s*--([\w-]+)/g)) assert.ok(allowed.has(m[1]), `${r.sel} uses undeclared or off-list token --${m[1]}`);
  }

  // AND the bare [hidden] rule is still present
  assert.match(css, /(^|[\s,}/])\[hidden\]\s*\{\s*display:\s*none\s*!important;?\s*\}/);
});

test("admin-ux-wiring #1: index.html carries the dialog roles, banners, retry button and keyboard-reachable dropzone", () => {
  // GIVEN the admin page markup
  const html = read("index.html");
  // WHEN each modal's opening tag is read
  const modals = { "upload-modal": "upload-modal-title", "meta-modal": "meta-modal-title", "collection-modal": "collection-modal-title", "tag-rename-modal": "tag-rename-title" };
  for (const [id, title] of Object.entries(modals)) {
    // THEN it is a labelled modal dialog
    const tag = openingTag(html, id)?.tag ?? "";
    assert.match(tag, /\brole="dialog"/, `${id} role`);
    assert.match(tag, /\baria-modal="true"/, `${id} aria-modal`);
    assert.match(tag, new RegExp(`\\baria-labelledby="${title}"`), `${id} aria-labelledby`);
    assert.ok(openingTag(html, title), `#${title} exists`);
  }
  assert.ok(html.includes('<h3 id="upload-modal-title" tabindex="-1">Uploading Photos</h3>'));
  assert.ok(html.includes('<button type="button" id="upload-retry" class="ghost" hidden>Retry failed</button>'));
  assert.ok(html.includes('<h3 id="meta-modal-title">Edit Photo Metadata</h3>'));
  // (the #meta-save tag's attributes are pinned in the admin-save-shortcut tests)
  assert.equal(enclosed(html, "meta-save", "</button>"), "Save Changes");
  assert.ok(html.includes('<button type="submit" id="collection-save" class="primary">Save</button>'));
  // AND every banner is a hidden alert region in the right container
  const banner = (id) => `<div id="${id}" class="admin-banner admin-banner-error" role="alert" hidden></div>`;
  for (const id of ["meta-error", "collection-error", "tag-rename-error", "dashboard-error"]) assert.ok(html.includes(banner(id)), id);
  assert.match(html, /<main[^>]*id="admin-app"[^>]*>\s*<div id="dashboard-error"/);
  for (const [form, id] of [["meta-form", "meta-error"], ["collection-form", "collection-error"], ["tag-rename-form", "tag-rename-error"]]) {
    assert.match(html, new RegExp(`<form id="${form}">\\s*<div id="${id}"`), `${id} first in ${form}`);
  }
  // AND the dropzone is a focusable button and keeps its hint
  const zone = openingTag(html, "admin-dropzone").tag;
  assert.match(zone, /role="button"/);
  assert.match(zone, /tabindex="0"/);
  assert.match(zone, /aria-label="Upload photos"/);
  assert.ok(enclosed(html, "admin-dropzone", "</section>").includes("Supports JPEG, PNG, WebP, GIF, AVIF (max 25 MiB)"));
});

test("admin-ux-wiring #2: admin.css has the focus, disabled, status, banner and token rules", () => {
  // GIVEN the admin stylesheet without comments
  const css = read("admin.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
  const rule = (sel) => rules.find((r) => r.sel.split(",").map((x) => x.trim()).includes(sel));
  const body = (sel) => rule(sel)?.body ?? "";
  // THEN the global rules exist
  assert.match(css, /(^|[\s,}/])\[hidden\]\s*\{\s*display:\s*none\s*!important;?\s*\}/);
  assert.match(body(":focus-visible"), /outline:\s*2px solid var\(--primary\)/);
  assert.match(body(":focus-visible"), /outline-offset:\s*2px/);
  assert.doesNotMatch(css, /outline:\s*(none|0)\b/);
  assert.match(body("button:disabled"), /opacity:\s*0\.55/);
  assert.match(body("button:disabled"), /cursor:\s*not-allowed/);
  assert.match(body(".photo-status"), /height:\s*180px/);
  assert.match(body('.photo-card[data-status="error"] .photo-status'), /var\(--danger\)/);
  assert.match(body('.photo-card[data-status="pending"] .photo-status'), /var\(--fg-muted\)/);
  assert.match(body(".upload-ok"), /var\(--success\)/);
  assert.match(body(".upload-fail"), /var\(--danger\)/);
  assert.match(body(".upload-pending"), /var\(--fg-muted\)/);
  assert.match(body("#tags-list"), /display:\s*flex/);
  assert.match(body("#tags-list"), /flex-wrap:\s*wrap/);
  assert.match(body("#tags-list"), /gap:\s*0\.4rem/);
  assert.ok(rule(".tag-item"), ".tag-item rule exists");
  assert.doesNotMatch(body(".tag-item"), /margin/);
  assert.match(body(".cover-option.is-selected"), /border-color:\s*var\(--primary\)/);
  assert.doesNotMatch(css, /var\(--accent/);
  assert.ok(rule(".admin-banner"), ".admin-banner rule exists");
  assert.match(body(".admin-banner-error"), /var\(--danger\)/);
  assert.match(body(".field input:focus"), /border-color/);
});

test("admin markup embeds the location picker inside #upload-section with hidden map", () => {
  const html = read("index.html");
  const uploadBody = enclosed(html, "upload-section", "</section>");
  assert.ok(uploadBody, "upload-section exists");
  const picker = openingTag(uploadBody, "upload-location-picker");
  assert.ok(picker, "#upload-location-picker exists inside #upload-section");
  for (const id of [
    "upload-location-search",
    "upload-location-search-btn",
    "upload-location-results",
    "upload-location-attribution",
    "upload-lat",
    "upload-lng",
    "upload-location-map-btn",
    "upload-location-map",
    "upload-location-recent",
  ]) {
    assert.ok(openingTag(uploadBody, id), `#${id} exists inside #upload-section`);
  }
  assert.match(openingTag(uploadBody, "upload-location-map").tag, /\shidden(?=[\s>=])/);
});

test("admin markup and css include #photos-filter-bar, tabbed tools shell, unified tag bar, collection cover thumbnails, and AI pending badge styles", () => {
  const html = read("index.html");
  const filterBar = openingTag(html, "photos-filter-bar");
  assert.ok(filterBar, "#photos-filter-bar exists");
  assert.match(filterBar.tag, /\shidden(?=[\s>=])/);
  assert.equal(openingTag(html, "tags-section"), null, "#tags-section is unified into #tag-bar");
  assert.equal(openingTag(html, "tags-menu"), null, "#tags-menu is unified into #tag-bar");
  assert.equal(openingTag(html, "tags-list"), null, "#tags-list is unified into #tag-bar");
  const tabsShell = openingTag(html, "admin-tabs-shell");
  assert.ok(tabsShell, "#admin-tabs-shell exists");
  const tablist = openingTag(html, "admin-tablist");
  assert.ok(tablist, "#admin-tablist exists");
  assert.match(tablist.tag, /role="tablist"/);
  for (const [tabId, panelId, selected] of [
    ["tab-upload", "upload-section", "true"],
    ["tab-collections", "collections-section", "false"],
    ["tab-ig", "ig-section", "false"],
  ]) {
    const tab = openingTag(html, tabId);
    assert.ok(tab, `#${tabId} exists`);
    assert.match(tab.tag, /role="tab"/);
    assert.match(tab.tag, new RegExp(`aria-selected="${selected}"`));
    assert.match(tab.tag, new RegExp(`aria-controls="${panelId}"`));
    const panel = openingTag(html, panelId);
    assert.ok(panel, `#${panelId} exists`);
    assert.match(panel.tag, /role="tabpanel"/);
    assert.match(panel.tag, new RegExp(`aria-labelledby="${tabId}"`));
  }
  assert.match(openingTag(html, "collections-section").tag, /\shidden(?=[\s>=])/);
  assert.match(openingTag(html, "ig-section").tag, /\shidden(?=[\s>=])/);
  assert.ok(openingTag(html, "admin-tabs-toggle"), "#admin-tabs-toggle exists");
  const catalog = openingTag(html, "catalog-section");
  assert.ok(catalog, "#catalog-section exists and stays always visible");
  assert.doesNotMatch(catalog.tag, /\shidden(?=[\s>=])/);
  const css = read("admin.css");
  assert.match(css, /\.admin-tablist\b/);
  assert.match(css, /\.admin-tab\b/);
  assert.match(css, /\.tag-manage-actions\b/);
  assert.match(css, /touch-action:\s*manipulation/);
  assert.match(css, /user-select:\s*none/);
  assert.match(css, /\.collection-cover-thumb/);
  assert.match(css, /\.collection-cover-placeholder/);
  assert.match(css, /\.ai-pending-badge/);
  assert.match(css, /\.photos-filter-bar/);
});

test("admin-a11y-mobile: accessible labels, help modal dialog, and 640px mobile stylesheet rules exist", () => {
  const html = read("index.html");
  assert.match(openingTag(html, "auth-nav").tag, /aria-label="Account"/);
  assert.match(openingTag(html, "meta-tag-input").tag, /aria-label="Add tag"/);
  assert.match(openingTag(html, "upload-tag-input").tag, /aria-label="Add tag"/);
  assert.match(openingTag(html, "meta-lat").tag, /aria-label="Latitude"/);
  assert.match(openingTag(html, "meta-lng").tag, /aria-label="Longitude"/);
  assert.match(openingTag(html, "upload-lat").tag, /aria-label="Latitude"/);
  assert.match(openingTag(html, "upload-lng").tag, /aria-label="Longitude"/);
  const help = openingTag(html, "admin-help-modal").tag;
  assert.match(help, /role="dialog"/);
  assert.match(help, /aria-modal="true"/);
  assert.match(help, /aria-labelledby="admin-help-modal-title"/);
  assert.ok(openingTag(html, "admin-help-modal-title"), "#admin-help-modal-title exists");
  assert.ok(openingTag(html, "admin-help-close"), "#admin-help-close exists");
  const css = read("admin.css");
  assert.match(css, /@media\s*\(max-width:\s*640px\)/);
  assert.match(css, /header\.admin-header[\s\S]*flex-wrap:\s*wrap/);
});

test("admin-ig-import: every #ig-* id admin.js uses exists in index.html and ig-section is a signed-out control", () => {
  // GIVEN the admin controller and page markup
  const js = read("admin.js");
  const html = read("index.html");
  // WHEN every "ig-..." id looked up through the `$` alias or `delegate` in admin.js is collected
  const ids = new Set([...js.matchAll(/(?:\$|delegate)\(\s*["'`](ig-[a-z0-9-]+)["'`]\s*[,)]/g)].map((m) => m[1]));
  // THEN the core view ids are used, and each one is in the markup
  for (const required of ["ig-section", "ig-archives-list", "ig-archive-modal", "ig-grid", "ig-zip-input", "ig-import-tags"]) {
    assert.ok(ids.has(required), `admin.js uses #${required}`);
  }
  for (const id of ids) assert.ok(openingTag(html, id), `index.html has id="${id}"`);
  // AND ig-section is hidden through the signed-out CONTROL_IDS path
  const list = /const CONTROL_IDS = \[([^\]]*)\]/.exec(js);
  assert.ok(list && /"ig-section"/.test(list[1]), "CONTROL_IDS includes ig-section");
});

test("admin-ig-import: archive section and modal markup carry the spec ids and actions", () => {
  const html = read("index.html");
  const section = openingTag(html, "ig-section");
  assert.equal(section?.name, "section");
  assert.match(enclosed(html, "ig-section", "</section>"), /Instagram archives/);
  assert.match(openingTag(html, "ig-new-archive").tag, /data-action="ig-new-archive"/);
  const modal = openingTag(html, "ig-archive-modal");
  assert.match(modal.tag, /role="dialog"/);
  assert.match(modal.tag, /\bhidden\b/);
  assert.match(openingTag(html, "ig-delete-archive").tag, /data-action="ig-delete-archive"/);
  assert.match(openingTag(html, "ig-reindex").tag, /data-action="ig-reindex"/);
  assert.match(openingTag(html, "ig-import").tag, /data-action="ig-import"/);
  const input = openingTag(html, "ig-zip-input").tag;
  assert.match(input, /type="file"/);
  assert.match(input, /\bmultiple\b/);
  assert.match(input, /accept="\.zip"/);
  const filter = enclosed(html, "ig-status-filter", "</select>");
  for (const s of ["all", "new", "imported", "skipped", "removed", "unavailable"]) {
    assert.match(filter, new RegExp(`value="${s}"`));
  }
  for (const id of ["ig-archive-title", "ig-zip-list", "ig-zip-count", "ig-warnings", "ig-search", "ig-grid", "ig-import-tags",
    "ig-import-collection", "ig-import-lat", "ig-import-lng", "ig-reimport-removed", "ig-skip", "ig-unskip", "ig-more", "ig-banner"]) {
    assert.ok(openingTag(html, id), `index.html has id="${id}"`);
  }
  // The archive modal comes before #meta-modal so the photo editor opened from a card stacks above it.
  assert.ok(openingTag(html, "ig-archive-modal").start < openingTag(html, "meta-modal").start);
});

test("admin-ig-select-keep #1: .ig-action-buttons holds count, Select new loaded, Clear, then Skip, in order", () => {
  // GIVEN the admin page markup
  const html = read("index.html");
  // WHEN the .ig-action-buttons element is read
  const m = /<div class="ig-action-buttons">([\s\S]*?)<\/div>/.exec(html);
  assert.ok(m, ".ig-action-buttons exists");
  const body = m[1];
  // THEN the count, the two selection buttons and Skip come in this order
  const at = (id) => body.search(new RegExp(`\\bid="${id}"`));
  assert.ok(at("ig-selected-count") >= 0, "#ig-selected-count is inside");
  assert.ok(at("ig-selected-count") < at("ig-select-new"));
  assert.ok(at("ig-select-new") < at("ig-clear-selection"));
  assert.ok(at("ig-clear-selection") < at("ig-skip"));
  // AND the buttons are exactly the specified elements
  assert.match(body, /<button type="button" id="ig-select-new" class="ghost sm">Select new loaded<\/button>/);
  assert.match(body, /<button type="button" id="ig-clear-selection" class="ghost sm">Clear<\/button>/);
  // AND every ig-* id admin.js looks up is in the markup (the existing collector, extended to the new ids)
  const js = read("admin.js");
  const ids = new Set([...js.matchAll(/(?:\$|delegate)\(\s*["'`](ig-[a-z0-9-]+)["'`]\s*[,)]/g)].map((x) => x[1]));
  for (const id of ["ig-select-new", "ig-clear-selection"]) assert.ok(ids.has(id), `admin.js looks up #${id}`);
  for (const id of ids) assert.ok(openingTag(html, id), `index.html has id="${id}"`);
});

test("admin-tag-autocomplete: one datalist backs the upload and edit tag inputs", () => {
  // GIVEN the admin page markup
  const html = read("index.html");
  // WHEN the shared datalist is counted
  const lists = [...html.matchAll(/<datalist\b[^>]*\bid="admin-tag-options"[^>]*>/g)];
  // THEN exactly one exists
  assert.equal(lists.length, 1);
  // AND both tag inputs point at it
  for (const id of ["upload-tag-input", "meta-tag-input"]) {
    const input = openingTag(html, id);
    assert.ok(input, `#${id} exists`);
    assert.match(input.tag, /\blist="admin-tag-options"/, `#${id} uses the shared datalist`);
  }
});

test("admin-undo-toast: the toast region is a polite live status and its CSS uses dark tokens and fits 375 px", () => {
  // GIVEN the admin page and stylesheet
  const html = read("index.html");
  const css = read("admin.css");
  // THEN #undo-toasts is a polite status region
  const region = openingTag(html, "undo-toasts");
  assert.ok(region, "#undo-toasts exists");
  assert.match(region.tag, /\brole="status"/);
  assert.match(region.tag, /\baria-live="polite"/);
  // AND the toast block takes its colours from the shared tokens, not literals
  const block = /\.undo-toast\s*\{([^}]*)\}/.exec(css);
  assert.ok(block, ".undo-toast rule exists");
  assert.match(block[1], /background:\s*var\(--bg-card\)/);
  assert.match(block[1], /border:\s*1px solid var\(--border\)/);
  assert.doesNotMatch(block[1], /#[0-9a-f]{3,6}\b/i);
  // AND the stack is capped to the viewport so it fits a 375 px screen
  const stack = /\.undo-toasts\s*\{([^}]*)\}/.exec(css);
  assert.match(stack[1], /width:\s*min\(92vw, 24rem\)/);
});

// ---- admin-phone-grid: static assertions on the 640px phone block of admin.css ----

const collapse = (s) => s.replace(/\s+/g, " ").trim();

// Splits `text` on commas at parenthesis depth 0 only, so `:is(a, b)` stays one piece.
function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let cur = "";
  for (const ch of text) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  parts.push(cur);
  return parts.map(collapse).filter(Boolean);
}

// Parses CSS (comments stripped) into rules: { selectors, decls: [[prop, value]], media, offset }.
// `media` is the enclosing @media prelude (collapsed) or null; `offset` is the rule's start in the stripped text.
function parseCss(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [];
  const medias = [];
  const walk = (from, to, media) => {
    let i = from;
    while (i < to) {
      const open = text.indexOf("{", i);
      if (open === -1 || open >= to) break;
      // Find the matching close brace.
      let depth = 1;
      let j = open + 1;
      while (j < to && depth > 0) {
        if (text[j] === "{") depth++;
        else if (text[j] === "}") depth--;
        j++;
      }
      const prelude = collapse(text.slice(i, open));
      const bodyText = text.slice(open + 1, j - 1);
      if (prelude.startsWith("@media")) {
        medias.push({ prelude, offset: i + (text.slice(i, open).length - text.slice(i, open).trimStart().length) });
        walk(open + 1, j - 1, prelude);
      } else if (!prelude.startsWith("@")) {
        const decls = bodyText
          .split(";")
          .map((d) => d.trim())
          .filter(Boolean)
          .map((d) => {
            const k = d.indexOf(":");
            return [d.slice(0, k).trim(), collapse(d.slice(k + 1))];
          });
        rules.push({ selectors: splitTopLevel(prelude), decls, media, offset: i });
      }
      i = j;
    }
  };
  walk(0, text.length, null);
  return { rules, medias };
}

const PHONE = "@media (max-width: 640px)";
const declares = (rule, prop, value) => rule.decls.some(([p, v]) => p === prop && v === value);
const phoneRules = (parsed) => parsed.rules.filter((r) => r.media === PHONE);
const phoneRule = (parsed, selector) => phoneRules(parsed).find((r) => r.selectors.length === 1 && r.selectors[0] === selector);
// Cascade-aware lookup: the value `prop` finally takes for `selector` among `rules` (source order, last wins).
// A rule counts when one of its selectors is `selector` or a descendant form ending in it (`.x .photo-info`).
const effective = (rules, selector, prop) => {
  let value;
  for (const r of rules) {
    if (!r.selectors.some((s) => s === selector || s.endsWith(` ${selector}`))) continue;
    for (const [p, v] of r.decls) if (p === prop) value = v;
  }
  return value;
};
const phoneIs = (parsed, selector, prop, value) => effective(phoneRules(parsed), selector, prop) === value;
const desktopRules = (parsed) => parsed.rules.filter((r) => r.media === null);

test("admin-phone-grid #1: the phone grid has auto-fill 130px tracks, a 0.6rem gap and no single column", () => {
  // GIVEN the parsed admin stylesheet
  const parsed = parseCss(read("admin.css"));
  // WHEN the phone-block rules whose selector list contains .photo-admin-grid are collected
  const grid = phoneRules(parsed).filter((r) => r.selectors.some((s) => s.includes("photo-admin-grid")));
  // THEN a phone rule targets it, and the value the cascade ends on (last rule wins) is the two-column track list and the gap
  assert.ok(grid.length > 0, "a phone rule targets .photo-admin-grid");
  assert.equal(effective(grid, ".photo-admin-grid", "grid-template-columns"), "repeat(auto-fill, minmax(130px, 1fr))",
    "final phone grid-template-columns is repeat(auto-fill, minmax(130px, 1fr))");
  assert.equal(effective(grid, ".photo-admin-grid", "gap"), "0.6rem", "final phone gap is 0.6rem");
  // AND no phone rule on it declares the single-column track at all
  assert.ok(!grid.some((r) => declares(r, "grid-template-columns", "1fr")), "no phone rule declares grid-template-columns: 1fr");
  // AND no phone selector wraps it in a more specific form that could override the shared rule
  assert.deepEqual(grid.flatMap((r) => r.selectors).filter((s) => s !== ".photo-admin-grid"), []);
});

test("admin-phone-grid #2: the phone .photo-card may shrink below its content width", () => {
  // GIVEN the parsed admin stylesheet
  const parsed = parseCss(read("admin.css"));
  // WHEN the phone block's rule for exactly .photo-card is located
  const card = phoneRule(parsed, ".photo-card");
  // THEN it exists and declares min-width: 0
  assert.ok(card, "phone .photo-card rule exists");
  assert.ok(phoneIs(parsed, ".photo-card", "min-width", "0"), "final phone .photo-card min-width is 0");
});

test("admin-phone-grid #3: the phone .photo-info and .photo-actions are compact and the actions wrap", () => {
  // GIVEN the parsed admin stylesheet
  const parsed = parseCss(read("admin.css"));
  // WHEN the phone block's .photo-info and .photo-actions rules are located
  const info = phoneRule(parsed, ".photo-info");
  const actions = phoneRule(parsed, ".photo-actions");
  // THEN .photo-info is compact
  assert.ok(info, "phone .photo-info rule exists");
  assert.ok(phoneIs(parsed, ".photo-info", "padding", "0.5rem"), "phone .photo-info padding is 0.5rem");
  assert.ok(phoneIs(parsed, ".photo-info", "gap", "0.3rem"), "phone .photo-info gap is 0.3rem");
  // AND .photo-actions is compact and wraps
  assert.ok(actions, "phone .photo-actions rule exists");
  assert.ok(phoneIs(parsed, ".photo-actions", "padding", "0.4rem 0.5rem"), "phone .photo-actions padding is 0.4rem 0.5rem");
  assert.ok(phoneIs(parsed, ".photo-actions", "gap", "0.35rem"), "phone .photo-actions gap is 0.35rem");
  assert.ok(phoneIs(parsed, ".photo-actions", "flex-wrap", "wrap"), "phone .photo-actions wraps");
});

test("admin-phone-grid #4: the phone image is 120px and the placeholder grows from a 120px minimum", () => {
  // GIVEN the parsed admin stylesheet
  const parsed = parseCss(read("admin.css"));
  // WHEN the phone block's .photo-card img and .photo-status rules are located
  const img = phoneRule(parsed, ".photo-card img");
  const status = phoneRule(parsed, ".photo-status");
  // THEN the image is 120px tall
  assert.ok(img, "phone .photo-card img rule exists");
  assert.ok(phoneIs(parsed, ".photo-card img", "height", "120px"), "phone .photo-card img height is 120px");
  // AND the placeholder is auto-height with a 120px minimum
  assert.ok(status, "phone .photo-status rule exists");
  assert.ok(phoneIs(parsed, ".photo-status", "height", "auto"), "phone .photo-status height is auto");
  assert.ok(phoneIs(parsed, ".photo-status", "min-height", "120px"), "phone .photo-status declares min-height: 120px");
});

test("admin-phone-grid #5: one card-scoped :is() rule wraps long words in the six card text classes", () => {
  // GIVEN the parsed admin stylesheet
  const parsed = parseCss(read("admin.css"));
  // WHEN the phone block's selectors starting `.photo-card :is(` are collected (top-level comma split)
  const hits = [];
  for (const r of phoneRules(parsed)) {
    for (const s of r.selectors) if (s.startsWith(".photo-card :is(")) hits.push({ rule: r, selector: s });
  }
  // THEN exactly one exists
  assert.equal(hits.length, 1, "exactly one `.photo-card :is(` selector in the phone block");
  const { rule, selector } = hits[0];
  // AND its :is() argument lists exactly the six classes
  const arg = /^\.photo-card :is\((.*)\)$/.exec(selector);
  assert.ok(arg, "selector is exactly `.photo-card :is(...)`");
  const classes = splitTopLevel(arg[1]).sort();
  assert.deepEqual(classes, [".ig-muted", ".photo-desc", ".photo-status", ".tag-badge", ".tile-collection", ".tile-tag"]);
  // AND the rule wraps anywhere and may shrink
  assert.ok(declares(rule, "overflow-wrap", "anywhere"), "declares overflow-wrap: anywhere");
  assert.ok(declares(rule, "min-width", "0"), "declares min-width: 0");
  // AND no later phone rule for the same selector overrides either value
  assert.equal(effective(phoneRules(parsed), selector, "overflow-wrap"), "anywhere", "final overflow-wrap is anywhere");
  assert.equal(effective(phoneRules(parsed), selector, "min-width"), "0", "final min-width is 0");
});

test("admin-phone-grid #6: overflow-wrap never reaches .tag-badge, .ig-muted or the #ig-* counters outside .photo-card", () => {
  // GIVEN the parsed admin stylesheet
  const parsed = parseCss(read("admin.css"));
  // WHEN every rule declaring overflow-wrap is collected
  const wrapping = parsed.rules.filter((r) => r.decls.some(([p]) => p === "overflow-wrap"));
  assert.ok(wrapping.length > 0, "some rule declares overflow-wrap");
  const protectedRe = /(\.tag-badge|\.ig-muted|#ig-total|#ig-zip-count|#ig-selected-count|#ig-empty)(?![\w-])/;
  // THEN each selector that targets one of those is scoped under .photo-card
  const unscoped = [];
  for (const r of wrapping) {
    for (const s of r.selectors) if (protectedRe.test(s) && !/^\.photo-card[\s.:#\[]/.test(s)) unscoped.push(s);
  }
  assert.deepEqual(unscoped, []);
});

test("admin-phone-grid #7: #ig-grid inherits the phone grid because the single phone block follows .ig-grid and adds no .ig-grid rule", () => {
  // GIVEN the stylesheet text, its parse and the markup
  const css = read("admin.css");
  const parsed = parseCss(css);
  const html = read("index.html");
  // WHEN the @media blocks, the .ig-grid rule and the #ig-grid tag are inspected
  // THEN exactly one @media block exists, and it is the 640px one
  assert.equal([...css.matchAll(/@media/g)].length, 1, "exactly one @media block");
  assert.equal(parsed.medias.length, 1);
  assert.equal(parsed.medias[0].prelude, PHONE);
  // AND the top-level .ig-grid grid rule appears before the phone block
  const igGrid = parsed.rules.find((r) => r.media === null && r.selectors.length === 1 && r.selectors[0] === ".ig-grid"
    && r.decls.some(([p]) => p === "grid-template-columns"));
  assert.ok(igGrid, "top-level .ig-grid rule with grid-template-columns exists");
  assert.ok(igGrid.offset < parsed.medias[0].offset, ".ig-grid rule comes before the phone block");
  // AND no phone rule on .ig-grid sets columns or gap
  const igPhone = phoneRules(parsed).filter((r) => r.selectors.some((s) => s.includes("ig-grid"))
    && r.decls.some(([p]) => p === "grid-template-columns" || p === "gap"));
  assert.deepEqual(igPhone.map((r) => r.selectors), []);
  // AND #ig-grid carries both classes
  const cls = /\bclass="([^"]*)"/.exec(openingTag(html, "ig-grid").tag);
  assert.ok(cls, "#ig-grid has a class attribute");
  const names = cls[1].split(/\s+/);
  assert.ok(names.includes("photo-admin-grid") && names.includes("ig-grid"), "#ig-grid has photo-admin-grid and ig-grid");
});

test("admin-phone-grid #8: the desktop grid, image, placeholder and info values are unchanged", () => {
  // GIVEN the parsed admin stylesheet
  const parsed = parseCss(read("admin.css"));
  // WHEN the rules outside every @media block are looked up
  // (cascade-aware: the last top-level rule for the selector decides, so a later override fails)
  const has = (selector, prop, value) => effective(desktopRules(parsed), selector, prop) === value;
  // THEN each desktop value is as before
  assert.ok(has(".photo-admin-grid", "grid-template-columns", "repeat(auto-fill, minmax(260px, 1fr))"));
  assert.ok(has(".photo-admin-grid", "gap", "1.25rem"));
  assert.ok(has(".ig-grid", "grid-template-columns", "repeat(auto-fill, minmax(200px, 1fr))"));
  assert.ok(has(".ig-grid", "gap", "0.9rem"));
  assert.ok(has(".photo-card img", "height", "180px"));
  assert.ok(has(".photo-status", "height", "180px"));
  assert.ok(has(".photo-info", "padding", "0.85rem"));
});

// Attribute value of `name` on an opening tag string, or null.
function attr(tag, name) {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? m[1] : null;
}

// Rows of the .shortcut-table inside #admin-help-modal as [firstCellHtml, secondCellHtml].
function helpRows(html) {
  const open = openingTag(html, "admin-help-modal");
  const table = /<table class="shortcut-table">([\s\S]*?)<\/table>/.exec(html.slice(open.end));
  assert.ok(table, ".shortcut-table exists in #admin-help-modal");
  return [...table[1].matchAll(/<tr>\s*<td>([\s\S]*?)<\/td>\s*<td>([\s\S]*?)<\/td>\s*<\/tr>/g)].map((m) => [m[1], m[2]]);
}

const SAVE_KEYS = "<kbd>Ctrl</kbd>/<kbd>\u2318</kbd> + <kbd>Enter</kbd>";

test("admin-save-shortcut: #meta-save is a primary submit button that names the shortcut and keeps its text", () => {
  // GIVEN the admin page markup
  const html = read("index.html");
  // WHEN the opening tag of #meta-save is read
  const open = openingTag(html, "meta-save");
  // THEN it is a primary submit button announcing the shortcut
  assert.equal(open.name, "button");
  assert.equal(attr(open.tag, "type"), "submit");
  assert.equal(attr(open.tag, "class"), "primary");
  assert.equal(attr(open.tag, "aria-keyshortcuts"), "Control+Enter Meta+Enter");
  assert.equal(attr(open.tag, "title"), "Save (Ctrl+Enter or \u2318+Enter)");
  // AND its text is unchanged
  assert.equal(enclosed(html, "meta-save", "</button>"), "Save Changes");
});

test("admin-save-shortcut: the shortcuts help table ends with Backspace then the save-shortcut row", () => {
  // GIVEN the admin page markup
  const html = read("index.html");
  // WHEN the rows of the help modal's shortcut table are read
  const rows = helpRows(html);
  // THEN there are 7 rows, Backspace is row 6 and the save shortcut is row 7
  assert.equal(rows.length, 7);
  assert.equal(rows[5][0], "<kbd>Backspace</kbd>");
  assert.equal(rows[6][0], SAVE_KEYS);
  assert.equal(rows[6][1], "Save photo details (photo editor)");
});

test("admin-save-shortcut: exactly one help row documents the save shortcut", () => {
  // GIVEN the admin page markup
  const html = read("index.html");
  // WHEN the help rows are searched for the save-shortcut first cell
  const matches = helpRows(html).filter((r) => r[0] === SAVE_KEYS);
  // THEN exactly one row has it
  assert.equal(matches.length, 1);
});

// ---------------------------------------------------------------------------
// Bulk location dialog (bulk-location-markup #1-#4)
// ---------------------------------------------------------------------------
const FORM_OPEN = '<form id="bulk-location-form" novalidate>';

// Markup between the bulk form's opening tag and its closing </form>, or null.
function bulkFormBody(html) {
  const at = html.indexOf(FORM_OPEN);
  if (at === -1) return null;
  const close = html.indexOf("</form>", at);
  return close === -1 ? null : html.slice(at + FORM_OPEN.length, close);
}

test("bulk-location-markup #1: #bulk-location is a hidden modal dialog whose card holds the title before the form", () => {
  // GIVEN the admin page markup
  const html = read("index.html");
  // WHEN the #bulk-location opening tag and its contents are read
  const dialog = openingTag(html, "bulk-location");
  assert.ok(dialog, "element id=\"bulk-location\" exists");
  const body = divBody(html, "bulk-location");
  assert.ok(body, "#bulk-location is closed by a balanced </div>");
  // THEN the tag carries the exact dialog attributes
  assert.equal(
    dialog.tag,
    '<div id="bulk-location" class="modal" role="dialog" aria-modal="true" aria-labelledby="bulk-location-title" hidden>',
  );
  // AND a .modal-card holds the title heading before the novalidate form
  const card = /<div class="modal-card">/.exec(body);
  assert.ok(card, "a .modal-card is inside #bulk-location");
  // Close the card at its balanced </div>, so content after it does not count as inside.
  let depth = 1;
  let cardEnd = -1;
  const divs = /<(\/?)div\b[^>]*>/g;
  divs.lastIndex = card.index + card[0].length;
  for (let m = divs.exec(body); m; m = divs.exec(body)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) {
      cardEnd = m.index;
      break;
    }
  }
  assert.ok(cardEnd > -1, "the .modal-card is closed by a balanced </div>");
  const inCard = body.slice(card.index + card[0].length, cardEnd);
  const title = inCard.indexOf('<h3 id="bulk-location-title">');
  const form = inCard.indexOf(FORM_OPEN);
  assert.ok(title > -1, "the title is inside the card");
  assert.ok(form > title, "the form is inside the card, after the title");
});

test("bulk-location-markup #2: #bulk-location-form starts with the error banner, then the picker parts in order", () => {
  // GIVEN the admin page markup
  const html = read("index.html");
  // WHEN the form body is read in document order
  const form = bulkFormBody(html);
  assert.ok(form, "#bulk-location-form (novalidate) exists");
  // THEN it starts with the hidden error banner
  assert.ok(
    form.trimStart().startsWith('<div id="bulk-location-error" class="admin-banner admin-banner-error" role="alert" hidden></div>'),
    "error banner comes first",
  );
  // AND the picker holds the search, results, attribution, coordinates, map button, map and recent parts
  const picker = openingTag(form, "bulk-location-picker");
  assert.ok(picker, "#bulk-location-picker is inside the form");
  assert.equal(tagAttrs(picker.tag).class, "location-picker");
  const body = divBody(form, "bulk-location-picker");
  assert.ok(body, "#bulk-location-picker is closed by a balanced </div>");
  const search = openingTag(body, "bulk-location-search");
  assert.equal(tagAttrs(search?.tag ?? "").placeholder, "Search city or place…");
  const searchBtn = openingTag(body, "bulk-location-search-btn");
  assert.equal(tagAttrs(searchBtn?.tag ?? "").title, "Search place");
  assert.equal(enclosed(body, "bulk-location-search-btn", "</button>"), "🔍");
  const results = openingTag(body, "bulk-location-results");
  assert.ok(results, "#bulk-location-results exists");
  const recent = openingTag(body, "bulk-location-recent");
  assert.ok(recent, "#bulk-location-recent exists");
  assert.match(recent.tag, /\shidden(?=[\s>=])/);
  const searchWrapOpen = /<div\b[^>]*class="location-search-wrap"[^>]*>/.exec(body);
  assert.ok(searchWrapOpen, ".location-search-wrap exists");
  assert.ok(searchWrapOpen.index < results.start && results.start < recent.start, "#bulk-location-recent sits inside .location-search-wrap after results");
  const attribution = openingTag(body, "bulk-location-attribution");
  assert.ok(attribution, "#bulk-location-attribution exists");
  assert.equal(enclosed(body, "bulk-location-attribution", "</small>"), "Search © OpenStreetMap contributors");
  const lat = openingTag(body, "bulk-lat");
  const lng = openingTag(body, "bulk-lng");
  assert.deepEqual(
    { type: tagAttrs(lat?.tag ?? "").type, step: tagAttrs(lat?.tag ?? "").step, min: tagAttrs(lat?.tag ?? "").min, max: tagAttrs(lat?.tag ?? "").max, label: tagAttrs(lat?.tag ?? "")["aria-label"] },
    { type: "number", step: "any", min: "-90", max: "90", label: "Latitude" },
  );
  assert.deepEqual(
    { type: tagAttrs(lng?.tag ?? "").type, step: tagAttrs(lng?.tag ?? "").step, min: tagAttrs(lng?.tag ?? "").min, max: tagAttrs(lng?.tag ?? "").max, label: tagAttrs(lng?.tag ?? "")["aria-label"] },
    { type: "number", step: "any", min: "-180", max: "180", label: "Longitude" },
  );
  const mapBtn = openingTag(body, "bulk-location-map-btn");
  assert.equal(tagAttrs(mapBtn?.tag ?? "").title, "Pick on map");
  assert.equal(enclosed(body, "bulk-location-map-btn", "</button>"), "📍");
  const map = openingTag(body, "bulk-location-map");
  assert.ok(map, "#bulk-location-map exists");
  assert.match(map.tag, /\shidden(?=[\s>=])/);
  const order = [search, searchBtn, results, recent, attribution, lat, lng, mapBtn, map].map((t) => t.start);
  for (let i = 1; i < order.length; i++) assert.ok(order[i] > order[i - 1], `picker part ${i} follows part ${i - 1}`);
});

test("bulk-location-markup #3: Cancel and Set location sit after the coordinate fields inside the same form", () => {
  // GIVEN the admin page markup
  const html = read("index.html");
  // WHEN the buttons of #bulk-location-form are read
  const form = bulkFormBody(html);
  assert.ok(form, "#bulk-location-form (novalidate) exists");
  const cancelAt = form.indexOf('<button type="button" id="bulk-location-cancel"');
  const saveAt = form.indexOf('<button type="submit" id="bulk-location-save"');
  // THEN both buttons are inside the form and follow #bulk-lat and #bulk-lng
  assert.ok(cancelAt !== -1, "Cancel button is inside the form");
  assert.ok(saveAt !== -1, "submit button is inside the form");
  const lat = openingTag(form, "bulk-lat");
  const lng = openingTag(form, "bulk-lng");
  assert.ok(lat && lng, "coordinate fields are inside the form");
  assert.ok(cancelAt > lat.start && cancelAt > lng.start, "Cancel follows both coordinate fields");
  assert.ok(saveAt > lat.start && saveAt > lng.start, "Set location follows both coordinate fields");
  // AND their texts are exact
  assert.equal(enclosed(form, "bulk-location-cancel", "</button>"), "Cancel");
  assert.equal(enclosed(form, "bulk-location-save", "</button>"), "Set location");
});

test("bulk-location-markup #4: the dialog holds no pictographic characters beyond the search and map-pin buttons", () => {
  // GIVEN the admin page markup
  const html = read("index.html");
  // WHEN the pictographic characters of the #bulk-location dialog are collected
  // (the (c) sign in the OpenStreetMap attribution is text, not an emoji, so it is left out)
  const at = openingTag(html, "bulk-location");
  assert.ok(at, "#bulk-location exists");
  const dialog = divBody(html, "bulk-location");
  assert.ok(dialog, "#bulk-location is closed by a balanced </div>");
  const found = (dialog.match(/\p{Extended_Pictographic}/gu) ?? []).filter((c) => c !== "\u00A9");
  // THEN they are exactly the search and map-pin buttons
  assert.deepEqual(found.sort(), ["🔍", "📍"].sort());
});

test("photo-preview-markup: index.html has #meta-preview and #photo-preview-modal stacked after #meta-modal, and admin.css preserves image aspect ratio", () => {
  const html = read("index.html");
  const css = read("admin.css");

  const metaBody = divBody(html, "meta-modal");
  assert.ok(metaBody, "#meta-modal exists");
  const metaPreview = openingTag(metaBody, "meta-preview");
  assert.equal(metaPreview?.name, "button");
  assert.match(metaPreview.tag, /\shidden(?=[\s>=])/);
  assert.equal(enclosed(metaBody, "meta-preview", "</button>"), "Preview");

  const previewModal = openingTag(html, "photo-preview-modal");
  assert.ok(previewModal, "#photo-preview-modal exists");
  assert.match(previewModal.tag, /\bclass="modal photo-preview-modal"/);
  assert.match(previewModal.tag, /\brole="dialog"/);
  assert.match(previewModal.tag, /\baria-modal="true"/);
  assert.match(previewModal.tag, /\shidden(?=[\s>=])/);
  assert.ok(
    openingTag(html, "meta-modal").start < previewModal.start,
    "#photo-preview-modal comes after #meta-modal so it stacks above the editor",
  );

  const previewBody = divBody(html, "photo-preview-modal");
  assert.ok(previewBody, "#photo-preview-modal is closed by a balanced </div>");
  assert.equal(openingTag(previewBody, "photo-preview-close")?.name, "button");
  assert.equal(openingTag(previewBody, "photo-preview-img")?.name, "img");
  const caption = openingTag(previewBody, "photo-preview-caption");
  assert.equal(caption?.name, "p");
  assert.match(caption.tag, /\shidden(?=[\s>=])/);

  const imgRule = /(^|[\s,}])\.photo-preview-img\s*\{([^}]*)\}/.exec(css);
  assert.ok(imgRule, ".photo-preview-img rule exists");
  assert.match(imgRule[2], /object-fit:\s*contain\s*;/);
});

test("admin-tweaks-markup: edit modal has thumbnail & resolved place, and .chips-input flows chips horizontally", () => {
  const html = read("index.html");
  const css = read("admin.css");

  const metaBody = divBody(html, "meta-modal");
  assert.ok(metaBody, "#meta-modal exists");
  const thumbWrap = openingTag(metaBody, "meta-thumb-wrap");
  assert.equal(thumbWrap?.name, "div");
  assert.match(thumbWrap.tag, /\shidden(?=[\s>=])/);
  assert.equal(openingTag(metaBody, "meta-thumb")?.name, "img");
  const place = openingTag(metaBody, "meta-location-place");
  assert.equal(place?.name, "small");
  assert.match(place.tag, /\shidden(?=[\s>=])/);

  const spanRule = /\.chips-input\s*>\s*span\s*\{([^}]*)\}/.exec(css);
  assert.ok(spanRule, ".chips-input > span rule exists");
  assert.match(spanRule[1], /display:\s*contents\s*;/);
  const chipRule = /\.chips-input\s+\.chip\s*\{([^}]*)\}/.exec(css);
  assert.ok(chipRule, ".chips-input .chip rule exists");
  assert.match(chipRule[1], /display:\s*inline-flex\s*;/);
});

test("admin markup has a hidden replace dialog with a single image file input and a polite status line", () => {
  // GIVEN the admin page markup
  const html = read("index.html");
  // WHEN the dialog is located
  const modal = openingTag(html, "replace-modal");
  // THEN it is a hidden modal dialog like #upload-modal
  assert.equal(modal?.name, "div");
  assert.match(modal.tag, /\shidden(?=[\s>=])/);
  assert.match(modal.tag, /class="modal"/);
  assert.match(modal.tag, /role="dialog"/);
  assert.match(modal.tag, /aria-modal="true"/);
  const body = divBody(html, "replace-modal");
  assert.ok(body, "#replace-modal is closed");
  // AND it holds the title, the thumbnail with an empty alt, the explanation and Cancel
  assert.match(body, />Replace photo</);
  assert.match(openingTag(body, "replace-thumb")?.tag ?? "", /alt=""/);
  // AND the thumbnail sits in a wrapper the script can hide for photos that are not ready
  assert.match(openingTag(body, "replace-thumb-wrap")?.tag ?? "", /class="meta-thumb-wrap"/);
  assert.ok(body.includes("Tags, description, collection, cover, date, place and Instagram link move to the new file. The current file is deleted."));
  assert.equal(openingTag(body, "replace-cancel")?.name, "button");
  // AND the file input accepts one image
  const input = openingTag(body, "replace-file-input");
  assert.equal(input?.name, "input");
  assert.match(input.tag, /type="file"/);
  assert.match(input.tag, /accept="image\/\*"/);
  assert.doesNotMatch(input.tag, /\bmultiple\b/);
  assert.match(input.tag, /aria-label="Choose the new file"/);
  // AND the status line is a polite live region
  const status = openingTag(body, "replace-status");
  assert.ok(status, "#replace-status exists");
  assert.match(status.tag, /aria-live="polite"/);
  // AND the confirmation notice is a hidden status region on the page
  const notice = openingTag(html, "dashboard-notice");
  assert.ok(notice, "#dashboard-notice exists");
  assert.match(notice.tag, /\shidden(?=[\s>=])/);
  assert.match(notice.tag, /role="status"/);
});

// ---------------------------------------------------------------------------
// From Google Photos buttons
// ---------------------------------------------------------------------------
test("admin markup has hidden From Google Photos buttons in the upload box and the Replace dialog", () => {
  // GIVEN the admin page markup
  const html = read("index.html");
  // WHEN both buttons are located
  for (const id of ["gphotos-upload", "gphotos-replace"]) {
    const btn = openingTag(html, id);
    // THEN each is a hidden type="button" <button>
    assert.equal(btn?.name, "button", `#${id} is a <button>`);
    assert.match(btn.tag, /type="button"/);
    assert.match(btn.tag, /\shidden(?=[\s>=])/);
  }
  // AND the upload button sits in the upload section but outside the dropzone, so its click does not browse files
  const uploadBody = enclosed(html, "upload-section", "</section>");
  assert.ok(openingTag(uploadBody, "gphotos-upload"), "#gphotos-upload is inside #upload-section");
  const zone = openingTag(html, "admin-dropzone");
  const zoneEnd = html.indexOf("</div>", html.indexOf("upload-file-input", zone.end));
  const btnAt = openingTag(html, "gphotos-upload").start;
  assert.ok(btnAt < zone.start || btnAt > zoneEnd, "#gphotos-upload is not inside #admin-dropzone");
  // AND the replace button sits in the Replace dialog
  const replaceBody = html.slice(openingTag(html, "replace-modal").end, html.indexOf("replace-cancel"));
  assert.ok(openingTag(replaceBody, "gphotos-replace"), "#gphotos-replace is inside #replace-modal");
  // AND the upload box has a hidden polite status line
  const status = openingTag(uploadBody, "gphotos-upload-status");
  assert.equal(status?.name, "p");
  assert.match(status.tag, /aria-live="polite"/);
  assert.match(status.tag, /\shidden(?=[\s>=])/);
});

test("all 4 location pickers anchor hidden recent-locations dropdown inside .location-search-wrap after results", () => {
  const html = read("index.html");
  const css = read("admin.css");
  for (const prefix of ["upload", "meta", "photo-edit", "bulk"]) {
    const pickerBody = divBody(html, `${prefix}-location-picker`);
    assert.ok(pickerBody, `#${prefix}-location-picker exists`);
    const wrapOpen = /<div\b[^>]*class="location-search-wrap"[^>]*>/.exec(pickerBody);
    assert.ok(wrapOpen, `#${prefix}-location-picker has .location-search-wrap`);
    const wrapClose = pickerBody.indexOf("</div>", wrapOpen.index);
    // Account for the nested recent-locations <div>...</div> inside .location-search-wrap
    const wrapBody = pickerBody.slice(wrapOpen.index + wrapOpen[0].length, pickerBody.indexOf("</div>", wrapClose + 6));
    const results = openingTag(wrapBody, `${prefix}-location-results`);
    const recent = openingTag(wrapBody, `${prefix}-location-recent`);
    assert.ok(results, `#${prefix}-location-results is inside .location-search-wrap`);
    assert.ok(recent, `#${prefix}-location-recent is inside .location-search-wrap`);
    assert.ok(results.end < recent.start, `#${prefix}-location-recent follows #${prefix}-location-results`);
    assert.equal(tagAttrs(recent.tag).class, "recent-locations");
    assert.match(recent.tag, /\shidden(?=[\s>=])/);
  }
  const parsed = parseCss(css);
  const recentRule = desktopRules(parsed).find((r) => r.selectors.includes(".recent-locations"));
  assert.ok(recentRule, ".recent-locations rule exists");
  assert.ok(declares(recentRule, "position", "absolute"));
  assert.ok(declares(recentRule, "z-index", "50"));
});

test("photo-edit modal uses collapsed adjustments, compact slider grid, and fixed desktop filmstrip with mobile override", () => {
  const html = read("index.html");
  const css = read("admin.css");

  const editBody = divBody(html, "photo-edit-modal");
  assert.ok(editBody, "#photo-edit-modal exists");
  const details = openingTag(editBody, "photo-edit-adjustments");
  assert.equal(details?.name, "details");
  assert.doesNotMatch(details.tag, /\bopen(?=[\s>=])/, "#photo-edit-adjustments starts collapsed");
  const adjBody = enclosed(editBody, "photo-edit-adjustments", "</details>");
  assert.ok(adjBody, "#photo-edit-adjustments is closed");
  assert.equal([...adjBody.matchAll(/\bdata-adj="[^"]+"/g)].length, 8);
  assert.equal([...adjBody.matchAll(/\bdata-adj-val="[^"]+"/g)].length, 8);
  assert.ok(!adjBody.includes("photo-edit-slider-head"), "no .photo-edit-slider-head wrapper inside adjustments");
  assert.ok(adjBody.includes(">Blacks<"), "shortened Blacks label");
  assert.ok(!adjBody.includes("Blacks (Darks)"), "legacy Blacks (Darks) label removed");
  assert.ok(editBody.includes('class="upload-check photo-edit-preset-row"'));
  assert.ok(editBody.includes('class="photo-edit-inline-row"'));
  assert.ok(openingTag(editBody, "photo-edit-straighten"));
  assert.ok(openingTag(editBody, "photo-edit-zoom"));

  const parsed = parseCss(css);
  assert.equal(parsed.medias.length, 1);
  assert.equal(parsed.medias[0].prelude, PHONE);

  const dRule = (sel) => desktopRules(parsed).find((r) => r.selectors.includes(sel));
  const filmstrip = dRule(".photo-edit-filmstrip");
  assert.ok(filmstrip && declares(filmstrip, "flex", "0 0 auto"), "desktop .photo-edit-filmstrip has flex: 0 0 auto");
  const thumb = dRule(".photo-edit-thumb");
  assert.ok(thumb && declares(thumb, "width", "76px") && declares(thumb, "height", "76px"), "desktop .photo-edit-thumb is 76px × 76px");
  assert.ok(thumb.offset < parsed.medias[0].offset, "desktop .photo-edit-thumb precedes @media block");
  const sliderRow = dRule(".photo-edit-slider-row");
  assert.ok(sliderRow && declares(sliderRow, "display", "grid"), ".photo-edit-slider-row uses CSS grid");

  const mobileThumb = phoneRule(parsed, ".photo-edit-thumb");
  assert.ok(mobileThumb && declares(mobileThumb, "width", "56px") && declares(mobileThumb, "height", "56px"), "mobile .photo-edit-thumb is 56px × 56px");
  const mobileBody = phoneRule(parsed, ".photo-edit-body");
  assert.ok(mobileBody && declares(mobileBody, "flex-direction", "column"), "mobile .photo-edit-body stacks vertically");
});
