// ordinary.click — bounded polling helper for ready:false pending photos

export function createPendingPoller({
  intervalMs = 4000,
  maxPolls = 30,
  onPoll,
  setTimer = (...args) => globalThis.setTimeout(...args),
  clearTimer = (id) => globalThis.clearTimeout(id),
}) {
  let timer = null;
  let polls = 0;

  function cancel() {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  }

  function schedule() {
    cancel();
    if (polls >= maxPolls) return;
    timer = setTimer(async () => {
      timer = null;
      polls += 1;
      await onPoll();
    }, intervalMs);
    timer?.unref?.();
  }

  return {
    sync(hasPending) {
      if (!hasPending) {
        cancel();
        polls = 0;
        return;
      }
      if (timer === null) schedule();
    },
    stop() {
      cancel();
      polls = 0;
    },
    get active() {
      return timer !== null;
    },
  };
}
