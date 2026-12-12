import { useEffect, useRef, useState, useCallback } from 'react';
import { Topbar } from './components/shell/Topbar';
import { ActivityBar } from './components/shell/ActivityBar';
import { Sidebar } from './components/sidebar/Sidebar';
import { EditorContent } from './components/work-area/EditorContent';
import { StatusBar } from './components/shell/StatusBar';
import { ToastHost } from './components/shell/ToastHost';
import { GlobalSearchPanel } from './components/search/GlobalSearchPanel';
import { CommandPalette } from './components/shell/CommandPalette';
import { RecentWindowsPanel } from './components/shell/RecentWindowsPanel';
import { ConsentModal } from '@/components/settings/ConsentModal';

import { SettingsPage } from './components/pages/SettingsPage';
import { VaultPage } from './components/pages/VaultPage';
import { TranslationPanel } from './components/translation/TranslationPanel';
import { ActivityPage } from './components/activity/ActivityPage';
import { ExtensionPageView } from './components/shell/ExtensionPageView';
import { useEditorPrefsStore } from '@/store/editorPrefsStore';
import { useTheme } from './hooks/useTheme';
import { useDisableAutoCapitalize } from './hooks/useDisableAutoCapitalize';
import { useScreenWakeRelayout } from './hooks/useScreenWakeRelayout';
import { useIsMobile } from './hooks/useIsMobile';
import { useGlobalShortcuts } from './hooks/useGlobalShortcuts';
import { useOsFileDragDrop } from './hooks/useOsFileDragDrop';
import { useOsFilePasteImport } from './hooks/useOsFilePasteImport';
import { useImportFlowStore } from '@/store/importFlowStore';
import { usePersistOnClose } from './hooks/usePersistOnClose';
import { WindowHostChrome } from './components/shell/MainWindowChrome';
import { installExternalLinkInterceptor } from './services/externalLinks';
import { registerBuiltinExtensionHost } from './services/extension-host/registerBuiltinExtensionHost';
import { useNavStore } from './store/navStore';
import { useAppearanceStore } from './store/appearanceStore';
import { useEditorViewStateStore } from './store/editorViewState';
import { useExtensionFileViewStore } from '@/store/extensionFileViewStore';
import { bindDocLinkHistory } from '@/store/docLinkHistory';
import { PresentationOverlay } from '@/components/work-area/PresentationOverlay';
import { AssetResolverContext } from '@/components/file-types/markdown/assetResolver';
import { useVaultStore } from './store/vaultStore';
import { initExternalFileWatcher } from './utils/fileWatcher';
import { settingsLoadDone, loadSettings, resolveSettingsLoadDone, hydrateAllStores } from './store/settingsPersistence';
import { useEditorStore } from './store/editorStore';
import { getWebviewLabels } from './components/file-types/web/WebViewer';
import * as editorIoService from './services/editorIoService';
import { registerEditorFileChangeApplier } from './services/fileChangeApplier';
import { PasteConflictDialog } from '@/components/editor/PasteConflictDialog';
import { MoveDialog } from '@/components/sidebar/SidebarActions';
import { loadAiSessionsForVault } from './store/aiStore';
import { registerBuiltinExtensions } from '@folyn/container-extensions';
import { registerBuiltinCommands } from './services/commandRegistry';
import { registerBuiltinPanels } from './services/registerBuiltinPanels';
import { registerBuiltinCodeContributions } from './services/registerBuiltinCodeContributions';
import { registerBuiltinExporters } from './services/export/exporterRegistry';
import { isTauri } from "@/utils/platform";
import { useLocaleStore } from '@/store/localeStore';
import {
  bindSession,
  startSessionActivityTracking,
  markVaultKnown,
  isResearchWindow,
  getBoundSessionName,
  setOwnWindowTitle,
} from './services/windowSessionService';

registerBuiltinExtensions();
registerBuiltinCodeContributions();
registerBuiltinExporters();
// Seed the command palette's static commands (actions + panels/modes) once at
// startup. File commands are sourced dynamically from the live vault tree.
registerBuiltinCommands();
// Register the 3 built-in sidebar panels (files/wiki/calendar)
// into featurePanelStore + wire visibility/active-panel sync. ActivityBar and
// Sidebar are data-driven off the store; this must run before they mount.
// (Extension panels arrive later via featureAdapter — PR3.)
registerBuiltinPanels();
// Wire the extension-host API/context hooks + sandbox/trusted loaders once at
// module-eval time (app-lifetime singletons).
registerBuiltinExtensionHost();

export default function App() {
  useTheme();
  useDisableAutoCapitalize();
  useScreenWakeRelayout();

  useEffect(() => installExternalLinkInterceptor(), []);
  useEffect(bindDocLinkHistory, []);

  // Expose the configured tab size to CSS: rendered code blocks (preview,
  // knowledge, extensions) must indent tabs like the editor does. Browsers
  // default `tab-size` to 8.
  const tabSize = useEditorPrefsStore((s) => s.tabSize);
  useEffect(() => {
    document.documentElement.style.setProperty('--editor-tab-size', String(tabSize));
  }, [tabSize]);

  // ── Hydrate persisted settings on mount ──
  // loadSettings() reads every registered store's slice from disk and
  // hydrates the Zustand stores. Must run AFTER the component mounts so
  // that all module-level code (including registerPersistSlice calls) has
  // finished evaluating — otherwise SLICES is still [] and no store gets
  // hydrated. The promise returned by resolveSettingsLoadDone() unblocks
  // every effect that awaits settingsLoadDone, including the pet-icon
  // library reconcile in usePetHostBridge and the vault initializer below.
  useEffect(() => {
    loadSettings().then(() => resolveSettingsLoadDone());
  }, []);

  const isMobile = useIsMobile();
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const activePanel = useEditorStore((s) => s.activePanel);
  const setActivePanel = useEditorStore((s) => s.setActivePanel);
  const setCurrentPage = useNavStore((s) => s.setCurrentPage);

  // 切换 activity 面板时同时回到 editor 页（从其他页点面板按钮可返回），
  // 并展开侧边栏（若之前被隐藏）。
  const handlePanelChange = useCallback(
    (panel: typeof activePanel) => {
      setActivePanel(panel);
      setCurrentPage('editor');
      setSidebarCollapsed(false);
    },
    [setActivePanel, setCurrentPage],
  );

  const toggleMobileSidebar = useCallback(() => {
    setMobileSidebarOpen((prev) => !prev);
  }, []);

  const closeMobileSidebar = useCallback(() => {
    setMobileSidebarOpen(false);
  }, []);

  const currentPage = useNavStore((state) => state.currentPage);
  const showStatusBar = useAppearanceStore((state) => state.showStatusBar);
  const fontSize = useAppearanceStore((state) => state.fontSize);
  const focusMode = useEditorViewStateStore((state) => state.focusMode);
  // Pages where focus mode hides the shell chrome: the editor, and extension
  // pages (which read `env.focusMode` to hide their own panels).
  const focusablePage = currentPage === 'editor' || currentPage.startsWith('ext:');
  // Markdown an extension page asked to present (api.fileView.present).
  const extensionPresenting = useExtensionFileViewStore((state) => state.presenting);
  // enable*Panel flags are no longer read here post-PR2 — the visibility +
  // active-panel fallback logic moved into registerBuiltinPanels (one general
  // rule: if the active panel becomes invisible, re-route to 'files').

  // ponytail: showAiPanel is a launch-time auto-expand preference, NOT a
  // mount gate. Seed aiPanelVisible once from showAiPanel so "默认显示 AI
  // 面板" works on launch without preventing the user from opening the panel
  // manually when the setting is off.
  //
  // MUST await settingsLoadDone: appearanceStore.showAiPanel is the DEFAULT
  // (true) until the persisted blob hydrates. Reading it before hydration
  // resolves always yields true, so a user with showAiPanel=false would
  // still see the panel auto-open.
  //
  // NO ref guard: React 18 StrictMode (main.tsx:91) double-mounts effects.
  // A ref guard would short-circuit the second mount while the first mount's
  // `.then` is still in flight, and the first mount's `cancelled` flag
  // (flipped by its cleanup) would skip the setState — neither mount seeds.
  // Mirrors the canonical teardown-races-await pattern (see
  // useVoiceGlobalHotkey — voice hotkey). The redundant setState on the
  // second mount is idempotent.
  useEffect(() => {
    let cancelled = false;
    settingsLoadDone.then(() => {
      if (cancelled) return;
      useEditorViewStateStore.setState({
        aiPanelVisible: useAppearanceStore.getState().showAiPanel,
      });
    });
    return () => { cancelled = true; };
  }, []);

  // ponytail: push fileTree + currentVault to secondary Tauri windows —
  // （已移入 MainWindowChrome —— 研究窗口也是 secondary window，不广播）

  // ── Mirror secondary-window state changes into the main window's stores ──
  // Secondary Tauri windows (pet-panel's pin toggle, pet-menu, etc.) hold
  // their own store instances; their setters call `persist()` → broadcast
  // `pet://settings-updated`. But the main window NEVER hydrated from that
  // broadcast — it only ANSWERED `pet://settings-request` with its own
  // (stale) state. So a pin toggle in pet-panel updated pet-panel's store +
  // broadcast, but the main window's store stayed on the pre-toggle value;
  // `collectPersistedBlob()` (used by the settings-request reply AND the
  // on-quit `persistNow()` flush) returned the stale value, and on restart
  // the pin was lost. Listening here keeps the main window's stores in sync
  // so its on-quit flush writes the latest secondary-window state to disk.
  // Other secondary windows already listen on the same channel (PetApp,
  // PetBubbleApp, etc.); the main window was the missing listener.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    settingsLoadDone.then(() => {
      if (cancelled) return;
      void (async () => {
        const { listen } = await import('@tauri-apps/api/event');
        unlisten = await listen<Record<string, unknown>>(
          'pet://settings-updated',
          (event) => {
            if (event.payload) hydrateAllStores(event.payload);
          },
        );
      })();
    });
    return () => { cancelled = true; unlisten?.(); };
  }, []);

  // ── Vault initialization ──
  const vaultInitialized = useRef(false);

  useEffect(() => {
    if (vaultInitialized.current) return;
    vaultInitialized.current = true;

    const initializeVault = async () => {
      // ponytail: register the editor-layer FileChangeApplier BEFORE any AI
      // flow could fire addFileChange. aiStore.addFileChange no-ops if the
      // applier slot is null, so ordering just needs this before the first
      // user/AI action — here at init is the safe earliest point.
      registerEditorFileChangeApplier();

      // Gate vault init on settings hydration — refreshFileTree reads
      // appearanceStore.excludePatterns to filter the tree, and without this
      // await it races against loadSettings(): the per-slice refactor reads
      // 10 files sequentially (~10-50ms on SSD), wide enough for refresh to
      // land before hydration restores user-hidden folders. Same pattern as
      // usePetHostBridge (which awaits this before reading petStore).
      await settingsLoadDone;

      // spec 6.3–6.5 多窗口：绑定本窗口会话（主窗口接管最近活跃会话，
      // 研究窗口从路由 hash 读取）。必须在 restoreOpenTabs 之前 ——
      // editorPersistence 的标签页键按会话 id 生成。顺带启动会话活动
      // 追踪（tabCount/lastDoc/lastActiveAt 写入最近窗口索引）。
      await bindSession();
      // 研究窗口标识（Topbar badge）：绑定后把会话名发布到视图状态，
      // Topbar 订阅渲染——主窗/研究窗一眼可辨。仅研究窗口：主窗口冷启动
      // 会「接管」最近活跃会话（spec 6.5，复用其标签页），但主窗口就
      // 是主窗口，不展示研究会话名。窗口原生标题同理只对研究窗生效。
      const boundSessionName = isResearchWindow() ? getBoundSessionName() : null;
      useEditorViewStateStore.getState().setSessionLabel(boundSessionName);
      if (boundSessionName) {
        // 研究窗口把会话名同步到原生标题：任务栏/调度中心/Mission Control
        // 里主窗与研究窗一眼可辨（创建窗时 Rust 已带 title，这里覆盖冷启动
        // 恢复/标题被系统重置的情况，改名后亦由 Topbar 走同一路径）。
        void setOwnWindowTitle(boundSessionName);
      }
      startSessionActivityTracking();

      await useVaultStore.getState().initVault();
      const boundVaultId = useVaultStore.getState().activeVaultId;
      if (boundVaultId) {
        void markVaultKnown(boundVaultId);
      }

      // External (non-vault) tabs need per-file watches — the vault-root
      // watcher never sees them. Must run before restoreOpenTabs so restored
      // external tabs get watched; later opens are handled by the subscription.
      await initExternalFileWatcher();

      await loadAiSessionsForVault();
      await editorIoService.restoreOpenTabs();

      // 新窗口不复制旧窗口的标签页（spec 6.3）——研究窗口保持空状态，
      // 不自动打开 vault 首文件；主窗口保留首启时的兜底行为。
      if (!isResearchWindow()) {
        const { fileTree } = useVaultStore.getState();
        const { tabs } = useEditorStore.getState();
        if (tabs.length === 0 && fileTree.length > 0) {
          const firstFile = fileTree.find((entry) => entry.type === 'file');
          if (firstFile) {
            await editorIoService.openFile(firstFile.path, firstFile.name);
          }
        }
      }
    };
    initializeVault();
  }, []);

  // ── 研究窗口自显示（spec 6.3）──
  // Rust 创建研究窗口时 visible:false（避免 webview 加载期间的白屏闪烁），
  // 前端挂载完成后自己 show + focus。失败静默（jsdom 无 Tauri）。
  useEffect(() => {
    if (!isTauri() || !isResearchWindow()) return;
    let cancelled = false;
    (async () => {
      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        if (cancelled) return;
        await getCurrentWindow().show();
        await getCurrentWindow().setFocus();
      } catch {
        /* 非致命 */
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // ── Hide all native webviews when leaving the editor page ──
  useEffect(() => {
    if (currentPage !== 'editor') {
      // Focus mode belongs to the editor page and to extension pages that show
      // files; leaving for any other page exits it so its chrome is visible.
      if (!currentPage.startsWith('ext:') && useExtensionFileViewStore.getState().presenting) {
        useExtensionFileViewStore.getState().setPresenting(null);
      }
      if (!currentPage.startsWith('ext:') && useEditorViewStateStore.getState().focusMode) {
        useEditorViewStateStore.getState().setFocusMode(false);
      }
      if (isTauri()) {
        const labels = getWebviewLabels();
        import('@tauri-apps/api/core').then(({ invoke }) => {
          invoke('hide_all_webviews', { labels }).catch(() => {});
        });
      }
    }
  }, [currentPage]);

  // ── Focus mode: hide the desktop-pet window, restore on exit ──
  // The pet is a separate native window (label "pet"). Focus mode hides it
  // (along with every other chrome) so only the editor/preview remains. We
  // capture the pet's visibility at enter-time so exiting restores the prior
  // state rather than forcing it on/off. Uses WebviewWindow.getByLabel so
  // the user's petModeEnabled preference is never touched (toggle_pet_mode
  // would flip the persisted setting).
  const petVisibleBeforeFocusRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (!isTauri()) return;
    if (currentPage !== 'editor' && !currentPage.startsWith('ext:')) return;
    (async () => {
      const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
      const pet = await WebviewWindow.getByLabel('pet');
      if (!pet) return;
      if (focusMode) {
        try {
          const visible = await pet.isVisible();
          petVisibleBeforeFocusRef.current = visible;
          if (visible) await pet.hide();
        } catch {
          petVisibleBeforeFocusRef.current = null;
        }
      } else {
        if (petVisibleBeforeFocusRef.current === true) {
          try { await pet.show(); } catch { /* non-fatal */ }
        }
        petVisibleBeforeFocusRef.current = null;
      }
    })();
  }, [focusMode, currentPage]);

  // ── Extension host hydration + live install/approve/uninstall sync ──
  // （已移入 MainWindowChrome —— 主窗口专属，研究窗口不重复注册）
  // ── Global shortcuts (Cmd+S, search, focus mode, palette, …) ──
  useGlobalShortcuts();

  // ponytail: on Tauri startup, push the persisted locale to Rust so the
  // macOS app menu bar (built with locale="en" at app boot before JS
  // started) rebuilds with the user's actual language. Fire-and-forget;
  // a rebuild failure leaves the English menu visible, not a crash. The
  // localeStore's `hydrate` already calls `syncAppMenuLocale` — invoking
  // it here also re-applies i18n if module-load order left a stale state.
  useEffect(() => {
    if (!isTauri()) return;
    useLocaleStore.getState().hydrate();
  }, []);

  // ── Tray icon: sync Rust-side with the persisted `showTrayIcon` flag ──
  // （已移入 MainWindowChrome）

  // ── OS file drag-and-drop onto the window ──
  const { fileDragActive } = useOsFileDragDrop();

  // ── OS file paste (Finder Cmd+C → Folyn Cmd+V) + shared import flow ──
  useOsFilePasteImport();
  const pickerVisible = useImportFlowStore((s) => s.pickerVisible);
  const pickerFileTree = useImportFlowStore((s) => s.pickerFileTree);
  const onPickerConfirm = useImportFlowStore((s) => s.onPickerConfirm);
  const onPickerCancel = useImportFlowStore((s) => s.onPickerCancel);
  const conflictFile = useImportFlowStore((s) => s.conflictFile);
  const conflictRemaining = useImportFlowStore((s) => s.conflictRemaining);
  const onConflictResolve = useImportFlowStore((s) => s.onConflictResolve);

  // ── OS "Open With" / file-association launch ──（已移入 MainWindowChrome）

  // ── Flush persisted settings before the window closes ──
  usePersistOnClose();

  return (
    <div className="shell flex flex-col h-dvh" style={{ '--ui-font-size': `${fontSize}px` } as any}>
      <WindowHostChrome />
      {!(focusMode && focusablePage) && (
        <Topbar isMobile={isMobile} onToggleSidebar={toggleMobileSidebar} />
      )}

      {fileDragActive && (
        <div
          className="fixed inset-0 z-[9999] flex items-center justify-center pointer-events-none bg-black/40 backdrop-blur-sm"
        >
          <div className="px-6 py-4 rounded-xl border-2 border-dashed border-[var(--acc,#3b82f6)] bg-[var(--bg,#fff)] text-[var(--fg,#111)] text-base font-medium shadow-lg">
            松开以打开文件或文件夹 / Drop to open
          </div>
        </div>
      )}

      {currentPage === 'editor' && (
        <>
          <div className="body-row flex-1 flex overflow-hidden">
            {!isMobile && !focusMode && <ActivityBar activePanel={activePanel} onPanelChange={handlePanelChange} />}
            {isMobile && mobileSidebarOpen && (
              <div className="mobile-sidebar-overlay" onClick={closeMobileSidebar} />
            )}
            {/* The file bar is a full-height sibling of the editor column so
                it keeps showing the file tree while the terminal occupies
                only the space below the editor content. In focus mode the
                sidebar is hidden so only the editor/preview remains. */}
            {!focusMode && (
              <div className={`sidebar-wrapper ${isMobile ? 'mobile' : ''} ${mobileSidebarOpen ? 'open' : ''}`}>
                <Sidebar
                  collapsed={sidebarCollapsed}
                  onCollapsedChange={setSidebarCollapsed}
                  onFileSelect={isMobile ? closeMobileSidebar : undefined}
                />
              </div>
            )}
            <EditorContent hideRightDock={focusMode} />
          </div>
        </>
      )}

      {currentPage === 'vault' && (
        <div className="body-row flex-1 flex overflow-hidden">
          <VaultPage />
        </div>
      )}

      {currentPage === 'settings' && (
        <div className="body-row flex-1 flex overflow-hidden">
          <SettingsPage />
        </div>
      )}

      {currentPage === 'activity' && (
        <div className="body-row flex-1 flex overflow-hidden">
          {!isMobile && <ActivityBar activePanel={activePanel} onPanelChange={handlePanelChange} />}
          <ActivityPage />
        </div>
      )}

      {currentPage === 'translation' && (
        <div className="body-row flex-1 flex overflow-hidden">
          {!isMobile && <ActivityBar activePanel={activePanel} onPanelChange={handlePanelChange} />}
          <TranslationPanel />
        </div>
      )}

      {currentPage.startsWith('ext:') && (
        <div className="body-row flex-1 flex overflow-hidden">
          {!isMobile && !focusMode && <ActivityBar activePanel={activePanel} onPanelChange={handlePanelChange} />}
          <ExtensionPageView />
        </div>
      )}
      {currentPage.startsWith('ext:') && extensionPresenting && (
        <AssetResolverContext.Provider value={extensionPresenting.resolveAsset ?? null}>
          <PresentationOverlay
            content={extensionPresenting.content}
            filePath={extensionPresenting.path}
            vaultRoot=""
            onExit={() => useExtensionFileViewStore.getState().setPresenting(null)}
          />
        </AssetResolverContext.Provider>
      )}

      {showStatusBar && !(focusMode && focusablePage) && <StatusBar />}
      <ToastHost />
      {pickerVisible && (
        <MoveDialog
          sources={[]}
          fileTree={pickerFileTree}
          mode="copy"
          onCancel={onPickerCancel}
          onConfirm={onPickerConfirm}
        />
      )}
      <PasteConflictDialog
        visible={conflictFile !== null}
        fileName={conflictFile ?? ''}
        remaining={conflictRemaining}
        onResolve={onConflictResolve}
      />
      <GlobalSearchPanel />
      <CommandPalette />
      <RecentWindowsPanel />
      <ConsentModal />
    </div>
  );
}
