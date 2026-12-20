import { openFileWindow } from './document-window.js';
import { expect, test } from '@playwright/test';

test('Copy and paste selected objects and groups across slides as one undoable edit', async ({
  page,
}) => {
  await page.goto('/');
  const art = page.locator('.artboard'),
    items = art.locator('.scene > .item[data-id]');
  for (const [label, x] of [
    ['Left', 65],
    ['Right', 180],
  ]) {
    await art.dblclick({ position: { x, y: 65 } });
    const editor = page.getByRole('textbox', { name: 'Slide text' });
    await editor.fill(label);
    await editor.press('ControlOrMeta+Enter');
  }
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+c');
  await page.keyboard.press('ControlOrMeta+v');
  await expect(items).toHaveCount(4);
  expect(await items.locator('.item-text').allTextContents()).toEqual([
    'Left',
    'Right',
    'Left',
    'Right',
  ]);
  expect(
    new Set(await items.evaluateAll((nodes) => nodes.map((n) => n.dataset.id)))
      .size
  ).toBe(4);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(items).toHaveCount(2);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+g');
  await page.keyboard.press('ControlOrMeta+c');
  await page.locator('.rail [data-action=addSlide]').click();
  await page.getByRole('button', { name: 'header title', exact: true }).click();
  await expect(page.locator('#slide-counter')).toHaveText('Slide 2 / 2');
  await page.keyboard.press('ControlOrMeta+v');
  const group = art.locator('.item:has(> .group-content)');
  await expect(
    art.locator('.item-text').filter({ hasText: 'Right' })
  ).toBeVisible();
  await expect(items).toHaveCount(2);
  await page.keyboard.press('ControlOrMeta+Shift+g');
  await expect(items).toHaveCount(3);
  await expect(group).toHaveCount(0);
});

test('Layer and canvas menus copy objects and text editing uses the text clipboard', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  const art = page.locator('.artboard'),
    items = art.locator('.scene > .item[data-id]');
  await art.dblclick({ position: { x: 65, y: 65 } });
  const editor = page.getByRole('textbox', { name: 'Slide text' });
  await editor.fill('Original');
  await editor.press('ControlOrMeta+Enter');
  await page.locator('[data-action=layers]').click();
  await page.locator('.layer-row').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Copy/ }).click();
  await art.click({ button: 'right', position: { x: 300, y: 110 } });
  await page.getByRole('menuitem', { name: /^Paste/ }).click();
  await expect(items).toHaveCount(2);
  await items.last().dblclick();
  await editor.press('ControlOrMeta+a');
  await editor.press('ControlOrMeta+c');
  await editor.press('ArrowRight');
  await editor.press('ControlOrMeta+v');
  await editor.press('ControlOrMeta+Enter');
  await expect(items).toHaveCount(2);
  await expect(items.last().locator('.item-text')).toHaveText(
    'OriginalOriginal'
  );
  await page.keyboard.press('ControlOrMeta+v');
  await expect(items).toHaveCount(3);
  await expect(items.last().locator('.item-text')).toHaveText('Original');
});

test('System text and screenshots paste as editable, undoable slide objects and survive saving', async ({
  page,
  context,
}, info) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  const board = page.locator('.artboard');
  const text = board.locator('.item-text');
  const image = board.locator('.image-clip img');
  const lines = '発表のメモ 🎤\nSecond line · résumé';
  await board.click({ position: { x: 60, y: 50 } });
  await page.evaluate((s) => navigator.clipboard.writeText(s), lines);
  await page.keyboard.press('ControlOrMeta+v');
  await expect(text).toBeVisible();
  expect(await text.innerText()).toBe(lines);
  await expect(page.getByLabel('Font family', { exact: true })).toHaveValue(
    'Yu Gothic'
  );
  await expect(page.getByLabel('Size (pt)', { exact: true })).toHaveValue('16');
  await expect(board.locator('.select-box')).toHaveCount(1);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(text).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(text).toHaveText(lines, { useInnerText: true });

  // An external screenshot replaces a previously copied pure-point object.
  await board.locator('.item[data-id]').click();
  await page.keyboard.press('ControlOrMeta+c');
  const png = await page.screenshot({
    clip: { x: 10, y: 50, width: 85, height: 40 },
  });
  await page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const blob = new Blob([bytes], { type: 'image/png' });
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  }, png.toString('base64'));
  await page.keyboard.press('ControlOrMeta+v');
  await expect(image).toBeVisible();
  await expect(text).toHaveCount(1);
  await expect(board.locator('.select-box')).toHaveCount(1);
  await expect
    .poll(() => image.evaluate((n) => [n.naturalWidth, n.naturalHeight]))
    .toEqual([85, 40]);
  const imageData = await image.getAttribute('src');
  expect(imageData).toMatch(/^data:image\/png;base64,/);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(image).toHaveCount(0);
  await expect(text).toHaveCount(1);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(image).toBeVisible();

  const output = info.outputPath('clipboard.pptx');
  const saved = page.waitForEvent('download');
  await page.keyboard.press('ControlOrMeta+Shift+s');
  await (await saved).saveAs(output);
  await expect(page.locator('#status')).toHaveText('Saved');
  await page.locator('.p-menu').click();
  page = await openFileWindow(page, output, () =>
    page.getByRole('menuitem', { name: /Open presentation/ }).click()
  );
  await expect(page.locator('.doc-name')).toHaveText('clipboard.pptx');
  await expect(page.locator('.artboard .item-text')).toHaveText(lines, {
    useInnerText: true,
  });
  await expect(page.locator('.artboard .image-clip img')).toHaveAttribute(
    'src',
    imageData
  );
});

test('Canvas Paste reads the current system clipboard before the first object copy', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  await page.evaluate(() =>
    navigator.clipboard.writeText('An external caption')
  );
  const board = page.locator('.artboard');
  await board.click({ button: 'right', position: { x: 120, y: 55 } });
  const paste = page.getByRole('menuitem', { name: /^Paste/ });
  await expect(paste).toBeVisible();
  await paste.click();
  await expect(board.locator('.item-text')).toHaveText('An external caption');
});

test('Copying a picture or slide puts its pixels on the clipboard and pastes editable content internally', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  const picker = page.waitForEvent('filechooser');
  await page.locator('[data-action=tool-image]').click();
  await (await picker).setFiles('tests/fixtures/image.png');
  const images = page.locator('.artboard .image-clip img');
  await expect(images).toHaveCount(1);

  const pixels = await images.evaluate((img) => {
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    return Array.from(ctx.getImageData(80, 45, 1, 1).data);
  });
  async function checkImage(width, height, centers = [pixels]) {
    // Read through the system clipboard, as another app would.
    await expect.poll(() => page.evaluate(async (count) => {
      const [item] = await navigator.clipboard.read();
      if (!item.types.includes('image/png')) return null;
      const image = await createImageBitmap(await item.getType('image/png'));
      const c = document.createElement('canvas');
      c.width = image.width;
      c.height = image.height;
      const ctx = c.getContext('2d');
      ctx.drawImage(image, 0, 0);
      return [image.width, image.height, ...Array.from({ length: count }, (_, i) =>
        Array.from(ctx.getImageData(image.width / 2, image.height * (i + 0.5) / count, 1, 1).data)
      )];
    }, centers.length)).toEqual([width, height, ...centers]);
  }

  await page.keyboard.press('ControlOrMeta+c');
  await checkImage(160, 90);
  await page.keyboard.press('ControlOrMeta+v');
  await expect(images).toHaveCount(2);
  expect(await images.nth(1).getAttribute('src')).toBe(await images.first().getAttribute('src'));
  await page.keyboard.press('ControlOrMeta+z');

  const slides = page.locator('.rail .select-slide');
  await slides.first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Copy/ }).click();
  await checkImage(1920, 1080);
  await page.keyboard.press('ControlOrMeta+v');
  await expect(slides).toHaveCount(2);
  await expect(images).toHaveCount(1);
  await expect(images.first()).toHaveJSProperty('naturalWidth', 160);
  await images.locator('../..').click();
  await page.keyboard.press('Delete');
  await expect(images).toHaveCount(0);
  await slides.first().click();
  await slides.last().click({ modifiers: ['Shift'] });
  await page.keyboard.press('ControlOrMeta+c');
  await checkImage(1920, 2160, [pixels, [255, 255, 255, 255]]);
  await page.keyboard.press('ControlOrMeta+v');
  await expect(slides).toHaveCount(4);
});

test('Slide menu paste recovers when PNG publication replaces the clipboard during read', async ({ page }) => {
  await page.goto('/');
  const slide = page.locator('.rail .select-slide').first();
  await slide.click({ button: 'right' });
  await page.evaluate(() => {
    let finish, html;
    const pending = new Promise(resolve => { finish = resolve; });
    Object.defineProperty(navigator, 'clipboard', { value: {
      async write([item]) {
        html = item.getType('text/html');
        await pending;
      },
      async read() {
        if (finish) {
          finish();
          finish = null;
          throw new DOMException('Clipboard changed', 'NotFoundError');
        }
        return [{
          types: ['image/png', 'text/html'],
          getType(type) {
            if (type !== 'text/html') throw Error('Unexpected PNG read');
            return html;
          },
        }];
      },
    } });
  });
  await page.getByRole('menuitem', { name: /Copy slides/ }).click();
  await slide.click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Paste slides/ }).click();
  await expect(page.locator('.rail .select-slide')).toHaveCount(2);
});

test('Slide rasterization under the desktop CSP keeps text, master artwork and readable images when another preview is damaged', async ({
  page,
}) => {
  const { readFile } = await import('node:fs/promises');
  const config = JSON.parse(await readFile('src-tauri/tauri.conf.json', 'utf8'));
  const url = 'http://127.0.0.1:31987/native-picture';
  await page.route(url, (route) => route.fulfill({
    path: 'tests/fixtures/clipboard-colors.png',
    headers: {
      'Content-Type': 'image/png',
      'Access-Control-Allow-Origin': '*',
      'Content-Security-Policy': "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
    },
  }));
  await page.goto('/');
  const result = await page.evaluate(async ({ url, csp }) => {
    const { prepareClipboardImage } = await import('/src/clipboard-image.js');
    const { blankDeck, shape, textItem } = await import('/src/model.js');
    const policy = document.createElement('meta');
    policy.httpEquiv = 'Content-Security-Policy';
    policy.content = csp;
    document.head.append(policy);
    const deck = blankDeck();
    deck.w = 160;
    deck.h = 100;
    const slide = deck.slides[0];
    slide.bg = '#E4ECF4';
    slide.back = [shape('rect', 'Master artwork', 10, 8, 130, 36, { fill: '#116A75' })];
    const broken = shape('image', 'Damaged preview', 4, 65, 10, 10, { asset: 'bad' });
    const picture = shape('image', 'Photo', 80, 55, 60, 35, { asset: 'photo', flipH: true });
    const fallback = shape('image', 'Picture with a raster fallback', 25, 60, 40, 20, {
      asset: 'bad', fallbackAsset: 'photo',
    });
    slide.items = [
      textItem('Bitmap', 15, 9, 110, 35, 24, { font: 'Arial', color: '#FA812E', bold: true }),
      broken, fallback, picture,
    ];
    const media = { assets: {
      bad: 'data:image/png;base64,AAAA',
      photo: { token: 'native-picture', url },
    } };
    const render = prepareClipboardImage({ slides: [slide], media }, deck);
    const image = await createImageBitmap(await render());
    const c = document.createElement('canvas');
    c.width = image.width;
    c.height = image.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(image, 0, 0);
    image.close();
    const rgba = (x, y) => [...ctx.getImageData(x, y, 1, 1).data];
    const samples = [[4, 4], [270, 80], [15, 140], [60, 125], [180, 130], [260, 165]].map(([x, y]) => rgba(x, y));
    const glyphs = ctx.getImageData(28, 18, 200, 64).data;
    let ink = 0;
    for (let i = 0; i < glyphs.length; i += 4) {
      if (glyphs[i] > 225 && glyphs[i + 1] < 160 && glyphs[i + 2] < 95) ink++;
    }
    const failedPictures = [];
    for (const asset of ['bad', 'missing']) {
      try {
        const renderPicture = prepareClipboardImage({ items: [{ ...broken, asset }], media }, deck);
        await renderPicture();
      } catch (error) {
        failedPictures.push(error.message);
      }
    }
    return { samples, ink, failedPictures };
  }, { url, csp: config.app.security.csp });
  expect(result.samples).toEqual([
    [228, 236, 244, 255], [17, 106, 117, 255], [228, 236, 244, 255],
    [21, 95, 179, 255], [199, 74, 46, 255], [30, 141, 82, 255],
  ]);
  expect(result.ink).toBeGreaterThan(100);
  expect(result.failedPictures).toHaveLength(2);
  for (const reason of result.failedPictures) expect(reason).toMatch(/selected picture/i);
});
