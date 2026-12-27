import { useState, useRef, useEffect, useCallback, useMemo, type ReactNode } from 'react';
import { useEditorViewStateStore } from '@/store/editorViewState';
import * as editorIoService from '@/services/editorIoService';
import { useAiStore } from '@/store/aiStore';
import { useAiConfigStore, resolvePairForSession } from '@/store/aiConfigStore';
import { useNavStore } from '@/store/navStore';
import { isTauri } from '@/utils/platform';
import { useVaultStore } from '@/store/vaultStore';
import { supportsAsk, type CliMessage, type CliStreamEvent, type MessageAttachment } from '@folyn/cli-adapter';
import { pauseWatcher, resumeWatcher } from '@/utils/fileWatcher';
import { flattenFileTree } from '@/utils/treeUtils';
import { isExternalPath } from '@/utils/isExternalPath';
import { resolveAbsolutePath } from '@/services/externalFileProvider';
import { normalizeVaultPath } from './vaultPath';
import { cancelParticipants } from '@/services/cliSessions';
import { runAgentTurn, dispatchParallel } from '@/services/agentTurns';
import { ChatMessageList } from '@/components/chat';
import { clearPathExistsCache } from '@/components/chat/filePath';
import { ChatInput } from './ChatInput';
import { CollaborationBar } from './CollaborationBar';
import type { PendingAttachment } from './ChatInput';
import { SaveMessageDialog } from './SaveMessageDialog';
import { useEnabledPairs } from './PairSelector';
import { resolveSendOptions, isRigMode } from './inputModes';
import { saveBlobs, buildReadInstructions, buildRigPrompt, blobToRigImage } from '@/components/chat';
import type { SavedAttachment } from '@/components/chat';
import { runRigChat, type RigChatImage } from '@/services/rigChat';
import { Globe, Hand, Trash2 } from 'lucide-react';
import { startBrowserTurn, supportsAgentBrowser } from '@/services/agentBrowser';
import { endBrowserTurn, useBrowserTurn } from '@/store/browserTurnStore';
import { isMainWindow } from '@/services/windowSessionService';

function defaultSaveName(msg: CliMessage): string {
  const ts = msg.timestamp ? new Date(msg.timestamp) : new Date();
  const stamp = ts.toISOString().slice(0, 19).replace(/[:T]/g, '-');
  return `ai-msg-${stamp}.md`;
}
import { PairTag } from '@/components/chat/PairTag';
import { AgentCliTag } from './AgentCliTag';
import { AgentIcon } from './AgentIcon';
import { agentLaunch, openAgentTerminal, recordLaunch, useAgents } from '@/services/agentRuntime';
import { supportsChat } from '@/services/agentCatalog';
import { useTranslation } from 'react-i18next';

interface AiPanelProps {
  /** Render in a secondary window (e.g. pet-panel) instead of the main
   *  editor shell. Skips the `aiPanelVisible` gate, hides the × close
   *  button (the host window owns its own dismiss), hides the left
   *  resize handle (the host window owns its own size), and drops
   *  `border-l` + fixed `panelWidth` so the panel fills its container. */
  embedded?: boolean;
  /** When embedded, still render the × close button (used by the right dock,
   *  which doesn't own a tab-bar close affordance). */
  showClose?: boolean;
}

/** Extract a human-readable message from a Tauri invoke rejection.
 *  Backend errors serialize as `AppError { category, detail }` — `String()`
 *  on that object yields "[object Object]"; prefer `detail`, then
 *  `message`, then the raw string. */
export function errorMessage(err: unknown): string {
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

export function AiPanel({ embedded = false, showClose = false }: AiPanelProps = {}) {
  const { t } = useTranslation();
  const aiPanelVisible = useEditorViewStateStore((s) => s.aiPanelVisible);
  const toggleAiPanel = useEditorViewStateStore((s) => s.toggleAiPanel);

  const sessions = useAiStore((s) => s.sessions);
  const activeSessionId = useAiStore((s) => s.activeSessionId);
  const createSession = useAiStore((s) => s.createSession);
  const switchSession = useAiStore((s) => s.switchSession);
  const deleteSession = useAiStore((s) => s.deleteSession);
  const addMessage = useAiStore((s) => s.addMessage);
  const setSessionStreaming = useAiStore((s) => s.setSessionStreaming);

  const activeSession = sessions.find((s) => s.id === activeSessionId);
  const isStreaming = activeSession?.isStreaming ?? false;
  const messages = activeSession?.messages ?? [];
  // ponytail: only Chat (rig) mode needs a configured (provider, model) pair
  // to send — Ask/Agent modes go through the CLI adapter and don't require
  // a pair. So the input is disabled + the setup banner is shown only when
  // the active mode is rig AND no pair is configured.
  const inputMode = useAiStore((s) => s.inputMode);
  const currentMode = activeSession?.mode ?? inputMode;
  const needsPair = isRigMode(currentMode);

  // ponytail: the (provider, model) picker moved from the panel header into
  // ChatInput's mode-linked slot (visible in Chat mode only). `hasPair`
  // gates the Chat (rig) send path only — Ask/Agent go through the CLI
  // adapter and don't need a pair. The send path itself resolves the pair
  // via `resolvePairForSession` (display-only fallback to pairs[0] in
  // ChatInput).
  const { hasAny: hasPair } = useEnabledPairs();

  const needsCli = !isRigMode(currentMode);
  const { defaultId, settings } = useAgents(false, needsCli);
  const paths = useAiConfigStore(s => s.cliPaths);
  const activeParticipant = activeSession?.participants.find((p) => p.id === activeSession.activeParticipantId)
    ?? activeSession?.participants[0];
  const cliAdapter = activeParticipant?.agentId ?? defaultId;
  const launch = agentLaunch(cliAdapter, !!activeParticipant && !!messages.length, settings, paths);
  const visibleMessages = useMemo(() => {
    if (!needsCli || settings.preferences[cliAdapter]?.thinking !== false) return messages;
    return messages.map(message => message.thinking ? { ...message, thinking: undefined } : message);
  }, [messages, needsCli, settings, cliAdapter]);
  const terminal = needsCli && launch?.surface === 'terminal';
  const askBlocked = currentMode === 'ask' && (terminal || !supportsAsk(cliAdapter));
  const cliUnconfigured = !launch?.path || (!terminal && !supportsChat(launch.agent));

  const setSettingsTab = useNavStore((s) => s.setSettingsTab);
  const setCurrentPage = useNavStore((s) => s.setCurrentPage);
  // ponytail: when no pair is configured, show a setup prompt + button
  // instead of silently disabling the input. Embedded (pet panel) is a
  // separate JS realm — route through pet://menu-action: open-ai-settings
  // so the main window focuses itself + lands on Settings → models tab.
  const openSettings = useCallback(() => {
    if (embedded) {
      if (isTauri()) {
        void import('@tauri-apps/api/event')
          .then(({ emit }) =>
            emit('pet://menu-action', { action: 'open-ai-settings' }),
          )
          .catch(() => {});
      }
      return;
    }
    setSettingsTab('models');
    setCurrentPage('settings');
  }, [embedded, setSettingsTab, setCurrentPage]);

  // ponytail: same shape as `openSettings`, lands on Settings → cli tab. Used
  // by the "CLI path not configured" banner so Ask/Agent users get a one-click
  // jump to the right settings page, mirroring the rig chat pair-config banner.
  const openCliSettings = useCallback(() => {
    if (embedded) {
      if (isTauri()) {
        void import('@tauri-apps/api/event')
          .then(({ emit }) =>
            emit('pet://menu-action', { action: 'open-cli-settings' }),
          )
          .catch(() => {});
      }
      return;
    }
    setSettingsTab('cli');
    setCurrentPage('settings');
  }, [embedded, setSettingsTab, setCurrentPage]);

  const [showSessionList, setShowSessionList] = useState(false);
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [pendingSave, setPendingSave] = useState<{ content: string; defaultName: string } | null>(null);
  const [parallelTargets, setParallelTargets] = useState<string[]>([]);
  const sessionListRef = useRef<HTMLDivElement>(null);

  const fileTree = useVaultStore((s) => s.fileTree);
  const allFiles = useMemo(() => flattenFileTree(fileTree), [fileTree]);
  const activeVaultId = useVaultStore((s) => s.activeVaultId);
  const [browserEnabled, setBrowserEnabled] = useState(false);
  const browserTurn = useBrowserTurn((s) => s.turn);
  const canUseBrowser = !terminal && supportsAgentBrowser(currentMode, cliAdapter) && isTauri() && isMainWindow();
  useEffect(() => {
    setBrowserEnabled(false);
    setParallelTargets([]);
  }, [currentMode, cliAdapter, activeSessionId, activeVaultId]);
  const currentVault = useVaultStore((s) => s.currentVault);

  // ponytail: path-exists cache is keyed by raw path string, but existence
  // depends on the active vault. Clear on vault switch so stale hits don't
  // mis-render clickable paths from the prior vault's fileTree.
  useEffect(() => {
    clearPathExistsCache();
  }, [activeVaultId]);

  // Normalize an absolute / `~/` path that actually lives inside the active
  // vault's basePath to its vault-relative form. Without this, an AI-quoted
  // `/Users/.../apps/desktop/src/foo.ts` would be routed as external and
  // open a duplicate `ext:` tab next to the existing vault tab.
  const normalizePath = useCallback(
    (raw: string): string => normalizeVaultPath(raw, currentVault),
    [currentVault],
  );

  // Inline-code file paths in assistant messages: resolve existence via the
  // same routing editorIoService uses (external / wiki / vault-relative).
  // `allFiles` covers the vault-relative case without an fs read.
  const resolvePath = useCallback(async (raw: string): Promise<boolean> => {
    const normalized = normalizePath(raw);
    if (normalized !== raw) {
      // Absolute path inside the vault — check the fileTree.
      return allFiles.some((f) => f.path === normalized);
    }
    if (isExternalPath(raw)) {
      try {
        const { exists } = await import('@tauri-apps/plugin-fs');
        const abs = await resolveAbsolutePath(raw);
        return await exists(abs);
      } catch {
        return false;
      }
    }
    return allFiles.some((f) => f.path === raw);
  }, [allFiles, normalizePath]);

  const handlePathClick = useCallback(
    (path: string, line?: number, col?: number) => {
      const normalized = normalizePath(path);
      const name = normalized.includes('/')
        ? normalized.slice(normalized.lastIndexOf('/') + 1)
        : normalized;
      void editorIoService.openFile(normalized, name).then(() => {
        if (line) {
          useEditorViewStateStore.getState().setCursorPosition(line, col ?? 1);
        }
      });
    },
    [normalizePath],
  );

  const handleSaveMessage = useCallback((msg: CliMessage) => {
    if (!msg.content) return;
    setPendingSave({ content: msg.content, defaultName: defaultSaveName(msg) });
  }, []);

  const handleEnterMultiSelect = useCallback(() => {
    setMultiSelectMode(true);
  }, []);

  const handleExitMultiSelect = useCallback(() => {
    setMultiSelectMode(false);
    setSelectedIds(new Set());
  }, []);

  const handleToggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const buildBatchContent = useCallback((): { content: string; defaultName: string } | null => {
    if (selectedIds.size === 0) return null;
    const picked = messages.filter((m) => selectedIds.has(m.id) && m.content);
    if (picked.length === 0) return null;
    const labeled = picked.map((m) => {
      const role = m.role === 'user' ? 'User' : 'Assistant';
      return `## ${role}\n\n${m.content}`;
    });
    const content = labeled.join('\n\n---\n\n');
    const ts = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    return { content, defaultName: `ai-msgs-batch-${ts}.md` };
  }, [messages, selectedIds]);

  const handleBatchSave = useCallback(() => {
    const ctx = buildBatchContent();
    if (ctx) {
      setPendingSave(ctx);
      setMultiSelectMode(false);
      setSelectedIds(new Set());
    }
  }, [buildBatchContent]);

  const handleBatchCopy = useCallback(async () => {
    const ctx = buildBatchContent();
    if (!ctx) return;
    try {
      const { writeText } = await import('@tauri-apps/plugin-clipboard-manager');
      await writeText(ctx.content);
      setMultiSelectMode(false);
      setSelectedIds(new Set());
    } catch (err) {
      console.warn('[ai] batch copy failed:', err);
    }
  }, [buildBatchContent]);

  const handleSaveMessageConfirm = useCallback(async (path: string) => {
    const ctx = pendingSave;
    if (!ctx) return;
    const store = useVaultStore.getState();
    if (!store.currentVault) {
      console.warn('[ai] save message: no active vault');
      setPendingSave(null);
      return;
    }
    try {
      const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
      if (dir) {
        try {
          await store.createDir(dir);
        } catch {
          // dir may already exist
        }
      }
      await store.writeFile(path, ctx.content);
      await store.refreshFileTree();
    } catch (err) {
      console.warn('[ai] save message to vault failed:', err);
    } finally {
      setPendingSave(null);
    }
  }, [pendingSave]);

  const handleSaveMessageExternal = useCallback(async (absolutePath: string) => {
    const ctx = pendingSave;
    if (!ctx) return;
    try {
      const { writeTextFile } = await import('@tauri-apps/plugin-fs');
      await writeTextFile(absolutePath, ctx.content);
    } catch (err) {
      console.warn('[ai] save message to external path failed:', err);
    } finally {
      setPendingSave(null);
    }
  }, [pendingSave]);

  // ponytail: renderPairTag closes over customerProviders (stable ref from
  // zustand) so the resolver doesn't need to be a useCallback; it's only
  // called inside DefaultMessageRow.
  // For Chat (rig) mode → provider/model PairTag.
  // For Ask/Agent (CLI adapter) mode → AgentCliTag with the mode label —
  // those messages come from the CLI adapter, not the rig LLM pair, so
  // showing provider/model would be misleading.
  const customerProviders = useAiConfigStore((s) => s.customerProviders);
  const renderPairTag = (msg: CliMessage): ReactNode | null => {
    // ponytail: read the mode off the message (persisted at send time) so the
    // Agent/Ask/Chat tag survives app restart. Fall back to 'chat' for legacy
    // messages persisted before the mode field existed.
    const modeId = msg.mode ?? 'chat';
    if (!isRigMode(modeId)) {
      return <AgentCliTag modeId={modeId} adapterId={msg.cliAdapter} />;
    }
    if (!msg.provider || !msg.model) return null;
    return <PairTag provider={msg.provider} model={msg.model} customerProviders={customerProviders} />;
  };

  // Drag resize
  const [panelWidth, setPanelWidth] = useState(380);
  const isDragging = useRef(false);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isDragging.current) return;
      const newWidth = window.innerWidth - e.clientX;
      setPanelWidth(Math.max(280, Math.min(700, newWidth)));
    };
    const handleMouseUp = () => {
      if (isDragging.current) {
        isDragging.current = false;
        document.body.style.cursor = '';
        document.documentElement.classList.remove('is-resizing');
      }
    };
    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);

  const handleResizeStart = useCallback(() => {
    isDragging.current = true;
    document.body.style.cursor = 'col-resize';
    document.documentElement.classList.add('is-resizing');
  }, []);

  // Close session list on click outside
  useEffect(() => {
    if (!showSessionList) return;
    const handleClick = (e: MouseEvent) => {
      if (sessionListRef.current && !sessionListRef.current.contains(e.target as Node)) {
        setShowSessionList(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [showSessionList]);

  if (!embedded && !aiPanelVisible) return null;

  const handleSend = async (userText: string, currentAttachments: PendingAttachment[]) => {
    if ((!userText && currentAttachments.length === 0) || isStreaming) return;
    const useBrowser = browserEnabled && canUseBrowser;
    setBrowserEnabled(false);

    let sessionId = activeSessionId;
    if (!sessionId) {
      sessionId = createSession();
    }

    // Show user message immediately with preview attachments
    const previewAttachments: MessageAttachment[] = currentAttachments.map((att) => ({
      name: att.name,
      path: att.path || '',
      type: att.type,
      previewUrl: att.previewUrl,
    }));
    const store = useAiStore.getState();
    const targetSession = store.getSession(sessionId);
    if (!targetSession || targetSession.isStreaming) return;
    const sendMode = targetSession.mode ?? store.inputMode;
    const isRig = isRigMode(sendMode);
    const config = useAiConfigStore.getState();
    const participant = targetSession.participants.find((p) => p.id === targetSession.activeParticipantId)
      ?? targetSession.participants[0];
    const agentId = participant?.agentId ?? config.cliAdapter;
    const target = agentLaunch(agentId, !!participant && !!targetSession.messages.length, config.agentSettings, config.cliPaths);
    const path = target?.path ?? '';
    const parallel = !isRig && parallelTargets.length > 0 ? [...parallelTargets] : [];
    if (!isRig && parallel.length === 0) {
      if (!target || !path || target.surface !== 'chat' || !supportsChat(target.agent)) return;
      if (sendMode === 'ask' && !supportsAsk(agentId)) return;
      if (useBrowser && !supportsAgentBrowser(sendMode, agentId)) return;
    }
    if (!targetSession.mode) store.setSessionMode(sessionId, sendMode);
    const resolved = isRig ? resolvePairForSession(sessionId) : null;
    if (isRig && !resolved) {
      const id = addMessage('assistant', t('ai:errors.streamError', { error: 'No provider configured' }), sessionId, undefined, undefined, undefined, sendMode);
      if (id) useAiStore.getState().endTurn(sessionId, id, 'error');
      setSessionStreaming(sessionId, false);
      return;
    }
    const sendProvider = resolved?.provider;
    const sendModel = resolved?.model;
    const sid = sessionId;
    addMessage('user', userText || t('ai:panel.attachmentPlaceholder'), sid, previewAttachments.length > 0 ? previewAttachments : undefined, undefined, undefined, sendMode);

    let rigMessageId: string | undefined;
    if (isRig) {
      rigMessageId = addMessage('assistant', '', sid, undefined, sendProvider, sendModel, sendMode);
      if (!rigMessageId) return;
      useAiStore.getState().beginTurn(sid, rigMessageId);
    } else {
      setSessionStreaming(sid, true);
    }
    const isCurrent = () => {
      const session = useAiStore.getState().getSession(sid);
      if (!session) return false;
      if (rigMessageId) {
        return session.messages.some((m) => m.id === rigMessageId && m.turnStatus === 'streaming');
      }
      return session.isStreaming;
    };
    const vault = useVaultStore.getState().currentVault;

    let workingDir = vault?.basePath ?? '';
    if (workingDir.startsWith('~')) {
      try {
        const { homeDir, join } = await import('@tauri-apps/api/path');
        const home = (await homeDir()).replace(/[/\\]+$/, '');
        // ponytail: join() is separator-aware — string concat produced mixed
        // separators on Windows failing the fs scope glob.
        workingDir = await join(home, workingDir.slice(1));
      } catch {}
    }

    // Save blob attachments to temp directory (path-only attachments pass
    // through unchanged; blob attachments are written to disk).
    let saved: SavedAttachment[] = [];
    let attachSaveError = '';
    if (currentAttachments.length > 0) {
      try {
        saved = await saveBlobs(currentAttachments, workingDir, {
          subdir: '.folyn-tmp',
        });
      } catch (err) {
        attachSaveError = errorMessage(err);
        console.error('[AiPanel] Failed to save attachments:', err);
      }
    }

    if (!isCurrent()) return;
    if (saved.length > 0) {
      useAiStore.getState().setUserMessageAttachments(
        sessionId,
        saved.map((s, i) => ({
          name: s.name,
          path: s.path,
          type: s.type,
          previewUrl: currentAttachments[i]?.previewUrl,
        })),
      );
    }

    let prompt = isRig
      ? buildRigPrompt(userText, saved, t('ai:panel.attachmentPlaceholder'))
      : buildReadInstructions(saved, userText);

    // Extract @file references from prompt
    const mentionedFiles: string[] = [];
    const mentionRegex = /@([\w\-./一-鿿]+)/g;
    let match: RegExpExecArray | null;
    while ((match = mentionRegex.exec(prompt)) !== null) {
      const mentioned = match[1];
      if (allFiles.some((f) => f.path === mentioned)) {
        mentionedFiles.push(mentioned);
      }
    }
    if (mentionedFiles.length > 0) {
      const fileInstruction = `请先使用 Read 工具读取以下文件:\n${mentionedFiles.join('\n')}`;
      prompt = `${fileInstruction}\n\n用户消息: ${prompt}`;
    }

    if (attachSaveError) {
      const text = t('ai:errors.attachmentSaveFailed', { error: attachSaveError });
      if (rigMessageId) {
        if (isCurrent()) {
          useAiStore.getState().appendMessageText(sid, rigMessageId, text);
          useAiStore.getState().endTurn(sid, rigMessageId, 'error');
        }
      } else if (isCurrent()) {
        const id = useAiStore.getState().addMessage('assistant', text, sid, undefined, undefined, undefined, sendMode, agentId);
        if (id) useAiStore.getState().endTurn(sid, id, 'error');
        setSessionStreaming(sid, false);
      }
      return;
    }

    let paused = false;
    let rigFailed = false;
    const onRigEvent = (event: CliStreamEvent) => {
      if (!isCurrent() || !rigMessageId) return;
      const state = useAiStore.getState();
      switch (event.type) {
        case 'text':
          if (event.content) state.appendMessageText(sid, rigMessageId, event.content);
          break;
        case 'thinking':
          if (event.content) state.appendMessageThinking(sid, rigMessageId, event.content);
          break;
        case 'image':
          if (event.imageData) state.appendMessageImage(sid, rigMessageId, event.imageData);
          break;
        case 'tool_start':
          if (event.toolId && event.toolName) state.addMessageToolCall(sid, rigMessageId, event.toolId, event.toolName, event.toolInput);
          break;
        case 'tool_end':
          if (event.toolId) state.completeMessageToolCall(sid, rigMessageId, event.toolId, event.toolOutput);
          break;
        case 'file_change':
          if (event.fileChange) state.addFileChange(event.fileChange, sid);
          break;
        case 'error':
          if (event.content) {
            rigFailed = true;
            state.appendMessageText(sid, rigMessageId, t('ai:errors.streamError', { error: event.content }));
          }
          break;
        case 'done':
          break;
        default:
          break;
      }
    };

    try {
      if (resolved) {
        const images: RigChatImage[] = [];
        for (const att of currentAttachments) {
          if (att.type === 'image' && att.blob) {
            try {
              images.push(await blobToRigImage(att.blob));
            } catch (err) {
              console.warn('[AiPanel] failed to convert image attachment:', err);
            }
          }
        }
        if (!isCurrent()) return;
        await runRigChat({
          sessionId: sid,
          prompt,
          provider: resolved.provider,
          model: resolved.model,
          apiKey: resolved.apiKey,
          baseUrl: resolved.baseUrl,
          // T07: forward reasoning budget. rig applies it via per-provider
          // additional_params; non-reasoning models silently ignore.
          thinkingBudget: resolved.thinkingBudget,
          adapterFamily: resolved.adapterFamily,
          onEvent: onRigEvent,
          ...(images.length > 0 ? { images } : {}),
        });
      } else {
        await editorIoService.flushAutoSaves();
        if (!isCurrent()) return;
        pauseWatcher();
        paused = true;
        if (parallel.length > 0) {
          await dispatchParallel(sid, parallel, prompt);
        } else {
          if (!targetSession.messages.length) recordLaunch(agentId);
          const ensured = useAiStore.getState().ensureParticipant(sid, agentId);
          if (!ensured) return;
          const instruction = 'For this turn use the folyn MCP browser tool to open and interact with the requested page in Folyn. If unavailable or taken over, stop browser work. Never substitute another browser.';
          await runAgentTurn({
            sessionId: sid,
            agentId,
            participantId: ensured.id,
            prompt: useBrowser ? `${instruction}\n\n${prompt}` : prompt,
            mode: sendMode,
            prepare: useBrowser ? async () => {
              const turn = await startBrowserTurn(sid, activeVaultId);
              return { browser: turn.browser, cleanup: turn.stop };
            } : undefined,
          });
        }
      }
    } catch (err) {
      rigFailed = true;
      const current = useAiStore.getState().getSession(sid);
      if (!current) return;
      if (rigMessageId) {
        if (isCurrent()) {
          useAiStore.getState().appendMessageText(sid, rigMessageId, t('ai:errors.streamError', { error: errorMessage(err) }));
        }
      } else {
        const id = useAiStore.getState().addMessage('assistant', t('ai:errors.streamError', { error: errorMessage(err) }), sid, undefined, undefined, undefined, sendMode, agentId);
        if (id) useAiStore.getState().endTurn(sid, id, 'error');
      }
    } finally {
      if (rigMessageId) {
        if (isCurrent()) useAiStore.getState().endTurn(sid, rigMessageId, rigFailed ? 'error' : 'done');
      } else {
        const current = useAiStore.getState().getSession(sid);
        if (current && current.activeTurns.length === 0) useAiStore.getState().setSessionStreaming(sid, false);
      }
      if (paused) {
        try {
          if (vault && useVaultStore.getState().currentVault === vault) {
            await Promise.all([
              useVaultStore.getState().refreshFileTree(),
              editorIoService.checkDiskChanges(),
            ]);
          }
        } catch (error) {
          console.warn('[AiPanel] Failed to refresh files after CLI turn', error);
        } finally {
          resumeWatcher();
        }
      }
    }
  };

  const handleStop = async () => {
    if (!activeSessionId) return;
    if (browserTurn?.sessionId === activeSessionId) void endBrowserTurn(browserTurn.label);
    const session = useAiStore.getState().getSession(activeSessionId);
    await cancelParticipants((session?.participants ?? []).map((p) => p.id));
    const after = useAiStore.getState().getSession(activeSessionId);
    if (after?.isStreaming) {
      for (const turnId of [...after.activeTurns]) {
        useAiStore.getState().endTurn(activeSessionId, turnId, 'done');
      }
    }
  };

  const handleNewSession = () => {
    createSession();
    setShowSessionList(false);
  };

  const handleDeleteSession = async () => {
    if (!activeSessionId) return;
    const { confirm } = await import('@tauri-apps/plugin-dialog');
    const yes = await confirm(t('ai:panel.deleteConfirm'), { title: t('ai:panel.deleteConfirmTitle'), kind: 'warning' });
    if (yes && !useAiStore.getState().getSession(activeSessionId)?.isStreaming) {
      deleteSession(activeSessionId);
      if (sessions.length <= 1) {
        createSession();
      }
    }
  };

  const handleSwitchSession = (id: string) => {
    switchSession(id);
    setShowSessionList(false);
  };

  return (
    <div
      className={`h-full bg-panel flex flex-col overflow-hidden relative${embedded ? ' w-full' : ' shrink-0 border-l border-brd'}`}
      style={embedded ? undefined : { width: `${panelWidth}px` }}
    >
      {!embedded && (
        <div className="absolute left-0 top-0 bottom-0 w-0.5 cursor-col-resize z-10 bg-transparent transition-[background] duration-[140ms] hover:bg-acc hover:opacity-30" onMouseDown={handleResizeStart} />
      )}
      {/* h-[34px] matches the editor TabBar so both top bars align visually. */}
      <div className="flex items-center justify-between h-[34px] pl-3 pr-2 border-b border-brd shrink-0">
        <div className="relative min-w-0 flex-1" ref={sessionListRef}>
          <button
            className="flex items-center gap-1.5 cursor-pointer bg-transparent border-none py-1 px-1.5 rounded-md max-w-full min-w-0 transition-colors hover:bg-hov"
            onClick={() => setShowSessionList(!showSessionList)}
          >
            <span className="text-[13px] font-semibold text-t1 truncate"><span className="text-acc">✦</span> {activeSession?.title || t('ai:panel.title')}</span>
            <svg className={`shrink-0 text-t3 transition-transform duration-150 ${showSessionList ? 'rotate-180' : ''}`} width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>
          {showSessionList && sessions.length > 0 && (
            <div className="absolute top-full left-0 mt-1 min-w-[200px] max-w-[280px] max-h-[300px] overflow-y-auto bg-panel border border-brd rounded-lg shadow-[0_8px_24px_rgba(0,0,0,.14)] z-[100] p-1">
              {sessions.map((s) => (
                <button
                  key={s.id}
                  className={`flex items-center justify-between gap-2 w-full py-1.5 px-2 rounded-md cursor-pointer bg-transparent border-none text-left text-[12px] transition-colors hover:bg-hov ${s.id === activeSessionId ? 'bg-accdim text-acc' : 'text-t2'}`}
                  onClick={() => handleSwitchSession(s.id)}
                >
                  <span className="truncate min-w-0 flex-1 flex items-center gap-1.5">
                    {s.isStreaming && <span className="ai-session-streaming" />}
                    {(s.participants.find((p) => p.id === s.activeParticipantId) ?? s.participants[0])?.agentId && (
                      <AgentIcon
                        id={(s.participants.find((p) => p.id === s.activeParticipantId) ?? s.participants[0]).agentId}
                        size={14}
                      />
                    )}
                    {s.title}
                  </span>
                  <span className="shrink-0 text-[10px] text-t3">{s.messages.filter((m) => m.role === 'user').length} {t('ai:panel.messageCountSuffix')}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="flex gap-0.5 shrink-0">
          <button className="w-[26px] h-[26px] flex items-center justify-center rounded-md text-t3 cursor-pointer transition-all duration-[120ms] hover:bg-hov hover:text-t1" onClick={handleNewSession} title={t('ai:panel.newSession')}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </button>
          <button className="w-[26px] h-[26px] flex items-center justify-center rounded-md text-t3 cursor-pointer transition-all duration-[120ms] hover:bg-hov hover:text-red" disabled={isStreaming} onClick={handleDeleteSession} title={t('ai:panel.deleteSession')}>
            <Trash2 className="w-[14px] h-[14px]" />
          </button>
          {(!embedded || showClose) && (
            <button className="w-[26px] h-[26px] flex items-center justify-center rounded-md text-t3 cursor-pointer transition-all duration-[120ms] hover:bg-hov hover:text-t1" onClick={toggleAiPanel} title={t('ai:panel.close')}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          )}
        </div>
      </div>

      <ChatMessageList
        messages={visibleMessages}
        streaming={isStreaming}
        streamingIndicator="dots"
        renderPairTag={renderPairTag}
        showSaveImageButton
        showCopy
        onSaveToFile={handleSaveMessage}
        multiSelectMode={multiSelectMode}
        onEnterMultiSelect={handleEnterMultiSelect}
        onExitMultiSelect={handleExitMultiSelect}
        selectedIds={selectedIds}
        onToggleSelect={handleToggleSelect}
        onBatchCopy={handleBatchCopy}
        onBatchSave={handleBatchSave}
        onPathClick={handlePathClick}
        resolvePath={resolvePath}
        className="p-3 gap-3"
      />

      {needsPair && !hasPair && (
        <div className="shrink-0 flex items-center gap-2 px-3 py-2 border-t border-brd2 bg-surf2/40 text-[12px] text-t3">
          <span className="flex-1 min-w-0 truncate">{t('ai:pairSelector.empty')}</span>
          <button
            type="button"
            className="text-acc text-[12px] hover:underline whitespace-nowrap cursor-pointer bg-transparent border-none"
            onClick={openSettings}
          >
            {t('ai:pairSelector.openSettings')}
          </button>
        </div>
      )}

      {needsCli && (cliUnconfigured || askBlocked) && (
        <div className="shrink-0 flex items-center gap-2 px-3 py-2 border-t border-brd2 bg-surf2/40 text-[12px] text-t3">
          <span className="flex-1 min-w-0 truncate">{askBlocked ? t('settings:cli.askUnavailable') : t('ai:cliPath.bannerText')}</span>
          <button
            type="button"
            className="text-acc text-[12px] hover:underline whitespace-nowrap cursor-pointer bg-transparent border-none"
            onClick={openCliSettings}
          >
            {t('ai:cliPath.openSettings')}
          </button>
        </div>
      )}

      {canUseBrowser && !isStreaming && (
        <label className="mx-3 flex items-center gap-2 py-1 text-xs text-t2 cursor-pointer">
          <input type="checkbox" checked={browserEnabled} disabled={cliUnconfigured || !!browserTurn}
            onChange={(event) => setBrowserEnabled(event.target.checked)} className="accent-acc" />
          <Globe size={13} aria-hidden="true" />
          {t('browser:allowTurn')}
        </label>
      )}
      {browserTurn && browserTurn.sessionId === activeSessionId && (
        <div className="mx-3 flex items-center justify-between gap-2 py-1 text-xs text-acc">
          <span className="flex items-center gap-1.5"><Globe size={13} />{t('browser:turnActive')}</span>
          <button type="button" disabled={browserTurn.stopping} onClick={() => void endBrowserTurn(browserTurn.label)}
            className="flex items-center gap-1 px-2 py-1 rounded-md border border-brd bg-panel text-t1 hover:bg-hov">
            <Hand size={13} />{t('browser:takeOver')}
          </button>
        </div>
      )}

      {needsCli && activeSession && !terminal && (
        <CollaborationBar
          sessionId={activeSession.id}
          session={activeSession}
          activeAgentId={cliAdapter}
          parallelTargets={parallelTargets}
          onToggleParallel={(agentId) => setParallelTargets((prev) =>
            prev.includes(agentId) ? prev.filter((id) => id !== agentId) : [...prev, agentId])}
          disabled={isStreaming || cliUnconfigured || askBlocked}
        />
      )}

      <ChatInput
        launchSlot={terminal && launch?.path && !askBlocked && (
          <button type="button" className="btn btn-p flex-1 min-w-0" onClick={() => openAgentTerminal(launch.agent, launch.path)}>
            <span className="truncate">{t('settings:cli.openTerminal', { agent: launch.agent.displayName })}</span>
          </button>
        )}
        onSend={handleSend}
        onStop={handleStop}
        isStreaming={isStreaming}
        disabled={(needsPair && !hasPair) || (needsCli && (cliUnconfigured || terminal || askBlocked))}
        placeholderOverride={needsCli && parallelTargets.length > 0
          ? t('ai:collab.parallelActive', { count: parallelTargets.length })
          : undefined}
      />

      {pendingSave && (
        <SaveMessageDialog
          fileTree={fileTree}
          defaultFilename={pendingSave.defaultName}
          onCancel={() => setPendingSave(null)}
          onConfirmVault={handleSaveMessageConfirm}
          onConfirmExternal={handleSaveMessageExternal}
        />
      )}
    </div>
  );
}
