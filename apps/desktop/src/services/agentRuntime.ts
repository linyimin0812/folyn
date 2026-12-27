import { readCodexLimits, type Limit } from './agentUsage';
import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import { useAiStore } from '@/store/aiStore';
import { useAiConfigStore } from '@/store/aiConfigStore';
import { useEditorViewStateStore } from '@/store/editorViewState';
import { useTerminalStore } from '@/store/terminalStore';
import { useVaultStore } from '@/store/vaultStore';
import { useNavStore } from '@/store/navStore';
import { agents, findAgent, orderedAgents, supportsChat, surfaceFor, type Agent, type AgentSettings } from './agentCatalog';
import { invoke } from './tauriInvoke';

export interface Probe {
  path: string;
  version?: string;
  apiKey?: boolean;
  latest?: string;
  limits?: Limit[];
}
type Check = { name: string; result?: Probe | null; error?: string; scanning?: boolean; detailed?: boolean };
type Checks = Record<string, Check>;
const useChecks = create<{ checks: Checks }>(() => ({ checks: {} }));
const current = (id: string) => useChecks.getState().checks[id];

export function resolveAgent(agent: Agent, paths: Record<string, string>, checks: Checks) {
  const override = paths[agent.id]?.trim();
  const name = override || agent.executable;
  const check = checks[agent.id]?.name === name ? checks[agent.id] : undefined;
  const path = check?.result?.path || (check?.result === null ? '' : override || '');
  return { path, check };
}

async function checkAgent(agent: Agent, detailed: boolean, force: boolean): Promise<Check> {
  const { cliPaths } = useAiConfigStore.getState();
  const override = cliPaths[agent.id]?.trim();
  const name = override || agent.executable;
  const previous = current(agent.id);
  const same = previous?.name === name;
  if (!force && same && (!detailed || previous.detailed) && !previous.error) return previous;
  const pending: Check = { name, scanning: true, detailed, result: same ? previous.result : undefined };
  const put = (check: Check) => useChecks.setState(s => ({ checks: { ...s.checks, [agent.id]: check } }));
  put(pending);
  let settled: Check = pending;
  try {
    const result = await invoke<Probe | null>('inspect_agent', {
      executable: name, probe: detailed && !agent.id.startsWith('custom-'),
    });
    if (current(agent.id) !== pending) return current(agent.id) ?? pending;
    if (force && agent.id === 'codex' && result?.path && !override) {
      result.limits = await readCodexLimits(result.path).catch(() => []);
      if (current(agent.id) !== pending) return current(agent.id) ?? pending;
    }
    const completed = { name, detailed, result };
    put(completed);
    settled = completed;
    if (force && result?.version && agent.npm) {
      // Only an explicit recheck contacts npm. Never include paths or custom commands.
      const response = await fetch('https://registry.npmjs.org/' + agent.npm + '/latest', {
        credentials: 'omit', signal: AbortSignal.timeout(5000),
      }).catch(() => null);
      if (response?.ok) {
        const { version } = await response.json().catch(() => ({}));
        if (current(agent.id) === completed && typeof version === 'string' && newer(version, result.version)) {
          settled = { ...completed, result: { ...result, latest: version } };
          put(settled);
        }
      }
    }
  } catch (error) {
    if (current(agent.id) === pending) put(settled = { name, error: String(error) });
  }
  return settled;
}

function newer(latest: string, version: string) {
  if (!/^\d+\.\d+\.\d+$/.test(latest) || !/^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(version)) return false;
  const [base, pre] = version.split('-');
  return latest === base ? !!pre : latest.localeCompare(base, 'en', { numeric: true }) > 0;
}

export async function inspectAgents(detailed: boolean, force = false, only?: Agent): Promise<Check[]> {
  const list = only ? [only] : [...agents, ...useAiConfigStore.getState().agentSettings.custom];
  const results: Check[] = [];
  // Avoid launching every installed Node-based CLI simultaneously.
  async function worker() {
    for (let entry = list.shift(); entry; entry = list.shift()) results.push(await checkAgent(entry, detailed, force));
  }
  await Promise.all(Array.from({ length: detailed ? 4 : 6 }, worker));
  return results;
}

export function useAgents(detailed = false, enabled = true) {
  const settings = useAiConfigStore(s => s.agentSettings);
  const defaultId = useAiConfigStore(s => s.cliAdapter);
  const paths = useAiConfigStore(s => s.cliPaths);
  const checks = useChecks(s => s.checks);
  useEffect(() => {
    if (enabled) void inspectAgents(detailed);
  }, [detailed, enabled, settings.custom, paths]);
  const list = useMemo(() => orderedAgents(settings, defaultId, agent => !!resolveAgent(agent, paths, checks).path),
    [settings, defaultId, paths, checks]);
  return { settings, defaultId, list, resolve: (agent: Agent) => resolveAgent(agent, paths, checks) };
}

export function agentLaunch(id: string, bound: boolean, settings: AgentSettings, paths: Record<string, string>) {
  const agent = findAgent(id, settings);
  if (!agent) return;
  const { path } = resolveAgent(agent, paths, useChecks.getState().checks);
  return { agent, path, surface: bound ? 'chat' as const : surfaceFor(agent, settings) };
}

export function recordLaunch(id: string) {
  const state = useAiConfigStore.getState();
  state.setAgentPreference(id, { launches: (state.agentSettings.preferences[id]?.launches ?? 0) + 1 });
}

export function openAgentChat(agent: Agent) {
  const store = useAiStore.getState();
  const id = store.createSession();
  store.ensureParticipant(id, agent.id);
  store.setSessionMode(id, 'agent');
  useNavStore.getState().setCurrentPage('editor');
  const editor = useEditorViewStateStore.getState();
  if (!editor.aiPanelVisible) editor.toggleAiPanel();
}

/** Chat-capable agents visible in the settings list, for participant pickers
 *  and the agent-to-agent `list_agents` tool. */
export function listChatAgents() {
  const { agentSettings, cliPaths } = useAiConfigStore.getState();
  const checks = useChecks.getState().checks;
  return [...agents, ...agentSettings.custom]
    .filter((agent) => supportsChat(agent) && !agentSettings.preferences[agent.id]?.hidden)
    .map((agent) => ({
      agent,
      available: Boolean(resolveAgent(agent, cliPaths, checks).path),
      surface: surfaceFor(agent, agentSettings),
    }));
}

export async function installAgent(agent: Agent) {
  if (!agent.npm || !agents.includes(agent)) return;
  const npm = await invoke<Probe | null>('inspect_agent', { executable: 'npm', probe: false });
  if (!npm?.path) throw new Error('npm');
  useTerminalStore.getState().addSession({
    title: 'npm · ' + agent.displayName, executable: npm.path,
    args: ['install', '-g', agent.npm + '@latest'], cwd: '~',
  });
  useNavStore.getState().setCurrentPage('editor');
  useEditorViewStateStore.getState().openTerminalDock();
}

export function openAgentTerminal(agent: Agent, executable: string) {
  if (!executable) return;
  useTerminalStore.getState().addSession({
    title: agent.displayName, executable, args: agent.args ?? [],
    cwd: useVaultStore.getState().currentVault?.basePath ?? '',
  });
  recordLaunch(agent.id);
  useNavStore.getState().setCurrentPage('editor');
  useEditorViewStateStore.getState().openTerminalDock();
}
