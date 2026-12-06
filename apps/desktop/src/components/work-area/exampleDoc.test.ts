import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import mermaid from 'mermaid';
import { openExampleDoc, resolveDemoTemplate } from './exampleDoc';
import demoZh from '@/assets/examples/demo.zh.md?raw';
import demoEn from '@/assets/examples/demo.en.md?raw';
import demoJa from '@/assets/examples/demo.ja.md?raw';
import demoEs from '@/assets/examples/demo.es.md?raw';
import demoDe from '@/assets/examples/demo.de.md?raw';
import demoFr from '@/assets/examples/demo.fr.md?raw';
import i18n from '@/i18n';

// The unified external open route is mocked — the assertion target is the
// (paths, opts) call, not the editor-store machinery behind it.
const openExternalPathsMock = vi.fn(async () => 1);
vi.mock('@/services/editorIoService', () => ({
  openExternalPaths: (...args: unknown[]) => openExternalPathsMock(...(args as [string[]])),
}));

// Toast sink: assert the failure surface without the real store.
const toastPushMock = vi.fn();
vi.mock('@/store/toastStore', () => ({
  useToastStore: { getState: () => ({ push: (m: string) => toastPushMock(m) }) },
}));

// `@tauri-apps/plugin-fs` + `@tauri-apps/api/path` resolve to the workspace
// test mocks (vitest.workspace.ts aliases): in-memory FS + homeDir() →
// '/mock/home', join() → path joining. The demo path is therefore stable:
const { __internals } = await import('@tauri-apps/plugin-fs');
const { writeTextFile, mkdir, readTextFile } = await import('@tauri-apps/plugin-fs');
const DEMO_PATH = '/mock/home/.folyn/examples/folyn-demo.md';
const DEMO_DIR = '/mock/home/.folyn/examples';

beforeEach(async () => {
  __internals.reset();
  vi.clearAllMocks();
  // setup.desktop.ts defaults the locale to zh; tests that switch it reset
  // here so ordering never matters.
  await i18n.changeLanguage('zh');
});

afterEach(async () => {
  await i18n.changeLanguage('zh');
});

describe('demo templates — structure & mermaid validity', () => {
  // All six templates are a 1:1 translation set (same heading order, 4
  // mermaid blocks, 6-line 2-col table, 3 todo items, path literals).
  // The research brief's release checklist (demo-doc-content.md §校验要点)
  // — locked here so a later edit can't drift the set apart.
  const templates: Record<string, string> = {
    zh: demoZh,
    en: demoEn,
    ja: demoJa,
    es: demoEs,
    de: demoDe,
    fr: demoFr,
  };

  it('each doc reopen hint references the live i18n button label (all 6 locales have the key)', async () => {
    for (const lng of ['zh', 'en', 'ja', 'es', 'de', 'fr']) {
      await i18n.changeLanguage(lng);
      const label = i18n.t('shell:workArea.empty.tryExample');
      // A missing key would return the raw key path and fail this.
      expect(label).not.toBe('shell:workArea.empty.tryExample');
      expect(templates[lng]).toContain(label);
    }
    await i18n.changeLanguage('zh');
  });

  for (const [lng, text] of Object.entries(templates)) {
    it(`${lng}: 4 mermaid blocks in the canonical order, all parse`, async () => {
      const blocks = [...text.matchAll(/```mermaid\n(.*?)```/gs)].map((m) => m[1]);
      expect(blocks.map((b) => b.trim().split('\n')[0].trim())).toEqual([
        'flowchart LR',
        'sequenceDiagram',
        'gantt',
        'stateDiagram-v2',
      ]);
      for (const block of blocks) {
        await expect(mermaid.parse(block)).resolves.toBeTruthy();
      }
    });

    it(`${lng}: gantt dates / markers unchanged by translation`, () => {
      const gantt = [...text.matchAll(/```mermaid\n(.*?)```/gs)].map((m) => m[1])[2];
      expect(gantt).toContain('dateFormat YYYY-MM-DD');
      for (const needle of [
        '2026-01-06',
        '2026-02-02',
        '2026-04-01',
        ':done, a1',
        ':done, a2',
        ':active, b1',
        ':b2, after b1, 15d',
        ':c1, 2026-04-01, 10d',
      ]) {
        expect(gantt).toContain(needle);
      }
    });

    it(`${lng}: 2-col 6-line table, 3 todo items, untranslated path & tech names`, () => {
      const lines = text.split('\n');
      const table = lines.filter((l) => l.startsWith('|'));
      expect(table).toHaveLength(6); // header + separator + 4 rows
      expect(table.every((l) => l.split('|').length === 4)).toBe(true); // 2 columns → 3 pipes
      const todos = [...text.matchAll(/^- \[( |x)\] /gm)].map((m) => m[1]);
      expect(todos).toEqual(['x', ' ', ' ']);
      expect(text).toContain('~/.folyn/examples/folyn-demo.md');
      expect(text).toContain('PostgreSQL');
      expect(text).toContain('Elasticsearch');
      expect(lines[0].startsWith('# ')).toBe(true);
      expect(lines[2].startsWith('> ')).toBe(true);
    });
  }
});

describe('resolveDemoTemplate — language selection & zh fallback', () => {
  it('matches the primary subtag (en-US → en)', () => {
    expect(resolveDemoTemplate('en-US')).toBe(demoEn);
    expect(resolveDemoTemplate('en')).toBe(demoEn);
  });

  it('matches every supported locale exactly', () => {
    expect(resolveDemoTemplate('zh')).toBe(demoZh);
    expect(resolveDemoTemplate('ja')).toBe(demoJa);
    expect(resolveDemoTemplate('es')).toBe(demoEs);
    expect(resolveDemoTemplate('de')).toBe(demoDe);
    expect(resolveDemoTemplate('fr')).toBe(demoFr);
    // Case-sensitive match: 'EN' is not a supported tag and falls back.
    expect(resolveDemoTemplate('EN')).toBe(demoZh);
  });

  it('falls back to zh for unsupported / empty language tags', () => {
    expect(resolveDemoTemplate('pt-BR')).toBe(demoZh);
    expect(resolveDemoTemplate('ko')).toBe(demoZh);
    expect(resolveDemoTemplate('')).toBe(demoZh);
  });
});

describe('openExampleDoc — write-if-missing + live editing open', () => {
  it('creates the demo file with the current language template and opens it for live editing', async () => {
    await openExampleDoc();

    expect(mkdir).toHaveBeenCalledWith(DEMO_DIR, { recursive: true });
    expect(writeTextFile).toHaveBeenCalledWith(DEMO_PATH, demoZh);
    expect(openExternalPathsMock).toHaveBeenCalledWith([DEMO_PATH], { viewMode: 'live' });
  });

  it('follows the UI language (ja UI writes the ja template)', async () => {
    await i18n.changeLanguage('ja');
    await openExampleDoc();

    expect(writeTextFile).toHaveBeenCalledWith(DEMO_PATH, demoJa);
  });

  it('does NOT rewrite when the file already exists (user edits survive)', async () => {
    // Pre-existing user-edited file on disk.
    await writeTextFile(DEMO_PATH, '# my own edits');
    vi.mocked(writeTextFile).mockClear();

    await openExampleDoc();

    expect(writeTextFile).not.toHaveBeenCalled();
    expect(mkdir).not.toHaveBeenCalled();
    // Still opens the existing file.
    expect(openExternalPathsMock).toHaveBeenCalledWith([DEMO_PATH], { viewMode: 'live' });
    expect(await readTextFile(DEMO_PATH)).toBe('# my own edits');
  });

  it('second call after a first generation does not write again', async () => {
    await openExampleDoc();
    vi.mocked(writeTextFile).mockClear();
    vi.mocked(mkdir).mockClear();
    vi.mocked(openExternalPathsMock).mockClear();

    await openExampleDoc();

    expect(writeTextFile).not.toHaveBeenCalled();
    expect(openExternalPathsMock).toHaveBeenCalledTimes(1);
  });
});

describe('openExampleDoc — failure surfaces as a toast, never silent', () => {
  it('toasts exampleCreateFailed when writing fails', async () => {
    vi.mocked(writeTextFile).mockRejectedValueOnce(new Error('disk full'));

    await openExampleDoc();

    expect(toastPushMock).toHaveBeenCalledWith(
      i18n.t('shell:workArea.empty.exampleCreateFailed'),
    );
    expect(openExternalPathsMock).not.toHaveBeenCalled();
  });

  it('toasts exampleCreateFailed when the open route fails', async () => {
    openExternalPathsMock.mockRejectedValueOnce(new Error('open failed'));

    await openExampleDoc();

    expect(toastPushMock).toHaveBeenCalledWith(
      i18n.t('shell:workArea.empty.exampleCreateFailed'),
    );
  });
});
