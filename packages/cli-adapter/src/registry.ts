import type { CliAdapter } from './types';
import { ClaudeAdapter } from './claudeAdapter';
import { CodexAdapter } from './codexAdapter';
import { GeminiAdapter } from './geminiAdapter';
import { OpencodeAdapter } from './opencodeAdapter';
import { PiAdapter } from './piAdapter';
import { QoderAdapter } from './qoderAdapter';
import { isAdapterId, type AdapterId } from './catalog';

const factories: Record<AdapterId, () => CliAdapter> = {
  claude: () => new ClaudeAdapter(),
  codex: () => new CodexAdapter(),
  pi: () => new PiAdapter(),
  qoder: () => new QoderAdapter('qoder'),
  'qoder-cn': () => new QoderAdapter('qoder-cn'),
  opencode: () => new OpencodeAdapter(),
  gemini: () => new GeminiAdapter(),
};

export function createAdapter(id: string): CliAdapter {
  if (!isAdapterId(id)) throw new Error(`CLI adapter "${id}" not found`);
  return factories[id]();
}
