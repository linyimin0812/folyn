import type { CliSendOptions, CommandEntry, FileChange, SkillEntry } from './types';
import { readTextFile } from '@tauri-apps/plugin-fs';
import { SessionAdapter } from './sessionAdapter';
import { ADAPTERS } from './catalog';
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
  message?: {
    content?: { type: string; text?: string; thinking?: string; name?: string; id?: string; tool_use_id?: string; input?: Record<string, unknown>; content?: string }[];
  };
}

export class ClaudeAdapter extends SessionAdapter {
  readonly id = 'claude';
  readonly displayName = ADAPTERS.claude.displayName;
  readonly description = ADAPTERS.claude.description;
  protected args = buildClaudeArgs;
  private pendingText?: string;
  private streamed = new Set<string>();
  private readonly permissions = new Set<string>();

  protected async prompt(text: string, _options: CliSendOptions, fresh: boolean) {
    this.streamed.clear();
    this.writes.clear();
    if (fresh) {
      this.pendingText = text;
      await this.sendJson({ type: 'control_request', request_id: 'init', request: { subtype: 'initialize' } });
    } else await this.sendText(text);
  }

  private sendText(text: string) {
    this.ready();
    return this.sendJson({ type: 'user', session_id: this.session ?? '', parent_tool_use_id: null,
      message: { role: 'user', content: text } });
  }

  protected interrupt() {
    this.permissions.clear();
    return this.sendJson({ type: 'control_request', request_id: crypto.randomUUID(), request: { subtype: 'interrupt' } });
  }

  protected reset() {
    this.pendingText = undefined;
    this.permissions.clear();
    this.writes.clear();
  }

  private async permission(id: string, request: { subtype: string; tool_name?: string; input?: Record<string, unknown> }) {
    const turn = this.currentTurn;
    this.permissions.add(id);
    const allowed = request.subtype === 'can_use_tool' && !!request.tool_name &&
      await this.approve(request.tool_name + '\n' + JSON.stringify(request.input ?? {}).slice(0, 1600));
    if (turn !== this.currentTurn || !this.permissions.delete(id)) return;
    await this.sendJson({ type: 'control_response', response: { subtype: 'success', request_id: id,
      response: allowed ? { behavior: 'allow', updatedInput: request.input ?? {} }
        : { behavior: 'deny', message: 'Permission denied' } } });
  }

  protected receive(line: string) {
    if (!line.trim().startsWith('{')) return;
    const event = JSON.parse(line);
    if (event.type === 'control_response' && event.response?.request_id === 'init' && this.pendingText !== undefined) {
      const text = this.pendingText;
      this.pendingText = undefined;
      if (event.response.subtype !== 'success') throw new Error(event.response.error || 'Claude initialization failed');
      this.dispatch(this.sendText(text));
    } else if (event.type === 'control_cancel_request') {
      this.permissions.delete(event.request_id);
    } else if (event.type === 'control_request') {
      this.dispatch(this.permission(event.request_id, event.request));
    } else if (event.type === 'result') {
      this.permissions.clear();
      this.complete(event.is_error ? event.result || event.errors?.join('\n') || event.subtype || 'Claude failed' : undefined);
    } else if (this.active && event.type === 'stream_event') {
      const { type, delta } = event.event;
      if (type === 'message_start') this.streamed.clear();
      if (type !== 'content_block_delta') return;
      if (delta.type === 'text_delta' || delta.type === 'thinking_delta') {
        const kind = delta.type === 'text_delta' ? 'text' : 'thinking';
        this.streamed.add(kind);
        this.emit({ type: kind, content: delta[kind] });
      }
    } else if (this.active) this.processEvent(event);
  }

  private writes = new Map<string, Promise<string>>();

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
    const turn = this.currentTurn;
    const cwd = this.config!.workingDir.replace(/[\\/]+$/, '');
    await Promise.all([...this.writes].map(async ([file, before]) => {
      const oldContent = await before;
      const newContent = await readTextFile(file).catch(() => undefined);
      if (this.currentTurn !== turn || newContent === undefined || newContent === oldContent) return;
      const path = file.startsWith(cwd + '/') || file.startsWith(cwd + '\\') ? file.slice(cwd.length + 1) : file;
      const fileChange: FileChange = { path, oldContent, newContent, status: 'pending', createdAt: Date.now() };
      this.emit({ type: 'file_change', fileChange });
    }));
    if (this.currentTurn === turn) this.writes.clear();
  }

  private processEvent(event: ClaudeStreamMessage): void {
    if (event.type === 'system' && event.subtype === 'init' && event.session_id) {
      this.bind(event.session_id);
      return;
    }

    if (!Array.isArray(event.message?.content)) return;
    for (const block of event.message.content) {
      if (block.type === 'tool_result' && block.tool_use_id) {
        const body = block.content ?? block.text ?? '';
        this.emit({ type: 'tool_end', toolId: block.tool_use_id,
          toolOutput: typeof body === 'string' ? body : JSON.stringify(body) });
      } else if (event.type === 'assistant') {
        if (block.type === 'text' && block.text && !this.streamed.delete('text')) {
          this.emit({ type: 'text', content: block.text });
        } else if (block.type === 'thinking' && block.thinking && !this.streamed.delete('thinking')) {
          this.emit({ type: 'thinking', content: block.thinking });
        } else if (block.type === 'tool_use' && block.name && block.id) {
          this.emit({ type: 'tool_start', toolName: block.name, toolId: block.id, toolInput: block.input });
          const path = block.input?.file_path;
          if (['Write', 'Edit', 'MultiEdit'].includes(block.name) && typeof path === 'string' && !this.writes.has(path)) {
            this.writes.set(path, readTextFile(path).catch(() => ''));
          }
        }
      }
    }
  }
}

export function buildClaudeArgs(options: CliSendOptions = {}): string[] {
  const args = [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json',
    '--verbose', '--include-partial-messages', '--permission-prompt-tool', 'stdio',
  ];
  if (options.permissionMode === 'plan') args.push('--tools', 'Read,Glob,Grep', '--strict-mcp-config');
  const servers: Record<string, unknown> = {};
  if (options?.browser) {
    servers.folyn = {
      type: 'http', url: options.browser.endpoint,
      headers: { Authorization: 'Bearer ${FOLYN_BROWSER_TOKEN}' },
    };
  }
  if (options?.collab && options.permissionMode !== 'plan') {
    servers.folyn_collab = {
      type: 'http', url: options.collab.endpoint,
      headers: { Authorization: 'Bearer ${FOLYN_COLLAB_TOKEN}' },
    };
  }
  if (Object.keys(servers).length > 0) {
    args.push('--mcp-config', JSON.stringify({ mcpServers: servers }));
  }
  args.push('--permission-mode', options.permissionMode ?? 'default');

  // Default: --bare on (isolated). bare === false → omit so cwd agents/CLAUDE.md load.
  if (options.bare !== false || options.permissionMode === 'plan') {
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

  return args;
}
