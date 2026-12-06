/**
 * indentMarkers tests — guards the JSON viewer's indent-guide colors.
 *
 * The library's defaults are near-invisible on a light background
 * (#F0F1F2 on #fff). All four color fields must stay pinned to the
 * themed CSS vars so the markers follow [data-theme] the same way
 * folynHighlightStyle's var(--cm-*) tokens do.
 */
import { describe, it, expect } from 'vitest';
import { jsonIndentMarkerColors, jsonIndentMarkers } from './indentMarkers';

describe('jsonIndentMarkerColors', () => {
  it('pins all four color fields to the themed CSS vars', () => {
    expect(jsonIndentMarkerColors.light).toBe('var(--cm-indent)');
    expect(jsonIndentMarkerColors.dark).toBe('var(--cm-indent)');
    expect(jsonIndentMarkerColors.activeLight).toBe('var(--cm-indent-active)');
    expect(jsonIndentMarkerColors.activeDark).toBe('var(--cm-indent-active)');
  });

  it('never regresses to hardcoded hex values (library defaults)', () => {
    for (const value of Object.values(jsonIndentMarkerColors)) {
      expect(value.startsWith('var(--cm-')).toBe(true);
      expect(value).not.toMatch(/^#/);
    }
  });
});

describe('jsonIndentMarkers', () => {
  it('builds the shared CodeMirror extension array at module load', () => {
    expect(Array.isArray(jsonIndentMarkers)).toBe(true);
    expect(jsonIndentMarkers.length).toBeGreaterThan(0);
  });
});
