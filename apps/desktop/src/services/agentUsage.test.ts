import { expect, it, vi } from 'vitest';
import { readCodexLimits } from './agentUsage';

const create = vi.hoisted(() => vi.fn());
vi.mock('@folyn/cli-adapter', () => ({ openAgent: create }));

it('only reads Codex rate limits and discards invalid windows', async () => {
  let out!: (line: string) => void;
  const kill = vi.fn(async () => {});
  const primary = { usedPercent: 58, windowDurationMins: 300, resetsAt: 1800000000 };
  const write = vi.fn(async (data: string) => {
    if (data.includes('rateLimits/read')) {
      out(JSON.stringify({ id: 2, result: { rateLimitsByLimitId: { codex: {
        primary, secondary: { ...primary, usedPercent: 123 },
      } } } }));
    } else out('{"id":1,"result":{}}');
  });
  create.mockImplementation(async (_, stdout) => {
    out = stdout;
    return { write, kill };
  });
  expect(await readCodexLimits('/my tools/codex')).toEqual([primary]);
  expect(kill).toHaveBeenCalledOnce();
  expect(write.mock.calls.flatMap(([data]) => data.trim().split('\n').map(line => JSON.parse(line).method)))
    .toEqual(['initialize', 'initialized', 'account/rateLimits/read']);
});
