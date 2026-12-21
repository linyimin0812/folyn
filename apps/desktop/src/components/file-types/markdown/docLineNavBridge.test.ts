import { describe, it, expect, vi } from 'vitest';
import { claimDocLineScroller, releaseDocLineScroller, scrollPreviewToDocLine, scrollWindowedPreviewToHeading } from './docLineNavBridge';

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

  it('routes the outline to its own windowed pane even when another pane owns find', () => {
    const container = document.createElement('div');
    const root = document.createElement('div');
    root.className = 'md-preview';
    container.append(root);
    const old = claimDocLineScroller(vi.fn(), root);
    const jump = vi.fn();
    const pane = claimDocLineScroller(jump, root);
    const other = vi.fn();
    const find = claimDocLineScroller(other);
    releaseDocLineScroller(old);
    expect(scrollWindowedPreviewToHeading(container, 42)).toBe(true);
    expect(jump).toHaveBeenCalledWith(42, { heading: true });
    expect(other).not.toHaveBeenCalled();
    releaseDocLineScroller(pane);
    expect(scrollWindowedPreviewToHeading(container, 42)).toBe(false);
    releaseDocLineScroller(find);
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
