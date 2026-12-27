const CLAUDE_SETTINGS_TEMPLATE = '{}\n';
const PI_SETTINGS_TEMPLATE = '{\n  "providers": {}\n}\n';
// ponytail: empty TOML file is valid — Codex boots with defaults. A
// comment-only template still parses as empty and tells the user how to
// bootstrap auth (separate from config) when they click "create settings".
const CODEX_SETTINGS_TEMPLATE = '# Codex config (TOML). Empty is valid — Codex boots with defaults.\n# Run `codex login` to set up auth at ~/.codex/auth.json.\n';
// ponytail: empty JSON — qodercli boots with defaults; `qodercli login` sets
// up auth under ~/.qoder/.auth/ (separate from settings.json).
const QODER_SETTINGS_TEMPLATE = '{}\n';

// ponytail: empty JSONC — opencode boots with defaults; `opencode providers
// login` sets up auth at ~/.local/share/opencode/auth.json (separate from
// the user config). $schema helps editors validate the file.
const OPENCODE_SETTINGS_TEMPLATE =
  '{\n  "$schema": "https://opencode.ai/config.json"\n}\n';

// ponytail: empty JSON — gemini boots with defaults; auth is configured via
// settings.json's security.auth.selectedType + GEMINI_API_KEY env var (no
// `auth` subcommand exists, unlike opencode's `providers login`). Minimal
// template pins the auth type so the CLI picks up the API key from env.
const GEMINI_SETTINGS_TEMPLATE =
  '{\n  "security": {\n    "auth": {\n      "selectedType": "gemini-api-key"\n    }\n  }\n}\n';

export const ADAPTERS = {
  claude: {
    executable: 'claude',
    browser: true,
    collab: true,
    displayName: 'Claude Code',
    description: 'Anthropic 官方 CLI 工具，支持对话式编辑与多工具调用',
    settingsFilePath: '~/.claude/settings.json',
    settingsFileTemplate: CLAUDE_SETTINGS_TEMPLATE,
  },
  codex: {
    executable: 'codex',
    browser: true,
    collab: true,
    displayName: 'Codex',
    description: 'OpenAI Codex App Server',
    settingsFilePath: '~/.codex/config.toml',
    settingsFileTemplate: CODEX_SETTINGS_TEMPLATE,
  },
  zcode: {
    executable: 'zcode',
    browser: false,
    collab: false,
    displayName: 'ZCode CLI',
    description: 'Z.ai ZCode CLI',
    settingsFilePath: '~/.zcode/cli/config.json',
    settingsFileTemplate: '{}\n',
  },
  pi: {
    executable: 'pi',
    browser: false,
    collab: false,
    displayName: 'Pi',
    description: 'pi 代码 Agent（@earendil-works/pi-coding-agent），read/bash/edit/write 工具，rpc 多轮会话',
    settingsFilePath: '~/.pi/agent/models.json',
    settingsFileTemplate: PI_SETTINGS_TEMPLATE,
  },
  qoder: {
    executable: 'qodercli',
    browser: false,
    collab: true,
    displayName: 'Qoder',
    description: 'Qoder CLI (ACP)',
    acpArgs: ['--acp'],
    settingsFilePath: '~/.qoder/settings.json',
    settingsFileTemplate: QODER_SETTINGS_TEMPLATE,
  },
  'qoder-cn': {
    executable: 'qoderclicn',
    browser: false,
    collab: true,
    displayName: 'Qoder (China)',
    description: 'Qoder CLI China (ACP)',
    acpArgs: ['--acp'],
    settingsFilePath: '~/.qodercn/settings.json',
    settingsFileTemplate: QODER_SETTINGS_TEMPLATE,
  },
  opencode: {
    executable: 'opencode',
    browser: false,
    collab: true,
    displayName: 'opencode',
    description: 'OpenCode (ACP)',
    acpArgs: ['acp'],
    settingsFilePath: '~/.config/opencode/opencode.jsonc',
    settingsFileTemplate: OPENCODE_SETTINGS_TEMPLATE,
  },
  gemini: {
    executable: 'gemini',
    browser: false,
    collab: true,
    displayName: 'Gemini',
    description: 'Gemini CLI (ACP)',
    acpArgs: ['--acp'],
    settingsFilePath: '~/.gemini/settings.json',
    settingsFileTemplate: GEMINI_SETTINGS_TEMPLATE,
  },
} as const;

export type AdapterId = keyof typeof ADAPTERS;

export function isAdapterId(id: string): id is AdapterId {
  return Object.prototype.hasOwnProperty.call(ADAPTERS, id);
}

export function listAdapters() {
  return (Object.keys(ADAPTERS) as AdapterId[]).map(id => ({ id, ...ADAPTERS[id] }));
}

export function supportsAsk(id: string) {
  return id === 'claude' || id === 'codex' || id === 'zcode';
}

/** Whether the adapter accepts an ephemeral MCP server for agent-to-agent tools. */
export function supportsCollab(id: string) {
  return isAdapterId(id) && ADAPTERS[id].collab;
}
