import { describe, it, expect } from 'vitest';
import { leafName } from './leafName';

describe('leafName', () => {
  it('extracts the last segment of Unix paths', () => {
    expect(leafName('/Users/x/notes.md')).toBe('notes.md');
    expect(leafName('/etc/hosts')).toBe('hosts');
  });

  it('extracts the last segment of Windows backslash paths', () => {
    expect(leafName('C:\\Users\\x\\notes.md')).toBe('notes.md');
    expect(leafName('C:')).toBe('C:');
  });

  it('handles forward-slash Windows paths', () => {
    expect(leafName('C:/Users/x/notes.md')).toBe('notes.md');
  });

  it('trims trailing separators (directory paths)', () => {
    expect(leafName('/Users/x/docs/')).toBe('docs');
    expect(leafName('/Users/x/docs//')).toBe('docs');
    expect(leafName('C:\\Users\\x\\docs\\')).toBe('docs');
    // Root-only paths trim to empty — matches both prior implementations
    // (externalFolderStore.lastName and the openExternalPaths inline).
    expect(leafName('/')).toBe('');
  });

  it('returns the whole string when there is no separator', () => {
    expect(leafName('notes.md')).toBe('notes.md');
    expect(leafName('docs')).toBe('docs');
  });

  it('handles home-relative shorthands', () => {
    expect(leafName('~/folyn/notes/a.md')).toBe('a.md');
    expect(leafName('$HOME/Documents/x.md')).toBe('x.md');
  });

  it('returns empty string unchanged', () => {
    expect(leafName('')).toBe('');
  });
});
