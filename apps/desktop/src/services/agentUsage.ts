import { openAgent } from '@folyn/cli-adapter';

export interface Limit {
  usedPercent: number;
  windowDurationMins: number;
  resetsAt: number;
}

function limit(value: unknown): value is Limit {
  if (!value || typeof value !== 'object') return false;
  const window = value as Limit;
  return Number.isFinite(window.usedPercent) && window.usedPercent >= 0 && window.usedPercent <= 100 &&
    Number.isFinite(window.windowDurationMins) && window.windowDurationMins > 0 && Number.isFinite(window.resetsAt);
}

// Only requested on an explicit refresh. The server owns authentication and never receives a prompt.
export async function readCodexLimits(path: string): Promise<Limit[]> {
  let finish!: (limits: Limit[]) => void;
  const result = new Promise<Limit[]>(resolve => { finish = resolve; });
  const request = (id: number, method: string, params: object) => JSON.stringify({ id, method, params }) + '\n';
  const child = await openAgent({
    id: crypto.randomUUID(), executable: path, cwd: '', args: ['app-server'],
  }, line => {
    for (const record of line.split('\n')) {
      try {
        const message = JSON.parse(record);
        if (message.id === 1 && message.result) {
          const next = '{"method":"initialized"}\n' + request(2, 'account/rateLimits/read', {});
          void child.write(next).catch(() => finish([]));
        } else if (message.id === 2) {
          const limits = message.result?.rateLimitsByLimitId?.codex ?? message.result?.rateLimits;
          finish([limits?.primary, limits?.secondary].filter(limit).map(({ usedPercent, windowDurationMins, resetsAt }) =>
            ({ usedPercent, windowDurationMins, resetsAt })));
        } else if (message.error) finish([]);
      } catch { /* ignore non-protocol log lines */ }
    }
  }, () => finish([]));
  const timeout = setTimeout(() => finish([]), 9000);
  try {
    await child.write(request(1, 'initialize', { clientInfo: { name: 'folyn', title: 'Folyn', version: '1' } }));
    return await result;
  } finally {
    clearTimeout(timeout);
    await child.kill().catch(() => {});
  }
}
