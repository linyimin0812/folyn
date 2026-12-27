import { mkdir, writeTextFile, exists } from '@tauri-apps/plugin-fs';
import { homeDir, join } from '@tauri-apps/api/path';
import i18n, { SUPPORTED_LOCALES, type Locale } from '@/i18n';
import { useToastStore } from '@/store/toastStore';
import { openExternalPaths } from '@/services/editorIoService';
import { preferredMarkdownWriteMode } from '@/components/file-types/markdown/openMode';
import demoZh from '@/assets/examples/demo.zh.md?raw';
import demoEn from '@/assets/examples/demo.en.md?raw';
import demoJa from '@/assets/examples/demo.ja.md?raw';
import demoEs from '@/assets/examples/demo.es.md?raw';
import demoDe from '@/assets/examples/demo.de.md?raw';
import demoFr from '@/assets/examples/demo.fr.md?raw';

// PRD 11-28-editor-empty-open-and-demo — the "试用示例" flow backing the
// Files-panel empty state. The demo doc is a USER file in the app-data dir
// (`~/.folyn/examples/folyn-demo.md`, same `~/.folyn/` root convention as
// storageClient), not a vault file: no vault needed, autosave works, the
// tab survives restarts. The filename is fixed ASCII so switching the UI
// language never accumulates a second copy.

const TEMPLATES: Record<Locale, string> = {
  zh: demoZh,
  en: demoEn,
  ja: demoJa,
  es: demoEs,
  de: demoDe,
  fr: demoFr,
};

/** Resolve the demo template for a language tag: takes the primary subtag
 *  (`'en-US'` → `'en'`) and matches it against SUPPORTED_LOCALES; anything
 *  unmatched (including the empty string) falls back to zh — the fallback
 *  language of the app. */
export function resolveDemoTemplate(language: string): string {
  const prefix = language.split('-')[0];
  return (SUPPORTED_LOCALES as readonly string[]).includes(prefix)
    ? TEMPLATES[prefix as Locale]
    : TEMPLATES.zh;
}

/** Generate (write-if-missing) `~/.folyn/examples/folyn-demo.md` with the
 *  current UI language's template, then open it via the unified external
 *  open route with the Markdown editor visible.
 *
 *  An existing file is NEVER overwritten: once generated the demo is the
 *  user's document (their edits, their first-generation language). Deleting
 *  it and clicking again regenerates it fresh.
 *
 *  Any failure (dir creation, write, open) surfaces as a toast — never a
 *  silent no-op. */
export async function openExampleDoc(): Promise<void> {
  try {
    const home = await homeDir();
    const dir = await join(home, '.folyn', 'examples');
    const path = await join(dir, 'folyn-demo.md');
    if (!(await exists(path))) {
      await mkdir(dir, { recursive: true });
      await writeTextFile(path, resolveDemoTemplate(i18n.language));
    }
    await openExternalPaths([path], { viewMode: preferredMarkdownWriteMode() });
  } catch (err) {
    console.error('[exampleDoc] failed to create/open the demo document:', err);
    useToastStore.getState().push(i18n.t('shell:workArea.empty.exampleCreateFailed'));
  }
}
