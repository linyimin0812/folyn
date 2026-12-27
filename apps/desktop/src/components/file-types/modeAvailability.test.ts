import { describe, it, expect } from 'vitest';
import { resolveSupportedModes } from './modeAvailability';

const markdown = {
  id: 'markdown',
  modes: [
    { id: 'edit', kind: 'shell-editor' },
    { id: 'split', kind: 'split', split: { left: 'edit', right: 'preview' } },
    { id: 'preview', kind: 'component' },
  ],
} as never;

describe('resolveSupportedModes', () => {
  it('offers all three Markdown modes when split is enabled', () => {
    expect(resolveSupportedModes(markdown, { markdownSplit: true }))
      .toEqual(['edit', 'split', 'preview']);
  });

  it('drops split when disabled', () => {
    expect(resolveSupportedModes(markdown, { markdownSplit: false }))
      .toEqual(['edit', 'preview']);
  });

  it('leaves other providers untouched', () => {
    const other = {
      id: 'csv',
      modes: [{ id: 'edit' }, { id: 'split' }, { id: 'preview' }],
    } as never;
    expect(resolveSupportedModes(other, { markdownSplit: false }))
      .toEqual(['edit', 'split', 'preview']);
  });
});
