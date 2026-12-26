// Route's Menu: contents and open/close behaviour.
import { esc } from "./route-panel.js";

const SVG_ATTRS =
  'width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
const ICON_THEME =
  `<svg ${SVG_ATTRS}><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" stroke="none"/></svg>`;
const ICON_HELP =
  `<svg ${SVG_ATTRS}><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 0 1 4.8.9c0 1.6-2.3 2-2.3 3.4"/><circle cx="12" cy="17.2" r=".7" fill="currentColor" stroke="none"/></svg>`;
const ICON_ADMIN =
  `<svg ${SVG_ATTRS}><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`;

export function menuHtml({ links = [], themeLabel = "" } = {}) {
  const nav = links
    .filter((l) => !l.hidden)
    .map((l) => `<a class="route-menu-link" href="${esc(l.href)}">${esc(l.text)}</a>`)
    .join("");
  const themeTitle = esc(themeLabel || "Theme");
  return (
    `<nav class="route-menu-nav" aria-label="Sections">${nav}</nav>` +
    '<div class="route-menu-actions" role="group" aria-label="Tools">' +
    `<button type="button" class="route-menu-icon" data-menu="theme" title="${themeTitle}" aria-label="${themeTitle}">${ICON_THEME}</button>` +
    `<button type="button" class="route-menu-icon" data-menu="help" title="Shortcuts &amp; Help" aria-label="Shortcuts &amp; Help">${ICON_HELP}</button>` +
    `<a class="route-menu-icon" href="/admin/" title="Admin Portal" aria-label="Admin Portal">${ICON_ADMIN}</a>` +
    "</div>" +
    '<div class="route-menu-legal">' +
    '<div class="route-menu-copy">© my.ordinary.click</div>' +
    '<div class="route-menu-legal-row"><span class="route-menu-legal-k">Images</span><a href="/license.html" rel="license">CC BY-SA 4.0 + AI Training Openness Addendum</a></div>' +
    '<div class="route-menu-legal-row"><span class="route-menu-legal-k">Code</span><span><a href="https://opensource.org/licenses/MIT">MIT</a> · <a href="https://github.com/fok666/ordinary.click">GitHub</a></span></div>' +
    "</div>"
  );
}

export function createMenu({ doc, button, list, getLinks, themeLabel, onTheme, onHelp } = {}) {
  const isOpen = () => !list.hidden;
  const open = () => {
    list.innerHTML = menuHtml({ links: getLinks(), themeLabel: themeLabel() });
    list.hidden = false;
    button.setAttribute("aria-expanded", "true");
  };
  const close = ({ focus } = {}) => {
    list.hidden = true;
    button.setAttribute("aria-expanded", "false");
    if (focus) button.focus();
  };
  const onButton = () => (isOpen() ? close() : open());
  const onList = (e) => {
    if (e.target.closest('[data-menu="theme"]')) {
      close();
      onTheme();
    } else if (e.target.closest('[data-menu="help"]')) {
      close();
      onHelp(button);
    } else if (e.target.closest("a")) {
      close();
    }
  };
  const onDocClick = (e) => {
    if (isOpen() && !e.target.closest("#route-menu-btn, #route-menu")) close({ focus: true });
  };
  const onKey = (e) => {
    if (e.key === "Escape" && isOpen()) {
      e.preventDefault();
      close({ focus: true });
    }
  };
  button.addEventListener("click", onButton);
  list.addEventListener("click", onList);
  doc.addEventListener("click", onDocClick);
  doc.addEventListener("keydown", onKey);
  return {
    open,
    close,
    isOpen,
    destroy() {
      button.removeEventListener("click", onButton);
      list.removeEventListener("click", onList);
      doc.removeEventListener("click", onDocClick);
      doc.removeEventListener("keydown", onKey);
      close();
    },
  };
}
