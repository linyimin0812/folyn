import type { CliAdapterConfig, CliSendOptions, CommandEntry, CliStreamEvent, SkillEntry } from './types';
import { Command } from '@tauri-apps/plugin-shell';
import { readTextFile } from '@tauri-apps/plugin-fs';
import { BaseCliAdapter } from './baseAdapter';
import { quoteShellArg, splitJsonlLines } from './shell';
import { ADAPTERS, resolveExecutable } from './catalog';
import {
  collectCommands,
  collectSkills,
  resolveHome,
  type CommandSource,
  type SkillSource,
} from './discovery';

/**
 * Pure seam: map a parsed pi `--mode rpc` / `--mode json` JSONL event object
 * into zero or more `CliStreamEvent`s for the Folyn adapter event bus.
 *
 * pi event shapes per `docs/rpc.md` / `docs/json.md`. The adapter class handles
 * process I/O (spawn, stdin prompt commands, `\n`-only line splitting) and
 * file-change synthesis (needs fs + workingDir); this function is the
 * stateless translation core, exported for unit testing.
 */
export function translatePiEvent(event: unknown): CliStreamEvent[] {
  if (!event || typeof event !== 'object') return [];
  const e = event as Record<string, any>;

  // An extension can handle a prompt without starting an agent run. Neither
  // this case nor a rejected command will produce agent_settled.
  if (e.type === 'response' && (e.command === 'prompt' || e.command === 'parse')) {
    if (e.success === false) {
      const content = typeof e.error === 'string' ? e.error : 'Pi rejected the prompt';
      return [{ type: 'error', content }, { type: 'done' }];
    }
    if (e.data?.disposition === 'handled') return [{ type: 'done' }];
  }

  if (e.type === 'message_update') {
    const a = e.assistantMessageEvent;
    if (a && a.type === 'text_delta' && typeof a.delta === 'string') {
      return [{ type: 'text', content: a.delta }];
    }
    if (a && a.type === 'thinking_delta' && typeof a.delta === 'string') {
      return [{ type: 'thinking', content: a.delta }];
    }
  }

  if (
    e.type === 'tool_execution_start' &&
    typeof e.toolCallId === 'string' &&
    typeof e.toolName === 'string'
  ) {
    return [{ type: 'tool_start', toolName: e.toolName, toolId: e.toolCallId, toolInput: e.args }];
  }

  if (e.type === 'tool_execution_end' && typeof e.toolCallId === 'string') {
    return [{ type: 'tool_end', toolId: e.toolCallId, toolOutput: extractToolOutput(e.result) }];
  }

  // agent_end = one low-level run done (may retry/compact/continue); only
  // agent_settled means truly settled → emit done.
  if (e.type === 'agent_settled') {
    return [{ type: 'done' }];
  }

  // Session header line: {"type":"session","id":"...","cwd":"..."}
  if (e.type === 'session' && typeof e.id === 'string') {
    return [{ type: 'session_id', sessionId: e.id }];
  }

  if (e.type === 'extension_error' && typeof e.error === 'string') {
    return [{ type: 'error', content: e.error }];
  }

  return [];
}

/** Extract a flat string from a pi tool result object.
 * pi tool results look like `{content: [{type:'text',text:'...'}], details:{...}}`.
 * Join all text blocks; fall back to empty string (mirrors ClaudeAdapter's
 * `block.content || ''` leniency). */
function extractToolOutput(result: unknown): string {
  if (!result || typeof result !== 'object') return '';
  const r = result as Record<string, any>;
  const content = Array.isArray(r.content) ? r.content : [];
  const text = content
    .filter((c: any) => c && c.type === 'text' && typeof c.text === 'string')
    .map((c: any) => c.text)
    .join('');
  return text;
}

/** Claude tool name → pi built-in tool name. pi built-ins: read, bash, edit,
 * write, grep, find, ls. WebSearch/WebFetch have no pi builtin (need an
 * extension/skill) and are dropped — see ADR/plan for the web gap. */
const CLAUDE_TO_PI_TOOL: Record<string, string> = {
  read: 'read',
  bash: 'bash',
  edit: 'edit',
  write: 'write',
  grep: 'grep',
  glob: 'find',
};

/** Map a claude-style tool whitelist to pi tool names, dropping unmapped tools
 * (case-insensitive). Returns [] for falsy/empty input. */
export function mapClaudeToolsToPi(tools: string[] | undefined | null): string[] {
  if (!tools || !Array.isArray(tools)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const t of tools) {
    if (typeof t !== 'string') continue;
    const mapped = CLAUDE_TO_PI_TOOL[t.toLowerCase()];
    if (mapped && !seen.has(mapped)) {
      seen.add(mapped);
      out.push(mapped);
    }
  }
  return out;
}

/** Build the `pi --mode rpc ...` spawn arg vector from send options.
 *
 * pi's rpc mode is a long-lived process: `system-prompt`/`tools`/`session` are
 * STARTUP flags (set once at spawn), not per-prompt. The adapter class calls
 * this on first send; subsequent sends write `prompt` commands to stdin.
 *
 * Mapping:
 * - base: `--mode rpc`.
 * - session: `--no-session` default; `--session-id <id>` when resumeSessionId
 *   (pi: "use exact project session id, creating if missing").
 * - trust: `--approve` so project-local AGENTS.md/CLAUDE.md load without a
 *   prompt (mirrors claude's bare:false cwd discovery).
 * - system prompt: prefer the feature-agent body `agents[agent].prompt` over
 *   `options.systemPrompt`; emit `--append-system-prompt <body>` (pi appends
 *   to its default coding-assistant prompt, like claude's --append).
 * - tools: if derivable from `agents[agent].tools`, map via
 *   mapClaudeToolsToPi and emit `--tools <csv>`; else omit (pi defaults).
 * - addDir: no pi equivalent (pi reads only cwd + trusted project files);
 *   dropped — see ADR/plan for the addDir gap.
 */
export function buildPiSpawnArgs(options?: CliSendOptions): string[] {
  const args = ['--mode', 'rpc'];

  if (options?.resumeSessionId) {
    args.push('--session-id', options.resumeSessionId);
  } else {
    args.push('--no-session');
  }

  args.push('--approve');

  const agentDef = options?.agent && options.agents ? options.agents[options.agent] : undefined;
  const body = agentDef?.prompt ?? options?.systemPrompt;
  if (body) {
    args.push('--append-system-prompt', body);
  }

  if (agentDef?.tools) {
    const piTools = mapClaudeToolsToPi(agentDef.tools);
    if (piTools.length > 0) {
      args.push('--tools', piTools.join(','));
    }
  }

  return args;
}

/** Build the pi rpc `prompt` command object. The adapter stringifies this
 * and writes it to the child's stdin followed by `\n` (rpc JSONL framing). */
export function buildPromptCommand(prompt: string): { type: 'prompt'; message: string } {
  return { type: 'prompt', message: prompt };
}

/** Keep stdin open for RPC. Run the executable itself so native binaries,
 * shell launchers and JS shebangs all work. For nvm, put the executable's
 * bin directory first so /usr/bin/env node picks that installation. */
export function buildPiShellCommand(cliPath: string, workingDir: string, args: string[]): string {
  const dir = cliPath.startsWith('/') ? cliPath.slice(0, cliPath.lastIndexOf('/')) : '';
  const path = dir ? `PATH=${quoteShellArg(dir)}:"$PATH" ` : '';
  const command = [cliPath, ...args].map(quoteShellArg).join(' ');
  const cd = workingDir ? `cd ${quoteShellArg(workingDir)} && ` : '';
  return `${cd}${path}exec ${command}`;
}

/** Tauri shell extension message shape (subset we use). */
interface ShellChild {
  write(data: string | number[]): Promise<void>;
  kill(): Promise<void>;
}

/** pi `--mode rpc` sidecar adapter.
 *
 * Lifecycle: `start(config)` stores cliPath/workingDir. `send(prompt, opts)`
 * spawns `pi --mode rpc <buildPiSpawnArgs(opts)>` in workingDir on first call
 * (long-lived), writes a `prompt` command to stdin, and translates the
 * streamed JSONL events to `CliStreamEvent`s via `translatePiEvent`. Later
 * sends reuse the child (writing new prompt commands); session resume is via
 * `--session-id`. `stop()` kills the child.
 *
 * Line splitting is `\n`-only (NOT a Unicode-aware reader) per rpc.md —
 * generic readline splits on U+2028/U+2029 which are valid inside JSON strings.
 *
 * file_change synthesis (for edit/write tools) needs fs + workingDir and is a
 * follow-up; slice-1 `translatePiEvent` already emits tool_end with output so
 * the UI shows tool activity.
 */
export class PiAdapter extends BaseCliAdapter {
  readonly id = 'pi';
  private child: ShellChild | null = null;
  private generation = 0;
  private pending?: () => void;

  isRunning() { return !!this.pending; }

  async start(config: CliAdapterConfig) {
    if (this.isRunning()) throw new Error('Adapter is busy');
    if (this.child && (config.workingDir !== this.config?.workingDir || config.cliPath !== this.config?.cliPath)) {
      await this.stop();
    }
    this.config = config;
  }

  /** List discoverable Pi skills (Agent Skills standard). Reads the on-disk
   *  sources from the research file: `~/.pi/agent/skills/` (rootMd),
   *  `~/.agents/skills/` (SKILL.md dirs only), project `.pi/skills/` (rootMd)
   *  + `.agents/skills/`, and package skills from `settings.json` `skills[]`.
   *  Precedence: user > project > extension (first occurrence wins). Skills
   *  WITHOUT `description` are skipped (Pi refuses to load them). Skills with
   *  `disable-model-invocation: true` ARE included (user-triggerable via
   *  `/skill:name`). Returns [] when not started.
   *  ponytail: Pi project trust is NOT replicated — the adapter only reads
   *  files; an untrusted project's skills won't actually resolve in a Pi rpc
   *  session started against it. Documented gap, see PRD Technical Notes. */
  async listSkills(): Promise<SkillEntry[]> {
    if (!this.config) return [];
    const sources: SkillSource[] = [];
    sources.push({ path: await resolveHome('~/.pi/agent/skills'), source: 'user', rootMd: true });
    sources.push({ path: await resolveHome('~/.agents/skills'), source: 'user' });
    sources.push({ path: `${this.config.workingDir}/.pi/skills`, source: 'project', rootMd: true });
    sources.push({ path: `${this.config.workingDir}/.agents/skills`, source: 'project' });
    for (const dir of await this.packageSkillDirs()) {
      sources.push({ path: dir, source: 'extension' });
    }
    return collectSkills(sources);
  }

  /** List discoverable Pi prompt templates (the slash-command analog).
   *  Templates are NON-recursive: `~/.pi/agent/prompts/*.md` → `/review`;
   *  subfolders must be added explicitly (per docs). Precedence:
   *  user > project > extension. */
  async listCommands(): Promise<CommandEntry[]> {
    if (!this.config) return [];
    const sources: CommandSource[] = [];
    sources.push({ path: await resolveHome('~/.pi/agent/prompts'), source: 'user', flat: true });
    sources.push({ path: `${this.config.workingDir}/.pi/prompts`, source: 'project', flat: true });
    for (const dir of await this.packagePromptDirs()) {
      sources.push({ path: dir, source: 'extension', flat: true });
    }
    return collectCommands(sources);
  }

  /** Read `~/.pi/agent/settings.json` and return the `skills[]` entries that
   *  point to dirs (Pi merges these into the discovery). Missing /
   *  malformed settings → []. The `prompts[]` array is read by
   *  packagePromptDirs. */
  private async readSettings(): Promise<{ skills?: string[]; prompts?: string[] }> {
    const settingsPath = await resolveHome('~/.pi/agent/settings.json');
    let text: string;
    try {
      text = await readTextFile(settingsPath);
    } catch {
      return {};
    }
    try {
      const data = JSON.parse(text) as { skills?: unknown; prompts?: unknown };
      const skills = Array.isArray(data.skills) ? data.skills.filter((s): s is string => typeof s === 'string') : [];
      const prompts = Array.isArray(data.prompts) ? data.prompts.filter((s): s is string => typeof s === 'string') : [];
      return { skills, prompts };
    } catch {
      return {};
    }
  }

  private async packageSkillDirs(): Promise<string[]> {
    const { skills } = await this.readSettings();
    return skills ?? [];
  }

  private async packagePromptDirs(): Promise<string[]> {
    const { prompts } = await this.readSettings();
    return prompts ?? [];
  }

  private settle(error?: string) {
    const resolve = this.pending;
    if (!resolve) return;
    this.pending = undefined;
    if (error) this.emit({ type: 'error', content: error });
    resolve();
    this.emit({ type: 'done' });
  }

  async stop() {
    this.generation++;
    const child = this.child;
    this.child = null;
    this.settle();
    await child?.kill().catch(() => {});
  }

  async send(prompt: string, options?: CliSendOptions) {
    if (!this.config) throw new Error('Adapter not started');
    if (this.pending) throw new Error('Adapter is busy');
    if (options?.browser) throw new Error('Browser unsupported');
    const generation = this.generation;
    // A fast RPC response can arrive before write() returns.
    const settled = new Promise<void>(resolve => { this.pending = resolve; });
    try {
      if (!this.child) {
        const cliPath = resolveExecutable(this.id, this.config.cliPath);
        const shell = buildPiShellCommand(cliPath, this.config.workingDir, buildPiSpawnArgs(options));
        const command = Command.create(ADAPTERS.pi.sidecar, ['-l', '-c', shell]);
        let buffer = '';
        command.stdout.on('data', chunk => {
          if (generation !== this.generation) return;
          const parts = splitJsonlLines(buffer, chunk);
          buffer = parts.buffer;
          for (const line of parts.lines) {
            if (!this.pending || generation !== this.generation) break;
            let record: unknown;
            try { record = JSON.parse(line); } catch { continue; }
            for (const event of translatePiEvent(record)) {
              if (event.type === 'done') this.settle();
              else this.emit(event);
            }
          }
        });
        command.stderr.on('data', line => {
          if (generation === this.generation && this.pending && line.trim()) {
            this.emit({ type: 'error', content: line.trim() });
          }
        });
        const disconnect = (error: string) => {
          if (generation !== this.generation) return;
          this.generation++;
          this.child = null;
          this.settle(error);
        };
        command.on('close', () => disconnect('Pi exited before the turn settled'));
        command.on('error', error => {
          if (generation !== this.generation) return;
          const child = this.child;
          disconnect(error);
          void child?.kill().catch(() => {});
        });
        const child = await command.spawn();
        if (generation !== this.generation) {
          await child.kill().catch(() => {});
          return;
        }
        this.child = child;
      }
      await this.child.write(JSON.stringify(buildPromptCommand(prompt)) + '\n');
      await settled;
    } catch (error) {
      if (generation === this.generation) {
        this.emit({ type: 'error', content: String(error) });
        await this.stop();
      }
    }
  }
}
