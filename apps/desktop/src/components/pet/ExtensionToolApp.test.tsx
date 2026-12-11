import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act, waitFor, fireEvent } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import { listen, emit, __internals as eventInternals } from '@tauri-apps/api/event';
import { hydrateAllStores, markSettingsHydrated } from '@/store/settingsPersistence';
import { useAppearanceStore } from '@/store/appearanceStore';
import { useTheme } from '@/hooks/useTheme';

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
// branch switching — the same discipline PetPanelApp.test.tsx applies to
// AiPanel. Each stub's root class name matches the contract its branch
// asserts on.
vi.mock('@/components/translation/TranslationToolHost', () => ({
  TranslationToolHost: () => <div className="translation-tool-host" />,
}));
vi.mock('./InboxToolHost', () => ({
  InboxToolHost: () => <div className="inbox-tool-host" />,
}));
vi.mock('./PetChatToolHost', () => ({
  PetChatToolHost: () => <div className="pet-chat-tool-host" />,
}));

import { ExtensionToolApp } from './ExtensionToolApp';

// The tool payload arrives via Rust `webview.eval` seeding
// `window.__extensionToolOpen` (the `extension-tool-open` CustomEvent itself
// carries no payload — its handler re-reads the window global). Tests seed
// the global directly before render, mirroring the "eval landed before
// mount" ordering; the switch test re-seeds + dispatches the CustomEvent to
// drive the "eval landed after mount" ordering.
interface ToolPayload {
  extensionId: string;
  toolId: string;
  entry: string;
  title: string;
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

  // Builtin AI chat payload (pet-panel 已固定 tile → petHostRouter →
  // open_extension_tool_window, PRD 12-11-pet-chat-tool-popup): same React
  // branch as translation/inbox — the popup hosts the embedded AiPanel via
  // PetChatToolHost, never the sandbox iframe.
  it('renders the builtin AI chat host (no iframe) for builtin:ai-chat', () => {
    seedToolPayload({
      extensionId: 'builtin:ai-chat',
      toolId: 'chat',
      entry: 'builtin',
      title: 'AI Chat',
    });
    const { container } = render(<ExtensionToolApp />);
    expect(container.querySelector('.pet-chat-tool-host')).toBeTruthy();
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.querySelector('.translation-tool-host')).toBeNull();
    expect(container.querySelector('.inbox-tool-host')).toBeNull();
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
