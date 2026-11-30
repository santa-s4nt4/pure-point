import { openFileWindow } from './document-window.js';
import { test, expect } from '@playwright/test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { readFile } from 'node:fs/promises';

async function openRichText(page, customParagraphs = null) {
  await page.goto('/');
  const parts = await page.evaluate(async (customParagraphs) => {
    const { blankDeck, textItem } = await import('/src/model.js');
    const { exportDeck } = await import('/src/export.js');
    const deck = blankDeck(),
      path = 'ppt/slides/slide1.xml';
    deck.slides[0].items.push(textItem('original', 50, 40, 430, 150, 32));
    const { xml } = exportDeck(deck);
    const paragraphs = customParagraphs || [
      '<a:p><a:pPr algn="ctr"><a:defRPr sz="3200"/></a:pPr><a:r><a:rPr sz="1200"/><a:t>Light</a:t></a:r><a:r><a:rPr sz="900" b="1"/><a:t>Small</a:t></a:r></a:p>',
      '<a:p><a:endParaRPr sz="1100" u="sng"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:highlight><a:srgbClr val="263880"/></a:highlight></a:endParaRPr></a:p>',
      '<a:p><a:pPr algn="ctr"/><a:r><a:rPr sz="1000"/><a:t>Final</a:t></a:r></a:p>',
    ];
    xml[path] = xml[path].replace(
      /<p:txBody>[\s\S]*?<\/p:txBody>/,
      '<p:txBody><a:bodyPr wrap="none" anchor="ctr"><a:spAutoFit/></a:bodyPr><a:lstStyle/>' +
        paragraphs.join('') +
        '</p:txBody>'
    );
    return xml;
  }, customParagraphs);
  const bytes = zipSync(
    Object.fromEntries(
      Object.entries(parts).map(([name, contents]) => [name, strToU8(contents)])
    )
  );
  page = await openFileWindow(page, {
    name: 'Rich.pptx',
    mimeType:
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    buffer: Buffer.from(bytes),
  });
  const frame = page.locator('.artboard .item[data-id]').first();
  await expect(frame).toBeVisible();
  return page;
}

test('Entering a centered PowerPoint auto-fit frame preserves glyph positions and uses a run-sized caret', async ({
  page,
}) => {
  page = await openRichText(page);
  const frame = page.locator('.artboard .item[data-id]').first();
  const glyph = frame.locator('span').filter({ hasText: /^Final$/ });
  const original = await glyph.boundingBox(),
    bounds = await frame.boundingBox();
  await frame.click();
  await page.keyboard.press('Enter');
  const editor = page.getByRole('textbox', { name: 'Slide text' });
  await expect(editor).toBeFocused();
  expect(await frame.boundingBox()).toEqual(bounds);
  expect(await glyph.boundingBox()).toEqual(original);
  const caret = await editor.evaluate(() => {
    const s = getSelection();
    return {
      text: s.anchorNode.textContent,
      type: s.anchorNode.nodeType,
      offset: s.anchorOffset,
      height: s.getRangeAt(0).getBoundingClientRect().height,
    };
  });
  expect(caret).toMatchObject({ text: 'Final', type: 3, offset: 5 });
  expect(caret.height).toBeGreaterThan(0);
  expect(Math.abs(caret.height - original.height)).toBeLessThan(2);
  // A blank row and the beginning of the next row share a flattened text
  // offset. Changing tracking in the inspector must restore each correctly.
  for (const [index, tracking] of [
    [1, '1.1'],
    [2, '1.2'],
  ]) {
    await editor.evaluate((n, i) => {
      const line = n.querySelector('[data-paragraph="' + i + '"]');
      getSelection().collapse(
        line.querySelector('span')?.firstChild || line,
        0
      );
    }, index);
    const field = page.getByLabel('Letter spacing (pt)');
    await field.fill(tracking);
    await field.press('Enter');
    await expect(editor).toBeFocused();
    expect(
      await editor.evaluate(() => {
        const s = getSelection(),
          node = s.anchorNode;
        return [
          (node.nodeType === 3 ? node.parentElement : node).closest(
            '[data-paragraph]'
          )?.dataset.paragraph,
          s.anchorOffset,
        ];
      })
    ).toEqual([String(index), 0]);
  }
});

test('Typing into a decorated empty paragraph highlights just the live glyph', async ({
  page,
}) => {
  page = await openRichText(page);
  const frame = page.locator('.artboard .item[data-id]').first();
  const row = frame.locator('[data-paragraph="1"]');
  await expect(row).toHaveText('');
  await row.dblclick({ force: true });
  await expect(page.getByRole('textbox', { name: 'Slide text' })).toBeFocused();
  const paint = () =>
    row.evaluate((line) => {
      const decorated = [...line.querySelectorAll('span')].find(
        (n) => getComputedStyle(n).backgroundColor === 'rgb(38, 56, 128)'
      );
      return {
        background: getComputedStyle(line).backgroundColor,
        text: decorated?.textContent || '',
        color: decorated && getComputedStyle(decorated).color,
        width: decorated?.getBoundingClientRect().width || 0,
        underlined: decorated?.style.textDecorationLine === 'underline',
      };
    });
  expect(await paint()).toMatchObject({
    background: 'rgba(0, 0, 0, 0)',
    width: 0,
  });
  await page.keyboard.insertText('字');
  const glyph = await paint();
  expect(glyph).toMatchObject({
    text: '字',
    color: 'rgb(255, 255, 255)',
    underlined: true,
    background: 'rgba(0, 0, 0, 0)',
  });
  expect(glyph.width).toBeGreaterThan(0);
  expect(glyph.width).toBeLessThan((await row.boundingBox()).width / 2);
  await page.keyboard.press('ControlOrMeta+z');
  expect(await paint()).toMatchObject({ text: '', width: 0 });
  await page.keyboard.press('ControlOrMeta+Shift+z');
  expect(await paint()).toMatchObject({ text: '字', underlined: true });
  await page.keyboard.press('ControlOrMeta+Enter');
  expect(await paint()).toMatchObject({ text: '字', underlined: true });
});

test('Edits at different positions keep the original PowerPoint run boundaries and fonts', async ({
  page,
}, info) => {
  page = await openRichText(page);
  const frame = page.locator('.artboard .item[data-id]').first();
  await frame.dblclick();
  const editor = page.getByRole('textbox', { name: 'Slide text' });
  const runs = editor.locator('[data-paragraph="0"] span');
  for (const [i, character] of [
    [0, 'A'],
    [1, 'B'],
  ]) {
    await runs
      .nth(i)
      .evaluate((span) => getSelection().collapse(span.firstChild, 2));
    await page.keyboard.insertText(character);
  }
  await editor.press('ControlOrMeta+Enter');
  await expect(frame.locator('[data-paragraph="0"] span')).toHaveText([
    'LiAght',
    'SmBall',
  ]);
  const download = page.waitForEvent('download');
  await page.locator('.p-menu').click();
  await page.locator('.menu [data-action=saveAs]').click();
  const path = info.outputPath('edits.pptx');
  await (await download).saveAs(path);
  const xml = strFromU8(
    unzipSync(await readFile(path))['ppt/slides/slide1.xml']
  );
  const saved = await page.evaluate((xml) => {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const p = doc.getElementsByTagNameNS('*', 'p')[0];
    return [...p.getElementsByTagNameNS('*', 'r')].map((r) => [
      r.textContent,
      r.getElementsByTagNameNS('*', 'rPr')[0].getAttribute('sz'),
    ]);
  }, xml);
  expect(saved).toEqual([
    ['LiAght', '1200'],
    ['SmBall', '900'],
  ]);
});

test('Deleting a PowerPoint soft break collapses its line immediately and keeps joined runs on commit', async ({
  page,
}) => {
  page = await openRichText(page, [
    '<a:p><a:pPr algn="ctr"><a:defRPr sz="1800"/></a:pPr><a:r><a:t>First</a:t></a:r><a:br/><a:r><a:t>Second</a:t></a:r></a:p>',
    '<a:p><a:pPr algn="r"/><a:r><a:rPr sz="1200" b="1"/><a:t>Third</a:t></a:r></a:p>',
  ]);
  const frame = page.locator('.artboard .item[data-id]');
  const first = frame.locator('[data-paragraph="0"]');
  const secondRun = first.locator('span').filter({ hasText: /^Second$/ });
  const third = frame.locator('span').filter({ hasText: /^Third$/ });
  const height = (await first.boundingBox()).height;
  const placeAt = (run, end) => run.evaluate((span, end) => {
    const node = span.firstChild;
    getSelection().collapse(node, end ? node.length : 0);
  }, end);
  await secondRun.dblclick();
  await placeAt(secondRun, false);
  await page.keyboard.press('Backspace');
  expect((await first.boundingBox()).height).toBeCloseTo(height / 2, 1);
  await page.keyboard.press('ControlOrMeta+z');
  expect((await first.boundingBox()).height).toBeCloseTo(height, 1);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  expect((await first.boundingBox()).height).toBeCloseTo(height / 2, 1);
  await placeAt(secondRun, true);
  await page.keyboard.press('Delete');
  await expect(frame.locator('[data-paragraph]')).toHaveCount(1);
  await expect(first).toHaveText('FirstSecondThird');
  const live = await third.boundingBox();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(third).toHaveCSS('font-weight', '700');
  expect(await third.boundingBox()).toEqual(live);
  // A caret stop after Shift+Enter must not add a second soft break on save.
  await third.dblclick();
  await placeAt(third, true);
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.press('ControlOrMeta+Enter');
  expect(await first.textContent()).toBe('FirstSecondThird\n');
});

test('Point-text typing and deletion preserve the selected horizontal anchor until and after blur', async ({
  page,
}) => {
  await page.goto('/');
  const board = page.locator('.artboard');
  const editor = page.getByRole('textbox', { name: 'Slide text' });
  const frame = board.locator('.item[data-id]');
  await board.dblclick({ position: { x: 180, y: 160 } });
  await page.keyboard.insertText('編集');
  await editor.press('ControlOrMeta+Enter');
  for (const [align, fraction] of [['left', 0], ['center', 0.5], ['right', 1]]) {
    await frame.click();
    await page.locator('[data-action="align' + align + '"]').click();
    const anchor = async () => {
      const rect = await frame.boundingBox();
      return rect.x + rect.width * fraction;
    };
    const start = await anchor();
    await frame.dblclick();
    await editor.evaluate((node) => {
      const text = node.firstElementChild.firstChild;
      getSelection().collapse(text, text.length);
    });
    await page.keyboard.insertText(' ABCDE');
    expect(Math.abs(await anchor() - start)).toBeLessThan(0.1);
    await editor.press('Backspace');
    expect(Math.abs(await anchor() - start)).toBeLessThan(0.1);
    const live = await frame.boundingBox();
    await board.click({ position: { x: 20, y: 20 } });
    expect(await frame.boundingBox()).toEqual(live);
  }
});
