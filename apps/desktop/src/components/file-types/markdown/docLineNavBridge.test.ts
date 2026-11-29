import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { claimDocLineScroller, releaseDocLineScroller, scrollPreviewToDocLine } from './docLineNavBridge';

// The bridge is what keeps find-bar jumps stable on large windowed docs:
// WorkArea can't reach the active MarkdownPreview through refs (parked panes
// stay mounted), so the active pane claims this module-level handle. These
// tests pin the ownership semantics (claim/release identity, fallback).

describe('docLineNavBridge', () => {
  it('returns false with no claimant (host falls back to direct DOM path)', () => {
    // Note: assumes no other test file claimed in this module instance
    const fn = vi.fn();
    const t = claimDocLineScroller(fn);
    releaseDocLineScroller(t);
    expect(scrollPreviewToDocLine(10)).toBe(false);
  });

  it('routes to the current claimant', () => {
    const fn = vi.fn();
    const t = claimDocLineScroller(fn);
    expect(scrollPreviewToDocLine(42)).toBe(true);
    expect(fn).toHaveBeenCalledWith(42);
    releaseDocLineScroller(t);
  });

  it('later claim wins (pane switch: new active pane takes over)', () => {
    const a = vi.fn();
    const b = vi.fn();
    const ta = claimDocLineScroller(a);
    claimDocLineScroller(b);
    scrollPreviewToDocLine(1);
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledWith(1);
    releaseDocLineScroller(ta); // stale owner releases — no-op for b
    expect(scrollPreviewToDocLine(2)).toBe(true); // b still owns
    expect(b).toHaveBeenCalledWith(2);
  });

  it('stale release is a no-op; current release clears the bridge', () => {
    const a = vi.fn();
    const b = vi.fn();
    const ta = claimDocLineScroller(a);
    const tb = claimDocLineScroller(b);
    releaseDocLineScroller(ta);
    expect(scrollPreviewToDocLine(1)).toBe(true); // b owns
    releaseDocLineScroller(tb);
    expect(scrollPreviewToDocLine(2)).toBe(false);
  });
});
