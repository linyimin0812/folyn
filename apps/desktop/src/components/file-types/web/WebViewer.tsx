import { useRef, useState, useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { isTauri } from '@/utils/platform';
import { AppInvocationError, invoke as invokeApp } from '@/services/tauriInvoke';
import { useEditorStore } from '@/store/editorStore';
import { useToastStore } from '@/store/toastStore';
import { Copy, Hand } from 'lucide-react';
import { PageMenu } from './PageMenu';
import { bindDownloads } from './browserDownloads';
import { useBrowserLibrary } from './browserLibrary';
import { BrowserAddress, BrowserHome } from './BrowserHome';
import { BROWSER_HOME_URL, pageIcons } from '@/utils/browserAddress';
import { endBrowserTurn, useBrowserTurn } from '@/store/browserTurnStore';
import chromeIcon from '@/assets/chrome.svg';
import { isMacPlatform } from '@/utils/shellSidecar';
import { ChromeImportBanner } from './ChromeImportBanner';
import { useChromeImportStore } from './chromeImportStore';
import type { EditorProps } from '../types';

type WebviewError = { code: 'invalid_url' | 'tls' | 'network' | 'timeout' | 'unknown'; detail?: string };
type WebviewStatus = 'loading' | 'ready' | { error: WebviewError };
type Settled = 'ready' | { error: WebviewError };

function normalizeFailureCode(code: string): WebviewError['code'] {
  return code === 'tls' || code === 'network' ? code : 'unknown';
}

// Module-level cache to persist webview labels across component remounts
export const webviewCache = new Map<string, { label: string; url: string; error?: WebviewError }>();

/**
 * Height of the native titlebar region (in logical points) that overlaps the
 * main webview but is excluded from its layout viewport.
 *
 * The main window uses the default `Visible` titlebar style, which tao/tauri
 * map to `titlebar_transparent = false` + `fullsize_content_view = true`. The
 * WKWebView physically fills the whole content view (including the titlebar
 * strip behind the traffic lights), so Tauri's `innerSize()` reports the full
 * content height (e.g. 900). But the webview's *layout* viewport
 * (`window.innerHeight`, and the frame of `getBoundingClientRect()`) starts
 * BELOW the titlebar, so it is shorter (e.g. 868). The difference (32) is the
 * titlebar overlap.
 *
 * `set_webview_position` / `add_child` place the child in content-view
 * coordinates whose origin is the window's true top-left (behind the
 * titlebar), while `getBoundingClientRect().top` is relative to the layout
 * viewport (below the titlebar). So the child is placed too high and a gap
 * shows at the bottom equal to the titlebar overlap. We ADD this overlap to
 * the frontend's `y` so the child reaches the true window bottom.
 *
 * No-op (0) off Tauri or when there is no overlap (transparent/hidden titlebar).
 * Recomputed on every call — the overlap changes when the main window
 * toggles native fullscreen (titlebar hidden in fullscreen, visible
 * otherwise), so a session-cached value goes stale and pushes the child
 * webview down by the (now-absent) titlebar height, leaving a top gap in
 * fullscreen. `innerSize()` + `window.innerHeight` are cheap; the callers
 * (syncPosition, load-finished, create) already re-run on resize/active
 * transitions, so a fresh value keeps the child aligned at all times.
 */
async function titlebarOverlap(): Promise<number> {
  if (!isTauri()) return 0;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    const win = getCurrentWindow();
    const inner = await win.innerSize(); // physical px, full content height
    const scale = await win.scaleFactor().catch(() => 1);
    const contentLogicalH = inner.height / scale;
    const layoutViewportH = window.innerHeight || 0;
    const overlap = Math.max(0, Math.round(contentLogicalH - layoutViewportH));
    return overlap;
  } catch {
    return 0;
  }
}

/**
 * Every webview label created this session, including labels whose cache
 * entry was replaced by navigation. WorkArea hides ALL of them on tab
 * switches so an orphaned webview can never keep covering other pages.
 */
const allWebviewLabels = new Set<string>();

/**
 * Monotonic visibility generation. Every hide/close request bumps it
 * synchronously; async reveal paths capture it before awaiting and drop the
 * show if it changed. Without this, an in-flight syncPosition (e.g. from the
 * `folyn:overlay-closed` event fired while switching tabs through the
 * open-files dropdown) resolves after the unmount hide and puts the old
 * native page back on top of the newly selected markdown tab.
 */
let visibilityGeneration = 0;

export function getWebviewLabels(): string[] {
  return Array.from(allWebviewLabels);
}

/** Native-hide a webview so HTML overlays can render above the work area.
 *  No-op outside Tauri; swallows errors. Bumps the generation synchronously. */
async function hideWebviewLabel(label: string): Promise<void> {
  if (!isTauri() || !label) return;
  visibilityGeneration += 1;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('hide_all_webviews', { labels: [label] });
  } catch {}
}

/** Hide every native webview (tab switch, leaving the editor, overlay open).
 *  Bumps the generation synchronously so an in-flight reveal cannot win. */
export function hideAllWebviews(labels: string[] = getWebviewLabels()): void {
  if (!isTauri()) return;
  visibilityGeneration += 1;
  if (labels.length === 0) return;
  import('@tauri-apps/api/core').then(({ invoke }) => {
    invoke('hide_all_webviews', { labels }).catch(() => {});
  }).catch(() => {});
}

/** Hide every native webview so an HTML overlay (e.g. the open-files tab
 *  dropdown) can render above the work area. Callers must dispatch
 *  `folyn:overlay-closed` afterwards so the active webview re-syncs. */
export function hideWebviewsForOverlay(): void {
  if (!isTauri()) return;
  hideAllWebviews();
}

/** Close and forget a cached webview. Bumps the generation synchronously so a
 *  pending reveal for it cannot land after the close. */
async function closeWebview(tabId: string, label: string): Promise<void> {
  visibilityGeneration += 1;
  if (webviewCache.get(tabId)?.label === label) webviewCache.delete(tabId);
  allWebviewLabels.delete(label);
  if (!isTauri()) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('close_webview', { label });
  } catch {}
}

/**
 * Close cached webviews whose tab no longer exists. The per-component unmount
 * cleanup only runs when the WebViewer unmounts (switching away); closing an
 * already-inactive web tab leaves no mounted component to notice, so the
 * cached hidden webview would leak. Bound once from App.
 */
export function bindWebviewLifecycle(): () => void {
  const stopDownloads = bindDownloads();
  const unsubscribe = useEditorStore.subscribe((state) => {
    if (webviewCache.size === 0) return;
    const live = new Set(state.tabs.map((t) => t.id));
    for (const [tabId, cached] of Array.from(webviewCache)) {
      if (!live.has(tabId)) void closeWebview(tabId, cached.label);
    }
  });
  return () => { unsubscribe(); stopDownloads(); };
}

export function WebViewer(props: EditorProps) {
  if (props.filePath === BROWSER_HOME_URL) return <BrowserHome key={props.tabId} tabId={props.tabId} />;
  return <WebPage key={props.tabId} {...props} />;
}

function WebPage({ filePath: initialUrl, tabId }: EditorProps) {
  // The native view owns subsequent navigation. Updating the saved URL on
  // load must never recreate it or discard its back/forward history.
  const [filePath, setFilePath] = useState(initialUrl);
  const webViewerRef = useRef<HTMLDivElement>(null);
  const webviewLabelRef = useRef<string | null>(null);
  // 10 s timeout — if neither webview://load-finished nor
  // webview://load-failed arrives in time,
  // the page failed to load (DNS error, connection refused, etc.).
  // We hide the native webview and show the HTML error overlay.
  const loadTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Track the label whose load we're waiting for.
  const loadingLabelRef = useRef<string | null>(null);
  const loadedUrl = useRef<string | null>(null);
  // Load outcome recorded by an event; the create path checks it after
  // `create_webview` resolves so an event that raced the IPC return is not lost.
  const settledRef = useRef<Settled | null>(null);
  const [status, setStatus] = useState<WebviewStatus>('loading');
  const [attempt, setAttempt] = useState(0);
  const { t } = useTranslation();
  const toast = useToastStore((s) => s.push);
  const dedicated = tabId.startsWith('wv-agent-');
  const turn = useBrowserTurn((s) => s.turn?.label === tabId ? s.turn : null);
  const [currentUrl, setCurrentUrl] = useState(webviewCache.get(tabId)?.url ?? filePath);
  const canImportChrome = !dedicated && isTauri() && isMacPlatform();
  const promptVisible = useChromeImportStore((s) => s.visible);
  const showPrompt = useChromeImportStore((s) => s.show);

  // Track active tab to hide/show webview
  const activeTabId = useEditorStore((s) => s.activeTabId);
  const isActive = activeTabId === tabId;

  /** Why a reveal is still allowed: the webview belongs to this tab and
   *  component, the tab is still the active one, no hide/close has been
   *  requested since `generation` was captured, and the container is live. */
  const canReveal = useCallback((label: string, generation: number, container: HTMLDivElement) => (
    generation === visibilityGeneration
    && webviewLabelRef.current === label
    && webviewCache.get(tabId)?.label === label
    && container.isConnected
    && useEditorStore.getState().activeTabId === tabId
  ), [tabId]);

  /** Re-check visibility after every await, then show the native webview at
   *  the container's CURRENT rect. Stale reveal requests are dropped. */
  const reveal = useCallback(async (label: string, container: HTMLDivElement, generation: number) => {
    if (!canReveal(label, generation, container)) return;
    let rect = container.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const overlap = await titlebarOverlap();
    if (!canReveal(label, generation, container)) return;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      if (!canReveal(label, generation, container)) return;
      rect = container.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      await invoke('set_webview_position', {
        label,
        x: Math.round(rect.left),
        // `rect.top` is relative to the layout viewport (below the
        // titlebar), but the child is placed in content-view space (origin
        // behind the titlebar). Add the titlebar overlap so the child
        // reaches the true window bottom instead of stopping short.
        y: Math.round(rect.top) + overlap,
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      });
    } catch {}
  }, [canReveal]);

  // A slow probe must never replace a more recent native failure or success.
  const startLoadTimeout = useCallback((label: string) => {
    if (loadTimeoutRef.current) clearTimeout(loadTimeoutRef.current);
    loadingLabelRef.current = label;
    loadTimeoutRef.current = setTimeout(async () => {
      loadTimeoutRef.current = null;
      const pending = () => loadingLabelRef.current === label && settledRef.current === null;
      if (!pending()) return;
      // Before showing an error, check if the webview has visible
      // content — a slow page may have started rendering. If it has
      // content, show it instead of erroring.
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const result = await invoke<string>('check_webview_content', { label });
        const info = JSON.parse(result);
        if (pending() && info?.blank === false) {
          // Page has content — bring it on-screen, if this tab is still active.
          const container = webViewerRef.current;
          if (container) await reveal(label, container, visibilityGeneration);
          if (pending()) setStatus('ready');
          return;
        }
      } catch {
        // The native page did not respond to the probe.
      }
      if (!pending()) return;
      hideWebviewLabel(label);
      setStatus({ error: { code: 'timeout' } });
    }, 10000);
  }, [reveal]);

  // Clear the load timer (page loaded successfully).
  const clearLoadTimeout = useCallback(() => {
    if (loadTimeoutRef.current) {
      clearTimeout(loadTimeoutRef.current);
      loadTimeoutRef.current = null;
    }
  }, []);

  // Icon metadata arrives independently of the load event. Check the live
  // document, not the initial tab URL (which can change through redirects).
  useEffect(() => {
    if (!isTauri()) return;
    const listener = import('@tauri-apps/api/event').then(({ listen }) =>
      listen<{ label: string; url: string; icons: unknown[] }>('webview://favicon', ({ payload }) => {
        if (payload.label !== loadingLabelRef.current || payload.url !== loadedUrl.current || !Array.isArray(payload.icons)) return;
        const webIcons = pageIcons(payload.url, payload.icons);
        useEditorStore.setState(state => ({
          tabs: state.tabs.map(tab => tab.id === tabId ? { ...tab, webIcons } : tab),
        }));
      }),
    ).catch(() => undefined);
    return () => { void listener.then(unlisten => unlisten?.()); };
  }, [tabId]);

  // Listen for webview://load-finished from Rust's on_page_load hook.
  // When the page finishes, bring the webview back on-screen (it was
  // hidden natively during loading so the spinner was visible) and
  // show it.
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    import('@tauri-apps/api/event').then(({ listen }) => {
      listen<{ label: string; url: string }>('webview://load-finished', async (event) => {
        if (event.payload.label !== loadingLabelRef.current) return;
        if (/^https?:\/\//i.test(event.payload.url)) {
          const url = event.payload.url;
          const pageChanged = loadedUrl.current !== url;
          loadedUrl.current = url;
          setCurrentUrl(url);
          if (!dedicated) useBrowserLibrary.getState().visit(url);
          useEditorStore.getState().setWebTabUrl(tabId, url);
          if (pageChanged) {
            const webIcons = pageIcons(url, []);
            useEditorStore.setState(state => ({
              tabs: state.tabs.map(tab => tab.id === tabId ? { ...tab, webIcons } : tab),
            }));
          }
        }
        clearLoadTimeout();
        settledRef.current = 'ready';
        // If creation is still in flight, let it publish 'ready' once the
        // label is attached so the toolbar and Import button enable together.
        if (webviewLabelRef.current !== event.payload.label) return;
        // Bring the webview back on-screen, if this tab is still active.
        const container = webViewerRef.current;
        if (container) await reveal(event.payload.label, container, visibilityGeneration);
        if (loadingLabelRef.current === event.payload.label && settledRef.current === 'ready') {
          setStatus('ready');
        }
      }).then((fn) => { unlisten = fn; });
    }).catch(() => {});
    return () => { unlisten?.(); };
  }, [clearLoadTimeout, reveal, tabId, dedicated]);

  // Surface real navigation failures (macOS hooks in webview_macos.rs):
  // certificate errors, DNS / connection errors, instead of the generic
  // timeout error.
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    import('@tauri-apps/api/event').then(({ listen }) => {
      listen<{ label: string; code: string; message?: string }>('webview://load-failed', (event) => {
        if (event.payload.label !== loadingLabelRef.current) return;
        clearLoadTimeout();
        hideWebviewLabel(event.payload.label);
        const settled: Settled = {
          error: {
            code: normalizeFailureCode(event.payload.code),
            detail: event.payload.message,
          },
        };
        settledRef.current = settled;
        if (webviewLabelRef.current === event.payload.label) setStatus(settled);
      }).then((fn) => { unlisten = fn; });
    }).catch(() => {});
    return () => { unlisten?.(); };
  }, [clearLoadTimeout]);

  const syncPosition = useCallback(async () => {
    const container = webViewerRef.current;
    const label = webviewLabelRef.current;
    if (!container || !label) return;
    // Capture the generation at request time: a hide/close issued while the
    // rect/overlap lookups are in flight must win over this show.
    await reveal(label, container, visibilityGeneration);
  }, [reveal]);

  useEffect(() => {
    if (!isTauri() || !filePath) return;

    // Check if we already have a webview for this tab
    const cached = webviewCache.get(tabId);
    if (cached) {
      // Reuse existing webview
      webviewLabelRef.current = cached.label;
      loadingLabelRef.current = cached.label;
      allWebviewLabels.add(cached.label);
      // The ready effect will reposition this child once layout settles.
      // A failed page must stay hidden across tab switches.
      hideWebviewLabel(cached.label);
      setStatus(cached.error ? { error: cached.error } : 'ready');
      return () => {
        loadingLabelRef.current = null;
        // Hide the reused webview on unmount (tab switch).
        const label = webviewLabelRef.current;
        if (label) {
          hideWebviewLabel(label);
          webviewLabelRef.current = null;
        }
      };
    }

    loadingLabelRef.current = null;
    loadedUrl.current = null;
    settledRef.current = null;
    setStatus('loading');

    try {
      const parsed = new URL(filePath);
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('bad protocol');
    } catch {
      loadingLabelRef.current = null;
      setStatus({ error: { code: 'invalid_url' } });
      return;
    }

    const timer = setTimeout(async () => {
      try {
        // Wait for the container to have non-zero size before creating the
        // webview — at mount the tab layout may not be ready yet (0×0), and
        // bailing silently left the spinner stuck on "正在连接…".
        let container = webViewerRef.current;
        if (!container) return;
        let rect = container.getBoundingClientRect();
        let waited = 0;
        while ((rect.width === 0 || rect.height === 0) && waited < 2000) {
          await new Promise((r) => setTimeout(r, 50));
          waited += 50;
          container = webViewerRef.current;
          if (!container) return; // unmounted during wait
          rect = container.getBoundingClientRect();
        }
        if (rect.width === 0 || rect.height === 0) return; // genuinely hidden; give up silently
        // The user may have switched away/closed the tab while we waited for
        // layout; never create a native page for an inactive viewer.
        if (!webViewerRef.current || useEditorStore.getState().activeTabId !== tabId) return;

        const label = dedicated ? tabId : `wv-${crypto.randomUUID()}`;
        const userAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';

        const overlap = await titlebarOverlap();
        if (!webViewerRef.current || useEditorStore.getState().activeTabId !== tabId) return;
        loadingLabelRef.current = label;
        settledRef.current = null;
        try {
          await invokeApp('create_webview', {
            label,
            url: filePath,
            x: Math.round(rect.left),
            // `rect.top` is layout-viewport-relative; add the titlebar overlap
            // so the initial frame matches content-view space (origin behind
            // the titlebar). See titlebarOverlap for the coordinate rationale.
            y: Math.round(rect.top) + overlap,
            width: Math.round(rect.width),
            height: Math.round(rect.height),
            userAgent,
          });
        } catch (err) {
          if (loadingLabelRef.current !== label) return;
          loadingLabelRef.current = null;
          throw err;
        }

        // The tab may have been closed, or another viewer may have created a
        // webview for it, while this one was being created.
        if (loadingLabelRef.current !== label || !useEditorStore.getState().tabs.some((t) => t.id === tabId) || webviewCache.has(tabId)) {
          void closeWebview(tabId, label);
          return;
        }
        webviewLabelRef.current = label;
        allWebviewLabels.add(label);
        // Cache the webview for this tab
        webviewCache.set(tabId, { label, url: filePath });
        // The load may have settled while `create_webview` was in flight.
        const settled = settledRef.current;
        if (settled) {
          if (typeof settled === 'object') hideWebviewLabel(label);
          setStatus(settled);
          if (settled === 'ready' && webViewerRef.current) {
            void reveal(label, webViewerRef.current, visibilityGeneration);
          }
          return;
        }
        // Keep the webview hidden while loading so the HTML spinner
        // (z-10) is visible — native WKWebView renders above all DOM.
        // On load-finished the listener brings it back + sets 'ready'.
        // On timeout (10 s) the listener hides it + shows error page.
        hideWebviewLabel(label);
        if (webViewerRef.current) {
          setStatus('loading');
          startLoadTimeout(label);
        }
      } catch (err) {
        const detail = err instanceof AppInvocationError ? err.detail : String(err);
        setStatus({ error: { code: 'unknown', detail } });
      }
    }, 150);

    return () => {
      clearTimeout(timer);
      clearLoadTimeout();
      loadingLabelRef.current = null;
      // Hide webview when component unmounts (e.g., switching tabs)
      const label = webviewLabelRef.current;
      if (label) {
        hideWebviewLabel(label);
        webviewLabelRef.current = null;
      }
    };
  }, [filePath, tabId, attempt, reveal, startLoadTimeout, clearLoadTimeout, dedicated]);

  useEffect(() => {
    const cached = webviewCache.get(tabId);
    if (turn && !turn.stopping && typeof status === 'object') void endBrowserTurn(tabId);
    if (!cached || cached.label !== webviewLabelRef.current) return;
    cached.url = currentUrl;
    if (typeof status === 'object') cached.error = status.error;
    if (status === 'ready') delete cached.error;
    if (turn && !turn.stopping && isActive && status === 'ready') {
      void invokeApp('browser_page_ready', { label: tabId }).catch(() => endBrowserTurn(tabId));
    }
  }, [status, tabId, currentUrl, turn, isActive]);

  const retry = () => {
    const cached = webviewCache.get(tabId);
    if (cached) void closeWebview(tabId, cached.label);
    setFilePath(currentUrl);
    setAttempt((value) => value + 1);
  };

  const submitAddress = async (url: string) => {
    if (turn) return;
    const label = webviewLabelRef.current;
    if (!label) {
      setCurrentUrl(url);
      setFilePath(url);
      setAttempt(value => value + 1);
      useEditorStore.getState().setWebTabUrl(tabId, url);
      return;
    }
    loadedUrl.current = null;
    settledRef.current = null;
    setStatus('loading');
    setCurrentUrl(url);
    void hideWebviewLabel(label);
    startLoadTimeout(label);
    try {
      await invokeApp('load_url_webview', { label, url });
    } catch {
      if (loadingLabelRef.current !== label || settledRef.current !== null) return;
      clearLoadTimeout();
      setStatus({ error: { code: 'unknown', detail: t('browser:navigateFailed') } });
    }
  };

  useEffect(() => {
    // Resizing the banner must not reveal a loading or failed native page.
    if (!isTauri() || status !== 'ready') return;
    const container = webViewerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(() => { syncPosition(); });
    observer.observe(container);
    return () => observer.disconnect();
  }, [status, syncPosition]);

  // Clean up webview only when tab is actually closed (not just switched away)
  useEffect(() => {
    return () => {
      const cached = webviewCache.get(tabId);
      if (cached && isTauri()) {
        // Only close the webview if the tab no longer exists in the store
        // (i.e., the tab was closed, not just switched away from)
        const tabStillExists = useEditorStore.getState().tabs.some(t => t.id === tabId);
        if (!tabStillExists) {
          void closeWebview(tabId, cached.label);
        }
      }
    };
  }, [tabId]);

  // Show webview when active - hide_all_webviews in WorkArea handles hiding
  useEffect(() => {
    if (!isTauri() || !isActive) return;
    const label = webviewLabelRef.current;
    if (!label || status !== 'ready') return;

    // Wait for layout to be ready, then sync position to show webview
    const timer = setTimeout(() => {
      syncPosition();
    }, 100);

    return () => clearTimeout(timer);
  }, [isActive, status, syncPosition]);

  // Re-show the active webview after an HTML overlay that hid it closes.
  useEffect(() => {
    if (!isTauri()) return;
    const onOverlayClosed = () => {
      if (isActive && webviewLabelRef.current && status === 'ready') {
        syncPosition();
      }
    };
    window.addEventListener('folyn:overlay-closed', onOverlayClosed);
    return () => window.removeEventListener('folyn:overlay-closed', onOverlayClosed);
  }, [isActive, status, syncPosition]);

  const navigate = (action: 'back' | 'forward' | 'reload') => {
    const label = webviewLabelRef.current;
    if (!label) return;
    import('@tauri-apps/api/core').then(({ invoke }) => {
      invoke('navigate_webview', { label, action }).catch(() => {});
    });
  };

  const syncChrome = async () => {
    const label = webviewLabelRef.current;
    const prompt = useChromeImportStore.getState();
    if (!canImportChrome || !label || prompt.busy) return;
    prompt.begin();
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const result = await invoke<{ imported: number; applied: number; skipped: number }>(
        'sync_chrome_cookies',
        { label },
      );
      prompt.dismiss();
      toast(t('browser:syncChromeDone', { count: result.imported }));
    } catch (err) {
      prompt.fail(err instanceof Error ? err.message : String(err));
    }
  };

  const openExternal = () => {
    if (isTauri()) {
      import('@tauri-apps/plugin-shell').then(({ open }) => { open(currentUrl); });
    } else {
      window.open(currentUrl, '_blank', 'noopener,noreferrer');
    }
  };

  const [copied, setCopied] = useState(false);
  const copyUrl = useCallback(() => {
    navigator.clipboard.writeText(currentUrl).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }, [currentUrl]);

  return (
    <div className="web-viewer-container flex-1 flex flex-col bg-surf overflow-hidden relative">
      <div className="web-viewer-bar flex items-center gap-1.5 py-1 px-2 bg-panel border-b border-brd shrink-0">
        {isTauri() && webviewLabelRef.current && (
          <>
            <button className="web-viewer-nav-btn flex items-center justify-center w-[26px] h-[26px] border-none rounded-[5px] bg-transparent text-t2 cursor-pointer shrink-0 transition-all duration-150 hover:bg-hov hover:text-t1" title="后退" onClick={() => navigate('back')}>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
                <path d="M10 3L5 8l5 5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <button className="web-viewer-nav-btn flex items-center justify-center w-[26px] h-[26px] border-none rounded-[5px] bg-transparent text-t2 cursor-pointer shrink-0 transition-all duration-150 hover:bg-hov hover:text-t1" title="前进" onClick={() => navigate('forward')}>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
                <path d="M6 3l5 5-5 5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <button className="web-viewer-nav-btn flex items-center justify-center w-[26px] h-[26px] border-none rounded-[5px] bg-transparent text-t2 cursor-pointer shrink-0 transition-all duration-150 hover:bg-hov hover:text-t1" title="重新加载" onClick={() => typeof status === 'object' ? retry() : navigate('reload')}>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" strokeLinecap="round" />
                <path d="M13.5 2.5v3h-3" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            {canImportChrome && !promptVisible && (
              <button
                type="button"
                className="web-viewer-nav-btn flex items-center justify-center w-[26px] h-[26px] border-none rounded-[5px] bg-transparent cursor-pointer shrink-0 hover:bg-hov"
                title={t('browser:importCookies')}
                aria-label={t('browser:importCookies')}
                onClick={showPrompt}
              >
                <img src={chromeIcon} alt="" className="h-4 w-4" />
              </button>
            )}
          </>
        )}
        <BrowserAddress url={currentUrl} readOnly={!!turn || status === 'loading'} onNavigate={submitAddress} />
        <button
          className="flex items-center justify-center w-7 h-[26px] border-none rounded-[5px] bg-transparent text-t2 cursor-pointer shrink-0 transition-all duration-150 hover:bg-hov hover:text-t1"
          title={copied ? '已复制' : '复制链接'}
          onClick={copyUrl}
        >
          {copied ? (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M3 8l3.5 3.5L13 4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ) : (
            <Copy size={14} />
          )}
        </button>
        <button className="web-viewer-open-btn flex items-center justify-center w-7 h-[26px] border-none rounded-[5px] bg-transparent text-t2 cursor-pointer shrink-0 transition-all duration-150 hover:bg-hov hover:text-t1" title="在外部浏览器打开" onClick={openExternal}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M12 9v4a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h4" />
            <path d="M9 2h5v5" />
            <line x1="14" y1="2" x2="7" y2="9" />
          </svg>
        </button>
        {!dedicated && (
          <PageMenu tabId={tabId} titlebarOverlap={titlebarOverlap} url={status === 'ready' ? currentUrl : undefined} onNavigate={submitAddress}
            onImportChrome={canImportChrome ? showPrompt : undefined} />
        )}
      </div>

      {dedicated && (
        <div role="status" className="flex shrink-0 items-center gap-2 px-3 py-1.5 border-b border-brd bg-panel text-xs text-t2">
          <span className={`h-2 w-2 shrink-0 rounded-full ${turn ? 'bg-acc' : 'bg-t3'}`} />
          <span className="min-w-0 flex-1 truncate">{t(turn ? 'browser:controlling' : 'browser:manual')}</span>
          {turn && (
            <button type="button" disabled={turn.stopping} onClick={() => void endBrowserTurn(tabId)}
              className="inline-flex items-center gap-1.5 shrink-0 rounded-md bg-acc px-3 py-1.5 text-white font-medium hover:opacity-90 disabled:opacity-50">
              <Hand size={14} />{t('browser:takeOver')}
            </button>
          )}
        </div>
      )}
      {canImportChrome && promptVisible && (
        <ChromeImportBanner ready={status === 'ready' && !!webviewLabelRef.current} onImport={syncChrome} />
      )}

      <div ref={webViewerRef} className="web-viewer-body flex-1 relative">
        {status === 'loading' && (
          <div className="web-viewer-status absolute inset-0 flex flex-col items-center justify-center gap-3 bg-surf z-10 text-t2">
            <div className="web-viewer-spinner w-7 h-7 rounded-full border-[2.5px] border-brd border-t-acc animate-spin" />
            <span>正在连接…</span>
          </div>
        )}

        {typeof status === 'object' && (() => {
          const { code, detail } = status.error;
          const info = {
            invalid_url: { title: '无效的网址', desc: `"${filePath}" 不是一个有效的网址，请检查拼写是否正确。` },
            tls: { title: t('browser:tlsTitle'), desc: t('browser:tlsHint') },
            network: { title: '页面无法打开', desc: '无法连接到该网站，请检查网络连接或网址是否正确。' },
            timeout: { title: t('browser:timeoutTitle'), desc: t('browser:timeoutHint') },
            unknown: { title: '页面无法打开', desc: detail || t('browser:loadFailed') },
          }[code];
          return (
            <div className="web-viewer-status web-viewer-error absolute inset-0 flex flex-col items-center justify-center gap-2 overflow-auto px-3 bg-surf z-10 text-t2">
              <svg width="52" height="52" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2" className="text-t3 mb-1 opacity-85">
                <circle cx="12" cy="12" r="10" />
                <path d="M12 2a14.5 14.5 0 0 1 0 20M12 2a14.5 14.5 0 0 0 0 20M2 12h20" />
                <line x1="4.5" y1="4.5" x2="19.5" y2="19.5" strokeWidth="1.8" stroke="#e05252" />
              </svg>
              <p className="text-[15px] font-semibold text-t1 m-0">{info.title}</p>
              <p className="text-[13px] text-t2 m-0 text-center max-w-[320px] break-words leading-relaxed">{info.desc}</p>
              {detail && detail !== info.desc && (
                <p className="text-xs text-t3 m-0 text-center max-w-[340px] break-words">{detail}</p>
              )}
              <div className="text-[11px] font-mono text-t3 bg-bg border border-brd rounded-[5px] py-[3px] px-2.5 max-w-[340px] overflow-hidden text-ellipsis whitespace-nowrap mt-0.5">{currentUrl}</div>
              {code !== 'invalid_url' && (
                <button type="button" className="mt-2 rounded-[7px] border border-brd bg-panel px-5 py-2 text-[13px] text-t1 hover:bg-hov" onClick={retry}>
                  {t('common:common.retry')}
                </button>
              )}
              <button className="flex items-center gap-1.5 mt-2 py-2 px-5 rounded-[7px] border-none bg-acc text-white text-[13px] font-medium cursor-pointer transition-[opacity,transform] duration-150 hover:opacity-[.88] active:scale-[.97]" onClick={openExternal}>
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                  <path d="M12 9v4a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h4" />
                  <path d="M9 2h5v5" />
                  <line x1="14" y1="2" x2="7" y2="9" />
                </svg>
                在外部浏览器打开
              </button>
            </div>
          );
        })()}
      </div>
    </div>
  );
}
