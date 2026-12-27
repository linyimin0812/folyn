import { describe, expect, it } from 'vitest';
import { buildClaudeArgs } from './claudeAdapter';
import { buildCodexArgs } from './codexAdapter';

const collab = { endpoint: 'http://127.0.0.1:5678/mcp', token: 'test-collab-secret' };

describe('collaboration MCP per invocation', () => {
  it('adds the collab server to Claude only when enabled and not in plan mode', () => {
    const args = buildClaudeArgs({ bare: false, collab });
    const option = args.indexOf('--mcp-config');
    const config = JSON.parse(args[option + 1]);
    expect(config.mcpServers.folyn_collab).toEqual({
      type: 'http',
      url: collab.endpoint,
      headers: { Authorization: 'Bearer ${FOLYN_COLLAB_TOKEN}' },
    });
    expect(args.join(' ')).not.toContain(collab.token);
    const plan = buildClaudeArgs({ bare: false, collab, permissionMode: 'plan' });
    expect(plan.join(' ')).not.toContain('folyn_collab');
  });

  it('adds the collab server to Codex only when enabled and not in plan mode', () => {
    const args = buildCodexArgs({ collab });
    expect(args).toEqual(expect.arrayContaining([
      '-c', `mcp_servers.folyn_collab.url=${JSON.stringify(collab.endpoint)}`,
      '-c', 'mcp_servers.folyn_collab.bearer_token_env_var="FOLYN_COLLAB_TOKEN"',
    ]));
    expect(args.join(' ')).not.toContain(collab.token);
    expect(buildCodexArgs({ collab, permissionMode: 'plan' }).join(' ')).not.toContain('folyn_collab');
  });

  it('combines browser and collab servers in one Claude config', () => {
    const args = buildClaudeArgs({
      bare: false,
      browser: { endpoint: 'http://127.0.0.1:1234/mcp', token: 'browser-secret' },
      collab,
    });
    const config = JSON.parse(args[args.indexOf('--mcp-config') + 1]);
    expect(Object.keys(config.mcpServers).sort()).toEqual(['folyn', 'folyn_collab']);
  });
});
