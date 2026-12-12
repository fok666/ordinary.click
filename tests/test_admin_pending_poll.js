// Unit tests for site/admin/pending-poll.js.
// Run: node --test tests/test_admin_pending_poll.js

import test from "node:test";
import assert from "node:assert/strict";
import { createPendingPoller } from "../site/admin/pending-poll.js";

function makeFakeTimers() {
  let nextId = 1;
  const scheduled = new Map();
  return {
    scheduled,
    setTimer(fn, ms) {
      const id = nextId++;
      scheduled.set(id, { fn, ms });
      return id;
    },
    clearTimer(id) {
      scheduled.delete(id);
    },
    async fireAll() {
      for (const [id, entry] of [...scheduled.entries()]) {
        scheduled.delete(id);
        await entry.fn();
      }
    },
  };
}

test("pending-poll: schedules only when hasPending is true and stops when cleared", async () => {
  const timers = makeFakeTimers();
  let polls = 0;
  const poller = createPendingPoller({
    intervalMs: 4000,
    maxPolls: 3,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    onPoll: async () => {
      polls += 1;
      poller.sync(polls < 2);
    },
  });

  poller.sync(false);
  assert.equal(poller.active, false);
  assert.equal(timers.scheduled.size, 0);

  poller.sync(true);
  assert.equal(poller.active, true);
  assert.equal(timers.scheduled.size, 1);

  await timers.fireAll();
  assert.equal(polls, 1);
  assert.equal(poller.active, true);

  await timers.fireAll();
  assert.equal(polls, 2);
  assert.equal(poller.active, false);
  assert.equal(timers.scheduled.size, 0);
});

test("pending-poll: respects maxPolls cap and stop() cancels immediately", async () => {
  const timers = makeFakeTimers();
  let polls = 0;
  const poller = createPendingPoller({
    intervalMs: 1000,
    maxPolls: 2,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    onPoll: async () => {
      polls += 1;
      poller.sync(true);
    },
  });

  poller.sync(true);
  await timers.fireAll();
  await timers.fireAll();
  assert.equal(polls, 2);
  assert.equal(poller.active, false);

  poller.stop();
  poller.sync(true);
  assert.equal(poller.active, true);
  poller.stop();
  assert.equal(poller.active, false);
  assert.equal(timers.scheduled.size, 0);
});
