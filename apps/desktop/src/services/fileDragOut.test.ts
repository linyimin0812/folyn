// fileDragOut 单测：vault 相对路径 / 外部路径解析 + 原生拖出命令调用。

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

const vaultState = {
  currentVault: null as { basePath: string; providerType: string } | null,
};

vi.mock('@/store/vaultStore', () => ({
  useVaultStore: { getState: () => vaultState },
}));

import { resolveDragOutPaths, startFileDragOut } from './fileDragOut';

const invokeMock = vi.mocked(invoke);

beforeEach(() => {
  invokeMock.mockClear();
  vaultState.currentVault = null;
});

describe('resolveDragOutPaths', () => {
  it('vault relative paths join against the active local vault root', async () => {
    vaultState.currentVault = { basePath: '~/vault', providerType: 'tauri' };

    await expect(resolveDragOutPaths(['notes/a.md', 'b.md'], 'vault')).resolves.toEqual([
      '/mock/home/vault/notes/a.md',
      '/mock/home/vault/b.md',
    ]);
  });

  it('github vaults are local clones and resolve the same way', async () => {
    vaultState.currentVault = { basePath: '/cloned/vault', providerType: 'github' };

    await expect(resolveDragOutPaths(['a.md'], 'vault')).resolves.toEqual(['/cloned/vault/a.md']);
  });

  it('external paths resolve ~ / $HOME and keep absolute paths unchanged', async () => {
    await expect(
      resolveDragOutPaths(['~/Desktop/report.pdf', '/tmp/x.png'], 'external'),
    ).resolves.toEqual(['/mock/home/Desktop/report.pdf', '/tmp/x.png']);
  });

  it('non-local vaults have no on-disk files to drag', async () => {
    vaultState.currentVault = { basePath: '/remote', providerType: 'webdav' };
    await expect(resolveDragOutPaths(['a.md'], 'vault')).resolves.toEqual([]);
  });

  it('no active vault or no paths resolves to []', async () => {
    await expect(resolveDragOutPaths(['a.md'], 'vault')).resolves.toEqual([]);
    vaultState.currentVault = { basePath: '/vault', providerType: 'tauri' };
    await expect(resolveDragOutPaths([], 'vault')).resolves.toEqual([]);
  });
});

describe('startFileDragOut', () => {
  it('invokes the native drag-out command with absolute paths', async () => {
    vaultState.currentVault = { basePath: '/vault', providerType: 'tauri' };

    await startFileDragOut(['notes/a.md'], 'vault');

    expect(invokeMock).toHaveBeenCalledWith('drag_out_files', {
      paths: ['/vault/notes/a.md'],
    });
  });

  it('skips the IPC call when nothing can be dragged out', async () => {
    await startFileDragOut(['notes/a.md'], 'vault');
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
