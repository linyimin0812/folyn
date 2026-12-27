import { ADAPTERS, isAdapterId, type AdapterId } from '@folyn/cli-adapter';

export type Surface = 'chat' | 'terminal';
export interface Agent {
  id: string;
  displayName: string;
  executable: string;
  args?: string[];
  acpArgs?: string[];
  npm?: string;
  website?: string;
}
export interface Preference {
  hidden?: boolean;
  thinking?: boolean;
  surface?: Surface;
  launches?: number;
}
export interface AgentSettings {
  custom: Agent[];
  order: string[] | null;
  preferences: Record<string, Preference>;
}

function builtin(id: AdapterId, npm?: string): Agent {
  const { executable, displayName } = ADAPTERS[id];
  return { id, executable, displayName, npm };
}

export const agents: Agent[] = [
  builtin('claude', '@anthropic-ai/claude-code'),
  builtin('codex', '@openai/codex'),
  { id: 'dsh', displayName: 'DSH', executable: 'dsh', acpArgs: ['--profile', 'acp'], npm: '@deepseek-ai/dsh' },
  { id: 'kimi', displayName: 'Kimi Code', executable: 'kimi', acpArgs: ['acp'], npm: '@moonshot-ai/kimi-code' },
  { ...builtin('zcode'), website: 'https://zcode.z.ai/' },
  { id: 'minimax', displayName: 'MiniMax Code', executable: 'mcode', acpArgs: ['acp'], npm: '@minimax-ai/code' },
  builtin('pi', '@earendil-works/pi-coding-agent'),
  { id: 'antigravity', displayName: 'Antigravity', executable: 'agy', acpArgs: ['acp', '--process-per-session'], website: 'https://antigravity.google/' },
  { id: 'qwen', displayName: 'Qwen Code', executable: 'qwen', acpArgs: ['--acp'], npm: '@qwen-code/qwen-code' },
  { id: 'grok', displayName: 'Grok Build', executable: 'grok', acpArgs: ['agent', 'stdio'], npm: '@xai-official/grok' },
  { ...builtin('opencode', 'opencode-ai'), displayName: 'OpenCode' },
  builtin('gemini', '@google/gemini-cli'),
  builtin('qoder', '@qoder-ai/qodercli'),
  { ...builtin('qoder-cn'), website: 'https://qoder.com/' },
];

export function findAgent(id: string, settings: AgentSettings) {
  return agents.find(a => a.id === id) ?? settings.custom.find(a => a.id === id);
}

export function supportsChat(agent: Agent) {
  return isAdapterId(agent.id) || !!agent.acpArgs;
}

export function surfaceFor(agent: Agent, settings: AgentSettings): Surface {
  return supportsChat(agent) ? settings.preferences[agent.id]?.surface ?? 'chat' : 'terminal';
}

export function orderedAgents(settings: AgentSettings, defaultId: string, installed: (agent: Agent) => boolean) {
  const all = [...agents, ...settings.custom];
  const { order, preferences } = settings;
  const rank = (agent: Agent) => {
    const { id } = agent;
    if (order) return order.includes(id) ? order.indexOf(id) : order.length;
    if (id === defaultId) return -Infinity;
    return installed(agent) ? -(preferences[id]?.launches ?? 0) : Infinity;
  };
  return all.sort((a, b) => rank(a) - rank(b));
}

export function emptyAgentSettings(): AgentSettings {
  return { custom: [], preferences: {}, order: null };
}

const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(arg => typeof arg === 'string' && !arg.includes('\0'));

export function readAgentSettings(raw: unknown): AgentSettings {
  const result = emptyAgentSettings();
  if (!raw || typeof raw !== 'object') return result;
  const data = raw as Partial<AgentSettings>;
  if (Array.isArray(data.custom)) for (const item of data.custom) {
    if (!item || typeof item.id !== 'string' || !/^custom-[a-z0-9-]+$/i.test(item.id) || findAgent(item.id, result)) continue;
    if (typeof item.displayName !== 'string' || !item.displayName.trim() ||
      typeof item.executable !== 'string' || !item.executable.trim() || !strings(item.args)) continue;
    result.custom.push({ id: item.id, displayName: item.displayName, executable: item.executable,
      args: item.args, acpArgs: strings(item.acpArgs) ? item.acpArgs : undefined });
  }
  if (strings(data.order)) result.order = [...new Set(data.order)].filter(id => findAgent(id, result));
  for (const { id } of [...agents, ...result.custom]) {
    const pref = data.preferences?.[id];
    if (!pref) continue;
    result.preferences[id] = {
      hidden: pref.hidden === true,
      thinking: pref.thinking !== false,
      surface: pref.surface === 'terminal' ? 'terminal' : 'chat',
      launches: Number.isSafeInteger(pref.launches) && pref.launches! > 0 ? pref.launches : 0,
    };
  }
  return result;
}
