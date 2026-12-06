import { syntaxTree } from '@codemirror/language';
import { Text, type EditorState } from '@codemirror/state';
import { markdownTableToMarkdown, separatorAlignment, splitRowSpans, type ColumnAlignment } from '@folyn/markdown-table';

type SyntaxNode = ReturnType<typeof syntaxTree>['topNode'];

interface TableCellSource {
  from: number;
  to: number;
  text: string;
}

interface TableRowSource {
  cells: TableCellSource[];
  end: number;
  trailingPipe: boolean;
  prefix: string;
}

export interface MarkdownLiveTable {
  from: number;
  to: number;
  source: string;
  markdown: string;
  separatorPrefix: string;
  listDepth: number;
  listMarker?: string;
  rows: TableRowSource[];
  alignments: ColumnAlignment[];
}

export interface LiveTablePosition {
  row: number;
  column: number;
}

export type LiveTableAction = 'insertAbove' | 'insertBelow' | 'deleteRow' | 'insertLeft' | 'insertRight' | 'deleteColumn';

/** Use Lezer's GFM boundaries for both occupied and empty fields. */
function readRow(state: EditorState, node: SyntaxNode): TableRowSource | null {
  const line = state.doc.lineAt(node.from);
  if (node.to > line.to) return null;
  const delimiters = node.getChildren('TableDelimiter');
  const nodes = node.getChildren('TableCell');
  const trimmedEnd = node.from + state.sliceDoc(node.from, node.to).replace(/[ \t]+$/, '').length;
  const end = Math.max(trimmedEnd, nodes.at(-1)?.to ?? node.from);
  const trailingPipe = delimiters.at(-1)?.to === end;
  const leading = delimiters[0];
  const hasLeadingPipe = leading !== undefined && /^[ \t]*$/.test(state.sliceDoc(node.from, leading.from));
  const boundaries = delimiters.slice(hasLeadingPipe ? 1 : 0);
  let from = hasLeadingPipe ? leading.to : node.from;
  let cellIndex = 0;
  const cells: TableCellSource[] = [];

  const addCell = (to: number) => {
    const cell = nodes[cellIndex];
    if (cell && cell.from >= from && cell.to <= to) {
      cells.push({ from: cell.from, to: cell.to, text: state.sliceDoc(cell.from, cell.to) });
      cellIndex++;
    } else {
      const at = from + Math.floor((to - from) / 2);
      cells.push({ from: at, to: at, text: '' });
    }
  };

  for (const delimiter of boundaries) {
    addCell(delimiter.from);
    from = delimiter.to;
  }
  if (!trailingPipe) addCell(end);

  const prefix = state.sliceDoc(line.from, node.from);
  return cellIndex === nodes.length ? { cells, end, trailingPipe, prefix } : null;
}

export function readMarkdownLiveTable(state: EditorState, node: SyntaxNode, listDepth: number): MarkdownLiveTable | null {
  const header = node.getChild('TableHeader');
  const separator = node.getChild('TableDelimiter');
  if (!header || !separator) return null;
  const delimiter = splitRowSpans(state.sliceDoc(separator.from, separator.to), { allowBare: true });
  if (!delimiter || !delimiter.cells.every((cell) => /^:?-+:?$/.test(cell))) return null;

  const alignments = delimiter.cells.map(separatorAlignment);
  const body = node.getChildren('TableRow');
  const rows: TableRowSource[] = [];
  for (const rowNode of [header, ...body]) {
    const row = readRow(state, rowNode);
    if (!row) return null;
    rows.push(row);
  }
  if (rows[0].cells.length !== alignments.length) return null;

  const from = state.doc.lineAt(node.from).from;
  const to = state.doc.lineAt(node.to).to;
  const source = state.doc.sliceString(from, to);
  const separatorPrefix = state.sliceDoc(state.doc.lineAt(separator.from).from, separator.from);
  // Each syntax node starts after its container prefix. Render the extracted
  // table on its own so deeper list indentation cannot turn it into code.
  const markdown = listDepth
    ? [header, separator, ...body].map(({ from, to }) => state.sliceDoc(from, to)).join('\n')
    : source;
  const marker = listDepth ? rows[0].prefix.match(/(?:^|[ \t])([*+-]|\d+[.)])[ \t]+$/)?.[1] : undefined;
  const listMarker = marker && (/^[*+-]$/.test(marker) ? '•' : marker.replace(/\)$/, '.'));
  return { from, to, source, markdown, separatorPrefix, listDepth, listMarker, rows, alignments };
}

export function markdownLiveTableCellChange(table: MarkdownLiveTable, position: LiveTablePosition, value: string) {
  const row = table.rows[position.row];
  const cell = row.cells[position.column];
  let insert = value.trim().replace(/(\\*)\|/g, (_, slashes: string) => `${slashes}${slashes.length % 2 ? '' : '\\'}|`);
  if (cell) {
    // An unpaired trailing slash needs a gap before a table delimiter.
    if ((insert.match(/\\+$/)?.[0].length ?? 0) % 2 && table.source[cell.to - table.from] === '|') insert += ' ';
    return { from: cell.from, to: cell.to, insert };
  }
  if (!insert) return null;

  // GFM omits missing fields from the source. Materialize only the fields
  // needed to reach this cell and retain the existing row prefix verbatim.
  const missing = position.column - row.cells.length;
  const prefix = row.trailingPipe ? ' ' : ' | ';
  return { from: row.end, to: row.end, insert: `${prefix}${' | '.repeat(missing)}${insert} |` };
}

export function markdownLiveTableStructureChange(table: MarkdownLiveTable, position: LiveTablePosition, action: LiveTableAction) {
  const alignments = [...table.alignments];
  // GFM renders only the header's width. Preserve any extra fields in the
  // source so changing a visible row or column cannot silently drop data.
  const rows = table.rows.map((row) => ({
    prefix: row.prefix,
    cells: Array.from({ length: Math.max(alignments.length, row.cells.length) }, (_, i) => row.cells[i]?.text ?? ''),
  }));
  const { row, column } = position;
  let insertedCell: LiveTablePosition | undefined;
  switch (action) {
    case 'insertAbove':
    case 'insertBelow': {
      if (action === 'insertAbove' && row === 0) return null;
      const index = action === 'insertAbove' ? row : row + 1;
      rows.splice(index, 0, { prefix: table.separatorPrefix, cells: alignments.map(() => '') });
      insertedCell = { row: index, column };
      break;
    }
    case 'deleteRow':
      if (row === 0) return null;
      rows.splice(row, 1);
      break;
    case 'insertLeft':
    case 'insertRight': {
      const index = action === 'insertLeft' ? column : column + 1;
      for (const row of rows) row.cells.splice(index, 0, '');
      alignments.splice(index, 0, null);
      insertedCell = { row, column: index };
      break;
    }
    case 'deleteColumn':
      if (alignments.length === 1) return null;
      for (const row of rows) row.cells.splice(column, 1);
      alignments.splice(column, 1);
      break;
  }

  // The package serializer takes decoded values. Reuse its alignment row
  // while keeping every unaffected field in its original Markdown spelling.
  const separator = markdownTableToMarkdown({ header: alignments.map(() => ''), rows: [], alignments }).split('\n')[1];
  const lines = rows.map(({ prefix, cells }) => `${prefix}| ${cells.join(' | ')} |`);
  lines.splice(1, 0, table.separatorPrefix + separator);
  return { changes: { from: table.from, to: table.to, insert: Text.of(lines) }, insertedCell };
}
