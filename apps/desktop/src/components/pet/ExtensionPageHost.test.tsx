import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import { readTextFile } from '@tauri-apps/plugin-fs';
import { homeDir, join } from '@tauri-apps/api/path';
import { extensionHost } from '@folyn/extension-host';
import { useExtensionPageStore } from '@/store/extensionPageStore';
import { useNavStore } from '@/store/navStore';
import { registerBuiltinExtensionHost } from '@/services/extension-host/registerBuiltinExtensionHost';

vi.mock('@/services/extension-host/registerBuiltinExtensionHost', () => ({
  registerBuiltinExtensionHost: vi.fn(),
}));

vi.mock('@folyn/extension-host', () => ({
  extensionHost: {
    get: vi.fn(),
    install: vi.fn(async () => undefined),
    activate: vi.fn(async () => undefined),
  },
}));

import { ExtensionPageHost } from './ExtensionPageHost';

const invokeMock = invoke as unknown as ReturnType<typeof vi.fn>;
const getMock = extensionHost.get as unknown as ReturnType<typeof vi.fn>;
const installMock = extensionHost.install as unknown as ReturnType<typeof vi.fn>;
const activateMock = extensionHost.activate as unknown as ReturnType<typeof vi.fn>;
const registerMock = registerBuiltinExtensionHost as unknown as ReturnType<typeof vi.fn>;

const PAGE_ID = 'ext:folyn-database.database';
const PAGE = {
  id: PAGE_ID,
  title: '数据库',
  icon: null,
  component: () => <div className="db-page">数据库页面</div>,
  order: 80,
};

function entry(overrides: Record<string, unknown> = {}) {
  return {
    id: 'folyn-database',
    name: '数据库',
    version: '0.1.0',
    tier: 'trusted',
    trusted: true,
    enabled: true,
    ...overrides,
  };
}

beforeEach(() => {
  useExtensionPageStore.setState({ pages: [] });
  useNavStore.setState({ currentPage: 'editor' });
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string) => {
    if (cmd === 'list_extensions') return [entry()];
    return undefined;
  });
  getMock.mockReset();
  getMock.mockReturnValue(undefined);
  installMock.mockReset();
  installMock.mockResolvedValue(undefined);
  activateMock.mockReset();
  activateMock.mockResolvedValue(undefined);
  registerMock.mockClear();
  vi.mocked(readTextFile).mockReset();
  vi.mocked(readTextFile).mockResolvedValue(JSON.stringify({
    id: 'folyn-database',
    name: '数据库',
    version: '0.1.0',
    tier: 'trusted',
    main: 'dist/index.js',
  }));
  vi.mocked(homeDir).mockResolvedValue('/mock/home');
  vi.mocked(join).mockImplementation(async (...parts: string[]) =>
    parts.filter(Boolean).join('/').replace(/\/+/g, '/'));
});

afterEach(() => {
  cleanup();
});

describe('ExtensionPageHost', () => {
  it('activates only the target extension and renders its registered full page', async () => {
    activateMock.mockImplementation(async () => {
      useExtensionPageStore.setState({ pages: [PAGE] });
    });
    const { container } = render(
      <ExtensionPageHost
        extensionId="folyn-database"
        pageId={PAGE_ID}
        title="数据库"
        onClose={() => {}}
      />,
    );
    expect(registerMock).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('正在打开「数据库」…');
    await waitFor(() => {
      expect(container.querySelector('.db-page')?.textContent).toBe('数据库页面');
    });
    expect(invokeMock).toHaveBeenCalledWith('list_extensions');
    expect(readTextFile).toHaveBeenCalledWith(
      '/mock/home/.folyn/extensions/folyn-database/manifest.json',
    );
    expect(installMock).toHaveBeenCalledTimes(1);
    expect(activateMock).toHaveBeenCalledWith('folyn-database');
    expect(useNavStore.getState().currentPage).toBe(PAGE_ID);
  });

  it('skips re-install when this popup realm already holds the record', async () => {
    getMock.mockReturnValue({ id: 'folyn-database', state: 'active' });
    activateMock.mockImplementation(async () => {
      useExtensionPageStore.setState({ pages: [PAGE] });
    });
    const { container } = render(
      <ExtensionPageHost
        extensionId="folyn-database"
        pageId={PAGE_ID}
        title="数据库"
        onClose={() => {}}
      />,
    );
    await waitFor(() => {
      expect(container.querySelector('.db-page')).toBeTruthy();
    });
    expect(installMock).not.toHaveBeenCalled();
    expect(activateMock).toHaveBeenCalledWith('folyn-database');
  });

  it('shows a disabled-extension error and closes on demand', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_extensions') return [entry({ enabled: false })];
      return undefined;
    });
    const onClose = vi.fn();
    const { container, getByRole } = render(
      <ExtensionPageHost
        extensionId="folyn-database"
        pageId={PAGE_ID}
        title="数据库"
        onClose={onClose}
      />,
    );
    await waitFor(() => {
      expect(container.querySelector('.ext-tool-page-state')?.textContent)
        .toContain('扩展已停用，请在设置中启用');
    });
    expect(container.querySelector('.db-page')).toBeNull();
    expect(installMock).not.toHaveBeenCalled();
    expect(activateMock).not.toHaveBeenCalled();
    fireEvent.click(getByRole('button', { name: '关闭' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('refuses an unapproved trusted extension', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_extensions') return [entry({ trusted: false })];
      return undefined;
    });
    const { container } = render(
      <ExtensionPageHost
        extensionId="folyn-database"
        pageId={PAGE_ID}
        title="数据库"
        onClose={() => {}}
      />,
    );
    await waitFor(() => {
      expect(container.textContent).toContain('扩展尚未完成信任授权');
    });
    expect(activateMock).not.toHaveBeenCalled();
  });

  it('surfaces activation failures instead of rendering an empty popup', async () => {
    activateMock.mockRejectedValue(new Error('integrity check failed'));
    const { container } = render(
      <ExtensionPageHost
        extensionId="folyn-database"
        pageId={PAGE_ID}
        title="数据库"
        onClose={() => {}}
      />,
    );
    await waitFor(() => {
      expect(container.textContent).toContain('integrity check failed');
    });
    expect(container.querySelector('.db-page')).toBeNull();
  });

  it('reports a missing page when the extension activates without contributing it', async () => {
    const { container } = render(
      <ExtensionPageHost
        extensionId="folyn-database"
        pageId={PAGE_ID}
        title="数据库"
        onClose={() => {}}
      />,
    );
    await waitFor(() => {
      expect(container.textContent).toContain('该扩展没有注册对应的页面');
    });
  });
});
