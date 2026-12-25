import { hasTextFrame } from './model.js';
import { pageNumberItem, pageNumbers } from './page-numbers.js';
import { presetTextInset } from './shape-presets.js';
import { bulletList } from './bullets.js';
import {
  appendTextRun,
  boldFaceKey,
  decorateRun,
  isDecorated,
  japaneseSubstitute,
  startsEastAsian,
} from './text-runs.js';
import {
  leadingOffset,
  lineAdvance,
  lineBox,
  paragraphMetrics,
} from './text.js';
import { vectorDrawing } from './vector-view.js';
import {
  createElement,
  MousePointer2,
  Slash,
  AlignStartVertical,
  AlignCenterVertical,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignCenterHorizontal,
  AlignEndHorizontal,
  Video,
  Link,
  PanelRight,
  PanelBottom,
  FolderPlus,
  MessageSquare,
  LayoutGrid,
  Type,
  Square,
  Circle,
  Copy,
  CopyPlus,
  ClipboardPaste,
  Crop,
  FlipHorizontal2,
  RotateCcw,
  ImagePlus,
  Undo2,
  Redo2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Plus,
  Play,
  Download,
  FolderOpen,
  FilePlus2,
  Grid2X2,
  Check,
  Eye,
  EyeOff,
  Layers2,
  StretchHorizontal,
  Scan,
  Minus,
  Maximize,
  Trash2,
  AlignLeft,
  AlignCenter,
  AlignRight,
  Bold,
  Italic,
  Underline,
  Strikethrough,
  MessageCircle,
  PanelLeft,
  SlidersHorizontal,
  Box,
  Image,
  Triangle,
  GripVertical,
  ArrowUpRight,
  Magnet,
  Columns3,
  Rows3,
  Palette,
  X,
  Save,
  FileType2,
  Presentation,
  Group,
  LockKeyhole,
  LockKeyholeOpen,
  Ungroup,
} from 'lucide';
import { videoNode } from './media-player.js';
import { setImageSource } from './media-format.js';
import { paintPicture } from './picture-effects.js';
import { tableNode } from './table.js';
import { gridLines } from './grid.js';
const icons = {
  copy: Copy,
  duplicate: CopyPlus,
  paste: ClipboardPaste,
  crop: Crop,
  flipHorizontal: FlipHorizontal2,
  rotation: RotateCcw,
  pointer: MousePointer2,
  line: Slash,
  objectleft: AlignStartVertical,
  objecthcenter: AlignCenterVertical,
  objectright: AlignEndVertical,
  objecttop: AlignStartHorizontal,
  objectvcenter: AlignCenterHorizontal,
  objectbottom: AlignEndHorizontal,
  video: Video,
  embed: Link,
  panel: PanelRight,
  script: PanelBottom,
  section: FolderPlus,
  comment: MessageSquare,
  overview: LayoutGrid,
  text: Type,
  rect: Square,
  ellipse: Circle,
  image: ImagePlus,
  undo: Undo2,
  redo: Redo2,
  down: ChevronDown,
  left: ChevronLeft,
  right: ChevronRight,
  plus: Plus,
  play: Play,
  export: Download,
  open: FolderOpen,
  new: FilePlus2,
  grid: Grid2X2,
  check: Check,
  eye: Eye,
  hidden: EyeOff,
  layers: Layers2,
  rows: Rows3,
  fit: Scan,
  minus: Minus,
  maximize: Maximize,
  delete: Trash2,
  alignleft: AlignLeft,
  aligncenter: AlignCenter,
  alignright: AlignRight,
  bold: Bold,
  italic: Italic,
  underline: Underline,
  strike: Strikethrough,
  callout: MessageCircle,
  sidebar: PanelLeft,
  settings: SlidersHorizontal,
  path: Box,
  picture: Image,
  triangle: Triangle,
  grip: GripVertical,
  arrow: ArrowUpRight,
  magnet: Magnet,
  columns: Columns3,
  color: Palette,
  close: X,
  save: Save,
  file: FileType2,
  slide: Presentation,
  group: Group,
  ungroup: Ungroup,
  lock: LockKeyhole,
  unlock: LockKeyholeOpen,
  unsupported: StretchHorizontal,
};
const iconCache = new Map();
export function icon(key, size = 16) {
  const cacheKey = key + size;
  if (!iconCache.has(cacheKey))
    iconCache.set(
      cacheKey,
      createElement(icons[key] || Square, {
        width: size,
        height: size,
        'stroke-width': 1.65,
        'aria-hidden': 'true',
      }).outerHTML
    );
  return iconCache.get(cacheKey);
}
export const el = (tag, cls) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  return n;
};
export function fontCSS(font, fallback, substitute) {
  const families = [...new Set([font, substitute, fallback].filter(Boolean))];
  return [
    ...families.flatMap((f) => [`"pp-${CSS.escape(f)}"`, `"${CSS.escape(f)}"`]),
    'sans-serif',
  ].join(', ');
}
function typeStyle(n, o, substitute) {
  if (o.lang) n.lang = o.lang;
  n.dataset.boldFace = o.bold ? boldFaceKey(o.font, o.italic) : '';
  Object.assign(n.style, {
    fontFamily: fontCSS(o.font, o.fallbackFont, substitute),
    fontSize: o.size + 'px',
    color: o.color,
    fontWeight: o.bold ? '700' : '400',
    fontStyle: o.italic ? 'italic' : 'normal',
    fontKerning: o.kern == null ? 'auto' : o.size >= o.kern ? 'normal' : 'none',
    letterSpacing: (o.letterSpacing || 0) + 'px',
  });
}
export function styleParagraph(line, p, o, index, count) {
  const { strut, offset, minHeight } = paragraphMetrics(p);
  const style = strut || p.base;
  const eastAsian = startsEastAsian(strut?.text, style);
  const family = eastAsian
    ? style.eastAsianFont || style.font
    : style.font;
  typeStyle(
    line,
    {
      ...style,
      font: family,
      fallbackFont: eastAsian
        ? style.eastAsianFallback || style.fallbackFont
        : style.fallbackFont,
    },
    japaneseSubstitute(style, eastAsian)
  );
  line.style.setProperty('--line-offset', offset + 'px');
  // WebKit rounds each intrinsic text line down to a whole logical
  // pixel. Preserve the fractional paragraph advance across a slide.
  // A minimum leaves additional soft-wrapped lines free to expand.
  line.style.setProperty('--minimum-line', minHeight + 'px');
  const last = index === count - 1;
  const before = index === 0 && !o.spaceAtEdges ? 0 : p.before || 0;
  const after = last && !o.spaceAtEdges ? 0 : p.after || 0;
  Object.assign(line.style, {
    textAlign: p.align,
    marginTop: before + 'px',
    marginBottom: after - (last ? offset : 0) + 'px',
    paddingRight: (p.marginRight || 0) + 'px',
    ...(!p.bullet && {
      paddingLeft: (p.margin || 0) + 'px',
      textIndent: (p.indent || 0) + 'px',
    }),
    lineHeight: lineBox(p.lineHeight),
  });
}
function positionItem(n, o) {
  const pathShape = o.kind === 'line' || o.kind === 'path';
  Object.assign(n.style, {
    left: o.x + 'px',
    top: o.y + 'px',
    width: (pathShape ? o.w || 1 : o.w) + 'px',
    height: (pathShape ? o.h || 1 : o.h) + 'px',
    // A flat SVG needs a nonzero viewport, but its flip/rotation center is
    // still the center of the original DrawingML frame.
    transformOrigin: pathShape ? `${o.w / 2}px ${o.h / 2}px` : 'center',
    transform: `rotate(${o.rotation}deg) scale(${o.flipH ? -1 : 1},${o.flipV ? -1 : 1})`,
  });
}
function groupTransform(o) {
  const [x, y, w, h] = o.childBox;
  return `scale(${o.w / w},${o.h / h}) translate(${-x}px,${-y}px)`;
}
function textPadding(o) {
  const [l, t, r, b] = o.inset;
  const [dx, dy] = presetTextInset(o);
  return `${t + dy}px ${r + dx}px ${b + dy}px ${l + dx}px`;
}
export function resizeItemNode(n, o) {
  positionItem(n, o);
  if (o.kind === 'group') n.firstElementChild.style.transform = groupTransform(o);
  if (n.firstElementChild?.classList.contains('geometry'))
    n.firstElementChild.replaceWith(vectorDrawing(o, true));
  if (hasTextFrame(o)) {
    const text = n.lastElementChild;
    text.style.padding = textPadding(o);
    text.classList.toggle('point-text', !!(o.autoWidth || o.noWrap));
  }
}
function appendParagraphs(text, o, interactive) {
  for (const [index, p] of o.paragraphs.entries()) {
    const line = el(p.bullet ? 'li' : 'div');
    line.dataset.paragraph = index;
    styleParagraph(line, p, o, index, o.paragraphs.length);
    p.runs.forEach((run, i) =>
      appendTextRun(
        line,
        run,
        typeStyle,
        interactive === true ? i : undefined
      )
    );
    if (!line.childNodes.length) {
      const stop = el('br');
      if (
        interactive === true &&
        (p.base.highlight ||
          isDecorated(p.base, 'underline') ||
          isDecorated(p.base, 'strike'))
      ) {
        // Keep the paragraph mark's insertion style on an inline box.
        // An empty box has no background area until the first glyph arrives.
        const span = el('span');
        decorateRun(span, p.base);
        span.append(stop);
        line.append(span);
      } else line.append(stop);
    }
    // The final newline in preformatted HTML does not draw a line box.
    // A caret stop lets an authored trailing soft break keep its last row.
    if (line.textContent.endsWith('\n')) line.append(el('br'));
    if (p.bullet) {
      const list = bulletList(p, o.size);
      list.append(line);
      text.append(list);
    } else text.append(line);
  }
}
export function itemNode(o, assets, interactive = false, deferImages = false) {
  const n = el('div', 'item');
  if (interactive) n.dataset.id = o.id;
  if (o.kind === 'line') n.classList.add('is-line');
  if (o.hidden) n.hidden = true;
  if (o.locked) n.classList.add('locked-layer');
  positionItem(n, o);
  if (o.kind === 'video') {
    n.append(videoNode(o, assets, interactive, deferImages));
  } else if (o.kind === 'image') {
    const clip = el('div', 'image-clip'),
      img = el('img');
    img.draggable = false;
    setImageSource(img, assets[o.asset], deferImages, assets[o.fallbackAsset]);
    const [l, t, r, b] = o.crop || [0, 0, 0, 0],
      w = 1 / Math.max(0.001, 1 - l - r),
      h = 1 / Math.max(0.001, 1 - t - b);
    Object.assign(img.style, {
      width: w * 100 + '%',
      height: h * 100 + '%',
      left: -l * w * 100 + '%',
      top: -t * h * 100 + '%',
    });
    paintPicture(clip, img, o);
    clip.append(img);
    n.append(clip);
  } else if (o.kind === 'group') {
    const inner = el('div', 'group-content');
    inner.style.transform = groupTransform(o);
    o.items.forEach((c) =>
      inner.append(itemNode(c, assets, interactive, deferImages))
    );
    n.append(inner);
  } else if (o.kind === 'table') {
    n.append(tableNode(o, el, appendParagraphs, interactive));
  } else if (o.kind === 'unsupported') {
    const ph = el('div', 'unsupported');
    ph.textContent = o.name;
    n.append(ph);
  } else if (o.kind !== 'text' || o.fill || o.stroke)
    n.append(vectorDrawing(o, interactive === true));
  if (hasTextFrame(o)) {
    const text = el('div', 'item-text');
    typeStyle(text, o, japaneseSubstitute(o));
    text.style.setProperty(
      '--line-offset',
      leadingOffset(o.lineHeight, o.size) + 'px'
    );
    text.style.setProperty(
      '--minimum-line',
      lineAdvance(o.lineHeight, o.size) + 'px'
    );
    Object.assign(text.style, {
      padding: textPadding(o),
      justifyContent:
        { middle: 'center', bottom: 'flex-end' }[o.valign] || 'flex-start',
      textAlign: o.align,
      lineHeight: lineBox(o.lineHeight),
    });
    if (o.placeholder && !o.text && interactive !== true) return n;
    if (interactive === true && o.placeholder && !o.text) {
      n.classList.add('empty-placeholder');
      text.dataset.prompt = ['title', 'ctrTitle'].includes(o.placeholder.type)
        ? 'Title'
        : 'Content';
    }
    if (o.autoWidth || o.noWrap) text.classList.add('point-text');
    if (o.paragraphs) {
      appendParagraphs(text, o, interactive);
    } else {
      decorateRun(text, o);
      for (const [index, value] of o.text.split('\n').entries()) {
        const line = el('div');
        // Keep the paragraph as a native editing boundary on Select All/Delete.
        line.dataset.paragraph = index;
        if (value) line.textContent = value;
        else line.append(el('br'));
        text.append(line);
      }
    }
    if (text.dataset.prompt) {
      const label =
        text.querySelector('[data-paragraph]') || text.firstElementChild;
      if (label) label.dataset.prompt = text.dataset.prompt;
    }
    n.append(text);
  }
  return n;
}
export function scene(
  slide,
  deck,
  assets,
  interactive = false,
  deferImages = false,
  numbers
) {
  const n = el('div', 'scene');
  Object.assign(n.style, {
    width: deck.w + 'px',
    height: deck.h + 'px',
    background: slide.bg,
  });
  for (const o of slide.back) n.append(itemNode(o, assets, false, deferImages));
  for (const o of slide.items)
    n.append(itemNode(o, assets, interactive, deferImages));
  const number = !slide.hidden && (numbers || pageNumbers(deck)).get(slide.id);
  if (number) {
    const label = itemNode(pageNumberItem(deck, number, slide.bg), assets);
    label.classList.add('slide-page-number');
    n.append(label);
  }
  return n;
}
export function gridOverlay(deck, g) {
  const svg = (tag, attrs) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs))
      node.setAttribute(key, value);
    return node;
  };
  const grid = svg('svg', {
    class: 'grid-overlay',
    viewBox: `0 0 ${deck.w} ${deck.h}`,
    preserveAspectRatio: 'none',
    'aria-hidden': 'true',
  });
  const { x, y, xb, yb } = gridLines(deck.w, deck.h, g);
  for (const [x, width] of xb)
    grid.append(svg('rect', { x, width, height: deck.h }));
  for (const [y, height] of yb)
    grid.append(svg('rect', { y, height, width: deck.w }));
  const lines = [
    ...x.map((p) => `M${p} 0V${deck.h}`),
    ...y.map((p) => `M0 ${p}H${deck.w}`),
  ];
  grid.append(
    svg('path', { d: lines.join(' '), 'vector-effect': 'non-scaling-stroke' })
  );
  return grid;
}
