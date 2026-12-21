/**
 * Files panel — the built-in "files" sidebar panel (vault selector + search +
 * new-item actions + file tree + context menu). Extracted from the old
 * monolithic Sidebar so the sidebar shell can data-drive panel rendering via
 * {@link useFeaturePanelStore}: the files panel is now registered as a
 * `PanelEntry.component` like every other built-in/extension panel.
 *
 * Behavior is identical to the pre-PR2 inline files block in Sidebar.tsx —
 * all files-specific state (search, expanded dirs, drag-drop, context menu,
 * new-item flow) lives here. Shell-level state (width, collapse, resize) stays
 * in Sidebar and reaches this component via {@link SidebarContext}.
 */

import { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { PanelLeftClose, SquareArrowOutUpRight } from 'lucide-react';
import { useNavStore } from '@/store/navStore';
import { useAppearanceStore } from '@/store/appearanceStore';
import { useEditorStore } from '@/store/editorStore';
import type { ViewMode } from '@/store/editorStore';
import * as editorIoService from '@/services/editorIoService';
import { useVaultStore } from '@/store/vaultStore';
import { useImportFlowStore } from '@/store/importFlowStore';
import type { VaultEntry } from '@folyn/vault-provider';
import { ThemeIcon } from '@/components/icons/ThemeIcon';
import { setNewItemStarter } from '@/services/newItemBridge';
import { setRevealPathStarter } from '@/services/revealPathBridge';
import { flattenTree } from '@/utils/treeUtils';
import { useDragDrop } from './useDragDrop';
import { FileTreeItem } from './FileTreeItem';
import { TreeCollapse } from './TreeCollapse';
import { ExternalSection } from './ExternalSection';
import { useExternalFolderStore } from '@/store/externalFolderStore';
import { useExternalFileStore } from '@/store/externalFileStore';
import { useSidebarActions, DeleteConfirmDialog, MoveDialog, NewItemInput } from './SidebarActions';
import { ContextMenu } from './ContextMenu';
import { ItemInfoDialog, type ItemInfoDialogTarget } from './ItemInfoDialog';
import type { ContextMenuData } from './ContextMenu';
import { useSidebarContext } from './SidebarContext';
import { startFileDragOut } from '@/services/fileDragOut';
import { useToastStore } from '@/store/toastStore';

export function FilesPanel(): React.JSX.Element {
  const { t } = useTranslation();
  const { width, onFileSelect, onCollapse } = useSidebarContext();
  const vaultName = useAppearanceStore((state) => state.vaultName);
  const setCurrentPage = useNavStore((state) => state.setCurrentPage);
  const activeTabId = useEditorStore((state) => state.activeTabId);
  const openFile = editorIoService.openFile;
  const tabs = useEditorStore((state) => state.tabs);

  const fileTree = useVaultStore((state) => state.fileTree);
  const vaultError = useVaultStore((state) => state.error);
  const pinnedPaths = useVaultStore((state) => state.pinnedPaths);
  const togglePin = useVaultStore((state) => state.togglePin);

  const externalFolders = useExternalFolderStore((state) => state.folders);
  const externalFiles = useExternalFileStore((state) => state.files);
  const hasExternals = externalFolders.length > 0 || externalFiles.length > 0;

  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
  const actionsMenuRef = useRef<HTMLDivElement>(null);
  const isCompact = width < 260;
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
  const hasAutoExpanded = useRef(false);

  // Close actions menu when clicking outside
  useEffect(() => {
    if (!actionsMenuOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (actionsMenuRef.current && !actionsMenuRef.current.contains(event.target as Node)) {
        setActionsMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [actionsMenuOpen]);

  // Auto-expand first 2 levels when fileTree is loaded
  useEffect(() => {
    if (hasAutoExpanded.current || fileTree.length === 0) return;
    hasAutoExpanded.current = true;
    const dirs = new Set<string>();
    const collect = (entries: VaultEntry[], depth: number) => {
      if (depth >= 2) return;
      for (const entry of entries) {
        if (entry.type === 'dir') {
          dirs.add(entry.path);
          if (entry.children) collect(entry.children, depth + 1);
        }
      }
    };
    collect(fileTree, 0);
    if (dirs.size > 0) setExpandedDirs(dirs);
  }, [fileTree]);

  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const lastClickedPath = useRef<string | null>(null);
  const flatPaths = useMemo(() => flattenTree(fileTree), [fileTree]);

  const vaultMoveFiles = useVaultStore((state) => state.moveFiles);
  const vaultCopyPath = useVaultStore((state) => state.copyPath);

  const fileTreeRef = useRef<HTMLDivElement>(null);

  const handleImportToDir = useCallback(
    (paths: string[], targetDir: string) =>
      useImportFlowStore.getState().startImportTo(paths, targetDir),
    [],
  );

  const handleDragOut = useCallback(
    (paths: string[], origin: 'vault' | 'external') => {
      startFileDragOut(paths, origin).catch((err) => {
        console.warn('[FilesPanel] Native drag-out failed:', err);
        useToastStore.getState().push(t('sidebar:dragDrop.dragOutFailed'));
      });
    },
    [t],
  );

  const { dragOverDir, suppressHover, handleItemMouseDown, handleExternalMouseDown } = useDragDrop({
    selectedPaths,
    moveFiles: vaultMoveFiles,
    importToDir: handleImportToDir,
    dragOutFiles: handleDragOut,
    onSelectionClear: useCallback(() => setSelectedPaths(new Set()), []),
  });

  const handleFileClick = useCallback(
    (filePath: string, fileName: string, opts?: { viewMode?: ViewMode }) => {
      openFile(filePath, fileName, opts);
      onFileSelect?.();
    },
    [openFile, onFileSelect],
  );

  const handleOpenExternal = useCallback(() => {
    // Unified picker: one dialog, files AND folders selectable (macOS custom
    // command; other platforms get a files-only dialog fallback).
    void editorIoService.openExternalFile();
    onFileSelect?.();
  }, [onFileSelect]);

  // Restore persisted external folders + files once on mount (no-op
  // outside Tauri).
  useEffect(() => {
    void useExternalFolderStore.getState().init();
    void useExternalFileStore.getState().init();
  }, []);

  const handleToggleDir = useCallback((dirPath: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (prev.has(dirPath)) {
        next.delete(dirPath);
      } else {
        next.add(dirPath);
      }
      return next;
    });
  }, []);

  /** Expand all parent directories of `filePath`, scroll it into view, and
   *  select its row. Shared by the "locate active" button, the
   *  revealPathBridge starter, and post-create reveal. */
  const revealPath = useCallback((filePath: string) => {
    // Expand all parent directories
    const parts = filePath.split('/');
    const dirsToExpand: string[] = [];
    for (let i = 1; i < parts.length; i++) {
      dirsToExpand.push(parts.slice(0, i).join('/'));
    }

    setExpandedDirs((prev) => {
      const next = new Set(prev);
      for (const dir of dirsToExpand) next.add(dir);
      return next;
    });

    setSelectedPaths(new Set([filePath]));

    // Scroll to the item's row once the parent folders have finished expanding
    // (TreeCollapse animates their height), or the row's offset is still short.
    setTimeout(() => {
      const container = fileTreeRef.current;
      if (!container) return;
      const fileElement = container.querySelector(
        `[data-filepath="${CSS.escape(filePath)}"], [data-dirpath="${CSS.escape(filePath)}"]`
      );
      if (fileElement) {
        fileElement.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }, 220);
  }, []);

  const {
    newItemType, newItemName, setNewItemName, newItemParent, newItemExtension,
    newItemInputRef,
    startNewItem, confirmNewItem, cancelNewItem,
    renamingItem, renameValue, setRenameValue, renameInputRef,
    startRename, confirmRename, cancelRename,
    deleteConfirm, setDeleteConfirm, confirmDelete, deleteItems,
  } = useSidebarActions({ handleFileClick, setExpandedDirs, revealItem: revealPath });

  // Bridge the command palette's new-file/new-folder actions to the Sidebar's
  // inline new-item flow. Registered on mount; cleared on unmount. A request
  // that arrived while unmounted (e.g. palette switched from settings page) is
  // fulfilled on mount by the bridge.
  useEffect(() => {
    setNewItemStarter(startNewItem);
    return () => setNewItemStarter(null);
  }, [startNewItem]);

  const handleItemSelect = useCallback(
    (e: React.MouseEvent, path: string, entry: VaultEntry) => {
      const isMetaKey = e.metaKey || e.ctrlKey;
      const isShiftKey = e.shiftKey;

      if (isMetaKey) {
        setSelectedPaths((prev) => {
          const next = new Set(prev);
          if (next.has(path)) next.delete(path);
          else next.add(path);
          return next;
        });
        lastClickedPath.current = path;
        return;
      }

      if (isShiftKey && lastClickedPath.current) {
        const startIdx = flatPaths.indexOf(lastClickedPath.current);
        const endIdx = flatPaths.indexOf(path);
        if (startIdx !== -1 && endIdx !== -1) {
          const from = Math.min(startIdx, endIdx);
          const to = Math.max(startIdx, endIdx);
          setSelectedPaths(new Set(flatPaths.slice(from, to + 1)));
        }
        return;
      }

      lastClickedPath.current = path;
      if (entry.type === 'file') {
        setSelectedPaths(new Set());
        handleFileClick(entry.path, entry.name);
      } else {
        setSelectedPaths(new Set([path]));
        handleToggleDir(entry.path);
      }
    },
    [flatPaths, handleFileClick, handleToggleDir],
  );

  /** Expand all parent directories of the active file and scroll it into view */
  const locateActiveFile = useCallback(async () => {
    const activeTab = tabs.find((t) => t.id === activeTabId);
    if (!activeTab) return;
    revealPath(activeTab.path);
  }, [activeTabId, tabs, revealPath]);

  // Register the reveal-and-select bridge so non-sidebar callers (e.g. the
  // Topbar "copy external file to vault" action) can ask this panel to reveal
  // a freshly-created vault file. Mirrors the newItemStarter bridge.
  useEffect(() => {
    setRevealPathStarter((path) => revealPath(path));
    return () => setRevealPathStarter(null);
  }, [revealPath]);

  const [contextMenu, setContextMenu] = useState<ContextMenuData | null>(null);
  // 「显示简介」对话框目标（vault 内条目 → isExternal=false）。
  const [infoTarget, setInfoTarget] = useState<ItemInfoDialogTarget | null>(null);
  // ponytail: arrays even for single-select — MoveDialog handles 1+ uniformly.
  const [moveSources, setMoveSources] = useState<{ path: string; type: 'file' | 'dir'; name: string }[] | null>(null);
  const [copySources, setCopySources] = useState<{ path: string; type: 'file' | 'dir'; name: string }[] | null>(null);

  // Lookup a path's type from the current fileTree. Used by batch delete/move/copy
  // when only paths (no type) are available — e.g. when the context menu acts on
  // the multi-selection rather than the right-clicked item.
  const lookupType = useCallback((targetPath: string): 'file' | 'dir' => {
    const find = (entries: VaultEntry[]): 'file' | 'dir' | null => {
      for (const e of entries) {
        if (e.path === targetPath) return e.type;
        if (e.type === 'dir' && e.children) {
          const r = find(e.children);
          if (r) return r;
        }
      }
      return null;
    };
    return find(fileTree) ?? 'file';
  }, [fileTree]);

  const handleContextMenu = useCallback((e: React.MouseEvent, path: string, name: string, type: 'file' | 'dir') => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY, path, name, type });
  }, []);

  const handleEmptyAreaContextMenu = useCallback((e: React.MouseEvent) => {
    if (e.target !== e.currentTarget) return;
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY, path: '', name: '', type: 'dir' });
  }, []);

  const closeContextMenu = useCallback(() => setContextMenu(null), []);

  /** Collect all directory paths from the file tree */
  const collectAllDirPaths = useCallback((entries: VaultEntry[]): string[] => {
    const paths: string[] = [];
    const walk = (items: VaultEntry[]) => {
      for (const item of items) {
        if (item.type === 'dir') {
          paths.push(item.path);
          if (item.children) walk(item.children);
        }
      }
    };
    walk(entries);
    return paths;
  }, []);

  const expandAllDirs = useCallback(() => {
    const allPaths = collectAllDirPaths(fileTree);
    setExpandedDirs(new Set(allPaths));
  }, [fileTree, collectAllDirPaths]);

  const collapseAllDirs = useCallback(() => {
    setExpandedDirs(new Set());
  }, []);

  /** Check if an entry (or any descendant) matches the search query */
  const matchesSearch = (entry: VaultEntry, query: string): boolean => {
    if (entry.name.toLowerCase().includes(query)) return true;
    if (entry.type === 'dir' && entry.children) {
      return entry.children.some((child) => matchesSearch(child, query));
    }
    return false;
  };

  const renderFileTree = (items: VaultEntry[], depth = 0) => {
    const lowerQuery = searchQuery.toLowerCase();
    const filtered = items.filter((item) => !searchQuery || matchesSearch(item, lowerQuery));
    const sorted = [...filtered].sort((a, b) => {
      const aPinned = pinnedPaths.includes(a.path);
      const bPinned = pinnedPaths.includes(b.path);
      if (aPinned && !bPinned) return -1;
      if (!aPinned && bPinned) return 1;
      return 0;
    });
    return sorted
      .map((item) => {
        const isPinned = pinnedPaths.includes(item.path);
        const isRenaming = renamingItem === item.path;

        if (item.type === 'dir') {
          const isExpanded = searchQuery ? true : expandedDirs.has(item.path);
          const children = item.children || [];
          const isDirSelected = selectedPaths.has(item.path);
          const isDragOver = dragOverDir === item.path;
          return (
            <div key={item.path} data-dirpath={item.path} className={dragOverDir === item.path ? 'bg-accglow' : ''}>
              <FileTreeItem
                item={item}
                depth={depth}
                isActive={false}
                isSelected={isDirSelected}
                isPinned={isPinned}
                isExpanded={isExpanded}
                isDragOver={isDragOver}
                isRenaming={isRenaming}
                renameValue={renameValue}
                renameInputRef={renameInputRef}
                onSelect={(e) => handleItemSelect(e, item.path, item)}
                onMouseDown={(e) => handleItemMouseDown(e, item.path)}
                onContextMenu={(e) => handleContextMenu(e, item.path, item.name, 'dir')}
                onRenameChange={setRenameValue}
                onRenameConfirm={confirmRename}
                onRenameCancel={cancelRename}
              />
              <TreeCollapse open={isExpanded}>
                {() => (
                  <>
                    {newItemType && newItemParent === item.path && (
                      <NewItemInput
                        type={newItemType}
                        name={newItemName}
                        placeholder={newItemType === 'dir' ? t('sidebar:filesPanel.newItem.folderName') : newItemExtension ? t('sidebar:filesPanel.newItem.fileNameDefault', { ext: newItemExtension }) : t('sidebar:filesPanel.newItem.fileNameWithExt')}
                        depth={depth + 1}
                        inputRef={newItemInputRef}
                        onNameChange={setNewItemName}
                        onConfirm={confirmNewItem}
                        onCancel={cancelNewItem}
                      />
                    )}
                    {renderFileTree(children, depth + 1)}
                  </>
                )}
              </TreeCollapse>
            </div>
          );
        }

        const isActive = selectedPaths.size === 0 && tabs.find((t) => t.path === item.path)?.id === activeTabId;
        const isFileSelected = selectedPaths.has(item.path);
        return (
          <FileTreeItem
            key={item.path}
            item={item}
            depth={depth}
            isActive={isActive}
            isSelected={isFileSelected}
            isPinned={isPinned}
            isRenaming={isRenaming}
            renameValue={renameValue}
            renameInputRef={renameInputRef}
            onSelect={(e) => handleItemSelect(e, item.path, item)}
            onMouseDown={(e) => handleItemMouseDown(e, item.path)}
            onContextMenu={(e) => handleContextMenu(e, item.path, item.name, 'file')}
            onRenameChange={setRenameValue}
            onRenameConfirm={confirmRename}
            onRenameCancel={cancelRename}
          />
        );
      });
  };

  return (
    <>
      {/* Vault selector + actions + search */}
      <div className="pt-3 px-2.5 pb-2 shrink-0">
        <div className="flex items-center gap-1 min-w-0">
          <div className="inline-flex items-center gap-1 px-2 py-1.5 rounded-[5px] cursor-pointer transition-colors duration-[140ms] text-[calc(var(--ui-font-size)-2px)] font-semibold min-w-[60px] max-w-full overflow-hidden shrink hover:bg-hov" onClick={() => setCurrentPage('vault')}>
            <span className="overflow-hidden text-ellipsis whitespace-nowrap">{vaultName}</span>
            <span className="text-t3 text-[10px] shrink-0">&#9662;</span>
          </div>

          {/* Actions: new file / new folder / locate / refresh / expand / collapse */}
          {isCompact ? (
            <div className="flex items-center gap-0.5 ml-auto shrink-0 relative" ref={actionsMenuRef}>
              <button className="flex items-center justify-center w-7 h-6 rounded text-[11px] cursor-pointer transition-colors duration-[120ms] bg-transparent text-t2 border-none hover:bg-hov hover:text-t1" onClick={locateActiveFile} data-tip={t('sidebar:filesPanel.actions.locateActive')}>
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3"><circle cx="8" cy="8" r="6.5"/><line x1="8" y1="1.5" x2="8" y2="6.5"/><line x1="8" y1="9.5" x2="8" y2="14.5"/><line x1="1.5" y1="8" x2="6.5" y2="8"/><line x1="9.5" y1="8" x2="14.5" y2="8"/></svg>
              </button>
              <button className="flex items-center justify-center w-7 h-6 rounded text-[11px] cursor-pointer transition-colors duration-[120ms] bg-transparent text-t2 border-none hover:bg-hov hover:text-t1" onClick={() => useVaultStore.getState().refreshFileTree()} data-tip={t('sidebar:filesPanel.actions.refresh')}>
                <ThemeIcon name="updateFolders" size={14} />
              </button>
              {onCollapse && (
                <button className="flex items-center justify-center w-7 h-6 rounded text-[11px] cursor-pointer transition-colors duration-[120ms] bg-transparent text-t2 border-none hover:bg-hov hover:text-t1" onClick={onCollapse} data-tip={t('sidebar:filesPanel.actions.hideSidebar')}>
                  <PanelLeftClose size={14} />
                </button>
              )}
              <button className="flex items-center justify-center w-7 h-6 rounded text-[11px] cursor-pointer transition-colors duration-[120ms] bg-transparent text-t2 border-none hover:bg-hov hover:text-t1" onClick={() => setActionsMenuOpen((v) => !v)} data-tip={t('sidebar:filesPanel.actions.more')}>
                <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><circle cx="8" cy="3" r="1.5"/><circle cx="8" cy="8" r="1.5"/><circle cx="8" cy="13" r="1.5"/></svg>
              </button>
              {actionsMenuOpen && (
                <div className="absolute top-full right-0 z-[100] min-w-[150px] p-1 bg-panel border border-brd rounded-md shadow-[0_4px_12px_rgba(0,0,0,.15)]">
                  <button className="flex items-center gap-2 w-full py-1.5 px-2.5 border-none rounded bg-transparent text-t1 text-xs cursor-pointer transition-colors duration-[120ms] whitespace-nowrap font-ui hover:bg-hov [&>svg]:shrink-0 [&>svg]:text-t2" onClick={() => { startNewItem('file'); setActionsMenuOpen(false); }}>
                    <ThemeIcon name="addFile" size={14} />
                    <span>{t('sidebar:contextMenu.newFile')}</span>
                  </button>
                  <button className="flex items-center gap-2 w-full py-1.5 px-2.5 border-none rounded bg-transparent text-t1 text-xs cursor-pointer transition-colors duration-[120ms] whitespace-nowrap font-ui hover:bg-hov [&>svg]:shrink-0 [&>svg]:text-t2" onClick={() => { startNewItem('dir'); setActionsMenuOpen(false); }}>
                    <ThemeIcon name="newFolder" size={14} />
                    <span>{t('sidebar:contextMenu.newFolder')}</span>
                  </button>
                  <button className="flex items-center gap-2 w-full py-1.5 px-2.5 border-none rounded bg-transparent text-t1 text-xs cursor-pointer transition-colors duration-[120ms] whitespace-nowrap font-ui hover:bg-hov [&>svg]:shrink-0 [&>svg]:text-t2" onClick={() => { setActionsMenuOpen(false); void useImportFlowStore.getState().startImportFromDialog(); }}>
                    <ThemeIcon name="copyOfFolder" size={14} />
                    <span>{t('sidebar:filesPanel.actions.importFiles')}</span>
                  </button>
                  <button className="flex items-center gap-2 w-full py-1.5 px-2.5 border-none rounded bg-transparent text-t1 text-xs cursor-pointer transition-colors duration-[120ms] whitespace-nowrap font-ui hover:bg-hov [&>svg]:shrink-0 [&>svg]:text-t2" onClick={() => { expandAllDirs(); setActionsMenuOpen(false); }}>
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3"><polyline points="4,5 8,9 12,5" /><polyline points="4,9 8,13 12,9" /></svg>
                    <span>{t('sidebar:filesPanel.actions.expandAll')}</span>
                  </button>
                  <button className="flex items-center gap-2 w-full py-1.5 px-2.5 border-none rounded bg-transparent text-t1 text-xs cursor-pointer transition-colors duration-[120ms] whitespace-nowrap font-ui hover:bg-hov [&>svg]:shrink-0 [&>svg]:text-t2" onClick={() => { collapseAllDirs(); setActionsMenuOpen(false); }}>
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3"><polyline points="4,9 8,5 12,9" /><polyline points="4,13 8,9 12,13" /></svg>
                    <span>{t('sidebar:filesPanel.actions.collapseAll')}</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-0.5 ml-auto shrink-0 relative">
              <button className="flex items-center justify-center w-7 h-6 rounded text-[11px] cursor-pointer transition-colors duration-[120ms] bg-transparent text-t2 border-none hover:bg-hov hover:text-t1" onClick={() => startNewItem('file')} data-tip={t('sidebar:contextMenu.newFile')}>
                <ThemeIcon name="addFile" size={14} />
              </button>
              <button className="flex items-center justify-center w-7 h-6 rounded text-[11px] cursor-pointer transition-colors duration-[120ms] bg-transparent text-t2 border-none hover:bg-hov hover:text-t1" onClick={() => startNewItem('dir')} data-tip={t('sidebar:contextMenu.newFolder')}>
                <ThemeIcon name="newFolder" size={14} />
              </button>
              <button className="flex items-center justify-center w-7 h-6 rounded text-[11px] cursor-pointer transition-colors duration-[120ms] bg-transparent text-t2 border-none hover:bg-hov hover:text-t1" onClick={locateActiveFile} data-tip={t('sidebar:filesPanel.actions.locateActive')}>
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3"><circle cx="8" cy="8" r="6.5"/><line x1="8" y1="1.5" x2="8" y2="6.5"/><line x1="8" y1="9.5" x2="8" y2="14.5"/><line x1="1.5" y1="8" x2="6.5" y2="8"/><line x1="9.5" y1="8" x2="14.5" y2="8"/></svg>
              </button>
              <button className="flex items-center justify-center w-7 h-6 rounded text-[11px] cursor-pointer transition-colors duration-[120ms] bg-transparent text-t2 border-none hover:bg-hov hover:text-t1" onClick={() => useVaultStore.getState().refreshFileTree()} data-tip={t('sidebar:filesPanel.actions.refresh')}>
                <ThemeIcon name="updateFolders" size={14} />
              </button>
              <button className="flex items-center justify-center w-7 h-6 rounded text-[11px] cursor-pointer transition-colors duration-[120ms] bg-transparent text-t2 border-none hover:bg-hov hover:text-t1" onClick={expandAllDirs} data-tip={t('sidebar:filesPanel.actions.expandAllFolders')}>
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3">
                  <polyline points="4,5 8,9 12,5" />
                  <polyline points="4,9 8,13 12,9" />
                </svg>
              </button>
              <button className="flex items-center justify-center w-7 h-6 rounded text-[11px] cursor-pointer transition-colors duration-[120ms] bg-transparent text-t2 border-none hover:bg-hov hover:text-t1" onClick={collapseAllDirs} data-tip={t('sidebar:filesPanel.actions.collapseAllFolders')}>
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3">
                  <polyline points="4,9 8,5 12,9" />
                  <polyline points="4,13 8,9 12,13" />
                </svg>
              </button>
              {onCollapse && (
                <button className="flex items-center justify-center w-7 h-6 rounded text-[11px] cursor-pointer transition-colors duration-[120ms] bg-transparent text-t2 border-none hover:bg-hov hover:text-t1" onClick={onCollapse} data-tip={t('sidebar:filesPanel.actions.hideSidebar')}>
                  <PanelLeftClose size={14} />
                </button>
              )}
            </div>
          )}
        </div>

        {/* Search + open external (files AND folders — one dialog). A single
            joined control: same bg, rounded as one, divided by a 1px rule, so
            the browse button reads as an appendage of the search field. The
            macOS dialog accepts a mixed selection (custom NSOpenPanel
            command); picked folders land in the external tree below. */}
        <div className="mt-2 flex items-stretch rounded-[5px] border border-brd bg-inp transition-[border-color] duration-[140ms] focus-within:border-acc overflow-hidden">
          <input
            className="flex-1 min-w-0 py-[5px] px-2 bg-transparent text-t1 text-[calc(var(--ui-font-size)-3px)] outline-none font-ui placeholder:text-t3 border-none"
            placeholder={t('sidebar:filesPanel.search.placeholder')}
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            autoCapitalize="off"
          />
          <button
            className="shrink-0 flex items-center justify-center w-7 h-[26px] bg-transparent border-none text-t2 cursor-pointer transition-colors duration-[140ms] hover:bg-hov hover:text-t1"
            onClick={handleOpenExternal}
            title={t('sidebar:filesPanel.actions.openExternal')}
          >
            <SquareArrowOutUpRight size={14} />
          </button>
        </div>
      </div>

      {/* New item inline input (root level only) */}
      {newItemType && !newItemParent && (
        <NewItemInput
          type={newItemType}
          name={newItemName}
          placeholder={newItemType === 'dir' ? t('sidebar:filesPanel.newItem.folderName') : t('sidebar:filesPanel.newItem.fileNameMd')}
          depth={0}
          inputRef={newItemInputRef}
          onNameChange={setNewItemName}
          onConfirm={confirmNewItem}
          onCancel={cancelNewItem}
        />
      )}

      {/* External section (folders + MRU files) — pinned OUTSIDE the vault
          tree's scroll container so it never scrolls away with a long tree.
          Own scroll when the external tree is huge; the section header is
          sticky inside this container. Hidden when nothing is registered. */}
      {/* The hairlines live on the pinned scroll container, not on the
          section inside it, so they stay put while the external list scrolls
          (the top one divides search from externals, the bottom one divides
          externals from the vault tree). */}
      <div
        className={`flex shrink-0 flex-col ${hasExternals ? 'mt-1 max-h-[45%] border-y border-brd bg-surf' : ''}`}
      >
        <ExternalSection onExternalDragStart={handleExternalMouseDown} />
      </div>

      {/* File tree. `pr-2.5` reserves a gutter for the overlay scrollbar:
          rows are positioned, so their hover/selection background paints
          over the scrollbar thumb in WKWebView. Keeping the row boxes out
          of the right-edge strip leaves the thumb on top of the panel. */}
      <div
        className={`sb-body sb-vault-tree flex-1 overflow-y-auto py-1 pr-2.5 transition-colors duration-[120ms] [scrollbar-width:none] hover:[scrollbar-width:thin] [&::-webkit-scrollbar]:w-0 [&:hover::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:bg-t4 [&::-webkit-scrollbar-thumb]:rounded-[3px] [&::-webkit-scrollbar-track]:bg-transparent${dragOverDir === '' ? ' bg-accglow' : ''}`}
        data-dragging={dragOverDir !== null || suppressHover ? '' : undefined}
        ref={fileTreeRef}
        onContextMenu={handleEmptyAreaContextMenu}
      >
        {renderFileTree(fileTree)}
        {fileTree.length === 0 && !newItemType && (
          <div className="py-4 px-3 text-center text-xs text-t3">
            {vaultError
              ? <span className="text-[#e05252]">{vaultError}</span>
              : <span>{t('sidebar:filesPanel.empty')}</span>
            }
          </div>
        )}
      </div>

      {/* Delete confirmation dialog */}
      {deleteConfirm && (
        <DeleteConfirmDialog
          deleteConfirm={deleteConfirm}
          onCancel={() => setDeleteConfirm(null)}
          onConfirm={confirmDelete}
        />
      )}

      {/* Move dialog */}
      {moveSources && (
        <MoveDialog
          sources={moveSources}
          fileTree={fileTree}
          onCancel={() => setMoveSources(null)}
          onConfirm={async (targetDir) => {
            await vaultMoveFiles(moveSources.map((s) => s.path), targetDir);
            setSelectedPaths(new Set());
            setMoveSources(null);
          }}
        />
      )}

      {/* Copy dialog */}
      {copySources && (
        <MoveDialog
          mode="copy"
          sources={copySources}
          fileTree={fileTree}
          onCancel={() => setCopySources(null)}
          onConfirm={async (targetDir) => {
            for (const src of copySources) {
              await vaultCopyPath(src.path, src.type, targetDir);
            }
            setCopySources(null);
          }}
        />
      )}

      {/* Context menu */}
      <ContextMenu
        menu={contextMenu}
        selectedPaths={selectedPaths}
        onClose={closeContextMenu}
        onStartRename={startRename}
        onDeleteItem={(paths) => deleteItems(paths.map((p) => ({ path: p, type: lookupType(p) })))}
        onStartNewItem={startNewItem}
        onStartMove={(paths) => {
          setMoveSources(paths.map((p) => ({
            path: p,
            type: lookupType(p),
            name: p.includes('/') ? p.substring(p.lastIndexOf('/') + 1) : p,
          })));
        }}
        onStartCopy={(paths) => {
          setCopySources(paths.map((p) => ({
            path: p,
            type: lookupType(p),
            name: p.includes('/') ? p.substring(p.lastIndexOf('/') + 1) : p,
          })));
        }}
        pinnedPaths={pinnedPaths}
        onTogglePin={togglePin}
        onShowInfo={(item) => setInfoTarget({ path: item.path, name: item.name, isExternal: false })}
      />

      {/* 显示简介（Get Info）对话框 */}
      <ItemInfoDialog target={infoTarget} onClose={() => setInfoTarget(null)} />
    </>
  );
}
