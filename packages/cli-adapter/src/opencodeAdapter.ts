import type { CliSendOptions, CliStreamEvent } from './types';
import { OneShotAdapter } from './oneShotAdapter';

/** opencode raw NDJSON event shape (subset we parse). Wire format is flat
 *  NDJSON — one event per line — with a top-level `{type, timestamp,
 *  sessionID, part}` envelope. `part.type` discriminates the inner event
 *  (`step-start`, `text`, `tool`, `step-finish`). Field-for-field NOT
 *  compatible with codex/qoder — see `research/opencode-cli-shape.md` §4.
 *  Only fields the adapter reads are typed; everything else passes
 *  through untouched. */
interface OpencodeStreamEvent {
  type: string;
  sessionID?: string;
  part?: {
    type?: string;
    text?: string;
    tool?: string;
    callID?: string;
    state?: {
      status?: 'running' | 'completed' | 'error' | string;
      input?: Record<string, unknown>;
      output?: string;
    };
    reason?: string;
  };
}

/** Pure seam: map a parsed opencode NDJSON event into zero or more
 *  `CliStreamEvent`s for the Folyn adapter event bus.
 *
 * opencode event taxonomy (per `research/opencode-cli-shape.md` §4):
 * - `step_start` `{sessionID}` → `session_id` (first event; persist id for
 *   resume). No-op on subsequent `step_start`s in the same run.
 * - `text` `{part:{text}}` → one `text` event per chunk.
 * - `tool_use` `{part:{tool, callID, state:{status, input, output}}}` →
 *   fused event carrying start + result. Emit `tool_start` always; emit
 *   `tool_end` (with `state.output`) when `status === "completed"`; emit
 *   `tool_end` + `error` content when `status === "error"`. A separate
 *   `status:"running"` event was NOT observed live for fast tools, but the
 *   translator handles it (emits only `tool_start` when running).
 * - `step_finish` → ignore (`reason: "stop"` is not the done signal; rely
 *   on `command.on('close')`).
 *
 * Unknown `type` → []. The adapter class relies on `command.on('close')`
 * as the authoritative `done` signal — opencode emits NO terminal
 * `result`/`done` event (unlike codex/qoder).
 *
 * ponytail: `text` events may be chunked or single-shot per turn (unverified
 * for long outputs — research §4.2 Caveats). Treating each `text` event as
 * an independent `text` emission is safe either way. */
export function translateOpencodeEvent(event: unknown): CliStreamEvent[] {
  if (!event || typeof event !== 'object') return [];
  const e = event as OpencodeStreamEvent;

  if (e.type === 'step_start' && typeof e.sessionID === 'string') {
    return [{ type: 'session_id', sessionId: e.sessionID }];
  }

  if (e.type === 'text' && e.part && typeof e.part.text === 'string') {
    return [{ type: 'text', content: e.part.text }];
  }

  if (e.type === 'tool_use' && e.part && typeof e.part.callID === 'string') {
    const toolName = typeof e.part.tool === 'string' ? e.part.tool : 'tool_use';
    const toolId = e.part.callID;
    const status = e.part.state?.status;
    const input = e.part.state?.input ?? {};
    const output = e.part.state?.output;

    if (status === 'running') {
      return [{ type: 'tool_start', toolName, toolId, toolInput: input }];
    }
    if (status === 'error') {
      const errContent = typeof output === 'string' && output ? output : 'opencode tool failed';
      return [
        { type: 'tool_start', toolName, toolId, toolInput: input },
        { type: 'error', content: errContent },
      ];
    }
    // ponytail: status === "completed" or absent — fused event carries the
    // result. Emit tool_start + tool_end so the UI sees the full lifecycle
    // (qoder only emits tool_start; opencode carries output so we can do
    // better).
    return [
      { type: 'tool_start', toolName, toolId, toolInput: input },
      { type: 'tool_end', toolId, toolOutput: typeof output === 'string' ? output : '' },
    ];
  }

  return [];
}

/** Build the raw `opencode` argument vector (before shell-quoting).
 *
 * Two shapes, switched by `options.resumeSessionId`:
 * - First send: `opencode run --format json --auto [--dir <workingDir>]
 *   <prompt>` — prompt as the trailing positional, `--format json` for
 *   NDJSON streaming, `--auto` to bypass interactive permission prompts
 *   (the Tauri sidecar has no TTY).
 * - Resume: same flags + `-s <sessionId> <prompt>` — per `opencode run
 *   --help`, `-s/--session <id>` continues a specific session.
 *
 * `--workingDir` is passed here via the shell wrapper (cd + exec), not as
 * a flag, to match qoder/codex's shape. opencode has a native `--dir` flag
 * but the shell `cd` pattern is established and equally correct.
 *
 * ponytail: opencode does NOT block on stdin (research §6 — prompt is a
 * positional arg, not stdin-read), so `< /dev/null` is not strictly needed.
 * Kept for symmetry with qoder/codex; harmless. */
export function buildOpencodeArgs(prompt: string, options?: CliSendOptions): string[] {
  const flags = ['run', '--format', 'json', '--auto'];
  if (options?.resumeSessionId) {
    return [...flags, '-s', options.resumeSessionId, prompt];
  }
  return [...flags, prompt];
}

export class OpencodeAdapter extends OneShotAdapter {
  readonly id = 'opencode';
  protected buildArgs = buildOpencodeArgs;

  protected handleRecord(record: unknown) {
    for (const event of translateOpencodeEvent(record)) this.emit(event);
  }
}
