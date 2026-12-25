import { test, expect } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import { openFileWindow } from './document-window.js';

async function openStyledDeck(page, { multiple = false, singleWeight = false } = {}) {
  await page.goto('/');
  const parts = await page.evaluate(async ({ multiple, singleWeight }) => {
    const { blankDeck, textItem } = await import('/src/model.js');
    const { exportDeck } = await import('/src/export.js');
    const deck = blankDeck();
    const object = textItem('主な機能Web', 80, 80, 360, 80, singleWeight ? 9 : 32, {
      font: 'Arial', eastAsianFont: singleWeight ? 'ＭＳ Ｐゴシック' : '游ゴシック', bold: true,
    });
    const base = { ...object };
    object.paragraphs = [{
      base,
      runs: [{ ...base, text: '主な機能' }, { ...base, text: 'Web', bold: !singleWeight, italic: true }],
    }];
    deck.slides[0].items.push(object);
    if (multiple)
      deck.slides[0].items.push(textItem('別の見出し', 80, 200, 360, 80, 24, {
        font: 'Arial', eastAsianFont: 'Yu Gothic Medium',
      }));
    return exportDeck(deck);
  }, { multiple, singleWeight });
  await page.addInitScript((parts) => {
    window.isTauri = true;
    const faces = [
      { family: 'Arial', full: 'Arial', style: 'Regular', postscript: 'ArialMT' },
      { family: 'Arial', full: 'Arial Bold', style: 'Bold', bold: true, postscript: 'Arial-BoldMT' },
      { family: 'MS PGothic', aliases: ['ＭＳ Ｐゴシック'], style: 'Regular', postscript: 'MS-PGothic' },
      ...['Regular', 'Medium', 'Bold'].map((style) => ({
        family: 'Yu Gothic', full: 'Yu Gothic ' + style, postscript: 'YuGothic-' + style,
        style, aliases: ['游ゴシック'], bold: style === 'Bold', weight: style === 'Medium' ? 0.2 : 0,
      })),
    ];
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: () => 1,
      async invoke(command, args) {
        if (command === 'system_fonts') return faces;
        if (command === 'open_document') return { path: 'styles.pptx', parts };
        if (command === 'save_document') {
          Object.assign(parts.xml, args.changes.xml);
          window.savedParts = parts;
          return 'styles.pptx';
        }
      },
    };
  }, parts);
  await page.reload();
  await expect(page.locator('#status')).toHaveText('Saved');
}

test('Style and Bold agree across Japanese and Latin runs, undo and PPTX save', async ({ page }) => {
  await openStyledDeck(page);
  const text = page.locator('.artboard .item-text');
  const style = page.getByLabel('Style', { exact: true });
  const bold = page.getByRole('button', { name: 'Bold', exact: true });
  await text.dblclick();
  await expect(style.locator('option:checked')).toHaveText('Bold');
  await style.selectOption({ label: 'Regular' });
  await expect(bold).toHaveAttribute('aria-pressed', 'false');
  await expect(text).toHaveCSS('font-weight', '400');
  const runs = text.locator('span[data-run-index]');
  await expect(runs).toHaveCount(2);
  for (const run of await runs.all()) {
    await expect(run).toHaveCSS('font-weight', '400');
    await expect(run).toHaveCSS('font-style', 'normal');
  }
  await expect(text.getByText('Web', { exact: true })).toHaveCSS('font-family', /Arial/);
  await page.keyboard.press('ControlOrMeta+Enter');
  await page.locator('.p-menu').click();
  await page.locator('.menu [data-action=undo]').click();
  await expect(style.locator('option:checked')).toHaveText('Bold');
  await expect(bold).toHaveAttribute('aria-pressed', 'true');
  await style.selectOption({ label: 'Medium' });
  await expect(style.locator('option:checked')).toHaveText('Medium');
  await style.selectOption({ label: 'Bold' });
  await bold.click();
  await expect(style.locator('option:checked')).toHaveText('Regular');
  await expect(text).toHaveCSS('font-weight', '400');
  await page.locator('.p-menu').click();
  await page.locator('[data-action=save]').click();
  await expect(page.locator('#status')).toHaveText('Saved');
  const saved = await page.evaluate(async () => {
    const { importDeck } = await import('/src/import.js');
    const { base, runs } = importDeck(window.savedParts).deck.slides[0].items[0].paragraphs[0];
    return {
      base: [base.bold, base.italic],
      runs: runs.map(({ font, eastAsianFont, bold, italic }) =>
        [font, eastAsianFont, bold, italic]
      ),
    };
  });
  expect(saved.base).toEqual([false, false]);
  expect(saved.runs).toEqual(Array(2).fill(['Arial', 'Yu Gothic', false, false]));
});

test('Single-weight fonts keep a distinct Bold style, including after a PPTX round trip', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
    // Exercise the native registration path even on runners without Office.
    FontFace.prototype.load = function () { return Promise.resolve(this); };
  });
  await openStyledDeck(page, { singleWeight: true });
  const text = page.locator('.artboard .item-text');
  const run = text.locator('[data-run-index]').first();
  const style = page.getByLabel('Style', { exact: true });
  await text.click();
  await expect(page.getByLabel('Font family', { exact: true })).toHaveValue('MS PGothic');
  await expect(style.locator('option:checked')).toHaveText('Bold');
  await expect(run).toHaveCSS('font-weight', '700');
  await expect(run).toHaveCSS('font-synthesis', 'style');
  await expect(run).toHaveCSS('-webkit-text-stroke-width', '0.225px');
  const latin = text.getByText('Web', { exact: true });
  await expect(latin).toHaveCSS('font-weight', '400');
  await expect(latin).toHaveCSS('-webkit-text-stroke-width', '0px');
  await style.selectOption({ label: 'Regular' });
  await expect(run).toHaveCSS('font-weight', '400');
  await expect(run).toHaveCSS('-webkit-text-stroke-width', '0px');
  await style.selectOption({ label: 'Bold' });
  await expect(latin).toHaveCSS('font-weight', '700');
  await expect(latin).toHaveCSS('-webkit-text-stroke-width', '0px');
  await page.locator('.p-menu').click();
  await page.locator('[data-action=save]').click();
  await expect(page.locator('#status')).toHaveText('Saved');
  const saved = await page.evaluate(async () => {
    const { importDeck } = await import('/src/import.js');
    const { deck } = importDeck(window.savedParts);
    const runs = deck.slides[0].items[0].paragraphs[0].runs;
    return runs.map(({ font, eastAsianFont, bold }) => [font, eastAsianFont, bold]);
  });
  expect(saved).toEqual(Array(2).fill(['Arial', 'MS PGothic', true]));
});

test('Design uses installed faces for multiple text boxes and keeps Japanese and Latin font slots separate', async ({ page }) => {
  await openStyledDeck(page, { multiple: true });
  const boxes = page.locator('.artboard > .scene > [data-id]');
  await boxes.first().click();
  await boxes.last().click({ modifiers: ['Shift'] });
  const style = page.getByLabel('Style', { exact: true });
  await expect(style.locator('option:checked')).toHaveText('Mixed');
  await style.selectOption({ label: 'Bold' });
  await expect(style.locator('option:checked')).toHaveText('Bold');
  for (const box of await boxes.all())
    await expect(box.locator('.item-text')).toHaveCSS('font-weight', '700');
  await style.selectOption({ label: 'Regular' });
  await expect(style.locator('option:checked')).toHaveText('Regular');
  for (const box of await boxes.all())
    await expect(box.locator('.item-text')).toHaveCSS('font-weight', '400');
  await expect(boxes.first().locator('.item-text')).toHaveCSS('font-size', '32px');
  await expect(boxes.last().locator('.item-text')).toHaveCSS('font-size', '24px');
  await expect(boxes.first().getByText('Web', { exact: true })).toHaveCSS('font-family', /Arial/);
  await page.locator('.p-menu').click();
  await page.locator('[data-action=save]').click();
  await expect(page.locator('#status')).toHaveText('Saved');
  const saved = await page.evaluate(async () => {
    const { importDeck } = await import('/src/import.js');
    return importDeck(window.savedParts).deck.slides[0].items.flatMap((object) =>
      object.paragraphs.flatMap((paragraph) => paragraph.runs.map((run) =>
        [run.font, run.eastAsianFont, run.bold, run.italic])));
  });
  expect(saved).toEqual(Array(3).fill(['Arial', 'Yu Gothic', false, false]));
});

test('Point text fits font size changes until its frame is manually resized', async ({ page }, info) => {
  await page.goto('/');
  const board = page.locator('.artboard');
  const frame = board.locator('.item[data-id]');
  const editor = page.getByRole('textbox', { name: 'Slide text' });
  const setSize = async (value) => {
    const field = page.getByLabel('Size (pt)', { exact: true });
    await field.fill(String(value));
    await field.press('Enter');
  };
  await board.dblclick({ position: { x: 320, y: 110 } });
  await page.keyboard.insertText('Sample text');
  await editor.press('Enter');
  await page.keyboard.insertText('二行目');
  await page.locator('[data-action="alignright"]').click();
  const initial = await frame.boundingBox();
  await setSize(32);
  await expect(editor).toBeFocused();
  const grown = await frame.boundingBox();
  expect(grown.width / initial.width).toBeCloseTo(2, 1);
  expect(grown.height / initial.height).toBeCloseTo(2, 1);
  expect(grown.x + grown.width).toBeCloseTo(initial.x + initial.width, 0);
  await editor.press('ControlOrMeta+Enter');
  expect(await frame.boundingBox()).toEqual(grown);
  await setSize(8);
  const shrunk = await frame.boundingBox();
  expect(shrunk.width / initial.width).toBeCloseTo(0.5, 1);
  expect(shrunk.height / initial.height).toBeCloseTo(0.5, 1);
  expect(shrunk.x + shrunk.width).toBeCloseTo(initial.x + initial.width, 0);

  const height = page.getByLabel('Height (px)', { exact: true });
  await height.fill('120');
  await height.press('Enter');
  const fixed = await frame.boundingBox();
  await setSize(24);
  expect(await frame.boundingBox()).toEqual(fixed);

  const download = page.waitForEvent('download');
  await page.keyboard.press('ControlOrMeta+Shift+s');
  const path = info.outputPath('fixed-text.pptx');
  await (await download).saveAs(path);
  page = await openFileWindow(page, path);
  const reopened = page.locator('.artboard .item[data-id]');
  await reopened.click();
  const saved = await reopened.boundingBox();
  await setSize(12);
  expect(await reopened.boundingBox()).toEqual(saved);
});

test('Design changes apply immediately and preserve the live text selection', async ({
  page,
}, info) => {
  await page.goto('/');
  const board = page.locator('.artboard');
  const input = page.getByRole('textbox', { name: 'Slide text' });
  const frame = board.locator('.item[data-id]');
  const layoutGrid = page.getByRole('heading', { name: 'Layout grid' });
  const snapPanel = page.getByRole('heading', { name: 'Alignment', exact: true });
  await expect(layoutGrid).toBeVisible();

  await board.dblclick({ position: { x: 120, y: 130 } });
  await page.keyboard.insertText('Hello world');
  await expect(layoutGrid).toHaveCount(0);
  await expect(snapPanel).toHaveCount(0);
  await input.evaluate((node) => {
    const text = document.createTreeWalker(node, NodeFilter.SHOW_TEXT).nextNode();
    getSelection().setBaseAndExtent(text, 0, text, 5);
  });
  const expectEditing = async () => {
    await expect(input).toBeFocused();
    expect(await input.evaluate(() => getSelection().toString())).toBe('Hello');
    await expect(input).toHaveText('Hello world');
  };
  await page.getByRole('button', { name: 'Bold', exact: true }).click();
  await expectEditing();
  await expect(input).toHaveCSS('font-weight', '700');

  const setNumber = async (name, value) => {
    const field = page.getByLabel(name, { exact: true });
    await field.fill(value);
    await field.press('Enter');
    await expectEditing();
  };
  await setNumber('X (px)', '350');
  expect(await frame.evaluate((node) => node.style.left)).toBe('175px');
  await setNumber('Rotation (°)', '30');
  expect(await frame.evaluate((node) => node.style.transform)).toContain('rotate(-30deg)');

  await page.getByRole('button', { name: 'Text color', exact: true }).click();
  const hex = page.getByRole('textbox', { name: 'Hex color' });
  await hex.fill('F2324E');
  await hex.press('Enter');
  await expectEditing();
  await expect(input).toHaveCSS('color', 'rgb(242, 50, 78)');

  await input.press('ControlOrMeta+Enter');
  await expect(input).toHaveCount(0);
  const download = page.waitForEvent('download');
  await page.keyboard.press('ControlOrMeta+Shift+s');
  const path = info.outputPath('design-rotation.pptx');
  await (await download).saveAs(path);
  page = await openFileWindow(page, path);
  const reopened = page.locator('.artboard .item[data-id]');
  expect(await reopened.evaluate((node) => node.style.transform)).toContain('rotate(-30deg)');
  await expect(reopened).toHaveText('Hello world');
});

test('Design applies common text and paint properties to an applicable mixed selection', async ({ page }, info) => {
  await page.goto('/');
  const parts = await page.evaluate(async () => {
    const { blankDeck, shape, textItem } = await import('/src/model.js');
    const { exportDeck } = await import('/src/export.js');
    const deck = blankDeck();
    deck.slides[0].items.push(
      textItem('First', 70, 75, 135, 50, 16, { font: 'Arial', italic: true, color: '#221155' }),
      shape('rect', 'Labeled shape', 360, 75, 150, 65, {
        text: 'Second', font: 'Times New Roman', size: 28, bold: true,
        color: '#884455', fill: '#AA3355', stroke: '#634166', strokeWidth: 3,
      }),
      shape('ellipse', 'Ellipse', 660, 75, 150, 65, {
        fill: '#66BFA0', stroke: '#003344', strokeWidth: 6,
      }),
      textItem('Unselected', 660, 320, 160, 50, 20, { font: 'Menlo', color: '#555555' })
    );
    return exportDeck(deck).xml;
  });
  page = await openFileWindow(page, {
    name: 'mixed-design.pptx',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    buffer: Buffer.from(zipSync(Object.fromEntries(
      Object.entries(parts).map(([path, xml]) => [path, strToU8(xml)])
    ))),
  });
  const items = page.locator('.artboard > .scene > [data-id]');
  for (let index = 0; index < 3; index++)
    await items.nth(index).click({ modifiers: index ? ['Shift'] : [] });
  const first = items.nth(0).locator('.item-text');
  const second = items.nth(1).locator('.item-text');
  const unselected = items.nth(3).locator('.item-text');
  const font = page.getByLabel('Font family', { exact: true });
  const size = page.getByRole('spinbutton', { name: 'Size (pt)', exact: true });
  await expect(font).toHaveValue('');
  await expect(size).toHaveAttribute('placeholder', 'Mixed');

  const style = page.getByLabel('Style', { exact: true });
  await expect(style.locator('option:checked')).toHaveText('Mixed');
  await style.selectOption({ label: 'Bold' });
  await expect(style.locator('option:checked')).toHaveText('Bold');
  await expect(first).toHaveCSS('font-family', /Arial/);
  await expect(second).toHaveCSS('font-family', /Times New Roman/);
  await expect(first).toHaveCSS('font-weight', '700');
  await expect(first).toHaveCSS('font-style', 'normal');
  await expect(second).toHaveCSS('font-weight', '700');
  await expect(unselected).toHaveCSS('font-weight', '400');
  await style.selectOption({ label: 'Regular' });
  await expect(style.locator('option:checked')).toHaveText('Regular');
  await expect(first).toHaveCSS('font-weight', '400');
  await expect(second).toHaveCSS('font-weight', '400');
  await page.locator('.p-menu').focus();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(style.locator('option:checked')).toHaveText('Bold');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(style.locator('option:checked')).toHaveText('Mixed');

  await font.selectOption('Georgia');
  await expect(first).toHaveCSS('font-family', /Georgia/);
  await expect(second).toHaveCSS('font-family', /Georgia/);
  await expect(unselected).toHaveCSS('font-family', /Menlo/);

  await size.fill('24');
  await size.press('Enter');
  await expect(first).toHaveCSS('font-size', '24px');
  await expect(second).toHaveCSS('font-size', '24px');
  await expect(first).toHaveCSS('font-style', 'italic');
  await expect(second).toHaveCSS('font-weight', '700');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(size).toHaveAttribute('placeholder', 'Mixed');
  await expect(first).toHaveCSS('font-size', '16px');
  await expect(second).toHaveCSS('font-size', '28px');
  await expect(first).toHaveCSS('font-family', /Georgia/);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(first).toHaveCSS('font-size', '24px');
  await style.selectOption({ label: 'Bold Italic' });
  await expect(style.locator('option:checked')).toHaveText('Bold Italic');

  const setColor = async (label, hex) => {
    const swatch = page.getByRole('button', { name: label, exact: true });
    await expect(swatch).toContainText('Mixed');
    await swatch.click();
    const value = page.getByLabel('Hex color', { exact: true });
    await value.fill('');
    await value.fill(hex);
    await value.press('Enter');
    await expect(swatch).toContainText(hex);
  };
  await setColor('Text color', 'B02044');
  await expect(first).toHaveCSS('color', 'rgb(176, 32, 68)');
  await expect(second).toHaveCSS('color', 'rgb(176, 32, 68)');
  await expect(unselected).toHaveCSS('color', 'rgb(85, 85, 85)');
  await setColor('Fill', '66BFA0');
  await setColor('Stroke color', '0A4B8C');
  const geometry = (index) => items.nth(index).locator('.geometry [stroke-width]').first();
  await expect(geometry(1)).toHaveAttribute('stroke', '#0A4B8C');
  await expect(geometry(2)).toHaveAttribute('stroke', '#0A4B8C');
  await expect(geometry(1)).toHaveAttribute('stroke-width', '3');
  await expect(geometry(2)).toHaveAttribute('stroke-width', '6');
  // One undo restores both original strokes while retaining the shared fill.
  await page.locator('.p-menu').focus();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(geometry(1)).toHaveAttribute('stroke', '#634166');
  await expect(geometry(2)).toHaveAttribute('stroke', '#003344');
  await expect(page.getByRole('button', { name: 'Fill', exact: true })).toContainText('66BFA0');

  await page.keyboard.press('ControlOrMeta+Shift+z');
  const download = page.waitForEvent('download');
  await page.keyboard.press('ControlOrMeta+Shift+s');
  const path = info.outputPath('mixed-design-edited.pptx');
  await (await download).saveAs(path);
  page = await openFileWindow(page, path);
  const reopened = page.locator('.artboard > .scene > [data-id]');
  await expect(reopened.nth(0).locator('.item-text')).toHaveCSS('font-size', '24px');
  await expect(reopened.nth(0).locator('.item-text')).toHaveCSS('font-weight', '700');
  await expect(reopened.nth(1).locator('.item-text')).toHaveCSS('font-style', 'italic');
  await expect(reopened.nth(1).locator('.item-text')).toHaveCSS('font-family', /Georgia/);
  await expect(reopened.nth(1).locator('.geometry [stroke-width]').first()).toHaveAttribute('stroke', '#0A4B8C');
  await expect(reopened.nth(2).locator('.geometry [stroke-width]').first()).toHaveAttribute('stroke-width', '6');
});
