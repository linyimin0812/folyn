import { describe, it, expect } from 'vitest';
import { resolveSupportedModes } from './modeAvailability';

const markdown = {
  id: 'markdown',
  modes: [
    { id: 'edit', kind: 'shell-editor' },
    { id: 'live', kind: 'shell-editor' },
    { id: 'split', kind: 'split', split: { left: 'edit', right: 'preview' } },
    { id: 'preview', kind: 'component' },
  ],
} as never;

describe('resolveSupportedModes', () => {
  it('offers all four Markdown modes when both preferences are on', () => {
    expect(resolveSupportedModes(markdown, { markdownLive: true, markdownSplit: true }))
      .toEqual(['edit', 'live', 'split', 'preview']);
  });

  it('drops the live mode independently of split', () => {
    expect(resolveSupportedModes(markdown, { markdownLive: false, markdownSplit: true }))
      .toEqual(['edit', 'split', 'preview']);
  });

  it('drops the split mode independently of live', () => {
    expect(resolveSupportedModes(markdown, { markdownLive: true, markdownSplit: false }))
      .toEqual(['edit', 'live', 'preview']);
  });

  it('leaves other providers untouched', () => {
    const other = {
      id: 'csv',
      modes: [{ id: 'edit' }, { id: 'split' }, { id: 'preview' }],
    } as never;
    expect(resolveSupportedModes(other, { markdownLive: false, markdownSplit: false }))
      .toEqual(['edit', 'split', 'preview']);
  });
});
