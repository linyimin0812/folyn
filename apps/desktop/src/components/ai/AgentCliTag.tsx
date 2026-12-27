import { findAgent } from '@/services/agentCatalog';
import { useAiConfigStore } from '@/store/aiConfigStore';
import { getInputModeDef } from './inputModes';
import { AgentIcon } from './AgentIcon';

export function AgentCliTag({ modeId, adapterId }: { modeId: string; adapterId?: string }) {
  const settings = useAiConfigStore(s => s.agentSettings);
  const agent = adapterId ? findAgent(adapterId, settings) : undefined;
  const modeDef = getInputModeDef(modeId);
  const modeLabel = modeDef?.label ?? modeId;

  return (
    <>
      {agent && <AgentIcon id={agent.id} size={13} />}
      <span className="font-semibold text-t2">{agent?.displayName ?? 'Agent CLI'}</span>
      <span className="text-t3">|</span>
      <span className="text-t3">{modeLabel}</span>
    </>
  );
}
