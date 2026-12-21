// pathInputService tests (PRD 11-28-open-external-path).
//
// The @tauri-apps/plugin-fs / api/path modules are aliased to the in-memory
// mocks (vitest.workspace.ts); test/setup.ts resets them before each test,
// so seeding happens INSIDE each test via mkdir/writeTextFile. homeDir is
// '/mock/home' → `~/x` and `$HOME/x` resolve to '/mock/home/x'.

import { describe, it, expect, vi } from 'vitest';
import { mkdir, writeTextFile, stat } from '@tauri-apps/plugin-fs';
import {
  normalizePathQuery,
  isPathQuery,
  resolvePathQuery,
  listCompletions,
  splitPathQuery,
  COMPLETION_CAP,
} from './pathInputService';

async function seedFs() {
  // /mock/home/{docs,notes.md,.hidden,a.md,Zeta.md}
  // /mock/home/docs/{sub,alpha.txt,beta.txt,.dotfile,zz-last}
  await mkdir('/mock/home/docs/sub');
  await writeTextFile('/mock/home/notes.md', 'n');
  await writeTextFile('/mock/home/.hidden', 'h');
  await writeTextFile('/mock/home/a.md', 'a');
  await writeTextFile('/mock/home/Zeta.md', 'z');
  await writeTextFile('/mock/home/docs/alpha.txt', '1');
  await writeTextFile('/mock/home/docs/beta.txt', '2');
  await writeTextFile('/mock/home/docs/.dotfile', 'd');
  await writeTextFile('/mock/home/docs/zz-last.txt', 'z');
}

describe('normalizePathQuery', () => {
  it('trims whitespace and strips one wrapping quote pair', () => {
    expect(normalizePathQuery('  /tmp/a.md  ')).toBe('/tmp/a.md');
    expect(normalizePathQuery('"/tmp/a b.md"')).toBe('/tmp/a b.md');
    expect(normalizePathQuery("'/tmp/a.md'")).toBe('/tmp/a.md');
    // Only ONE pair, and only when it wraps the whole query.
    expect(normalizePathQuery('"/a".md')).toBe('"/a".md');
  });

  it('unescapes backslash escapes before space/quote/backslash only', () => {
    expect(normalizePathQuery('/tmp/a\\ b.md')).toBe('/tmp/a b.md');
    expect(normalizePathQuery('/tmp/a\\"b.md')).toBe('/tmp/a"b.md');
    expect(normalizePathQuery('/tmp/a\\\\b.md')).toBe('/tmp/a\\b.md');
    // Windows separators survive: backslash before other chars is a real
    // separator, not an escape.
    expect(normalizePathQuery('C:\\Users\\x\\notes.md')).toBe('C:\\Users\\x\\notes.md');
  });
});

describe('isPathQuery', () => {
  it('accepts absolute Unix / home-shorthand / Windows drive paths', () => {
    expect(isPathQuery('/tmp/a.md')).toBe(true);
    expect(isPathQuery('/')).toBe(true);
    expect(isPathQuery('~/docs')).toBe(true);
    expect(isPathQuery('$HOME/docs')).toBe(true);
    expect(isPathQuery('C:\\Users\\x\\notes.md')).toBe(true);
    expect(isPathQuery('C:/Users/x')).toBe(true);
  });

  it('rejects plain search terms', () => {
    expect(isPathQuery('')).toBe(false);
    expect(isPathQuery('todo')).toBe(false);
    expect(isPathQuery('open file command')).toBe(false);
    expect(isPathQuery('C:foo')).toBe(false); // no separator after the drive
  });

  it('normalizes first — quoted/escaped paths still detect', () => {
    expect(isPathQuery(' "/tmp/a b.md" ')).toBe(true);
    expect(isPathQuery('/tmp/a\\ b.md')).toBe(true);
  });
});

describe('resolvePathQuery', () => {
  it('opens a pasted browser file URL using the decoded local filename', async () => {
    await seedFs();
    const path = '/mock/home/示例文档 目录%20.html';
    await writeTextFile(path, 'html');
    const query = 'file://' + encodeURI(path) + '?preview=1#section';
    expect(isPathQuery(query)).toBe(true);
    expect(await resolvePathQuery(query)).toMatchObject({ status: 'file', absPath: path });
    expect(normalizePathQuery(path)).toBe(path);
  });

  it('keeps remote and malformed URLs out of local path mode', () => {
    expect(isPathQuery('file://server.example.test/share/a.html')).toBe(false);
    expect(isPathQuery('file:///tmp/%E5')).toBe(false);
    expect(isPathQuery('https://example.com/a.html')).toBe(false);
  });

  it('classifies files and dirs (after trailing-sep strip and ~ expansion)', async () => {
    await seedFs();
    const file = await resolvePathQuery('/mock/home/notes.md');
    expect(file).toMatchObject({ status: 'file', absPath: '/mock/home/notes.md', name: 'notes.md' });

    const dir = await resolvePathQuery('~/docs/');
    expect(dir).toMatchObject({ status: 'dir', absPath: '/mock/home/docs', name: 'docs' });

    const viaHomeVar = await resolvePathQuery('$HOME/docs');
    expect(viaHomeVar).toMatchObject({ status: 'dir', absPath: '/mock/home/docs' });
  });

  it('missing paths report status missing (not a throw)', async () => {
    const res = await resolvePathQuery('/mock/home/nope.md');
    expect(res).toMatchObject({ status: 'missing', absPath: '/mock/home/nope.md' });
  });

  it('permission-shaped stat errors report inaccessible', async () => {
    (stat as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('permission denied (os error 13)'),
    );
    const res = await resolvePathQuery('/mock/home/notes.md');
    expect(res).toMatchObject({ status: 'inaccessible' });
  });

  it('returns null for non-path queries (caller keeps normal mode)', async () => {
    expect(await resolvePathQuery('search term')).toBeNull();
    expect(await resolvePathQuery('')).toBeNull();
  });
});

describe('listCompletions', () => {
  it('prefix-matches the last segment case-insensitively, dotfiles last', async () => {
    await seedFs();
    // Parent = ~/docs, leaf 'AL' → matches alpha.txt (case repair via the
    // case-insensitive prefix) — home entries do not leak in.
    const comps = await listCompletions('~/docs/AL');
    expect(comps.map((c) => c.name)).toEqual(['alpha.txt']);
    // Full dir listing: dotfile sorted last, no skip-listed names.
    const all = await listCompletions('~/docs/');
    expect(all.map((c) => c.name)).toEqual(['alpha.txt', 'beta.txt', 'sub', 'zz-last.txt', '.dotfile']);
    expect(all.map((c) => c.kind)).toEqual(['file', 'file', 'dir', 'file', 'file']);
  });

  it('absPath is the parent dir + entry name (readDir entries carry no path)', async () => {
    await seedFs();
    const comps = await listCompletions('/mock/home/docs/b');
    expect(comps[0].absPath).toBe('/mock/home/docs/beta.txt');
  });

  it('bare ~ completes the home directory children', async () => {
    await seedFs();
    const comps = await listCompletions('~');
    // Case-insensitive name order, dotfile last (no exact-hit ranking
    // here — the leaf prefix is empty).
    expect(comps.map((c) => c.name)).toEqual(['a.md', 'docs', 'notes.md', 'Zeta.md', '.hidden']);
  });

  it('trailing separator completes the next segment from scratch', async () => {
    await seedFs();
    const comps = await listCompletions('/mock/home/docs/sub/');
    expect(comps).toEqual([]);
  });

  it('an exact full hit ranks first even when alphabetically later', async () => {
    await seedFs();
    await writeTextFile('/mock/home/docs/B.txt', 'x');
    // Entries starting with 'a': alpha.txt (file) — plus a dir named 'a'
    // seeded below sorts alphabetically FIRST but the exact hit 'alpha.txt'
    // must win the top slot.
    await mkdir('/mock/home/docs/a');
    const comps = await listCompletions('/mock/home/docs/a');
    // 'a' is the exact hit — top slot — while 'alpha.txt' sorts later.
    expect(comps[0]).toMatchObject({ name: 'a', kind: 'dir' });
    expect(comps.map((c) => c.name)).toContain('alpha.txt');
  });

  it('caps the list at COMPLETION_CAP (sorted before the cut)', async () => {
    // 30 files: f00..f29 — the cap keeps the first 20 by name order.
    await mkdir('/mock/home/many');
    for (let i = 0; i < 30; i++) {
      await writeTextFile(`/mock/home/many/f${String(i).padStart(2, '0')}.txt`, 'x');
    }
    const comps = await listCompletions('/mock/home/many/');
    expect(comps).toHaveLength(COMPLETION_CAP);
    expect(comps[0].name).toBe('f00.txt');
    expect(comps[19].name).toBe('f19.txt');
  });

  it('skips node_modules/.git/.DS_Store and empty prefixes on missing parents', async () => {
    await mkdir('/mock/home/proj/node_modules');
    await mkdir('/mock/home/proj/.git');
    await writeTextFile('/mock/home/proj/real.txt', 'x');
    const comps = await listCompletions('/mock/home/proj/');
    expect(comps.map((c) => c.name)).toEqual(['real.txt']);
    // Unreadable parent → no completions, no throw.
    expect(await listCompletions('/mock/home/absent/xyz')).toEqual([]);
  });
});

describe('splitPathQuery', () => {
  it('splits at the last separator, keeping the typed form', () => {
    expect(splitPathQuery('/mock/home/docs/al')).toEqual({
      prefix: '/mock/home/docs/',
      lastSegment: 'al',
      separator: '/',
    });
    expect(splitPathQuery('~/Doc')).toEqual({
      prefix: '~/',
      lastSegment: 'Doc',
      separator: '/',
    });
  });

  it('bare ~ / $HOME complete the home children with a / appended', () => {
    expect(splitPathQuery('~')).toEqual({ prefix: '~/', lastSegment: '', separator: '/' });
    expect(splitPathQuery('$HOME')).toEqual({ prefix: '$HOME/', lastSegment: '', separator: '/' });
  });

  it('trailing separator keeps the whole query as the prefix', () => {
    expect(splitPathQuery('/mock/home/')).toEqual({
      prefix: '/mock/home/',
      lastSegment: '',
      separator: '/',
    });
  });

  it('Windows-style queries use the backslash separator', () => {
    expect(splitPathQuery('C:\\Users\\al')).toEqual({
      prefix: 'C:\\Users\\',
      lastSegment: 'al',
      separator: '\\',
    });
  });
});
