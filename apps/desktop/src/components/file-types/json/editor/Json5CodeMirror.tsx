/**
 * Json5CodeMirror — slim CodeMirror 6 editor for the JSON viewer's left
 * pane (PR7). Replaces the PR3 `<textarea>` placeholder.
 *
 * Setup is a trimmed version of `EditorView.tsx` (no markdown / slash /
 * code-block / diff extensions). Adds:
 *   - `@codemirror/lang-json` for syntax highlighting (JSON5's unquoted
 *     keys / comments render as plain identifiers / no-ops, but the
 *     highlighter still colors the JSON structure; accepted trade-off
 *     per PRD R8).
 *   - JSON5-aware linter (lazy-loads `json5` for validation).
 *   - Custom `CompletionSource` walking the parsed AST.
 *
 * No line-number / fold / lint gutters and no minimap — the editor is
 * gutter-free by design.
 *
 * Controlled: the parent owns `value` and is notified via `onChange`.
 * External `value` changes (e.g. file switch) re-dispatch the doc into
 * the existing view (no remount) unless `key` changes (handled by parent).
 *
 * Theme: the CM theme compartment follows the app's resolved theme
 * (useResolvedTheme — manual light/dark switches and, in system mode, OS
 * preference changes) and reconfigures in place on change. Syntax and
 * indent-marker colors follow [data-theme] CSS vars, so they track the
 * same source.
 */
import { useEffect, useRef, useState } from 'react';
import { useResolvedTheme } from '@/hooks/useTheme';
import { EditorState, Compartment } from '@codemirror/state';
import {
  EditorView,
  keymap,
  highlightActiveLine,
  drawSelection,
  dropCursor,
  rectangularSelection,
  crosshairCursor,
} from '@codemirror/view';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from '@codemirror/commands';
import { json as jsonLanguage } from '@codemirror/lang-json';
import {
  bracketMatching,
  indentOnInput,
  indentUnit,
} from '@codemirror/language';
import { folynHighlighting } from '@/editor/highlightStyle';
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { lintKeymap, linter } from '@codemirror/lint';
import { EditorSearchBar } from '@/components/editor/EditorSearchBar';
import { useSearchPanelState, buildSearchExtensions } from '@/components/editor/searchPanelState';
import { json5LintSource } from './extensions/json5Linter';
import { jsonAutocomplete } from './extensions/jsonAutocomplete';
import { errorInlineWidgetExtension } from './extensions/errorInlineWidget';
import { jsonIndentMarkers } from './extensions/indentMarkers';

export interface Json5CodeMirrorProps {
  value: string;
  onChange: (v: string) => void;
  onSave?: () => void;
}

// Module scope so both the mount effect and the resolved-theme effect can
// reconfigure the theme compartment with the same extension instances
// (same pattern as DiffPane's lightTheme/darkTheme).
const baseTheme = EditorView.theme({
  '&': {
    fontSize: '13px',
    height: '100%',
    backgroundColor: 'var(--panel, #fff)',
    color: 'var(--t1, #111)',
  },
  '.cm-scroller': {
    fontFamily:
      'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace',
  },
  '.cm-activeLine': { backgroundColor: 'transparent' },
  '.cm-foldPlaceholder': { color: 'var(--t3, #999)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-lint-marker-error': { color: '#ef4444' },
  '.json-err-line': {
    backgroundColor: 'rgba(254, 226, 226, 0.5)',
  },
});

const darkTheme = EditorView.theme(
  {
    '&': { backgroundColor: '#1a1a1a', color: '#ddd' },
    '.json-err-line': {
      backgroundColor: 'rgba(127, 29, 29, 0.3)',
    },
  },
  { dark: true },
);

export function Json5CodeMirror({
  value,
  onChange,
  onSave,
}: Json5CodeMirrorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const [view, setView] = useState<EditorView | null>(null);
  const sp = useSearchPanelState();
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const themeCompartmentRef = useRef(new Compartment());
  const resolvedTheme = useResolvedTheme();
  const isDark = resolvedTheme === 'dark';

  // Keep latest callbacks without re-creating the editor.
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);
  useEffect(() => {
    onSaveRef.current = onSave;
  }, [onSave]);

  // Mount-once: build the editor + extensions. `isDark` is the first
  // render's resolved theme (captured by this closure); later changes go
  // through the resolved-theme effect below.
  useEffect(() => {
    if (!hostRef.current) return;
    const themeCompartment = themeCompartmentRef.current;
    const langCompartment = new Compartment();

    const updateListener = EditorView.updateListener.of((update) => {
      if (update.docChanged || update.selectionSet) {
        sp.setViewTick((t) => (t + 1) % 1_000_000);
      }
      if (update.docChanged) {
        onChangeRef.current?.(update.state.doc.toString());
      }
    });

    const saveKeymap = keymap.of([
      {
        key: 'Mod-s',
        run: () => {
          onSaveRef.current?.();
          return true;
        },
      },
    ]);

    const state = EditorState.create({
      doc: value,
      extensions: [
        drawSelection(),
        history(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        EditorState.tabSize.of(2),
        indentUnit.of('  '),
        indentOnInput(),
        folynHighlighting(),
        bracketMatching(),
        closeBrackets(),
        autocompletion({ override: [jsonAutocomplete] }),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        jsonIndentMarkers,
        ...buildSearchExtensions(sp.toggleRef, sp.toggleReplaceRef),
        keymap.of([
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...completionKeymap,
          ...lintKeymap,
          indentWithTab,
        ]),
        saveKeymap,
        EditorView.lineWrapping,
        updateListener,
        themeCompartment.of(isDark ? darkTheme : baseTheme),
        langCompartment.of([
          jsonLanguage(),
          linter(json5LintSource, { delay: 300 }),
          errorInlineWidgetExtension,
        ]),
      ],
    });

    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    setView(view);

    return () => {
      view.destroy();
      viewRef.current = null;
      setView(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reconfigure the theme compartment when the resolved app theme changes
  // (manual light/dark switch, or OS preference change while in system
  // mode — useResolvedTheme covers both).
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompartmentRef.current.reconfigure(
        isDark ? darkTheme : baseTheme,
      ),
    });
  }, [isDark]);

  // External value sync: when parent's `value` differs from the editor's
  // current doc, dispatch a replace. Skipped on user edits (the editor's
  // doc is already up to date via the updateListener).
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value]);

  return (
    <div
      ref={hostRef}
      className="json5-cm-host min-h-0 flex-1 overflow-hidden bg-panel text-t1 relative"
    >
      <EditorSearchBar
        view={view}
        visible={sp.visible}
        replaceOpen={sp.replaceOpen}
        viewTick={sp.viewTick}
        onClose={() => sp.setVisible(false)}
        onToggleReplace={() => sp.setReplaceOpen((v) => !v)}
      />
    </div>
  );
}
