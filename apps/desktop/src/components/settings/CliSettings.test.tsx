import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useAiConfigStore } from '@/store/aiConfigStore';
import { emptyAgentSettings, findAgent, readAgentSettings } from '@/services/agentCatalog';
import { agentLaunch, inspectAgents } from '@/services/agentRuntime';
import { CliSettings } from './CliSettings';

const probe = vi.hoisted(() => vi.fn());
vi.mock('@/services/tauriInvoke', () => ({ invoke: probe }));
vi.mock('@/services/editorIoService', () => ({ openFile: vi.fn() }));

beforeEach(() => {
  useAiConfigStore.setState({ cliAdapter: 'claude', cliPaths: {}, agentSettings: emptyAgentSettings() });
  probe.mockImplementation(async (_, { executable }) =>
    executable === 'qwen' ? null : { path: '/bin/' + executable, version: '1.2.3' });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ version: '1.3.0' }) }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('keeps detection separate from overrides, preserves defaults and checks updates only on request', async () => {
  render(<CliSettings />);
  await screen.findByText('未找到');
  expect(useAiConfigStore.getState().cliPaths).toEqual({});
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Codex' }));
  fireEvent.click(screen.getByText('设为默认'));
  expect(useAiConfigStore.getState().cliAdapter).toBe('codex');
  expect(screen.getByRole('switch', { name: 'Codex 菜单' }).hasAttribute('disabled')).toBe(true);
  fireEvent.change(screen.getByLabelText('Codex CLI 路径'), { target: { value: '/custom/codex' } });
  fireEvent.click(screen.getByText('保存并检测'));
  await screen.findByText('升级');
  expect(useAiConfigStore.getState().cliPaths).toEqual({ codex: '/custom/codex' });
  expect(probe).toHaveBeenCalledWith('inspect_agent', { executable: '/custom/codex', probe: true });
});

it('sorts manually, toggles menu and thinking and keeps a started chat on the original surface', async () => {
  render(<CliSettings />);
  await waitFor(() => expect((screen.getByLabelText('Codex 思考') as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByText('手动排序'));
  fireEvent.click(screen.getByLabelText('Codex ↑'));
  fireEvent.click(screen.getByLabelText('Codex 菜单'));
  fireEvent.click(screen.getByLabelText('Codex 思考'));
  fireEvent.click(screen.getByLabelText('Codex'));
  fireEvent.click(screen.getByRole('button', { name: 'CLI' }));
  const settings = readAgentSettings(useAiConfigStore.getState().agentSettings);
  expect(settings.order?.[0]).toBe('codex');
  expect(settings.preferences.codex).toMatchObject({ hidden: true, thinking: false, surface: 'terminal' });
  expect(agentLaunch('codex', true, settings, {})?.surface).toBe('chat');
  expect(agentLaunch('codex', false, settings, {})?.surface).toBe('terminal');
});

it('adds a custom executable as argv without probing it for a version or executing a shell', async () => {
  render(<CliSettings />);
  fireEvent.click(screen.getByText('添加智能体'));
  fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'Demo' } });
  fireEvent.change(screen.getByPlaceholderText('my-agent'), { target: { value: '/opt/My Demo' } });
  fireEvent.change(screen.getByRole('textbox', { name: /CLI ·/ }), { target: { value: '--name\na b; echo hello' } });
  fireEvent.click(screen.getByRole('button', { name: '添加智能体' }));
  const agent = useAiConfigStore.getState().agentSettings.custom[0];
  expect(agent.args).toEqual(['--name', 'a b; echo hello']);
  await waitFor(() => expect(probe).toHaveBeenCalledWith('inspect_agent', { executable: '/opt/My Demo', probe: false }));
  await inspectAgents(true, true, agent);
  expect(probe).not.toHaveBeenCalledWith('inspect_agent', { executable: '/opt/My Demo', probe: true });
  fireEvent.click(screen.getByText('移除智能体'));
  fireEvent.click(screen.getByText('确认移除'));
  expect(findAgent(agent.id, useAiConfigStore.getState().agentSettings)).toBeUndefined();
});

it('probes versions for saved overrides on load, summarizes installed agents and restores automatic detection', async () => {
  useAiConfigStore.setState({ cliPaths: { claude: '/opt/homebrew/bin/claude' } });
  render(<CliSettings />);
  await waitFor(() => expect(screen.queryAllByText(/v1\.2\.3/, { selector: '.agent-meta' })).toHaveLength(13));
  expect(probe).toHaveBeenCalledWith('inspect_agent', { executable: '/opt/homebrew/bin/claude', probe: true });
  expect(screen.getByText('已安装 13 个')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Claude Code' }));
  fireEvent.click(await screen.findByText('恢复自动检测'));
  await waitFor(() => expect(useAiConfigStore.getState().cliPaths.claude).toBe(''));
  await waitFor(() => expect(probe).toHaveBeenCalledWith('inspect_agent', { executable: 'claude', probe: true }));
  expect(await screen.findByText('路径已保存并重新检测')).toBeTruthy();
});

it('ignores stale results when an executable changes during detection', async () => {
  const agent = findAgent('pi', emptyAgentSettings())!;
  let finish!: (v: { path: string }) => void;
  probe.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = inspectAgents(true, true, agent);
  useAiConfigStore.getState().setCliPathFor('pi', 'other');
  await inspectAgents(false, false, agent);
  finish({ path: '/old/pi' });
  await pending;
  const { agentSettings, cliPaths } = useAiConfigStore.getState();
  expect(agentLaunch('pi', false, agentSettings, cliPaths)?.path).toBe('/bin/other');
});

it('imports an ACP command with its arguments shown for review and does not install anything', async () => {
  vi.mocked(fetch).mockResolvedValueOnce({ ok: true, json: async () => ({ agents: [
    { name: 'Demo agent', distribution: { npx: { package: '@example/demo@1.0.0', args: ['--acp'] } } },
    { name: 'Invalid', distribution: { npx: { package: '--unexpected' } } },
  ] }) } as Response);
  render(<CliSettings />);
  fireEvent.click(screen.getByText('添加智能体'));
  fireEvent.click(screen.getByText('浏览 ACP 目录'));
  const select = await screen.findByRole('combobox');
  expect(screen.queryByText('Invalid')).toBeNull();
  fireEvent.change(select, { target: { value: '0' } });
  expect((screen.getByPlaceholderText('--acp') as HTMLTextAreaElement).value).toBe('-y\n@example/demo@1.0.0\n--acp');
  fireEvent.click(screen.getByRole('button', { name: '添加智能体' }));
  expect(useAiConfigStore.getState().agentSettings.custom[0]).toMatchObject({
    executable: 'npx', args: ['-y', '@example/demo@1.0.0'], acpArgs: ['-y', '@example/demo@1.0.0', '--acp'],
  });
  await waitFor(() => expect(probe).toHaveBeenCalledWith('inspect_agent', { executable: 'npx', probe: false }));
});
