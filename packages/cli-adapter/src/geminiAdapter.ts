import type { CliSendOptions, CliStreamEvent } from './types';
import { OneShotAdapter } from './oneShotAdapter';
import { buildOneShotCommand, quoteShellArg } from './shell';

/** Gemini CLI raw NDJSON event shape (subset we parse). Wire format is flat
 *  NDJSON — one event per line — with six top-level `type` values: `init`,
 *  `message`, `tool_use`, `tool_result`, `error`, `result`. Field-for-field
 *  NOT compatible with codex/qoder/opencode — see
 *  `research/gemini-cli-shape.md` §3. Only fields the adapter reads are
 *  typed; everything else passes through untouched. */
interface GeminiStreamEvent {
  type: string;
  session_id?: string;
  model?: string;
  role?: string;
  content?: string;
  delta?: boolean;
  tool_name?: string;
  tool_id?: string;
  parameters?: Record<string, unknown>;
  status?: 'success' | 'error' | string;
  output?: string;
  error?: { type?: string; message?: string };
  severity?: 'warning' | 'error' | string;
  message?: string;
  stats?: unknown;
}

/** Pure seam: map a parsed Gemini NDJSON event into zero or more
 *  `CliStreamEvent`s for the Folyn adapter event bus.
 *
 * Gemini event taxonomy (per `research/gemini-cli-shape.md` §3):
 * - `init` `{session_id, model}` → `session_id` (first event; persist id for
 *   resume).
 * - `message` `{role:"user", content}` → `[]` (echo of our own prompt).
 * - `message` `{role:"assistant", content, delta:true}` → one `text` event
 *   per delta chunk (multiple per turn — UI appends).
 * - `tool_use` `{tool_name, tool_id, parameters}` → `tool_start` (the start
 *   only — result comes as a separate `tool_result` event, paired by id).
 * - `tool_result` `{tool_id, status, output, error}` → `tool_end` (+
 *   `error` when `status === "error"`).
 * - `error` `{severity, message}` → `error` when `severity === "error"`;
 *   `[]` when `severity === "warning"` (run continues — not terminal).
 * - `result` `{status, error?, stats?}` → `done` (terminal); on
 *   `status:"error"` also emit `error` first.
 *
 * Unknown `type` → []. The `result` event is the authoritative terminal
 * signal (codex-like, not opencode-like); the adapter class still keeps
 * `command.on('close')` as a defensive fallback.
 *
 * ponytail: shapes reconstructed from bundle source grep (API endpoint
 * was unreachable from this machine for live capture — research §3
 * Caveats). The two confirmed shapes (`init`, `message` role+content)
 * match source exactly; update on first authenticated re-verify. */
export function translateGeminiEvent(event: unknown): CliStreamEvent[] {
  if (!event || typeof event !== 'object') return [];
  const e = event as GeminiStreamEvent;

  if (e.type === 'init' && typeof e.session_id === 'string') {
    return [{ type: 'session_id', sessionId: e.session_id }];
  }

  if (e.type === 'message') {
    if (e.role === 'assistant' && typeof e.content === 'string') {
      return [{ type: 'text', content: e.content }];
    }
    // role:"user" is the prompt echo — no UI value.
    return [];
  }

  if (e.type === 'tool_use' && typeof e.tool_id === 'string') {
    const toolName = typeof e.tool_name === 'string' ? e.tool_name : 'tool_use';
    return [
      {
        type: 'tool_start',
        toolName,
        toolId: e.tool_id,
        toolInput: e.parameters ?? {},
      },
    ];
  }

  if (e.type === 'tool_result' && typeof e.tool_id === 'string') {
    const output = typeof e.output === 'string' ? e.output : '';
    if (e.status === 'error') {
      const errContent = e.error?.message || 'gemini tool failed';
      return [
        { type: 'tool_end', toolId: e.tool_id, toolOutput: output },
        { type: 'error', content: errContent },
      ];
    }
    return [{ type: 'tool_end', toolId: e.tool_id, toolOutput: output }];
  }

  if (e.type === 'error') {
    // ponytail: only `severity:"error"` is fatal; `severity:"warning"` is
    // retryable (loop detected, blocked, invalid stream) and the run
    // continues — no-op.
    if (e.severity === 'error' && typeof e.message === 'string') {
      return [{ type: 'error', content: e.message }];
    }
    return [];
  }

  if (e.type === 'result') {
    if (e.status === 'error') {
      const errContent = e.error?.message || 'gemini run failed';
      return [
        { type: 'error', content: errContent },
        { type: 'done' },
      ];
    }
    // status:"success" or absent — terminal.
    // ponytail: skip stats capture (UI doesn't render usage yet; add when it
    // does).
    return [{ type: 'done' }];
  }

  return [];
}

/** Build the raw `gemini` argument vector (before shell-quoting).
 *
 * Two shapes, switched by `options.resumeSessionId`:
 * - First send: `gemini -p <prompt> -o stream-json -y --skip-trust` —
 *   `-p` for non-interactive headless mode, `-o stream-json` for NDJSON,
 *   `-y/--yolo` to auto-approve tool calls (Tauri sidecar has no TTY),
 *   `--skip-trust` to trust the workingDir for this session only
 *   (Folyn workingDirs are not pre-trusted — research §2 Trust quirk).
 * - Resume: same flags + `-r <sessionId>` — per `gemini --help`, `-r/
 *   --resume <id|latest|index>` continues a specific session.
 *
 * `--workingDir` is passed here via the shell wrapper (cd + exec), not as
 * a flag — Gemini has no `--dir` flag (research §5). Mirror qoder/codex
 * pattern verbatim.
 *
 * ponytail: `< /dev/null` is load-bearing for latency, not just safety —
 * Gemini has a 500ms stdin-wait timer (research §6); without it every
 * send pays 500ms. The shell wrapper adds it. */
export function buildGeminiArgs(prompt: string, options?: CliSendOptions): string[] {
  const flags = ['-p', prompt, '-o', 'stream-json', '-y', '--skip-trust'];
  if (options?.resumeSessionId) {
    return [...flags, '-r', options.resumeSessionId];
  }
  return flags;
}

/** Load the user's shell environment for Node version managers. */
export function buildGeminiShellCommand(
  cliPath: string,
  workingDir: string,
  args: string[],
  shell?: string,
): string {
  const innerCmd = buildOneShotCommand(cliPath, workingDir, args);
  // Resolve SHELL in the sidecar. The desktop webview has no Node process.env.
  if (shell === undefined) return 'exec "${SHELL:-/bin/sh}" -lic ' + quoteShellArg(innerCmd);
  const shellBin = shell || '/bin/sh';
  const shellFlags = shell ? '-lic' : '-lc';
  return `${quoteShellArg(shellBin)} ${shellFlags} ${quoteShellArg(innerCmd)}`;
}

/** Filter stderr noise lines so version-manager banners don't emit as
 *  `error` events. Interactive shells (zsh -ic, bash -ic) print banners
 *  from sdkman/ensa/rtx/asdf/conda at startup — those are not gemini
 *  errors. Real gemini errors start with `[ERROR]`, `Error:`, stack
 *  trace lines, or contain `SyntaxError`/`TypeError`/etc. */
export function isGeminiStderrNoise(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  // sdkman: "Using java version 8.0.382-zulu in this shell."
  // ensa/rtx: similar "Using the ..." banner shape.
  if (/^Using (java|gradle|maven|scala|kotlin|clojure|groovy|the )/i.test(trimmed)) return true;
  // zsh job-control warnings on non-TTY interactive shells.
  if (/^zsh: (job control|no tty|can't set)/i.test(trimmed)) return true;
  if (/job control/i.test(trimmed) && /tty/i.test(trimmed)) return true;
  // ASCII-art banners (e.g. conda activate's activation banner).
  if (/^[_*=\-+~`|#<>]{3,}/.test(trimmed)) return true;
  return false;
}

export class GeminiAdapter extends OneShotAdapter {
  readonly id = 'gemini';
  protected buildArgs = buildGeminiArgs;
  protected shellFlags = ['-c'];
  protected buildCommand = buildGeminiShellCommand;
  protected isNoise = isGeminiStderrNoise;

  protected handleRecord(record: unknown) {
    for (const event of translateGeminiEvent(record)) this.emit(event);
  }
}
