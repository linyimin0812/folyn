/**
 * usePathQuery — live resolution + completion state for a path-mode query
 * (PRD 11-28-open-external-path).
 *
 * Wraps `pathInputService.resolvePathQuery` / `listCompletions` behind a
 * ~200ms debounce (one stat + one readDir per keystroke burst, not per key)
 * and a stale-result guard (only the newest query's results land in state,
 * so out-of-order async completions can never flash the wrong list).
 *
 * Realm-safe: no store imports, no static Tauri imports — used by both the
 * command palette (main window) and the pet-panel search (separate realm).
 * The ACTION paths (Enter/Tab) re-resolve synchronously in the callers so
 * they never act on state that lags the query inside the debounce window.
 */

import { useEffect, useState } from 'react';
import {
  isPathQuery,
  listCompletions,
  resolvePathQuery,
  type PathCompletion,
  type PathResolution,
} from '@/services/pathInputService';

/** Keystroke-burst debounce: fast typists shouldn't pay a stat + readDir per
 *  key, but the lag must stay imperceptible for the paste-then-Enter flow.
 *  Exported for tests. */
export const DEBOUNCE_MS = 200;

export interface PathQueryState {
  /** True when the (normalized) query is path-shaped AND enabled — the
   *  caller switches its input surface to path mode. Derived per render,
   *  never sticky: backspacing below the path prefix exits path mode. */
  isPath: boolean;
  /** Resolved status of the typed path (null while pending / not a path). */
  resolution: PathResolution | null;
  /** Completion candidates for the typed last segment. */
  completions: PathCompletion[];
}

/**
 * @param query the raw search query (drives path-mode detection).
 * @param opts.enabled extra gate for callers whose query syntax overloads
 *   the path prefix (the pet-panel search reserves a bare `/` or
 *   single-segment `/xyz` for extension browse mode); default true.
 */
export function usePathQuery(
  query: string,
  opts?: { enabled?: boolean },
): PathQueryState {
  const isPath = (opts?.enabled ?? true) && isPathQuery(query);
  const [resolution, setResolution] = useState<PathResolution | null>(null);
  const [completions, setCompletions] = useState<PathCompletion[]>([]);

  useEffect(() => {
    if (!isPath) {
      // Leaving path mode (query cleared / stopped being path-shaped):
      // drop stale rows immediately so they never flash in fuzzy mode.
      setResolution(null);
      setCompletions([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const res = await resolvePathQuery(query);
          if (cancelled) return;
          setResolution(res);
          const comps = await listCompletions(query);
          if (cancelled) return;
          setCompletions(comps);
        } catch (err) {
          console.warn('[usePathQuery] resolve failed:', err);
          if (!cancelled) {
            setResolution(null);
            setCompletions([]);
          }
        }
      })();
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, isPath]);

  return { isPath, resolution, completions };
}
