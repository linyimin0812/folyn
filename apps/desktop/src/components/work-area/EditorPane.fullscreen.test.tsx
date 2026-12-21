/**
 * PRD §13.2 — live fullscreen presentation: the mounted editor pane itself
 * becomes the fullscreen surface (fixed inset-0, same z-layer as the
 * read-only deck) and stays editable. Contract surface here: the fullscreen
 * chrome (root classes, top-right presentation exit button, exit hint), the
 * Esc exit (window capture, guarded by overlays / in-flight
 * table drafts), and the i18n key across all 6 locales.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, act } from '@testing-library/react';

// The CodeMirror editor is not under test — the fullscreen chrome is DOM
// around it. Capturing the props lets the tests assert the editor stays
// mounted WITH markdownLive (no remount, still editable).
const { folynEditorProps } = vi.hoisted(() => ({ folynEditorProps: [] as Array<Record<string, unknown>> }));
vi.mock('@/editor/EditorView', async () => {
  const { createElement, forwardRef, useImperativeHandle } = await import('react');
  return {
    FolynEditor: forwardRef((props: Record<string, unknown>, ref: { current: unknown }) => {
      folynEditorProps.push(props);
      useImperativeHandle(ref, () => ({ getView: () => null, getScrollDOM: () => null }));
      return createElement('div', { 'data-testid': 'editor-pane-folyn-editor' });
    }),
  };
});

// isTauri() is always true in the desktop build, so usePresentationPetHide's
// effect is live in jsdom too — mock the Tauri window/invoke surface to
// observe the hide/restore calls. The pane mounts for EVERY editor tab, so
// the pet must be hidden ONLY while the pane is the fullscreen surface.
// petVisible defaults to FALSE: other tests in this file render the
// fullscreen pane too, and their hide chains settle asynchronously — with
// the pet invisible those strays die at the isVisible check instead of
// calling petHide in a later test's await window.
const { petHide, petShow, petVisible } = vi.hoisted(() => ({
  petHide: vi.fn(async () => {}),
  petShow: vi.fn(async () => {}),
  petVisible: vi.fn(async () => false),
}));
vi.mock('@tauri-apps/api/webviewWindow', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tauri-apps/api/webviewWindow')>();
  return { ...actual, WebviewWindow: { ...actual.WebviewWindow, getByLabel: vi.fn(async () => ({ isVisible: petVisible, hide: petHide })) } };
});
vi.mock('@tauri-apps/api/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tauri-apps/api/core')>();
  return { ...actual, invoke: vi.fn(async (cmd: string) => { if (cmd === 'show_pet_if_hidden') petShow(); }) };
});

import { EditorPane } from './EditorPane';
import type { FileTab } from '@/store/editorStore';
import { useEditorStore } from '@/store/editorStore';
import { useEditorViewStateStore } from '@/store/editorViewState';
import zhEditor from '@/i18n/locales/zh/editor.json';
import enEditor from '@/i18n/locales/en/editor.json';
import jaEditor from '@/i18n/locales/ja/editor.json';
import esEditor from '@/i18n/locales/es/editor.json';
import deEditor from '@/i18n/locales/de/editor.json';
import frEditor from '@/i18n/locales/fr/editor.json';

function pane(tab: Partial<FileTab>, markdownLive: boolean, fullscreen?: boolean) {
  return (
    <EditorPane
      activeTab={{ id: 't', name: 'a.md', path: '/vault/a.md', content: '', fileType: 'markdown', ...tab } as FileTab}
      markdownLive={markdownLive}
      fullscreen={fullscreen}
      onContentChange={() => {}}
      onSave={() => {}}
      externalContentVersion={0}
      showLineNumbers={false}
      tabSize={2}
      wrapColumn={0}
      editorFont=""
      editorFontSize={14}
    />
  );
}

function paneRoot(): HTMLElement {
  // The root is the pane's outer div (class "group/live flex-1 …" — a
  // Tailwind GROUP class, not a plain CSS class, so querySelector can't
  // target it directly). Reach it as the doc-surface's parent instead.
  const surface = document.querySelector<HTMLElement>('.doc-surface');
  const el = surface?.parentElement;
  if (!el) throw new Error('EditorPane root did not mount');
  return el;
}

afterEach(() => {
  cleanup();
  folynEditorProps.length = 0;
  useEditorViewStateStore.setState({ markmapMode: false, outlineVisible: false, presentationMode: false });
  useEditorStore.setState({ viewMode: 'split', tabs: [], activeTabId: null });
});

describe('EditorPane live fullscreen (PRD §13.2)', () => {
  it('fullscreen: root gets the fullscreen layer classes, the presentation exit button remains, and the editor stays mounted live', () => {
    render(pane({}, true, true));

    const root = paneRoot();
    for (const cls of ['fixed', 'inset-0', 'z-[200]', 'bg-bg']) {
      expect(root.classList.contains(cls)).toBe(true);
    }
    // Presentation exit only — markmap/outline live in the covered Topbar.
    expect(screen.getByTitle('演示模式 (Ctrl/Cmd+Shift+F5)')).toBeTruthy();
    expect(screen.queryByTitle('思维导图预览')).toBeNull();
    expect(screen.queryByTitle('大纲')).toBeNull();
    // The editor is still mounted, in live mode (editable fullscreen).
    expect(screen.getByTestId('editor-pane-folyn-editor')).toBeTruthy();
    expect(folynEditorProps.at(-1)?.markdownLive).toBe(true);
    // No deck class on the pane — WorkArea's ⌘F gate must NOT refuse here.
    expect(root.classList.contains('presentation-overlay')).toBe(false);
  });

  it('without fullscreen: no fixed layer and no pane-level markdown tool buttons (they live in the Topbar)', () => {
    render(pane({}, true, false));

    const root = paneRoot();
    expect(root.classList.contains('fixed')).toBe(false);
    expect(screen.queryByTitle('思维导图预览')).toBeNull();
    expect(screen.queryByTitle('大纲')).toBeNull();
    expect(screen.queryByTitle('演示模式 (Ctrl/Cmd+Shift+F5)')).toBeNull();
  });

  it('shows the fading exit hint (new i18n key) only in fullscreen', () => {
    const { rerender } = render(pane({}, true, false));
    expect(screen.queryByText('按 Esc 退出全屏编辑')).toBeNull();

    rerender(pane({}, true, true));
    const hint = screen.getByText('按 Esc 退出全屏编辑');
    expect(hint.className).toContain('pointer-events-none');
  });

  it('Esc on window exits the presentation (capture-phase listener)', () => {
    useEditorViewStateStore.setState({ presentationMode: true });
    render(pane({}, true, true));
    expect(useEditorViewStateStore.getState().presentationMode).toBe(true);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useEditorViewStateStore.getState().presentationMode).toBe(false);
  });

  it('Esc with an in-flight table-cell draft input present does NOT exit (the draft owns Esc)', () => {
    useEditorViewStateStore.setState({ presentationMode: true });
    render(pane({}, true, true));

    const draft = document.createElement('input');
    draft.className = 'cm-live-table-draft-input';
    document.body.append(draft);
    try {
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(useEditorViewStateStore.getState().presentationMode).toBe(true);
    } finally {
      draft.remove();
    }
  });

  it('Esc with a visible table-conflict panel present does NOT exit; a hidden conflict notice does not block', () => {
    useEditorViewStateStore.setState({ presentationMode: true });
    render(pane({}, true, true));

    // Hidden notice (every live table carries one) must NOT block the exit.
    const hiddenNotice = document.createElement('div');
    hiddenNotice.className = 'cm-live-table-conflict';
    hiddenNotice.hidden = true;
    document.body.append(hiddenNotice);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useEditorViewStateStore.getState().presentationMode).toBe(false);
    hiddenNotice.remove();

    // A VISIBLE conflict (recovery panel / un-hidden notice) owns the keys.
    useEditorViewStateStore.setState({ presentationMode: true });
    const visible = document.createElement('div');
    visible.className = 'cm-live-table-conflict';
    document.body.append(visible);
    try {
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(useEditorViewStateStore.getState().presentationMode).toBe(true);
    } finally {
      visible.remove();
    }
  });

  it('Esc with an image lightbox or code focus overlay open does NOT exit', () => {
    useEditorViewStateStore.setState({ presentationMode: true });
    render(pane({}, true, true));

    for (const cls of ['image-lightbox', 'md-code-focus-overlay']) {
      useEditorViewStateStore.setState({ presentationMode: true });
      const overlay = document.createElement('div');
      overlay.className = cls;
      document.body.append(overlay);
      try {
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(useEditorViewStateStore.getState().presentationMode).toBe(true);
      } finally {
        overlay.remove();
      }
    }
  });

  it('the fullscreen presentation exit button still exits fullscreen (toggle)', () => {
    useEditorViewStateStore.setState({ presentationMode: true });
    render(pane({}, true, true));
    fireEvent.click(screen.getByTitle('演示模式 (Ctrl/Cmd+Shift+F5)'));
    expect(useEditorViewStateStore.getState().presentationMode).toBe(false);
  });

  it('Esc during IME composition does NOT exit (the IME owns the key)', () => {
    useEditorViewStateStore.setState({ presentationMode: true });
    render(pane({}, true, true));

    // isComposing=true and the 229-only variant (some WKWebView keydowns
    // during composition set keyCode 229 with isComposing already false).
    fireEvent.keyDown(window, { key: 'Escape', isComposing: true });
    expect(useEditorViewStateStore.getState().presentationMode).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape', keyCode: 229 });
    expect(useEditorViewStateStore.getState().presentationMode).toBe(true);

    // Once composition is over, the same key exits as usual.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useEditorViewStateStore.getState().presentationMode).toBe(false);
  });
});

describe('pet window gating (shared usePresentationPetHide)', () => {
  beforeEach(async () => {
    // Drain any stray hide chains still settling from earlier suites (they
    // die at isVisible while the pet mock reports invisible), THEN arm the
    // pet as visible and start the real assertions on a clean slate.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    petVisible.mockImplementation(async () => true);
    petHide.mockClear();
    petShow.mockClear();
  });
  afterEach(() => {
    petVisible.mockImplementation(async () => false);
    petHide.mockClear();
    petShow.mockClear();
  });

  it('an ordinary (non-fullscreen) editor pane never hides the pet', async () => {
    render(pane({}, true, false));
    await act(async () => {}); // flush the hook's async hide attempt
    expect(petHide).not.toHaveBeenCalled();
  });

  it('fullscreen hides the pet and leaving fullscreen restores it', async () => {
    const { rerender } = render(pane({}, true, false));
    await act(async () => {});
    expect(petHide).not.toHaveBeenCalled();

    rerender(pane({}, true, true));
    await act(async () => {});
    expect(petHide).toHaveBeenCalledTimes(1);
    expect(petShow).not.toHaveBeenCalled();

    rerender(pane({}, true, false));
    await act(async () => {});
    expect(petShow).toHaveBeenCalledTimes(1);
  });

  it('a hide that lands after the surface is gone restores itself (no stuck-hidden pet)', async () => {
    // The hide is async (import + isVisible round trip); leaving fullscreen
    // before it lands must not leave the pet hidden with nobody to restore.
    const { unmount } = render(pane({}, true, true));
    unmount();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(petHide).toHaveBeenCalledTimes(1);
    expect(petShow).toHaveBeenCalledTimes(1);
  });
});

describe('editor:presentation.exitHintLive i18n key (6 locales)', () => {
  const bundles = { zh: zhEditor, en: enEditor, ja: jaEditor, es: esEditor, de: deEditor, fr: frEditor };
  it.each(Object.keys(bundles))('%s defines a non-empty exitHintLive', (locale) => {
    const value = (bundles[locale as keyof typeof bundles] as { presentation: { exitHintLive?: string } }).presentation.exitHintLive;
    expect(typeof value).toBe('string');
    expect(value!.length).toBeGreaterThan(0);
  });
});
