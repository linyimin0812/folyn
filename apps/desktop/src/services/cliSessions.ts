import { confirm } from '@tauri-apps/plugin-dialog';
import { Channel, invoke } from '@tauri-apps/api/core';
import i18n from '@/i18n';
import { findAgent } from './agentCatalog';
import { useAiConfigStore } from '@/store/aiConfigStore';
import { AcpAdapter, createAdapter, isAdapterId, supportsCollab, type CliAdapter } from '@folyn/cli-adapter';

// One protocol connection per participant. Native thread ids belong to the store.
const adapters = new Map<string, CliAdapter>();

// Agent-to-agent dispatch bridge per participant (lazily started on first turn).
interface CollabBridge {
  endpoint: string;
  token: string;
  handler: (tool: string, args: Record<string, unknown>) => Promise<string>;
}
const bridges = new Map<string, CollabBridge>();

export function getAdapterForParticipant(participantId: string, agentId: string): CliAdapter {
  const existing = adapters.get(participantId);
  if (existing) {
    if (existing.id !== agentId) throw new Error('Participant belongs to another adapter');
    return existing;
  }
  const agent = findAgent(agentId, useAiConfigStore.getState().agentSettings);
  if (!agent) throw new Error('Unknown agent');
  const authorize = (tool: string) => confirm(
    i18n.t('settings:cli.permission', { agent: agent.displayName, tool }), { kind: 'warning' },
  );
  const adapter = agent.acpArgs
    ? new AcpAdapter(agentId, agent.displayName, agent.acpArgs, authorize)
    : createAdapter(agentId, authorize);
  adapters.set(participantId, adapter);
  return adapter;
}

export function supportsAgentCollab(agentId: string): boolean {
  if (supportsCollab(agentId)) return true;
  const agent = findAgent(agentId, useAiConfigStore.getState().agentSettings);
  return !!agent?.acpArgs;
}

/**
 * Start (or reuse) the ephemeral MCP bridge for a participant. The bridge stays
 * alive with the participant's process so agent-to-agent dispatch works on
 * every turn, and is revoked when the participant is released.
 */
export async function ensureCollabBridge(
  participantId: string,
  agentId: string,
  handler: CollabBridge['handler'],
): Promise<{ endpoint: string; token: string } | undefined> {
  if (!supportsAgentCollab(agentId)) return undefined;
  const existing = bridges.get(participantId);
  if (existing) {
    existing.handler = handler;
    return { endpoint: existing.endpoint, token: existing.token };
  }
  const token = crypto.randomUUID();
  const requests = new Channel<string>();
  requests.onmessage = (raw) => {
    void (async () => {
      let requestId = '';
      try {
        const request = JSON.parse(raw) as { requestId: string; tool: string; arguments?: Record<string, unknown> };
        requestId = request.requestId;
        const current = bridges.get(participantId);
        if (!current) throw new Error('Collaboration bridge stopped');
        const result = await current.handler(request.tool, request.arguments ?? {});
        await invoke('collab_respond', { id: participantId, requestId, result });
      } catch (error) {
        if (!requestId) return;
        const message = error instanceof Error ? error.message : String(error);
        await invoke('collab_respond', { id: participantId, requestId, error: message }).catch(() => {});
      }
    })();
  };
  try {
    const endpoint = await invoke<string>('start_collab_bridge', { id: participantId, token, onRequest: requests });
    bridges.set(participantId, { endpoint, token, handler });
    return { endpoint, token };
  } catch {
    // Collaboration is optional: agents that cannot host an MCP bridge (or
    // non-Tauri test environments) still run normal turns.
    return undefined;
  }
}

export async function releaseParticipant(participantId: string) {
  const adapter = adapters.get(participantId);
  adapters.delete(participantId);
  if (bridges.delete(participantId)) {
    await invoke('stop_collab_bridge', { id: participantId }).catch(() => {});
  }
  await adapter?.stop();
}

export async function releaseParticipants(participantIds: string[]) {
  await Promise.all(participantIds.map((id) => releaseParticipant(id)));
}

export async function cancelAdapterTurn(participantId: string) {
  await adapters.get(participantId)?.cancel();
}

export async function cancelParticipants(participantIds: string[]) {
  await Promise.all(participantIds.map((id) => cancelAdapterTurn(id)));
}
