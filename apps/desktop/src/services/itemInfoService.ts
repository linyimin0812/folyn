/**
 * 「显示简介」(Get Info) 服务：侧栏文件右键菜单的文件信息数据源。
 *
 * 职责单一——把一个侧栏条目（vault 相对路径或外部绝对路径）解析为绝对
 * 路径并 stat 一次，返回对话框渲染所需的字段：
 *   - kind：文件 / 文件夹（以 stat 为准，而非菜单给的类型——菜单类型来自
 *     树快照，可能过期）
 *   - typeLabel：人类可读类型（扩展名处理器 label 或「文件夹」）
 *   - size：字节数（文件夹为 null——平台语义不一，不猜）
 *   - mtime / birthtime：最后修改 / 创建时间（平台不可用时为 null）
 *   - absPath：平台原生绝对路径（与「复制绝对路径」同源，Windows 反斜杠）
 *
 * stat 失败（文件被外部删除、权限）返回 null，由调用方决定提示——数据
 * 不存在时对话框比报错更好。
 */

import { getHandlerByExtension } from '@/components/file-types/registry';
import { pickCatalogText } from '@/store/extensionStore';
import { resolveBasePath } from '@/utils/pathResolver';
import { useVaultStore } from '@/store/vaultStore';

export interface ItemInfoRequest {
  /** 侧栏条目路径：vault 相对路径，或（isExternal）绝对路径。 */
  path: string;
  /** 显示名（树快照）。 */
  name: string;
  /** 外部文件/文件夹（ExternalSection）：路径已是绝对路径。 */
  isExternal: boolean;
  /** i18n 语言，用于扩展名处理器 label 的本地化挑选。 */
  language: string;
}

export interface ItemInfo {
  name: string;
  kind: 'file' | 'dir';
  /** 人类可读类型：处理器 label（如「Markdown」「Excalidraw」）或「文件夹」。 */
  typeLabel: string;
  /** 字节数；文件夹 / 未知为 null。 */
  size: number | null;
  /** 最后修改时间；平台不可用为 null。 */
  mtime: Date | null;
  /** 创建时间；平台不可用为 null。 */
  birthtime: Date | null;
  /** 平台原生绝对路径。 */
  absPath: string;
}

/** 解析为绝对路径：vault 相对 → join(base)（沿用 ContextMenu 的
 *  resolveAbsoluteVaultPath 语义）；外部路径原样。 */
async function resolveAbs(path: string, isExternal: boolean): Promise<string | null> {
  if (isExternal) return path;
  const vault = useVaultStore.getState().currentVault;
  if (!vault?.basePath) return null;
  const base = await resolveBasePath(vault.basePath);
  if (!path) return base;
  const { join } = await import('@tauri-apps/api/path');
  return join(base, path);
}

/** stat → ItemInfo；失败（不存在/无权限/非 Tauri 环境）返回 null。 */
export async function fetchItemInfo(req: ItemInfoRequest): Promise<ItemInfo | null> {
  try {
    const absPath = await resolveAbs(req.path, req.isExternal);
    if (!absPath) return null;
    const { stat } = await import('@tauri-apps/plugin-fs');
    const s = await stat(absPath);
    const kind: 'file' | 'dir' = s.isDirectory ? 'dir' : 'file';
    let typeLabel: string;
    if (kind === 'dir') {
      typeLabel = '';
    } else {
      const ext = req.name.includes('.') ? req.name.split('.').pop()!.toLowerCase() : '';
      const handler = ext ? getHandlerByExtension(ext) : undefined;
      typeLabel = handler
        ? (pickCatalogText(handler.label, req.language) ?? handler.id)
        : (ext ? ext.toUpperCase() : '');
    }
    return {
      name: req.name,
      kind,
      typeLabel,
      size: s.isFile ? s.size : null,
      mtime: s.mtime ?? null,
      birthtime: s.birthtime ?? null,
      absPath,
    };
  } catch {
    return null;
  }
}

export function formatItemSize(size: number | null): string {
  if (size == null) return '—';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 * 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
  return `${(size / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** 2026-11-29 14:05:09（本机时区，秒粒度）——与版本历史面板同一格式。 */
export function formatItemDate(d: Date | null): string {
  if (!d) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
