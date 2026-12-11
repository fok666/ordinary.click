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
