import { describe, expect, it } from 'vitest';
import { buildClaudeArgs } from './claudeAdapter';
import { buildCodexArgs } from './codexAdapter';

const browser = { endpoint: 'http://127.0.0.1:1234/mcp', token: 'test-secret' };
describe.each([buildClaudeArgs, buildCodexArgs])('browser MCP per invocation', (argsFor) => {
  it('adds the endpoint and environment reference only to enabled turns', () => {
    for (const resumeSessionId of [undefined, 'session-a']) {
      const args = argsFor('test', { browser, resumeSessionId }).join(' ');
      expect(args).toContain(browser.endpoint);
      expect(args).toContain('FOLYN_BROWSER_TOKEN');
      expect(args).not.toContain(browser.token);
      expect(argsFor('next', { resumeSessionId }).join(' ')).not.toContain('folyn');
    }
  });
});

it('ends the variadic Claude config before the first prompt', () => {
  const args = buildClaudeArgs('hello', { bare: false, browser });
  const option = args.indexOf('--mcp-config');
  expect(JSON.parse(args[option + 1]).mcpServers.folyn.headers.Authorization).toBe('Bearer ${FOLYN_BROWSER_TOKEN}');
  expect(args[option + 2]).toBe('--permission-mode');
  expect(args.at(-1)).toBe('hello');
});
