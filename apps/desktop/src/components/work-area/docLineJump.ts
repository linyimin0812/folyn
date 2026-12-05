/**
 * Retry driver for a pending doc-line jump (global-search result click —
 * `editorViewState.pendingDocLineJump`). Extracted from WorkArea's consumer
 * effect (findEligibility.ts precedent) so the retry semantics are
 * unit-testable without mounting WorkArea.
 *
 * The jump's target may not exist yet when the request lands: a fresh open
 * still shows the loading skeleton (the editor/preview mounts a frame
 * later), the preview pane may not have claimed the doc-line bridge yet,
 * and the version-history diff view renders neither pane. `tryApply` is
 * therefore polled — once synchronously, then on rAF — until it returns
 * true, capped by `timeoutMs` (PreviewPane's NAV_ANCHOR_WAIT_MS precedent):
 * bounded staleness, never an infinite loop. A hard `setTimeout` backstop
 * enforces the cap even when rAF never fires (hidden window).
 *
 * The returned cancel fn stops the loop without firing either callback —
 * the WorkArea effect calls it when its inputs change (the active tab moved
 * away mid-retry). The jump SLOT survives (path-keyed), so a later
 * activation of a matching tab re-arms the jump.
 */
export function runDocLineJumpRetry(opts: {
  /** Attempt the jump. true = applied (the caller owns what "applied" means —
   *  e.g. the bridge scroller accepted the line, or the editor scrolled). */
  tryApply: () => boolean;
  /** Give-up cap in ms. */
  timeoutMs: number;
  /** Fired exactly once when tryApply returns true. */
  onApplied: () => void;
  /** Fired exactly once when the cap is exhausted without success. */
  onGiveUp: () => void;
}): () => void {
  const started = Date.now();
  let done = false;
  let frame: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const stop = () => {
    if (frame != null) cancelAnimationFrame(frame);
    frame = null;
    clearTimeout(timer);
  };

  const finish = (cb: () => void) => {
    if (done) return;
    done = true;
    stop();
    cb();
  };

  const tick = () => {
    frame = null;
    if (opts.tryApply()) {
      finish(opts.onApplied);
      return;
    }
    if (Date.now() - started >= opts.timeoutMs) {
      finish(opts.onGiveUp);
      return;
    }
    frame = requestAnimationFrame(tick);
  };

  // Hard cap: rAF may never fire (hidden window) — the timer bounds the
  // jump's lifetime regardless of frame scheduling.
  timer = setTimeout(() => finish(opts.onGiveUp), opts.timeoutMs);
  tick();
  return stop;
}
