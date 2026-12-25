import { fitGroup } from './layers.js';
import { readNotes } from './notes.js';
import {
  customConnectors,
  readContours,
  readLineStyle,
  readPresetOptions,
} from './vector-xml.js';
import { readDocumentMetadata } from './document-metadata.js';
import { readLayerFlags } from './layer-xml.js';
import { readPictureMedia } from './media-xml.js';
import { readTable } from './table.js';
import { detectShapeTables } from './table-detection.js';
import { cssColor, rgbaHex } from './paint.js';
import {
  hasPageNumberSetting,
  isPageNumberShape,
  readPageNumberLabel,
} from './page-numbers.js';
import { shape, slide } from './model.js';
import {
  parse,
  percent,
  attr,
  children,
  child,
  desc,
  rid,
  resolve,
  relfile,
} from './xml.js';

export function relationships(xml, path, doc = (p) => xml[p] && parse(xml[p])) {
  return children(doc(relfile(path))?.documentElement).map((n) => ({
    id: attr(n, 'Id'),
    external:
      attr(n, 'TargetMode') === 'External' ? attr(n, 'Target') : undefined,
    type: attr(n, 'Type').split('/').pop(),
    target:
      attr(n, 'TargetMode') === 'External'
        ? null
        : resolve(path, attr(n, 'Target')),
  }));
}
const points = (node, key, fallback = 0) =>
  node?.hasAttribute(key) ? Number(attr(node, key)) / 12700 : fallback;
const first = (...values) =>
  values.find((v) => v !== undefined && v !== null && v !== '');
const presetColors = new Map();
function presetColor(value) {
  if (presetColors.has(value)) return presetColors.get(value);
  if (!/^[a-z]+$/i.test(value)) return;
  const name = value
    .replace(/^dk(?=[A-Z])/, 'dark')
    .replace(/^lt(?=[A-Z])/, 'light')
    .replace(/^med(?=[A-Z])/, 'medium');
  const parsed = cssColor(name);
  if (!parsed || parsed.alpha === 0) return;
  const rgb = rgbaHex(parsed.rgb).slice(1);
  presetColors.set(value, rgb);
  return rgb;
}
function colorValue(node, theme) {
  const value = attr(node, 'val');
  if (node?.localName === 'srgbClr') return value;
  if (node?.localName === 'sysClr') return attr(node, 'lastClr');
  if (node?.localName === 'prstClr') return presetColor(value);
  if (node?.localName === 'schemeClr' && theme)
    return theme.colors[theme.map[value] || value];
}
function color(node, theme, fallback = null) {
  if (!node) return fallback;
  const n = child(node);
  const value = colorValue(n, theme);
  if (!/^[a-f\d]{6}$/i.test(value || '')) return fallback;
  let channels = [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16));
  let alpha = 1;
  for (const mod of children(n)) {
    const raw = attr(mod, 'val');
    const amount = percent(raw);
    if (mod.localName === 'alpha') alpha = amount;
    if (mod.localName === 'alphaMod') alpha *= amount;
    if (mod.localName === 'alphaOff') alpha += amount;
    if (mod.localName === 'tint' || mod.localName === 'lumOff')
      channels = channels.map((c) =>
        mod.localName === 'tint' ? 255 - (255 - c) * amount : c + 255 * amount
      );
    if (mod.localName === 'shade' || mod.localName === 'lumMod')
      channels = channels.map((c) => c * amount);
  }
  return (
    '#' +
    channels
      .map((c) =>
        Math.min(255, Math.max(0, Math.round(c)))
          .toString(16)
          .padStart(2, '0')
      )
      .join('')
      .toUpperCase() +
    (alpha < 1
      ? Math.round(Math.max(0, alpha) * 255)
          .toString(16)
          .padStart(2, '0')
          .toUpperCase()
      : '')
  );
}

function themeFor(theme, master, layout, page) {
  const result = {
    colors: {},
    map: { tx1: 'dk1', tx2: 'dk2', bg1: 'lt1', bg2: 'lt2' },
    major: 'Arial',
    minor: 'Arial',
  };
  for (const n of children(desc(theme, 'clrScheme')))
    result.colors[n.localName] = colorValue(child(n));
  for (const map of [
    desc(master, 'clrMap'),
    desc(layout, 'overrideClrMapping'),
    desc(page, 'overrideClrMapping'),
  ]) {
    for (const a of map?.attributes || []) result.map[a.name] = a.value;
  }
  for (const k of ['minor', 'major']) {
    const group = desc(theme, k + 'Font');
    result[k] = attr(child(group, 'latin'), 'typeface', 'Arial');
    result[k + 'Scripts'] = Object.fromEntries(
      children(group, 'font').map((n) => [
        attr(n, 'script'),
        attr(n, 'typeface'),
      ])
    );
    result[k + 'EastAsianFace'] = attr(child(group, 'ea'), 'typeface');
    result[k + 'EA'] =
      result[k + 'EastAsianFace'] || result[k + 'Scripts'].Jpan || result[k];
  }
  return result;
}
function eastAsianFace(theme, group, lang, altLang) {
  const locale = [lang, altLang].find((s) => /^(?:zh|ko|ja)(?:-|$)/i.test(s));
  if (!locale || theme[group + 'EastAsianFace']) return theme[group + 'EA'];
  const script = /^ko/i.test(locale)
    ? 'Hang'
    : /^ja/i.test(locale)
      ? 'Jpan'
      : /(?:-Hant|-TW|-HK|-MO)(?:-|$)/i.test(locale)
        ? 'Hant'
        : 'Hans';
  return theme[group + 'Scripts']?.[script] || theme[group + 'EA'];
}
function fontName(n, theme, lang, altLang) {
  const name = attr(n, 'typeface');
  if (name.startsWith('+mj') || name.startsWith('+mn')) {
    const group = name.startsWith('+mj') ? 'major' : 'minor';
    return name.endsWith('-ea')
      ? eastAsianFace(theme, group, lang, altLang)
      : theme[group];
  }
  return name || undefined;
}
function textStyle(n, fallback, theme) {
  const lang = attr(n, 'lang') || fallback.lang;
  const altLang = attr(n, 'altLang') || fallback.altLang;
  const latin = child(n, 'latin'),
    east = child(n, 'ea');
  // An explicitly named font with no charset differs from a theme reference.
  const charset = (slot, inherited) => {
    if (!slot) return inherited;
    return attr(slot, 'typeface').startsWith('+')
      ? undefined
      : attr(slot, 'charset');
  };
  return {
    lang,
    altLang,
    fontCharset: charset(latin, fallback.fontCharset),
    eastAsianCharset: charset(east, fallback.eastAsianCharset),
    fallbackFont: theme.minor,
    eastAsianFallback: eastAsianFace(theme, 'minor', lang, altLang),
    kern: n?.hasAttribute('kern')
      ? Number(attr(n, 'kern')) / 100
      : fallback.kern,
    letterSpacing: n?.hasAttribute('spc')
      ? Number(attr(n, 'spc')) / 100
      : fallback.letterSpacing || 0,
    eastAsianFont:
      fontName(east, theme, lang, altLang) || fallback.eastAsianFont,
    font: fontName(latin, theme, lang, altLang) || fallback.font,
    size: n?.hasAttribute('sz') ? Number(attr(n, 'sz')) / 100 : fallback.size,
    color: color(child(n, 'solidFill'), theme, fallback.color),
    highlight: color(child(n, 'highlight'), theme, fallback.highlight),
    underline: attr(n, 'u') || fallback.underline,
    strike: attr(n, 'strike') || fallback.strike,
    bold: n?.hasAttribute('b')
      ? ['true', '1'].includes(attr(n, 'b'))
      : fallback.bold,
    italic: n?.hasAttribute('i')
      ? ['true', '1'].includes(attr(n, 'i'))
      : fallback.italic,
  };
}
const alignment = (n) =>
  ({ ctr: 'center', r: 'right', l: 'left', just: 'justify' })[attr(n, 'algn')];
function readParagraphs(elements, theme, textStyles, title = false, defaultSize = title ? 32 : 18) {
  return elements.map((p, sourceParagraph) => {
    const pp = child(p, 'pPr'),
      level = 'lvl' + (1 + Number(attr(pp, 'lvl', 0))) + 'pPr';
    const defaults = [];
    let base = {
      font: title ? theme.major : theme.minor,
      eastAsianFont: title ? theme.majorEA : theme.minorEA,
      fallbackFont: theme.minor,
      eastAsianFallback: theme.minorEA,
      size: defaultSize,
      color: '#222222',
      bold: false,
      italic: false,
    };
    function applyParagraph(properties) {
      if (!properties) return;
      defaults.push(properties);
      base = textStyle(child(properties, 'defRPr'), base, theme);
    }
    for (const style of textStyles) {
      if (style.color) base.color = style.color;
      applyParagraph(child(style.list, 'defPPr'));
      applyParagraph(child(style.list, level));
    }
    applyParagraph(pp);
    const runs = children(p)
      .filter((r) => ['r', 'br', 'fld'].includes(r.localName))
      .map((r, sourceRun) => ({
        sourceParagraph,
        sourceRun,
        text: r.localName === 'br' ? '\n' : child(r, 't')?.textContent || '',
        ...textStyle(child(r, 'rPr'), base, theme),
      }));
    const format = defaults.slice().reverse();
    const space = (key) => {
      const n = format.map((f) => child(f, key)).find(Boolean);
      return child(n, 'spcPts')
        ? Number(attr(child(n, 'spcPts'), 'val')) / 100
        : child(n, 'spcPct')
          ? percent(attr(child(n, 'spcPct'), 'val')) * base.size
          : 0;
    };
    const bullet = format
      .map((f) =>
        children(f).find((t) =>
          ['buNone', 'buChar', 'buAutoNum'].includes(t.localName)
        )
      )
      .find(Boolean);
    const indent = (key) =>
      Number(first(...format.map((f) => attr(f, key))) || 0) / 12700;
    const ls = format.map((f) => child(f, 'lnSpc')).find(Boolean);
    const lineHeight = child(ls, 'spcPts')
      ? Number(attr(child(ls, 'spcPts'), 'val')) / 100 + 'px'
      : child(ls, 'spcPct')
        ? percent(attr(child(ls, 'spcPct'), 'val'))
        : undefined;
    return {
      sourceParagraph,
      runs,
      align: first(...format.map(alignment)) || 'left',
      // In an empty Office paragraph the paragraph mark supplies the glyph
      // metrics and insertion formatting, even when no a:r is present.
      base: runs.some((r) => r.text)
        ? base
        : textStyle(child(p, 'endParaRPr'), base, theme),
      before: space('spcBef'),
      after: space('spcAft'),
      level: Number(attr(pp, 'lvl', 0)),
      margin: indent('marL'),
      marginRight: indent('marR'),
      indent: indent('indent'),
      lineHeight,
      bullet: bullet?.localName === 'buChar' ? attr(bullet, 'char') : '',
    };
  });
}
function matchPlaceholder(node, tree) {
  const ph = desc(node, 'ph');
  if (!ph) return;
  const candidates = children(tree).filter((n) => desc(n, 'ph'));
  const idx = attr(ph, 'idx', '0'),
    type = attr(ph, 'type', 'obj');
  return (
    candidates.find(
      (n) =>
        attr(desc(n, 'ph'), 'idx', '0') === idx &&
        attr(desc(n, 'ph'), 'type', 'obj') === type
    ) ||
    candidates.find((n) => attr(desc(n, 'ph'), 'idx', '0') === idx) ||
    candidates.find((n) => attr(desc(n, 'ph'), 'type', 'obj') === type)
  );
}
const simplePresets = new Set(['rect', 'roundRect', 'ellipse', 'triangle', 'line']);
function readShape(n, ctx, index, layer, master) {
  if (['nvGrpSpPr', 'grpSpPr', 'extLst'].includes(n.localName)) return null;
  const styles = [n, layer, master].filter(Boolean);
  const props = styles.map((s) => child(s, 'spPr') || child(s, 'grpSpPr'));
  const xfrm = first(
    ...styles.map((s, i) => child(props[i], 'xfrm') || child(s, 'xfrm'))
  );
  const off = child(xfrm, 'off'),
    ext = child(xfrm, 'ext');
  const info = desc(n, 'cNvPr'),
    name = attr(info, 'name', 'Object');
  const preset = first(...props.map((p) => child(p, 'prstGeom')));
  const geom = attr(preset, 'prst');
  const presetOptions = readPresetOptions(preset);
  const body = child(n, 'txBody');
  const contours =
    readContours(child(props[0], 'custGeom'), {
      w: Number(attr(ext, 'cx')),
      h: Number(attr(ext, 'cy')),
    }) || presetOptions.contours;
  let kind;
  if (
    n.localName === 'sp' &&
    ['1', 'true'].includes(attr(desc(n, 'cNvSpPr'), 'txBox'))
  )
    kind = 'text';
  else if (n.localName === 'pic') kind = 'image';
  else if (n.localName === 'grpSp') kind = 'group';
  else if (n.localName === 'graphicFrame') kind = 'unsupported';
  else if (contours) {
    const connector =
      n.localName === 'cxnSp' ||
      contours === presetOptions.contours ||
      (!body && contours.length === 1 && contours[0].fillMode === 'none');
    kind = connector && contours.every((c) => !c.closed) ? 'line' : 'path';
  } else if (simplePresets.has(geom)) kind = geom;
  else if (presetOptions.calloutShape) kind = 'callout';
  else if (n.localName === 'cxnSp') kind = 'line';
  else kind = body && !geom ? 'text' : 'unsupported';
  const ln = child(props[0], 'ln'),
    lnRef = child(child(n, 'style'), 'lnRef');
  const defaultStroke = kind === 'line' ? '#222521' : null;
  const inheritedStroke =
    Number(attr(lnRef, 'idx')) > 0
      ? color(lnRef, ctx.theme, defaultStroke)
      : defaultStroke;
  const obj = shape(
    kind,
    name,
    points(off, 'x'),
    points(off, 'y'),
    points(ext, 'cx'),
    points(ext, 'cy'),
    {
      source: index,
      officeId: attr(info, 'id'),
      ...readLayerFlags(n),
      rotation: Number(attr(xfrm, 'rot', 0)) / 60000,
      flipH: ['1', 'true'].includes(attr(xfrm, 'flipH')),
      flipV: ['1', 'true'].includes(attr(xfrm, 'flipV')),
      fill: color(
        child(props[0], 'solidFill'),
        ctx.theme,
        child(props[0], 'noFill')
          ? null
          : color(desc(child(n, 'style'), 'fillRef'), ctx.theme)
      ),
      stroke: color(
        child(ln, 'solidFill'),
        ctx.theme,
        child(ln, 'noFill') ? null : inheritedStroke
      ),
      strokeWidth: points(ln, 'w', 1),
      ...presetOptions,
      ...(contours ? { contours } : {}),
      ...readLineStyle(ln),
    }
  );
  const table = n.localName === 'graphicFrame' && desc(n, 'tbl');
  if (table) {
    obj.kind = 'table';
    obj.table = readTable(table, ctx.theme, color, readParagraphs);
  }
  if (n.localName === 'pic') {
    const crop = child(child(n, 'blipFill'), 'srcRect');
    obj.crop = ['l', 't', 'r', 'b'].map(
      (k) => Number(attr(crop, k, 0)) / 100000
    );
    readPictureMedia(n, obj, ctx.rels, ctx.media);
  }
  if (n.localName === 'grpSp') {
    const o = child(xfrm, 'chOff'),
      e = child(xfrm, 'chExt');
    obj.childBox = [
      points(o, 'x'),
      points(o, 'y'),
      points(e, 'cx', obj.w) || 1,
      points(e, 'cy', obj.h) || 1,
    ];
    obj.items = children(n)
      .map((s, i) => readShape(s, ctx, i))
      .filter(Boolean);
    fitGroup(obj);
  }
  if (body) {
    const ph = desc(child(n, 'nvSpPr'), 'ph');
    if (ph) {
      obj.placeholder = Object.fromEntries(
        [...ph.attributes].map((a) => [a.name, a.value])
      );
      if (kind === 'rect' || kind === 'unsupported') obj.kind = 'text';
    }
    const bodies = styles.map((s) => child(s, 'txBody'));
    const bps = bodies.map((b) => child(b, 'bodyPr'));
    const bodyAttr = (key) => first(...bps.map((b) => attr(b, key)));
    const fitting = bps
      .map((b) =>
        children(b).find((c) =>
          ['spAutoFit', 'normAutofit', 'noAutofit'].includes(c.localName)
        )
      )
      .find(Boolean);
    const noWrap = bodyAttr('wrap') === 'none';
    obj.autoWidth = noWrap && fitting?.localName === 'spAutoFit';
    if (noWrap && !obj.autoWidth) obj.noWrap = true;
    if (['1', 'true'].includes(bodyAttr('spcFirstLastPara')))
      obj.spaceAtEdges = true;
    obj.inset = ['lIns', 'tIns', 'rIns', 'bIns'].map((k, i) =>
      points(
        bps.find((b) => b?.hasAttribute(k)),
        k,
        [7.2, 3.6, 7.2, 3.6][i]
      )
    );
    const anchor = bodyAttr('anchor');
    obj.valign = { ctr: 'middle', b: 'bottom' }[anchor] || 'top';
    const placeholder = attr(
      desc(n, 'ph'),
      'type',
      attr(desc(layer, 'ph'), 'type', 'obj')
    );
    const title = ['title', 'ctrTitle'].includes(placeholder);
    if (title && obj.placeholder) obj.placeholder.type ??= placeholder;
    const masterStyle = desc(
      ctx.master,
      title ? 'titleStyle' : desc(n, 'ph') ? 'bodyStyle' : 'otherStyle'
    );
    const textStyles = [
      { list: ctx.defaults },
      { list: masterStyle },
      ...styles.map((source, index) => ({
        list: child(bodies[index], 'lstStyle'),
        color: color(child(child(source, 'style'), 'fontRef'), ctx.theme),
      })).reverse(),
    ];
    obj.paragraphs = readParagraphs(children(body, 'p'), ctx.theme, textStyles, title);
    obj.text = obj.paragraphs
      .map((p) => p.runs.map((r) => r.text).join(''))
      .join('\n');
    const firstPara = obj.paragraphs[0],
      s = firstPara?.runs.find((r) => r.text) || firstPara?.base;
    if (s)
      for (const k of [
        'font',
        'eastAsianFont',
        'fontCharset',
        'eastAsianCharset',
        'fallbackFont',
        'eastAsianFallback',
        'lang',
        'altLang',
        'kern',
        'size',
        'color',
        'bold',
        'italic',
        'underline',
        'strike',
        'letterSpacing',
      ])
        obj[k] = s[k];
    obj.lineHeight = firstPara?.lineHeight;
    obj.align = firstPara?.align || 'left';
  }
  return obj;
}
export function readSlidePage({
  xml,
  media,
  doc,
  pres,
  page,
  rel,
  layoutPath,
  getRels = (p) => relationships(xml, p),
}) {
  const layout = doc(layoutPath);
  const masterPath =
      layoutPath &&
      getRels(layoutPath).find((r) => r.type === 'slideMaster')?.target,
    master = doc(masterPath);
  const themePath =
    masterPath &&
    getRels(masterPath).find((r) => r.type === 'theme')?.target;
  const theme = themeFor(doc(themePath), master, layout, page);
  const ctx = {
    rels: rel,
    theme,
    master,
    media,
    defaults: desc(pres, 'defaultTextStyle'),
  };
  const lt = desc(layout, 'spTree'),
    mt = desc(master, 'spTree');
  const nodes = children(desc(page, 'spTree'));
  const items = nodes
    .map((n, idx) => {
      if (isPageNumberShape(n)) return null;
      const ln = matchPlaceholder(n, lt);
      return readShape(n, ctx, idx, ln, matchPlaceholder(ln || n, mt));
    })
    .filter(Boolean);
  const bg = first(
    ...[page, layout, master].map(
      (d) =>
        color(desc(desc(d, 'bgPr'), 'solidFill'), theme) ||
        color(desc(d, 'bgRef'), theme)
    ),
    '#FFFFFF'
  );
  const name = attr(desc(page, 'cSld'), 'name');
  const s = {
    ...slide(name, bg, items),
    layoutPath,
    themeColors: Object.values(theme.colors)
      .filter((v) => /^[\da-f]{6}$/i.test(v))
      .map((v) => '#' + v),
  };
  for (const [tree, path, show] of [
    [
      mt,
      masterPath,
      attr(layout?.documentElement, 'showMasterSp') !== '0' &&
        attr(page.documentElement, 'showMasterSp') !== '0',
    ],
    [lt, layoutPath, attr(page.documentElement, 'showMasterSp') !== '0'],
  ]) {
    if (show && path) {
      const backContext = { ...ctx, rels: getRels(path) };
      s.back.push(
        ...children(tree)
          .filter((n) => !desc(n, 'ph'))
          .map((n, i) => readShape(n, backContext, i))
          .filter(Boolean)
      );
    }
  }
  return s;
}
export function importDeck(parts) {
  const { xml, media } = parts;
  const rootRels = parse(xml['_rels/.rels'] || '<Relationships/>');
  const office = children(rootRels.documentElement).find((n) =>
    attr(n, 'Type').endsWith('/officeDocument')
  );
  const presPath = resolve('', attr(office, 'Target', 'ppt/presentation.xml'));
  if (!xml[presPath]) throw Error('The presentation part is missing.');
  const cache = new Map(),
    doc = (p) => {
      if (!xml[p]) return;
      if (!cache.has(p)) cache.set(p, parse(xml[p]));
      return cache.get(p);
    };
  const relationCache = new Map(),
    getRels = (p) => {
      if (!relationCache.has(p))
        relationCache.set(p, relationships(xml, p, doc));
      return relationCache.get(p);
    };
  const pres = doc(presPath),
    targets = new Map(getRels(presPath).map((r) => [r.id, r.target])),
    sz = desc(pres, 'sldSz');
  const slidesToRepair = new Set();
  const pageNumberLabels = new Map();
  const slides = children(desc(pres, 'sldIdLst'), 'sldId').map((id, i) => {
    const source = targets.get(rid(id));
    if (!xml[source]) throw Error('Slide ' + (i + 1) + ' is missing.');
    // Each slide is consumed once. Only shared parts need to stay in the DOM cache.
    const page = parse(xml[source]),
      rel = getRels(source),
      layoutPath = rel.find((r) => r.type === 'slideLayout')?.target;
    if (customConnectors(page).length) slidesToRepair.add(source);
    const label = readPageNumberLabel(page);
    if (label) pageNumberLabels.set(source, label);
    const content = readSlidePage({
      xml, media, doc, pres, page, rel, layoutPath, getRels,
    });
    if (!rel.some((link) => link.type === 'comments') && detectShapeTables(content, page))
      slidesToRepair.add(source);
    return {
      ...content,
      hidden: ['0', 'false'].includes(attr(page.documentElement, 'show')),
      notes: readNotes(rel.find((r) => r.type === 'notesSlide')?.target, doc),
      source,
      relId: rid(id),
      slideId: attr(id, 'id'),
    };
  });
  if (!slides.length)
    throw Error('This presentation contains no editable slides.');
  return {
    deck: readDocumentMetadata(
      {
        w: points(sz, 'cx', 960), h: points(sz, 'cy', 540), slides,
        // Older files stored the numbering preference on the individual shapes.
        showPageNumbers: hasPageNumberSetting(pres) || pageNumberLabels.size > 0,
      },
      xml,
      presPath,
      doc
    ),
    presPath,
    slidesToRepair,
    pageNumberLabels,
  };
}
