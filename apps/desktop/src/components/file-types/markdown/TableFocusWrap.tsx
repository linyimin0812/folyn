import { createElement, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy, Check, FoldHorizontal, Maximize2, Pin, UnfoldHorizontal } from 'lucide-react';
import { FocusViewShell } from './FocusViewShell';
import { usePreviewActive } from './PreviewActiveContext';
import { installTableSelection } from './tableSelection';
import { applyTableLayout, observeTableFrame } from './tableLayout';

interface TableFocusWrapProps {
  sourceLine: number | undefined;
  tableProps: Record<string, unknown>;
  children?: ReactNode;
}

/** Extract the table as TSV: cell textContent joined with tabs, rows with
 *  newlines — paste straight into a spreadsheet. */
function tableToTsv(table: HTMLTableElement): string {
  const rows = Array.from(table.rows);
  return rows.map((row) =>
    Array.from(row.cells).map((c) => (c.textContent ?? '').trim().replace(/\s+/g, ' ')).join('\t'),
  ).join('\n');
}

interface TableFocusViewProps {
  sourceLine: number | undefined;
  onClose: () => void;
  children?: ReactNode;
  liveTable?: HTMLTableElement;
}

/** A single scrollport keeps sticky headers and the pinned column in sync. */
export function TableFocusView({ sourceLine, onClose, children, liveTable }: TableFocusViewProps) {
  const { t } = useTranslation('editor', { keyPrefix: 'table.focusView' });
  const active = usePreviewActive();
  const [copied, setCopied] = useState(false);
  const [canPin, setCanPin] = useState(false);
  const [pinned, setPinned] = useState(true);
  const frame = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = frame.current;
    if (!active || !el) return;
    if (liveTable) {
      // The editor owns the interactive cells. Only copy the sanitized,
      // committed display, without listeners or keyboard navigation stops.
      const clone = liveTable.cloneNode(true) as HTMLTableElement;
      for (const cell of clone.querySelectorAll('[tabindex]')) cell.removeAttribute('tabindex');
      el.replaceChildren(clone);
    }
    const table = el.querySelector('table');
    if (!table) return;
    applyTableLayout(table);
    const checkOverflow = () => {
      const first = table.rows[0]?.cells[0];
      setCanPin(!!first && el.scrollWidth > el.clientWidth + 1 && first.offsetWidth < el.clientWidth / 2);
    };
    checkOverflow();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(checkOverflow);
    observer?.observe(el);
    observer?.observe(table);
    const removeSelection = installTableSelection(frame);
    return () => {
      removeSelection?.();
      observer?.disconnect();
    };
  }, [active, children, liveTable]);

  const handleCopy = async () => {
    const table = frame.current?.querySelector('table');
    if (!table) return;
    try {
      await navigator.clipboard.writeText(tableToTsv(table));
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch { /* Clipboard access is optional. */ }
  };

  return (
    <FocusViewShell
      title={sourceLine != null ? t('lineTitle', { line: sourceLine }) : t('title')}
      onClose={onClose}
      ariaLabel={t('expand')}
      bodyClassName="md-focus-table-body"
      actions={(
        <>
          {canPin && (
            <button
              className={`code-act-btn${pinned ? ' is-on' : ''}`}
              type="button"
              title={pinned ? t('unpinFirst') : t('pinFirst')}
              aria-label={t('pinFirst')}
              aria-pressed={pinned}
              onClick={() => setPinned(value => !value)}
            >
              <Pin size={14} />
            </button>
          )}
          <button
            className={`code-act-btn${copied ? ' copied' : ''}`}
            type="button"
            title={t('copyTsv')}
            aria-label={t('copyTsv')}
            onClick={handleCopy}
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
          </button>
        </>
      )}
    >
      <div className="md-table-wrap" ref={frame} tabIndex={0} data-pin-first={(canPin && pinned) || undefined}>
        {children}
      </div>
    </FocusViewShell>
  );
}

// Keep both source-line stamps. The table must win cursor-sync line ties.
export function TableFocusWrap({ sourceLine, tableProps, children }: TableFocusWrapProps) {
  const { t } = useTranslation('editor', { keyPrefix: 'table.focusView' });
  const [wide, setWide] = useState(false);
  const [focused, setFocused] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = hostRef.current;
    const table = host?.querySelector('table');
    if (table) applyTableLayout(table);
  }, [tableProps, children]);

  useLayoutEffect(() => {
    const el = ruler.current;
    if (el?.parentElement) return observeTableFrame(el.parentElement, el);
  }, []);

  const table = createElement('table', tableProps, children);
  return (
    <div className="md-table-outer" data-wide={wide || undefined} ref={hostRef} data-source-line={sourceLine}>
      <div className="md-table-wrap">
        <div ref={ruler} aria-hidden="true" />
        {table}
      </div>
      <div className="md-focus-entry">
        <button
          className="code-act-btn md-table-width"
          type="button"
          title={wide ? t('restoreWidth') : t('widen')}
          aria-label={t('widen')}
          aria-pressed={wide}
          onClick={() => setWide(value => !value)}
        >
          {wide ? <FoldHorizontal size={15} /> : <UnfoldHorizontal size={15} />}
        </button>
        <button
          className="code-act-btn"
          type="button"
          title={t('expand')}
          aria-label={t('expand')}
          onClick={() => setFocused(true)}
        >
          <Maximize2 size={13} />
        </button>
      </div>
      {focused && (
        <TableFocusView sourceLine={sourceLine} onClose={() => setFocused(false)}>
          {table}
        </TableFocusView>
      )}
    </div>
  );
}
