// externalFileStore tests (sidebar MRU list of externally opened files —
// PRD 11-28-open-external-path follow-up v3).
//
// Environment mirrors externalFolderStore.test.ts:
//  - isTauri mock is switchable per test.
//  - @tauri-apps/plugin-fs `exists` is a per-path disk mock.
//  - storageClient mock is an in-memory Map (persists across cases →
//    __clearExternalFileCache + mem.clear() in beforeEach).

import { beforeEach, describe, expect, it, vi } from 'vitest';

const isTauriMock = vi.fn(() => false);
vi.mock('@/utils/platform', () => ({ isTauri: (...a: unknown[]) => isTauriMock(...(a as [])) }));

const storageMock = vi.hoisted(() => {
  const mem = new Map<string, unknown>();
  return {
    mem,
    client: {
      get: async (key: string) => mem.get(key) ?? null,
      getFresh: async (key: string) => mem.get(key) ?? null,
      set: async (key: string, data: unknown) => { mem.set(key, data); },
      remove: async (key: string) => { mem.delete(key); },
      flushNow: async () => {},
    },
  };
});
vi.mock('@/utils/storageClient', () => ({ storageClient: storageMock.client }));

// In-memory disk: only the paths in this set exist.
const diskMock = vi.hoisted(() => {
  const files = new Set<string>();
  return { files };
});
vi.mock('@tauri-apps/plugin-fs', () => ({
  exists: async (path: string) => diskMock.files.has(path),
}));

import {
  useExternalFileStore,
  __clearExternalFileCache,
} from '@/store/externalFileStore';

const HOME = '/Users/t';

beforeEach(() => {
  __clearExternalFileCache();
  storageMock.mem.clear();
  diskMock.files.clear();
  isTauriMock.mockReturnValue(true);
});

describe('externalFileStore.init', () => {
  it('restores persisted files, trims missing ones, re-persists the trimmed list', async () => {
    diskMock.files.add(`${HOME}/a.md`);
    diskMock.files.add(`${HOME}/b.md`);
    // a.md + gone.md (missing on disk) persisted
    storageMock.mem.set('externalFiles', [`${HOME}/a.md`, `${HOME}/gone.md`, `${HOME}/b.md`]);

    await useExternalFileStore.getState().init();

    const files = useExternalFileStore.getState().files;
    expect(files.map((f) => f.path)).toEqual([`${HOME}/a.md`, `${HOME}/b.md`]);
    expect(files[0].name).toBe('a.md');
    // trimmed persistence (missing file dropped)
    expect(storageMock.mem.get('externalFiles')).toEqual([`${HOME}/a.md`, `${HOME}/b.md`]);
  });

  it('drops non-string / non-external entries from a corrupted persisted list', async () => {
    storageMock.mem.set('externalFiles', ['notes/rel.md', 42, null]);
    await useExternalFileStore.getState().init();
    expect(useExternalFileStore.getState().files).toEqual([]);
  });

  it('no-op outside Tauri', async () => {
    isTauriMock.mockReturnValue(false);
    storageMock.mem.set('externalFiles', [`${HOME}/a.md`]);
    await useExternalFileStore.getState().init();
    expect(useExternalFileStore.getState().files).toEqual([]);
  });
});

describe('externalFileStore.addFile (MRU)', () => {
  it('prepends new files and persists', async () => {
    useExternalFileStore.getState().addFile(`${HOME}/a.md`);
    useExternalFileStore.getState().addFile(`${HOME}/b.md`);

    expect(useExternalFileStore.getState().files.map((f) => f.path))
      .toEqual([`${HOME}/b.md`, `${HOME}/a.md`]);
    expect(useExternalFileStore.getState().files[0].name).toBe('b.md');
    expect(storageMock.mem.get('externalFiles')).toEqual([`${HOME}/b.md`, `${HOME}/a.md`]);
  });

  it('dedupes by exact path and moves the re-added entry to the front', async () => {
    useExternalFileStore.getState().addFile(`${HOME}/a.md`);
    useExternalFileStore.getState().addFile(`${HOME}/b.md`);
    useExternalFileStore.getState().addFile(`${HOME}/c.md`);
    // Re-add the oldest → MRU move-to-front, no duplicate row.
    useExternalFileStore.getState().addFile(`${HOME}/a.md`);

    const files = useExternalFileStore.getState().files;
    expect(files.map((f) => f.path))
      .toEqual([`${HOME}/a.md`, `${HOME}/c.md`, `${HOME}/b.md`]);
    expect(files).toHaveLength(3);
    expect(storageMock.mem.get('externalFiles'))
      .toEqual([`${HOME}/a.md`, `${HOME}/c.md`, `${HOME}/b.md`]);
  });

  it('derives the name separator-agnostically (Windows backslash path)', async () => {
    useExternalFileStore.getState().addFile('C:\\Users\\x\\notes.md');
    const f = useExternalFileStore.getState().files[0];
    expect(f.name).toBe('notes.md');
    expect(f.path).toBe('C:\\Users\\x\\notes.md');
  });

  it('does no disk existence check on add (the caller just opened it)', async () => {
    // Path not in diskMock — still registered.
    useExternalFileStore.getState().addFile(`${HOME}/opened-elsewhere.md`);
    expect(useExternalFileStore.getState().files).toHaveLength(1);
  });
});

describe('externalFileStore.removeFile', () => {
  it('drops the file, persists the rest, keeps unrelated entries', async () => {
    diskMock.files.add(`${HOME}/a.md`);
    diskMock.files.add(`${HOME}/b.md`);
    storageMock.mem.set('externalFiles', [`${HOME}/a.md`, `${HOME}/b.md`]);
    await useExternalFileStore.getState().init();

    useExternalFileStore.getState().removeFile(`${HOME}/a.md`);

    expect(useExternalFileStore.getState().files.map((f) => f.path)).toEqual([`${HOME}/b.md`]);
    expect(storageMock.mem.get('externalFiles')).toEqual([`${HOME}/b.md`]);
  });
});

describe('externalFileStore persistence round-trip', () => {
  it('add → persist → init restores the same MRU order', async () => {
    useExternalFileStore.getState().addFile(`${HOME}/a.md`);
    useExternalFileStore.getState().addFile(`${HOME}/b.md`);
    useExternalFileStore.getState().addFile(`${HOME}/a.md`); // MRU front

    // New store instance (init re-reads the persisted key).
    __clearExternalFileCache();
    diskMock.files.add(`${HOME}/a.md`);
    diskMock.files.add(`${HOME}/b.md`);
    await useExternalFileStore.getState().init();

    expect(useExternalFileStore.getState().files.map((f) => f.path))
      .toEqual([`${HOME}/a.md`, `${HOME}/b.md`]);
    expect(useExternalFileStore.getState().files[0].name).toBe('a.md');
  });
});
