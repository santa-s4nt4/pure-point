import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { openFileWindow } from './document-window.js';

async function openTable(page, merged = false) {
  await page.goto('/');
  const parts = await page.evaluate(async (merged) => {
    const { blankDeck, shape } = await import('/src/model.js');
    const { exportDeck } = await import('/src/export.js');
    const { emu } = await import('/src/xml.js');
    const base = {
      font: 'Arial', eastAsianFont: 'Yu Gothic', size: 12, color: '#111111',
      bold: false, italic: false,
    };
    const deck = blankDeck();
    const rows = [['Name', 'Detail', 'Date'], ['', '', ''], ['', '', '']].map(
      (values, row) => ({
        height: emu(32),
        cells: values.map((text, col) => ({
          text, fill: row ? '#FFFFFF' : '#EEEEFF', align: 'ctr',
          spanX: merged && !row && !col ? 2 : 1, spanY: 1,
          skip: merged && !row && col === 1, insets: [4, 2, 4, 2],
          paragraphs: [{ base, align: 'left', runs: text ? [{ ...base, text }] : [] }],
        })),
      })
    );
    deck.slides[0].items.push(shape('table', 'Table', 55, 55, 360, 96, {
      table: { cols: [120, 160, 80].map(emu), rows },
    }));
    return exportDeck(deck).xml;
  }, merged);
  const bytes = zipSync(Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, strToU8(v)])));
  return openFileWindow(page, {
    name: 'table.pptx', buffer: Buffer.from(bytes),
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  });
}

const cell = (page, row, col) =>
  page.locator(`.artboard .ppt-cell[data-row="${row}"][data-col="${col}"]`);
const input = (page) => page.getByRole('textbox', { name: 'Table cell' });

test('Edit and format native cells, navigate, change grid dimensions and reopen a PPTX', async ({ page }, info) => {
  page = await openTable(page);
  await cell(page, 1, 0).dblclick();
  await expect(input(page)).toBeFocused();
  await page.keyboard.insertText('得意先');
  await page.getByRole('button', { name: 'Bold', exact: true }).click();
  await expect(input(page)).toBeFocused();
  await page.getByLabel('Size (pt)', { exact: true }).fill('16');
  await page.getByLabel('Size (pt)', { exact: true }).press('Enter');
  await page.locator('[data-action=alignright]').click();
  await input(page).press('Tab');
  await expect(cell(page, 1, 1).locator('.text-edit')).toBeFocused();
  await page.keyboard.insertText('A & B');
  await input(page).press('Shift+Tab');
  await expect(input(page)).toHaveText('得意先');
  await input(page).press('ControlOrMeta+Enter');
  await page.getByLabel('Vertical align').selectOption('b');
  const width = page.getByLabel('Column width (px)');
  await width.fill('290');
  await width.press('Enter');
  await page.getByText('Add row below', { exact: true }).click();
  await page.getByText('Add column right', { exact: true }).click();
  await expect(page.locator('.artboard .ppt-cell')).toHaveCount(16);
  await expect(cell(page, 1, 2)).toHaveText('A & B');
  await page.getByText('Delete column', { exact: true }).click();
  await page.getByText('Delete row', { exact: true }).click();
  await expect(page.locator('.artboard .ppt-cell')).toHaveCount(9);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.artboard .ppt-cell')).toHaveCount(12);
  const download = page.waitForEvent('download');
  await page.keyboard.press('ControlOrMeta+Shift+s');
  const file = info.outputPath('edited-table.pptx');
  await (await download).saveAs(file);
  const slide = strFromU8(unzipSync(await readFile(file))['ppt/slides/slide1.xml']);
  expect(slide.match(/<a:tbl>/g)).toHaveLength(1);
  expect(slide.match(/<a:tr\b/g)).toHaveLength(4);
  expect(slide).toContain('A &amp; B');
  const reopened = await openFileWindow(page, file);
  await expect(cell(reopened, 1, 0)).toHaveText('得意先');
  await expect(cell(reopened, 1, 1)).toHaveText('A & B');
  await expect(cell(reopened, 0, 0)).toHaveText('Name');
  await cell(reopened, 1, 0).click();
  await expect(reopened.getByLabel('Column width (px)')).toHaveValue('290');
  await expect(reopened.getByLabel('Vertical align')).toHaveValue('b');
  await expect(reopened.getByLabel('Size (pt)', { exact: true })).toHaveValue('16');
  for (const name of ['Bold', 'Align right'])
    await expect(reopened.locator('.segmented').getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('Tab skips merged slots, Escape cancels and a spreadsheet paste affects only its range', async ({ page }) => {
  page = await openTable(page, true);
  await cell(page, 0, 0).dblclick();
  await page.keyboard.press('Tab');
  await expect(cell(page, 0, 2).locator('.text-edit')).toBeFocused();
  await page.keyboard.insertText('discard');
  await input(page).press('Escape');
  await expect(cell(page, 0, 2)).toHaveText('Date');
  await expect(page.locator('[data-action=deleteTableRow]')).toHaveCount(0);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('F2');
  await expect(cell(page, 1, 1).locator('.text-edit')).toBeFocused();
  const paste = (text) => input(page).evaluate((node, text) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
  await paste('一\t二\r\n三\t四\r\n');
  await paste('x\ty\tz');
  await input(page).press('ControlOrMeta+Enter');
  for (const [r, c, value] of [[1, 0, ''], [1, 1, '一'], [1, 2, '二'], [2, 1, '三'], [2, 2, '四']])
    await expect(cell(page, r, c)).toHaveText(value);
});

test('Clicking a different cell commits wrapped text, grows just that row and keeps editing', async ({ page }) => {
  page = await openTable(page);
  const height = (row) => cell(page, row, 0).evaluate((node) => node.offsetHeight);
  const before = await height(1);
  await cell(page, 1, 2).dblclick();
  await page.keyboard.insertText('12345 67890 '.repeat(4));
  await cell(page, 1, 1).click();
  await expect(cell(page, 1, 1).locator('.text-edit')).toBeFocused();
  expect(await height(1)).toBeGreaterThan(before);
  expect(await height(0)).toEqual(before);
  expect(await height(2)).toEqual(before);
  expect(await cell(page, 1, 2).locator('.item-text').evaluate((n) =>
    n.scrollHeight <= n.clientHeight + 1)).toBe(true);
  await page.keyboard.insertText('Next');
  await input(page).press('ControlOrMeta+Enter');
  await expect(cell(page, 1, 1)).toHaveText('Next');
});
