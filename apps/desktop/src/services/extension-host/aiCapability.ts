/**
 * Host-mediated AI capability for trusted-tier extensions.
 *
 * Single chokepoint: `ai.chat` wraps {@link runRigChat}. Provider/model/apiKey
 * come from {@link useAiConfigStore} — never exposed to extensions.
 * `permissions.ai` whitelist is enforced before any AI call.
 *
 * ponytail: `ai.agent` was previously routed through `runFeatureAgent`, which
 * supported only one feature (now removed). Other features use bespoke
 * flows not exposed to extensions. The method now refuses clearly so the SDK
 * contract stays intact while no stale caller silently no-ops.
 */

import type {
  ExtensionAiAgentParams,
  ExtensionAiCapability,
  ExtensionAiChatParams,
  ExtensionAiCreateFileParams,
  ExtensionAiEditFileParams,
  ExtensionAiPair,
  ExtensionAiStreamEvent,
  ExtensionManifest,
} from '@folyn/extension-host';
import type { CliStreamEvent } from '@folyn/cli-adapter';
import { runRigChat } from '@/services/rigChat';
import { ensureProviderConfig } from './providerSnapshot';

function assertChatPermission(manifest: ExtensionManifest): void {
  if (!manifest.permissions?.ai?.chat) {
    throw new Error(
      `extension "${manifest.id}" lacks permissions.ai.chat — call refused`,
    );
  }
}

/** Readable text for extension-facing AI failures. Tauri `invoke` rejects
 *  with the serialized Rust AppError `{category, detail}` rather than an
 *  Error, so `String(err)` would surface "[object Object]". */
export function extensionAiErrorText(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message || err.name;
  if (err && typeof err === 'object') {
    const record = err as Record<string, unknown>;
    for (const key of ['detail', 'message', 'error']) {
      const value = record[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
      if (value && typeof value === 'object') {
        const nested = (value as Record<string, unknown>).message;
        if (typeof nested === 'string' && nested.trim()) return nested.trim();
      }
    }
    // Do not send arbitrary rejected objects (possibly request metadata) to extensions.
    return 'AI request failed without error details';
  }
  return String(err);
}

function assertEditPermission(manifest: ExtensionManifest): void {
  if (!manifest.permissions?.ai?.edit) {
    throw new Error(
      `extension "${manifest.id}" lacks permissions.ai.edit — call refused`,
    );
  }
}

function assertAgentPermission(manifest: ExtensionManifest, feature: string): void {
  const allowed = manifest.permissions?.ai?.agents;
  if (!allowed || !allowed.includes(feature)) {
    throw new Error(
      `extension "${manifest.id}" not authorized for feature "${feature}" — add to permissions.ai.agents`,
    );
  }
}

/** Map host CliStreamEvent → extension-visible event (drop tool/file_change). */
function mapEvent(e: CliStreamEvent): ExtensionAiStreamEvent | null {
  switch (e.type) {
    case 'text':
    case 'thinking':
    case 'error':
    case 'done':
      return { type: e.type, content: e.content };
    default:
      return null;
  }
}

export function buildExtensionAi(manifest: ExtensionManifest): ExtensionAiCapability {
  return {
    async chat(params: ExtensionAiChatParams): Promise<void> {
      assertChatPermission(manifest);

      const [{ useAiConfigStore, resolvePairConfig }, { useAiStore }] = await Promise.all([
        import('@/store/aiConfigStore'),
        import('@/store/aiStore'),
      ]);
      // Pair resolution: explicit (provider, model) from the extension first,
      // else extensionPair (the per-caller pair picked in Extensions Settings).
      // Either way the apiKey is resolved host-side from the provider slot.
      const override: ExtensionAiPair | null =
        params.provider && params.model ? { provider: params.provider, model: params.model } : null;
      const pair = override ?? useAiConfigStore.getState().extensionPair ?? null;
      const cfg = resolvePairConfig(pair);
      if (!cfg) {
        throw new Error(
          override
            ? `pair (${params.provider}, ${params.model}) is not configured — pick one from ai.pairs()`
            : 'host AI not configured — pick a (provider, model) pair in Extensions Settings',
        );
      }

      let sharedSid: string | null = null;
      let sharedMessageId: string | null = null;
      if (params.useSharedSession) {
        sharedSid = useAiStore.getState().createSession();
        useAiStore.getState().addMessage('user', params.prompt, sharedSid);
        sharedMessageId = useAiStore.getState().addMessage('assistant', '', sharedSid) ?? null;
        if (sharedMessageId) useAiStore.getState().beginTurn(sharedSid, sharedMessageId);
        else useAiStore.getState().setSessionStreaming(sharedSid, true);
      }

      const finalize = () => {
        if (!sharedSid) return;
        if (sharedMessageId) useAiStore.getState().endTurn(sharedSid, sharedMessageId, 'done');
        else useAiStore.getState().setSessionStreaming(sharedSid, false);
      };

      try {
        await runRigChat({
          sessionId: params.sessionId,
          prompt: params.prompt,
          ...(params.persistHistory === false ? { historyMode: 'none' as const } : {}),
          provider: cfg.provider,
          model: cfg.model,
          apiKey: cfg.apiKey,
          ...(cfg.baseUrl ? { baseUrl: cfg.baseUrl } : {}),
          ...(cfg.thinkingBudget != null ? { thinkingBudget: cfg.thinkingBudget } : {}),
          adapterFamily: cfg.adapterFamily,
          ...(params.images && params.images.length > 0 ? { images: params.images } : {}),
          onEvent: (event: CliStreamEvent) => {
            const mapped = mapEvent(event);
            if (!mapped) return;
            params.onEvent(mapped);
            if (sharedSid && sharedMessageId && mapped.type === 'text' && mapped.content) {
              useAiStore.getState().appendMessageText(sharedSid, sharedMessageId, mapped.content);
            }
          },
        });
        finalize();
      } catch (err: unknown) {
        const msg = extensionAiErrorText(err);
        params.onEvent({ type: 'error', content: msg });
        finalize();
        throw err instanceof Error ? err : new Error(msg);
      }
    },

    async pairs(): Promise<ExtensionAiPair[]> {
      assertChatPermission(manifest);
      // A full-page extension popup (the database page) calls this as soon as
      // its AI panel opens. Provider config lives in ~/.folyn/providers/ and is
      // loaded only by the MAIN window, so in a secondary realm the stores this
      // enumeration reads can still be empty on the first call — which would
      // report "no models configured" while the main window works. Wait for
      // the cross-realm mirror (a no-op in the main window). Bounded and
      // non-throwing: on timeout we report what the realm actually has.
      await ensureProviderConfig();
      const [
        { useAiConfigStore },
        { allProviders, providerDisplayName },
        { default: i18n },
        { providerIconUrl },
        { findModelInCatalog },
        { useModelRegistryStore },
      ] =
        await Promise.all([
          import('@/store/aiConfigStore'),
          import('@/services/providers/catalog'),
          import('@/i18n'),
          import('@/services/providers/icon'),
          import('@/services/modelRegistry/loader'),
          import('@/store/modelRegistryStore'),
        ]);
      const state = useAiConfigStore.getState();
      // Same enumeration PairSelector uses (enabled providers × selected
      // models) — ids + display label + logo URL only, apiKeys never cross
      // the boundary.
      const t = (k: string) => i18n.t(k);
      const out: ExtensionAiPair[] = [];
      const modelsByProvider = useModelRegistryStore.getState().modelsByProvider;
      for (const entry of allProviders(state.customerProviders)) {
        const slot = state.providerSettings[entry.id];
        if (!slot || !slot.enabled) continue;
        const label = providerDisplayName(entry, t);
        const iconUrl = providerIconUrl(entry.id);
        for (const model of slot.selectedModelIds) {
          const modelInfo = findModelInCatalog(entry.id, model)
            ?? modelsByProvider[entry.id]?.find((item) => item.id === model);
          const capabilities = modelInfo?.capabilities ?? [];
          out.push({
            provider: entry.id,
            model,
            ...(label ? { label } : {}),
            ...(iconUrl ? { iconUrl } : {}),
            ...(capabilities.length > 0 ? { capabilities } : {}),
          });
        }
      }
      return out;
    },

    async agent(params: ExtensionAiAgentParams): Promise<void> {
      assertAgentPermission(manifest, params.feature);
      // ponytail: runFeatureAgent was feature-specific and is gone; other
      // features use bespoke flows not exposed to extensions. Refuse clearly so
      // a stale caller fails loudly instead of silently no-oping.
      throw new Error(
        `feature "${params.feature}" agent is not exposed via the extension host AI capability`,
      );
    },

    // ponytail: AI edit/create reuse runRigChat with a file-aware system prompt
    // and the host's vault read/write chokepoints (editorIoService). No new AI
    // invocation path; the extension never touches the filesystem directly.
    async editFile(params: ExtensionAiEditFileParams): Promise<void> {
      assertEditPermission(manifest);
      await runAiFileOp(manifest, params, { create: false });
    },

    async createFile(params: ExtensionAiCreateFileParams): Promise<void> {
      assertEditPermission(manifest);
      await runAiFileOp(manifest, params, { create: true });
    },
  };
}

/**
 * Shared body for `editFile` / `createFile`. Reads the current file (empty for
 * create), asks the host's configured provider to transform it per the
 * instruction, then writes the result back through the vault manager (the same
 * chokepoint the editor uses) so disk + watchers stay consistent. Streaming
 * text is forwarded to `onEvent`. The extension never touches the filesystem.
 */
async function runAiFileOp(
  manifest: ExtensionManifest,
  params: ExtensionAiEditFileParams | ExtensionAiCreateFileParams,
  opts: { create: boolean },
): Promise<void> {
  const [{ useAiConfigStore, resolvePairConfig }, { useVaultStore }] = await Promise.all([
    import('@/store/aiConfigStore'),
    import('@/store/vaultStore'),
  ]);
  const cfg = resolvePairConfig(useAiConfigStore.getState().extensionPair);
  if (!cfg) {
    throw new Error('host AI not configured — pick a (provider, model) pair in Extensions Settings');
  }
  const manager = useVaultStore.getState().manager;
  if (!manager) throw new Error('no vault open — cannot resolve extension AI file path');

  const prior = opts.create ? '' : await manager.readFile(params.path).catch(() => '');
  const system = opts.create
    ? 'Create the file at the given path per the instruction. Output ONLY the file contents, no prose, no fences.'
    : 'Edit the file per the instruction. Output ONLY the full new file contents, no prose, no fences.';
  const prompt = `${system}\n\nPath: ${params.path}\nInstruction: ${params.instruction}\n\n--- CURRENT CONTENT ---\n${prior}`;

  let next = '';
  try {
    await runRigChat({
      sessionId: `extension-edit-${manifest.id}-${Date.now()}`,
      prompt,
      provider: cfg.provider,
      model: cfg.model,
      apiKey: cfg.apiKey,
      ...(cfg.baseUrl ? { baseUrl: cfg.baseUrl } : {}),
      ...(cfg.thinkingBudget != null ? { thinkingBudget: cfg.thinkingBudget } : {}),
      adapterFamily: cfg.adapterFamily,
      onEvent: (event: CliStreamEvent) => {
        if (event.type === 'text' && event.content) {
          next += event.content;
          params.onEvent({ type: 'text', content: event.content });
        } else if (event.type === 'error') {
          params.onEvent({ type: 'error', content: event.content });
        }
      },
    });
    if (!next.trim()) {
      throw new Error('AI returned empty content — file not written');
    }
    // Strip a single outer fenced-code block if the whole response is one
    // fenced block. Models routinely wrap "file contents" in ```lang … ```
    // despite the no-fences instruction; writing the fences verbatim would
    // corrupt the file. This is a trust-boundary write (disk), so the
    // defensive strip stays. Non-greedy capture preserves interior newlines;
    // a response that isn't a single complete fenced block is left verbatim.
    const fenced = next.match(/^```[a-zA-Z0-9_-]*\n([\s\S]*?)```\s*$/);
    if (fenced) next = fenced[1];
    await manager.writeFile(params.path, next);
    // ponytail: open-tab refresh is best-effort via the vault watcher; if a tab
    // is open for this path, the watcher fires `checkDiskChanges`. No direct
    // editorStore mutation here to avoid coupling AI to the tab model.
    params.onEvent({ type: 'done' });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    params.onEvent({ type: 'error', content: msg });
    throw err;
  }
}
