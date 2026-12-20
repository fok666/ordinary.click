// Unit tests for site/admin/modal.js (shared dialog lifecycle for the admin modals).
// Elements are FakeEl objects that record listeners and focus() calls; no DOM in node.
// Run: node --test tests/test_admin_modal.js

import test from "node:test";
import assert from "node:assert/strict";
import { createModal } from "../site/admin/modal.js";

function makeEnv() {
  const focused = [];

  class FakeEl {
    constructor(props = {}) {
      this.hidden = false;
      this.disabled = false;
      this.listeners = {};
      Object.assign(this, props);
    }
    addEventListener(type, fn) {
      (this.listeners[type] ||= []).push(fn);
    }
    dispatch(type, extra = {}) {
      const event = {
        type,
        key: undefined,
        target: this,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        ...extra,
      };
      for (const fn of this.listeners[type] || []) fn(event);
      return event;
    }
    focus() {
      focused.push(this);
    }
  }

  const makeDoc = () => {
    const doc = new FakeEl();
    doc.body = new FakeEl();
    doc.documentElement = new FakeEl();
    return doc;
  };

  const recorder = (impl = () => undefined) => {
    const fn = (...args) => {
      fn.calls.push(args);
      return impl(...args);
    };
    fn.calls = [];
    return fn;
  };

  return { focused, FakeEl, makeDoc, recorder, last: () => focused[focused.length - 1] };
}

test("open shows the modal and focuses the initial element", () => {
  const { FakeEl, last } = makeEnv();
  const el = new FakeEl({ hidden: true });
  const cancel = new FakeEl();
  const initialFocus = new FakeEl();
  const opener = new FakeEl();
  const modal = createModal({ el, cancel, initialFocus, doc: null });

  modal.open(opener);

  assert.equal(el.hidden, false);
  assert.equal(modal.isOpen, true);
  assert.equal(last(), initialFocus);
});

test("Escape closes an idle modal, other keys are ignored, and focus returns to the opener", () => {
  const { FakeEl, recorder, last } = makeEnv();
  const el = new FakeEl({ hidden: true });
  const cancel = new FakeEl();
  const initialFocus = new FakeEl();
  const opener = new FakeEl();
  const onClose = recorder();
  const modal = createModal({ el, cancel, initialFocus, onClose, doc: null });
  modal.open(opener);

  el.dispatch("keydown", { key: "Enter" });
  assert.equal(el.hidden, false);
  assert.equal(onClose.calls.length, 0);

  el.dispatch("keydown", { key: "Escape" });
  assert.equal(el.hidden, true);
  assert.equal(onClose.calls.length, 1);
  assert.equal(modal.isOpen, false);
  assert.equal(last(), opener);
});

test("a busy modal ignores Escape and Cancel, disables Cancel, and close() returns false", () => {
  const { FakeEl, recorder } = makeEnv();
  const el = new FakeEl({ hidden: true });
  const cancel = new FakeEl();
  const initialFocus = new FakeEl();
  const opener = new FakeEl();
  const onClose = recorder();
  const modal = createModal({ el, cancel, initialFocus, onClose, doc: null });
  modal.open(opener);
  modal.setBusy(true);

  el.dispatch("keydown", { key: "Escape" });
  cancel.dispatch("click");

  assert.equal(el.hidden, false);
  assert.equal(onClose.calls.length, 0);
  assert.equal(modal.busy, true);
  assert.equal(cancel.disabled, true);
  assert.equal(modal.close(), false);
});

test("clearing busy re-enables Cancel and a Cancel click closes and focuses the opener", () => {
  const { FakeEl, last } = makeEnv();
  const el = new FakeEl({ hidden: true });
  const cancel = new FakeEl();
  const initialFocus = new FakeEl();
  const opener = new FakeEl();
  const modal = createModal({ el, cancel, initialFocus, doc: null });
  modal.open(opener);
  modal.setBusy(true);
  modal.setBusy(false);

  assert.equal(cancel.disabled, false);
  cancel.dispatch("click");

  assert.equal(el.hidden, true);
  assert.equal(last(), opener);
});

test("focusAfterClose decides which element receives focus when the modal closes", () => {
  const { FakeEl, recorder, last } = makeEnv();
  const el = new FakeEl({ hidden: true });
  const cancel = new FakeEl();
  const initialFocus = new FakeEl();
  const opener = new FakeEl();
  const signIn = new FakeEl();
  const focusAfterClose = recorder(() => signIn);
  const modal = createModal({ el, cancel, initialFocus, focusAfterClose, doc: null });
  modal.open(opener);

  const result = modal.close();

  assert.equal(result, true);
  assert.equal(focusAfterClose.calls.length, 1);
  assert.equal(focusAfterClose.calls[0][0], opener);
  assert.equal(last(), signIn);
  assert.notEqual(last(), opener);
});

test("a modal without cancel, with an unfocusable initialFocus and opener, opens and closes without throwing", () => {
  const { FakeEl } = makeEnv();
  const el = new FakeEl({ hidden: true });
  const modal = createModal({ el, initialFocus: {}, doc: null });

  let result;
  assert.doesNotThrow(() => {
    modal.open({});
    result = modal.close();
  });

  assert.equal(result, true);
  assert.equal(el.hidden, true);
});

test("Escape on the document body closes an idle modal and is ignored by a busy one", () => {
  const { FakeEl, makeDoc, recorder, last } = makeEnv();
  const make = () => {
    const doc = makeDoc();
    const el = new FakeEl({ hidden: true });
    const cancel = new FakeEl();
    const initialFocus = new FakeEl();
    const opener = new FakeEl();
    const onClose = recorder();
    const modal = createModal({ el, cancel, initialFocus, onClose, doc });
    modal.open(opener);
    return { doc, el, onClose, modal, opener };
  };
  const idle = make();
  const busy = make();
  busy.modal.setBusy(true);

  idle.doc.dispatch("keydown", { key: "Escape", target: idle.doc.body });
  const focusedAfterIdle = last();
  busy.doc.dispatch("keydown", { key: "Escape", target: busy.doc.body });

  assert.equal(idle.el.hidden, true);
  assert.equal(idle.onClose.calls.length, 1);
  assert.equal(focusedAfterIdle, idle.opener);
  assert.equal(busy.el.hidden, false);
  assert.equal(busy.onClose.calls.length, 0);
});

test("Escape on the document body closes only the first open modal when stacked", () => {
  const { FakeEl, makeDoc, last } = makeEnv();
  const doc = makeDoc();
  const topEl = new FakeEl({ hidden: true });
  const topOpener = new FakeEl();
  const topModal = createModal({ el: topEl, cancel: new FakeEl(), initialFocus: new FakeEl(), doc });
  const bottomEl = new FakeEl({ hidden: true });
  const bottomOpener = new FakeEl();
  const bottomModal = createModal({ el: bottomEl, cancel: new FakeEl(), initialFocus: new FakeEl(), doc });

  bottomModal.open(bottomOpener);
  topModal.open(topOpener);

  doc.dispatch("keydown", { key: "Escape", target: doc.body });
  assert.equal(topEl.hidden, true);
  assert.equal(bottomEl.hidden, false);
  assert.equal(last(), topOpener);

  doc.dispatch("keydown", { key: "Escape", target: doc.body });
  assert.equal(bottomEl.hidden, true);
  assert.equal(last(), bottomOpener);
});
