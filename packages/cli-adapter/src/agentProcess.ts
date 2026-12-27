import { Channel, invoke } from '@tauri-apps/api/core';

export interface Launch {
  id: string;
  executable: string;
  args: string[];
  cwd: string;
  browserToken?: string;
  collabToken?: string;
}
export interface AgentProcess {
  write(data: string): Promise<void>;
  kill(): Promise<void>;
  idle(): void;
}

/** Rust frames on LF, drains both pipes before exit and verifies the window and process identity. */
export async function openAgent(launch: Launch, stdout: (line: string) => void, exit: (reason: string) => void): Promise<AgentProcess> {
  const output = new Channel<['stdout' | 'stderr' | 'exit', string]>();
  let diagnostic = '';
  let closed = false;
  output.onmessage = ([stream, data]) => {
    if (closed) return;
    if (launch.browserToken) data = data.replaceAll(launch.browserToken, '[redacted]');
    if (launch.collabToken) data = data.replaceAll(launch.collabToken, '[redacted]');
    if (stream === 'stdout') return stdout(data);
    if (stream === 'stderr') {
      const line = data.trim();
      if (line && !/^\[claude-code:unrecognized_model\](?:\s|$)/.test(line)) diagnostic = line.slice(0, 1024);
      return;
    }
    closed = true;
    exit(diagnostic || data);
  };
  const pid = await invoke<number>('agent_open', { ...launch, output });
  const key = { id: launch.id, pid };
  let pending = Promise.resolve();
  return {
    write(data) {
      diagnostic = '';
      pending = pending.then(() => {
        if (closed) throw new Error('Agent closed');
        return invoke<void>('agent_write', { ...key, data });
      });
      return pending;
    },
    async kill() {
      if (closed) return;
      closed = true;
      await invoke('agent_close', key);
    },
    idle() {
      if (!closed) void invoke('agent_idle', key).catch(() => {});
    },
  };
}
