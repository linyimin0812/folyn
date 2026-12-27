import type { CliSendOptions, CliStreamEvent } from './types';
import { OneShotAdapter } from './oneShotAdapter';

/** Codex CLI raw event shape (subset we parse). The actual wire format is
 *  flat JSONL — one event per line — with `event.type` dispatch. Only the
 *  fields the adapter reads are typed; everything else passes through
 *  untouched. See `research/codex-streaming-and-resume.md` for the full
 *  taxonomy. */
interface CodexStreamEvent {
  type: string;
  thread_id?: string;
  error?: { message?: string };
  item?: {
    id: string;
    type: string;
    text?: string;
    command?: string;
    aggregated_output?: string;
    exit_code?: number | null;
    status?: string;
  };
}

/** Pure seam: map a parsed Codex CLI JSONL event into zero or more
 *  `CliStreamEvent`s for the Folyn adapter event bus.
 *
 * Codex event taxonomy (per `research/codex-streaming-and-resume.md`):
 * - `thread.started` `{thread_id}` → `session_id` (first event; persist id for resume).
 * - `turn.started` `{}` → no payload, skip.
 * - `item.started` `{item:{id, type, command?}}` → `tool_start` (unless the
 *   item is `agent_message`, which has no useful start payload — text arrives
 *   only at `item.completed`).
 * - `item.completed` `{item:{id, type, text? | aggregated_output?}}`:
 *   - `item.type === 'agent_message'` → `text` (whole message, NOT a delta).
 *   - any other type (`command_execution`, `apply_patch`, `mcp_call`, …) →
 *     `tool_end` with `aggregated_output` (empty string when absent).
 * - `turn.completed` `{usage:{...}}` → `done` (terminal).
 *
 * Unknown `event.type` or `item.type` → []. The adapter class relies on
 * `command.on('close')` as a fallback `done` signal so a process that exits
 * without `turn.completed` still resolves the send promise. */
export function translateCodexEvent(event: unknown): CliStreamEvent[] {
  if (!event || typeof event !== 'object') return [];
  const e = event as CodexStreamEvent;

  if (e.type === 'turn.failed' && typeof e.error?.message === 'string') {
    return [{ type: 'error', content: e.error.message }];
  }

  if (e.type === 'thread.started' && typeof e.thread_id === 'string') {
    return [{ type: 'session_id', sessionId: e.thread_id }];
  }

  if (e.type === 'item.started' && e.item && typeof e.item.id === 'string') {
    const item = e.item;
    if (item.type === 'agent_message') return [];
    return [{
      type: 'tool_start',
      toolName: item.type,
      toolId: item.id,
      toolInput: typeof item.command === 'string' ? { command: item.command } : {},
    }];
  }

  if (e.type === 'item.completed' && e.item && typeof e.item.id === 'string') {
    const item = e.item;
    if (item.type === 'agent_message' && typeof item.text === 'string') {
      return [{ type: 'text', content: item.text }];
    }
    const output = typeof item.aggregated_output === 'string' ? item.aggregated_output : '';
    return [{ type: 'tool_end', toolId: item.id, toolOutput: output }];
  }

  if (e.type === 'turn.completed') {
    return [{ type: 'done' }];
  }

  return [];
}

/** Build the raw `codex` CLI argument vector (before shell-quoting).
 *
 * Two shapes, switched by `options.resumeSessionId`:
 * - First send: `codex exec --json --skip-git-repo-check
 *   --dangerously-bypass-approvals-and-sandbox <prompt>` — prompt as the
 *   trailing positional, stdin closed (`< /dev/null` added by the shell
 *   wrapper) so Codex does NOT block waiting on stdin.
 * - Resume: `codex exec resume <SESSION_ID> <prompt> --json
 *   --skip-git-repo-check --dangerously-bypass-approvals-and-sandbox` —
 *   per `codex exec resume --help`, positionals come first (SESSION_ID then
 *   PROMPT), then flags.
 *
 * Sandbox + approval flags mirror pi's `--approve` / claude's
 * `--permission-mode bypassPermissions`: full-tool autonomy with no
 * interactive approval prompt (the Tauri sidecar has no TTY anyway).
 * `--skip-git-repo-check` is required because Folyn's working dirs (vault
 * roots, temp probe dirs) are not always git repos. */
export function buildCodexArgs(prompt: string, options?: CliSendOptions): string[] {
  const flags = ['--json', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox'];
  if (options?.browser) {
    flags.push('-c', `mcp_servers.folyn.url=${JSON.stringify(options.browser.endpoint)}`,
      '-c', 'mcp_servers.folyn.bearer_token_env_var="FOLYN_BROWSER_TOKEN"');
  }
  if (options?.resumeSessionId) {
    return ['exec', 'resume', options.resumeSessionId, prompt, ...flags];
  }
  return ['exec', ...flags, prompt];
}

export class CodexAdapter extends OneShotAdapter {
  readonly id = 'codex';
  protected buildArgs = buildCodexArgs;
  protected isNoise(line: string) { return line.startsWith('Reading additional input from stdin'); }

  protected handleRecord(record: unknown) {
    for (const event of translateCodexEvent(record)) this.emit(event);
  }
}
