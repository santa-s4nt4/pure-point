import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/icon.png');
  await page.evaluate(async () => {
    const { shape, blankDeck } = await import('/src/model.js');
    const { emu } = await import('/src/xml.js');
    const base = {
      font: 'Arial', eastAsianFont: 'Yu Gothic', size: 14, bold: true,
      italic: false, color: '#102030',
    };
    const cell = (text) => ({
      text, align: 'ctr', insets: [2, 1, 3, 4], fill: '#FFFFFF',
      skip: false, spanX: 1, spanY: 1,
      borders: { top: { color: '#123456', width: 0.5, dash: 'dash' } },
      paragraphs: [{
        base: { ...base }, align: 'center',
        runs: text ? [{ ...base, text }] : [],
      }],
    });
    const deck = blankDeck();
    const item = shape('table', 'A & B', 10, 20, 300, 100, {
      table: {
        cols: [emu(100), emu(200)],
        rows: [
          { height: emu(40), cells: [cell('列 <1>'), cell('列 2')] },
          { height: emu(60), cells: [cell(''), cell('残す')] },
        ],
      },
    });
    deck.slides[0].items.push(item);
    window.fixture = { deck, item, cell, path: 'ppt/slides/slide1.xml' };
  });
});

test('New tables, empty insertion styles and merged cells round-trip as native DrawingML', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { exportDeck } = await import('/src/export.js');
    const { importDeck } = await import('/src/import.js');
    const { parse, attr, child, children, desc } = await import('/src/xml.js');
    const { deck, item, path } = window.fixture;
    const merged = item.table.rows[0].cells;
    merged[0].spanX = 2;
    merged[1].skip = true;
    const parts = exportDeck(deck);
    const frame = child(desc(parse(parts.xml[path]), 'spTree'), 'graphicFrame');
    const cells = children(child(desc(frame, 'tbl'), 'tr'), 'tc');
    const loaded = importDeck(parts);
    const [table] = loaded.deck.slides[0].items;
    const [first, second] = table.table.rows;
    const base = { ...loaded, deck: structuredClone(loaded.deck), parts };
    const { updateText } = await import('/src/text.js');
    updateText(second.cells[0], '空欄に入力');
    const changes = exportDeck(loaded.deck, base);
    const reopened = importDeck({ ...parts, xml: { ...parts.xml, ...changes.xml } });
    const rows = reopened.deck.slides[0].items[0].table.rows;
    return {
      kind: table.kind, name: table.name,
      txBody: desc(frame, 'txBody').nodeName,
      uri: attr(desc(frame, 'graphicData'), 'uri'),
      merge: [attr(cells[0], 'gridSpan'), attr(cells[1], 'hMerge')],
      reopened: [rows[0].cells[0].spanX, rows[0].cells[1].skip],
      header: first.cells[0].text,
      border: first.cells[0].borders.top,
      empty: rows[1].cells[0].paragraphs[0].runs[0],
    };
  });
  expect(result).toMatchObject({
    kind: 'table', name: 'A & B', txBody: 'a:txBody',
    uri: 'http://schemas.openxmlformats.org/drawingml/2006/table',
    merge: ['2', '1'], reopened: [2, true], header: '列 <1>',
    border: { color: '#123456', width: 0.5, dash: 'dash' },
    empty: { text: '空欄に入力', bold: true, size: 14, eastAsianFont: 'Yu Gothic' },
  });
});

test('Cell edits, track changes and pasted native tables preserve original run metadata', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { exportDeck } = await import('/src/export.js');
    const { importDeck } = await import('/src/import.js');
    const { parse, attr, child, desc, emu } = await import('/src/xml.js');
    const { updateText } = await import('/src/text.js');
    const { captureOfficeObject } = await import('/src/office-copy.js');
    const { copiesOnSlide } = await import('/src/layers.js');
    const { slide } = await import('/src/model.js');
    const { deck, cell, path } = window.fixture;
    const parts = exportDeck(deck);
    parts.xml[path] = parts.xml[path]
      .replace('</a:rPr>', '<a:hlinkClick action="ppaction://hlinkshowjump?jump=lastslide"/></a:rPr>')
      .replace('<a:tblPr/>', '<a:tblPr firstRow="1"/>');
    const loaded = importDeck(parts);
    const base = { ...loaded, parts, deck: structuredClone(loaded.deck) };
    const source = loaded.deck.slides[0], item = source.items[0];
    const { rows, cols } = item.table;
    const target = rows[0].cells[0];
    updateText(target, '入力 & 追加');
    target.paragraphs[0].runs[0].bold = false;
    target.paragraphs[0].align = 'right';
    target.fill = '#FFAA77';
    target.align = 'b';
    target.insets[1] = 5;
    target.borders.top.width = 1.5;
    rows.splice(1, 0, { height: emu(20), cells: [cell('追加'), cell('')] });
    cols.unshift(emu(100));
    for (const row of rows) row.cells.unshift(cell('新しい列'));
    item.w = 800;
    item.h = 240;
    const [copy] = copiesOnSlide(source.items, [item.id],
      (o) => captureOfficeObject(o, source, base));
    copy.id = crypto.randomUUID();
    updateText(copy.table.rows[0].cells[1], '複製');
    loaded.deck.slides.push(slide('Copy', '#FFFFFF', [copy]));
    const patch = exportDeck(loaded.deck, base);
    const merged = { ...parts, xml: { ...parts.xml, ...patch.xml } };
    const reopened = importDeck(merged);
    return reopened.deck.slides.map((s) => {
      const table = s.items[0].table;
      const first = table.rows[0].cells[1];
      const doc = parse(merged.xml[s.source]);
      const props = child(desc(doc, 'tbl'), 'tblPr');
      return {
        text: table.rows.map((row) => row.cells.map((cell) => cell.text)),
        widths: table.cols, heights: table.rows.map((r) => r.height),
        format: [first.fill, first.align, first.insets, first.borders.top.width],
        paragraph: first.paragraphs[0].align,
        bold: first.paragraphs[0].runs[0].bold,
        header: attr(props, 'firstRow'),
        link: attr(desc(doc, 'hlinkClick'), 'action'),
      };
    });
  });
  expect(result).toHaveLength(2);
  for (const [i, data] of result.entries()) {
    expect(data).toEqual({
      text: [
        ['新しい列', i ? '複製' : '入力 & 追加', '列 2'],
        ['新しい列', '追加', ''],
        ['新しい列', '', '残す'],
      ],
      widths: [200, 200, 400].map((v) => v * 12700),
      heights: [80, 40, 120].map((v) => v * 12700),
      format: ['#FFAA77', 'b', [2, 5, 3, 4], 1.5],
      paragraph: 'right', bold: false, header: '1',
      link: 'ppaction://hlinkshowjump?jump=lastslide',
    });
  }
});

test('Deleting a row and column preserves the surviving cell on repeated saves', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { exportDeck } = await import('/src/export.js');
    const { importDeck } = await import('/src/import.js');
    const { editTracks, pasteGrid } = await import('/src/table-editor.js');
    const { deck, path } = window.fixture;
    const parts = exportDeck(deck);
    const loaded = importDeck(parts);
    const base = { ...loaded, parts, deck: structuredClone(loaded.deck) };
    const item = loaded.deck.slides[0].items[0];
    const focus = { id: item.id, row: 0, col: 0 };
    editTracks(item, focus, 'deleteTableRow');
    editTracks(item, focus, 'deleteTableColumn');
    const save = () => {
      const { xml } = exportDeck(loaded.deck, base);
      const reopened = importDeck({ ...parts, xml: { ...parts.xml, [path]: xml[path] } });
      const { rows, cols } = reopened.deck.slides[0].items[0].table;
      return [rows.length, cols.length, rows[0].cells[0].text];
    };
    const first = save();
    pasteGrid(item, focus, '再保存');
    return [first, save()];
  });
  expect(result).toEqual([[1, 1, '残す'], [1, 1, '再保存']]);
});
