import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';

/**
 * `.conf` has no owner in @codemirror/language-data: the Nginx entry matches
 * only by the filename regex /nginx.*\.conf$/i, so nginx.conf gets syntax
 * highlighting while every other *.conf (conf.d/xxx.conf) opens as plain
 * text. This description reuses the official Nginx mode for ALL .conf
 * files — they are nginx configs in practice (or close enough that nginx
 * highlighting beats none).
 *
 * matchFilename order note: CodeMirror checks every desc's filename regex
 * first, extensions second, so nginx.conf still resolves to the official
 * Nginx desc (same mode) and arbitrary *.conf falls through to this one.
 */
export function nginxConfLanguage(): LanguageDescription | null {
  const nginx = languages.find((l) => l.name === 'Nginx');
  if (!nginx) return null;
  return LanguageDescription.of({
    name: 'conf',
    extensions: ['conf'],
    load: () => nginx.load(),
  });
}
