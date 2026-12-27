import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRightLeft, Check, Layers, Plus } from 'lucide-react';
import { useAiStore, type AiSession } from '@/store/aiStore';
import { useAiConfigStore } from '@/store/aiConfigStore';
import { findAgent } from '@/services/agentCatalog';
import { listChatAgents } from '@/services/agentRuntime';
import { handoffConversation } from '@/services/agentTurns';
import { AgentIcon } from './AgentIcon';

export interface CollaborationBarProps {
  sessionId: string;
  session: AiSession;
  activeAgentId: string;
  parallelTargets: string[];
  onToggleParallel: (agentId: string) => void;
  disabled?: boolean;
}

type Menu = 'add' | 'handoff' | 'parallel' | null;

const iconButton = 'w-6 h-6 flex items-center justify-center rounded-md text-t3 cursor-pointer border-none bg-transparent transition-colors hover:bg-hov hover:text-t1 disabled:opacity-40 disabled:cursor-not-allowed';
const menuPanel = 'absolute bottom-full right-0 mb-1 min-w-[170px] max-h-[240px] overflow-y-auto bg-panel border border-brd rounded-lg shadow-[0_8px_24px_rgba(0,0,0,.14)] z-[100] p-1';
const menuRow = 'flex items-center gap-1.5 w-full text-left py-1.5 px-2 rounded-md border-none bg-transparent text-[12px] text-t2 hover:bg-hov hover:text-t1 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer';

export function CollaborationBar({
  sessionId,
  session,
  activeAgentId,
  parallelTargets,
  onToggleParallel,
  disabled = false,
}: CollaborationBarProps) {
  const { t } = useTranslation();
  const [menu, setMenu] = useState<Menu>(null);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const agentSettings = useAiConfigStore((s) => s.agentSettings);
  const chatAgents = listChatAgents();
  const participants = session.participants;
  const responding = new Set(
    session.messages.filter((m) => m.turnStatus === 'streaming').map((m) => m.participantId),
  );

  useEffect(() => {
    if (!menu) return;
    const close = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setMenu(null);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menu]);

  const selectAgent = (agentId: string) => {
    useAiStore.getState().ensureParticipant(sessionId, agentId);
    setMenu(null);
  };

  const handoff = async (agentId: string) => {
    setMenu(null);
    setBusy(true);
    try {
      await handoffConversation(sessionId, agentId);
    } catch (error) {
      const state = useAiStore.getState();
      const current = state.getSession(sessionId);
      if (current) {
        const message = error instanceof Error ? error.message : String(error);
        const id = state.addMessage(
          'assistant', t('ai:errors.streamError', { error: message }), sessionId,
          undefined, undefined, undefined, current.mode,
        );
        if (id) state.endTurn(sessionId, id, 'error');
      }
    } finally {
      setBusy(false);
    }
  };

  const locked = disabled || busy;
  const addedIds = new Set(participants.map((p) => p.agentId));
  const addable = chatAgents.filter((item) => !addedIds.has(item.agent.id));
  const handoffTargets = chatAgents.filter((item) => item.agent.id !== activeAgentId);

  return (
    <div
      ref={rootRef}
      className="relative shrink-0 flex items-center gap-1 px-3 py-1.5 border-t border-brd2 bg-surf2/30 text-[11px]"
    >
      <div className="flex items-center gap-1 min-w-0 flex-1 overflow-x-auto">
        {participants.map((participant) => {
          const agent = findAgent(participant.agentId, agentSettings);
          const active = participant.agentId === activeAgentId;
          const streaming = responding.has(participant.id);
          return (
            <button
              key={participant.id}
              type="button"
              onClick={() => useAiStore.getState().selectParticipant(sessionId, participant.id)}
              className={`inline-flex items-center gap-1 pl-1.5 pr-2 py-0.5 rounded-full border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                active ? 'border-acc text-acc bg-accdim' : 'border-brd text-t2 bg-panel hover:bg-hov hover:text-t1'
              }`}
              title={agent?.displayName ?? participant.agentId}
            >
              {streaming ? <span className="ai-session-streaming" /> : <AgentIcon id={participant.agentId} size={12} />}
              <span>{agent?.displayName ?? participant.agentId}</span>
            </button>
          );
        })}
        {participants.length === 0 && (
          <span className="text-t3 truncate">{t('ai:collab.noParticipants')}</span>
        )}
      </div>

      <div className="relative shrink-0">
        <button
          type="button"
          className={iconButton}
          disabled={locked}
          onClick={() => setMenu(menu === 'add' ? null : 'add')}
          title={t('ai:collab.addAgent')}
          aria-label={t('ai:collab.addAgent')}
        >
          <Plus size={13} />
        </button>
        {menu === 'add' && (
          <div className={menuPanel}>
            {addable.map(({ agent, available }) => (
              <button
                key={agent.id}
                type="button"
                disabled={!available}
                onClick={() => selectAgent(agent.id)}
                className={menuRow}
              >
                <AgentIcon id={agent.id} size={14} />
                <span className="truncate">{agent.displayName}</span>
              </button>
            ))}
            {addable.length === 0 && (
              <div className="px-2 py-1.5 text-t3">{t('ai:collab.allAdded')}</div>
            )}
          </div>
        )}
      </div>

      <div className="relative shrink-0">
        <button
          type="button"
          className={iconButton}
          disabled={locked}
          onClick={() => setMenu(menu === 'handoff' ? null : 'handoff')}
          title={t('ai:collab.handoffTitle')}
          aria-label={t('ai:collab.handoff')}
        >
          <ArrowRightLeft size={13} />
        </button>
        {menu === 'handoff' && (
          <div className={menuPanel}>
            {handoffTargets.map(({ agent, available }) => (
              <button
                key={agent.id}
                type="button"
                disabled={!available}
                onClick={() => void handoff(agent.id)}
                className={menuRow}
              >
                <AgentIcon id={agent.id} size={14} />
                <span className="truncate">{agent.displayName}</span>
              </button>
            ))}
            {handoffTargets.length === 0 && (
              <div className="px-2 py-1.5 text-t3">{t('ai:collab.noTargets')}</div>
            )}
          </div>
        )}
      </div>

      <div className="relative shrink-0">
        <button
          type="button"
          className={`${iconButton} ${parallelTargets.length > 0 ? 'bg-accdim text-acc' : ''}`}
          disabled={locked}
          onClick={() => setMenu(menu === 'parallel' ? null : 'parallel')}
          title={parallelTargets.length > 0
            ? t('ai:collab.parallelActive', { count: parallelTargets.length })
            : t('ai:collab.parallelTitle')}
          aria-label={t('ai:collab.parallel')}
          aria-pressed={parallelTargets.length > 0}
        >
          <Layers size={13} />
        </button>
        {menu === 'parallel' && (
          <div className={menuPanel}>
            {chatAgents.map(({ agent, available }) => {
              const checked = parallelTargets.includes(agent.id);
              return (
                <button
                  key={agent.id}
                  type="button"
                  disabled={!available}
                  onClick={() => onToggleParallel(agent.id)}
                  className={`${menuRow} ${checked ? 'text-acc' : ''}`}
                  aria-pressed={checked}
                >
                  <span className="w-3.5 h-3.5 inline-flex items-center justify-center shrink-0">
                    {checked && <Check size={13} />}
                  </span>
                  <AgentIcon id={agent.id} size={14} />
                  <span className="truncate">{agent.displayName}</span>
                </button>
              );
            })}
            {parallelTargets.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  for (const id of [...parallelTargets]) onToggleParallel(id);
                  setMenu(null);
                }}
                className="w-full text-left py-1.5 px-2 mt-0.5 rounded-md border-none bg-transparent text-[11px] text-t3 hover:bg-hov hover:text-t1 cursor-pointer border-t border-brd2"
              >
                {t('ai:collab.parallelClear')}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
