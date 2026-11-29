import { describe, expect, it } from 'vitest';
import { clampMenuPosition } from './menuPosition';

const VIEWPORT = { innerWidth: 1024, innerHeight: 800 };

describe('clampMenuPosition', () => {
  it('keeps mid-screen positions untouched', () => {
    const r = clampMenuPosition({ x: 300, y: 400, width: 180, height: 240 }, VIEWPORT);
    expect(r).toEqual({ top: 400, left: 300 });
    expect(r.maxHeight).toBeUndefined();
  });

  it('slides up when there is not enough room below the cursor', () => {
    // Click near the bottom of the sidebar tree: 780 + 240 > 800 - 8.
    const r = clampMenuPosition({ x: 60, y: 780, width: 180, height: 240 }, VIEWPORT);
    expect(r.top).toBe(VIEWPORT.innerHeight - 240 - 8); // 552
    expect(r.left).toBe(60);
  });

  it('slides left when there is not enough room to the right', () => {
    const r = clampMenuPosition({ x: 980, y: 100, width: 180, height: 240 }, VIEWPORT);
    expect(r.left).toBe(VIEWPORT.innerWidth - 180 - 8); // 836
    expect(r.top).toBe(100);
  });

  it('clamps both axes at once (bottom-right corner)', () => {
    const r = clampMenuPosition({ x: 1000, y: 795, width: 180, height: 240 }, VIEWPORT);
    expect(r.top).toBe(VIEWPORT.innerHeight - 240 - 8);
    expect(r.left).toBe(VIEWPORT.innerWidth - 180 - 8);
  });

  it('never lets the menu start above/left of the viewport', () => {
    const r = clampMenuPosition({ x: -20, y: -30, width: 180, height: 240 }, VIEWPORT);
    expect(r.top).toBe(8);
    expect(r.left).toBe(8);
  });

  it('pins + scrolls a menu taller than the viewport (no negative top)', () => {
    // 900px menu in an 800px window: the old clamp produced top = -108.
    const r = clampMenuPosition({ x: 60, y: 700, width: 180, height: 900 }, VIEWPORT);
    expect(r.top).toBe(8);
    expect(r.left).toBe(60);
    expect(r.maxHeight).toBe(VIEWPORT.innerHeight - 16); // 784
  });
});
