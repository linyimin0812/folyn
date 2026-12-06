// @vitest-environment jsdom
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, type Extension } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { markdownLiveZoomCoords } from './markdownLiveZoomCoords';

// PRD §13.1 contract tests for the zoom-aware coords → pos mapping. jsdom
// has no layout, so these assert the CONTRACT, not geometry: how the
// instance-level overrides route calls to the prototype methods, the caret
// API, and the raw-coords fallback (the research file's test surface). The
// prototype methods are spied with FIXED return values, so assertions
// land on routing, not on CodeMirror's jsdom measurement behavior. Real
// WebKit geometry is covered by the user's manual acceptance run (AC-16).
// The live view zooms the whole `.cm-scroller` (the §13.1 layer fix), so
// the fallback forwards UNDIVIDED viewport coordinates — posAtCoords'
// contract is visual coords (CM's own mouse handlers pass raw clientX/Y).

const doc = 'one two three\nfour five six\nseven eight nine';
const live = new Compartment();

function makeView(extensions: Extension[] = [live.of([markdownLiveZoomCoords])]) {
  return new EditorView({
    parent: document.body,
    state: EditorState.create({ doc, extensions }),
  });
}

/** A text node inside the editor content, resolvable by posAtDOM. */
function contentTextNode(view: EditorView): Text {
  const line = view.contentDOM.querySelector('.cm-line');
  if (!line?.firstChild) throw new Error('No rendered line to target');
  return line.firstChild as Text;
}

/** Fake the caret API (jsdom does not implement it). */
function stubCaretRangeFromPoint(range: { startContainer: Node; startOffset: number }) {
  Object.defineProperty(document, 'caretRangeFromPoint', {
    configurable: true,
    value: () => range,
  });
}

function protoPosSpy() {
  return EditorView.prototype.posAtCoords as unknown as ReturnType<typeof vi.fn>;
}
function protoPosAndSideSpy() {
  return EditorView.prototype.posAndSideAtCoords as unknown as ReturnType<typeof vi.fn>;
}

beforeEach(() => {
  // The spy must exist BEFORE the view is created: the plugin captures the
  // prototype method at construction, so with the spy installed first the
  // captured "original" IS the spy — which is what these tests assert.
  vi.spyOn(EditorView.prototype, 'posAtCoords').mockImplementation(() => 42);
  vi.spyOn(EditorView.prototype, 'posAndSideAtCoords').mockImplementation(() => ({ pos: 42, assoc: -1 as const }));
});

afterEach(() => {
  vi.restoreAllMocks();
  // Drop any caret stub a test installed (jsdom has none natively).
  if ('caretRangeFromPoint' in document) Reflect.deleteProperty(document, 'caretRangeFromPoint');
  document.body.innerHTML = '';
});

describe('markdownLiveZoomCoords (PRD §13.1)', () => {
  it('zoom = 1: passes through to the prototype method with unchanged coordinates', () => {
    const view = makeView();
    expect(view.scrollDOM.style.getPropertyValue('--md-zoom')).toBe('');
    expect(Object.hasOwn(view, 'posAtCoords')).toBe(true);

    const spy = protoPosSpy();
    const sideSpy = protoPosAndSideSpy();
    spy.mockClear();
    sideSpy.mockClear();

    expect(view.posAtCoords({ x: 120, y: 45 })).toBe(42);
    expect(view.posAndSideAtCoords({ x: 121, y: 46 })).toEqual({ pos: 42, assoc: -1 });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({ x: 120, y: 45 }, undefined);
    expect(sideSpy).toHaveBeenCalledTimes(1);
    expect(sideSpy).toHaveBeenCalledWith({ x: 121, y: 46 }, undefined);
    view.destroy();
  });

  it('zoom ≠ 1 without caretRangeFromPoint (jsdom): forwards the raw viewport coordinates to the prototype', () => {
    const view = makeView();
    view.scrollDOM.style.setProperty('--md-zoom', '1.5');
    expect(typeof document.caretRangeFromPoint).not.toBe('function');

    const spy = protoPosSpy();
    const sideSpy = protoPosAndSideSpy();
    spy.mockClear();
    sideSpy.mockClear();

    expect(view.posAtCoords({ x: 90, y: 30 })).toBe(42);
    expect(view.posAndSideAtCoords({ x: 150, y: 60 })).toEqual({ pos: 42, assoc: -1 });

    expect(spy).toHaveBeenCalledWith({ x: 90, y: 30 }, undefined);
    expect(sideSpy).toHaveBeenCalledWith({ x: 150, y: 60 }, undefined);
    view.destroy();
  });

  it('zoom ≠ 1 with a caret hit inside contentDOM: returns posAtDOM of the hit node, bypassing the prototype', () => {
    const view = makeView();
    view.scrollDOM.style.setProperty('--md-zoom', '1.5');
    const textNode = contentTextNode(view);
    const caretRangeFromPoint = vi.fn(() => ({ startContainer: textNode as Node, startOffset: 2 }));
    Object.defineProperty(document, 'caretRangeFromPoint', { configurable: true, value: caretRangeFromPoint });

    const expected = view.posAtDOM(textNode, 2);
    expect(view.posAtCoords({ x: 50, y: 50 })).toBe(expected);
    // The caret answer is a point ON the position → assoc 1 (after it).
    expect(view.posAndSideAtCoords({ x: 50, y: 50 })).toEqual({ pos: expected, assoc: 1 });
    expect(caretRangeFromPoint).toHaveBeenCalledWith(50, 50);

    expect(protoPosSpy()).not.toHaveBeenCalled();
    expect(protoPosAndSideSpy()).not.toHaveBeenCalled();
    view.destroy();
  });

  it('caret hit OUTSIDE contentDOM: falls back to forwarding the raw coordinates', () => {
    const view = makeView();
    view.scrollDOM.style.setProperty('--md-zoom', '2');
    const outside = document.createElement('div');
    document.body.append(outside);
    stubCaretRangeFromPoint({ startContainer: outside, startOffset: 0 });

    const spy = protoPosSpy();
    const sideSpy = protoPosAndSideSpy();
    spy.mockClear();
    sideSpy.mockClear();

    expect(view.posAtCoords({ x: 80, y: 40 })).toBe(42);
    expect(view.posAndSideAtCoords({ x: 80, y: 40 })).toEqual({ pos: 42, assoc: -1 });

    expect(spy).toHaveBeenCalledWith({ x: 80, y: 40 }, undefined);
    expect(sideSpy).toHaveBeenCalledWith({ x: 80, y: 40 }, undefined);
    outside.remove();
    view.destroy();
  });

  it('destroy() (compartment reconfigure away) removes the instance overrides', () => {
    const view = makeView();
    expect(Object.hasOwn(view, 'posAtCoords')).toBe(true);
    expect(Object.hasOwn(view, 'posAndSideAtCoords')).toBe(true);

    view.dispatch({ effects: live.reconfigure([]) });
    expect(Object.hasOwn(view, 'posAtCoords')).toBe(false);
    expect(Object.hasOwn(view, 'posAndSideAtCoords')).toBe(false);
    // The view still answers through the (spied) prototype method.
    expect(view.posAtCoords({ x: 1, y: 1 })).toBe(42);

    view.destroy();
    expect(Object.hasOwn(view, 'posAtCoords')).toBe(false);
    expect(Object.hasOwn(view, 'posAndSideAtCoords')).toBe(false);
  });

  it('an invalid --md-zoom value is treated as no zoom (pass-through)', () => {
    const view = makeView();
    view.scrollDOM.style.setProperty('--md-zoom', 'not-a-number');

    const spy = protoPosSpy();
    spy.mockClear();
    expect(view.posAtCoords({ x: 33, y: 7 })).toBe(42);
    expect(spy).toHaveBeenCalledWith({ x: 33, y: 7 }, undefined);
    view.destroy();
  });
});
