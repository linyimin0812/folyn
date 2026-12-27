import { expect, it, vi } from 'vitest';
import { getAdapterForParticipant, releaseParticipant, releaseParticipants, cancelParticipants, supportsAgentCollab } from './cliSessions';

it('isolates participants and releases the RPC child when a participant is discarded', async () => {
  const a = getAdapterForParticipant('a', 'pi');
  const stop = vi.spyOn(a, 'stop');
  expect(getAdapterForParticipant('a', 'pi')).toBe(a);
  expect(getAdapterForParticipant('b', 'pi')).not.toBe(a);
  expect(() => getAdapterForParticipant('a', 'codex')).toThrow();
  await releaseParticipant('a');
  expect(stop).toHaveBeenCalledOnce();
  expect(getAdapterForParticipant('a', 'codex').id).toBe('codex');
  await releaseParticipants(['b', 'a']);
});

it('reports collaboration capability per adapter', () => {
  expect(supportsAgentCollab('claude')).toBe(true);
  expect(supportsAgentCollab('codex')).toBe(true);
  expect(supportsAgentCollab('pi')).toBe(false);
});

it('cancelParticipants tolerates participants without an adapter', async () => {
  await expect(cancelParticipants(['missing'])).resolves.toBeUndefined();
});
