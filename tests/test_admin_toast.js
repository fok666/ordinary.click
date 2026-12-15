// Unit tests for site/admin/toast.js: undo-before-delete toasts with injected timers.
// Run: node --test tests/test_admin_toast.js

import test from "node:test";
import assert from "node:assert/strict";

import { createUndoToasts, UNDO_MS } from "../site/admin/toast.js";

const flush = () => new Promise((r) => setImmediate(r));

// Plain fake root: listeners + observable innerHTML.
const makeRoot = () => ({
  innerHTML: "",
  listeners: {},
  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  },
  dispatch(type, target) {
    for (const fn of this.listeners[type] || []) fn({ type, target });
  },
});

// Timers that record callbacks instead of waiting.
const makeTimers = () => {
  const timers = [];
  return {
    timers,
    setTimer(fn, ms) {
      const t = { fn, ms, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimer(t) {
      if (t) t.cleared = true;
    },
  };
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

const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const undoButtonId = (root) => {
  const m = /data-undo-id="(\d+)"/.exec(root.innerHTML);
  return m ? m[1] : null;
};

const setup = () => {
  const root = makeRoot();
  const t = makeTimers();
  const changes = [];
  const undo = createUndoToasts({
    root,
    esc,
    onChange: () => changes.push(root.innerHTML),
    setTimer: t.setTimer,
    clearTimer: t.clearTimer,
  });
  const clickUndo = (id) => root.dispatch("click", { closest: (sel) => (sel === "[data-undo-id]" ? { dataset: { undoId: String(id) } } : null) });
  return { root, t, changes, undo, clickUndo };
};

test("the undo window is five seconds", () => {
  assert.equal(UNDO_MS, 5000);
});

test("schedule shows an escaped Deleted label with an Undo button, marks the key pending and starts a 5 s timer", () => {
  const { root, t, undo, changes } = setup();
  const commit = () => Promise.resolve();

  const ok = undo.schedule({ key: "tag:<b>x", label: 'tag "<b>x</b>"', commit, onError() {} });

  assert.equal(ok, true);
  assert.equal(undo.isPending("tag:<b>x"), true);
  assert.equal(t.timers.length, 1);
  assert.equal(t.timers[0].ms, 5000);
  assert.match(root.innerHTML, /<div class="undo-toast"><span class="undo-toast-text">Deleted tag &quot;&lt;b&gt;x&lt;\/b&gt;&quot;\.<\/span> <button type="button" class="ghost sm" data-undo-id="1">Undo<\/button><\/div>/);
  assert.ok(!root.innerHTML.includes("<b>"));
  assert.equal(changes.length, 1);
});

test("the Undo button is a real button with a type, so it is keyboard reachable", () => {
  const { root, undo } = setup();
  undo.schedule({ key: "photo:a", label: "photo a", commit: () => Promise.resolve(), onError() {} });
  assert.match(root.innerHTML, /<button type="button"/);
});

test("nothing is sent before the window expires", async () => {
  const { t, undo } = setup();
  let sent = 0;
  undo.schedule({ key: "photo:a", label: "a", commit: async () => void sent++, onError() {} });
  await flush();
  assert.equal(sent, 0);
  assert.equal(undo.isPending("photo:a"), true);
});

test("when the window expires the commit runs once, then the toast and the pending mark are removed", async () => {
  const { root, t, undo, changes } = setup();
  let sent = 0;
  undo.schedule({ key: "photo:a", label: "a", commit: async () => void sent++, onError() {} });

  t.timers[0].fn();
  await flush();

  assert.equal(sent, 1);
  assert.equal(undo.isPending("photo:a"), false);
  assert.equal(root.innerHTML, "");
  assert.ok(changes.length >= 2);
});

test("Undo before expiry clears the timer, sends nothing and restores the view", () => {
  const { root, t, undo, clickUndo, changes } = setup();
  let sent = 0;
  undo.schedule({ key: "collection:c1", label: "collection Trips", commit: async () => void sent++, onError() {} });
  const before = changes.length;

  clickUndo(undoButtonId(root));

  assert.equal(t.timers[0].cleared, true);
  assert.equal(undo.isPending("collection:c1"), false);
  assert.equal(root.innerHTML, "");
  assert.ok(changes.length > before);
  assert.equal(sent, 0);
});

test("a stale timer that fires after Undo sends nothing", async () => {
  const { t, undo, root, clickUndo } = setup();
  let sent = 0;
  undo.schedule({ key: "photo:a", label: "a", commit: async () => void sent++, onError() {} });
  clickUndo(undoButtonId(root));

  t.timers[0].fn();
  await flush();
  assert.equal(sent, 0);
});

test("the Undo button disappears once the window has expired and the DELETE is in flight", async () => {
  const { t, undo, root, clickUndo } = setup();
  const d = deferred();
  undo.schedule({ key: "photo:a", label: "a", commit: () => d.promise, onError() {} });

  t.timers[0].fn();
  await flush();
  assert.equal(undo.isPending("photo:a"), true);
  assert.ok(!root.innerHTML.includes("Undo"));

  clickUndo(1);
  assert.equal(undo.isPending("photo:a"), true);

  d.resolve();
  await flush();
  assert.equal(undo.isPending("photo:a"), false);
});

test("a failed DELETE reports the error, drops the pending mark and re-renders so the item comes back", async () => {
  const { root, t, undo, changes } = setup();
  const err = Object.assign(new Error("500 boom"), { status: 500 });
  const reported = [];
  undo.schedule({
    key: "tag:nature",
    label: "tag nature",
    commit: async () => {
      throw err;
    },
    onError: (e) => reported.push(e),
  });

  const before = changes.length;
  t.timers[0].fn();
  await flush();

  assert.deepEqual(reported, [err]);
  assert.equal(undo.isPending("tag:nature"), false);
  assert.equal(root.innerHTML, "");
  assert.ok(changes.length > before, "onChange ran so the view can restore the item");
});

test("several pending deletes run independently: undoing one leaves the others to commit", async () => {
  const { root, t, undo, clickUndo } = setup();
  const sent = [];
  for (const key of ["photo:a", "photo:b", "photo:c"]) {
    undo.schedule({ key, label: key, commit: async () => void sent.push(key), onError() {} });
  }
  assert.equal(t.timers.length, 3);
  assert.equal(undo.isPending("photo:a") && undo.isPending("photo:b") && undo.isPending("photo:c"), true);

  clickUndo(2); // photo:b
  assert.equal(undo.isPending("photo:b"), false);
  assert.equal(undo.isPending("photo:a"), true);

  t.timers[0].fn();
  t.timers[2].fn();
  await flush();
  assert.deepEqual(sent, ["photo:a", "photo:c"]);
  assert.equal(root.innerHTML, "");
});

test("a second schedule for a key that is already pending is ignored", async () => {
  const { t, undo } = setup();
  let sent = 0;
  const commit = async () => void sent++;
  assert.equal(undo.schedule({ key: "tag:x", label: "x", commit, onError() {} }), true);
  assert.equal(undo.schedule({ key: "tag:x", label: "x", commit, onError() {} }), false);
  assert.equal(t.timers.length, 1);
  t.timers[0].fn();
  await flush();
  assert.equal(sent, 1);
});

test("undo with an unknown id is a no-op", () => {
  const { undo, clickUndo, root } = setup();
  undo.schedule({ key: "photo:a", label: "a", commit: async () => {}, onError() {} });
  clickUndo(99);
  assert.equal(undo.isPending("photo:a"), true);
  assert.ok(root.innerHTML.includes("Deleted a."));
});

test("a click that is not on an Undo control is ignored", () => {
  const { root, undo } = setup();
  undo.schedule({ key: "photo:a", label: "a", commit: async () => {}, onError() {} });
  root.dispatch("click", { closest: () => null });
  assert.equal(undo.isPending("photo:a"), true);
});

test("cancelPending clears every waiting timer, sends nothing and empties the toasts", async () => {
  const { root, t, undo, changes } = setup();
  let sent = 0;
  for (const key of ["photo:a", "tag:b"]) {
    undo.schedule({ key, label: key, commit: async () => void sent++, onError() {} });
  }
  const before = changes.length;

  undo.cancelPending();
  for (const timer of t.timers) timer.fn(); // stale timers after cancel
  await flush();

  assert.equal(sent, 0);
  assert.equal(undo.isPending("photo:a"), false);
  assert.equal(undo.isPending("tag:b"), false);
  assert.equal(root.innerHTML, "");
  assert.ok(changes.length > before);
});

test("cancelPending leaves an in-flight DELETE alone and reports its error as before", async () => {
  const { root, t, undo } = setup();
  const d = deferred();
  const reported = [];
  undo.schedule({ key: "photo:a", label: "a", commit: () => d.promise, onError: (e) => reported.push(e) });
  undo.schedule({ key: "photo:b", label: "b", commit: async () => {}, onError() {} });
  t.timers[0].fn(); // photo:a is now sending
  undo.cancelPending();

  assert.equal(undo.isPending("photo:a"), true);
  assert.equal(undo.isPending("photo:b"), false);
  assert.ok(!root.innerHTML.includes("Undo"));
  d.reject(new Error("boom"));
  await flush();
  assert.equal(undo.isPending("photo:a"), false);
  assert.equal(reported.length, 1);
});

test("cancelPending with nothing pending does not re-render", () => {
  const { undo, changes } = setup();
  undo.cancelPending();
  assert.equal(changes.length, 0);
});

// A root that can focus its Undo buttons, so focus handling is observable.
const makeFocusRoot = () => {
  const root = makeRoot();
  root.focused = null;
  root.querySelector = (sel) => {
    const m = /^\[data-undo-id="(\d+)"\]$/.exec(sel);
    if (!m || !new RegExp(`data-undo-id="${m[1]}"`).test(root.innerHTML)) return null;
    return { focus: () => (root.focused = m[1]) };
  };
  return root;
};

test("scheduling moves focus to the new Undo button", () => {
  const root = makeFocusRoot();
  const t = makeTimers();
  const undo = createUndoToasts({ root, setTimer: t.setTimer, clearTimer: t.clearTimer, focusedUndoId: () => null });
  undo.schedule({ key: "photo:a", label: "a", commit: async () => {}, onError() {} });
  assert.equal(root.focused, "1");
  undo.schedule({ key: "photo:b", label: "b", commit: async () => {}, onError() {} });
  assert.equal(root.focused, "2");
});

test("an unrelated toast expiring keeps focus on the Undo button the user is on", async () => {
  const root = makeFocusRoot();
  const t = makeTimers();
  let focusedId = null;
  const undo = createUndoToasts({ root, setTimer: t.setTimer, clearTimer: t.clearTimer, focusedUndoId: () => focusedId });
  undo.schedule({ key: "photo:a", label: "a", commit: async () => {}, onError() {} }); // id 1
  undo.schedule({ key: "photo:b", label: "b", commit: async () => {}, onError() {} }); // id 2, focused
  focusedId = "2";
  root.focused = "2";

  t.timers[0].fn(); // id 1 expires and its DELETE is sent; the view re-renders
  await flush();

  assert.equal(undo.isPending("photo:a"), false);
  assert.equal(root.focused, "2");
});
