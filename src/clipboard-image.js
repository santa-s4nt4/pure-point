import { layerEntries, selectionBounds } from './layers.js';
import { designUnit } from './model.js';
import { pageNumbers } from './page-numbers.js';
import { nativeMac, pdfFontStyles } from './platform.js';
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

async function embedImage(img) {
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
  // The SVG owns a fresh HTML image. WebKit's asynchronous decoder can leave
  // photos unpainted when drawing its first frame, even after the SVG decodes.
  img.decoding = 'sync';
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
  const slide = Boolean(content.querySelector('.scene'));
  const images = [...content.querySelectorAll('.image-clip img, img[data-print-src]')];
  const [fonts, sources] = await Promise.all([
    content.querySelector('.item-text, .ppt-table') ? pdfFontStyles() : '',
    Promise.all(images.map(async (img) => {
      try {
        return await embedImage(img);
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
    if (nativeMac)
      return nativeImageDocument([...content.children], deck.w, deck.h, assets);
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
  if (nativeMac) {
    content.dataset.requirePictures = '';
    return nativeImageDocument([content], w, h, assets, single);
  }
  return rasterize(content, w, h, single);
}

async function nativeImageDocument(pages, width, height, assets, picture) {
  let resolution = designUnit;
  if (picture) {
    const source = pages[0].querySelector('img')?.dataset;
    const visible = Array.from(document.images).find((img) =>
      img.naturalWidth && [source?.printSrc, source?.fallbackSrc].includes(img.currentSrc)
    );
    if (visible) {
      const [l, t, r, b] = picture.crop || [0, 0, 0, 0];
      resolution = Math.max(
        visible.naturalWidth * (1 - l - r) / picture.w,
        visible.naturalHeight * (1 - t - b) / picture.h
      );
    }
  }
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
