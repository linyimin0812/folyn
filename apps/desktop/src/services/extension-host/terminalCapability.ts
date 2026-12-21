/**
 * PTY terminal sessions for trusted extensions (`terminal:*` fetch-RPC).
 *
 * The host already owns PTY-backed terminal sessions for its own terminal
 * dock (`terminal_create` / `terminal_write` / `terminal_resize` /
 * `terminal_kill` + `terminal-output` / `terminal-exit` events). Tool
 * windows live on an isolated origin and only speak fetch-RPC, so this module
 * bridges the two:
 *   - `terminal:create` spawns a session whose host id is namespaced by the
 *     extension id (an extension can never attach to the host's own sessions
 *     or another extension's).
 *   - `terminal-output` / `terminal-exit` events from Rust are buffered per
 *     session; `terminal:poll` long-polls (up to 15s, under the 30s fetch-RPC
 *     transport timeout) and drains base64 output chunks plus exit state.
 *   - write / resize / kill forward to the existing Rust commands after an
 *     ownership check.
 *
 * Raw PTY output is forwarded as base64 chunks (bytes round-trip intact to
 * xterm); output is capped per session so an unpolled runaway process cannot
 * grow the host webview's memory without bound.
 */

export interface TerminalCreateParams {
  cwd?: string;
  shell?: string;
  cols?: number;
  rows?: number;
  theme?: 'light' | 'dark';
}

export interface TerminalPollResult {
  /** Base64 chunks of raw PTY bytes, oldest first. */
  chunks: string[];
  exited: boolean;
  /** Session was killed / removed by the host (no further polls needed). */
  closed?: boolean;
}

interface TerminalWaiter {
  resolve: (result: TerminalPollResult) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
}

interface ExtensionTerminalSession {
  /** Public session id returned to the extension. */
  id: string;
  owner: string;
  /** Namespaced id passed to the host's existing terminal_* commands. */
  hostId: string;
  chunks: string[];
  bytes: number;
  exited: boolean;
  closed: boolean;
  waiters: Set<TerminalWaiter>;
}

export const TERMINAL_MAX_BUFFER_BYTES = 4 * 1024 * 1024;
export const TERMINAL_MAX_WAIT_MS = 15_000;
const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;

const SESSIONS = new Map<string, ExtensionTerminalSession>();
const HOST_SESSIONS = new Map<string, ExtensionTerminalSession>();
let listenersPromise: Promise<void> | null = null;

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function ensureListeners(): Promise<void> {
  if (listenersPromise === null) {
    listenersPromise = (async () => {
      const { listen } = await import('@tauri-apps/api/event');
      await listen<{ id: string; data?: string }>('terminal-output', (event) => {
        const payload = event?.payload;
        if (!payload || typeof payload.id !== 'string') return;
        const session = HOST_SESSIONS.get(payload.id);
        if (!session || typeof payload.data !== 'string' || payload.data === '') return;
        pushOutput(session, payload.data);
      });
      await listen<{ id: string }>('terminal-exit', (event) => {
        const payload = event?.payload;
        if (!payload || typeof payload.id !== 'string') return;
        const session = HOST_SESSIONS.get(payload.id);
        if (!session) return;
        session.exited = true;
        wakeWaiters(session);
      });
    })().catch((err) => {
      listenersPromise = null;
      throw err;
    });
  }
  return listenersPromise;
}

function pushOutput(session: ExtensionTerminalSession, chunk: string): void {
  session.chunks.push(chunk);
  // Each base64 chunk decodes to ~3/4 of its length in bytes.
  session.bytes += Math.floor((chunk.length * 3) / 4);
  // Drop the oldest chunks when over the cap so a runaway process cannot
  // exhaust memory. New output is always kept.
  while (session.bytes > TERMINAL_MAX_BUFFER_BYTES && session.chunks.length > 1) {
    const dropped = session.chunks.shift() ?? '';
    session.bytes -= Math.floor((dropped.length * 3) / 4);
  }
  if (session.bytes > TERMINAL_MAX_BUFFER_BYTES) {
    const only = session.chunks[0] ?? '';
    const keepChars = Math.floor((TERMINAL_MAX_BUFFER_BYTES * 4) / 3 / 4) * 4;
    session.chunks = [only.slice(0, keepChars)];
    session.bytes = TERMINAL_MAX_BUFFER_BYTES;
  }
  wakeWaiters(session);
}

function takeResult(session: ExtensionTerminalSession, closed = false): TerminalPollResult {
  const chunks = session.chunks;
  session.chunks = [];
  session.bytes = 0;
  return {
    chunks,
    exited: session.exited || closed || session.closed,
    ...(closed || session.closed ? { closed: true } : {}),
  };
}

function wakeWaiters(session: ExtensionTerminalSession): void {
  if (session.waiters.size === 0) return;
  const waiters = [...session.waiters];
  session.waiters.clear();
  let first = true;
  for (const waiter of waiters) {
    if (waiter.timer !== undefined) clearTimeout(waiter.timer);
    if (first) {
      first = false;
      waiter.resolve(takeResult(session));
    } else {
      waiter.resolve({
        chunks: [],
        exited: session.exited || session.closed,
        ...(session.closed ? { closed: true } : {}),
      });
    }
  }
}

function ownedSession(owner: string, id: string, method: string): ExtensionTerminalSession | undefined {
  const session = SESSIONS.get(id);
  if (!session) return undefined;
  if (session.owner !== owner) {
    throw new Error(`${method} denied: session ${id} belongs to another extension`);
  }
  return session;
}

export async function createExtensionTerminal(
  owner: string,
  params: TerminalCreateParams,
): Promise<{ id: string; shell: string }> {
  await ensureListeners();
  const uuid = crypto.randomUUID();
  const id = `term-${uuid}`;
  const hostId = `ext:${owner}:${uuid}`;
  const session: ExtensionTerminalSession = {
    id,
    owner,
    hostId,
    chunks: [],
    bytes: 0,
    exited: false,
    closed: false,
    waiters: new Set(),
  };
  SESSIONS.set(id, session);
  HOST_SESSIONS.set(hostId, session);
  const { invoke } = await import('@tauri-apps/api/core');
  try {
    const shell = await invoke<string>('terminal_create', {
      id: hostId,
      cwd: typeof params.cwd === 'string' && params.cwd !== '' ? params.cwd : null,
      shell: typeof params.shell === 'string' && params.shell !== '' ? params.shell : null,
      cols: clampInt(params.cols, DEFAULT_COLS, 2, 1000),
      rows: clampInt(params.rows, DEFAULT_ROWS, 2, 1000),
      theme: params.theme === 'light' || params.theme === 'dark' ? params.theme : null,
    });
    return { id, shell: typeof shell === 'string' ? shell : '' };
  } catch (err) {
    SESSIONS.delete(id);
    HOST_SESSIONS.delete(hostId);
    throw err;
  }
}

export async function writeExtensionTerminal(
  owner: string,
  id: string,
  data: string,
): Promise<void> {
  const session = ownedSession(owner, id, 'terminal:write');
  if (!session || session.closed) throw new Error('terminal:write failed: session not found');
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('terminal_write', { id: session.hostId, data });
}

export async function resizeExtensionTerminal(
  owner: string,
  id: string,
  cols: number,
  rows: number,
): Promise<void> {
  const session = ownedSession(owner, id, 'terminal:resize');
  if (!session || session.closed) throw new Error('terminal:resize failed: session not found');
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('terminal_resize', {
    id: session.hostId,
    cols: clampInt(cols, DEFAULT_COLS, 2, 1000),
    rows: clampInt(rows, DEFAULT_ROWS, 2, 1000),
  });
}

export async function killExtensionTerminal(owner: string, id: string): Promise<boolean> {
  const session = ownedSession(owner, id, 'terminal:kill');
  if (!session) return false;
  SESSIONS.delete(id);
  HOST_SESSIONS.delete(session.hostId);
  session.closed = true;
  wakeWaiters(session);
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('terminal_kill', { id: session.hostId });
  return true;
}

export async function pollExtensionTerminal(
  owner: string,
  id: string,
  waitMs: number,
): Promise<TerminalPollResult> {
  const session = ownedSession(owner, id, 'terminal:poll');
  if (!session || session.closed) {
    return { chunks: [], exited: true, closed: true };
  }
  if (session.chunks.length > 0 || session.exited) return takeResult(session);
  const ms = clampInt(waitMs, 0, 0, TERMINAL_MAX_WAIT_MS);
  if (ms === 0) return { chunks: [], exited: false };
  return await new Promise<TerminalPollResult>((resolve) => {
    const waiter: TerminalWaiter = {
      resolve,
      timer: undefined,
    };
    waiter.timer = setTimeout(() => {
      session.waiters.delete(waiter);
      if (session.closed) {
        waiter.resolve({ chunks: [], exited: true, closed: true });
      } else if (session.chunks.length > 0 || session.exited) {
        waiter.resolve(takeResult(session));
      } else {
        waiter.resolve({ chunks: [], exited: false });
      }
    }, ms);
    session.waiters.add(waiter);
  });
}

/** Give up waiting for pending polls of one extension's sessions (used on
 * extension deactivate so a closed tool window cannot pin RPC requests). */
export function closeExtensionTerminals(owner: string): void {
  for (const [id, session] of [...SESSIONS]) {
    if (session.owner !== owner) continue;
    SESSIONS.delete(id);
    HOST_SESSIONS.delete(session.hostId);
    session.closed = true;
    wakeWaiters(session);
  }
}

export const __internals = {
  reset(): void {
    for (const session of SESSIONS.values()) {
      session.closed = true;
      wakeWaiters(session);
    }
    SESSIONS.clear();
    HOST_SESSIONS.clear();
    listenersPromise = null;
  },
  sessionCount(): number {
    return SESSIONS.size;
  },
};
