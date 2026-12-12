import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight, Trash2 } from 'lucide-react';
import { DEFAULT_FILE_TEMPLATES, usePrefsStore } from '@/store/prefsStore';
import { useToastStore } from '@/store/toastStore';

/**
 * File-template editor.
 *
 * A template is pre-filled content for newly created files, keyed by
 * extension. The tab is a single full-width list; picking a row expands its
 * editor in place, so the page never shows an empty half-window and the row
 * that is being edited stays visible next to its content.
 *
 * Edits save as you type — the rest of the settings page has no save button
 * either, and a draft that only lives in component state is lost the moment
 * the user opens another template.
 *
 * Three product facts the UI states rather than hides: templates are global,
 * they override extension-contributed / built-in defaults, and deleting a
 * built-in is a decision that survives a restart.
 */

const EXT_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
const PLACEHOLDERS = ['{{title}}', '{{filename}}', '{{date}}', '{{ext}}'] as const;

function normalizeExt(raw: string): string {
  return raw.trim().replace(/^\./, '').toLowerCase();
}

function firstLine(value: string): string {
  const line = value.split('\n').find((l) => l.trim().length > 0);
  return line ? line.trim() : '';
}

function lineCount(value: string): number {
  return value.length === 0 ? 0 : value.split('\n').length;
}

export function FileTemplatesSettings() {
  const { t } = useTranslation();
  const fileTemplates = usePrefsStore((s) => s.fileTemplates);
  const setFileTemplates = usePrefsStore((s) => s.setFileTemplates);
  const removeFileTemplate = usePrefsStore((s) => s.removeFileTemplate);
  const restoreFileTemplate = usePrefsStore((s) => s.restoreFileTemplate);

  const [selected, setSelected] = useState<string | null>(null);
  const [newExt, setNewExt] = useState('');
  const [addError, setAddError] = useState<'invalid' | 'exists' | null>(null);
  const editorRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const rowRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const builtins = useMemo(
    () => Object.keys(fileTemplates).filter((ext) => Object.hasOwn(DEFAULT_FILE_TEMPLATES, ext)).sort(),
    [fileTemplates],
  );
  const customs = useMemo(
    () => Object.keys(fileTemplates).filter((ext) => !Object.hasOwn(DEFAULT_FILE_TEMPLATES, ext)).sort(),
    [fileTemplates],
  );

  // Focus lands when the row has finished opening, so the caret ring doesn't
  // flash at full size while the panel is still growing; preventScroll keeps
  // the container from scrolling against the height animation.
  useEffect(() => {
    if (!selected) return;
    const id = window.setTimeout(() => {
      editorRefs.current[selected]?.focus({ preventScroll: true });
    }, 200);
    return () => window.clearTimeout(id);
  }, [selected]);

  const select = useCallback((ext: string) => {
    // Second click closes the row; the content is already saved, so this is
    // pure disclosure, never a data risk.
    setSelected((current) => (current === ext ? null : ext));
  }, []);

  const updateContent = useCallback((ext: string, content: string) => {
    setFileTemplates({ ...usePrefsStore.getState().fileTemplates, [ext]: content });
  }, [setFileTemplates]);

  const insertPlaceholder = useCallback((token: string) => {
    if (selected === null) return;
    const el = editorRefs.current[selected];
    const current = fileTemplates[selected] ?? '';
    const start = el?.selectionStart ?? current.length;
    const end = el?.selectionEnd ?? start;
    const next = current.slice(0, start) + token + current.slice(end);
    updateContent(selected, next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  }, [selected, fileTemplates, updateContent]);

  const addTemplate = useCallback(() => {
    const ext = normalizeExt(newExt);
    if (!ext || !EXT_PATTERN.test(ext)) {
      setAddError('invalid');
      return;
    }
    if (Object.hasOwn(fileTemplates, ext)) {
      setAddError('exists');
      select(ext);
      return;
    }
    setFileTemplates({ ...fileTemplates, [ext]: '' });
    setNewExt('');
    setAddError(null);
    select(ext);
  }, [newExt, fileTemplates, setFileTemplates, select]);

  const removeTemplate = useCallback((ext: string) => {
    const removedContent = fileTemplates[ext] ?? '';
    removeFileTemplate(ext);
    if (selected === ext) setSelected(null);
    useToastStore.getState().push(
      t('settings:templates.deleted', { ext }),
      {
        label: t('settings:templates.undo'),
        run: () => {
          restoreFileTemplate(ext, removedContent);
          setSelected(ext);
        },
      },
      8000,
    );
  }, [fileTemplates, selected, removeFileTemplate, restoreFileTemplate, t]);

  const linesLabel = (count: number) => (
    count === 1 ? t('settings:templates.lineCountOne') : t('settings:templates.lineCount', { count })
  );

  const empty = builtins.length === 0 && customs.length === 0;

  const renderRow = (ext: string) => {
    const value = fileTemplates[ext] ?? '';
    const active = selected === ext;
    const preview = firstLine(value);
    const lines = lineCount(value);

    return (
      <li key={ext} className="border-b border-brd">
        <div className={`flex items-center ${active ? 'bg-accdim' : ''}`}>
          <button
            ref={(el) => { rowRefs.current[ext] = el; }}
            type="button"
            aria-expanded={active}
            aria-controls={`template-panel-${ext}`}
            onClick={() => select(ext)}
            className="tpl-row flex min-w-0 flex-1 items-center gap-2 py-2 pl-2 pr-1 text-left"
          >
            <ChevronRight
              size={12}
              aria-hidden="true"
              className={`shrink-0 text-t3 transition-transform duration-[180ms] ease-[cubic-bezier(.22,1,.36,1)] ${active ? 'rotate-90' : ''}`}
            />
            <span className={`shrink-0 font-mono text-[length:var(--fs-row)] font-semibold ${active ? 'text-t1' : 'text-acc'}`}>
              .{ext}
            </span>
            <span
              className={`min-w-0 flex-1 truncate font-mono text-[length:var(--fs-meta)] ${active ? 'text-t2' : 'text-t3'}`}
              title={preview || undefined}
            >
              {preview || t('settings:templates.emptyValue')}
            </span>
            {lines > 0 && (
              <span className={`shrink-0 font-mono text-[length:var(--fs-meta)] ${active ? 'text-t2' : 'text-t3'}`}>
                {linesLabel(lines)}
              </span>
            )}
          </button>
          <button
            type="button"
            aria-label={t('settings:templates.deleteLabel', { ext })}
            onClick={() => removeTemplate(ext)}
            className="mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded text-t3 transition-colors hover:bg-hov hover:text-[var(--red)]"
          >
            <Trash2 size={13} aria-hidden="true" />
          </button>
        </div>

        <div
          id={`template-panel-${ext}`}
          data-open={active ? 'true' : undefined}
          role="group"
          aria-label={t('settings:templates.editTitle')}
          className="tpl-panel"
        >
          <div className="tpl-panel-inner">
            <div className="pb-3 pl-[26px] pr-2 pt-3">
            <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
              <span className="text-[length:var(--fs-meta)] text-t3">{t('settings:templates.placeholders')}</span>
              {PLACEHOLDERS.map((token) => (
                <button
                  key={token}
                  type="button"
                  onClick={() => insertPlaceholder(token)}
                  className="rounded border border-brd2 bg-panel px-1.5 py-0.5 font-mono text-[length:var(--fs-meta)] text-t2 transition-colors hover:border-acc hover:text-acc"
                >{token}</button>
              ))}
            </div>

            <textarea
              ref={(el) => { editorRefs.current[ext] = el; }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setSelected(null);
                  rowRefs.current[ext]?.focus();
                }
              }}
              aria-label={t('settings:templates.editorLabel', { ext })}
              value={value}
              onChange={(e) => updateContent(ext, e.target.value)}
              rows={6}
              spellCheck={false}
              className="block w-full resize-y rounded-md border border-[var(--inp-brd)] bg-inp px-2.5 py-2 font-mono text-[length:var(--fs-desc)] leading-relaxed text-t1 outline-none"
            />

            <div className="mt-1.5 flex items-center gap-3">
              <span className="text-[length:var(--fs-meta)] text-t3">{linesLabel(lines)}</span>
              <span className="text-[length:var(--fs-meta)] text-t3">{t('settings:templates.autosaved')}</span>
              {Object.hasOwn(DEFAULT_FILE_TEMPLATES, ext) && (
                <button
                  type="button"
                  onClick={() => restoreFileTemplate(ext)}
                  className="ml-auto text-[length:var(--fs-meta)] text-t3 underline-offset-2 hover:text-t1 hover:underline"
                >{t('settings:templates.restoreDefault')}</button>
              )}
            </div>
            </div>
          </div>
        </div>
      </li>
    );
  };

  return (
    <div className="mx-auto mb-8 w-full max-w-[880px]">
      <div className="border-b border-brd2 pb-3">
        <h1 className="m-0 text-[length:var(--fs-title)] font-bold tracking-[-0.01em] text-t1">
          {t('settings:templates.title')}
        </h1>
        <p className="m-0 mt-1 text-[length:var(--fs-desc)] leading-relaxed text-t3">
          {t('settings:templates.description')}
        </p>
      </div>
      <p className="m-0 mb-4 mt-2 text-[length:var(--fs-meta)] leading-relaxed text-t3">
        {t('settings:templates.scopeNote')}
      </p>

      {empty ? (
        <p className="m-0 text-[length:var(--fs-desc)] leading-relaxed text-t3">{t('settings:templates.emptyState')}</p>
      ) : (
        <div aria-label={t('settings:templates.listLabel')} role="group">
          {builtins.length > 0 && (
            <h2 className="m-0 mb-1 mt-3 text-[length:var(--fs-meta)] font-semibold uppercase tracking-[.12em] text-t3">
              {t('settings:templates.builtinGroup')}
            </h2>
          )}
          <ul className="m-0 list-none p-0">{builtins.map(renderRow)}</ul>

          {customs.length > 0 && (
            <h2 className="m-0 mb-1 mt-4 text-[length:var(--fs-meta)] font-semibold uppercase tracking-[.12em] text-t3">
              {t('settings:templates.customGroup')}
            </h2>
          )}
          <ul className="m-0 list-none p-0">{customs.map(renderRow)}</ul>
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-1.5">
        <input
          value={newExt}
          aria-label={t('settings:templates.extPlaceholder')}
          aria-invalid={addError !== null}
          onChange={(e) => { setNewExt(e.target.value); setAddError(null); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTemplate(); } }}
          placeholder={t('settings:templates.extPlaceholder')}
          autoCapitalize="off"
          spellCheck={false}
          className="h-[28px] w-[150px] rounded-md border border-[var(--inp-brd)] bg-inp px-2 font-mono text-[length:var(--fs-desc)] text-t1 outline-none"
        />
        <button
          type="button"
          className="btn btn-p btn-sm"
          disabled={newExt.trim().length === 0}
          onClick={addTemplate}
        >{t('settings:templates.add')}</button>
      </div>
      <p role="status" className="m-0 mt-1.5 min-h-[1em] text-[length:var(--fs-meta)] text-[var(--red)]">
        {addError === 'invalid' && t('settings:templates.extInvalid')}
        {addError === 'exists' && t('settings:templates.extExists')}
      </p>
    </div>
  );
}
