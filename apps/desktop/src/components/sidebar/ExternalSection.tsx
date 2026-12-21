/**
 * External section — the unified "External" block pinned between the search
 * block and the vault tree in the Files panel. Holds the externalFolderStore
 * folders (read-browse trees) AND the externalFileStore files (MRU list of
 * every externally opened file; rows persist until manually removed).
 *
 * The whole section is pinned (rendered OUTSIDE the vault tree's scroll
 * container — FilesPanel wraps it in a shrink-0 max-h container with its own
 * scroll), so it stays reachable no matter how long the vault tree grows;
 * the header is sticky so it stays visible while the section itself scrolls.
 *
 * Folder rows keep their pre-unification behavior: own expand/collapse
 * state (separate from the vault tree's), read-browse tree, × remove, and a
 * compact context menu (deliberately NOT the vault ContextMenu, whose
 * actions are vault-FS operations with no external equivalent). File rows
 * are lighter still: click re-opens/activates the `ext:` tab (openFile is
 * idempotent), × removes the row only (never the tab), right-click reuses
 * the same file menu items.
 *
 * Render filter: file rows whose path sits under a registered folder path
 * are hidden (the folder's tree already reaches them; removing the folder
 * makes them reappear).
 *
 * Rows reuse FileTreeItem's ft-item visual classes so the section reads as
 * the same design language as the vault tree. The section root is a bg-surf
 * band with border-y border-brd hairlines, visually separating the external
 * block from the vault tree; the band unmounts with the section, so an empty
 * section leaves no separator trace. The section is hidden
 * entirely when no folders AND no files are registered.
 *
 * Drag-to-import: every item row (folder root, tree sub-row, MRU file row)
 * forwards mousedown to `onExternalDragStart` (FilesPanel's useDragDrop
 * handleExternalMouseDown) so dragging a row onto a vault folder imports
 * it there. Clicks/context-menu/× keep working — useDragDrop's 5px drag
 * threshold tolerates click jitter, and its interactive-element guard
 * ignores mousedown on the × button.
 */

import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { X, SquareArrowOutUpRight, Info } from 'lucide-react';
import { ChevronRight } from 'lucide-react';
import type { VaultEntry } from '@folyn/vault-provider';
import { useExternalFolderStore } from '@/store/externalFolderStore';
import { isUnderFolder } from '@/utils/isUnderFolder';
import { ItemInfoDialog, type ItemInfoDialogTarget } from './ItemInfoDialog';
import { useExternalFileStore } from '@/store/externalFileStore';
import { useImportFlowStore } from '@/store/importFlowStore';
import { useEditorStore } from '@/store/editorStore';
import { openFile } from '@/services/editorIoService';
import { FileIcon } from '@/components/icons/FileIcon';
import { ThemeIcon } from '@/components/icons/ThemeIcon';
import { clampMenuPosition } from '@/utils/menuPosition';

/** Item row padding mirrors FileTreeItem: base 12px + 16px per depth.
 *  Top-level external file rows sit at 28px — one chevron column in — so
 *  their icon aligns with the folder roots' icon column (files inside a
 *  folder tree use the same offset relative to their parent dir). */
const FILE_ROW_PADDING = 28;

/** Which row the menu targets. `root` = a registered external folder (refresh/
 *  remove apply); `dir` = a subdirectory inside it; `file` = an openable file. */
interface ExternalMenuData {
  x: number;
  y: number;
  path: string;
  name: string;
  kind: 'root' | 'dir' | 'file';
}

export interface ExternalSectionProps {
  /** Mouse-drag source for import-to-vault: FilesPanel's useDragDrop
   *  `handleExternalMouseDown`, wired on every draggable item row. */
  onExternalDragStart?: (e: React.MouseEvent, path: string) => void;
}

export function ExternalSection({ onExternalDragStart }: ExternalSectionProps): React.JSX.Element | null {
  const { t } = useTranslation();
  const folders = useExternalFolderStore((s) => s.folders);
  const removeFolder = useExternalFolderStore((s) => s.removeFolder);
  const refreshFolder = useExternalFolderStore((s) => s.refreshFolder);
  const files = useExternalFileStore((s) => s.files);
  const removeFile = useExternalFileStore((s) => s.removeFile);
  const tabs = useEditorStore((s) => s.tabs);
  const activeTabId = useEditorStore((s) => s.activeTabId);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
  const [collapsed, setCollapsed] = useState(false);
  const [menu, setMenu] = useState<ExternalMenuData | null>(null);
  // 「显示简介」对话框目标（外部条目 → isExternal=true，路径已是绝对）。
  const [infoTarget, setInfoTarget] = useState<ItemInfoDialogTarget | null>(null);

  // Close the context menu on click outside (same pattern as ContextMenu).
  const closeMenuRef = useRef(() => setMenu(null));
  useEffect(() => {
    if (!menu) return;
    document.addEventListener('mousedown', closeMenuRef.current);
    return () => document.removeEventListener('mousedown', closeMenuRef.current);
  }, [menu]);

  const handleOpenMenu = useCallback((e: React.MouseEvent, path: string, name: string, kind: ExternalMenuData['kind']) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, path, name, kind });
  }, []);

  const copyToClipboard = useCallback((text: string) => {
    navigator.clipboard.writeText(text);
    setMenu(null);
  }, []);

  /** Reveal in the OS file manager: a directory opens itself, a file opens its
   *  containing folder. External paths are already absolute — no vault base
   *  resolution needed (unlike ContextMenu.openInFileManager). */
  const revealInFileManager = useCallback(async (path: string, kind: ExternalMenuData['kind']) => {
    try {
      const { openPath } = await import('@tauri-apps/plugin-opener');
      let target = path;
      if (kind === 'file') {
        const { dirname } = await import('@tauri-apps/api/path');
        target = await dirname(path);
      }
      await openPath(target);
    } catch (err) {
      console.warn('[ExternalSection] open in file manager failed:', err);
    }
    setMenu(null);
  }, []);

  const handleToggleDir = useCallback((dirPath: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (prev.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  }, []);

  const handleFileClick = useCallback(
    (path: string, name: string) => {
      // Idempotent: an existing ext tab is activated, not duplicated.
      void openFile(path, name);
    },
    [],
  );

  const renderTree = useMemo(
    () =>
      (items: VaultEntry[], depth: number): React.JSX.Element[] =>
        items.map((item) => {
          const isActive =
            tabs.find((t) => t.path === item.path)?.id === activeTabId;
          const paddingLeft = `${12 + depth * 16}px`;

          if (item.type === 'dir') {
            const isExpanded = expandedDirs.has(item.path);
            return (
              <div key={item.path}>
                <div
                  className="ft-item flex items-center gap-[5px] py-1 cursor-pointer text-[calc(var(--ui-font-size)-2px)] select-none relative font-medium text-t2 hover:bg-hov hover:text-t1"
                  style={{ paddingLeft, paddingRight: '12px' }}
                  data-dirpath={item.path}
                  onMouseDown={(e) => onExternalDragStart?.(e, item.path)}
                  onClick={() => handleToggleDir(item.path)}
                  onContextMenu={(e) => handleOpenMenu(e, item.path, item.name, 'dir')}
                >
                  <ChevronRight
                    size={12}
                    className={`shrink-0 transition-transform duration-[120ms]${isExpanded ? ' rotate-90' : ''}`}
                  />
                  <span className="ft-ico shrink-0 w-4 h-4 flex items-center justify-center [&>svg]:block [&>svg]:shrink-0">
                    <FileIcon filename={item.name} isDir />
                  </span>
                  <span className="truncate">{item.name}</span>
                </div>
                {isExpanded && renderTree(item.children ?? [], depth + 1)}
              </div>
            );
          }

          return (
            <div
              key={item.path}
              className={`ft-item flex items-center gap-[5px] py-1 cursor-pointer text-[calc(var(--ui-font-size)-2px)] select-none relative${isActive ? ' active bg-accdim text-acc' : ' text-t2 hover:bg-hov hover:text-t1'}`}
              style={{ paddingLeft: `${28 + depth * 16}px`, paddingRight: '12px' }}
              onClick={() => handleFileClick(item.path, item.name)}
              onMouseDown={(e) => onExternalDragStart?.(e, item.path)}
              onContextMenu={(e) => handleOpenMenu(e, item.path, item.name, 'file')}
              title={item.path}
            >
              <span className="ft-ico shrink-0 w-4 h-4 flex items-center justify-center [&>svg]:block [&>svg]:shrink-0"><FileIcon filename={item.name} /></span>
              <span className="truncate">{item.name}</span>
            </div>
          );
        }),
    [expandedDirs, tabs, activeTabId, handleToggleDir, handleFileClick, handleOpenMenu, onExternalDragStart],
  );

  // Files already reachable through a registered folder's tree are hidden
  // (the folder row covers them; remove the folder and they reappear).
  const visibleFiles = useMemo(
    () => files.filter((f) => !folders.some((fo) => isUnderFolder(f.path, fo.path))),
    [files, folders],
  );

  // Hidden entirely when nothing is registered (unfiltered — a file under a
  // folder still counts: its folder alone keeps the section alive).
  if (folders.length === 0 && files.length === 0) return null;

  return (
    <div className="flex min-h-0 flex-col bg-surf pb-1">
      {/* Header: icon + accent label + count chip + collapse chevron. It sits
          outside the list scroller, so it is pinned above the rows and never
          scrolls (sticky inside the list broke once the list got its own
          scroll container in the host). */}
      <div
        className="shrink-0 bg-surf px-3 pt-1 pb-[2px] flex items-center gap-[5px] cursor-pointer select-none text-[calc(var(--ui-font-size)-4px)]"
        onClick={() => setCollapsed((v) => !v)}
      >
        <SquareArrowOutUpRight size={12} className="shrink-0 text-acc" />
        <span className="font-semibold text-acc">{t('sidebar:filesPanel.external.title')}</span>
        <span className="text-t3 truncate">
          <span>{t('sidebar:filesPanel.external.folderCount', { count: folders.length })}</span>
          {' \u00b7 '}
          <span>{t('sidebar:filesPanel.external.fileCount', { count: visibleFiles.length })}</span>
        </span>
        <ChevronRight
          size={12}
          className={`ml-auto shrink-0 text-t3 transition-transform duration-[120ms]${collapsed ? '' : ' rotate-90'}`}
        />
      </div>
      {!collapsed && (
        <div className="min-h-0 flex-1 overflow-y-auto pr-2.5 [scrollbar-width:none] hover:[scrollbar-width:thin] [&::-webkit-scrollbar]:w-0 [&:hover::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:bg-t4 [&::-webkit-scrollbar-thumb]:rounded-[3px] [&::-webkit-scrollbar-track]:bg-transparent">
          {folders.map((folder) => (
            <div key={folder.path} className="mb-[2px]">
              <div
                className="ft-item group flex items-center gap-[5px] py-1 cursor-pointer text-[calc(var(--ui-font-size)-2px)] select-none relative font-medium text-t2 hover:bg-hov hover:text-t1"
                style={{ paddingLeft: '12px', paddingRight: '12px' }}
                data-dirpath={folder.path}
                onMouseDown={(e) => onExternalDragStart?.(e, folder.path)}
                onClick={() => handleToggleDir(folder.path)}
                onContextMenu={(e) => handleOpenMenu(e, folder.path, folder.name, 'root')}
                title={folder.path}
              >
                <ChevronRight
                  size={12}
                  className={`shrink-0 transition-transform duration-[120ms]${expandedDirs.has(folder.path) ? ' rotate-90' : ''}`}
                />
                <span className="ft-ico shrink-0 w-4 h-4 flex items-center justify-center [&>svg]:block [&>svg]:shrink-0">
                  <FileIcon filename={folder.name} isDir />
                </span>
                <span className="truncate">{folder.name}</span>
                <button
                  className="ml-auto shrink-0 w-5 h-5 rounded-[4px] border-none bg-transparent text-t3 cursor-pointer flex items-center justify-center opacity-0 group-hover:opacity-100 hover:bg-hov hover:text-t1"
                  title={t('sidebar:filesPanel.external.removeFolder')}
                  aria-label={t('sidebar:filesPanel.external.removeFolder')}
                  onClick={(e) => {
                    e.stopPropagation();
                    removeFolder(folder.path);
                  }}
                >
                  <X size={12} />
                </button>
              </div>
              {folder.error && (
                <div className="px-3 py-1 text-[calc(var(--ui-font-size)-4px)] text-t3 italic">
                  {folder.error}
                </div>
              )}
              {expandedDirs.has(folder.path) && renderTree(folder.tree, 1)}
            </div>
          ))}

          {/* External file rows (MRU order). × removes the ROW only — the
              open tab is untouched. */}
          {visibleFiles.map((item) => {
            const isActive =
              tabs.find((t) => t.path === item.path)?.id === activeTabId;
            return (
              <div
                key={item.path}
                className={`ft-item group flex items-center gap-[5px] py-1 cursor-pointer text-[calc(var(--ui-font-size)-2px)] select-none relative${isActive ? ' active bg-accdim text-acc' : ' text-t2 hover:bg-hov hover:text-t1'}`}
                style={{ paddingLeft: `${FILE_ROW_PADDING}px`, paddingRight: '12px' }}
                onClick={() => handleFileClick(item.path, item.name)}
                onMouseDown={(e) => onExternalDragStart?.(e, item.path)}
                onContextMenu={(e) => handleOpenMenu(e, item.path, item.name, 'file')}
                title={item.path}
              >
                <span className="ft-ico shrink-0 w-4 h-4 flex items-center justify-center [&>svg]:block [&>svg]:shrink-0">
                  <FileIcon filename={item.name} />
                </span>
                <span className="truncate">{item.name}</span>
                <button
                  className="ml-auto shrink-0 w-5 h-5 rounded-[4px] border-none bg-transparent text-t3 cursor-pointer flex items-center justify-center opacity-0 group-hover:opacity-100 hover:bg-hov hover:text-t1"
                  title={t('sidebar:filesPanel.external.removeFile')}
                  aria-label={t('sidebar:filesPanel.external.removeFile')}
                  onClick={(e) => {
                    e.stopPropagation();
                    removeFile(item.path);
                  }}
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {menu && (
        <div
          className="fixed z-[1000] min-w-[160px] py-1 bg-panel border border-brd rounded-lg shadow-[0_4px_16px_rgba(0,0,0,.12)]"
          ref={(el) => {
            if (!el) return;
            const rect = el.getBoundingClientRect();
            const { top, left, maxHeight } = clampMenuPosition(
              { x: menu.x, y: menu.y, width: rect.width, height: rect.height },
              { innerWidth: window.innerWidth, innerHeight: window.innerHeight },
            );
            el.style.top = `${top}px`;
            el.style.left = `${left}px`;
            if (maxHeight != null) {
              el.style.maxHeight = `${maxHeight}px`;
              el.style.overflowY = 'auto';
            }
          }}
          style={{ top: menu.y, left: menu.x }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {menu.kind === 'file' && (
            <button
              className="flex items-center gap-1.5 w-full py-1.5 px-3.5 text-xs text-left cursor-pointer bg-transparent border-none text-t1 hover:bg-hov"
              onClick={() => {
                void openFile(menu.path, menu.name);
                setMenu(null);
              }}
            >
              <ThemeIcon name="file-viewer" size={14} /> {t('sidebar:contextMenu.open')}
            </button>
          )}
          {menu.kind === 'root' && (
            <button
              className="flex items-center gap-1.5 w-full py-1.5 px-3.5 text-xs text-left cursor-pointer bg-transparent border-none text-t1 hover:bg-hov"
              onClick={() => {
                void refreshFolder(menu.path);
                setMenu(null);
              }}
            >
              <ThemeIcon name="updateFolders" size={14} /> {t('sidebar:contextMenu.refresh')}
            </button>
          )}
          {menu.kind === 'file' && <div className="h-px mx-2 my-1 bg-brd" />}
          <button
            className="flex items-center gap-1.5 w-full py-1.5 px-3.5 text-xs text-left cursor-pointer bg-transparent border-none text-t1 hover:bg-hov"
            onClick={() => {
              void useImportFlowStore.getState().startImport([menu.path]);
              setMenu(null);
            }}
          >
            <ThemeIcon name="copyOfFolder" size={14} /> {t('sidebar:contextMenu.importToVault')}
          </button>
          <button
            className="flex items-center gap-1.5 w-full py-1.5 px-3.5 text-xs text-left cursor-pointer bg-transparent border-none text-t1 hover:bg-hov"
            onClick={() => copyToClipboard(menu.name)}
          >
            <ThemeIcon name="copyOfFolder" size={14} /> {t('sidebar:contextMenu.copyFileName')}
          </button>
          <button
            className="flex items-center gap-1.5 w-full py-1.5 px-3.5 text-xs text-left cursor-pointer bg-transparent border-none text-t1 hover:bg-hov"
            onClick={() => copyToClipboard(menu.path)}
          >
            <ThemeIcon name="copyOfFolder" size={14} /> {t('sidebar:contextMenu.copyAbsolutePath')}
          </button>
          <div className="h-px mx-2 my-1 bg-brd" />
          <button
            className="flex items-center gap-1.5 w-full py-1.5 px-3.5 text-xs text-left cursor-pointer bg-transparent border-none text-t1 hover:bg-hov"
            onClick={() => void revealInFileManager(menu.path, menu.kind)}
          >
            <SquareArrowOutUpRight size={14} className="text-t3" /> {t('sidebar:contextMenu.openInFileManager')}
          </button>
          <button
            className="flex items-center gap-1.5 w-full py-1.5 px-3.5 text-xs text-left cursor-pointer bg-transparent border-none text-t1 hover:bg-hov"
            onClick={() => {
              setInfoTarget({ path: menu.path, name: menu.name, isExternal: true });
              setMenu(null);
            }}
          >
            <Info size={14} className="text-t3" /> {t('sidebar:contextMenu.showInfo')}
          </button>
          {menu.kind === 'root' && (
            <>
              <div className="h-px mx-2 my-1 bg-brd" />
              <button
                className="flex items-center gap-1.5 w-full py-1.5 px-3.5 text-xs text-left cursor-pointer bg-transparent border-none text-[#e05252] hover:bg-[rgba(224,82,82,.08)]"
                onClick={() => {
                  removeFolder(menu.path);
                  setMenu(null);
                }}
              >
                <ThemeIcon name="delete" size={14} /> {t('sidebar:filesPanel.external.removeFolder')}
              </button>
            </>
          )}
        </div>
      )}

      {/* 显示简介（Get Info）对话框——外部路径直连 stat。 */}
      <ItemInfoDialog target={infoTarget} onClose={() => setInfoTarget(null)} />
    </div>
  );
}
