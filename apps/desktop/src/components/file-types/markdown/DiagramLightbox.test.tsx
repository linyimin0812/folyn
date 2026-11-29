import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, fireEvent } from '@testing-library/react';
import { createElement } from 'react';
import { ResizableMedia } from './ResizableMedia';

// jsdom has no layout engine: the fit math (clientWidth/scrollWidth) would be
// all zeros, so mock the refs' dimensions via element stubs is overkill —
// instead assert the interaction contract: click serializes the SVG and opens
// the lightbox; Esc closes it. DiagramLightbox's zoom math is pure state math
// not observable under jsdom, so we assert on rendering only.

function renderMedia(kind: 'img' | 'fence', inner: string) {
  const contentRef = { current: 'source' };
  const onChangeRef = { current: undefined as ((c: string) => void) | undefined };
  return render(
    createElement(
      ResizableMedia,
      { kind, sourceLine: 3, contentRef, onChangeRef },
      createElement('div', { dangerouslySetInnerHTML: { __html: inner } }),
    ),
  );
}

describe('ResizableMedia fence click → DiagramLightbox', () => {
  afterEach(() => cleanup());

  it('clicking a rendered SVG opens the fullscreen lightbox with serialized markup', () => {
    renderMedia('fence', '<svg viewBox="0 0 40 20"><rect width="40" height="20" fill="red"></rect></svg>');

    // Before click: no lightbox.
    expect(document.querySelector('.diagram-lightbox')).toBeNull();

    fireEvent.click(document.querySelector('.resizable-media svg')!);
    const lb = document.querySelector('.diagram-lightbox');
    expect(lb).not.toBeNull();
    // The serialized SVG was cloned into the lightbox (dangerouslySetInnerHTML).
    expect(lb!.querySelector('svg rect')?.getAttribute('fill')).toBe('red');
  });

  it('clicks on the resize handle do NOT open the lightbox', () => {
    renderMedia('fence', '<svg></svg>');
    fireEvent.click(document.querySelector('.resize-handle')!);
    expect(document.querySelector('.diagram-lightbox')).toBeNull();
  });

  it('img kind never opens the diagram lightbox', () => {
    renderMedia('img', '<img />');
    fireEvent.click(document.querySelector('.resizable-media img')!);
    expect(document.querySelector('.diagram-lightbox')).toBeNull();
  });

  it('Esc closes the lightbox', () => {
    renderMedia('fence', '<svg><rect></rect></svg>');
    fireEvent.click(document.querySelector('.resizable-media svg')!);
    expect(document.querySelector('.diagram-lightbox')).not.toBeNull();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.querySelector('.diagram-lightbox')).toBeNull();
  });
});

// ── naturalSizeOf: the lightbox zoom math's foundation ──────────────────
// The old bug: the content wrapper is inset-0, so scrollWidth measured the
// STAGE (fit ≡ 1, 适宽 no-op). The fix reads the diagram's true size from
// attrs/viewBox — these tests pin that precedence.
import { naturalSizeOf } from './DiagramLightbox';

function makeSvg(attrs: Record<string, string>): SVGSVGElement {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

describe('naturalSizeOf', () => {
  it('explicit px width/height wins', () => {
    expect(naturalSizeOf(makeSvg({ width: '640', height: '480', viewBox: '0 0 10 10' })))
      .toEqual({ w: 640, h: 480 });
  });

  it('pt units convert to px (graphviz)', () => {
    expect(naturalSizeOf(makeSvg({ width: '150pt', height: '75pt' })))
      .toEqual({ w: 200, h: 100 });
  });

  it('mermaid shape (width="100%" + viewBox) falls back to viewBox dims', () => {
    expect(naturalSizeOf(makeSvg({ width: '100%', viewBox: '0 0 512 384' })))
      .toEqual({ w: 512, h: 384 });
  });

  it('one known attr + viewBox derives the other via aspect', () => {
    expect(naturalSizeOf(makeSvg({ height: '200', viewBox: '0 0 400 200' })))
      .toEqual({ w: 400, h: 200 });
  });

  it('invalid sizes yield null (caller keeps zoom 1:1 fallback)', () => {
    expect(naturalSizeOf(makeSvg({ width: 'auto', height: 'auto' }))).toBeNull();
    expect(naturalSizeOf(makeSvg({}))).toBeNull();
  });
});
