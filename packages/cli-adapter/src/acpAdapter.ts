import { ClientApp, ndJsonStream, PROTOCOL_VERSION, type ClientConnection, type NewSessionRequest, type SessionUpdate } from '@agentclientprotocol/sdk';
import { SessionAdapter, type Authorize } from './sessionAdapter';
import type { CliSendOptions } from './types';

/** The SDK owns JSON-RPC framing and correlation. Replay during session/load
 * stays out of the live turn because Folyn already has the transcript. */
export class AcpAdapter extends SessionAdapter {
  readonly description = 'Agent Client Protocol';
  private connection?: ClientConnection;
  private input?: ReadableStreamDefaultController<Uint8Array>;
  private receiving = false;
  private encoder = new TextEncoder();

  constructor(readonly id: string, readonly displayName: string, private argv: string[], authorize?: Authorize) {
    super(authorize);
  }
  protected args() { return this.argv; }

  private update(update: SessionUpdate) {
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk':
        if (update.content.type === 'text') this.emit({
          type: update.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thinking', content: update.content.text,
        });
        break;
      case 'tool_call':
      case 'tool_call_update':
        if (update.sessionUpdate === 'tool_call') {
          this.emit({ type: 'tool_start', toolId: update.toolCallId, toolName: update.title });
        }
        if (update.status === 'completed' || update.status === 'failed') {
          this.emit({ type: 'tool_end', toolId: update.toolCallId, toolOutput: update.content?.map(c =>
            c.type === 'content' && c.content.type === 'text' ? c.content.text : '',
          ).join('\n') || update.status });
        }
    }
  }


  protected receive(line: string) {
    this.input?.enqueue(this.encoder.encode(line.endsWith('\n') ? line : line + '\n'));
  }

  protected reset() {
    this.receiving = false;
    this.input = undefined;
    this.connection?.close();
    this.connection = undefined;
  }

  protected async interrupt() {
    if (!this.connection || !this.session) throw new Error('ACP not ready');
    await this.connection.agent.notify('session/cancel', { sessionId: this.session });
  }

  private async connect(resume?: string, options: CliSendOptions = {}) {
    const cwd = this.config?.workingDir;
    if (!cwd) throw new Error('ACP requires a workspace');
    const input = new ReadableStream<Uint8Array>({ start: controller => { this.input = controller; } });
    const decoder = new TextDecoder();
    const output = new WritableStream<Uint8Array>({
      write: bytes => {
        if (this.connection !== connection) throw new Error('ACP disconnected');
        return this.write(decoder.decode(bytes, { stream: true }));
      },
    });
    const app = new ClientApp();
    app.onNotification('session/update', ({ params }) => {
      if (this.connection === connection && this.active && this.receiving && params.sessionId === this.session) this.update(params.update);
    });
    app.onRequest('session/request_permission', async ({ params, signal }) => {
      const once = params.options.find(o => o.kind === 'allow_once');
      if (once && this.receiving && params.sessionId === this.session && this.connection === connection &&
        await this.approve(params.toolCall.title || params.toolCall.toolCallId) &&
        !signal.aborted && this.connection === connection) {
        return { outcome: { outcome: 'selected' as const, optionId: once.optionId } };
      }
      return { outcome: { outcome: 'cancelled' as const } };
    });
    const connection = app.connect(ndJsonStream(output, input));
    this.connection = connection;
    const initialized = await connection.agent.request('initialize', {
      protocolVersion: PROTOCOL_VERSION, clientCapabilities: {}, clientInfo: { name: 'Folyn', version: '1' },
    });
    if (initialized.protocolVersion !== PROTOCOL_VERSION) throw new Error('Unsupported ACP version');
    this.resumable = !!initialized.agentCapabilities?.loadSession;
    const mcpServers: NewSessionRequest['mcpServers'] = [];
    if (options.collab && options.permissionMode !== 'plan') {
      mcpServers.push({
        type: 'http', name: 'folyn_collab', url: options.collab.endpoint,
        headers: [{ name: 'Authorization', value: `Bearer ${options.collab.token}` }],
      });
    }
    const params: NewSessionRequest = { cwd, mcpServers };
    if (resume) {
      if (!this.resumable) throw new Error('This agent cannot reload the conversation. Start a new chat.');
      await connection.agent.request('session/load', { ...params, sessionId: resume });
    }
    const id = resume ?? (await connection.agent.request('session/new', params)).sessionId;
    if (this.connection === connection) this.bind(id);
  }

  protected async prompt(text: string, options: CliSendOptions, fresh: boolean) {
    const turn = this.currentTurn;
    if (fresh) await this.connect(options.resumeSessionId, options);
    if (!this.connection || !this.session || turn !== this.currentTurn) return;
    this.receiving = true;
    this.ready();
    await this.connection.agent.request('session/prompt', {
      sessionId: this.session, prompt: [{ type: 'text', text }],
    });
    if (turn === this.currentTurn) {
      this.receiving = false;
      this.complete();
    }
  }
}
