import { emu } from './xml.js';
import { measureTextElement } from './text.js';

export function cellAt(o, focus) {
  if (o?.kind !== 'table' || o.id !== focus?.id) return;
  const cell = o.table.rows[focus.row]?.cells[focus.col];
  if (!cell?.skip) return cell;
}

export function cellNode(item, focus) {
  if (!focus) return;
  return item?.querySelector(`.ppt-cell[data-row="${focus.row}"][data-col="${focus.col}"]`);
}

export function cellText(cell) {
  const p = cell.paragraphs[0];
  return {
    ...(p.runs.find((r) => r.text) || p.base),
    paragraphs: cell.paragraphs, text: cell.text, align: p.align,
    lineHeight: p.lineHeight,
  };
}

export function nextCell(o, focus, key, backward) {
  const { rows, cols } = o.table;
  let { row, col } = focus;
  const step = backward ? -1 : 1;
  do {
    if (key === 'Tab') {
      const i = row * cols.length + col + step;
      row = Math.floor(i / cols.length);
      col = i % cols.length;
    } else if (key === 'ArrowLeft') col--;
    else if (key === 'ArrowRight') col++;
    else if (key === 'ArrowUp') row--;
    else if (key === 'ArrowDown') row++;
    else return;
    if (!rows[row]?.cells[col]) return;
  } while (rows[row].cells[col].skip);
  return { id: o.id, row, col };
}

function rectangular({ rows, cols }) {
  return rows.every((row) => row.cells.length === cols.length &&
    row.cells.every((c) => !c.skip && c.spanX === 1 && c.spanY === 1));
}

const sum = (values) => values.reduce((a, b) => a + b, 0);
const heights = (table) => table.rows.map((r) => r.height);

export function tablePanel(o, focus, { section, field, swatch }) {
  const cell = cellAt(o, focus);
  if (!cell) return section('Table', '<p>Double-click a cell to edit text.</p>');
  const { cols, rows } = o.table;
  const rowHeight = o.h * rows[focus.row].height / sum(heights(o.table));
  const colWidth = o.w * cols[focus.col] / sum(cols);
  const dimensions = field('Column width (px)', 'columnWidth', colWidth, 1, 100000) +
    field('Row height (px)', 'rowHeight', rowHeight, 1, 100000);
  const options = [['t', 'Top'], ['ctr', 'Middle'], ['b', 'Bottom']].map(([value, title]) =>
    `<option value="${value}"${cell.align === value ? ' selected' : ''}>${title}</option>`).join('');
  const actions = rectangular(o.table)
    ? `<div class="table-actions">
        <button data-action="insertTableRow">Add row below</button>
        <button data-action="insertTableColumn">Add column right</button>
        <button data-action="deleteTableRow"${rows.length === 1 ? ' disabled' : ''}>Delete row</button>
        <button data-action="deleteTableColumn"${cols.length === 1 ? ' disabled' : ''}>Delete column</button>
      </div>`
    : '<p>Unmerge cells in PowerPoint to insert or delete rows and columns.</p>';
  return section(`Table · Row ${focus.row + 1}, Column ${focus.col + 1}`,
    `<div class="form-grid">${dimensions}</div>${actions}
     <label class="property">Vertical align<select data-cell-anchor>${options}</select></label>` +
    swatch('Cell fill', cell.fill, 'fill'));
}

// Changing one track after resizing the whole table must preserve the other
// tracks' displayed sizes, even when the original grid and frame differ.
function normalize(values, extent) {
  const factor = emu(extent) / sum(values);
  return values.map((v) => Math.max(1, Math.round(v * factor)));
}

export function resizeTrack(o, focus, key, value) {
  const { rows, cols } = o.table;
  if (key === 'rowHeight') {
    const sizes = normalize(heights(o.table), o.h);
    sizes[focus.row] = emu(value);
    rows.forEach((row, i) => row.height = sizes[i]);
    o.h = sum(sizes) / 12700;
  } else {
    o.table.cols = normalize(cols, o.w);
    o.table.cols[focus.col] = emu(value);
    o.w = sum(o.table.cols) / 12700;
  }
}

// Let a completed edit grow its row, without shrinking a row the author
// deliberately made taller. Measure unzoomed text including the cell margins.
export function fitCell(o, focus, input) {
  const cell = cellAt(o, focus);
  if (!cell?.text || !input) return;
  const { cols, rows } = o.table;
  const width = o.w * sum(cols.slice(focus.col, focus.col + cell.spanX)) / sum(cols);
  const factor = o.h / sum(heights(o.table));
  const height = sum(rows.slice(focus.row, focus.row + cell.spanY).map((r) => r.height)) * factor;
  const needed = measureTextElement(input.cloneNode(true), width).h;
  if (needed > height + 0.5)
    resizeTrack(o, focus, 'rowHeight', rows[focus.row].height * factor + needed - height);
}

function emptyCell(source) {
  const cell = structuredClone(source);
  const p = cell.paragraphs[0];
  const { sourceParagraph, sourceRun, text, ...style } = p.runs.find((r) => r.text) || p.base;
  delete cell.sourceRow;
  delete cell.sourceCol;
  delete p.sourceParagraph;
  cell.text = '';
  cell.paragraphs = [{ ...p, runs: [], base: style }];
  return cell;
}

export function editTracks(o, focus, action) {
  const { rows, cols } = o.table;
  const { row, col } = focus;
  const insert = action.startsWith('insert');
  if (action.endsWith('Row')) {
    const sizes = normalize(heights(o.table), o.h);
    rows.forEach((r, i) => r.height = sizes[i]);
    if (insert) {
      const template = rows[row + 1] || rows[row];
      rows.splice(row + 1, 0, { height: template.height, cells: template.cells.map(emptyCell) });
      focus.row++;
    } else {
      rows.splice(row, 1);
      focus.row = Math.min(row, rows.length - 1);
    }
    o.h = sum(heights(o.table)) / 12700;
  } else {
    const sizes = normalize(cols, o.w);
    if (insert) {
      sizes.splice(col + 1, 0, sizes[col]);
      for (const r of rows) r.cells.splice(col + 1, 0, emptyCell(r.cells[col]));
      focus.col++;
    } else {
      sizes.splice(col, 1);
      for (const r of rows) r.cells.splice(col, 1);
      focus.col = Math.min(col, sizes.length - 1);
    }
    o.table.cols = sizes;
    o.w = sum(sizes) / 12700;
  }
}

export function pasteGrid(o, focus, text) {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
  const pasted = lines.map((line) => line.split('\t'));
  // Reject overflows and merged ranges as a unit instead of silently losing data.
  if (!pasted.every((line, i) => line.every((_, j) => {
    const cell = o.table.rows[focus.row + i]?.cells[focus.col + j];
    return cell && !cell.skip && cell.spanX === 1 && cell.spanY === 1;
  }))) return false;
  const changed = [];
  pasted.forEach((line, i) => line.forEach((value, j) => {
    const cell = o.table.rows[focus.row + i].cells[focus.col + j];
    const p = cell.paragraphs[0];
    const { sourceRun, sourceParagraph, ...style } = p.runs[0] || p.base;
    cell.text = value;
    cell.paragraphs = [{ ...p, runs: value ? [{ ...style, text: value }] : [] }];
    changed.push({ id: o.id, row: focus.row + i, col: focus.col + j });
  }));
  return changed;
}
