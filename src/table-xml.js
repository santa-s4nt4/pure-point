import { A, child, children, desc, emu, esc, solid } from './xml.js';

// A detected table replaces several original shapes. Index those shapes as
// removed layers, even if the user deletes the table before the first save.
export function sourceLayers(items) {
  return items.flatMap((o) => {
    if (o.convertedSources)
      return o.convertedSources.map((source) => ({ id: o.id + '-' + source, source }));
    return o.items ? { ...o, items: sourceLayers(o.items) } : o;
  });
}

export function tableFrameXML(o, id, transform) {
  const xf = transform.replaceAll('a:xfrm', 'p:xfrm');
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="${esc(o.name)}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${xf}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr/><a:tblGrid/></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// PowerPoint uses actual EMU widths/heights, whereas the editor scales tracks
// proportionally to the frame. Round boundaries so the final extent is exact.
function tracks(values, extent) {
  const total = values.reduce((a, b) => a + b, 0);
  if (!total) return values;
  let position = 0, end = 0;
  return values.map((v) => {
    const start = end;
    position += v;
    end = Math.round((position / total) * emu(extent));
    return end - start;
  });
}

function reconcile(parent, previous, current) {
  if (previous.length === current.length && previous.every((n, i) => n === current[i]))
    return;
  for (const n of previous) n.remove();
  const end = child(parent, 'extLst') || null;
  for (const n of current) parent.insertBefore(n, end);
}

const sides = { left: 'lnL', right: 'lnR', top: 'lnT', bottom: 'lnB' };
const fills = ['noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill'];
const order = [
  ...Object.values(sides), 'lnTlToBr', 'lnBlToTr', 'cell3D', ...fills,
  'headers', 'extLst',
];
function lineXML(tag, border) {
  const dash = border?.dash ? `<a:prstDash val="${esc(border.dash)}"/>` : '';
  return `<a:${tag} w="${emu(border?.width || 0)}">${solid(border?.color)}${dash}</a:${tag}>`;
}
function writeProperties(node, cell, prior, fragment) {
  const doc = node.ownerDocument;
  let props = child(node, 'tcPr');
  if (!prior) {
    const lines = Object.entries(sides)
      .map(([key, tag]) => lineXML(tag, cell.borders?.[key]))
      .join('');
    const created = fragment(doc, `<a:tcPr>${lines}${solid(cell.fill)}</a:tcPr>`);
    if (props) props.replaceWith(created);
    else node.insertBefore(created, child(node, 'extLst') || null);
    props = created;
  } else if (!props) {
    props = doc.createElementNS(A, 'a:tcPr');
    node.insertBefore(props, child(node, 'extLst') || null);
  }
  if (cell.align !== prior?.align) props.setAttribute('anchor', cell.align);
  ['marL', 'marT', 'marR', 'marB'].forEach((key, i) => {
    if (cell.insets[i] !== prior?.insets[i])
      props.setAttribute(key, emu(cell.insets[i]));
  });
  if (!prior) return;
  const replace = (tags, xml) => {
    for (const n of children(props)) if (tags.includes(n.localName)) n.remove();
    const before = children(props).find((n) => order.indexOf(n.localName) > order.indexOf(tags[0]));
    props.insertBefore(fragment(doc, xml), before || null);
  };
  for (const [key, tag] of Object.entries(sides)) {
    const border = cell.borders?.[key];
    if (!same(border, prior.borders?.[key]))
      replace([tag], lineXML(tag, border));
  }
  if (cell.fill !== prior.fill) replace(fills, solid(cell.fill));
}

// Every grid slot exists in DrawingML, including the covered slots in merges.
// Write spans along the top and left and merge flags on the remaining cells.
function mergeProperties(rows) {
  const map = rows.map((row) => row.cells.map(() => ({})));
  rows.forEach((row, r) => row.cells.forEach((cell, c) => {
    if (cell.skip || !(cell.spanX > 1 || cell.spanY > 1)) return;
    const width = Math.min(cell.spanX, row.cells.length - c);
    const height = Math.min(cell.spanY, rows.length - r);
    for (let dy = 0; dy < height; dy++) {
      for (let dx = 0; dx < width; dx++) {
        const attrs = map[r + dy][c + dx];
        if (dx) attrs.hMerge = 1;
        else if (width > 1) attrs.gridSpan = width;
        if (dy) attrs.vMerge = 1;
        else if (height > 1) attrs.rowSpan = height;
      }
    }
  }));
  return map;
}

export function writeTable(frame, o, old, fragment, writeCellText) {
  const table = desc(frame, 'tbl');
  if (!table || !o.table) return;
  const original = old?.table;
  if (o.w === old?.w && o.h === old?.h && same(o.table, original)) return;
  const create = (name) => table.ownerDocument.createElementNS(A, 'a:' + name);
  const { cols, rows } = o.table;
  const grid = child(table, 'tblGrid');
  const oldCols = children(grid, 'gridCol');
  const oldRows = children(table, 'tr');
  const oldCells = oldRows.map((row) => children(row, 'tc'));
  const heights = rows.map((row) => row.height);
  const resizeX = o.w !== old?.w || !same(cols, original?.cols);
  const resizeY = o.h !== old?.h || !same(heights, original?.rows.map((row) => row.height));
  const widths = resizeX ? tracks(cols, o.w) : cols;
  const sizes = resizeY ? tracks(heights, o.h) : heights;
  const merges = mergeProperties(rows);

  // Source coordinates remain stable after insertion/deletion. Moving the
  // original nodes preserves Office extensions, themes, links and row IDs.
  const columns = cols.map((_, c) => {
    const source = rows.find((row) => row.cells[c]?.sourceCol != null)?.cells[c].sourceCol;
    const column = oldCols[source] || create('gridCol');
    if (resizeX || !oldCols[source]) column.setAttribute('w', widths[c]);
    return column;
  });
  reconcile(grid, oldCols, columns);
  const newRows = rows.map((row, r) => {
    const source = row.cells.find((cell) => cell.sourceRow != null)?.sourceRow;
    const tr = oldRows[source] || create('tr');
    if (resizeY || !oldRows[source]) tr.setAttribute('h', sizes[r]);
    const cells = row.cells.map((cell, c) => {
      const { sourceRow, sourceCol } = cell;
      const tc = oldCells[sourceRow]?.[sourceCol] || create('tc');
      const prior = original?.rows[sourceRow]?.cells[sourceCol];
      if (prior && same(cell, prior)) return tc;
      if (!prior || cell.spanX !== prior.spanX || cell.spanY !== prior.spanY || cell.skip !== prior.skip) {
        for (const key of ['hMerge', 'vMerge', 'gridSpan', 'rowSpan']) tc.removeAttribute(key);
        for (const [key, value] of Object.entries(merges[r][c])) tc.setAttribute(key, value);
      }
      if (!prior || cell.text !== prior.text || !same(cell.paragraphs, prior.paragraphs))
        writeCellText(tc, cell, prior);
      writeProperties(tc, cell, prior, fragment);
      return tc;
    });
    reconcile(tr, oldCells[source] || [], cells);
    return tr;
  });
  reconcile(table, oldRows, newRows);
}
