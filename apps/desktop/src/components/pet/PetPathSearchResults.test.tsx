// PetPathSearchResults tests (PRD 11-28-open-external-path).
//
// Component-level assertions for the pet panel's path mode: mode split with
// the `/`-prefix extension browse convention, status + completion rendering,
// imperative keyboard handle (↑↓ / activate / completeSelection — v2 Enter
// semantics: an active row ACCEPTS into the query via onQueryChange, no
// emit; nothing active → fresh-resolve + cross-window open), row-click
// accept, and the cross-window open routing (pet://bubble-action with an
// external-path target — the main window's routePetBubbleAction funnels it
// through openExternalPaths; that side is covered in petHostRouter.test.ts).
//
// The @tauri-apps mocks come from the vitest aliases; locale is zh per
// setup. isTauri() is hardcoded true in the test/real module alike, so
// emitNavigateExternalPath runs and hits the mocked `emit`.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { createRef } from 'react';
import { emit } from '@tauri-apps/api/event';

import {
  isPetPathModeQuery,
  PetPathSearchResults,
  type PetPathSearchResultsHandle,
} from './PetPathSearchResults';
import type { PathCompletion, PathResolution } from '@/services/pathInputService';

const emitMock = emit as unknown as import('vitest').Mock;

const fileRes = (absPath: string): PathResolution => ({
  status: 'file',
  absPath,
  name: absPath.split('/').pop()!,
});
const dirRes = (absPath: string): PathResolution => ({
  status: 'dir',
  absPath,
  name: absPath.split('/').pop()!,
});
const comps = (names: string[], parent: string): PathCompletion[] =>
  names.map((name) => ({
    name,
    kind: name.endsWith('/') ? 'dir' : 'file',
    absPath: `${parent}${name}`,
  }));

describe('isPetPathModeQuery', () => {
  it('multi-segment absolute paths take path mode', () => {
    expect(isPetPathModeQuery('/mock/home/docs')).toBe(true);
    expect(isPetPathModeQuery('/mock/home/docs/alpha.txt')).toBe(true);
  });

  it('bare / and single-segment /xyz keep the extension browse convention', () => {
    expect(isPetPathModeQuery('/')).toBe(false);
    expect(isPetPathModeQuery('/trans')).toBe(false);
  });

  it('every other path form (~/…, $HOME/…, drive letters) takes path mode', () => {
    expect(isPetPathModeQuery('~/docs')).toBe(true);
    expect(isPetPathModeQuery('$HOME/docs')).toBe(true);
    expect(isPetPathModeQuery('C:\\Users\\x')).toBe(true);
  });

  it('plain search terms stay in normal mode', () => {
    expect(isPetPathModeQuery('')).toBe(false);
    expect(isPetPathModeQuery('翻译')).toBe(false);
  });
});

describe('PetPathSearchResults', () => {
  const onDone = vi.fn();
  const onQueryChange = vi.fn();

  beforeEach(() => {
    emitMock.mockClear();
    onDone.mockClear();
    onQueryChange.mockClear();
  });
  afterEach(() => cleanup());

  function renderResults(
    props: Partial<Parameters<typeof PetPathSearchResults>[0]> = {},
  ) {
    const ref = createRef<PetPathSearchResultsHandle>();
    const utils = render(
      <PetPathSearchResults
        ref={ref}
        query="/mock/home/docs/"
        resolution={dirRes('/mock/home/docs')}
        completions={comps(['alpha.txt', 'beta.txt'], '/mock/home/docs/')}
        onDone={onDone}
        onQueryChange={onQueryChange}
        {...props}
      />,
    );
    return { ref, ...utils };
  }

  it('renders the status row and completion rows', () => {
    renderResults();
    expect(screen.getByText('文件夹')).toBeTruthy();
    expect(screen.getByText('/mock/home/docs')).toBeTruthy();
    expect(screen.getByText('alpha.txt')).toBeTruthy();
    expect(screen.getByText('beta.txt')).toBeTruthy();
    expect(screen.getByText('路径补全')).toBeTruthy();
  });

  it('marks the missing path with the error status copy', () => {
    renderResults({
      resolution: { status: 'missing', absPath: '/mock/home/nope', name: 'nope' },
    });
    expect(screen.getByText('路径不存在')).toBeTruthy();
  });

  it('activate with no selection re-resolves the typed query and emits the open event', async () => {
    // The component's activate() with no selection resolves the RAW query
    // against the (mocked) fs — '/mock/home/notes.md' must be seeded.
    const { mkdir, writeTextFile } = await import('@tauri-apps/plugin-fs');
    await mkdir('/mock/home');
    await writeTextFile('/mock/home/notes.md', 'n');
    const { ref } = renderResults({
      query: '/mock/home/notes.md',
      resolution: fileRes('/mock/home/notes.md'),
      completions: [],
    });
    await act(async () => {
      ref.current!.activate();
    });
    expect(emitMock).toHaveBeenCalledWith('pet://bubble-action', {
      type: 'navigate',
      target: { kind: 'external-path', id: '/mock/home/notes.md' },
      source: 'pet-panel-search',
    });
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('activate with a selection fills the completion into the query (no open)', async () => {
    const { ref } = renderResults();
    act(() => ref.current!.moveNext());
    await act(async () => {
      ref.current!.activate();
    });
    // v2: Enter accepts the active row into the query — no emit, no onDone.
    expect(onQueryChange).toHaveBeenCalledWith('/mock/home/docs/alpha.txt');
    expect(emitMock).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('activate on a folder row appends the separator; the next Enter (nothing active) opens it', async () => {
    // Seed the fs so the second activate's fresh resolve finds the folder.
    const { mkdir } = await import('@tauri-apps/plugin-fs');
    await mkdir('/mock/home/docs');
    const { ref, rerender } = renderResults({
      query: '/mock/home/do',
      resolution: { status: 'missing', absPath: '/mock/home/do', name: 'do' },
      completions: [{ name: 'docs', kind: 'dir', absPath: '/mock/home/docs' }],
    });
    act(() => ref.current!.moveNext());
    await act(async () => {
      ref.current!.activate();
    });
    expect(onQueryChange).toHaveBeenCalledWith('/mock/home/docs/');
    expect(emitMock).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
    // Parent applies the fill → the [query] effect resets the active row →
    // the next activate opens the typed folder via the cross-window route.
    rerender(
      <PetPathSearchResults
        ref={ref}
        query="/mock/home/docs/"
        resolution={dirRes('/mock/home/docs')}
        completions={comps(['alpha.txt'], '/mock/home/docs/')}
        onDone={onDone}
        onQueryChange={onQueryChange}
      />,
    );
    await act(async () => {
      ref.current!.activate();
    });
    expect(emitMock).toHaveBeenCalledWith('pet://bubble-action', {
      type: 'navigate',
      target: { kind: 'external-path', id: '/mock/home/docs' },
      source: 'pet-panel-search',
    });
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('activate on a missing path is a no-op (no emit, panel stays)', async () => {
    const { ref } = renderResults({
      query: '/mock/home/absent.md',
      resolution: { status: 'missing', absPath: '/mock/home/absent.md', name: 'absent.md' },
      completions: [],
    });
    await act(async () => {
      ref.current!.activate();
    });
    expect(emitMock).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('moveNext/movePrev walk the list; activate accepts the highlighted row', async () => {
    const { ref } = renderResults();
    // Nothing selected → next highlights the first row.
    act(() => ref.current!.moveNext());
    act(() => ref.current!.moveNext()); // second row
    // prev goes back to the first.
    act(() => ref.current!.movePrev());
    await act(async () => {
      ref.current!.activate();
    });
    expect(onQueryChange).toHaveBeenCalledWith('/mock/home/docs/alpha.txt');
    expect(emitMock).not.toHaveBeenCalled();
  });

  it('completeSelection rewrites the query with the first candidate (dir → separator)', () => {
    const { ref } = renderResults({
      query: '/mock/home/docs/al',
      completions: [{ name: 'alpha.txt', kind: 'file', absPath: '/mock/home/docs/alpha.txt' }],
    });
    act(() => ref.current!.completeSelection());
    expect(onQueryChange).toHaveBeenCalledWith('/mock/home/docs/alpha.txt');

    // Directory candidates keep completion chaining.
    onQueryChange.mockClear();
    act(() => ref.current!.completeSelection());
    const { ref: ref2 } = renderResults({
      query: '/mock/home/do',
      completions: [{ name: 'docs', kind: 'dir', absPath: '/mock/home/docs' }],
    });
    act(() => ref2.current!.completeSelection());
    expect(onQueryChange).toHaveBeenLastCalledWith('/mock/home/docs/');
  });

  it('clicking a completion row fills it into the query (no open)', async () => {
    renderResults();
    fireEvent.click(screen.getByText('beta.txt'));
    await act(async () => {});
    expect(onQueryChange).toHaveBeenCalledWith('/mock/home/docs/beta.txt');
    expect(emitMock).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });
});
