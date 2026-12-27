import { AcpAdapter } from './acpAdapter';
import { ClaudeAdapter } from './claudeAdapter';
import { CodexAdapter } from './codexAdapter';
import { PiAdapter } from './piAdapter';
import { ZcodeAdapter } from './zcodeAdapter';
import { ADAPTERS, isAdapterId } from './catalog';
import type { Authorize } from './sessionAdapter';
import type { CliAdapter } from './types';

export function createAdapter(id: string, authorize?: Authorize): CliAdapter {
  if (!isAdapterId(id)) throw new Error(`CLI adapter "${id}" not found`);
  switch (id) {
    case 'claude': return new ClaudeAdapter(authorize);
    case 'codex': return new CodexAdapter(authorize);
    case 'pi': return new PiAdapter(authorize);
    case 'zcode': return new ZcodeAdapter(authorize);
    default: {
      const agent = ADAPTERS[id];
      return new AcpAdapter(id, agent.displayName, [...agent.acpArgs], authorize);
    }
  }
}
