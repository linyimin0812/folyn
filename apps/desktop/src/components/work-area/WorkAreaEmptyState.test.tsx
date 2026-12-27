import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { WorkAreaEmptyState } from './WorkAreaEmptyState';
import i18n from '@/i18n';

// The component calls the two shared entry points directly — mock both so
// the test renders without the editor-store module graph and can assert the
// click routing.
const openBrowserTabMock = vi.fn();
const openExternalFileMock = vi.fn(async () => 0);
vi.mock('@/services/editorIoService', () => ({
  openExternalFile: (...args: unknown[]) => openExternalFileMock(...(args as [])),
  openExternalPaths: vi.fn(),
  openBrowserTab: () => openBrowserTabMock(),
}));

const openExampleDocMock = vi.fn(async () => undefined);
vi.mock('./exampleDoc', () => ({
  openExampleDoc: () => openExampleDocMock(),
  resolveDemoTemplate: vi.fn(() => ''),
}));

// setup.desktop.ts initializes the real i18n with zh — the assertions below
// use the zh strings on purpose (same pattern as TabBar.test.tsx).

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => cleanup());

describe('WorkAreaEmptyState', () => {
  it('renders the title, subtitle, both buttons and the hint line', () => {
    render(<WorkAreaEmptyState />);

    expect(screen.getByText('暂无打开的文件')).toBeTruthy();
    expect(screen.getByText(i18n.t('shell:workArea.empty.subtitle'))).toBeTruthy();
    expect(screen.getByRole('button', { name: '打开文件或文件夹' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '试用示例' })).toBeTruthy();
    expect(screen.getByText('拖拽文件到窗口')).toBeTruthy();
    expect(screen.getByText('命令面板 (Cmd/Ctrl+P)')).toBeTruthy();
    // logo present (public asset, unreachable in jsdom — presence only)
    expect(screen.getByAltText('Folyn')).toBeTruthy();
  });

  it('primary button routes to the shared OS open picker service', () => {
    render(<WorkAreaEmptyState />);
    fireEvent.click(screen.getByRole('button', { name: '打开文件或文件夹' }));
    expect(openExternalFileMock).toHaveBeenCalledTimes(1);
    expect(openExampleDocMock).not.toHaveBeenCalled();
  });

  it('secondary button routes to the demo example flow', () => {
    render(<WorkAreaEmptyState />);
    fireEvent.click(screen.getByRole('button', { name: '试用示例' }));
    expect(openExampleDocMock).toHaveBeenCalledTimes(1);
    expect(openExternalFileMock).not.toHaveBeenCalled();
  });
});

it('opens a browser tab without an existing file', () => {
  render(<WorkAreaEmptyState />);
  fireEvent.click(screen.getByRole('button', { name: '新建浏览器标签页' }));
  expect(openBrowserTabMock).toHaveBeenCalledOnce();
});
