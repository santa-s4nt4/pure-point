import { layerEntries, selectionBounds } from './layers.js';
import { designUnit } from './model.js';
import { pageNumbers } from './page-numbers.js';
import { pdfFontStyles } from './platform.js';
import { itemNode, scene } from './view.js';
import sceneStyles from './style.css?inline';
import mediaStyles from './media.css?inline';

function canvas(width, height) {
  const node = document.createElement('canvas');
  node.width = Math.max(1, Math.round(width));
  node.height = Math.max(1, Math.round(height));
  return node;
}

// One clipboard item is portable across desktop apps and browsers. Fit very
// large selections within a 16 MP bitmap and WebKit's canvas dimension limit.
function renderScale(w, h, desired) {
  return Math.min(desired, 16384 / w, 16384 / h, Math.sqrt(16777216 / (w * h)));
}

async function embedImage(img) {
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
  if (source.src.startsWith('data:')) img.src = source.src;
  else {
    // The native media server permits cross-origin image drawing. Inline its
    // pixels because an SVG loaded as an image cannot request nested resources.
    const w = source.naturalWidth;
    const h = source.naturalHeight;
    const scale = renderScale(w, h, 1);
    const bitmap = canvas(w * scale, h * scale);
    bitmap.getContext('2d').drawImage(source, 0, 0, bitmap.width, bitmap.height);
    img.src = bitmap.toDataURL();
  }
  delete img.dataset.printSrc;
  delete img.dataset.fallbackSrc;
  return source;
}

async function rasterize(content, width, height, singlePicture) {
  const [fonts, sources] = await Promise.all([
    content.querySelector('.item-text, .ppt-table') ? pdfFontStyles() : '',
    Promise.all(Array.from(content.querySelectorAll('img[data-print-src]'), embedImage)),
  ]);
  let resolution = designUnit;
  if (singlePicture && sources.length === 1) {
    const [l, t, r, b] = singlePicture.crop || [0, 0, 0, 0];
    resolution = Math.max(
      sources[0].naturalWidth * (1 - l - r) / singlePicture.w,
      sources[0].naturalHeight * (1 - t - b) / singlePicture.h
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
  return new Promise((resolve, reject) => {
    bitmap.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(Error('Could not render the clipboard image.'));
    });
  });
}

export function clipboardImage(copy, deck) {
  const content = document.createElement('div');
  const assets = copy.media.assets;
  if (copy.slides?.length) {
    const numbers = pageNumbers(deck);
    for (const slide of copy.slides) {
      const paper = scene(slide, deck, assets, false, true, numbers);
      paper.style.position = 'relative';
      content.append(paper);
    }
    return rasterize(content, deck.w, deck.h * copy.slides.length);
  }
  const entries = [...layerEntries(copy.items || []).values()];
  const pictures = entries.filter(({ hidden, object }) => !hidden && !object.items);
  if (!pictures.length || pictures.some(({ object }) => object.kind !== 'image'))
    return;
  const { x, y, w, h } = selectionBounds(pictures);
  if (!(w > 0 && h > 0)) return;
  content.style.position = 'relative';
  for (const item of copy.items) {
    const local = { ...item, x: item.x - x, y: item.y - y };
    content.append(itemNode(local, assets, false, true));
  }
  const [first] = copy.items;
  const single = copy.items.length === 1 && first.kind === 'image' && first;
  return rasterize(content, w, h, single);
}
