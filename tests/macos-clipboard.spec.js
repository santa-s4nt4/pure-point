import { test, expect } from '@playwright/test';
import { execFile } from 'node:child_process';
import { writeFile, readFile } from 'node:fs/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);

test('Mac slide paste skips PNG rendering and only the current external request or close renders it once', async ({ page }) => {
  await page.route('**/pending-image', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><textarea></textarea>',
  }));
  await page.goto('/pending-image');
  const result = await page.evaluate(async () => {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
    window.isTauri = true;
    let token, renders = 0, writes = 0, selected = true;
    const channels = [];
    window.__TAURI_INTERNALS__ = {
      transformCallback() { return channels.length + 1; },
      async invoke(command, args) {
        if (command === 'store_selection') token = args.token;
        if (command === 'read_canvas_clipboard') return { token, images: [] };
        if (command === 'promise_canvas_image') {
          channels.push(args.request);
          return args.token === token;
        }
        if (command === 'write_canvas_image') writes++;
        if (command === 'canvas_image_pending') return args.token === token;
      },
    };
    const { objectClipboard } = await import('/src/object-clipboard.js');
    const slides = [];
    const clipboard = objectClipboard({
      available: target => target === document.body,
      destination: () => document.body,
      capture: () => selected && ({ slides: ['cover'], text: 'Cover' }),
      insert: copy => slides.push(...copy.slides),
      prepareImage: () => async () => { renders++; return {}; },
      onError: error => { throw error; },
    });
    const copy = async () => {
      document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: new DataTransfer() }));
      await new Promise(resolve => setTimeout(resolve, 0));
    };
    await copy();
    const paste = () => document.dispatchEvent(new KeyboardEvent('keydown', {
      code: 'KeyV', metaKey: true, cancelable: true,
    }));
    const canvasDefault = paste();
    await new Promise(resolve => setTimeout(resolve, 0));
    const afterPaste = renders;
    await copy();
    await channels[0].onmessage();
    const afterStaleRequest = renders;
    selected = false;
    await copy();
    selected = true;
    await Promise.all([channels[1].onmessage(), channels[1].onmessage()]);
    const afterExternal = renders;
    await copy();
    await clipboard.dispose();
    document.querySelector('textarea').focus();
    return { slides, canvasDefault, textDefault: paste(), afterPaste, afterStaleRequest, afterExternal, renders, writes };
  });
  expect(result).toEqual({
    slides: ['cover'], canvasDefault: false, textDefault: true,
    afterPaste: 0, afterStaleRequest: 0, afterExternal: 1, renders: 2, writes: 2,
  });
});

test('AppKit paste reads the photo, text and background from a copied deck', async ({ page }, info) => {
  test.skip(process.platform !== 'darwin', 'Uses the macOS system pasteboard and WebKit.');
  const binary = info.outputPath('clipboard-reader');
  await run('clang', [
    '-fobjc-arc', '-Wno-deprecated-declarations', '-framework', 'AppKit', '-framework', 'WebKit',
    '-framework', 'ImageIO', '-framework', 'CoreGraphics', '-framework', 'UniformTypeIdentifiers',
    'tests/macos-clipboard.m', 'src-tauri/src/pdf.m', 'src-tauri/native/clipboard.m', '-o', binary,
  ]);
  await page.route('**/clipboard-test', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><title>Clipboard test</title>',
  }));
  await page.goto('/clipboard-test');
  const frame = await page.evaluate(async () => {
    window.isTauri = true;
    const { prepareClipboardImage } = await import('/src/clipboard-image.js');
    const { slide, shape, textItem } = await import('/src/model.js');
    const asset = 'ppt/media/photograph.png';
    const cover = slide('Cover', '#102030', [
      shape('image', 'Photograph', 10, 10, 80, 45, { asset }),
      textItem('見出し Title', 10, 60, 130, 30, 20, { color: '#ffffff' }),
    ]);
    const slides = [cover, slide('Second', '#436587')];
    const assets = { [asset]: {
      token: 'fixture', mime: 'image/png',
      url: new URL('/tests/fixtures/clipboard-colors.png', location.origin).href,
    } };
    const deck = { w: 160, h: 100, slides, showPageNumbers: true };
    const render = prepareClipboardImage({ slides: [...slides], media: { assets } }, deck);
    deck.w = deck.h = 400;
    deck.slides.reverse();
    const frame = await render();
    const doc = new DOMParser().parseFromString(frame.html, 'text/html');
    const numbers = [...doc.querySelectorAll('.slide-page-number')].map(node => node.textContent);
    if (numbers.join(',') !== '1,2') throw Error('Lost copy-time page numbers');
    return frame;
  });
  const input = info.outputPath('frame.json');
  const png = info.outputPath('pasted.png');
  await writeFile(input, JSON.stringify(frame));
  await run(binary, [input, info.outputPath('slides.pdf'), png], { timeout: 20000 });
  const result = await page.evaluate(async data => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + data;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const rgb = (x, y) => [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3);
    const caption = ctx.getImageData(20, 120, 245, 56).data;
    let white = 0;
    for (let i = 0; i < caption.length; i += 4)
      if (caption[i] > 225 && caption[i + 1] > 225 && caption[i + 2] > 225) white++;
    return {
      size: [canvas.width, canvas.height],
      backgrounds: [rgb(4, 4), rgb(4, 204)],
      photo: [rgb(50, 40), rgb(155, 40), rgb(50, 90), rgb(155, 90)],
      white,
    };
  }, (await readFile(png)).toString('base64'));
  expect(result.size).toEqual([320, 400]);
  expect(result.backgrounds).toEqual([[16, 32, 48], [67, 101, 135]]);
  expect(result.photo).toEqual([[21, 95, 179], [199, 74, 46], [30, 141, 82], [238, 188, 42]]);
  expect(result.white).toBeGreaterThan(100);
});
