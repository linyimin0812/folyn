import { ADAPTERS, isAdapterId, supportsAsk } from './catalog';
import { BaseCliAdapter } from './baseAdapter';
import { openAgent, type AgentProcess } from './agentProcess';
import type { CliAdapterConfig, CliSendOptions, CliStreamEvent } from './types';

export type Authorize = (description: string) => Promise<boolean>;
interface Turn {
  resolve: () => void;
  finished: Promise<void>;
  cancelled: boolean;
  ready: boolean;
  settled: boolean;
  error?: string;
}

/** A transport belongs to one Folyn conversation. A turn ends at the provider's
 * terminal event, independently of the process. Only a resumable session may idle out. */
export abstract class SessionAdapter extends BaseCliAdapter {
  protected abstract args(options: CliSendOptions): string[];
  protected abstract prompt(text: string, options: CliSendOptions, fresh: boolean): Promise<void>;
  protected abstract receive(line: string): void;
  protected abstract interrupt(): Promise<void>;
  protected reset() {}
  protected async finishTurn() {}
  protected session?: string;
  protected readOnly = false;
  protected resumable = true;
  private readonly runningTools = new Set<string>();
  private transport?: AgentProcess;
  private generation = 0;
  private fingerprint?: string;
  private turn?: Turn;
  private timer?: ReturnType<typeof setTimeout>;
  private readonly localId = crypto.randomUUID();

  constructor(private authorize: Authorize = async () => false) { super(); }

  protected emit(event: CliStreamEvent) {
    if (event.type === 'tool_start' && event.toolId) this.runningTools.add(event.toolId);
    if (event.type === 'tool_end' && event.toolId) this.runningTools.delete(event.toolId);
    if (event.type === 'done') {
      for (const toolId of this.runningTools) super.emit({ type: 'tool_end', toolId });
      this.runningTools.clear();
    }
    super.emit(event);
  }

  isRunning() { return !!this.turn; }
  protected get active() { return !!this.turn && !this.turn.cancelled && !this.turn.settled; }
  protected get currentTurn() { return this.turn; }

  async start(config: CliAdapterConfig) {
    if (this.turn) throw new Error('Adapter is busy');
    if (this.config && (config.cliPath !== this.config.cliPath || config.workingDir !== this.config.workingDir ||
      config.sessionId !== this.config.sessionId)) await this.stop();
    await super.start(config);
  }

  protected bind(id: string) {
    if (!id || !this.turn) return;
    if (this.session === id) return;
    this.session = id;
    this.emit({ type: 'session_id', sessionId: id });
  }

  protected async approve(description: string) {
    const turn = this.turn;
    return !this.readOnly && this.active && await this.authorize(description).catch(() => false)
      && this.active && this.turn === turn;
  }

  protected write(data: string) {
    return this.transport?.write(data) ?? Promise.reject(new Error('Agent disconnected'));
  }
  protected sendJson(data: object) { return this.write(JSON.stringify(data) + '\n'); }

  protected ready() {
    clearTimeout(this.timer);
    if (this.turn) this.turn.ready = true;
  }
  protected complete(error?: string) {
    if (!this.turn || this.turn.settled) return;
    this.turn.settled = true;
    this.turn.error = error;
    this.turn.resolve();
  }
  protected fail(reason: unknown) {
    this.complete(String(reason));
    void this.disconnect();
  }

  /** Guard asynchronous replies against replacement of the connection. */
  protected dispatch(action: Promise<void>) {
    const generation = this.generation;
    void action.catch(error => {
      if (generation === this.generation) this.fail(error);
    });
  }

  private async disconnect() {
    this.generation++;
    const child = this.transport;
    this.transport = undefined;
    this.session = undefined;
    this.reset();
    await child?.kill().catch(() => {});
  }

  async stop() {
    clearTimeout(this.timer);
    const turn = this.turn;
    this.turn = undefined;
    if (turn) {
      turn.cancelled = true;
      turn.resolve();
      this.emit({ type: 'done' });
    }
    await this.disconnect();
  }

  async cancel() {
    const turn = this.turn;
    if (!turn || turn.settled) return;
    if (!turn.ready) return this.stop();
    if (!turn.cancelled) {
      turn.cancelled = true;
      this.timer = setTimeout(() => { if (this.turn === turn) void this.stop(); }, 3000);
      void this.interrupt().catch(() => { if (this.turn === turn) void this.stop(); });
    }
    await turn.finished;
  }

  async send(text: string, options: CliSendOptions = {}) {
    if (!this.config) throw new Error('Adapter not started');
    if (this.turn) throw new Error('Adapter is busy');
    const { browser, collab, resumeSessionId, ...settings } = options;
    this.readOnly = settings.permissionMode === 'plan';
    if (this.readOnly && !supportsAsk(this.id)) throw new Error('Ask unsupported');
    if (browser && (this.readOnly || !isAdapterId(this.id) || !ADAPTERS[this.id].browser)) throw new Error('Browser unsupported');
    const fingerprint = JSON.stringify(settings);
    let resolve!: () => void;
    const finished = new Promise<void>(done => { resolve = done; });
    const turn: Turn = { resolve, finished, cancelled: false, ready: false, settled: false };
    this.turn = turn;
    this.timer = setTimeout(() => {
      if (this.turn === turn) this.fail(new Error(this.displayName + ' handshake timed out'));
    }, 30000);
    try {
      if (this.transport && (browser || this.fingerprint !== fingerprint ||
          (resumeSessionId && resumeSessionId !== this.session))) await this.disconnect();
      if (this.turn !== turn || turn.settled) return;
      const fresh = !this.transport;
      if (fresh) {
        const generation = ++this.generation;
        this.fingerprint = fingerprint;
        const { cliPath, workingDir, sessionId } = this.config;
        const executable = cliPath.trim() || (isAdapterId(this.id) ? ADAPTERS[this.id].executable : '');
        if (!executable) throw new Error('Missing agent executable');
        const opening = openAgent({
          id: sessionId ?? this.localId, executable, args: this.args(options),
          cwd: workingDir, browserToken: browser?.token, collabToken: collab?.token,
        }, line => {
          if (generation !== this.generation) return;
          try { this.receive(line); } catch (error) { this.fail(error); }
        }, error => {
          if (generation === this.generation) this.fail(error);
        });
        const child = await Promise.race([opening, finished]);
        if (!child || generation !== this.generation || this.turn !== turn) {
          void opening.then(late => late.kill()).catch(() => {});
          return;
        }
        this.transport = child;
      }
      this.dispatch(this.prompt(text, options, fresh));
      await finished;
      if (this.turn === turn && !turn.cancelled) await this.finishTurn();
    } catch (error) {
      if (this.turn === turn) this.fail(error);
    } finally {
      if (this.turn === turn) {
        clearTimeout(this.timer);
        if (!turn.cancelled && turn.error) this.emit({ type: 'error', content: turn.error });
        if (browser || !this.session) await this.disconnect();
        else if (this.session && this.resumable) this.transport?.idle();
        if (this.turn === turn) {
          this.turn = undefined;
          this.emit({ type: 'done' });
        }
      }
    }
  }
}
