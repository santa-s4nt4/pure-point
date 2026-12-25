import { shape } from './model.js';
import { lineAdvance } from './text.js';
import { attr, child, children, desc, emu } from './xml.js';

// A hand-drawn grid can be off by fractions of a point between adjacent cells.
const close = (first, second) => Math.abs(first - second) <= 0.75;
const editable = (item) =>
  !item.hidden && !item.locked && !item.placeholder &&
  !item.rotation && !item.flipH && !item.flipV;

function gridRows(items) {
  const rectangles = items.filter((item) =>
    item.kind === 'rect' && editable(item) && item.stroke && item.strokeWidth > 0 &&
    item.w > 2 && item.h > 2);
  if (rectangles.length < 9) return [];
  const bands = [];
  for (const rect of rectangles.sort((first, second) => first.y - second.y)) {
    const band = bands.at(-1);
    if (band && close(rect.y, band[0].y)) band.push(rect);
    else bands.push([rect]);
  }
  const rows = [];
  for (const band of bands) {
    let row;
    for (const cell of band.sort((first, second) => first.x - second.x)) {
      const prev = row?.at(-1);
      if (!prev || !close(prev.x + prev.w, cell.x) || !close(row[0].h, cell.h)) {
        row = [];
        rows.push(row);
      }
      row.push(cell);
    }
  }
  return rows.filter((row) => row.length >= 3);
}

function follows(previous, row) {
  return previous.length === row.length &&
    previous.every((cell, index) => close(cell.y + cell.h, row[index].y) &&
      close(cell.x, row[index].x) && close(cell.w, row[index].w));
}

function tableCell(rect, label, header) {
  const content = label || rect;
  const paragraphs = content.paragraphs?.length
    ? content.paragraphs
    : [{
        align: 'center', runs: [],
        base: {
          font: header.font, eastAsianFont: header.eastAsianFont,
          size: header.size, color: '#000000', bold: false, italic: false,
        },
      }];
  let [left, top, right, bottom] = content.inset;
  if (label) {
    left = Math.max(0, label.x + left - rect.x);
    top = Math.max(0, label.y + top - rect.y);
    const dx = rect.x + rect.w - label.x - label.w;
    const dy = rect.y + rect.h - label.y - label.h;
    // Start-aligned labels can use spare room when the user types. For
    // centered/end-aligned labels preserve both ends of the original frame.
    right = Math.max(0, right + (label.align === 'left' ? Math.min(0, dx) : dx));
    bottom = Math.max(0, bottom + (label.valign === 'top' ? Math.min(0, dy) : dy));
  }
  for (const paragraph of paragraphs) {
    const run = paragraph.runs.find((run) => run.text);
    if (run) {
      const { text, sourceRun, sourceParagraph, ...style } = run;
      paragraph.base = style;
    } else {
      // Empty rectangles often inherit a large master font that cannot fit
      // inside the row. Use the column's text size for the first keystroke.
      paragraph.runs = [];
      if (lineAdvance(paragraph.lineHeight, paragraph.base.size) > rect.h - top - bottom)
        paragraph.base.size = Math.min(paragraph.base.size, header.size);
    }
  }
  const borders = Object.fromEntries(['left', 'right', 'top', 'bottom'].map((side) =>
    [side, { color: rect.stroke, width: rect.strokeWidth, dash: rect.dash || 'solid' }]));
  return {
    text: content.text, paragraphs, fill: rect.fill, borders,
    insets: [left, top, right, bottom],
    align: { middle: 'ctr', bottom: 'b' }[content.valign] || 't',
    skip: false, spanX: 1, spanY: 1,
  };
}

// A partial or locked row/column can be missing from the grid candidates.
// Leave the whole drawing alone if any more rectangles adjoin its boundary.
function adjoins(item, x, y, endX, endY) {
  const right = item.x + item.w, bottom = item.y + item.h;
  return (item.x < endX && right > x && (close(bottom, y) || close(item.y, endY))) ||
    (item.y < endY && bottom > y && (close(right, x) || close(item.x, endX)));
}

const unsupported = [
  'hlinkClick', 'hlinkHover', 'hlinkMouseOver', 'fld', 'spLocks', 'buAutoNum',
  'blipFill', 'gradFill', 'pattFill', 'effectDag', 'scene3d', 'sp3d',
];
function canConvert(node) {
  const info = desc(node, 'cNvPr');
  const body = desc(node, 'bodyPr');
  return node?.localName === 'sp' && !attr(info, 'descr') && !attr(info, 'title') &&
    !Number(attr(body, 'rot')) && attr(body, 'vert', 'horz') === 'horz' &&
    !unsupported.some((name) => desc(node, name)) &&
    !children(child(child(node, 'spPr'), 'effectLst')).length;
}

function asTable(grid, items, nodes) {
  const header = grid[0];
  const { x, y, fill } = header[0];
  if (!fill || !header.every((cell) => cell.fill === fill) ||
      !grid[1].every((cell) => cell.fill !== fill)) return;
  const rectangles = grid.flat();
  const members = new Set(rectangles);
  const labels = new Map();
  const endX = header.at(-1).x + header.at(-1).w;
  const endY = grid.at(-1)[0].y + grid.at(-1)[0].h;
  for (const item of items) {
    if (members.has(item)) continue;
    if (item.kind === 'rect' && adjoins(item, x, y, endX, endY)) return;
    const midY = item.y + item.h / 2;
    const midX = item.x + item.w / 2;
    if (midX < x || midX >= endX || midY < y || midY >= endY) continue;
    if (item.kind !== 'text' || !editable(item) || !item.text.trim() ||
        item.fill || item.stroke) return;
    const rect = rectangles.find((cell) =>
      midX >= cell.x && midX < cell.x + cell.w && midY >= cell.y && midY < cell.y + cell.h);
    if (!rect || rect.text || labels.has(rect) || item.h > rect.h * 1.5 ||
        item.w > rect.w * 1.5 || item.source < rect.source) return;
    labels.set(rect, item);
    members.add(item);
  }
  if (!header.every((rect) => (labels.get(rect) || rect).text.trim())) return;
  // Do not consume shapes with semantics that cannot travel in table cells.
  for (const member of members) if (!canConvert(nodes[member.source])) return;
  const cols = header.map((rect, index) => emu((header[index + 1]?.x ?? endX) - rect.x));
  const rows = grid.map((row, i) => ({
    height: emu((grid[i + 1]?.[0].y ?? endY) - row[0].y),
    cells: row.map((rect, index) => tableCell(rect, labels.get(rect),
      labels.get(header[index]) || header[index])),
  }));
  const width = emu(endX - x) / 12700, height = emu(endY - y) / 12700;
  const table = shape('table', 'Table', x, y, width, height, {
    table: { cols, rows },
    convertedSources: [...members].map((item) => item.source),
  });
  return { members, table };
}

// Only promote complete bordered matrices with a distinct, labelled header.
// Keep diagrams, independent cards and partially drawn layouts as shapes.
export function detectShapeTables(slide, page) {
  const rows = gridRows(slide.items);
  if (rows.length < 3 || desc(page, 'timing') || desc(page, 'stCxn') || desc(page, 'endCxn')) return false;
  const nodes = children(desc(page, 'spTree'));
  const grids = [];
  for (const row of rows) {
    const previous = grids.find((grid) => follows(grid.at(-1), row));
    if (previous) previous.push(row);
    else grids.push([row]);
  }
  let converted = false;
  for (const grid of grids) {
    if (grid.length < 3) continue;
    const result = asTable(grid, slide.items, nodes);
    if (!result) continue;
    const { members, table } = result;
    const first = slide.items.find((item) => members.has(item));
    slide.items = slide.items.flatMap((item) =>
      item === first ? [table] : members.has(item) ? [] : [item]);
    converted = true;
  }
  return converted;
}
