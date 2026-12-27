import { ADAPTERS } from './catalog';
import { SessionAdapter } from './sessionAdapter';
import type { CliSendOptions } from './types';

export function buildCodexArgs({ browser, collab, permissionMode }: CliSendOptions = {}) {
  const args = ['app-server'];
  if (browser) {
    args.push('-c', `mcp_servers.folyn.url=${JSON.stringify(browser.endpoint)}`,
      '-c', 'mcp_servers.folyn.bearer_token_env_var="FOLYN_BROWSER_TOKEN"');
  }
  if (collab && permissionMode !== 'plan') {
    args.push('-c', `mcp_servers.folyn_collab.url=${JSON.stringify(collab.endpoint)}`,
      '-c', 'mcp_servers.folyn_collab.bearer_token_env_var="FOLYN_COLLAB_TOKEN"');
  }
  return args;
}

interface Item {
  id: string;
  type: string;
  text?: string;
  summary?: string[];
  command?: string;
  tool?: string;
  aggregatedOutput?: string;
  status?: string;
  changes?: { path: string }[];
}
interface Message {
  id?: number | string;
  method?: string;
  result?: { thread?: { id: string }; turn?: { id: string }; sandbox?: { type: string } };
  error?: { message: string };
  params?: {
    threadId: string; turnId?: string; itemId: string; item?: Item; delta?: string;
    turn?: { id: string; status: string; error?: { message: string } };
    error?: { message: string }; willRetry?: boolean; command?: string; reason?: string; grantRoot?: string;
  };
}

export class CodexAdapter extends SessionAdapter {
  readonly id = 'codex';
  readonly displayName = ADAPTERS.codex.displayName;
  readonly description = ADAPTERS.codex.description;
  protected args = buildCodexArgs;
  private nextId = 0;
  private pending = new Map<number, (result: NonNullable<Message['result']>) => void>();
  private turnId?: string;
  private streamed = new Set<string>();
  private items = new Map<string, Item>();
  private failure?: string;

  private request(method: string, params: object, onResult: (result: NonNullable<Message['result']>) => void) {
    const id = ++this.nextId;
    this.pending.set(id, onResult);
    return this.sendJson({ id, method, params });
  }

  protected reset() {
    this.pending.clear();
    this.turnId = undefined;
    this.items.clear();
  }

  protected prompt(text: string, options: CliSendOptions, fresh: boolean) {
    this.failure = undefined;
    this.streamed.clear();
    this.items.clear();
    const start = () => this.request('turn/start', {
      threadId: this.session, input: [{ type: 'text', text, text_elements: [] }],
      ...(this.readOnly ? { sandboxPolicy: { type: 'readOnly', networkAccess: false }, approvalPolicy: 'never' } : {}),
    }, ({ turn }) => {
      if (!turn?.id) throw new Error('Missing Codex turn');
      this.turnId = turn.id;
      this.ready();
    });
    if (!fresh) return start();
    return this.request('initialize', { clientInfo: { name: 'folyn', title: 'Folyn', version: '1' } }, () => {
      const threadId = options.resumeSessionId;
      this.dispatch(this.sendJson({ method: 'initialized' }));
      this.dispatch(this.request(threadId ? 'thread/resume' : 'thread/start', {
        threadId, cwd: this.config?.workingDir || undefined, approvalPolicy: this.readOnly ? 'never' : 'on-request',
        sandbox: this.readOnly ? 'read-only' : 'workspace-write',
        ...(options.systemPrompt ? { developerInstructions: options.systemPrompt } : {}),
      }, ({ thread, sandbox }) => {
        if (!thread?.id || (threadId && threadId !== thread.id)) throw new Error('Invalid Codex thread');
        if (this.readOnly && sandbox?.type !== 'readOnly') throw new Error('Codex did not grant a read-only sandbox');
        this.bind(thread.id);
        this.dispatch(start());
      }));
    });
  }

  protected interrupt() {
    return this.request('turn/interrupt', { threadId: this.session, turnId: this.turnId }, () => {});
  }

  private async respond(id: string | number, method: string, p: NonNullable<Message['params']>) {
    const turn = this.currentTurn;
    const owned = this.active && this.session === p.threadId && this.turnId === p.turnId;
    if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
      const paths = this.items.get(p.itemId)?.changes?.map(c => c.path).join('\n');
      const detail = [p.command || paths || p.grantRoot || method, p.reason].filter(Boolean).join('\n');
      const allowed = owned && await this.approve(detail);
      if (turn === this.currentTurn) await this.sendJson({ id, result: { decision: allowed ? 'accept' : 'decline' } });
    } else if (method === 'item/permissions/requestApproval') {
      await this.sendJson({ id, result: { permissions: {}, scope: 'turn' } });
    } else if (method === 'mcpServer/elicitation/request') {
      await this.sendJson({ id, result: { action: 'decline' } });
    } else {
      await this.sendJson({ id, error: { code: -32601, message: 'Unsupported client request' } });
    }
  }

  protected receive(line: string) {
    if (!line.trim().startsWith('{')) return;
    const { id, method, params: p, error, result } = JSON.parse(line) as Message;
    if (!method && typeof id === 'number') {
      const resolve = this.pending.get(id);
      if (!resolve) return;
      this.pending.delete(id);
      if (error) throw new Error(error.message);
      resolve(result ?? {});
      return;
    }
    if (!method || !p) return;
    if (id != null) {
      this.dispatch(this.respond(id, method, p));
      return;
    }
    if (!this.turnId || p.threadId !== this.session || (p.turnId ?? p.turn?.id) !== this.turnId) return;
    if (method === 'turn/completed') {
      this.turnId = undefined;
      this.complete(p.turn?.error?.message || this.failure || (p.turn?.status === 'failed' ? 'Codex turn failed' : undefined));
      return;
    }
    if (!this.active) return;
    if (method === 'error' && !p.willRetry) this.failure = p.error?.message;
    if (method === 'item/agentMessage/delta' || method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
      this.streamed.add(p.itemId);
      this.emit({ type: method === 'item/agentMessage/delta' ? 'text' : 'thinking', content: p.delta });
    }
    const item = p.item;
    if (!item) return;
    if (item.type === 'agentMessage' || item.type === 'reasoning') {
      const content = item.text ?? item.summary?.join('\n');
      if (method === 'item/completed' && content && !this.streamed.has(item.id)) {
        this.emit({ type: item.type === 'agentMessage' ? 'text' : 'thinking', content });
      }
    } else if (!['userMessage', 'turnPlan', 'plan'].includes(item.type)) {
      if (method === 'item/started') {
        this.items.set(item.id, item);
        this.emit({ type: 'tool_start', toolId: item.id, toolName: item.tool || item.type, toolInput: { ...item } });
      } else if (method === 'item/completed') {
        this.items.delete(item.id);
        this.emit({ type: 'tool_end', toolId: item.id, toolOutput: item.aggregatedOutput ?? item.status });
      }
    }
  }
}
