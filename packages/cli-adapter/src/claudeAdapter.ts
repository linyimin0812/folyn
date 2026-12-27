import type { CliSendOptions, CommandEntry, FileChange, SkillEntry } from './types';
import { readTextFile } from '@tauri-apps/plugin-fs';
import { OneShotAdapter } from './oneShotAdapter';
import {
  collectCommands,
  collectSkills,
  resolveHome,
  type CommandSource,
  type SkillSource,
} from './discovery';

interface ClaudeStreamMessage {
  type: string;
  subtype?: string;
  session_id?: string;
  tool_use_id?: string;
  content?: string;
  message?: {
    content?: { type: string; text?: string; thinking?: string; name?: string; id?: string; tool_use_id?: string; input?: Record<string, unknown>; content?: string }[];
  };
  result?: string;
  is_error?: boolean;
}

export class ClaudeAdapter extends OneShotAdapter {
  readonly id = 'claude';
  protected buildArgs = buildClaudeArgs;
  protected isNoise(line: string) {
    return (line.includes('No such file or directory') && line.includes('profile'))
      || (line.startsWith('Warning:') && line.includes('stdin'));
  }

  private runningToolIds: string[] = [];
  private writes = new Set<Promise<void>>();

  /** List discoverable Claude Code skills. Reads the on-disk sources from
   *  the research file: user (`~/.claude/skills/`), project
   *  (`<cwd>/.claude/skills/`), and extension skills (via
   *  `~/.claude/extensions/installed_extensions.json` → `<installPath>/skills/`).
   *  Precedence: user > project > extension (first occurrence wins). Returns []
   *  when the adapter has not been started.
   *  ponytail: project sources use workingDir only (the vault root in Folyn);
   *  walking up to a `.git` repo root is not done — add if a non-vault cwd
   *  ever needs ancestor discovery. */
  async listSkills(): Promise<SkillEntry[]> {
    if (!this.config) return [];
    const sources: SkillSource[] = [];
    const userDir = await resolveHome('~/.claude/skills');
    sources.push({ path: userDir, source: 'user', rootMd: true });
    sources.push({ path: `${this.config.workingDir}/.claude/skills`, source: 'project' });
    for (const extension of await this.extensionSkillDirs()) {
      sources.push({ path: extension.dir, source: 'extension', extensionName: extension.name });
    }
    return collectSkills(sources);
  }

  /** List discoverable Claude Code slash commands. Same three trees as
   *  skills, globbing `*.md` AND `*.toml` under `commands/`; subfolder →
   *  `group:name` (e.g. `.claude/commands/trellis/continue.md` →
   *  `trellis:continue`). Precedence: user > project > extension. */
  async listCommands(): Promise<CommandEntry[]> {
    if (!this.config) return [];
    const sources: CommandSource[] = [];
    const userDir = await resolveHome('~/.claude/commands');
    sources.push({ path: userDir, source: 'user', toml: true });
    sources.push({ path: `${this.config.workingDir}/.claude/commands`, source: 'project', toml: true });
    for (const extension of await this.extensionCommandDirs()) {
      sources.push({ path: extension.dir, source: 'extension', extensionName: extension.name, toml: true });
    }
    return collectCommands(sources);
  }

  /** Read `~/.claude/extensions/installed_extensions.json` and return the
   *  `{dir, name}` for each installed extension's `skills/` dir. Malformed /
   *  missing registry → []. */
  private async extensionSkillDirs(): Promise<{ dir: string; name: string }[]> {
    return this.extensionDirs('skills');
  }

  private async extensionCommandDirs(): Promise<{ dir: string; name: string }[]> {
    return this.extensionDirs('commands');
  }

  /** Parse the installed-extensions registry (`name@marketplace` →
   *  `{installPath, version}`) and return each extension's `<installPath>/<kind>/`
   *  dir + the extension's short name (before `@`). */
  private async extensionDirs(kind: 'skills' | 'commands'): Promise<{ dir: string; name: string }[]> {
    const registryPath = await resolveHome('~/.claude/extensions/installed_extensions.json');
    let text: string;
    try {
      text = await readTextFile(registryPath);
    } catch {
      return [];
    }
    let registry: Record<string, { installPath?: string; version?: string }>;
    try {
      registry = JSON.parse(text);
    } catch {
      return [];
    }
    if (!registry || typeof registry !== 'object') return [];
    const out: { dir: string; name: string }[] = [];
    for (const [key, val] of Object.entries(registry)) {
      if (!val || typeof val.installPath !== 'string') continue;
      out.push({ dir: `${val.installPath}/${kind}`, name: key.split('@')[0] });
    }
    return out;
  }

  protected async finishTurn() {
    await Promise.all(this.writes);
  }

  protected resetTurn() {
    this.writes = new Set();
    this.runningToolIds = [];
  }

  protected handleRecord(record: unknown) {
    if (record && typeof record === 'object') this.processEvent(record as ClaudeStreamMessage);
  }

  private completeRunningTools(output?: string): void {
    for (const id of this.runningToolIds) {
      this.emit({ type: 'tool_end', toolId: id, toolOutput: output });
    }
    this.runningToolIds = [];
  }

  private processEvent(event: ClaudeStreamMessage): void {
    if (event.type === 'system' && event.subtype === 'init' && event.session_id) {
      this.emit({ type: 'session_id', sessionId: event.session_id });
      return;
    }

    if (event.type === 'assistant' && event.message?.content) {
      for (const block of event.message.content) {
        if (block.type === 'text' && block.text) {
          this.completeRunningTools();
          this.emit({ type: 'text', content: block.text });
        } else if (block.type === 'thinking' && block.thinking) {
          this.emit({ type: 'thinking', content: block.thinking });
        } else if (block.type === 'tool_use' && block.name && block.id) {
          this.completeRunningTools();
          this.emit({
            type: 'tool_start',
            toolName: block.name,
            toolId: block.id,
            toolInput: block.input,
          });
          this.runningToolIds.push(block.id);
          this.handleToolUse(block.name, block.input || {});
        } else if (block.type === 'tool_result') {
          const toolId = block.tool_use_id || block.id || '';
          const output = block.content || block.text || '';
          this.runningToolIds = this.runningToolIds.filter((id) => id !== toolId);
          this.emit({ type: 'tool_end', toolId, toolOutput: output });
        }
      }
    }

    // Tool results arrive as type "user" events with message.content containing tool_result blocks
    if (event.type === 'user' && event.message?.content) {
      for (const block of event.message.content) {
        if (block.type === 'tool_result' && block.tool_use_id) {
          const toolId = block.tool_use_id;
          const output = block.content || '';
          this.runningToolIds = this.runningToolIds.filter((id) => id !== toolId);
          this.emit({ type: 'tool_end', toolId, toolOutput: output });
        }
      }
    }

    // Tool result as top-level event (fallback)
    if (event.type === 'tool_result' || event.type === 'tool') {
      const toolId = event.tool_use_id || '';
      const output = event.content || event.result || '';
      if (toolId) {
        this.runningToolIds = this.runningToolIds.filter((id) => id !== toolId);
        this.emit({ type: 'tool_end', toolId, toolOutput: output });
      } else if (this.runningToolIds.length > 0) {
        const lastId = this.runningToolIds[this.runningToolIds.length - 1];
        this.runningToolIds.pop();
        this.emit({ type: 'tool_end', toolId: lastId, toolOutput: output });
      }
    }

    if (event.type === 'result') {
      this.completeRunningTools();
      if (event.is_error) {
        // ponytail: when result text is empty, surface the raw event JSON so the
        // user can see what the CLI actually said (auth failure, missing agent,
        // working dir, etc). Ugly in the UI, but the only window into the real
        // failure when `result` is blank. Truncated to keep it readable.
        if (event.result) {
          this.emit({ type: 'error', content: event.result });
        } else {
          console.error('[claudeAdapter] result event:', event);
          this.emit({
            type: 'error',
            content: `CLI result error (empty result). Raw event: ${JSON.stringify(event).slice(0, 500)}`,
          });
        }
      }
    }
  }

  private handleToolUse(
    toolName: string,
    input: Record<string, unknown>,
  ): void {
    const WRITE_TOOL_NAMES = new Set(['write', 'edit', 'write_file', 'edit_file', 'writefile', 'editfile']);
    const isFileWrite = WRITE_TOOL_NAMES.has(toolName.toLowerCase());
    if (!isFileWrite || !this.config) return;

    const filePath = (input.file_path as string) || (input.path as string)
      || (input.filePath as string) || '';
    if (!filePath) return;

    const workingDir = this.config.workingDir;
    const relativePath = filePath.startsWith(workingDir)
      ? filePath.slice(workingDir.length).replace(/^\//, '')
      : filePath;

    this.writes.add(this.trackWrite(relativePath, filePath));
  }

  private async trackWrite(path: string, absolutePath: string) {
    const writes = this.writes;
    const oldContent = await readTextFile(absolutePath).catch(() => '');
    await new Promise(resolve => setTimeout(resolve, 500));
    if (writes !== this.writes) return;
    const newContent = await readTextFile(absolutePath).catch(() => undefined);
    if (writes === this.writes && newContent !== undefined && newContent !== oldContent) {
      const fileChange: FileChange = { path, oldContent, newContent, status: 'pending', createdAt: Date.now() };
      this.emit({ type: 'file_change', fileChange });
    }
  }
}

// ── Pure helpers (exported for unit testing) ──

/**
 * Build the raw `claude` CLI argument vector (before shell-quoting).
 *
 * Base flags: `-p --output-format stream-json --verbose --thinking enabled
 * --permission-mode <mode>` + optionally `--bare`. `--permission-mode` defaults
 * to `bypassPermissions` (historical full-tool behavior); override via
 * `options.permissionMode` (e.g. `plan` for read-only ask mode). `--bare` is
 * omitted when `options.bare === false` so Claude Code performs cwd agent
 * discovery (loading `<cwd>/.claude/agents/*.md`) and reads the project's
 * `CLAUDE.md` / `settings.json` hooks. By default `--bare` stays on to keep
 * the historical isolated behavior. `options.systemPrompt`, when set, appends
 * to the CLI's default system prompt via `--append-system-prompt`.
 *
 * Order: base flags → `--append-system-prompt` → `--agent` / `--agents` /
 * `--add-dir` (inline delivery) → `--resume <id>` → `<prompt>`.
 * `--agent`/`--agents`/`--add-dir`/`--append-system-prompt` are appended after
 * `--bare` and before `--resume`/prompt so they are not interpreted as part of
 * the prompt.
 */
export function buildClaudeArgs(prompt: string, options?: CliSendOptions): string[] {
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--thinking', 'enabled',
  ];

  // --mcp-config is variadic. Terminate it with another flag so it never
  // consumes the user's prompt, including on a fresh Agent conversation.
  if (options?.browser) {
    args.push('--mcp-config', JSON.stringify({ mcpServers: { folyn: {
      type: 'http', url: options.browser.endpoint,
      headers: { Authorization: 'Bearer ${FOLYN_BROWSER_TOKEN}' },
    } } }));
  }
  args.push('--permission-mode', options?.permissionMode ?? 'bypassPermissions');

  // Default: --bare on (isolated). bare === false → omit so cwd agents/CLAUDE.md load.
  if (options?.bare !== false) {
    args.push('--bare');
  }

  if (options?.systemPrompt) {
    args.push('--append-system-prompt', options.systemPrompt);
  }

  if (options?.agent) {
    args.push('--agent', options.agent);
  }
  if (options?.agents) {
    args.push('--agents', JSON.stringify(options.agents));
  }
  if (options?.addDir && options.addDir.length > 0) {
    // 去重（保序），避免同一目录多次传入。
    const seen = new Set<string>();
    for (const dir of options.addDir) {
      if (dir && !seen.has(dir)) {
        seen.add(dir);
        args.push('--add-dir', dir);
      }
    }
  }

  if (options?.resumeSessionId) {
    args.push('--resume', options.resumeSessionId);
  }

  args.push(prompt);
  return args;
}
