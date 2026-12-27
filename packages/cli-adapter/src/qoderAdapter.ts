import type { CliSendOptions, CliStreamEvent } from './types';
import { OneShotAdapter } from './oneShotAdapter';

/** Qoder CLI raw event shape (subset we parse). Wire format is flat JSONL —
 *  one event per line — with `type` discriminating `system`/`assistant`/
 *  `result`. Only fields the adapter reads are typed; everything else passes
 *  through untouched. See `research/qoder-cli-shape.md` §2 for the captured
 *  stream shape. Field-for-field compatible with codex `exec --json`. */
interface QoderStreamEvent {
  type: string;
  subtype?: string;
  session_id?: string;
  is_error?: boolean;
  result?: unknown;
  message?: {
    content?: Array<{
      type: string;
      text?: string;
      id?: string;
      name?: string;
      input?: Record<string, unknown>;
    }>;
  };
}

/** Pure seam: map a parsed Qoder CLI JSONL event into zero or more
 *  `CliStreamEvent`s for the Folyn adapter event bus.
 *
 * Qoder event taxonomy (per `research/qoder-cli-shape.md` §2):
 * - `system` `{session_id}` → `session_id` (first event; persist id for resume).
 * - `assistant` `{message:{content:[{type:"text",text}] | [{type:"tool_use",id,name,input}]}}`
 *   → one `text` event per text block, one `tool_start` per tool_use block.
 * - `result` `{is_error?, result?}` → `done` (or `error` + `done` when `is_error`).
 *
 * Unknown `type` → []. The adapter class relies on `command.on('close')` as a
 * fallback `done` signal so a process that exits without `result` still
 * resolves the send promise.
 *
 * ponytail: `tool_end` is not emitted — the `tool_use` shape was not observed
 * on an authenticated run (research/qoder-cli-shape.md §2, Caveats). The
 * overall `result` → `done` resolves the turn. Add `tool_end` when an
 * authenticated run reveals the closing event shape. */
export function translateQoderEvent(event: unknown): CliStreamEvent[] {
  if (!event || typeof event !== 'object') return [];
  const e = event as QoderStreamEvent;

  if (e.type === 'system' && typeof e.session_id === 'string') {
    return [{ type: 'session_id', sessionId: e.session_id }];
  }

  if (e.type === 'assistant' && e.message?.content) {
    const events: CliStreamEvent[] = [];
    for (const block of e.message.content) {
      if (block.type === 'text' && typeof block.text === 'string') {
        events.push({ type: 'text', content: block.text });
      }
      if (block.type === 'tool_use' && typeof block.id === 'string') {
        events.push({
          type: 'tool_start',
          toolName: typeof block.name === 'string' ? block.name : 'tool_use',
          toolId: block.id,
          toolInput: block.input ?? {},
        });
      }
    }
    return events;
  }

  if (e.type === 'result') {
    if (e.is_error) {
      const msg = typeof e.result === 'string' ? e.result : 'qoder run failed';
      return [{ type: 'error', content: msg }, { type: 'done' }];
    }
    return [{ type: 'done' }];
  }

  return [];
}

/** Build the raw `qodercli`/`qoderclicn` argument vector (before shell-quoting).
 *
 * Two shapes, switched by `options.resumeSessionId`:
 * - First send: `qodercli -p --output-format stream-json
 *   --dangerously-skip-permissions <prompt>` — prompt as the trailing
 *   positional, stdin closed (`< /dev/null` added by the shell wrapper) so
 *   qodercli does NOT block waiting on stdin.
 * - Resume: same flags + `-r <SESSION_ID> <prompt>` — per `qodercli --help`,
 *   `-r/--resume [id]` is a flag taking a positional id.
 *
 * `--dangerously-skip-permissions` mirrors codex's
 * `--dangerously-bypass-approvals-and-sandbox`: full-tool autonomy with no
 * interactive approval (the Tauri sidecar has no TTY anyway).
 *
 * ponytail: `--no-session-persistence` is intentionally NOT used. With it,
 * turn 1 never writes the session to disk, so turn 2's `-r <session_id>`
 * fails with "Invalid session identifier … Searched current project and
 * same-repo worktrees". Default persistence lets resume work across
 * processes; the user can clean up via `qodercli --list-sessions` /
 * `--delete-session <index>`. */
export function buildQoderArgs(prompt: string, options?: CliSendOptions): string[] {
  const flags = ['-p', '--output-format', 'stream-json', '--dangerously-skip-permissions'];
  if (options?.resumeSessionId) {
    return [...flags, '-r', options.resumeSessionId, prompt];
  }
  return [...flags, prompt];
}

export class QoderAdapter extends OneShotAdapter {
  constructor(readonly id: 'qoder' | 'qoder-cn') { super(); }
  protected buildArgs = buildQoderArgs;

  protected handleRecord(record: unknown) {
    for (const event of translateQoderEvent(record)) this.emit(event);
  }
}
