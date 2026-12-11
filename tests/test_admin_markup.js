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
