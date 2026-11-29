import { describe, expect, it } from 'vitest';
import { LanguageDescription, LanguageSupport } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { nginxConfLanguage } from './nginxConfLanguage';

describe('nginxConfLanguage', () => {
  it('reuses the official Nginx mode for all .conf extensions', () => {
    const desc = nginxConfLanguage();
    expect(desc).not.toBeNull();
    expect(desc!.name).toBe('conf');
    expect(desc!.extensions).toContain('conf');
    // Same load target as the official Nginx entry.
    const nginx = languages.find((l) => l.name === 'Nginx');
    expect(nginx).toBeDefined();
  });

  it('matches arbitrary *.conf filenames (not just nginx.conf)', () => {
    const desc = nginxConfLanguage()!;
    expect(LanguageDescription.matchFilename([desc], 'geekseek-app-opd-workbench.conf')).toBe(desc);
    expect(LanguageDescription.matchFilename([desc], 'nginx.conf')).toBe(desc);
    expect(LanguageDescription.matchFilename([desc], 'my.cnf')).toBeNull();
    expect(LanguageDescription.matchFilename([desc], 'readme.md')).toBeNull();
  });

  it('resolves after the official list: nginx.conf by regex, other .conf by extension', () => {
    const desc = nginxConfLanguage()!;
    const list = [desc, ...languages];
    // matchFilename checks filename regexes first, extensions second:
    // nginx.conf keeps resolving to the official Nginx desc (same mode).
    expect(LanguageDescription.matchFilename(list, 'nginx.conf')?.name).toBe('Nginx');
    // conf.d/xxx.conf has no filename-regex owner — falls through to ours.
    expect(LanguageDescription.matchFilename(list, 'conf.d/geekseek-app-opd-workbench.conf')).toBe(desc);
  });

  it('loads a LanguageSupport (the nginx legacy mode)', async () => {
    const desc = nginxConfLanguage()!;
    const support = await desc.load();
    expect(support).toBeInstanceOf(LanguageSupport);
    // Loading twice is stable.
    expect(await desc.load()).toBeInstanceOf(LanguageSupport);
  });
});
