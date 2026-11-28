// usePathQuery tests (PRD 11-28-open-external-path).
//
// Debounce + stale-result guard over pathInputService's async pipeline.
// Fake timers advance the 200ms debounce; the @tauri-apps mocks provide the
// in-memory fs (reset before each test by test/setup.ts — seed inside the
// test). Rendering uses the renderHook convention from featurePanelStore.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import { mkdir, writeTextFile } from '@tauri-apps/plugin-fs';
import { usePathQuery, DEBOUNCE_MS } from './usePathQuery';

async function seedFs() {
  await mkdir('/mock/home/docs');
  await writeTextFile('/mock/home/docs/alpha.txt', '1');
  await writeTextFile('/mock/home/docs/beta.txt', '2');
  await writeTextFile('/mock/home/notes.md', 'n');
}

describe('usePathQuery', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it('non-path queries never resolve: isPath false, state stays null/empty', async () => {
    const { result } = renderHook(() => usePathQuery('search term'));
    expect(result.current.isPath).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 50); });
    expect(result.current.isPath).toBe(false);
    expect(result.current.resolution).toBeNull();
    expect(result.current.completions).toEqual([]);
  });

  it('after the debounce a path query lands resolution + completions', async () => {
    await seedFs();
    const { result } = renderHook((q: string) => usePathQuery(q), {
      initialProps: '/mock/home/docs/al',
    });
    // Pending until the debounce fires.
    expect(result.current.isPath).toBe(true);
    expect(result.current.resolution).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 50); });
    // Resolution describes the FULL typed path (…/al does not exist yet);
    // completions come from the parent dir.
    expect(result.current.resolution).toMatchObject({
      status: 'missing',
      absPath: '/mock/home/docs/al',
    });
    expect(result.current.completions.map((c) => c.name)).toEqual(['alpha.txt']);
  });

  it('`enabled: false` keeps path mode off (pet-panel extension-browse gate)', async () => {
    await seedFs();
    const { result } = renderHook((q: string) => usePathQuery(q, { enabled: false }), {
      initialProps: '/mock/home/docs',
    });
    expect(result.current.isPath).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 50); });
    expect(result.current.resolution).toBeNull();
    expect(result.current.completions).toEqual([]);
  });

  it('only the latest query lands (stale results are dropped)', async () => {
    await seedFs();
    const { result, rerender } = renderHook((q: string) => usePathQuery(q), {
      initialProps: '/mock/home/docs',
    });
    // First query settles (last segment 'docs' → only the docs/ dir itself
    // prefix-matches in /mock/home).
    await act(async () => { await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 50); });
    expect(result.current.completions).toHaveLength(1);
    // …then the query changes before the second debounce fires.
    rerender('/mock/home/notes.md');
    await act(async () => { await vi.advanceTimersByTimeAsync(DEBOUNCE_MS / 2); });
    // Back to a path-shaped query mid-flight: old rows may still show, but
    // the settled state must reflect ONLY the newest query.
    await act(async () => { await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 50); });
    expect(result.current.resolution).toMatchObject({
      status: 'file',
      absPath: '/mock/home/notes.md',
    });
    // The new query's only completion is its own exact hit (notes.md) —
    // the stale docs-entry list was dropped.
    expect(result.current.completions.map((c) => c.name)).toEqual(['notes.md']);
  });

  it('leaving path mode clears rows immediately (no stale flash in fuzzy mode)', async () => {
    await seedFs();
    const { result, rerender } = renderHook((q: string) => usePathQuery(q), {
      initialProps: '/mock/home/docs',
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 50); });
    expect(result.current.completions).toHaveLength(1);
    rerender('plain search');
    expect(result.current.isPath).toBe(false);
    expect(result.current.resolution).toBeNull();
    expect(result.current.completions).toEqual([]);
  });
});
