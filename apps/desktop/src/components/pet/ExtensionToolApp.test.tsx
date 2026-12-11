import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act, waitFor, fireEvent } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';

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
});

afterEach(() => {
  cleanup();
  clearToolPayload();
});

describe('ExtensionToolApp', () => {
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
      expect(container.querySelector('.lucide-maximize-2')).toBeTruthy();

      await act(async () => {
        fireEvent.click(enter);
      });
      expect(invoke).toHaveBeenCalledWith('extension_tool_set_fullscreen', {
        enabled: true,
      });

      const exit = fullscreenButton(container);
      expect(exit.getAttribute('aria-label')).toBe('退出全屏');
      expect(exit.getAttribute('aria-pressed')).toBe('true');
      expect(container.querySelector('.lucide-minimize-2')).toBeTruthy();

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
