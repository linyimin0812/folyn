import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useAiConfigStore } from '@/store/aiConfigStore';
import { CliSettings } from './CliSettings';

const { execute, create } = vi.hoisted(() => {
  const execute = vi.fn();
  return { execute, create: vi.fn(() => ({ execute })) };
});
vi.mock('@tauri-apps/plugin-shell', () => ({ Command: { create } }));
vi.mock('@/services/editorIoService', () => ({ openFile: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it('scans missing agents once and preserves explicit paths and edits made during detection', async () => {
  useAiConfigStore.setState({ cliAdapter: 'claude', cliPaths: { claude: '/custom/claude' } });
  let finish!: (result: { code: number; stdout: string }) => void;
  execute.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  render(<CliSettings />);
  fireEvent.click(screen.getByRole('button', { name: '检测未配置的 CLI' }));
  await waitFor(() => expect(execute).toHaveBeenCalledOnce());
  const command = JSON.stringify(create.mock.calls[0]);
  expect(command).toContain('qodercli qoderclicn');
  expect(command).not.toContain('which claude');
  fireEvent.change(screen.getByPlaceholderText('pi'), { target: { value: '/my/pi' } });
  finish({ code: 1, stdout: '/usr/bin/pi\n/bin/qoderclicn\n/bin/claude\n' });
  await waitFor(() => expect(useAiConfigStore.getState().cliPaths).toEqual({
    pi: '/my/pi', claude: '/custom/claude', 'qoder-cn': '/bin/qoderclicn',
  }));
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'qoder-cn' } });
  expect(useAiConfigStore.getState().cliAdapter).toBe('qoder-cn');
  expect(execute).toHaveBeenCalledOnce();
});
