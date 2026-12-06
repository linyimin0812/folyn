/**
 * JsonFileViewerPreview — main preview component for the JSON file viewer.
 *
 * Layout:
 *   ┌─────────────────── PreviewToolbar ────────────────────┐
 *   │ Input | Query | Convert | Diff | format ▾ | expand… │ toggles │
 *   ├──────────────────────────────┬─────────────────────────┤
 *   │                              │  Tab-dependent content:  │
 *   │  <Json5CodeMirror> (PR7)     │  - Input → JsonTree      │
 *   │                              │  - Query → QueryBar+Tree │
 *   │                              │  - Convert → ConvertPanel│
 *   │                              │  - Diff → DiffPane       │
 *   └──────────────────────────────┴─────────────────────────┘
 *
 * Owns state per PR3 spec: parsedValue, activeTab, parseError, search.
 * Local-only — no Zustand store (per PRD technical notes).
 *
 * Pipeline:
 *   content prop → inputContent state (editor value)
 *      → debounced 300ms → parseInput(text, 'auto')
 *      → parsedValue
 *      → parseError on failure (last valid parsedValue retained)
 *
 * Clipboard: clicking a key path / value in the tree calls `handleCopy`,
 * which dynamically imports `@tauri-apps/plugin-clipboard-manager`'s
 * `writeText` and shows a transient toast.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import type { PreviewProps } from '../types';
import { parseInput } from './lib/parseInput';
import { runQuery, type QueryLang } from './lib/query';
import { JsonTree } from './components/JsonTree';
import { PreviewToolbar, type PreviewTab } from './components/PreviewToolbar';
import { QueryBar } from './components/QueryBar';
import { ConvertPanel } from './components/ConvertPanel';
import { DiffPane } from './components/DiffPane';
import { Json5CodeMirror } from './editor/Json5CodeMirror';

const PARSE_DEBOUNCE_MS = 300;
const TOAST_DURATION_MS = 1500;
const QUERY_DEBOUNCE_MS = 200;
const MIN_EDITOR_PERCENT = 20;
const MAX_EDITOR_PERCENT = 80;
const SPLIT_KEY_STEP = 5;

function clampEditorPercent(percent: number): number {
  return Math.max(MIN_EDITOR_PERCENT, Math.min(MAX_EDITOR_PERCENT, percent));
}

export function JsonFileViewerPreview({ content, filePath, onChange }: PreviewProps) {
  const [inputContent, setInputContent] = useState(content ?? '');
  const [parsedValue, setParsedValue] = useState<unknown>(null);
  const [parsedValueVersion, setParsedValueVersion] = useState(0);
  const [activeTab, setActiveTab] = useState<PreviewTab>('input');
  const [parseError, setParseError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [expandAllKey, setExpandAllKey] = useState(0);
  const [collapseAllKey, setCollapseAllKey] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [hasParsed, setHasParsed] = useState(false);

  // Query tab state (PR4)
  const [queryLang] = useState<QueryLang>('jq');
  const [queryResult, setQueryResult] = useState<unknown>(null);
  const [queryResultVersion, setQueryResultVersion] = useState(0);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [queryLoading, setQueryLoading] = useState(false);
  const queryAbortRef = useRef<AbortController | null>(null);

  const [editorPercent, setEditorPercent] = useState(50);
  const splitContainerRef = useRef<HTMLDivElement>(null);

  const toastTimer = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current !== null) {
      window.clearTimeout(toastTimer.current);
    }
    toastTimer.current = window.setTimeout(() => setToast(null), TOAST_DURATION_MS);
  }, []);

  // parse: runs parseInput in auto-detect mode (async due to dynamic-import
  // of heavy parsers), updates parsedValue / parseError. Auto-detect covers
  // JSON5 / escaped / base64 / YAML / XML / CSV / partial-JSON — pasted
  // content is converted automatically.
  const parse = useCallback(
    async (text: string) => {
      if (text.length === 0) {
        setParsedValue(null);
        setParseError(null);
        setHasParsed(true);
        return;
      }
      try {
        const value = await parseInput(text, 'auto');
        setParsedValue(value);
        setParsedValueVersion((v) => v + 1);
        setParseError(null);
        setHasParsed(true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setParseError(msg);
        setHasParsed(true);
      }
    },
    [],
  );

  // Initial parse on mount using the file's `content` prop in auto mode.
  useEffect(() => {
    setInputContent(content ?? '');
    void parse(content ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // External content change → reset input + re-parse.
  useEffect(() => {
    setInputContent(content ?? '');
    void parse(content ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content]);

  // Debounced re-parse on input change.
  useEffect(() => {
    const handle = window.setTimeout(() => {
      void parse(inputContent);
    }, PARSE_DEBOUNCE_MS);
    return () => window.clearTimeout(handle);
  }, [inputContent, parse]);

  // Cleanup toast timer + in-flight query on unmount.
  useEffect(() => {
    return () => {
      if (toastTimer.current !== null) {
        window.clearTimeout(toastTimer.current);
      }
      if (queryAbortRef.current) {
        queryAbortRef.current.abort();
      }
    };
  }, []);

  const handleCopyPath = useCallback(
    async (path: string) => {
      try {
        const mod = await import('@tauri-apps/plugin-clipboard-manager');
        await mod.writeText(path);
        showToast(`已复制路径: ${path}`);
      } catch {
        showToast('复制失败');
      }
    },
    [showToast],
  );

  const handleCopyValue = useCallback(
    async (value: string) => {
      try {
        const mod = await import('@tauri-apps/plugin-clipboard-manager');
        await mod.writeText(value);
        const preview = value.length > 40 ? `${value.slice(0, 40)}…` : value;
        showToast(`已复制: ${preview}`);
      } catch {
        showToast('复制失败');
      }
    },
    [showToast],
  );

  // PR4: query runner — debounced + abortable.
  const handleQueryRun = useCallback(
    (lang: QueryLang, expr: string) => {
      // Abort any in-flight query.
      if (queryAbortRef.current) {
        queryAbortRef.current.abort();
      }
      const controller = new AbortController();
      queryAbortRef.current = controller;

      // Debounce so rapid keystrokes don't fire multiple jq/wasm loads.
      window.setTimeout(() => {
        if (controller.signal.aborted) return;
        setQueryLoading(true);
        setQueryError(null);
        runQuery(lang, parsedValue, expr)
          .then((result) => {
            if (controller.signal.aborted) return;
            setQueryResult(result);
            setQueryResultVersion((v) => v + 1);
            setQueryLoading(false);
          })
          .catch((err: unknown) => {
            if (controller.signal.aborted) return;
            const msg = err instanceof Error ? err.message : String(err);
            setQueryError(msg);
            setQueryResult(null);
            setQueryLoading(false);
          });
      }, QUERY_DEBOUNCE_MS);
    },
    [parsedValue],
  );

  const handleQueryResult = useCallback((value: unknown) => {
    setQueryResult(value);
    setQueryResultVersion((v) => v + 1);
  }, []);

  const handleQueryError = useCallback((message: string) => {
    setQueryError(message);
    setQueryResult(null);
  }, []);

  const handleFormat = useCallback(async () => {
    if (inputContent.trim().length === 0) return;
    try {
      const value = await parseInput(inputContent, 'auto');
      const formatted = JSON.stringify(value, null, 2);
      setInputContent(formatted);
      // Sync the formatted content back to the store so Cmd+S / auto-save
      // persist the formatted value to disk (mirrors editor edits).
      onChange?.(formatted);
      showToast('已格式化 (2 空格)');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`格式化失败: ${msg}`);
    }
  }, [inputContent, onChange, showToast]);

  // Stable wrapper that forwards editor edits to BOTH local state (for the
  // debounced parse pipeline) AND the optional store write-back (`onChange`
  // from PreviewProps). Keeping it stable via useCallback prevents the
  // CodeMirror editor from re-mounting on every parent re-render.
  const handleEditorChange = useCallback(
    (text: string) => {
      setInputContent(text);
      onChange?.(text);
    },
    [onChange],
  );

  // Persist queryLang across re-renders for QueryBar's default.
  const queryBarKey = `${queryLang}-${parsedValueVersion}`;

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-panel text-t1">
      <PreviewToolbar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        onExpandAll={() => setExpandAllKey((k) => k + 1)}
        onCollapseAll={() => setCollapseAllKey((k) => k + 1)}
        // PR4-6: enable all tabs.
        enableAllTabs
      />

      <div className="flex min-h-0 flex-1" ref={splitContainerRef}>
        {/* Diff tab takes the whole row — hide editor + tree split so DiffPane
            gets full width for its MergeView (two side-by-side editors). */}
        {activeTab === 'diff' ? (
          <DiffPane left={parsedValue} />
        ) : (
          <>
        {/* Left: CodeMirror JSON5 editor (PR7). */}
        <div className="flex min-h-0 min-w-0 flex-col" style={{ flex: editorPercent }}>
          <div className="flex h-[28px] shrink-0 items-center justify-end gap-1.5 border-b border-brd bg-surf px-2 text-[11px] text-t3">
            <button
              type="button"
              onClick={handleFormat}
              className="rounded border border-brd bg-panel px-1.5 text-[11px] text-t2 hover:bg-hov hover:text-t1"
              title="格式化 JSON"
            >
              格式化
            </button>
            <span>{inputContent.length} chars</span>
          </div>
          <Json5CodeMirror
            key={`editor-${filePath}`}
            value={inputContent}
            onChange={handleEditorChange}
          />
        </div>

        <div
          role="separator"
          aria-label="调整 JSON 分屏宽度"
          aria-orientation="vertical"
          aria-valuemin={MIN_EDITOR_PERCENT}
          aria-valuemax={MAX_EDITOR_PERCENT}
          aria-valuenow={Math.round(editorPercent)}
          tabIndex={0}
          className="w-1.5 shrink-0 touch-none cursor-col-resize border-x-2 border-transparent bg-brd bg-clip-content hover:bg-acc focus-visible:bg-acc"
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (event.buttons === 0 || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const rect = splitContainerRef.current?.getBoundingClientRect();
            if (rect?.width) setEditorPercent(clampEditorPercent((event.clientX - rect.left) / rect.width * 100));
          }}
          onKeyDown={(event) => {
            const { key } = event;
            if (key === 'Home') setEditorPercent(MIN_EDITOR_PERCENT);
            else if (key === 'End') setEditorPercent(MAX_EDITOR_PERCENT);
            else if (key === 'ArrowLeft' || key === 'ArrowRight') {
              const step = key === 'ArrowLeft' ? -SPLIT_KEY_STEP : SPLIT_KEY_STEP;
              setEditorPercent((percent) => clampEditorPercent(percent + step));
            } else return;
            event.preventDefault();
          }}
        />

        {/* Right: tab-dependent content. */}
        <div className="flex min-h-0 min-w-0 flex-col" style={{ flex: 100 - editorPercent }}>
          {activeTab === 'input' ? (
            <>
              <div className="flex h-[28px] shrink-0 items-center gap-2 border-b border-brd bg-surf px-2">
                <span className="text-[11px] text-t3">搜索</span>
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="键或值…"
                  className="min-w-0 flex-1 rounded border border-brd bg-panel px-1.5 text-[11px] text-t1 outline-none focus:border-acc"
                />
              </div>
              <div className="min-h-0 flex-1">
                {hasParsed && parsedValue === null && parseError === null ? (
                  <div className="px-3 py-2 text-[12px] text-t3 italic">无内容</div>
                ) : (
                  <JsonTree
                    key={parsedValueVersion}
                    value={parsedValue}
                    search={search}
                    expandAllKey={expandAllKey}
                    collapseAllKey={collapseAllKey}
                    onCopyPath={handleCopyPath}
                    onCopyValue={handleCopyValue}
                  />
                )}
              </div>
            </>
          ) : activeTab === 'query' ? (
            <>
              <QueryBar
                key={queryBarKey}
                value={parsedValue}
                loading={queryLoading}
                error={queryError}
                defaultLang={queryLang}
                onRun={handleQueryRun}
                onResult={handleQueryResult}
                onError={handleQueryError}
              />
              <div className="min-h-0 flex-1">
                <JsonTree
                  key={queryResultVersion}
                  value={queryResult}
                  expandAllKey={expandAllKey}
                  collapseAllKey={collapseAllKey}
                  onCopyPath={handleCopyPath}
                  onCopyValue={handleCopyValue}
                />
              </div>
            </>
          ) : activeTab === 'convert' ? (
            <ConvertPanel
              value={parsedValue}
              onCopyValue={handleCopyValue}
            />
          ) : null}
        </div>
          </>
        )}
      </div>

      {/* Toast */}
      {toast !== null && (
        <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-md bg-surf2 border border-brd px-3 py-1.5 text-[12px] text-t1 shadow-md">
          {toast}
        </div>
      )}
    </div>
  );
}
