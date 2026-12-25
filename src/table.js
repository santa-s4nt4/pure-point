import { attr, child, children } from './xml.js';

const sides = { left: 'lnL', top: 'lnT', right: 'lnR', bottom: 'lnB' };

function readBorders(props, theme, readColor) {
  const borders = {};
  for (const [side, tag] of Object.entries(sides)) {
    const line = child(props, tag);
    if (!line) continue;
    borders[side] = {
      color: child(line, 'noFill') ? null : readColor(child(line, 'solidFill'), theme),
      width: Number(attr(line, 'w', 12700)) / 12700,
      dash: attr(child(line, 'prstDash'), 'val', 'solid'),
    };
  }
  return borders;
}

export function readTable(table, theme, readColor, readParagraphs) {
  const cols = children(child(table, 'tblGrid'), 'gridCol').map((c) =>
    Number(attr(c, 'w', 1))
  );
  const rows = children(table, 'tr').map((row, sourceRow) => ({
    height: Number(attr(row, 'h', 1)),
    cells: children(row, 'tc').map((cell, sourceCol) => {
      const props = child(cell, 'tcPr'),
        body = child(cell, 'txBody'),
        bp = child(body, 'bodyPr');
      const elements = children(body, 'p');
      const paragraphs = readParagraphs(
        elements.length ? elements : [null],
        theme, [{ list: child(body, 'lstStyle') }], false, 16
      );
      return {
        sourceRow, sourceCol,
        skip:
          ['1', 'true'].includes(attr(cell, 'hMerge')) ||
          ['1', 'true'].includes(attr(cell, 'vMerge')),
        spanX: Number(attr(cell, 'gridSpan', 1)),
        spanY: Number(attr(cell, 'rowSpan', 1)),
        paragraphs,
        text: paragraphs.map((p) => p.runs.map((r) => r.text).join('')).join('\n'),
        fill: readColor(child(props, 'solidFill'), theme),
        borders: readBorders(props, theme, readColor),
        align: attr(props, 'anchor', attr(bp, 'anchor', 't')),
        insets: ['marL', 'marT', 'marR', 'marB'].map(
          (key, i) =>
            Number(attr(props, key, [91440, 45720, 91440, 45720][i])) / 12700
        ),
      };
    }),
  }));
  return { cols, rows };
}

export function tableNode(o, el, appendParagraphs, interactive) {
  const n = el('div', 'ppt-table'),
    { cols, rows } = o.table;
  const track = (v) => 'minmax(0,' + Math.max(1, v) + 'fr)';
  Object.assign(n.style, {
    gridTemplateColumns: cols.map(track).join(' '),
    gridTemplateRows: rows.map((r) => track(r.height)).join(' '),
  });
  rows.forEach((row, i) =>
    row.cells.forEach((c, j) => {
      if (c.skip) return;
      const cell = el('div', 'ppt-cell'),
        text = el('div', 'item-text'),
        [l, t, r, b] = c.insets;
      cell.dataset.row = i;
      cell.dataset.col = j;
      Object.assign(cell.style, {
        gridColumn: j + 1 + ' / span ' + c.spanX,
        gridRow: i + 1 + ' / span ' + c.spanY,
        background: c.fill || 'transparent',
      });
      // Keep strokes independent of the text's authored inset. A border on
      // the grid child would shrink its content box and reflow narrow labels.
      const lines = el('div', 'cell-lines');
      const borders = Object.entries(c.borders || {});
      if (!borders.length) lines.classList.add('default-lines');
      for (const [side, border] of borders) {
        if (!border?.color || !border.width) continue;
        // PowerPoint draws a shared edge only once. Two inset borders would
        // make the interior of a regular grid twice as dark as its outline.
        const adjacent = side === 'bottom' && c.spanX === 1
          ? rows[i + c.spanY]?.cells[j]
          : side === 'right' && c.spanY === 1 ? row.cells[j + c.spanX] : null;
        const opposite = adjacent?.borders?.[side === 'bottom' ? 'top' : 'left'];
        if (!adjacent?.skip && opposite?.color === border.color &&
            opposite.width === border.width && opposite.dash === border.dash) continue;
        const dash = /dot$/i.test(border.dash) ? 'dotted' :
          /dash/i.test(border.dash) ? 'dashed' : 'solid';
        lines.style.setProperty('border-' + side, border.width + 'px ' + dash + ' ' + border.color);
      }
      Object.assign(text.style, {
        padding: `${t}px ${r}px ${b}px ${l}px`,
        justifyContent: { ctr: 'safe center', b: 'safe flex-end' }[c.align] || 'flex-start',
      });
      appendParagraphs(text, c, interactive);
      cell.append(lines, text);
      n.append(cell);
    })
  );
  return n;
}
