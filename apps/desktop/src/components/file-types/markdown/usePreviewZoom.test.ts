import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup, act, fireEvent } from '@testing-library/react';
import { createElement } from 'react';
import { capWheelFactor, usePreviewZoom } from './usePreviewZoom';
import {
  clampMdPreviewZoom,
  useAppearanceStore,
  MD_PREVIEW_ZOOM_MIN,
  MD_PREVIEW_ZOOM_MAX,
} from '@/store/appearanceStore';

describe('clampMdPreviewZoom', () => {
  it('clamps to [0.5, 3] and guards NaN', () => {
    expect(clampMdPreviewZoom(0.1)).toBe(MD_PREVIEW_ZOOM_MIN);
    expect(clampMdPreviewZoom(99)).toBe(MD_PREVIEW_ZOOM_MAX);
    expect(clampMdPreviewZoom(1.25)).toBe(1.25);
    expect(clampMdPreviewZoom(NaN)).toBe(1);
  });
});

describe('capWheelFactor', () => {
  it('caps mouse-detent jumps but passes trackpad-scale factors', () => {
    expect(capWheelFactor(Math.exp(-120 * 0.01))).toBe(1 / 1.15);
    expect(capWheelFactor(Math.exp(120 * 0.01))).toBe(1.15);
    expect(capWheelFactor(Math.exp(-3 * 0.01))).toBeCloseTo(Math.exp(-0.03), 10);
    expect(capWheelFactor(1)).toBe(1);
  });
});

describe('usePreviewZoom anchor compensation', () => {
  afterEach(() => cleanup());

  it('adjusts scrollTop by the measured anchor displacement', async () => {
    useAppearanceStore.getState().setMdPreviewZoom(1);
    const el = document.createElement('div');
    const anchor = document.createElement('div');
    el.append(anchor);
    document.body.append(el);

    // Anchor rect stub: the pin pass (findAnchorEl walk + anchorTop read)
    // measures 100; the FIRST rAF frame after the zoom var write measures
    // 130 (the re-wrap moved the anchor 30 visual px down); every later
    // read is back at 100 — the compensation held the anchor in place
    // (steady state) — so exactly ONE scrollTop write happens.
    let rectReads = 0;
    const anchorRect = (): DOMRect => {
      rectReads++;
      const top = rectReads <= 2 ? 100 : rectReads === 3 ? 130 : 100;
      return {
        top, bottom: top + 500, left: -500, right: 500,
        width: 1000, height: 500, x: -500, y: top,
        toJSON: () => ({}),
      };
    };
    Object.defineProperty(anchor, 'getBoundingClientRect', {
      configurable: true,
      value: anchorRect,
    });

    function Probe() {
      usePreviewZoom(true, el);
      return null;
    }
    render(createElement(Probe));

    // Ctrl+wheel zoom-in starts the animated (rAF frame) path; the wheel
    // point (50, 250) is inside the stubbed anchor rect (top 100).
    fireEvent.wheel(el, { ctrlKey: true, deltaY: -100, clientX: 50, clientY: 250 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });

    expect(el.scrollTop).toBe(30);

    el.remove();
    useAppearanceStore.getState().setMdPreviewZoom(1);
  });

  it('pins the nearest element and extrapolates frac when the point is below the anchor', async () => {
    useAppearanceStore.getState().setMdPreviewZoom(1);
    const el = document.createElement('div');
    const anchor = document.createElement('div');
    el.append(anchor);
    document.body.append(el);

    // The wheel point (50, 350) is BELOW the anchor rect (top 200, height
    // 100 → 200..300) — a "block gap" point no child rect contains. The
    // nearest fallback still picks the anchor (dx = 0, dy = 50), and the
    // fractional pin extrapolates: frac = (350 − 200) / 100 = 1.5. Read 1
    // (findAnchorEl walk) and read 2 (pin) measure top 200; the frame read
    // after the zoom var write is 220 (moved 20 visual px down); later
    // reads return to 200 — the write held the extrapolated point (steady
    // state, exactly ONE scrollTop write).
    let rectReads = 0;
    const anchorRect = (): DOMRect => {
      rectReads++;
      const top = rectReads <= 2 ? 200 : rectReads === 3 ? 220 : 200;
      return {
        top, bottom: top + 100, left: -500, right: 500,
        width: 1000, height: 100, x: -500, y: top,
        toJSON: () => ({}),
      };
    };
    Object.defineProperty(anchor, 'getBoundingClientRect', {
      configurable: true,
      value: anchorRect,
    });

    function Probe() {
      usePreviewZoom(true, el);
      return null;
    }
    render(createElement(Probe));

    fireEvent.wheel(el, { ctrlKey: true, deltaY: -100, clientX: 50, clientY: 350 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });

    expect(el.scrollTop).toBeCloseTo(20, 5);

    el.remove();
    useAppearanceStore.getState().setMdPreviewZoom(1);
  });

  it('compensates with frac when the anchor height changes between frames', async () => {
    useAppearanceStore.getState().setMdPreviewZoom(1);
    const el = document.createElement('div');
    const anchor = document.createElement('div');
    el.append(anchor);
    document.body.append(el);

    // The wheel point (50, 250) is INSIDE the pin rect (top 100, height
    // 500): frac = (250 − 100) / 500 = 0.3. The frame read after the zoom
    // var write reports the line GREW (top 130, height 600) — the point at
    // frac 0.3 sits at 130 + 180 = 310, so delta = 60 visual px (a top-pin
    // would only see 30). Later reads model the write having scrolled the
    // grown line back so the frac point returns to 250 (top 70, height
    // 600) — steady state, one write.
    let rectReads = 0;
    const anchorRect = (): DOMRect => {
      rectReads++;
      const top = rectReads <= 2 ? 100 : rectReads === 3 ? 130 : 70;
      const height = rectReads <= 2 ? 500 : 600;
      return {
        top, bottom: top + height, left: -500, right: 500,
        width: 1000, height, x: -500, y: top,
        toJSON: () => ({}),
      };
    };
    Object.defineProperty(anchor, 'getBoundingClientRect', {
      configurable: true,
      value: anchorRect,
    });

    function Probe() {
      usePreviewZoom(true, el);
      return null;
    }
    render(createElement(Probe));

    fireEvent.wheel(el, { ctrlKey: true, deltaY: -100, clientX: 50, clientY: 250 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });

    expect(el.scrollTop).toBe(60);

    el.remove();
    useAppearanceStore.getState().setMdPreviewZoom(1);
  });
});
