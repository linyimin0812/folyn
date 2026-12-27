import { describe, it, expect, vi, beforeEach } from 'vitest';
import { listen, emit, __internals as eventInternals } from '@tauri-apps/api/event';

vi.mock('@/store/aiConfigStore', () => ({
  useAiConfigStore: {
    getState: () => ({ providerSettings: {} }),
    setState: vi.fn(),
  },
}));
vi.mock('@/store/modelRegistryStore', () => ({
  useModelRegistryStore: {
    getState: () => ({}),
    setState: vi.fn(),
  },
}));

import { useAiConfigStore } from '@/store/aiConfigStore';
import { useModelRegistryStore } from '@/store/modelRegistryStore';
import {
  installProviderMirror,
  requestProviderSnapshot,
  ensureProviderConfig,
  __resetProviderSnapshotForTesting,
} from './providerSnapshot';

const aiSetState = useAiConfigStore.setState as unknown as ReturnType<typeof vi.fn>;
const modelSetState = useModelRegistryStore.setState as unknown as ReturnType<typeof vi.fn>;

/** Push a snapshot the way the main window's `pet://providers-updated`
 *  broadcast does (the event mock hands the raw payload to listeners). */
function pushSnapshot(payload: Record<string, unknown>) {
  eventInternals.emitTo('pet://providers-updated', { payload });
}

beforeEach(() => {
  __resetProviderSnapshotForTesting();
  aiSetState.mockClear();
  modelSetState.mockClear();
});

describe('providerSnapshot', () => {
  it('registers the provider listener once per realm', async () => {
    await installProviderMirror();
    await installProviderMirror();
    const registrations = listen.mock.calls.filter(
      (c: unknown[]) => c[0] === 'pet://providers-updated',
    );
    expect(registrations).toHaveLength(1);
  });

  it('mirrors the whole snapshot into this realm’s stores', async () => {
    await installProviderMirror();
    const providerSettings = {
      openai: {
        id: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-test',
        selectedModelIds: ['gpt-4o'],
        enabled: true,
        extra: {},
      },
    };
    const modelsByProvider = { openai: [{ id: 'gpt-4o' }] };
    pushSnapshot({
      providerSettings,
      customerProviders: {},
      modelsByProvider,
      extensionPair: { provider: 'openai', model: 'gpt-4o' },
    });

    expect(aiSetState).toHaveBeenCalledWith({ providerSettings });
    expect(aiSetState).toHaveBeenCalledWith({ customerProviders: {} });
    expect(aiSetState).toHaveBeenCalledWith({
      extensionPair: { provider: 'openai', model: 'gpt-4o' },
    });
    expect(modelSetState).toHaveBeenCalledWith({ modelsByProvider });
  });

  it('does not clobber fields a partial snapshot omits', async () => {
    await installProviderMirror();
    pushSnapshot({ providerSettings: {} });
    expect(aiSetState).toHaveBeenCalledTimes(1);
    expect(aiSetState).toHaveBeenCalledWith({ providerSettings: {} });
    expect(modelSetState).not.toHaveBeenCalled();
  });

  it('requests a snapshot and resolves when the main window answers', async () => {
    await installProviderMirror();
    const pending = requestProviderSnapshot(2000);
    // Let the request's dynamic import + emit settle.
    await vi.waitFor(() => expect(emit).toHaveBeenCalledWith('pet://providers-request', {}));
    pushSnapshot({ providerSettings: { anthropic: { id: 'anthropic' } } });
    await expect(pending).resolves.toBe(true);
  });

  it('resolves false when no snapshot arrives in time', async () => {
    await installProviderMirror();
    await expect(requestProviderSnapshot(10)).resolves.toBe(false);
  });

  it('ensureProviderConfig is a no-op when this realm has no mirror', async () => {
    // The main window (and every realm that never mounted the mirror) loads
    // provider config itself — waiting there would stall ai.pairs() for the
    // timeout whenever the user genuinely has no providers.
    await ensureProviderConfig();
    expect(emit).not.toHaveBeenCalled();
  });

  it('ensureProviderConfig waits for the mirror once it is registered', async () => {
    await installProviderMirror();
    const pending = ensureProviderConfig();
    await vi.waitFor(() => expect(emit).toHaveBeenCalledWith('pet://providers-request', {}));
    pushSnapshot({ providerSettings: { anthropic: { id: 'anthropic' } } });
    await expect(pending).resolves.toBeUndefined();
  });

  it('ensureProviderConfig stops waiting after the first snapshot', async () => {
    await installProviderMirror();
    // An EMPTY snapshot is authoritative — the user has no providers
    // configured, so later capability calls must not re-ask.
    pushSnapshot({ providerSettings: {} });
    await ensureProviderConfig();
    expect(emit).not.toHaveBeenCalled();
  });
});
