import type { CliMessage, CliStreamEvent, MessageAttachment } from '@folyn/cli-adapter';
import i18n from '@/i18n';
import { useAiConfigStore } from '@/store/aiConfigStore';
import { useAiStore } from '@/store/aiStore';
import { useVaultStore } from '@/store/vaultStore';
import { findAgent, supportsChat } from './agentCatalog';
import { agentLaunch, listChatAgents } from './agentRuntime';
import { ensureCollabBridge, getAdapterForParticipant } from './cliSessions';
import { resolveSendOptions } from '@/components/ai/inputModes';

export interface BrowserGrant {
  browser: { endpoint: string; token: string };
  cleanup?: () => Promise<void>;
}

export interface AgentTurnOptions {
  sessionId: string;
  agentId: string;
  /** Text sent to the CLI (may include handoff context or attachment instructions). */
  prompt: string;
  /** Visible user bubble added before the turn. Omit when the caller already added one. */
  displayText?: string;
  attachments?: MessageAttachment[];
  mode?: string;
  participantId?: string;
  /** Browser grant prepared right before adapter.send (after the turn is live). */
  prepare?: () => Promise<BrowserGrant>;
  /** Nesting depth of agent-to-agent dispatch; capped to prevent loops. */
  dispatchDepth?: number;
}

export interface AgentTurnResult {
  participantId: string;
  messageId: string;
  text: string;
  error?: string;
}

function describeError(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message;
  if (err && typeof err === 'object') {
    const detail = (err as { detail?: unknown }).detail;
    if (typeof detail === 'string' && detail) return detail;
    const message = (err as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return String(err);
}

async function workingDirectory(): Promise<string> {
  let dir = useVaultStore.getState().currentVault?.basePath ?? '';
  if (dir.startsWith('~')) {
    try {
      const { homeDir, join } = await import('@tauri-apps/api/path');
      const home = (await homeDir()).replace(/[/\\]+$/, '');
      dir = await join(home, dir.slice(1));
    } catch {}
  }
  return dir;
}

/** Render prior conversation turns as text for a participant that has not
 *  seen them (handoff, fresh parallel reviewer). Keeps the newest content. */
export function buildConversationDigest(messages: CliMessage[], maxChars = 12000): string {
  const settings = useAiConfigStore.getState().agentSettings;
  const lines: string[] = [];
  for (const message of messages) {
    const content = message.content?.trim();
    if (!content) continue;
    const name = message.role === 'user'
      ? '用户'
      : (message.cliAdapter ? findAgent(message.cliAdapter, settings)?.displayName : undefined) ?? '助手';
    lines.push(`【${name}】\n${content}`);
  }
  const text = lines.join('\n\n');
  if (text.length <= maxChars) return text;
  return '…（更早内容已省略）\n' + text.slice(-maxChars);
}

/** Enable the collaboration MCP bridge for a participant and route its tool
 *  calls into visible turns of the same conversation. */
function collabHandler(sessionId: string, agentId: string, agentName: string, depth: number) {
  return async (tool: string, args: Record<string, unknown>): Promise<string> => {
    if (tool === 'list_agents') {
      const targets = listChatAgents()
        .filter(item => item.available)
        .map(item => ({ id: item.agent.id, name: item.agent.displayName, current: item.agent.id === agentId }));
      return JSON.stringify(targets);
    }
    if (tool !== 'dispatch_agent') throw new Error(`Unknown tool: ${tool}`);
    if (depth >= 2) throw new Error('Agent dispatch nesting limit reached');
    const requested = typeof args.agent === 'string' ? args.agent.trim() : '';
    const task = typeof args.prompt === 'string' ? args.prompt.trim() : '';
    if (!requested || !task) throw new Error('agent and prompt are required');
    const available = listChatAgents();
    const match = available.find(item => item.agent.id === requested)
      ?? available.find(item => item.agent.displayName.toLowerCase() === requested.toLowerCase());
    if (!match) throw new Error(`Unknown agent: ${requested}`);
    if (!match.available) throw new Error(`${match.agent.displayName} is not installed`);
    if (match.agent.id === agentId) throw new Error('Cannot dispatch to the agent that is currently responding');
    const result = await runAgentTurn({
      sessionId,
      agentId: match.agent.id,
      prompt: `另一个智能体「${agentName}」通过 Folyn 协同派发了任务。请独立完成，并返回可直接交还给调用方的结果。\n\n${task}`,
      displayText: `↳ ${agentName} → ${match.agent.displayName}：${task}`,
      mode: 'agent',
      dispatchDepth: depth + 1,
    });
    if (result.error) throw new Error(result.error);
    return result.text || '(empty reply)';
  };
}

/**
 * Run one CLI turn for an agent participant in a conversation. Assistant
 * messages are created per turn and streamed events are routed by message id,
 * so several participants can respond concurrently.
 */
export async function runAgentTurn(options: AgentTurnOptions): Promise<AgentTurnResult> {
  const { sessionId, agentId, prompt } = options;
  const initial = useAiStore.getState().getSession(sessionId);
  if (!initial) throw new Error('Conversation not found');
  const config = useAiConfigStore.getState();
  const agent = findAgent(agentId, config.agentSettings);
  if (!agent || !supportsChat(agent)) throw new Error('Agent does not support chat');
  const mode = options.mode ?? initial.mode ?? 'agent';
  const launch = agentLaunch(agentId, true, config.agentSettings, config.cliPaths);
  const executable = launch?.path ?? '';
  if (!executable) throw new Error(`${agent.displayName} executable not found`);

  let participant = options.participantId
    ? initial.participants.find(p => p.id === options.participantId)
    : undefined;
  if (options.participantId && !participant) throw new Error('Participant not found');
  if (!participant) participant = useAiStore.getState().ensureParticipant(sessionId, agentId);
  if (!participant) throw new Error('Conversation not found');
  const participantId = participant.id;

  const live = useAiStore.getState().getSession(sessionId);
  if (!live) throw new Error('Conversation not found');
  if (live.messages.some(m => m.participantId === participantId && m.turnStatus === 'streaming')) {
    throw new Error(`${agent.displayName} is already responding`);
  }

  if (options.displayText !== undefined) {
    useAiStore.getState().addMessage('user', options.displayText, sessionId, options.attachments, undefined, undefined, mode);
  }
  const messageId = useAiStore.getState().addMessage(
    'assistant', '', sessionId, undefined, undefined, undefined, mode, agentId, participantId,
  );
  if (!messageId) throw new Error('Conversation not found');
  const store = useAiStore.getState();
  store.beginTurn(sessionId, messageId);

  const depth = options.dispatchDepth ?? 0;
  let errorShown = false;
  let adapter: ReturnType<typeof getAdapterForParticipant> | undefined;
  const onEvent = (event: CliStreamEvent) => {
    const current = useAiStore.getState().getSession(sessionId);
    if (!current?.messages.some(m => m.id === messageId)) return;
    const state = useAiStore.getState();
    switch (event.type) {
      case 'text':
        if (event.content) state.appendMessageText(sessionId, messageId, event.content);
        break;
      case 'thinking':
        if (event.content) state.appendMessageThinking(sessionId, messageId, event.content);
        break;
      case 'image':
        if (event.imageData) state.appendMessageImage(sessionId, messageId, event.imageData);
        break;
      case 'tool_start':
        if (event.toolId && event.toolName) state.addMessageToolCall(sessionId, messageId, event.toolId, event.toolName, event.toolInput);
        break;
      case 'tool_end':
        if (event.toolId) state.completeMessageToolCall(sessionId, messageId, event.toolId, event.toolOutput);
        break;
      case 'file_change':
        if (event.fileChange) state.addFileChange(event.fileChange, sessionId);
        break;
      case 'session_id':
        if (event.sessionId) state.setParticipantCliSessionId(sessionId, participantId, event.sessionId);
        break;
      case 'error':
        if (event.content) {
          errorShown = true;
          state.appendMessageText(sessionId, messageId, i18n.t('ai:errors.streamError', { error: event.content }));
        }
        break;
      case 'done':
        break;
    }
  };

  let cleanup: (() => Promise<void>) | undefined;
  try {
    adapter = getAdapterForParticipant(participantId, agentId);
    adapter.onEvent(onEvent);
    const workingDir = await workingDirectory();
    await adapter.start({ cliPath: executable, workingDir, sessionId: participantId });
    let browser: BrowserGrant['browser'] | undefined;
    if (options.prepare) {
      const prepared = await options.prepare();
      browser = prepared.browser;
      cleanup = prepared.cleanup;
    }
    const current = useAiStore.getState().getSession(sessionId);
    if (!current?.messages.some(m => m.id === messageId)) {
      return { participantId, messageId, text: '', error: 'Cancelled' };
    }
    const latest = current.participants.find(p => p.id === participantId);
    const sendOptions = {
      ...resolveSendOptions(mode, { resumeSessionId: latest?.cliSessionId ?? undefined }),
      ...(browser ? { browser } : {}),
    };
    const collab = await ensureCollabBridge(
      participantId, agentId, collabHandler(sessionId, agentId, agent.displayName, depth),
    );
    if (collab) sendOptions.collab = collab;
    await adapter.send(prompt, sendOptions);
    const finalMessage = useAiStore.getState().getSession(sessionId)?.messages.find(m => m.id === messageId);
    useAiStore.getState().endTurn(sessionId, messageId, 'done');
    return { participantId, messageId, text: finalMessage?.content ?? '' };
  } catch (error) {
    const message = describeError(error);
    const current = useAiStore.getState().getSession(sessionId);
    if (current?.messages.some(m => m.id === messageId)) {
      if (!errorShown) {
        useAiStore.getState().appendMessageText(
          sessionId, messageId, i18n.t('ai:errors.streamError', { error: message }),
        );
      }
      useAiStore.getState().endTurn(sessionId, messageId, 'error');
    }
    const finalMessage = useAiStore.getState().getSession(sessionId)?.messages.find(m => m.id === messageId);
    return { participantId, messageId, text: finalMessage?.content ?? '', error: message };
  } finally {
    if (adapter) adapter.offEvent(onEvent);
    if (cleanup) await cleanup().catch(() => {});
  }
}

/** Hand the conversation to another agent with the full transcript attached. */
export async function handoffConversation(sessionId: string, targetAgentId: string): Promise<AgentTurnResult> {
  const session = useAiStore.getState().getSession(sessionId);
  if (!session) throw new Error('Conversation not found');
  const agent = findAgent(targetAgentId, useAiConfigStore.getState().agentSettings);
  if (!agent) throw new Error('Unknown agent');
  const digest = buildConversationDigest(session.messages);
  const prompt = digest
    ? `你接手了 Folyn 中的一个多智能体协作对话。以下是此前的对话记录，请在此基础上继续完成用户尚未解决的问题，不要重复已经完成的工作。\n\n${digest}\n\n请确认你已接手，并继续下一步工作。`
    : '请接手当前对话，等待用户下一步指令。';
  return runAgentTurn({
    sessionId,
    agentId: targetAgentId,
    prompt,
    displayText: `[转交给 ${agent.displayName}] 请接手以上对话并继续处理`,
  });
}

/**
 * Send one prompt to several agents in parallel. The user bubble is added
 * once; each target streams into its own assistant message. A target that has
 * no native thread yet receives the prior conversation digest as context.
 */
export async function dispatchParallel(
  sessionId: string,
  agentIds: string[],
  prompt: string,
  display?: { text: string; attachments?: MessageAttachment[] },
): Promise<AgentTurnResult[]> {
  const session = useAiStore.getState().getSession(sessionId);
  if (!session) throw new Error('Conversation not found');
  const targets = [...new Set(agentIds)];
  if (targets.length === 0) return [];
  const baseMessages = !display && session.messages.at(-1)?.role === 'user'
    ? session.messages.slice(0, -1)
    : session.messages;
  const digest = buildConversationDigest(baseMessages);
  const mode = session.mode ?? 'agent';
  if (display) {
    useAiStore.getState().addMessage('user', display.text, sessionId, display.attachments, undefined, undefined, mode);
  }
  return Promise.all(targets.map(async (agentId) => {
    const live = useAiStore.getState().getSession(sessionId);
    const agent = findAgent(agentId, useAiConfigStore.getState().agentSettings);
    if (!agent) throw new Error('Unknown agent');
    const existing = live?.participants.find(p => p.agentId === agentId);
    const needsContext = !existing?.cliSessionId && digest;
    const fullPrompt = needsContext
      ? `以下是当前 Folyn 对话已有的记录，请据此完成分配给你的任务：\n\n${digest}\n\n任务：\n${prompt}`
      : prompt;
    return runAgentTurn({ sessionId, agentId, prompt: fullPrompt, mode });
  }));
}
