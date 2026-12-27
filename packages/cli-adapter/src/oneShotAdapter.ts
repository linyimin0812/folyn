import { Command } from '@tauri-apps/plugin-shell';
import { BaseCliAdapter } from './baseAdapter';
import { ADAPTERS, resolveExecutable } from './catalog';
import { buildOneShotCommand, splitJsonlLines } from './shell';
import type { CliSendOptions, CliStreamEvent } from './types';

interface Run {
  cancel(): void;
  child?: { kill(): Promise<void> };
  reportedError: boolean;
}

/** One process per turn. Only the caller owns the resume ID. Protocol end
 * records are advisory until stdout and the process exit have both arrived. */
export abstract class OneShotAdapter extends BaseCliAdapter {
  private run?: Run;
  protected abstract buildArgs(prompt: string, options?: CliSendOptions): string[];
  protected abstract handleRecord(record: unknown): void;
  protected shellFlags = ['-l', '-c'];
  protected buildCommand = buildOneShotCommand;
  protected isNoise(_line: string) { return false; }
  protected resetTurn() {}
  protected async finishTurn() {}

  isRunning() { return !!this.run; }

  protected emit(event: CliStreamEvent) {
    if (this.run && event.type === 'done') return;
    if (this.run && event.type === 'error') this.run.reportedError = true;
    super.emit(event);
  }

  async stop() {
    const run = this.run;
    if (!run) return;
    this.run = undefined;
    this.resetTurn();
    run.cancel();
    super.emit({ type: 'done' });
    await run.child?.kill().catch(() => {});
  }

  async send(prompt: string, options?: CliSendOptions) {
    if (!this.config) throw new Error('Adapter not started');
    if (this.run) throw new Error('Adapter is busy');
    const agent = ADAPTERS[this.id];
    if (options?.browser && !agent.browser) throw new Error('Browser unsupported');
    const path = resolveExecutable(this.id, this.config.cliPath);
    const shell = this.buildCommand(path, this.config.workingDir, this.buildArgs(prompt, options));
    let resolveExit!: () => void;
    const exited = new Promise<void>(resolve => { resolveExit = resolve; });
    const run: Run = { cancel: resolveExit, reportedError: false };
    this.run = run;
    let buffer = '';
    let closed = false;
    let transportFailed = false;
    const read = (chunk: string) => {
      if (this.run !== run || closed) return;
      const parts = splitJsonlLines(buffer, chunk);
      buffer = parts.buffer;
      for (const line of parts.lines) {
        if (this.run !== run) break;
        if (!line.trim()) continue;
        let record: unknown;
        try { record = JSON.parse(line); } catch { continue; }
        try {
          this.handleRecord(record);
        } catch (error) {
          this.emit({ type: 'error', content: String(error) });
        }
      }
    };
    const close = (error?: string) => {
      if (this.run !== run || closed) return;
      if (buffer) read('\n');
      closed = true;
      if (error && !run.reportedError) this.emit({ type: 'error', content: error });
      resolveExit();
    };

    try {
      const command = Command.create(agent.sidecar, [...this.shellFlags, shell],
        options?.browser ? { env: { FOLYN_BROWSER_TOKEN: options.browser.token } } : undefined);
      command.stdout.on('data', read);
      command.stderr.on('data', data => {
        const line = data.trim();
        if (this.run === run && !closed && line && !this.isNoise(line)) {
          this.emit({ type: 'error', content: line });
        }
      });
      command.on('close', ({ code, signal }) => close(
        signal ? `${this.displayName} exited on signal ${signal}` :
        code ? `${this.displayName} exited with code ${code}` : undefined,
      ));
      command.on('error', error => {
        if (closed || this.run !== run) return;
        transportFailed = true;
        close(error);
      });
      run.child = await command.spawn();
      if (this.run !== run) {
        await run.child.kill().catch(() => {});
        return;
      }
      await exited;
      if (transportFailed) await run.child.kill().catch(() => {});
      if (this.run === run) await this.finishTurn();
    } catch (err) {
      if (this.run === run) this.emit({ type: 'error', content: String(err) });
    } finally {
      if (this.run === run) {
        this.run = undefined;
        this.resetTurn();
        super.emit({ type: 'done' });
      }
    }
  }
}
