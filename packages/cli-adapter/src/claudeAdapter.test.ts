import { describe, it, expect } from 'vitest';
import { createAdapter } from './registry';
import { listAdapters } from './catalog';
import { ClaudeAdapter, buildClaudeArgs } from './claudeAdapter';

describe('cli-adapter registry module functions', () => {
  it('listAdapters includes the "claude" adapter with display metadata', () => {
    const claude = listAdapters().find((a) => a.id === 'claude');
    expect(claude).toBeDefined();
    expect(claude?.displayName).toBe('Claude Code');
    expect(claude?.description).toContain('Anthropic');
  });

  it('createAdapter returns a ClaudeAdapter for "claude"', () => {
    expect(createAdapter('claude')).toBeInstanceOf(ClaudeAdapter);
  });

  it('createAdapter throws for an unknown id', () => {
    expect(() => createAdapter('does-not-exist')).toThrow(/not found/i);
  });
});

describe('ClaudeAdapter lifecycle (no spawn)', () => {
  it('starts with config and is not running until send', async () => {
    const adapter = new ClaudeAdapter();
    expect(adapter.isRunning()).toBe(false);
    await adapter.start({ cliPath: 'claude', workingDir: '/tmp' });
    expect(adapter.isRunning()).toBe(false);
  });

  it('stop clears running flag', async () => {
    const adapter = new ClaudeAdapter();
    await adapter.start({ cliPath: 'claude', workingDir: '/tmp' });
    await adapter.stop();
    expect(adapter.isRunning()).toBe(false);
  });

  it('send throws if not started', async () => {
    const adapter = new ClaudeAdapter();
    await expect(adapter.send('hi')).rejects.toThrow(/not started/i);
  });
});

describe('ClaudeAdapter event bus', () => {
  it('delivers events to registered handlers and removes them on offEvent', () => {
    const adapter = new ClaudeAdapter();
    const received: string[] = [];
    const handler = (e: { type: string }) => received.push(e.type);
    adapter.onEvent(handler);
    // Emit is protected; use a subclass trick to access it.
    (adapter as unknown as { emit: (e: { type: string }) => void }).emit({ type: 'text' });
    (adapter as unknown as { emit: (e: { type: string }) => void }).emit({ type: 'done' });
    expect(received).toEqual(['text', 'done']);
    adapter.offEvent(handler);
    (adapter as unknown as { emit: (e: { type: string }) => void }).emit({ type: 'error' });
    expect(received).toEqual(['text', 'done']);
  });
});

describe('Claude stream transport', () => {
  it('keeps the prompt off argv and enables protocol approvals and partial messages', () => {
    const args = buildClaudeArgs();
    expect(args).toEqual(expect.arrayContaining(['-p', '--input-format', '--output-format',
      '--include-partial-messages', '--permission-prompt-tool', 'stdio', '--bare']));
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('default');
    expect(args).not.toContain('--resume');
    expect(buildClaudeArgs({ systemPrompt: '' })).not.toContain('--append-system-prompt');
  });

  it('preserves custom instructions, agents and distinct directories on resume', () => {
    const agents = { study: { prompt: 'be precise', tools: ['Read'] } };
    const args = buildClaudeArgs({ bare: false, agent: 'study', agents, systemPrompt: 'hello',
      addDir: ['/a', '/b', '/a', ''], resumeSessionId: 'old' });
    expect(args).not.toContain('--bare');
    expect(args.slice(args.indexOf('--append-system-prompt'))).toEqual([
      '--append-system-prompt', 'hello', '--agent', 'study', '--agents', JSON.stringify(agents),
      '--add-dir', '/a', '--add-dir', '/b', '--resume', 'old',
    ]);
  });

  it('restricts Ask tools even if the caller requests project extensions', () => {
    const args = buildClaudeArgs({ permissionMode: 'plan', bare: false });
    expect(args).toEqual(expect.arrayContaining(['--bare', '--strict-mcp-config', '--permission-mode', 'plan']));
    expect(args[args.indexOf('--tools') + 1]).toBe('Read,Glob,Grep');
  });
});
