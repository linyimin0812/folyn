import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act, waitFor, fireEvent } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import { listen, emit, __internals as eventInternals } from '@tauri-apps/api/event';
import { hydrateAllStores, markSettingsHydrated } from '@/store/settingsPersistence';
import { useTranslationStore } from '@/store/translationStore';
import { useAppearanceStore } from '@/store/appearanceStore';
import { useAiConfigStore } from '@/store/aiConfigStore';
import { useModelRegistryStore } from '@/store/modelRegistryStore';
import { __resetProviderSnapshotForTesting } from '@/services/extension-host/providerSnapshot';
import { useTheme } from '@/hooks/useTheme';

const closeNativeWindow = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@tauri-apps/api/window', () => ({
  Window: { getByLabel: async (label: string) => label === 'detached-tool-test' ? { close: closeNativeWindow } : null },
}));

// Spy on the settings fan-out WITHOUT losing its behavior: the shell must call
// `hydrateAllStores(event.payload)` + `markSettingsHydrated()` on every
// `pet://settings-updated` broadcast (the theme ownership fix, PRD 12-11 R12).
vi.mock('@/store/settingsPersistence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/store/settingsPersistence')>();
  return {
    ...actual,
    hydrateAllStores: vi.fn(actual.hydrateAllStores),
    markSettingsHydrated: vi.fn(actual.markSettingsHydrated),
  };
});

// Same treatment for the theme hook: it must be owned by the SHELL, so it runs
// for both branches (builtin React content + the third-party iframe). The call
// still goes through to the real hook.
vi.mock('@/hooks/useTheme', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useTheme')>();
  return { ...actual, useTheme: vi.fn(actual.useTheme) };
});

// Mock the heavy builtin hosts (TranslationPanel / PetInbox + the
// realm-mirror effects) so this test focuses purely on ExtensionToolApp's
// branch switching. Each stub's root class name matches the contract its
// branch asserts on.
vi.mock('@/components/translation/TranslationToolHost', () => ({
  TranslationToolHost: () => <div className="translation-tool-host" />,
}));
vi.mock('./InboxToolHost', () => ({
  InboxToolHost: () => <div className="inbox-tool-host" />,
}));
vi.mock('./ExtensionPageHost', () => ({
  ExtensionPageHost: ({
    extensionId,
    pageId,
    title,
    onClose,
  }: {
    extensionId: string;
    pageId: string;
    title: string;
    onClose: () => void;
  }) => (
    <div
      className="extension-page-host"
      data-extension={extensionId}
      data-page={pageId}
      data-title={title}
    >
      <input aria-label="Query" />
      <button type="button" onClick={onClose}>关闭页面</button>
    </div>
  ),
}));

import { ExtensionToolApp } from './ExtensionToolApp';

// The tool payload arrives via Rust `webview.eval` seeding
// `window.__extensionToolOpen` (the `extension-tool-open` CustomEvent itself
// carries no payload — its handler re-reads the window global). Tests seed
// the global directly before render, mirroring the "eval landed before
// mount" ordering; the switch test re-seeds + dispatches the CustomEvent to
// drive the "eval landed after mount" ordering.
interface ToolPayload {
  kind?: 'tool' | 'page';
  extensionId: string;
  toolId?: string;
  entry?: string;
  title?: string;
  pageId?: string;
  mainPageId?: string;
  fingerprint?: string;
}

const GLOBAL_KEY = '__extensionToolOpen';

function seedToolPayload(p: ToolPayload) {
  (window as unknown as Record<string, unknown>)[GLOBAL_KEY] = p;
}

function clearToolPayload() {
  delete (window as unknown as Record<string, unknown>)[GLOBAL_KEY];
}

beforeEach(() => {
  clearToolPayload();
  // Known, non-dark theme so the mount-writes / broadcast-applies assertions
  // below are meaningful.
  useAppearanceStore.setState({ theme: 'light' });
  document.documentElement.dataset.theme = 'light';
  // The provider mirror writes into this realm's ai stores; reset them so a
  // snapshot from one test cannot satisfy another.
  useAiConfigStore.setState({ providerSettings: {}, customerProviders: {}, extensionPair: null });
  useModelRegistryStore.setState({ modelsByProvider: {} });
  // The mirror registers once per REALM (module state); reset it so each test
  // gets a fresh registration, matching a freshly-opened popup webview.
  __resetProviderSnapshotForTesting();
  vi.mocked(hydrateAllStores).mockClear();
  vi.mocked(markSettingsHydrated).mockClear();
  vi.mocked(useTheme).mockClear();
});

afterEach(() => {
  cleanup();
  clearToolPayload();
});

describe('ExtensionToolApp', () => {
  /** Resolve the shell's `pet://settings-updated` handler (registered on
   *  mount) and feed it a snapshot the way the main window's broadcast does:
   *  the handler takes the Tauri event shape, so it gets a synthetic
   *  `{ payload }` object (the event mock's `emitTo` hands the raw payload to
   *  listeners — same discipline as PetPanelApp.test.tsx / PetBubbleApp.test.tsx). */
  async function pushSettingsSnapshot(blob: Record<string, unknown>) {
    await waitFor(() =>
      expect(eventInternals.getListeners('pet://settings-updated')).toBeDefined(),
    );
    const call = listen.mock.calls.find(
      (c: unknown[]) => c[0] === 'pet://settings-updated',
    );
    const handler = call![1] as (e: { payload: Record<string, unknown> }) => void;
    await act(async () => {
      handler({ payload: blob });
    });
  }

  function seedThirdParty() {
    seedToolPayload({
      extensionId: 'carousel',
      toolId: 'main',
      entry: 'index.html',
      title: 'Carousel',
    });
  }

  // ── Provider config mirror (full-page extension popup) ──
  // Provider config is loaded by the MAIN window from ~/.folyn/providers/ and
  // is not part of any persisted settings slice, so `hydrateAllStores` cannot
  // restore it here. Without the shell-owned mirror, this realm's
  // `aiConfigStore.providerSettings` stays empty and the host `ai.pairs()`
  // capability returns [] — the 数据库 page then reports 「尚未配置可用模型」
  // while the main window has providers working.
  async function pushProviderSnapshot(payload: Record<string, unknown>) {
    await waitFor(() =>
      expect(eventInternals.getListeners('pet://providers-updated')).toBeDefined(),
    );
    const call = listen.mock.calls.find(
      (c: unknown[]) => c[0] === 'pet://providers-updated',
    );
    const handler = call![1] as (e: { payload: Record<string, unknown> }) => void;
    await act(async () => {
      handler({ payload });
    });
  }

  it('requests the provider snapshot after mounting', async () => {
    seedThirdParty();
    render(<ExtensionToolApp />);
    // The main window's initial broadcast fires before this popup mounts, so
    // the shell re-requests the current snapshot after registering.
    await waitFor(() =>
      expect(emit).toHaveBeenCalledWith('pet://providers-request', {}),
    );
  });

  it('mirrors provider settings into this realm on the page branch', async () => {
    // The page branch mounts no builtin host, so only a SHELL-owned mirror can
    // feed it — this is the regression that made the database page report a
    // missing model.
    useAiConfigStore.setState({ providerSettings: {}, customerProviders: {} });
    seedToolPayload({
      kind: 'page',
      extensionId: 'folyn-database',
      pageId: 'ext:folyn-database.database',
      title: '数据库',
    });
    const { container } = render(<ExtensionToolApp />);
    expect(container.querySelector('.extension-page-host')).toBeTruthy();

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
    const model = {
      id: 'gpt-4o',
      providerId: 'openai',
      capabilities: [],
      inputModalities: ['text'],
    };
    await pushProviderSnapshot({
      providerSettings,
      customerProviders: {},
      modelsByProvider: { openai: [model] },
      extensionPair: { provider: 'openai', model: 'gpt-4o' },
    });

    expect(useAiConfigStore.getState().providerSettings).toEqual(providerSettings);
    expect(useAiConfigStore.getState().extensionPair).toEqual({
      provider: 'openai',
      model: 'gpt-4o',
    });
    expect(useModelRegistryStore.getState().modelsByProvider).toEqual({
      openai: [model],
    });
  });

  it('ignores an empty provider payload without clobbering the mirror', async () => {
    const providerSettings = {
      openai: {
        id: 'openai',
        baseUrl: '',
        apiKey: 'sk-test',
        selectedModelIds: ['gpt-4o'],
        enabled: true,
        extra: {},
      },
    };
    useAiConfigStore.setState({ providerSettings });
    seedThirdParty();
    render(<ExtensionToolApp />);
    await pushProviderSnapshot({});
    expect(useAiConfigStore.getState().providerSettings).toEqual(providerSettings);
  });

  // ── Theme + settings ownership (PRD 12-11 R12) ──
  // The popup's chrome styles resolve `var(--panel)` / `var(--brd)` from
  // `<html data-theme>`, which only `useTheme()` writes. The shell owns it
  // now, so it must also own the settings sync that makes appearanceStore
  // track the main window — without it `useTheme()` never re-runs on a
  // theme switch.
  it('requests the settings snapshot after mounting', async () => {
    seedThirdParty();
    render(<ExtensionToolApp />);
    // The main window's startup broadcast fires before this popup mounts, so
    // the shell re-requests the current merged blob after registering.
    await waitFor(() =>
      expect(emit).toHaveBeenCalledWith('pet://settings-request', {}),
    );
  });

  it('hydrates every store from the pet://settings-updated payload', async () => {
    seedThirdParty();
    render(<ExtensionToolApp />);
    const blob = { theme: 'dark' };
    await pushSettingsSnapshot(blob);
    expect(hydrateAllStores).toHaveBeenCalledWith(blob);
    expect(markSettingsHydrated).toHaveBeenCalled();
  });

  // The regression that motivated the fix: the theme hook lived in the three
  // builtin hosts, which the IFRAME branch mounts NONE of — so no `data-theme`
  // was ever written there and the chrome kept its default while the
  // extension page rendered its own theme. The shell owns it now.
  it('owns the theme hook on the iframe branch (no builtin host mounted)', () => {
    seedThirdParty();
    const { container } = render(<ExtensionToolApp />);
    expect(container.querySelector('iframe')).toBeTruthy();
    expect(container.querySelector('.inbox-tool-host')).toBeNull();
    expect(useTheme).toHaveBeenCalled();
    // …and the hook's mount write already hit this realm's document.
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  // Live switching: a theme change in this realm's store must repaint the
  // document WITHOUT anyone re-broadcasting. Only the hook's subscription does
  // that (the broadcast path also sets the attribute inside `hydrate`, so this
  // asserts the hook itself is mounted and reactive).
  it('repaints the chrome when the theme changes in this realm', async () => {
    seedThirdParty();
    render(<ExtensionToolApp />);
    act(() => {
      useAppearanceStore.setState({ theme: 'dark' });
    });
    await waitFor(() =>
      expect(document.documentElement.dataset.theme).toBe('dark'),
    );
  });

  it('repaints the chrome on the builtin branch too', async () => {
    seedToolPayload({
      extensionId: 'builtin:inbox',
      toolId: 'inbox',
      entry: 'builtin',
      title: 'Inbox',
    });
    const { container } = render(<ExtensionToolApp />);
    expect(container.querySelector('.inbox-tool-host')).toBeTruthy();
    act(() => {
      useAppearanceStore.setState({ theme: 'dark' });
    });
    await waitFor(() =>
      expect(document.documentElement.dataset.theme).toBe('dark'),
    );
  });

  // Builtin payload (pet-panel search → petHostRouter →
  // open_extension_tool_window): React content, never the sandbox iframe.
  it('renders the builtin translation host (no iframe) for builtin:translation', () => {
    seedToolPayload({
      extensionId: 'builtin:translation',
      toolId: 'translation',
      entry: 'builtin',
      title: 'Translation',
    });
    const { container } = render(<ExtensionToolApp />);
    expect(container.querySelector('.translation-tool-host')).toBeTruthy();
    // The builtin branch must NOT render the sandboxed extension iframe.
    expect(container.querySelector('iframe')).toBeNull();
  });

  // Builtin inbox payload (action.open-inbox command →
  // open_extension_tool_window, PRD 09-19-inbox-command-popup): same React
  // branch as translation — the popup hosts PetInbox via InboxToolHost.
  it('renders the builtin inbox host (no iframe) for builtin:inbox', () => {
    seedToolPayload({
      extensionId: 'builtin:inbox',
      toolId: 'inbox',
      entry: 'builtin',
      title: 'Inbox',
    });
    const { container } = render(<ExtensionToolApp />);
    expect(container.querySelector('.inbox-tool-host')).toBeTruthy();
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.querySelector('.translation-tool-host')).toBeNull();
  });

  // Third-party payload: the origin-isolated sandbox iframe, never the
  // builtin React host.
  it('renders the sandboxed iframe for a third-party tool', () => {
    seedToolPayload({
      extensionId: 'carousel',
      toolId: 'main',
      entry: 'index.html',
      title: 'Carousel',
    });
    const { container } = render(<ExtensionToolApp />);
    const iframe = container.querySelector('iframe');
    expect(iframe).toBeTruthy();
    // Same URL shape as the main-window sandbox loader.
    expect(iframe!.getAttribute('src')).toBe(
      'folyn-extension://localhost/carousel/index.html',
    );
    expect(container.querySelector('.translation-tool-host')).toBeNull();
  });

  // Pet search opens page-contributing extensions in this same floating
  // popup: payload carries kind:'page' + full nav id, and the body is the
  // full-page host instead of an iframe or a builtin tool host.
  it('renders the full-page extension host for a page payload (no iframe or builtin host)', () => {
    seedToolPayload({
      kind: 'page',
      extensionId: 'folyn-database',
      pageId: 'ext:folyn-database.database',
      title: '数据库',
      fingerprint: 'fp',
    });
    const { container } = render(<ExtensionToolApp />);
    const host = container.querySelector('.extension-page-host');
    expect(host).toBeTruthy();
    expect(host!.getAttribute('data-extension')).toBe('folyn-database');
    expect(host!.getAttribute('data-page')).toBe('ext:folyn-database.database');
    expect(host!.getAttribute('data-title')).toBe('数据库');
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.querySelector('.translation-tool-host')).toBeNull();
    expect(container.querySelector('.inbox-tool-host')).toBeNull();
  });

  it('lets a full-page extension handle Escape before the popup dismisses', async () => {
    seedToolPayload({
      kind: 'page',
      extensionId: 'folyn-database',
      pageId: 'ext:folyn-database.database',
      title: '数据库',
    });
    render(<ExtensionToolApp />);
    invoke.mockClear();

    // Simulates a page menu/dialog claiming Escape with preventDefault().
    const claim = (e: KeyboardEvent) => {
      if (e.key === 'Escape') e.preventDefault();
    };
    document.addEventListener('keydown', claim);
    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' });
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(invoke).not.toHaveBeenCalledWith(
      'hide_extension_tool_window',
      expect.anything(),
    );

    document.removeEventListener('keydown', claim);
    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' });
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(invoke).toHaveBeenCalledWith('hide_extension_tool_window', {
      label: 'extension-tool-panel',
    });
  });

  it('leaves Escape to editable fields and open page overlays', async () => {
    seedToolPayload({
      kind: 'page',
      extensionId: 'folyn-database',
      pageId: 'ext:folyn-database.database',
      title: '数据库',
    });
    render(<ExtensionToolApp />);
    invoke.mockClear();

    const input = document.createElement('input');
    document.body.appendChild(input);
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Escape' });
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(invoke).not.toHaveBeenCalledWith(
      'hide_extension_tool_window',
      expect.anything(),
    );
    input.remove();

    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.appendChild(dialog);
    await act(async () => {
      fireEvent.keyDown(dialog, { key: 'Escape' });
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(invoke).not.toHaveBeenCalledWith(
      'hide_extension_tool_window',
      expect.anything(),
    );
    dialog.remove();

    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'Escape' });
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(invoke).toHaveBeenCalledWith('hide_extension_tool_window', {
      label: 'extension-tool-panel',
    });
  });

  it('page payload close action hides the popup', async () => {
    seedToolPayload({
      kind: 'page',
      extensionId: 'folyn-database',
      pageId: 'ext:folyn-database.database',
      title: '数据库',
    });
    const { container } = render(<ExtensionToolApp />);
    invoke.mockClear();
    await act(async () => {
      fireEvent.click(container.querySelector('.extension-page-host button')!);
    });
    expect(invoke).toHaveBeenCalledWith('hide_extension_tool_window', {
      label: 'extension-tool-panel',
    });
  });

  describe('pinned popup Escape', () => {
    function seedDeployPage() {
      seedToolPayload({
        kind: 'page',
        extensionId: 'demo-console',
        pageId: 'ext:demo-console.deploy',
        title: '示例面板',
      });
    }

    async function waitForPopupListeners() {
      await waitFor(() => {
        expect(eventInternals.getListeners('tauri://blur')?.size).toBeGreaterThan(0);
        expect(eventInternals.getListeners('tauri://focus')?.size).toBeGreaterThan(0);
        expect(eventInternals.getListeners('extension-tool://escape')?.size).toBeGreaterThan(0);
      });
    }

    it('registers the global Escape hot key on pinned blur and closes on it', async () => {
      seedDeployPage();
      const { container } = render(<ExtensionToolApp />);
      await waitForPopupListeners();
      await act(async () => {
        fireEvent.click(container.querySelector('button[aria-label="置顶"]')!);
      });
      const openedAt = Date.now();
      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(openedAt + 1000);
      invoke.mockClear();
      try {
        await act(async () => {
          eventInternals.emitTo('tauri://blur');
          await Promise.resolve();
        });
      } finally {
        nowSpy.mockRestore();
      }
      expect(invoke).toHaveBeenCalledWith('extension_tool_set_escape_shortcut', { enabled: true });
      expect(invoke).not.toHaveBeenCalledWith('hide_extension_tool_window', expect.anything());

      await act(async () => {
        eventInternals.emitTo('extension-tool://escape');
        await Promise.resolve();
      });
      await waitFor(() =>
        expect(invoke).toHaveBeenCalledWith('hide_extension_tool_window', {
          label: 'extension-tool-panel',
        }),
      );
      expect(invoke).toHaveBeenCalledWith('extension_tool_set_escape_shortcut', { enabled: false });
    });

    it('clears the global Escape hot key when the pinned popup regains focus or unpins', async () => {
      seedDeployPage();
      const { container } = render(<ExtensionToolApp />);
      await waitForPopupListeners();
      await act(async () => {
        fireEvent.click(container.querySelector('button[aria-label="置顶"]')!);
      });
      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1000);
      invoke.mockClear();
      try {
        await act(async () => {
          eventInternals.emitTo('tauri://blur');
          await Promise.resolve();
        });
      } finally {
        nowSpy.mockRestore();
      }
      expect(invoke).toHaveBeenCalledWith('extension_tool_set_escape_shortcut', { enabled: true });

      invoke.mockClear();
      await act(async () => {
        eventInternals.emitTo('tauri://focus');
        await Promise.resolve();
      });
      expect(invoke).toHaveBeenCalledWith('extension_tool_set_escape_shortcut', { enabled: false });

      invoke.mockClear();
      await act(async () => {
        fireEvent.click(container.querySelector('button[aria-label="取消置顶"]')!);
        await Promise.resolve();
      });
      expect(invoke).toHaveBeenCalledWith('extension_tool_set_escape_shortcut', { enabled: false });
    });
  });

  // Payload switch while the window stays mounted (reopen with a different
  // tool): the builtin host must UNMOUNT — which is exactly the path where
  // its listener effects hit the unmount race the `disposed` flag guards —
  // and the iframe takes over the body.
  it('switches from the builtin host to the iframe when a new payload arrives', async () => {
    seedToolPayload({
      extensionId: 'builtin:translation',
      toolId: 'translation',
      entry: 'builtin',
      title: 'Translation',
    });
    const { container } = render(<ExtensionToolApp />);
    expect(container.querySelector('.translation-tool-host')).toBeTruthy();
    expect(container.querySelector('iframe')).toBeNull();

    // Rust re-evals the open payload for a third-party tool: the window
    // global is swapped first, then the `extension-tool-open` CustomEvent
    // fires (the handler reads the global, not the event detail).
    seedToolPayload({
      extensionId: 'carousel',
      toolId: 'main',
      entry: 'index.html',
      title: 'Carousel',
    });
    await act(async () => {
      window.dispatchEvent(new CustomEvent('extension-tool-open'));
    });

    // The host unmounts (disposed-flag path) and the iframe appears.
    const iframe = await waitFor(() => {
      const el = container.querySelector('iframe');
      expect(el).toBeTruthy();
      return el!;
    });
    expect(iframe.getAttribute('src')).toBe(
      'folyn-extension://localhost/carousel/index.html',
    );
    expect(container.querySelector('.translation-tool-host')).toBeNull();
  });

  describe('true fullscreen (extension_tool_set_fullscreen)', () => {
    /** The fullscreen control, found by its localized (zh) aria-label. */
    function fullscreenButton(container: HTMLElement): HTMLButtonElement {
      const btn = container.querySelector<HTMLButtonElement>(
        'button[aria-label="全屏"], button[aria-label="退出全屏"]',
      );
      expect(btn).toBeTruthy();
      return btn!;
    }

    function seedThirdParty() {
      seedToolPayload({
        extensionId: 'carousel',
        toolId: 'main',
        entry: 'index.html',
        title: 'Carousel',
      });
    }

    // The control asks the Rust command for a TRUE fullscreen (current
    // display, above the menu bar) — never tao's `toggleMaximize`, which on
    // a borderless panel only fills the primary screen's work area.
    it('invokes extension_tool_set_fullscreen and flips the icon/label', async () => {
      seedThirdParty();
      const { container } = render(<ExtensionToolApp />);

      const enter = fullscreenButton(container);
      expect(enter.getAttribute('aria-label')).toBe('全屏');
      expect(enter.getAttribute('aria-pressed')).toBe('false');
      expect(container.querySelector('.lucide-square')).toBeTruthy();

      await act(async () => {
        fireEvent.click(enter);
      });
      expect(invoke).toHaveBeenCalledWith('extension_tool_set_fullscreen', {
        enabled: true,
      });

      const exit = fullscreenButton(container);
      expect(exit.getAttribute('aria-label')).toBe('退出全屏');
      expect(exit.getAttribute('aria-pressed')).toBe('true');
      expect(container.querySelector('.lucide-copy')).toBeTruthy();

      await act(async () => {
        fireEvent.click(exit);
      });
      expect(invoke).toHaveBeenCalledWith('extension_tool_set_fullscreen', {
        enabled: false,
      });
      expect(fullscreenButton(container).getAttribute('aria-label')).toBe('全屏');
    });

    // Esc is two-step: leave fullscreen first, hide only on the second Esc.
    it('Esc leaves fullscreen first, then hides on the second press', async () => {
      seedThirdParty();
      const { container } = render(<ExtensionToolApp />);

      await act(async () => {
        fireEvent.click(fullscreenButton(container));
      });
      expect(invoke).toHaveBeenCalledWith('extension_tool_set_fullscreen', {
        enabled: true,
      });

      await act(async () => {
        fireEvent.keyDown(document, { key: 'Escape' });
      });
      expect(invoke).toHaveBeenCalledWith('extension_tool_set_fullscreen', {
        enabled: false,
      });
      expect(invoke).not.toHaveBeenCalledWith(
        'hide_extension_tool_window',
        expect.anything(),
      );

      await act(async () => {
        fireEvent.keyDown(document, { key: 'Escape' });
      });
      expect(invoke).toHaveBeenCalledWith('hide_extension_tool_window', {
        label: 'extension-tool-panel',
      });
    });

    // Hiding while fullscreen must restore the windowed frame/level/behaviour
    // first — otherwise the next show is a fullscreen panel and the elevated
    // (above-menu-bar) level would cover other apps' menu bars.
    it('exits fullscreen before hiding the popup', async () => {
      seedThirdParty();
      const { container } = render(<ExtensionToolApp />);

      await act(async () => {
        fireEvent.click(fullscreenButton(container));
      });
      invoke.mockClear();

      const closeBtn = container.querySelector<HTMLButtonElement>(
        'button[aria-label="关闭"]',
      );
      expect(closeBtn).toBeTruthy();
      await act(async () => {
        fireEvent.click(closeBtn!);
      });

      const calls = invoke.mock.calls.map((c) => c[0]);
      const exitAt = calls.indexOf('extension_tool_set_fullscreen');
      const hideAt = calls.indexOf('hide_extension_tool_window');
      expect(invoke).toHaveBeenCalledWith('extension_tool_set_fullscreen', {
        enabled: false,
      });
      expect(hideAt).toBeGreaterThan(exitAt);
    });

    // Switching to another tool also leaves fullscreen.
    it('exits fullscreen when a new tool payload arrives', async () => {
      seedThirdParty();
      const { container } = render(<ExtensionToolApp />);

      await act(async () => {
        fireEvent.click(fullscreenButton(container));
      });
      invoke.mockClear();

      seedToolPayload({
        extensionId: 'builtin:inbox',
        toolId: 'inbox',
        entry: 'builtin',
        title: 'Inbox',
      });
      await act(async () => {
        window.dispatchEvent(new CustomEvent('extension-tool-open'));
      });

      expect(invoke).toHaveBeenCalledWith('extension_tool_set_fullscreen', {
        enabled: false,
      });
    });
  });
});

describe('popup handoff to the main application', () => {
  beforeEach(() => {
    vi.mocked(invoke).mockClear();
    vi.mocked(emit).mockClear();
  });

  async function requestMain(payload: ToolPayload) {
    seedToolPayload(payload);
    const view = render(<ExtensionToolApp />);
    fireEvent.click(view.getByRole('button', { name: '在主应用中打开' }));
    await waitFor(() => expect(emit).toHaveBeenCalledWith('pet://menu-action', expect.objectContaining({
      extensionId: payload.extensionId, target: 'main', requestId: expect.any(String),
    })));
    const call = vi.mocked(emit).mock.calls.find(([event]) => event === 'pet://menu-action')!;
    const request = call[1] as { requestId: string; pageId?: string };
    const reply = async (opened: boolean, requestId = request.requestId) => {
      await act(async () => {
        eventInternals.emitTo('pet://extension-main-result', { payload: { requestId, opened } });
      });
    };
    return { view, request, reply };
  }

  it('waits for the matching confirmation and suppresses frontmost-app restoration', async () => {
    const { request, reply } = await requestMain({
      kind: 'page', extensionId: 'db', pageId: 'ext:db.table',
    });
    expect(request.pageId).toBe('ext:db.table');
    await reply(true, 'unrelated');
    expect(invoke).not.toHaveBeenCalledWith('hide_extension_tool_window', expect.anything());
    await reply(true);
    expect(invoke).toHaveBeenCalledWith('hide_extension_tool_window', {
      label: 'extension-tool-panel', restoreFocus: false,
    });
  });

  it('keeps the original popup on failure and exposes a retry', async () => {
    const { view, request, reply } = await requestMain({
      extensionId: 'demo', entry: 'index.html', mainPageId: 'ext:demo.dashboard',
    });
    expect(request.pageId).toBe('ext:demo.dashboard');
    await reply(false);
    expect(view.getByRole('alert').textContent).toContain('无法在主应用中打开');
    expect(view.getByRole('button', { name: '在主应用中打开' })).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith('hide_extension_tool_window', expect.anything());
  });

  it('syncs translation input immediately and ignores late success after switching tools', async () => {
    useTranslationStore.setState({ input: 'fresh draft' });
    const { view, reply } = await requestMain({ extensionId: 'builtin:translation' });
    expect(emit).toHaveBeenCalledWith('pet://settings-updated', expect.objectContaining({ input: 'fresh draft' }));
    act(() => {
      seedToolPayload({ extensionId: 'builtin:inbox' });
      window.dispatchEvent(new CustomEvent('extension-tool-open'));
    });
    expect(view.queryByRole('button', { name: '在主应用中打开' })).toBeNull();
    await reply(true);
    expect(invoke).not.toHaveBeenCalledWith('hide_extension_tool_window', expect.anything());
    useTranslationStore.setState({ input: '' });
  });
});

describe('independent tool windows', () => {
  const page = {
    kind: 'page', extensionId: 'db', pageId: 'ext:db.query', title: 'Database',
  } as const;
  const detach = '在独立窗口中打开';

  beforeEach(() => {
    vi.mocked(invoke).mockClear();
    vi.mocked(emit).mockClear();
  });

  afterEach(() => {
    window.history.replaceState(null, '');
  });

  it('keeps the same live page and unsaved input while removing popup controls', async () => {
    seedToolPayload(page);
    const view = render(<ExtensionToolApp />);
    const button = view.getByRole('button', { name: detach });
    expect(button.title).toBe(detach);
    const query = view.getByRole('textbox') as HTMLInputElement;
    fireEvent.change(query, { target: { value: 'select 123' } });
    vi.mocked(invoke).mockResolvedValueOnce('detached-tool-test');
    await act(async () => {
      fireEvent.pointerDown(button);
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(invoke).not.toHaveBeenCalledWith('extension_tool_start_drag');
    expect(invoke).toHaveBeenCalledWith('detach_extension_tool', { payload: page });
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'detach_extension_tool')).toHaveLength(1);
    expect(invoke).not.toHaveBeenCalledWith('hide_extension_tool_window', expect.anything());
    expect(view.getByRole('textbox')).toBe(query);
    expect(query.value).toBe('select 123');
    expect(view.queryByRole('banner')).toBeNull();
    expect(emit).not.toHaveBeenCalledWith('pet://menu-action', expect.anything());
  });

  it('keeps the popup on failure and allows retry for a standalone iframe tool', async () => {
    seedToolPayload({ extensionId: 'demo', toolId: 'run', entry: 'index.html' });
    const view = render(<ExtensionToolApp />);
    const button = view.getByRole('button', { name: detach });
    const frame = view.container.querySelector('iframe');
    vi.mocked(invoke).mockRejectedValueOnce(new Error('window creation failed'));
    fireEvent.click(button);
    expect((await view.findByRole('alert')).textContent).toContain('无法打开独立窗口');
    expect(view.container.querySelector('iframe')).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith('hide_extension_tool_window', expect.anything());
    vi.mocked(invoke).mockResolvedValueOnce('detached-tool-test');
    await act(async () => { fireEvent.click(button); });
    expect(view.container.querySelector('iframe')).toBe(frame);
    expect(view.queryByRole('banner')).toBeNull();
  });

  it('leaves popup fullscreen before sizing the detached window', async () => {
    seedToolPayload({ extensionId: 'builtin:inbox', toolId: 'inbox' });
    const view = render(<ExtensionToolApp />);
    await act(async () => { fireEvent.click(view.getByRole('button', { name: '全屏' })); });
    vi.mocked(invoke).mockClear().mockResolvedValueOnce(undefined).mockResolvedValueOnce('detached-tool-test');
    await act(async () => { fireEvent.click(view.getByRole('button', { name: detach })); });
    expect(vi.mocked(invoke).mock.calls[0]).toEqual(['extension_tool_set_fullscreen', { enabled: false }]);
    expect(vi.mocked(invoke).mock.calls[1][0]).toBe('detach_extension_tool');
  });

  it('keeps the live translation host through detach and subsequent popup opens', async () => {
    seedToolPayload({ extensionId: 'builtin:translation', toolId: 'translation' });
    const view = render(<ExtensionToolApp />);
    const host = view.container.querySelector('.translation-tool-host');
    expect(host).toBeTruthy();
    vi.mocked(invoke).mockResolvedValueOnce('detached-tool-test');
    await act(async () => { fireEvent.click(view.getByRole('button', { name: detach })); });
    act(() => {
      seedToolPayload(page);
      window.dispatchEvent(new CustomEvent('extension-tool-open'));
      eventInternals.emitTo('tauri://blur');
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(view.container.querySelector('.translation-tool-host')).toBe(host);
    expect(invoke).not.toHaveBeenCalledWith('hide_extension_tool_window', expect.anything());
    expect(emit).not.toHaveBeenCalledWith('pet://settings-updated', expect.anything());
  });

  it('ignores blur on the empty replacement panel and accepts the same page again', async () => {
    const view = render(<ExtensionToolApp />);
    await waitFor(() => expect(eventInternals.getListeners('tauri://blur')?.size).toBeGreaterThan(0));
    expect(view.queryByRole('textbox')).toBeNull();
    await act(async () => {
      eventInternals.emitTo('tauri://blur');
      seedToolPayload(page);
      window.dispatchEvent(new CustomEvent('extension-tool-open'));
    });
    expect(invoke).not.toHaveBeenCalledWith('hide_extension_tool_window', expect.anything());
    expect(view.getByRole('button', { name: detach })).toBeTruthy();
    expect(view.getByRole('textbox')).toBeTruthy();
  });

  it('keeps detached content independent of the popup payload, blur and Escape', async () => {
    window.history.replaceState({ detachedTool: { label: 'detached-tool-test', payload: page } }, '');
    seedToolPayload({ extensionId: 'builtin:inbox' });
    const view = render(<ExtensionToolApp />);
    await waitFor(() => expect(emit).toHaveBeenCalledWith('pet://settings-request', {}));
    act(() => {
      window.dispatchEvent(new CustomEvent('extension-tool-open'));
      eventInternals.emitTo('tauri://blur');
      eventInternals.emitTo('extension-tool://escape');
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(view.queryByRole('banner')).toBeNull();
    expect(view.container.querySelector('.extension-page-host')?.getAttribute('data-page')).toBe(page.pageId);
    expect(closeNativeWindow).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole('button', { name: '关闭页面' }));
    await waitFor(() => expect(closeNativeWindow).toHaveBeenCalledOnce());
    expect(invoke).not.toHaveBeenCalledWith('get_last_extension_tool');
    expect(invoke).not.toHaveBeenCalledWith('hide_extension_tool_window', expect.anything());
  });
});
