/**
 * Vault-backed comment persistence.
 *
 * Each document owns one JSON file under `.folyn/comments/`:
 *   { version: 1, documentPath, threads: CommentThread[] }
 * Writing comments never touches the document content itself. Because the
 * directory lives inside the vault, copying/syncing the whole vault carries
 * comments along; copying a single document does not.
 *
 * Externally opened documents have no vault to carry their comments, so they
 * are stored machine-locally under `~/.folyn/external-comments/`, keyed by the
 * document's resolved absolute path. They follow the same JSON shape and
 * never touch the external document or its directory.
 */

import type { CommentReply, CommentStatus, CommentThread, TextAnchor } from './anchor';
import { suppressWatcherFor } from '@/utils/fileWatcher';
import { isExternalPath } from '@/utils/isExternalPath';
import { resolveAbsolutePath } from '@/services/externalFileProvider';

export const COMMENTS_DIR = '.folyn/comments';
export const COMMENTS_VERSION = 1;
const EXTERNAL_COMMENTS_DIRNAME = 'external-comments';

interface StoredCommentsFile {
  version: number;
  documentPath: string;
  threads: CommentThread[];
}

function hashString(input: string): string {
  let h = 5381;
  for (let i = 0; i < input.length; i++) {
    h = ((h << 5) + h + input.charCodeAt(i)) >>> 0;
  }
  return h.toString(36);
}

export function commentFileName(docPath: string): string {
  const encoded = encodeURIComponent(docPath);
  if (encoded.length <= 180) return `${encoded}.json`;
  return `h-${hashString(docPath)}.json`;
}

export function commentFilePath(docPath: string): string {
  return `${COMMENTS_DIR}/${commentFileName(docPath)}`;
}

async function externalCommentPaths(docPath: string): Promise<{ dir: string; file: string }> {
  const { homeDir, join } = await import('@tauri-apps/api/path');
  const home = (await homeDir()).replace(/[/\\]+$/, '');
  const dir = await join(home, '.folyn', EXTERNAL_COMMENTS_DIRNAME);
  const abs = await resolveAbsolutePath(docPath);
  return { dir, file: await join(dir, commentFileName(abs)) };
}

async function getManager() {
  const { useVaultStore } = await import('@/store/vaultStore');
  return useVaultStore.getState().manager;
}

async function listCommentFileNames(): Promise<string[]> {
  try {
    const manager = await getManager();
    const entries = await manager.listFiles(COMMENTS_DIR, false, true);
    return entries.filter((e) => e.type === 'file' && e.name.endsWith('.json')).map((e) => e.name);
  } catch {
    return [];
  }
}

function normalizeStatus(value: unknown): CommentStatus {
  return value === 'pending' || value === 'resolved' ? value : 'normal';
}

function normalizeReply(value: unknown): CommentReply | null {
  if (!value || typeof value !== 'object') return null;
  const r = value as Record<string, unknown>;
  if (typeof r.text !== 'string') return null;
  return {
    id: typeof r.id === 'string' ? r.id : `reply-${Math.random().toString(36).slice(2)}`,
    author: r.author === 'ai' ? 'ai' : 'user',
    text: r.text,
    createdAt: typeof r.createdAt === 'number' ? r.createdAt : Date.now(),
  };
}

function normalizeAnchor(value: unknown, fallbackQuote: string): TextAnchor {
  const a = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const quote = typeof a.quote === 'string' ? a.quote : fallbackQuote;
  return {
    quote,
    prefix: typeof a.prefix === 'string' ? a.prefix : '',
    suffix: typeof a.suffix === 'string' ? a.suffix : '',
    start: typeof a.start === 'number' && Number.isFinite(a.start) ? a.start : 0,
    end: typeof a.end === 'number' && Number.isFinite(a.end) ? a.end : quote.length,
    ...(typeof a.quoteCount === 'number' && Number.isFinite(a.quoteCount)
      ? { quoteCount: a.quoteCount }
      : {}),
    ...(typeof a.heading === 'string' && a.heading ? { heading: a.heading } : {}),
  };
}

function normalizeThread(value: unknown, documentPath: string): CommentThread | null {
  if (!value || typeof value !== 'object') return null;
  const t = value as Record<string, unknown>;
  if (typeof t.id !== 'string' || !t.id) return null;
  const originalQuote = typeof t.originalQuote === 'string' ? t.originalQuote : '';
  const sourceAnchor = normalizeAnchor(t.sourceAnchor, originalQuote);
  const anchor = normalizeAnchor(t.anchor, sourceAnchor.quote);
  if (!anchor.quote && !sourceAnchor.quote) return null;
  const locatedRaw = t.located && typeof t.located === 'object'
    ? (t.located as Record<string, unknown>)
    : null;
  const located = locatedRaw && typeof locatedRaw.start === 'number' && typeof locatedRaw.end === 'number'
    ? {
        start: locatedRaw.start,
        end: locatedRaw.end,
        text: typeof locatedRaw.text === 'string' ? locatedRaw.text : anchor.quote,
      }
    : null;
  const locateState = t.locateState === 'modified' || t.locateState === 'unanchored'
    ? t.locateState
    : 'anchored';
  const replies = Array.isArray(t.replies)
    ? t.replies.map(normalizeReply).filter((r): r is CommentReply => r !== null)
    : [];
  const now = Date.now();
  return {
    id: t.id,
    documentPath: typeof t.documentPath === 'string' && t.documentPath ? t.documentPath : documentPath,
    originalQuote: originalQuote || sourceAnchor.quote,
    sourceAnchor,
    anchor,
    manual: t.manual === true,
    located,
    locateState,
    status: normalizeStatus(t.status),
    replies,
    createdAt: typeof t.createdAt === 'number' ? t.createdAt : now,
    updatedAt: typeof t.updatedAt === 'number' ? t.updatedAt : now,
  };
}

function parseCommentsFile(raw: string, expectedPath?: string): { documentPath: string; threads: CommentThread[] } | null {
  try {
    const parsed = JSON.parse(raw) as Partial<StoredCommentsFile>;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.threads)) return null;
    const documentPath = typeof parsed.documentPath === 'string' && parsed.documentPath
      ? parsed.documentPath
      : expectedPath ?? '';
    if (!documentPath) return null;
    const threads = parsed.threads
      .map((t) => normalizeThread(t, documentPath))
      .filter((t): t is CommentThread => t !== null);
    return { documentPath, threads };
  } catch {
    return null;
  }
}

/** Load the threads stored for one document (missing/corrupt file → []). */
export async function loadCommentThreads(docPath: string): Promise<CommentThread[]> {
  if (isExternalPath(docPath)) return loadExternalCommentThreads(docPath);
  try {
    const manager = await getManager();
    const raw = await manager.readFile(commentFilePath(docPath));
    const parsed = parseCommentsFile(raw, docPath);
    if (!parsed) return [];
    return parsed.threads.map((t) => ({ ...t, documentPath: docPath }));
  } catch {
    return [];
  }
}

async function loadExternalCommentThreads(docPath: string): Promise<CommentThread[]> {
  try {
    const { file } = await externalCommentPaths(docPath);
    const { exists, readTextFile } = await import('@tauri-apps/plugin-fs');
    if (!(await exists(file))) return [];
    const parsed = parseCommentsFile(await readTextFile(file), docPath);
    if (!parsed) return [];
    return parsed.threads.map((t) => ({ ...t, documentPath: docPath }));
  } catch (err) {
    console.warn('[CommentStorage] failed to read external comments:', err);
    return [];
  }
}

/** Persist one document's threads. Empty thread lists remove the file. */
export async function saveCommentThreads(docPath: string, threads: CommentThread[]): Promise<void> {
  if (isExternalPath(docPath)) return saveExternalCommentThreads(docPath, threads);
  const path = commentFilePath(docPath);
  suppressWatcherFor(path);
  const manager = await getManager();
  if (threads.length === 0) {
    try {
      await manager.deleteFile(path);
    } catch {
      // already absent
    }
    return;
  }
  const payload: StoredCommentsFile = {
    version: COMMENTS_VERSION,
    documentPath: docPath,
    threads: threads.map((t) => ({ ...t, documentPath: docPath })),
  };
  await manager.writeFile(path, JSON.stringify(payload, null, 2));
}

async function saveExternalCommentThreads(
  docPath: string,
  threads: CommentThread[],
): Promise<void> {
  const { dir, file } = await externalCommentPaths(docPath);
  const { exists, mkdir, remove, writeTextFile } = await import('@tauri-apps/plugin-fs');
  if (threads.length === 0) {
    try {
      if (await exists(file)) await remove(file);
    } catch {
      // already absent
    }
    return;
  }
  if (!(await exists(dir))) await mkdir(dir, { recursive: true });
  const payload: StoredCommentsFile = {
    version: COMMENTS_VERSION,
    documentPath: docPath,
    threads: threads.map((t) => ({ ...t, documentPath: docPath })),
  };
  await writeTextFile(file, JSON.stringify(payload, null, 2));
}

/** Remove the comment file for a document (whole-document deletion). */
export async function deleteDocumentComments(docPath: string): Promise<void> {
  if (isExternalPath(docPath)) {
    try {
      const { file } = await externalCommentPaths(docPath);
      const { exists, remove } = await import('@tauri-apps/plugin-fs');
      if (await exists(file)) await remove(file);
    } catch {
      // no comment file — nothing to delete
    }
    return;
  }
  try {
    const path = commentFilePath(docPath);
    suppressWatcherFor(path);
    const manager = await getManager();
    await manager.deleteFile(path);
  } catch {
    // no comment file — nothing to delete
  }
}

/**
 * Move comment ownership after an in-app rename/move. `oldPath` may be a
 * document or a directory prefix (directory rename). Returns moved count.
 */
export async function migrateCommentPaths(oldPath: string, newPath: string): Promise<number> {
  if (!oldPath || !newPath || oldPath === newPath) return 0;
  const manager = await getManager();
  const files = await listCommentFileNames();
  let moved = 0;
  for (const fileName of files) {
    let raw: string;
    try {
      raw = await manager.readFile(`${COMMENTS_DIR}/${fileName}`);
    } catch {
      continue;
    }
    const parsed = parseCommentsFile(raw);
    if (!parsed) continue;
    const { documentPath, threads } = parsed;
    let nextPath: string | null = null;
    if (documentPath === oldPath) nextPath = newPath;
    else if (documentPath.startsWith(`${oldPath}/`)) {
      nextPath = `${newPath}${documentPath.slice(oldPath.length)}`;
    }
    if (!nextPath || nextPath === documentPath) continue;
    const nextThreads = threads.map((t) => ({ ...t, documentPath: nextPath }));
    await saveCommentThreads(nextPath, nextThreads);
    if (commentFileName(nextPath) !== fileName) {
      try {
        await manager.deleteFile(`${COMMENTS_DIR}/${fileName}`);
      } catch {
        // best effort; new file already written
      }
    }
    moved++;
  }
  return moved;
}

/** Delete all comments belonging to documents under a deleted directory. */
export async function deleteCommentsUnder(dirPath: string): Promise<number> {
  const manager = await getManager();
  const files = await listCommentFileNames();
  let removed = 0;
  for (const fileName of files) {
    let raw: string;
    try {
      raw = await manager.readFile(`${COMMENTS_DIR}/${fileName}`);
    } catch {
      continue;
    }
    const parsed = parseCommentsFile(raw);
    if (!parsed) continue;
    const { documentPath } = parsed;
    // External documents live outside the vault and are never covered by a
    // vault directory deletion.
    if (isExternalPath(documentPath)) continue;
    if (documentPath === dirPath || documentPath.startsWith(`${dirPath}/`)) {
      try {
        await manager.deleteFile(`${COMMENTS_DIR}/${fileName}`);
        removed++;
      } catch {
        // ignore
      }
    }
  }
  return removed;
}

function flattenFilePaths(entries: Array<{ path: string; name: string; type: string; children?: Array<any> }>, parent = ''): string[] {
  const result: string[] = [];
  for (const entry of entries) {
    const path = entry.path || (parent ? `${parent}/${entry.name}` : entry.name);
    if (entry.type === 'dir') {
      if (Array.isArray(entry.children)) result.push(...flattenFilePaths(entry.children, path));
    } else {
      result.push(path);
    }
  }
  return result;
}

/**
 * Delete comment files whose document no longer exists in the vault. Called
 * after external Remove events are confirmed (never on a transient replace
 * save). Returns deleted count.
 */
export async function purgeOrphanCommentFiles(): Promise<number> {
  const manager = await getManager();
  let allFiles: string[];
  try {
    const tree = await manager.listFiles('', true, true);
    allFiles = flattenFilePaths(tree);
  } catch {
    return 0; // cannot verify existence → do not delete anything
  }
  const existing = new Set(allFiles);
  const files = await listCommentFileNames();
  let removed = 0;
  for (const fileName of files) {
    let raw: string;
    try {
      raw = await manager.readFile(`${COMMENTS_DIR}/${fileName}`);
    } catch {
      continue;
    }
    const parsed = parseCommentsFile(raw);
    if (!parsed) continue;
    // External documents are not part of the vault tree; their comment files
    // are stored in the app data directory and must not be purged here.
    if (isExternalPath(parsed.documentPath)) continue;
    if (!existing.has(parsed.documentPath)) {
      try {
        suppressWatcherFor(`${COMMENTS_DIR}/${fileName}`);
        await manager.deleteFile(`${COMMENTS_DIR}/${fileName}`);
        removed++;
      } catch {
        // ignore
      }
    }
  }
  return removed;
}
