// Route's Menu: contents and open/close behaviour.
import { esc } from "./route-panel.js";

export function menuHtml({ links = [], themeLabel = "" } = {}) {
  const nav = links
    .filter((l) => !l.hidden)
    .map((l) => `<a class="route-menu-link" href="${esc(l.href)}">${esc(l.text)}</a>`)
    .join("");
  return (
    nav +
    `<button type="button" class="route-menu-item" data-menu="theme">${esc(themeLabel)}</button>` +
    '<button type="button" class="route-menu-item" data-menu="help">Shortcuts &amp; Help</button>' +
    '<a class="route-menu-item" href="/admin/">Admin Portal</a>' +
    '<p class="route-menu-legal">© my.ordinary.click — Images licensed under <a href="/license.html" rel="license">CC BY-SA 4.0 + AI Training Openness Addendum</a>.</p>' +
    '<p class="route-menu-legal"><a href="https://github.com/fok666/ordinary.click">GitHub</a> · Code released under <a href="https://opensource.org/licenses/MIT">MIT</a> license.</p>'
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
