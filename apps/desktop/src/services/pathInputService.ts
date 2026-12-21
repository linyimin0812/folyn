/**
 * Path-input service — typed/pasted absolute-path resolution for the command
 * palette and the pet-panel search (PRD 11-28-open-external-path).
 *
 * Both surfaces let the user type an OS path (`/Users/…`, `~/…`, `$HOME/…`,
 * `C:\…`) instead of reaching for the OS file dialog. This module owns the
 * shared, React-free pipeline:
 *
 *   - `isPathQuery`      — path-mode trigger predicate (reuses `isExternalPath`
 *                          so the trigger can never drift from the external
 *                          IO routing predicate).
 *   - `resolvePathQuery` — stat the resolved path → ✓ file / ✓ folder /
 *                          ✗ missing / ✗ inaccessible.
 *   - `listCompletions`  — prefix-match the typed last segment against the
 *                          parent directory's entries (shell-style completion).
 *   - `splitPathQuery`   — raw-query segmentation used to insert a completion
 *                          back into the typed query, keeping the user's
 *                          `~` / `$HOME` / separator form intact.
 *
 * Debounce + stale-result guarding live in `hooks/usePathQuery.ts`; this
 * module is a pure async service (no timers, no React) so it is safe to use
 * from any window realm (the pet panel imports it too).
 */

import { isExternalPath } from '@/utils/isExternalPath';
import { resolveAbsolutePath } from '@/services/externalFileProvider';

/** Cap on completion candidates (PRD: 结果上限 ~20 条). */
export const COMPLETION_CAP = 20;

/**
 * Entries never worth completing. Mirrors externalFolderStore's SKIP_DIRS —
 * dependency trees and OS noise. Dotfiles are NOT skipped here, unlike the
 * Files-panel tree: the PRD wants them listed, sorted last.
 */
const SKIP_ENTRIES = new Set(['node_modules', '.git', '.DS_Store']);

export type PathResolutionStatus = 'file' | 'dir' | 'missing' | 'inaccessible';

export interface PathResolution {
  status: PathResolutionStatus;
  /** Resolved absolute path (what `openExternalPaths` receives). */
  absPath: string;
  /** Last path segment (display name). */
  name: string;
}

export interface PathCompletion {
  /** Entry name — what gets spliced into the typed query on completion. */
  name: string;
  kind: 'file' | 'dir';
  /** Resolved absolute path (what `openExternalPaths` receives). */
  absPath: string;
}

/** readDir entry shape from @tauri-apps/plugin-fs v2 — name + type flags
 *  only (the mock's entries omit `isSymlink`; reading it stays falsy). */
interface DirEntry {
  name: string;
  isDirectory: boolean;
  isFile: boolean;
  isSymlink?: boolean;
}

/**
 * Normalize a typed/pasted path query:
 *   1. trim surrounding whitespace (paste artifacts);
 *   2. strip ONE pair of wrapping quotes (double or single) — terminals and
 *      docs copy paths quoted when they contain spaces;
 *   3. unescape shell-style backslash escapes — but ONLY before a space,
 *      quote, or another backslash, so Windows separators (`C:\Users\x`)
 *      survive untouched (a backslash before any other character is a real
 *      path separator, not an escape).
 */
export function normalizePathQuery(rawQuery: string): string {
  let q = rawQuery.trim();
  if (q.length >= 2) {
    const first = q[0];
    const last = q[q.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      q = q.slice(1, -1);
    }
  }
  if (/^file:\/\//i.test(q)) {
    try {
      const url = new URL(q);
      if (url.hostname || /%2f|%00/i.test(url.pathname)) return q;
      // Browser URLs encode filenames and prefix Windows drive letters with '/'.
      return decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:\/)/, '$1');
    } catch {
      // An incomplete URL or percent escape can occur while typing.
      return q;
    }
  }
  return q.replace(/\\([\\ "'])/g, '$1');
}

/** True when the (normalized) query is path-shaped → the palette / pet-panel
 *  search switch to path mode. Single shared predicate so trigger behavior
 *  is identical across both surfaces. */
export function isPathQuery(query: string): boolean {
  return isExternalPath(normalizePathQuery(query));
}

/** Strip trailing path separators, keeping a bare root (`/`, `C:\`) intact —
 *  stripping a root would yield an empty/invalid fs path. */
function stripTrailingSep(p: string): string {
  if (p === '/' || /^[A-Za-z]:[\\/]$/.test(p)) return p;
  return p.replace(/[/\\]+$/, '');
}

/** Ensure `p` ends with exactly one separator, in the style `p` itself uses
 *  (backslash for Windows-style paths) — safe to concat a name onto. */
function withTrailingSep(p: string): string {
  if (p.endsWith('/') || p.endsWith('\\')) return p;
  return p + (p.includes('\\') ? '\\' : '/');
}

/** Last path segment (display name). */
function lastNameOf(p: string): string {
  const trimmed = stripTrailingSep(p);
  const i = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return i === -1 ? trimmed : trimmed.substring(i + 1) || trimmed;
}

/** stat failure → 'missing' vs 'inaccessible'. Tauri fs rejections surface
 *  the Rust io::Error text ("entity not found", "permission denied (os
 *  error 13)"); permission-shaped failures are reported as inaccessible so
 *  the user knows the path exists but can't be read. Unknown failures fall
 *  back to 'missing' — the overwhelmingly common case. */
const INACCESSIBLE_MARKERS =
  /permission|forbidden|denied|eacces|eperm|os error 13\b|os error 5\b/i;

function classifyStatError(err: unknown): PathResolutionStatus {
  const message = (err as { message?: unknown } | null | undefined)?.message;
  const text = String(message ?? err);
  return INACCESSIBLE_MARKERS.test(text) ? 'inaccessible' : 'missing';
}

/**
 * Resolve a path query against the real filesystem. Returns `null` when the
 * query is not path-shaped (caller keeps its normal search mode). The
 * resolved `absPath` is what `openExternalPaths` should receive; `status`
 * drives the ✓/✗ feedback row.
 */
export async function resolvePathQuery(rawQuery: string): Promise<PathResolution | null> {
  const q = normalizePathQuery(rawQuery);
  if (!isExternalPath(q)) return null;
  const absPath = stripTrailingSep(await resolveAbsolutePath(q));
  const resolution: PathResolution = { status: 'missing', absPath, name: lastNameOf(absPath) };
  try {
    const { stat } = await import('@tauri-apps/plugin-fs');
    const info = await stat(absPath);
    // stat follows symlinks; anything that is not a directory reads as a
    // file (a socket/device would fail on open with its own error surface).
    resolution.status = info.isDirectory ? 'dir' : 'file';
  } catch (err) {
    resolution.status = classifyStatError(err);
  }
  return resolution;
}

/** Where completions come from for a query: the parent directory to list and
 *  the typed last segment to prefix-match. `parentDir` carries a trailing
 *  separator (concat a name onto it directly); `null` when no parent can be
 *  derived (unresolvable home-relative shorthand etc.). */
interface CompletionTarget {
  parentDir: string | null;
  leafPrefix: string;
}

async function completionTarget(q: string): Promise<CompletionTarget> {
  // A bare `~` / `$HOME` means "the home directory itself" — complete its
  // children, mirroring the shell (`~<Tab>` lists the home dir).
  if (q === '~' || q === '$HOME') {
    return { parentDir: withTrailingSep(await resolveAbsolutePath(q)), leafPrefix: '' };
  }
  const abs = stripTrailingSep(await resolveAbsolutePath(q));
  // Trailing separator → complete the NEXT segment from scratch.
  if (q.endsWith('/') || q.endsWith('\\')) {
    return { parentDir: withTrailingSep(abs), leafPrefix: '' };
  }
  const i = Math.max(abs.lastIndexOf('/'), abs.lastIndexOf('\\'));
  if (i === -1) return { parentDir: null, leafPrefix: '' };
  // Keep the separator on the parent (substring(0, i + 1)); a root-level
  // entry (`/foo`) naturally yields parent `/`.
  return { parentDir: abs.substring(0, i + 1), leafPrefix: abs.substring(i + 1) };
}

/**
 * Shell-style completion candidates for a path query: the parent directory's
 * entries whose names prefix-match the typed last segment (case-insensitive
 * — completion repairs the typed casing). Sorted per the PRD: exact full hit
 * first, then name order, dotfiles last; capped at {@link COMPLETION_CAP}.
 * Returns `[]` when the query is not path-shaped or the parent can't be read
 * (the resolution status row is the error surface, not the completion list).
 */
export async function listCompletions(rawQuery: string): Promise<PathCompletion[]> {
  const q = normalizePathQuery(rawQuery);
  if (!isExternalPath(q)) return [];
  const { parentDir, leafPrefix } = await completionTarget(q);
  if (!parentDir) return [];
  let entries: DirEntry[];
  try {
    const { readDir } = await import('@tauri-apps/plugin-fs');
    entries = (await readDir(stripTrailingSep(parentDir))) as DirEntry[];
  } catch {
    return [];
  }
  const leaf = leafPrefix.toLowerCase();
  const hits = entries.filter(
    (e) => !SKIP_ENTRIES.has(e.name) && (leaf === '' || e.name.toLowerCase().startsWith(leaf)),
  );
  // Sort BEFORE capping so the best candidates survive the cut.
  hits.sort((a, b) => {
    const rank = (e: DirEntry): [number, number, string] => [
      e.name.toLowerCase() === leaf ? 0 : 1,
      e.name.startsWith('.') ? 1 : 0,
      e.name.toLowerCase(),
    ];
    const ra = rank(a);
    const rb = rank(b);
    return ra[0] - rb[0] || ra[1] - rb[1] || ra[2].localeCompare(rb[2]);
  });
  const completions: PathCompletion[] = [];
  for (const e of hits) {
    if (completions.length >= COMPLETION_CAP) break;
    completions.push({
      name: e.name,
      kind: e.isDirectory ? 'dir' : 'file',
      absPath: parentDir + e.name,
    });
  }
  return completions;
}

export interface PathQuerySplit {
  /** Query up to and including the last separator — the insertion prefix for
   *  a completion (keeps the user's `~` / `$HOME` / separator form). */
  prefix: string;
  /** Typed last segment (may be partial, may be empty). */
  lastSegment: string;
  /** Separator the query itself uses — appended after a completed directory
   *  name so completions chain (`~/Doc` → `~/Documents/`). */
  separator: string;
}

/**
 * Split the RAW (normalized) query for completion insertion — at the query
 * level, not the resolved-absolute level, so completing `~/Doc` stays
 * `~/Documents/` instead of rewriting to `/Users/…/Documents/`.
 */
export function splitPathQuery(rawQuery: string): PathQuerySplit {
  const q = normalizePathQuery(rawQuery);
  if (q === '~' || q === '$HOME') {
    return { prefix: `${q}/`, lastSegment: '', separator: '/' };
  }
  // Windows-style queries use `\`; mixed forms pick the separator of the
  // LAST boundary so insertion matches what the user typed most recently.
  const lastBack = q.lastIndexOf('\\');
  const lastFwd = q.lastIndexOf('/');
  const separator = lastFwd === -1 || lastBack > lastFwd ? '\\' : '/';
  if (q.endsWith(separator)) {
    return { prefix: q, lastSegment: '', separator };
  }
  const i = q.lastIndexOf(separator);
  if (i === -1) return { prefix: '', lastSegment: q, separator };
  return { prefix: q.substring(0, i + 1), lastSegment: q.substring(i + 1), separator };
}
