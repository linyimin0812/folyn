import { ZcodeFrame } from './zcodeFrame';
import { ADAPTERS } from './catalog';
import { SessionAdapter } from './sessionAdapter';
import type { CliSendOptions } from './types';

interface Row {
  rowId: number;
  turnId: string;
  sourceCommandId?: string;
  kind: string;
  state?: string;
  text?: string;
  toolCallId?: string;
  toolName?: string;
  status?: string;
  error?: { message: string };
}
interface Interaction {
  interactionId: string;
  payload: {
    kind: string;
    summary: string;
    options?: { kind: string; optionId: string }[];
  };
}
interface Frame {
  subscriptionId: string;
  payload: {
    snapshot?: { rows: { window: Row[] } };
    deltas?: {
      op: string; row?: Row; rowId: number; path?: string; append?: string;
      patch?: { pendingInteractions?: Interaction[] };
    }[];
  };
}
type Command = 'createSession' | 'sendText' | 'stop' | 'resolveInteraction';

/** V4 command acknowledgements only indicate acceptance. Completion and text
 * come from the conversation subscription, correlated by sourceCommandId. */
export class ZcodeAdapter extends SessionAdapter {
  readonly id = 'zcode';
  readonly displayName = ADAPTERS.zcode.displayName;
  readonly description = ADAPTERS.zcode.description;
  private readonly clientId = crypto.randomUUID();
  private readonly fragments = new ZcodeFrame();
  private commandId?: string;
  private turnId?: string;
  private subscription?: string;
  private pending = new Map<string, Command | 'subscribe'>();
  private rows = new Map<number, Row>();
  private answered = new Set<string>();
  private text = '';

  protected args() { return ['app-server', '--stdio']; }

  private get workspace() {
    const cwd = this.config!.workingDir;
    return { workspacePath: cwd, workspaceKey: cwd };
  }

  private command(type: Command, payload: object) {
    const id = crypto.randomUUID();
    this.pending.set(id, type);
    if (type === 'sendText') this.commandId = id;
    return this.sendJson({ id, method: 'v4/command', params: {
      type, payload, commandId: id, clientId: this.clientId, issuedAt: Date.now(),
      workspace: this.workspace, sessionId: this.session ?? null,
    } });
  }

  protected reset() {
    this.pending.clear();
    this.fragments.clear();
    this.subscription = undefined;
    this.rows.clear();
    this.text = '';
  }

  protected prompt(text: string, options: CliSendOptions, fresh: boolean) {
    if (!this.config?.workingDir) throw new Error('ZCode requires a workspace');
    this.rows.clear();
    this.answered.clear();
    this.turnId = undefined;
    this.commandId = undefined;
    this.text = text;
    if (!fresh) return this.sendText();
    if (options.resumeSessionId) {
      this.session = options.resumeSessionId;
      return this.subscribe();
    }
    return this.command('createSession', { workspaceId: this.workspace.workspaceKey, cwd: this.workspace.workspacePath });
  }

  private subscribe() {
    const id = crypto.randomUUID();
    this.pending.set(id, 'subscribe');
    return this.sendJson({ id, method: 'v4/conversation/subscribe', params: {
      workspace: this.workspace, topic: 'conversation/' + this.session,
      clientMode: 'desktop-continuous', connectionId: this.clientId,
    } });
  }

  private sendText() {
    const text = this.text;
    this.text = '';
    return this.command('sendText', { text, mode: this.readOnly ? 'plan' : 'guarded', requestedDelivery: 'startNow' });
  }

  protected interrupt() { return this.command('stop', {}); }

  protected receive(line: string) {
    const { id, result, error, method, params } = JSON.parse(line);
    if (method === 'v4/conversation/frame') {
      if (!this.commandId || params.subscriptionId !== this.subscription) return;
      const frame = params.kind === 'complete' ? params.frame : this.fragments.append(params);
      if (frame) this.frame(frame);
      return;
    }
    if (method && id != null) throw new Error('Unsupported ZCode request: ' + method);
    const kind = this.pending.get(id);
    if (!kind) return;
    this.pending.delete(id);
    if (error) throw new Error(error.message);
    if (kind === 'subscribe') {
      if (!result.ack?.subscriptionId) throw new Error('Missing ZCode subscription');
      this.subscription = result.ack.subscriptionId;
      return this.dispatch(this.sendText());
    }
    if (result.status !== 'accepted') throw new Error(result.message || result.reasonCode || 'ZCode command rejected');
    if (kind === 'createSession') {
      if (!result.result?.sessionId) throw new Error('Missing ZCode session');
      this.bind(result.result.sessionId);
      this.dispatch(this.subscribe());
    }
  }

  private async answer({ interactionId, payload }: Interaction) {
    if (this.answered.has(interactionId)) return;
    this.answered.add(interactionId);
    const turn = this.currentTurn;
    const once = payload.options?.find(o => o.kind === 'allowOnce');
    const deny = payload.options?.find(o => o.kind === 'deny');
    const choice = payload.kind === 'permission' && once && await this.approve(payload.summary) ? once : deny;
    if (turn !== this.currentTurn || !this.active) return;
    if (!choice) throw new Error('ZCode needs an interactive response. Continue in the terminal.');
    await this.command('resolveInteraction', { interactionId, answer: { optionId: choice.optionId } });
  }

  private frame({ subscriptionId, payload }: Frame) {
    if (subscriptionId !== this.subscription) return;
    const rows = payload.snapshot?.rows.window ?? [];
    const header = rows.find(row => row.kind === 'turnHeader' && row.sourceCommandId === this.commandId);
    if (header) this.turnId = header.turnId;
    for (const row of rows) if (row !== header) this.row(row);
    if (header) this.row(header);
    for (const change of payload.deltas ?? []) {
      if (change.row) this.row(change.row);
      if (change.op === 'row.delta' && change.path === 'text' && change.append) {
        const row = this.rows.get(change.rowId);
        if (row) this.row({ ...row, text: (row.text ?? '') + change.append });
      }
      if (this.turnId && this.active) {
        for (const request of change.patch?.pendingInteractions ?? []) this.dispatch(this.answer(request));
      }
    }
  }

  private row(row: Row) {
    if (row.kind === 'turnHeader' && row.sourceCommandId === this.commandId) {
      this.turnId = row.turnId;
      if (!this.currentTurn?.ready) this.ready();
      if (row.state !== 'running') this.complete(row.state === 'failed' ? 'ZCode turn failed' : undefined);
    }
    if (!this.turnId || row.turnId !== this.turnId || !this.active) return;
    const prev = this.rows.get(row.rowId);
    this.rows.set(row.rowId, row);
    if (row.kind === 'assistantText' || row.kind === 'reasoning') {
      const content = row.text?.slice(prev?.text?.length ?? 0);
      if (content) this.emit({ type: row.kind === 'assistantText' ? 'text' : 'thinking', content });
    } else if (row.kind === 'toolCall' && row.status !== prev?.status) {
      if (!prev) this.emit({ type: 'tool_start', toolId: row.toolCallId, toolName: row.toolName });
      if (['success', 'error', 'cancelled'].includes(row.status ?? '')) {
        this.emit({ type: 'tool_end', toolId: row.toolCallId, toolOutput: row.error?.message || row.status });
      }
    }
  }
}
