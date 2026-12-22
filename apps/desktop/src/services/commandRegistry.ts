/**
 * Command registry for the unified command palette (⌘P).
 *
 * A command is a single executable item surfaced in the palette. The registry
 * is the single source of truth and the future extension point for additional
 * command sources (custom commands, extension commands).
 *
 * Static commands (actions + panels/modes) are registered once at app start via
 * {@link registerBuiltinCommands}. File commands are NOT registered here — they
 * are built lazily from the live `vaultStore` file tree by the palette store
 * (see `services/fileCommands.ts`) so they always reflect the watched tree.
 */

import { useNavStore } from '@/store/navStore';
import { useAppearanceStore } from '@/store/appearanceStore';
import { useEditorStore, type ViewMode } from '@/store/editorStore';
import { getHandlerById, getSupportedModes } from '@/components/file-types/registry';
import { useEditorViewStateStore } from '@/store/editorViewState';
import * as editorIoService from '@/services/editorIoService';
import { useImportFlowStore } from '@/store/importFlowStore';
import { useSearchStore } from '@/store/searchStore';
import { usePetStore } from '@/store/petStore';
import { extensionDisplayName } from '@/store/extensionStore';
import type { ActivityPanel } from '@/components/shell/ActivityBar';
import {
  exportActiveMarkdown,
  exportActiveHtml,
} from '@/hooks/useExport';
import { requestNewItem } from './newItemBridge';
import { OwnedRegistry, FOLYN_CORE_OWNER } from '@folyn/extension-host';

export type CommandCategory = 'action' | 'panel-mode' | 'file';

export interface Command {
  /** Stable unique id; used by the palette store to run commands by id. */
  id: string;
  /** Display title shown in the palette UI; also the primary fuzzy-match target. */
  title: string;
  category: CommandCategory;
  /** Optional icon name for rendering. */
  icon?: string;
  /** Extra terms to match against in addition to `title`. */
  keywords?: string[];
  /**
   * Optional visibility predicate. When it returns `false` the command is
   * hidden from the palette (e.g. a panel command whose feature is disabled in
   * settings). Evaluated by the palette store at list-build time.
   */
  enabled?: () => boolean;
  /** Execute the command. Errors are caught and logged by the registry. */
  run: () => void | Promise<void>;
}

const registry = new OwnedRegistry<Command>((c) => c.id);

/** Disposable returned by {@link registerCommand}. Alias of the SDK `Disposable`. */
export type CommandDisposable = { dispose(): Promise<void> | void };

/** Register a command owned by `ownerExtensionId` (use {@link FOLYN_CORE_OWNER}
 * for Folyn's own commands). A later registration with the same id replaces
 * the prior one. Returns a disposable that removes the command only if it is
 * still the same instance (extension-uninstall safe path). */
export function registerCommand(cmd: Command, ownerExtensionId: string = FOLYN_CORE_OWNER): CommandDisposable {
  return registry.register(cmd, ownerExtensionId);
}

/** Register many commands at once for the given owner. */
export function registerCommands(commands: Command[], ownerExtensionId: string = FOLYN_CORE_OWNER): void {
  for (const cmd of commands) registerCommand(cmd, ownerExtensionId);
}

/** Read all currently-registered commands (insertion order). */
export function getCommands(): Command[] {
  return registry.list();
}

/** Look up a single command by id. */
export function getCommand(id: string): Command | undefined {
  return registry.get(id);
}

/** Remove a command by id. Returns true if a command was removed. */
export function unregisterCommand(id: string): boolean {
  return registry.remove(id);
}

/** Remove every command contributed by `ownerExtensionId` (reload/deactivate). */
export function removeCommandsByOwner(ownerExtensionId: string): void {
  registry.removeByOwner(ownerExtensionId);
}

/** Remove all registered commands (test helper). */
export function clearCommands(): void {
  registry.clear();
}

/**
 * Safely run a command by id. Errors are logged and never propagate so a single
 * failing command cannot take down the palette.
 */
export async function runCommand(id: string): Promise<void> {
  const cmd = registry.get(id);
  if (!cmd) {
    console.warn('[commandRegistry] unknown command:', id);
    return;
  }
  try {
    await cmd.run();
  } catch (err) {
    console.error(`[commandRegistry] command "${id}" failed:`, err);
  }
}

/** Switch to the editor surface and a given activity panel. */
function gotoPanel(panel: ActivityPanel): void {
  useNavStore.getState().setCurrentPage('editor');
  useEditorStore.getState().setActivePanel(panel);
}

function activeFileType() {
  const { tabs, activeTabId } = useEditorStore.getState();
  return tabs.find((tab) => tab.id === activeTabId)?.fileType;
}

function viewModeCommand(mode: ViewMode, title: string, markdownTitle = title): Command {
  const enabled = () => {
    const fileType = activeFileType();
    return fileType !== undefined && getSupportedModes(getHandlerById(fileType)).includes(mode);
  };
  return {
    id: `mode.${mode}`,
    get title() { return `View: ${activeFileType() === 'markdown' ? markdownTitle : title}`; },
    category: 'panel-mode',
    keywords: ['view', 'editor'],
    enabled,
    run: () => {
      if (enabled()) useEditorStore.getState().setViewMode(mode);
    },
  };
}

/**
 * Seed the built-in (static) command set: actions + panel/mode commands.
 * File commands are sourced dynamically by the palette store.
 *
 * Safe to call multiple times — re-registration replaces by id.
 */
export function registerBuiltinCommands(): void {
  const nav = () => useNavStore.getState();
  const appearance = () => useAppearanceStore.getState();

  registerCommands([
    // ── Actions ──
    {
      id: 'action.toggle-theme',
      title: 'Toggle Theme',
      category: 'action',
      keywords: ['dark', 'light', 'appearance'],
      run: () => appearance().toggleTheme(),
    },
    // spec 6.3：新建独立研究窗口。动态 import 避免拉入
    // windowSessionService 及其 Tauri 依赖（命令面板冷启动零成本）。
    {
      id: 'action.new-research-window',
      title: 'New Research Window',
      category: 'action',
      keywords: ['window', 'research', 'new', 'multi'],
      run: () => {
        void import('@/services/windowSessionService').then(({ createResearchWindow }) =>
          createResearchWindow(),
        );
      },
    },
    // spec 6.4：最近窗口列表（恢复入口）。
    {
      id: 'action.recent-windows',
      title: 'Recent Windows…',
      category: 'action',
      keywords: ['window', 'recent', 'restore', 'history'],
      run: () => {
        void import('@/store/recentWindowsStore').then(({ useRecentWindowsStore }) =>
          useRecentWindowsStore.getState().open(),
        );
      },
    },
    {
      id: 'action.new-file',
      title: 'New File',
      category: 'action',
      keywords: ['create', 'markdown', 'note'],
      run: () => {
        gotoPanel('files');
        requestNewItem('file');
      },
    },
    {
      id: 'action.new-folder',
      title: 'New Folder',
      category: 'action',
      keywords: ['create', 'directory', 'folder'],
      run: () => {
        gotoPanel('files');
        requestNewItem('dir');
      },
    },
    {
      id: 'action.open-external-file',
      title: 'Open External File or Folder…',
      category: 'action',
      keywords: ['open', 'external', 'outside', 'vault', 'disk', 'browse', 'file', 'folder', 'directory'],
      run: () => {
        void editorIoService.openExternalFile();
      },
    },
    {
      id: 'action.import-external',
      title: 'Import File or Folder…',
      category: 'action',
      keywords: ['import', 'external', 'copy', 'into', 'vault', 'upload', 'folder', 'directory'],
      run: () => {
        void useImportFlowStore.getState().startImportFromDialog();
      },
    },
    {
      id: 'action.export-markdown',
      title: 'Export as Markdown',
      category: 'action',
      keywords: ['download', 'md', 'save'],
      run: () => exportActiveMarkdown(),
    },
    {
      id: 'action.export-html',
      title: 'Export as HTML',
      category: 'action',
      keywords: ['download', 'web', 'page'],
      run: () => {
        void exportActiveHtml();
      },
    },
    {
      id: 'action.open-global-search',
      title: 'Open Global Search',
      category: 'action',
      keywords: ['find', 'grep', 'search'],
      run: () => useSearchStore.getState().openPanel(),
    },

    // ── Panels (ActivityBar) ──
    {
      id: 'panel.files',
      title: 'Go to Files',
      category: 'panel-mode',
      keywords: ['explorer', 'tree'],
      run: () => gotoPanel('files'),
    },
    {
      id: 'panel.settings',
      title: 'Open Settings',
      category: 'panel-mode',
      keywords: ['preferences', 'config'],
      run: () => nav().setCurrentPage('settings'),
    },
    {
      id: 'panel.translation',
      title: 'Go to Translation',
      category: 'panel-mode',
      keywords: ['translate', 'language'],
      enabled: () => appearance().enableTranslationPanel,
      run: () => nav().setCurrentPage('translation'),
    },
    {
      id: 'panel.activity',
      title: 'Go to Activity',
      category: 'panel-mode',
      keywords: ['timeline', 'history'],
      enabled: () => appearance().enableActivityPanel,
      run: () => nav().setCurrentPage('activity'),
    },
    {
      id: 'panel.sessions',
      title: 'Go to Sessions',
      category: 'panel-mode',
      keywords: ['chat', 'conversation', 'history'],
      enabled: () => appearance().enableSessionsPanel,
      run: () => gotoPanel('sessions'),
    },
    {
      id: 'panel.knowledge',
      title: 'Go to Knowledge',
      category: 'panel-mode',
      keywords: ['wiki', 'graph', 'notes'],
      enabled: () => appearance().enableKnowledgePanel,
      run: () => gotoPanel('knowledge'),
    },

    // ── Editor view modes ──
    viewModeCommand('preview', 'Preview Only', 'Reading'),
    viewModeCommand('live', 'Live Editing'),
    viewModeCommand('edit', 'Edit Only', 'Source'),
    viewModeCommand('split', 'Split'),

    // ── Focus mode ──
    {
      id: 'action.toggle-focus-mode',
      title: 'Toggle Focus Mode',
      category: 'action',
      keywords: ['focus', 'zen', 'distraction', 'fullscreen', 'clean', 'cmd+shift+enter'],
      run: () => {
        useNavStore.getState().setCurrentPage('editor');
        useEditorViewStateStore.getState().toggleFocusMode();
      },
    },

    // ── Presentation mode (演示模式) ──
    {
      id: 'action.presentation-mode',
      title: '演示模式 / Presentation Mode',
      category: 'action',
      keywords: ['presentation', 'slides', '演示', '放映', '幻灯片', 'cmd+shift+f5'],
      run: () => {
        useNavStore.getState().setCurrentPage('editor');
        useEditorViewStateStore.getState().togglePresentationMode();
      },
    },

    // ── Pet inbox popup (PRD 09-19-inbox-command-popup) ──
    // The inbox is no longer a pet-panel tab — this command is the entry
    // point. It surfaces the extension-tool popup window with the built-in
    // React inbox host (same machinery as the builtin:translation popup,
    // which petHostRouter invokes the same way). Runs from BOTH the main
    // palette and the pet-panel search (the registry is realm-static; the
    // panel routes execution to the main window via run-command).
    {
      id: 'action.open-inbox',
      title: 'Open Inbox',
      category: 'action',
      keywords: ['inbox', 'notifications', 'notify', '收件箱', '通知'],
      run: async () => {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('open_extension_tool_window', {
          extensionId: 'builtin:inbox',
          toolId: 'inbox',
          entry: 'builtin',
          title: 'Inbox',
          extensionName: extensionDisplayName('builtin:inbox', 'Inbox'),
        });
        // Track as recently used (pet-panel search's 最近使用 chip row). The
        // command's run() is the single owner of this open — petHostRouter's
        // open-extension-tool builtin:inbox branch routes here for the same
        // reason.
        usePetStore.getState().recordRecentTool('builtin:inbox');
      },
    },
  ]);
}
