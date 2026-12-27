import { describe, it, expect } from 'vitest';
import { CodexAdapter, buildCodexArgs } from './codexAdapter';

it('launches app-server without bypass flags or conversation arguments', () => {
  expect(buildCodexArgs({ resumeSessionId: 'thread' })).toEqual(['app-server']);
});

describe('CodexAdapter lifecycle (no spawn)', () => {
  it('id/displayName/description are set', () => {
    const a = new CodexAdapter();
    expect(a.id).toBe('codex');
    expect(a.displayName).toBe('Codex');
    expect(a.description.length).toBeGreaterThan(0);
  });

  it('is not running until send; start sets config without running', async () => {
    const a = new CodexAdapter();
    expect(a.isRunning()).toBe(false);
    await a.start({ cliPath: 'codex', workingDir: '/tmp' });
    expect(a.isRunning()).toBe(false);
  });

  it('stop clears running flag', async () => {
    const a = new CodexAdapter();
    await a.start({ cliPath: 'codex', workingDir: '/tmp' });
    await a.stop();
    expect(a.isRunning()).toBe(false);
  });

  it('send throws if not started', async () => {
    const a = new CodexAdapter();
    await expect(a.send('hi')).rejects.toThrow(/not started/i);
  });
});

describe('CodexAdapter event bus', () => {
  it('delivers events to registered handlers and removes them on offEvent', () => {
    const a = new CodexAdapter();
    const received: string[] = [];
    const handler = (e: { type: string }) => received.push(e.type);
    a.onEvent(handler);
    (a as unknown as { emit: (e: { type: string }) => void }).emit({ type: 'text' });
    (a as unknown as { emit: (e: { type: string }) => void }).emit({ type: 'done' });
    expect(received).toEqual(['text', 'done']);
    a.offEvent(handler);
    (a as unknown as { emit: (e: { type: string }) => void }).emit({ type: 'error' });
    expect(received).toEqual(['text', 'done']);
  });
});
