import { describe, it, expect } from 'vitest';
import { MAX_NOTE_CREATE_ATTEMPTS, nextNotePath, validateVaultNotePath } from './vaultNotePath';

describe('validateVaultNotePath', () => {
  it('accepts vault-relative .md paths including subdirectories', () => {
    expect(validateVaultNotePath('note.md')).toBe('note.md');
    expect(validateVaultNotePath('notes/meeting.md')).toBe('notes/meeting.md');
    expect(validateVaultNotePath('notes/2026/Meeting Notes.MD')).toBe('notes/2026/Meeting Notes.MD');
    expect(validateVaultNotePath('notes/my.note.md')).toBe('notes/my.note.md');
  });

  it('rejects empty, absolute and traversing paths', () => {
    expect(() => validateVaultNotePath('')).toThrow(/empty/);
    expect(() => validateVaultNotePath('/etc/note.md')).toThrow(/relative/);
    expect(() => validateVaultNotePath('../escape.md')).toThrow(/\.\./);
    expect(() => validateVaultNotePath('notes/../escape.md')).toThrow(/\.\./);
    expect(() => validateVaultNotePath('./note.md')).toThrow(/\./);
    expect(() => validateVaultNotePath('notes/./note.md')).toThrow(/\./);
    expect(() => validateVaultNotePath('notes//note.md')).toThrow(/empty/);
    expect(() => validateVaultNotePath('notes/')).toThrow(/empty/);
  });

  it('rejects backslashes, colons and NUL bytes', () => {
    expect(() => validateVaultNotePath('notes\\note.md')).toThrow(/forward slashes/);
    expect(() => validateVaultNotePath('C:note.md')).toThrow(/colon/);
    expect(() => validateVaultNotePath('notes:note.md')).toThrow(/colon/);
    expect(() => validateVaultNotePath('note\0.md')).toThrow(/NUL/);
  });

  it('requires a .md extension (case-insensitive)', () => {
    expect(() => validateVaultNotePath('note')).toThrow(/\.md/);
    expect(() => validateVaultNotePath('note.txt')).toThrow(/\.md/);
    expect(() => validateVaultNotePath('notes/readme.markdown')).toThrow(/\.md/);
  });

  it('returns the path unchanged (no normalization)', () => {
    expect(validateVaultNotePath('notes/A B.md')).toBe('notes/A B.md');
  });
});

describe('nextNotePath', () => {
  it('returns the original path for attempt 0 and appends numeric suffixes after', () => {
    expect(nextNotePath('note.md', 0)).toBe('note.md');
    expect(nextNotePath('note.md', 1)).toBe('note 2.md');
    expect(nextNotePath('note.md', 2)).toBe('note 3.md');
    expect(nextNotePath('note.md', 999)).toBe('note 1000.md');
  });

  it('keeps directories and the original extension casing', () => {
    expect(nextNotePath('notes/my.note.md', 1)).toBe('notes/my.note 2.md');
    expect(nextNotePath('notes/Meeting.MD', 4)).toBe('notes/Meeting 5.MD');
  });

  it('caps collision attempts at 1000', () => {
    expect(MAX_NOTE_CREATE_ATTEMPTS).toBe(1000);
    expect(nextNotePath('note.md', MAX_NOTE_CREATE_ATTEMPTS - 1)).toBe('note 1000.md');
  });
});
