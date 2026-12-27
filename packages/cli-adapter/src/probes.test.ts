import { expect, it } from 'vitest';
import { ADAPTERS, isAdapterId, listAdapters, resolveExecutable } from './catalog';
import { createAdapter } from './registry';
import { buildAdapterDetectCommand, buildAdapterVersionCommand, detectedExecutables } from './probes';

it('uses the same catalog for factories, default commands, display names and probes', () => {
  for (const { id, executable, displayName } of listAdapters()) {
    expect(createAdapter(id)).toMatchObject({ id, displayName });
    expect(resolveExecutable(id, '  ')).toBe(executable);
    expect(resolveExecutable(id, '/custom path/agent')).toBe('/custom path/agent');
    expect(buildAdapterDetectCommand([id], 'win32')).toBe('where ' + executable);
    expect(buildAdapterVersionCommand(id, '', 'linux')).toContain(executable);
  }
  expect(ADAPTERS.qoder.executable).toBe('qodercli');
  expect(ADAPTERS['qoder-cn'].executable).toBe('qoderclicn');
  expect(isAdapterId('constructor')).toBe(false);
  expect(() => createAdapter('__proto__')).toThrow(/not found/);
});

it('scans the interactive PATH once for a group and ignores banners or unrelated paths', () => {
  const command = buildAdapterDetectCommand(['qoder', 'qoder-cn', 'pi'], 'darwin');
  expect(command).toContain('dscl . -read');
  expect(command).toContain('-ilc "which qodercli qoderclicn pi"');
  expect(buildAdapterDetectCommand(['claude'], 'linux')).toContain('getent passwd');
  expect(detectedExecutables(['qoder', 'pi'], [
    'Using java version 8', '/bin/qoderclicn', 'alias pi=bad', '/my tools/qodercli', '/bin/qodercli',
  ].join('\n'), 'darwin')).toEqual({ qoder: '/my tools/qodercli' });
});

it('keeps the first matching Windows executable per adapter', () => {
  expect(detectedExecutables(['codex', 'qoder-cn'], 'C:\\bin\\Codex.cmd\r\nD:\\codex.exe\r\nC:\\qoderclicn.exe', 'win32'))
    .toEqual({ codex: 'C:\\bin\\Codex.cmd', 'qoder-cn': 'C:\\qoderclicn.exe' });
});

it('quotes custom paths, respects Pi launchers and preserves a failing Gemini exit code', () => {
  expect(buildAdapterVersionCommand('pi', '/nvm/bin/pi', 'linux')).toBe(`PATH='/nvm/bin':"$PATH" exec '/nvm/bin/pi' '--version'`);
  expect(buildAdapterVersionCommand('claude', '/a b/cli', 'linux')).toBe("exec '/a b/cli' '--version'");
  expect(buildAdapterVersionCommand('gemini', 'gemini', 'darwin')).not.toContain('| tail');
  expect(buildAdapterVersionCommand('gemini', 'gemini', 'darwin')).toContain('-ilc');
  expect(buildAdapterVersionCommand('qoder-cn', '', 'win32')).toBe('"qoderclicn" --version');
  expect(() => buildAdapterVersionCommand('pi', 'bad"path', 'win32')).toThrow();
});
