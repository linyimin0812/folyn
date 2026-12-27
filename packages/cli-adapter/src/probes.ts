import { ADAPTERS, resolveExecutable, type AdapterId } from './catalog';
import { buildPiShellCommand } from './piAdapter';
import { quoteShellArg } from './shell';

function loginShell(platform: string) {
  if (platform === 'darwin') return `$(dscl . -read /Users/$(whoami) UserShell | awk '{print $2}')`;
  if (platform === 'linux') return '$(getent passwd $(whoami) | cut -d: -f7)';
  return '';
}

/** Use the configured executable for tests. Never parse a user path as shell code. */
export function buildAdapterVersionCommand(id: AdapterId, path: string, platform: string): string {
  const executable = resolveExecutable(id, path);
  if (platform === 'win32') {
    if (/["%\r\n]/.test(executable)) throw new Error('Invalid executable path');
    return `"${executable}" --version`;
  }
  if (id === 'pi') return buildPiShellCommand(executable, '', ['--version']);
  const version = `exec ${quoteShellArg(executable)} '--version'`;
  const shell = loginShell(platform);
  return id === 'gemini' && shell ? `"${shell}" -ilc ${quoteShellArg(version)}` : version;
}

/** Load interactive PATH once per scan, even when probing every agent.
 * Only the fixed catalog supplies names, never user-provided command text. */
export function buildAdapterDetectCommand(ids: AdapterId[], platform: string): string {
  const names = ids.map(id => ADAPTERS[id].executable).join(' ');
  if (platform === 'win32') return `where ${names}`;
  const shell = loginShell(platform);
  const command = `which ${names}`;
  return shell ? `"${shell}" -ilc "${command}" 2>/dev/null` : command;
}

/** Ignore shell banners, aliases and diagnostics. Keep PATH order for duplicate hits. */
export function detectedExecutables(ids: AdapterId[], stdout: string, platform: string) {
  const found: Partial<Record<AdapterId, string>> = {};
  const windows = platform === 'win32';
  for (const path of stdout.split(/\r?\n/).map(line => line.trim())) {
    if (windows ? !/^(?:[a-z]:[\\/]|\\\\)/i.test(path) : !path.startsWith('/')) continue;
    const file = path.split(/[\\/]/).pop()!;
    const name = windows ? file.toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/, '') : file;
    const id = ids.find(id => ADAPTERS[id].executable === name);
    if (id) found[id] ??= path;
  }
  return found;
}
