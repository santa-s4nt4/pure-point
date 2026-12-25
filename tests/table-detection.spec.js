import { expect, test } from '@playwright/test';

async function drawnTables(page) {
  await page.goto('/');
  return page.evaluate(async () => {
    const { blankDeck, shape, textItem } = await import('/src/model.js');
    const { exportDeck } = await import('/src/export.js');
    const deck = blankDeck();
    const items = deck.slides[0].items;
    items.push(textItem('Caption', 36, 8, 100, 25, 14));
    for (const y of [50, 220]) {
      for (let row = 0; row < 4; row++) {
        // The drawing order differs from the visual column order. One of
        // the labels also extends a little beyond its cell's boundary.
        for (const col of [0, 2, 1]) {
          const x = [30, 130, 380][col] + (row ? 0.2 : 0);
          const top = y + row * 22 + (col ? 0.1 : 0);
          const w = [100, 250, 60][col];
          items.push(shape('rect', 'Cell', x, top, w, 22, {
            stroke: '#132234', strokeWidth: 0.75,
            fill: row ? null : '#DDE8CA',
            text: row === 1 && col === 0 ? 'Value' : '',
            font: 'Arial', size: 11, bold: true,
          }));
          if (!row) {
            items.push(textItem(['ID', 'Description', 'Qty'][col],
              x + (col === 2 ? -3 : 1), top - 1, 80, 24, 10.5, {
                font: 'Arial', italic: true, inset: [5, 4, 5, 4],
              }));
          }
        }
      }
    }
    return exportDeck(deck);
  });
}

test('A pair of drawn grids becomes editable native tables without leftover shapes', async ({ page }) => {
  const fixture = await drawnTables(page);
  const result = await page.evaluate(async (parts) => {
    const { importDeck } = await import('/src/import.js');
    const { exportDeck } = await import('/src/export.js');
    const { duplicateSlides } = await import('/src/slide-clipboard.js');
    const { parse } = await import('/src/xml.js');
    const { updateText } = await import('/src/text.js');
    const loaded = importDeck(parts);
    const base = { ...loaded, parts, deck: structuredClone(loaded.deck) };
    const { source, items } = loaded.deck.slides[0];
    const tables = items.filter((o) => o.kind === 'table');
    const original = exportDeck(loaded.deck, base);
    const untouched = parse(original.xml[source]);
    updateText(tables[0].table.rows[2].cells[1], 'Updated');
    const slides = loaded.deck.slides;
    const [copy] = duplicateSlides(loaded.deck, new Set([slides[0].id]));
    copy.items = copy.items.filter((o) => o.kind !== 'table');
    slides.push(copy);
    const edited = exportDeck(loaded.deck, base);
    const reopened = importDeck({ ...parts, xml: { ...parts.xml, ...edited.xml } });
    const [caption, first, second] = reopened.deck.slides[0].items;
    const { rows } = first.table;
    return {
      repair: loaded.slidesToRepair.has(source),
      shapes: untouched.getElementsByTagNameNS('*', 'sp').length,
      tables: untouched.getElementsByTagNameNS('*', 'tbl').length,
      caption: caption.text,
      headings: rows[0].cells.map((c) => c.text),
      heading: rows[0].cells[2],
      value: rows[1].cells[0],
      updated: rows[2].cells[1],
      other: second.table.rows[2].cells[1].text,
      remaining: reopened.deck.slides[1].items.map((o) => o.text),
      repairAgain: reopened.slidesToRepair.size,
    };
  }, fixture);
  expect(result).toMatchObject({
    repair: true, shapes: 1, tables: 2, caption: 'Caption',
    headings: ['ID', 'Description', 'Qty'],
    heading: {
      fill: '#DDE8CA',
      borders: { left: { color: '#132234', width: 0.75 } },
      paragraphs: [{ runs: [{ font: 'Arial', size: 10.5, italic: true }] }],
    },
    value: { text: 'Value', paragraphs: [{ runs: [{ size: 11, bold: true }] }] },
    updated: { text: 'Updated', paragraphs: [{ runs: [{ size: 10.5 }] }] },
    other: '', remaining: ['Caption'], repairAgain: 0,
  });
  expect(result.heading.insets[0]).toBeCloseTo(2);
});

test('Incomplete grids, diagrams and shapes with interactions remain intact', async ({ page }) => {
  const fixture = await drawnTables(page);
  const results = await page.evaluate(async (parts) => {
    const { importDeck } = await import('/src/import.js');
    const { parse, serialize, children, desc, A, P } = await import('/src/xml.js');
    const source = 'ppt/slides/slide1.xml';
    const checks = [];
    for (const variant of ['incomplete', 'unlabelled', 'plain', 'link', 'locked', 'animated']) {
      const doc = parse(parts.xml[source]);
      const shapes = children(desc(doc, 'spTree'), 'sp');
      // Exercise only the first grid.
      for (const spare of shapes.slice(16)) spare.remove();
      if (variant === 'incomplete') shapes[15].remove();
      if (variant === 'unlabelled') shapes[2].remove();
      if (variant === 'plain') {
        for (const i of [1, 3, 5]) desc(shapes[i], 'solidFill').remove();
      }
      if (variant === 'link')
        desc(shapes[2], 'rPr').append(doc.createElementNS(A, 'a:hlinkClick'));
      if (variant === 'locked') {
        const lock = doc.createElementNS(A, 'a:spLocks');
        lock.setAttribute('noSelect', '1');
        desc(shapes[15], 'cNvSpPr').append(lock);
      }
      if (variant === 'animated')
        doc.documentElement.append(doc.createElementNS(P, 'p:timing'));
      const loaded = importDeck({ ...parts, xml: { ...parts.xml, [source]: serialize(doc) } });
      if (loaded.slidesToRepair.size || loaded.deck.slides[0].items.length !==
          children(desc(doc, 'spTree'), 'sp').length) checks.push(variant);
    }
    return checks;
  }, fixture);
  expect(results).toEqual([]);
});
