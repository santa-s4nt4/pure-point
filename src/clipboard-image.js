import { layerEntries, selectionBounds } from './layers.js';
import { designUnit } from './model.js';
import { pageNumbers } from './page-numbers.js';
import { nativeMac, pdfFontStyles, toData } from './platform.js';
import { loadSlideFonts } from './slide-fonts.js';
import { renderDocument } from './document.js';
import { itemNode, scene } from './view.js';
import sceneStyles from './style.css?inline';
import mediaStyles from './media.css?inline';

function bitmapSize(width, height) {
  const pixelWidth = Math.max(1, Math.round(width));
  // Independently rounding both axes at the area limit can exceed 16 MP.
  const pixelHeight = Math.min(Math.max(1, Math.round(height)), Math.floor(16777216 / pixelWidth));
  return { pixelWidth, pixelHeight };
}

function canvas(width, height) {
  const node = document.createElement('canvas');
  const { pixelWidth, pixelHeight } = bitmapSize(width, height);
  node.width = pixelWidth;
  node.height = pixelHeight;
  return node;
}

// One clipboard item is portable across desktop apps and browsers. Fit very
// large selections within a 16 MP bitmap and WebKit's canvas dimension limit.
function renderScale(w, h, desired) {
  return Math.min(desired, 16384 / w, 16384 / h, Math.sqrt(16777216 / (w * h)));
}

function encodePNG(bitmap) {
  return new Promise((resolve, reject) => {
    bitmap.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(Error('Could not render the clipboard image.'));
    }, 'image/png');
  });
}

async function imageSource(img) {
  if (!img.dataset.printSrc) throw Error('The image source is missing.');
  const source = new Image();
  source.crossOrigin = 'anonymous';
  source.src = img.dataset.printSrc;
  try {
    await source.decode();
  } catch (error) {
    if (!img.dataset.fallbackSrc) throw error;
    source.src = img.dataset.fallbackSrc;
    await source.decode();
  }
  let src = source.src;
  if (!src.startsWith('data:')) {
    // The native media server permits cross-origin image drawing. Inline its
    // pixels because an SVG loaded as an image cannot request nested resources.
    const w = source.naturalWidth;
    const h = source.naturalHeight;
    const scale = renderScale(w, h, 1);
    const bitmap = canvas(w * scale, h * scale);
    bitmap.getContext('2d').drawImage(source, 0, 0, bitmap.width, bitmap.height);
    src = await toData(await encodePNG(bitmap));
  }
  return { src, width: source.naturalWidth, height: source.naturalHeight };
}

async function rasterize(content, width, height, singlePicture) {
  const slide = Boolean(content.querySelector('.scene'));
  const images = [...content.querySelectorAll('.image-clip img, img[data-print-src]')];
  const previews = new Map();
  const [fonts, sources] = await Promise.all([
    content.querySelector('.item-text, .ppt-table') ? pdfFontStyles() : '',
    Promise.all(images.map(async (img) => {
      try {
        // Repeated masters and logos share the same decode and PNG conversion.
        const key = img.dataset.fallbackSrc
          ? img.dataset.printSrc + '\n' + img.dataset.fallbackSrc
          : img.dataset.printSrc;
        if (!previews.has(key)) previews.set(key, imageSource(img));
        const source = await previews.get(key);
        img.decoding = 'sync';
        img.src = source.src;
        delete img.dataset.printSrc;
        delete img.dataset.fallbackSrc;
        return source;
      } catch (cause) {
        if (!slide)
          throw Error('Could not copy the selected picture. Its image data is missing or unreadable.', { cause });
        // Preserve the rest of a slide when an Office picture or movie poster
        // has no decodable preview. The picture frame still paints its fill.
        img.remove();
        return null;
      }
    })),
  ]);
  let resolution = designUnit;
  if (singlePicture && sources.length === 1) {
    const [l, t, r, b] = singlePicture.crop || [0, 0, 0, 0];
    resolution = Math.max(
      sources[0].width * (1 - l - r) / singlePicture.w,
      sources[0].height * (1 - t - b) / singlePicture.h
    );
  }
  const scale = renderScale(width, height, resolution);
  const bitmap = canvas(width * scale, height * scale);
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', bitmap.width);
  svg.setAttribute('height', bitmap.height);
  const foreign = document.createElementNS(ns, 'foreignObject');
  foreign.setAttribute('width', bitmap.width);
  foreign.setAttribute('height', bitmap.height);
  // WebKit does not apply the outer SVG viewBox scale consistently to HTML
  // inside a foreignObject. Scale the slide layout within the HTML instead.
  content.style.transformOrigin = '0 0';
  content.style.transform = `scale(${bitmap.width / width},${bitmap.height / height})`;
  content.style.width = width + 'px';
  content.style.height = height + 'px';
  const style = document.createElement('style');
  style.textContent = [sceneStyles, mediaStyles, fonts].join('\n');
  content.prepend(style);
  foreign.append(content);
  svg.append(foreign);
  const image = new Image();
  image.src = 'data:image/svg+xml;charset=utf-8,' +
    encodeURIComponent(new XMLSerializer().serializeToString(svg));
  await image.decode();
  bitmap.getContext('2d').drawImage(image, 0, 0);
  return encodePNG(bitmap);
}

export function prepareClipboardImage(copy, deck, fonts = []) {
  const assets = copy.media.assets;
  if (copy.slides?.length) {
    // Keep the copy-time geometry and numbering even if the source window
    // switches documents before another application requests the picture.
    const size = { w: deck.w, h: deck.h };
    const numbers = pageNumbers(deck);
    return () => {
      const content = document.createElement('div');
      for (const slide of copy.slides) {
        loadSlideFonts(slide, fonts, numbers.has(slide.id));
        const paper = scene(slide, size, assets, false, true, numbers);
        paper.style.position = 'relative';
        content.append(paper);
      }
      if (nativeMac)
        return nativeImageDocument([...content.children], size.w, size.h, assets);
      return rasterize(content, size.w, size.h * copy.slides.length);
    };
  }
  const entries = [...layerEntries(copy.items || []).values()];
  const pictures = entries.filter(({ hidden, object }) => !hidden && !object.items);
  if (!pictures.length || pictures.some(({ object }) => object.kind !== 'image'))
    return;
  const { x, y, w, h } = selectionBounds(pictures);
  if (!(w > 0 && h > 0)) return;
  const content = document.createElement('div');
  content.style.position = 'relative';
  for (const item of copy.items) {
    const local = { ...item, x: item.x - x, y: item.y - y };
    content.append(itemNode(local, assets, false, true));
  }
  const [first] = copy.items;
  const single = copy.items.length === 1 && first.kind === 'image' && first;
  if (nativeMac) {
    content.dataset.requirePictures = '';
    const resolution = pictureResolution(content, single);
    return () => nativeImageDocument([content], w, h, assets, resolution);
  }
  return () => rasterize(content, w, h, single);
}

function pictureResolution(content, picture) {
  if (!picture) return designUnit;
  const source = content.querySelector('img')?.dataset;
  const visible = Array.from(document.images).find((img) =>
    img.naturalWidth && [source?.printSrc, source?.fallbackSrc].includes(img.currentSrc)
  );
  if (!visible) return designUnit;
  const [l, t, r, b] = picture.crop || [0, 0, 0, 0];
  return Math.max(
    visible.naturalWidth * (1 - l - r) / picture.w,
    visible.naturalHeight * (1 - t - b) / picture.h
  );
}

async function nativeImageDocument(pages, width, height, assets, resolution = designUnit) {
  const count = pages.length;
  const scale = renderScale(width, height * count, resolution);
  const css = `
    ${sceneStyles}
    ${mediaStyles}
    ${pages.some((page) => page.querySelector('.item-text, .ppt-table')) ? await pdfFontStyles() : ''}
    html,body,main{margin:0;padding:0;background:transparent}
    main>section{position:relative;width:${width}px;height:${height}px;overflow:hidden}
  `;
  return {
    html: renderDocument(pages.map((p) => '<section hidden>' + p.outerHTML + '</section>'), css, assets),
    width, height, count,
    ...bitmapSize(width * scale, height * count * scale),
  };
}
