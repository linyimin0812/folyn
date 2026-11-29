// itemInfoService 单测：stat 路由（vault 内/外部）、类型 label、格式化。
//
// 环境：@tauri-apps/plugin-fs mock（返回可控 FileInfo）；
// vaultStore mock（currentVault 可切换——null 时 vault 路径直接失败）。

import { beforeEach, describe, expect, it, vi } from 'vitest';

const statMock = vi.fn(async () => ({
  isFile: true,
  isDirectory: false,
  isSymlink: false,
  size: 2048,
  readonly: false,
  permissions: null,
  mtime: new Date('2026-11-28T10:00:00'),
  atime: null,
  birthtime: new Date('2026-01-01T08:30:00'),
  dev: 0, ino: 0, mode: 0, nlink: 0, uid: 0, gid: 0, rdev: 0,
  blksize: 0, blocks: 0, lastAccessed: null, lastModified: null,
  created: null,
}));
vi.mock('@tauri-apps/plugin-fs', () => ({ stat: (...a: unknown[]) => statMock(...(a as [string])) }));
vi.mock('@tauri-apps/api/path', () => ({
  // 模拟 Tauri join 的分隔符归一（'a' + '/b' 不得出现双斜杠）。
  join: async (...parts: string[]) => parts.join('/').replace(/\/\//g, '/'),
  homeDir: async () => '/home/u',
}));

const vaultState = { currentVault: null as { basePath: string } | null };
vi.mock('@/store/vaultStore', () => ({
  useVaultStore: { getState: () => vaultState },
}));

import { fetchItemInfo, formatItemSize, formatItemDate } from './itemInfoService';

beforeEach(() => {
  statMock.mockClear();
  statMock.mockResolvedValue({
    isFile: true, isDirectory: false, isSymlink: false, size: 2048, readonly: false,
    permissions: null,
    mtime: new Date('2026-11-28T10:00:00'), atime: null,
    birthtime: new Date('2026-01-01T08:30:00'),
    dev: 0, ino: 0, mode: 0, nlink: 0, uid: 0, gid: 0, rdev: 0, blksize: 0, blocks: 0,
    lastAccessed: null, lastModified: null, created: null,
  });
  vaultState.currentVault = null;
});

describe('fetchItemInfo', () => {
  it('外部绝对路径直连 stat', async () => {
    const info = await fetchItemInfo({ path: '/tmp/a.md', name: 'a.md', isExternal: true, language: 'zh' });
    expect(statMock).toHaveBeenCalledWith('/tmp/a.md');
    expect(info?.absPath).toBe('/tmp/a.md');
    expect(info?.kind).toBe('file');
    expect(info?.size).toBe(2048);
  });

  it('vault 相对路径 join 到 base', async () => {
    vaultState.currentVault = { basePath: '~/vault' };
    await fetchItemInfo({ path: 'notes/a.md', name: 'a.md', isExternal: false, language: 'zh' });
    expect(statMock).toHaveBeenCalledWith('/home/u/vault/notes/a.md');
  });

  it('无 vault 时返回 null（无法定位）', async () => {
    const info = await fetchItemInfo({ path: 'notes/a.md', name: 'a.md', isExternal: false, language: 'zh' });
    expect(info).toBeNull();
    expect(statMock).not.toHaveBeenCalled();
  });

  it('目录 → kind=dir、size null、类型「文件夹」由调用方 i18n 决定（typeLabel 空串）', async () => {
    statMock.mockResolvedValue({
      isFile: false, isDirectory: true, isSymlink: false, size: 4096, readonly: false,
      permissions: null, mtime: new Date('2026-11-28T10:00:00'), atime: null, birthtime: null,
      dev: 0, ino: 0, mode: 0, nlink: 0, uid: 0, gid: 0, rdev: 0, blksize: 0, blocks: 0,
      lastAccessed: null, lastModified: null, created: null,
    });
    const info = await fetchItemInfo({ path: '/tmp/docs', name: 'docs', isExternal: true, language: 'zh' });
    expect(info?.kind).toBe('dir');
    expect(info?.size).toBeNull();
    expect(info?.typeLabel).toBe('');
  });

  it('stat 失败 → null（不 throw）', async () => {
    statMock.mockRejectedValue(new Error('entity not found'));
    const info = await fetchItemInfo({ path: '/tmp/x.md', name: 'x.md', isExternal: true, language: 'zh' });
    expect(info).toBeNull();
  });
});

describe('formatItemSize / formatItemDate', () => {
  it('字节阶梯', () => {
    expect(formatItemSize(null)).toBe('—');
    expect(formatItemSize(512)).toBe('512 B');
    expect(formatItemSize(2048)).toBe('2.0 KB');
    expect(formatItemSize(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatItemSize(3 * 1024 * 1024 * 1024)).toBe('3.00 GB');
  });

  it('日期本地格式 / null 占位', () => {
    expect(formatItemDate(null)).toBe('—');
    const s = formatItemDate(new Date(2026, 10, 28, 9, 5, 3));
    expect(s).toMatch(/^2026-11-28 09:05:03$/);
  });
});
