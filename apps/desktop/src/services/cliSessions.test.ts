import { expect, it, vi } from 'vitest';
import { getAdapterForSession, releaseAdapter } from './cliSessions';

it('isolates conversations and releases the RPC child when a session is discarded', async () => {
  const a = getAdapterForSession('a', 'pi');
  const stop = vi.spyOn(a, 'stop');
  expect(getAdapterForSession('a', 'pi')).toBe(a);
  expect(getAdapterForSession('b', 'pi')).not.toBe(a);
  expect(() => getAdapterForSession('a', 'codex')).toThrow();
  await releaseAdapter('a');
  expect(stop).toHaveBeenCalledOnce();
  expect(getAdapterForSession('a', 'codex').id).toBe('codex');
  await releaseAdapter('b');
  await releaseAdapter('a');
});
