import { describe, expect, it } from 'vitest';
import { applyImageSize, getMaxMediaWidth, getResizedMediaWidth, readSourceWidth, stripImageSize } from './mediaResize';

describe('getResizedMediaWidth', () => {
  it('does not grow media that already fills its container', () => {
    expect(getResizedMediaWidth(500, 100, 500)).toBe(500);
  });

  it('clamps growth to the container width', () => {
    expect(getResizedMediaWidth(450, 100, 500)).toBe(500);
  });

  it('allows shrinking below the container width', () => {
    expect(getResizedMediaWidth(500, -100, 500)).toBe(400);
  });

  it('rounds a wall-clamped fractional container bound so the marker stays an integer', () => {
    // Regression: rounding BEFORE the clamp returned the fractional bound
    // (737.796875), which then landed in the source as a fractional marker.
    expect(getResizedMediaWidth(450, 1000, 737.796875)).toBe(738);
  });

  it('rounds after clamping when the clamped value is already an integer', () => {
    expect(getResizedMediaWidth(500, -100, 715.4)).toBe(400);
  });
});

describe('getMaxMediaWidth', () => {
  it('uses the visible Markdown preview width when a paragraph overflows it', () => {
    expect(getMaxMediaWidth(900, 500)).toBe(500);
  });

  it('uses the narrowest ancestor when the preview is clipped by an outer pane', () => {
    expect(getMaxMediaWidth(900, 740, 500, 1440)).toBe(500);
  });
});

describe('applyImageSize', () => {
  it('replaces accumulated fractional width comments with one rounded marker', () => {
    // Regression shape from the pre-fix bug: fractional markers survive the
    // integer-only strip regex and accumulate. All of them must go.
    expect(applyImageSize('![a](a.png)<!-- width=720 --><!-- width=720.859375 --><!-- width=737.796875 -->', 1, 300))
      .toBe('![a](a.png)<!-- width=300 -->');
  });

  it('rounds a fractional width on write', () => {
    expect(applyImageSize('![a](a.png)', 1, 166.4)).toBe('![a](a.png)<!-- width=166 -->');
  });

  it('replaces an existing integer marker without duplicating it', () => {
    expect(applyImageSize('![a](a.png)<!-- width=166 -->', 1, 300))
      .toBe('![a](a.png)<!-- width=300 -->');
  });

  it('removes a fractional marker when the width is cleared', () => {
    expect(applyImageSize('![a](a.png)<!-- width=166.4 -->', 1, null)).toBe('![a](a.png)');
  });
});

describe('readSourceWidth', () => {
  it('reads the most recent marker from an accumulated line', () => {
    expect(readSourceWidth('img', '![a](a.png)<!-- width=720 --><!-- width=720.859375 --><!-- width=737.796875 -->', 1))
      .toBe(737.796875);
  });

  it('reads a single fractional marker', () => {
    expect(readSourceWidth('img', '![a](a.png)<!-- width=640.5 -->', 1)).toBe(640.5);
  });

  it('reads an integer marker', () => {
    expect(readSourceWidth('img', '![a](a.png)<!-- width=180 -->', 1)).toBe(180);
  });

  it('returns null without a marker', () => {
    expect(readSourceWidth('img', '![a](a.png)', 1)).toBeNull();
  });

  it('reads fence widths unchanged', () => {
    expect(readSourceWidth('fence', '```mermaid width=300', 1)).toBe(300);
    expect(readSourceWidth('fence', '```mermaid', 1)).toBeNull();
  });
});

describe('stripImageSize', () => {
  it('strips a width-only =Wx suffix (drag-resize writeback format)', () => {
    expect(stripImageSize('![shot](./assets/images/shot.png =166x)'))
      .toBe('![shot](./assets/images/shot.png)');
  });

  it('strips a width+height =WxH suffix', () => {
    expect(stripImageSize('![shot](pic.png =166x300)'))
      .toBe('![shot](pic.png)');
  });

  it('strips a height-only =xH suffix', () => {
    expect(stripImageSize('![shot](pic.png =x300)'))
      .toBe('![shot](pic.png)');
  });

  it('leaves a normal image without a size suffix unchanged', () => {
    expect(stripImageSize('![shot](./assets/images/shot.png)'))
      .toBe('![shot](./assets/images/shot.png)');
  });

  it('leaves a URL that contains =166x without a leading space unchanged', () => {
    expect(stripImageSize('![shot](http://x.com/a=166x)'))
      .toBe('![shot](http://x.com/a=166x)');
  });

  it('strips size suffixes from multiple images across the whole body', () => {
    const md = '![a](a.png =100x)\n\ntext\n![b](b.png =200x150)';
    expect(stripImageSize(md)).toBe('![a](a.png)\n\ntext\n![b](b.png)');
  });

  it('does not touch prose that merely contains =166x', () => {
    expect(stripImageSize('some text =166x here')).toBe('some text =166x here');
  });
});
