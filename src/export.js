import { writeOfficeCopy } from './office-copy.js';
import { layoutPatches, placeholderShape } from './slide-layouts.js';
import {
  geometryXML,
  strokeXML,
  connectorXML,
  customConnectors,
  connectorToFreeform,
  patchVector,
} from './vector-xml.js';
import { writeDocumentMetadata } from './document-metadata.js';
import { syncLayerTree, groupXML } from './layer-xml.js';
import { sourceLayers, tableFrameXML, writeTable } from './table-xml.js';
import { createPictureWriter, discardUnlinkedMedia } from './media-xml.js';
import {
  A,
  P,
  R,
  PKG,
  TYPES,
  ns,
  namespaceDialect,
  attr,
  child,
  children,
  desc,
  emu,
  esc,
  parse,
  rawSlide,
  relative,
  resolve,
  relfile,
  rels,
  rid,
  rgbColor,
  serialize,
  solid,
} from './xml.js';
import { relationships } from './import.js';
import { updateText } from './text.js';
import { hasTextFrame, slideSizes } from './model.js';
import {
  isPageNumberShape, pageNumberColor, pageNumberItem, pageNumbers,
  readPageNumberLabel, writePageNumberSetting,
} from './page-numbers.js';
import { sameSlideSize } from './slide-size.js';
import { template, slideType } from './template.js';

const xfrm = (o) =>
  `<a:xfrm${o.rotation ? ' rot="' + Math.round(o.rotation * 60000) + '"' : ''}${o.flipH ? ' flipH="1"' : ''}${o.flipV ? ' flipV="1"' : ''}><a:off x="${emu(o.x)}" y="${emu(o.y)}"/><a:ext cx="${emu(o.w)}" cy="${emu(o.h)}"/></a:xfrm>`;
const align = (s) =>
  ({ left: 'l', right: 'r', center: 'ctr', justify: 'just' })[s] || 'l';
const typefaces = (o) =>
  ['latin', 'ea', 'cs']
    .map((s) => {
      const font = s === 'ea' ? o.eastAsianFont || o.font : o.font;
      const charset = s === 'ea' ? o.eastAsianCharset : o.fontCharset;
      return `<a:${s} typeface="${esc(font)}"${charset ? ` charset="${esc(charset)}"` : ''}/>`;
    })
    .join('');
function lineSpacingXml(value) {
  return typeof value === 'string'
    ? '<a:spcPts val="' + Math.round(parseFloat(value) * 100) + '"/>'
    : '<a:spcPct val="' + Math.round((value || 1) * 100000) + '"/>';
}
function paragraphsOf(o) {
  let paragraphs = o.paragraphs;
  if (
    paragraphs &&
    paragraphs.map((p) => p.runs.map((r) => r.text).join('')).join('\n') !==
      o.text
  ) {
    const normalized = { ...o };
    updateText(normalized, o.text);
    paragraphs = normalized.paragraphs;
  }
  return (
    paragraphs ?? o.text.split('\n').map((text) => ({ runs: [{ ...o, text }] }))
  );
}
const runProps = (style) =>
  `lang="${esc(style.lang || 'ja-JP')}"` +
  (style.altLang ? ` altLang="${esc(style.altLang)}"` : '') +
  (style.kern != null ? ` kern="${Math.round(style.kern * 100)}"` : '') +
  (style.underline ? ` u="${esc(style.underline)}"` : '') +
  (style.strike ? ` strike="${esc(style.strike)}"` : '') +
  ` spc="${Math.round((style.letterSpacing || 0) * 100)}" sz="${Math.round(style.size * 100)}" b="${Number(Boolean(style.bold))}" i="${Number(Boolean(style.italic))}"`;
const runPaint = (style) =>
  solid(style.color) +
  (style.highlight
    ? `<a:highlight>${rgbColor(style.highlight)}</a:highlight>`
    : '');
function runProperties(run, tag = 'rPr') {
  return `<a:${tag} ${runProps(run)}>${runPaint(run)}${typefaces(run)}</a:${tag}>`;
}
function paragraphXml(p, o, writeDefaults = false) {
  const style = p.base || o;
  const bullet = p.bullet
    ? `<a:buChar char="${esc(p.bullet)}"/>`
    : '<a:buNone/>';
  const defaults = writeDefaults ? runProperties(style, 'defRPr') : '';
  const props = `<a:pPr${p.level ? ' lvl="' + p.level + '"' : ''} algn="${align(p.align || o.align)}" marL="${emu(p.margin || 0)}" marR="${emu(p.marginRight || 0)}" indent="${emu(p.indent || 0)}"><a:lnSpc>${lineSpacingXml(p.lineHeight ?? o.lineHeight)}</a:lnSpc><a:spcBef><a:spcPts val="${Math.round((p.before || 0) * 100)}"/></a:spcBef><a:spcAft><a:spcPts val="${Math.round((p.after || 0) * 100)}"/></a:spcAft>${bullet}${defaults}</a:pPr>`;
  const text = p.runs
    .map((run) => {
      const attrs = runProperties(run);
      return run.text
        .split('\n')
        .map((line) => `<a:r>${attrs}<a:t>${esc(line)}</a:t></a:r>`)
        .join(`<a:br>${attrs}</a:br>`);
    })
    .join('');
  return `<a:p>${props}${text}<a:endParaRPr ${runProps(style)}>${runPaint(style)}${typefaces(style)}</a:endParaRPr></a:p>`;
}
function textBody(o) {
  const [l, t, r, b] = o.inset.map(emu);
  const runs = paragraphsOf(o).map((p) => paragraphXml(p, o)).join('');
  return `<p:txBody><a:bodyPr wrap="${o.autoWidth || o.noWrap ? 'none' : 'square'}"${o.spaceAtEdges ? ' spcFirstLastPara="1"' : ''} lIns="${l}" tIns="${t}" rIns="${r}" bIns="${b}" anchor="${{ middle: 'ctr', bottom: 'b' }[o.valign] || 't'}">${o.autoWidth ? '<a:spAutoFit/>' : '<a:noAutofit/>'}</a:bodyPr><a:lstStyle/>${runs}</p:txBody>`;
}
function shapeXML(o, id) {
  if (o.kind === 'line' && !o.contours) return connectorXML(o, id, xfrm(o));
  const name = `<p:cNvPr id="${id}" name="${esc(o.name)}"/>`;
  return `<p:sp><p:nvSpPr>${name}<p:cNvSpPr${o.kind === 'text' ? ' txBox="1"' : ''}/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(o)}${geometryXML(o)}${solid(o.fill)}${strokeXML(o)}</p:spPr>${hasTextFrame(o) ? textBody(o) : ''}</p:sp>`;
}
const fragment = (doc, xml) =>
  doc.importNode(
    parse(`<p:root ${ns}>${xml}</p:root>`).documentElement.firstElementChild,
    true
  );
function ensure(parent, space, tag, before) {
  const name = tag.split(':').pop();
  let n = child(parent, name);
  if (!n) {
    n = parent.ownerDocument.createElementNS(space, tag);
    parent.insertBefore(n, before || null);
  }
  return n;
}
const fillNames = ['noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill'];
const runPropertyOrder = [
  'ln', ...fillNames, 'effectLst', 'effectDag', 'highlight', 'uLnTx', 'uLn',
  'uFillTx', 'uFill', 'latin', 'ea', 'cs', 'sym', 'hlinkClick',
  'hlinkMouseOver', 'rtl', 'extLst',
];
function replacePaint(parent, hex, before) {
  children(parent)
    .filter((n) => fillNames.includes(n.localName))
    .forEach((n) => n.remove());
  parent.insertBefore(
    fragment(parent.ownerDocument, solid(hex)),
    before || null
  );
}
const textRuns = (p) =>
  children(p).filter((r) => ['r', 'fld', 'br'].includes(r.localName));

function copyRunProperties(doc, source) {
  if (!source) return null;
  const props = doc.createElementNS(A, 'a:rPr');
  for (const a of source.attributes)
    props.setAttributeNS(a.namespaceURI, a.name, a.value);
  for (const c of source.childNodes) props.append(c.cloneNode(true));
  return props;
}

// A moved run can inherit a different paragraph font or color. Fill in the
// resolved style and retain source-only properties such as hyperlinks and fields.
function movedRunProperties(doc, run, source) {
  if (!source) return fragment(doc, runProperties(run));
  const props = source.cloneNode(true);
  const defaults = fragment(doc, runProperties(run));
  for (const a of defaults.attributes)
    if (!props.hasAttributeNS(a.namespaceURI, a.localName))
      props.setAttributeNS(a.namespaceURI, a.name, a.value);
  for (const value of children(defaults)) {
    const names = fillNames.includes(value.localName) ? fillNames : [value.localName];
    if (children(props).some((n) => names.includes(n.localName))) continue;
    const before = children(props).find(
      (n) => runPropertyOrder.indexOf(n.localName) > runPropertyOrder.indexOf(value.localName)
    );
    props.insertBefore(value, before || null);
  }
  return props;
}

function writeEditedParagraphs(body, o, old) {
  const doc = body.ownerDocument;
  const sources = children(body, 'p');
  const sourceRuns = sources.map(textRuns);
  const rows = paragraphsOf(o);
  const styles = [];
  // The source indexes identify original XML even after repeated splits,
  // merges and saves. All clones are made from the untouched source nodes.
  for (const row of rows) {
    const sourceIndex = row.sourceParagraph;
    const source = sources[sourceIndex];
    const prior = old.paragraphs?.[sourceIndex];
    if (!source || !prior) {
      const node = fragment(doc, paragraphXml(row, o, body.namespaceURI === A));
      body.insertBefore(node, sources[0] || null);
      styles.push({ current: row, prior: row });
      continue;
    }
    const node = source.cloneNode(true);
    body.insertBefore(node, sources[0]);
    if (
      row.runs.length === prior.runs.length &&
      row.runs.every(
        (r, i) =>
          r.text === prior.runs[i].text &&
          r.sourceParagraph === sourceIndex &&
          r.sourceRun === i
      )
    ) {
      styles.push({ current: row, prior });
      continue;
    }
    const end = child(node, 'endParaRPr');
    textRuns(node).forEach((r) => r.remove());
    const currentRuns = [],
      priorRuns = [];
    for (const run of row.runs) {
      const origin = sourceRuns[run.sourceParagraph]?.[run.sourceRun];
      const previous =
        old.paragraphs[run.sourceParagraph]?.runs[run.sourceRun] || prior.base;
      const sourceProps = origin ? child(origin, 'rPr') : end;
      const moved = origin && run.sourceParagraph !== sourceIndex;
      // Keep the editor's soft line breaks as DrawingML breaks. An empty
      // segment on either side of a break is not another empty paragraph.
      const tokens = run.text.match(/[^\n]+|\n/g) || [''];
      for (const token of tokens) {
        const isBreak = token === '\n';
        const element =
          origin && (origin.localName === 'br') === isBreak
            ? origin.cloneNode(true)
            : doc.createElementNS(A, isBreak ? 'a:br' : 'a:r');
        child(element, 'rPr')?.remove();
        const props = moved
          ? movedRunProperties(doc, run, sourceProps)
          : copyRunProperties(doc, sourceProps);
        if (props) element.insertBefore(props, element.firstChild);
        if (!isBreak) ensure(element, A, 'a:t').textContent = token;
        node.insertBefore(element, end || null);
        currentRuns.push(run);
        priorRuns.push(previous);
      }
    }
    styles.push({
      current: { ...row, runs: currentRuns },
      prior: { ...prior, runs: priorRuns },
    });
  }
  for (const p of sources) p.remove();
  return styles;
}
function patchOriginal(n, o, old, reparented = false) {
  const changed = (k) => o[k] !== old[k];
  if (changed('name')) desc(n, 'cNvPr')?.setAttribute('name', o.name);
  if (
    reparented ||
    (o.kind === 'group' && o.childBox.some((v, i) => v !== old.childBox[i])) ||
    ['x', 'y', 'w', 'h', 'rotation', 'flipH', 'flipV'].some(changed)
  ) {
    const parent =
      n.localName === 'graphicFrame'
        ? n
        : child(n, 'grpSpPr') || child(n, 'spPr');
    if (parent) {
      const frame = n.localName === 'graphicFrame';
      const xf = ensure(
        parent,
        frame ? P : A,
        frame ? 'p:xfrm' : 'a:xfrm',
        frame ? child(n, 'graphic') : parent.firstElementChild
      );
      const off = ensure(xf, A, 'a:off', xf.firstElementChild);
      const ext = ensure(xf, A, 'a:ext', off.nextElementSibling);
      for (const [el, k, v] of [
        [off, 'x', o.x],
        [off, 'y', o.y],
        [ext, 'cx', o.w],
        [ext, 'cy', o.h],
      ])
        el.setAttribute(k, emu(v));
      if (o.kind === 'group') {
        const childOff = ensure(xf, A, 'a:chOff', ext.nextElementSibling);
        const childExt = ensure(xf, A, 'a:chExt', childOff.nextElementSibling);
        const [x, y, w, h] = o.childBox;
        childOff.setAttribute('x', emu(x));
        childOff.setAttribute('y', emu(y));
        childExt.setAttribute('cx', emu(w));
        childExt.setAttribute('cy', emu(h));
      }
      for (const key of ['flipH', 'flipV'])
        if (changed(key)) xf.setAttribute(key, o[key] ? '1' : '0');
      if (changed('rotation'))
        xf.setAttribute('rot', Math.round(o.rotation * 60000));
    }
  }
  if (o.kind === 'table')
    return writeTable(n, o, old, fragment, writeCellText);
  if (changed('fill') && child(n, 'spPr')) {
    const sp = child(n, 'spPr');
    replacePaint(
      sp,
      o.fill,
      children(sp).find((el) =>
        ['ln', 'effectLst', 'effectDag', 'scene3d', 'sp3d', 'extLst'].includes(
          el.localName
        )
      )
    );
  }
  patchVector(n, o, old, fragment);
  patchText(n, o, old);
}
function patchText(n, o, old) {
  const doc = n.ownerDocument,
    changed = (k) => o[k] !== old[k];
  const body = child(n, 'txBody');
  let editedStyles;
  // A paragraph break and a soft break have the same flattened text.
  const paragraphsChanged =
    o.paragraphs?.length !== old.paragraphs?.length ||
    o.paragraphs?.some(
      (p, i) =>
        p.runs.map((r) => r.text).join('') !==
        old.paragraphs?.[i]?.runs.map((r) => r.text).join('')
    );
  if (changed('text') || paragraphsChanged) {
    if (body) editedStyles = writeEditedParagraphs(body, o, old);
    else n.appendChild(fragment(doc, textBody(o)));
  }
  const tb = child(n, 'txBody');
  if (!tb) return;
  if (JSON.stringify(old.inset) !== JSON.stringify(o.inset)) {
    const props = ensure(tb, A, 'a:bodyPr', tb.firstElementChild);
    ['lIns', 'tIns', 'rIns', 'bIns'].forEach((k, i) =>
      props.setAttribute(k, emu(o.inset[i]))
    );
  }
  if (Boolean(o.autoWidth) !== Boolean(old.autoWidth)) {
    const props = ensure(tb, A, 'a:bodyPr', tb.firstElementChild);
    props.setAttribute('wrap', o.autoWidth || o.noWrap ? 'none' : 'square');
    const target = fragment(
      doc,
      o.autoWidth ? '<a:spAutoFit/>' : '<a:noAutofit/>'
    );
    const existing = children(props).find((el) =>
      ['spAutoFit', 'noAutofit', 'normAutofit'].includes(el.localName)
    );
    if (existing) existing.replaceWith(target);
    else
      props.insertBefore(
        target,
        child(props, 'scene3d') ||
          child(props, 'sp3d') ||
          child(props, 'extLst') ||
          null
      );
  }
  for (const [paragraphIndex, p] of children(tb, 'p').entries()) {
    const current =
        editedStyles?.[paragraphIndex]?.current ||
        o.paragraphs?.[paragraphIndex] ||
        o,
      prior =
        editedStyles?.[paragraphIndex]?.prior ||
        old.paragraphs?.[paragraphIndex] ||
        old;
    if (current && prior) {
      const ppr = () => ensure(p, A, 'a:pPr', p.firstElementChild);
      const newPlaceholderParagraph =
        o.placeholder && current.runs && !old.paragraphs?.[paragraphIndex];
      if (
        newPlaceholderParagraph ||
        (current.bullet || '') !== (prior.bullet || '')
      ) {
        const parent = ppr();
        children(parent)
          .filter((el) =>
            ['buNone', 'buAutoNum', 'buChar', 'buBlip'].includes(el.localName)
          )
          .forEach((el) => el.remove());
        const bullet = fragment(
          doc,
          current.bullet
            ? `<a:buChar char="${esc(current.bullet)}"/>`
            : '<a:buNone/>'
        );
        parent.insertBefore(
          bullet,
          children(parent).find((el) =>
            ['tabLst', 'defRPr', 'extLst'].includes(el.localName)
          ) || null
        );
      }
      if ((current.level || 0) !== (prior.level || 0))
        ppr().setAttribute('lvl', current.level || 0);
      if (newPlaceholderParagraph || current.margin !== prior.margin)
        ppr().setAttribute('marL', emu(current.margin || 0));
      if (current.marginRight !== prior.marginRight)
        ppr().setAttribute('marR', emu(current.marginRight || 0));
      if (newPlaceholderParagraph || current.indent !== prior.indent)
        ppr().setAttribute('indent', emu(current.indent || 0));
      for (const [key, element] of [
        ['before', 'spcBef'],
        ['after', 'spcAft'],
        ['lineHeight', 'lnSpc'],
      ]) {
        if (current[key] === prior[key] && !newPlaceholderParagraph) continue;
        const val =
          element === 'lnSpc' && typeof current.lineHeight === 'string'
            ? parseFloat(current.lineHeight)
            : current[key];
        if (!Number.isFinite(val)) continue;
        const parent = ppr(),
          oldSpacing = child(parent, element),
          spacing = fragment(
            doc,
            `<a:${element}>${element === 'lnSpc' ? lineSpacingXml(current.lineHeight) : '<a:spcPts val="' + Math.round(val * 100) + '"/>'}</a:${element}>`
          );
        if (oldSpacing) oldSpacing.replaceWith(spacing);
        else {
          const order = ['lnSpc', 'spcBef', 'spcAft'];
          const insert = children(parent).find(
            (e) =>
              !order.includes(e.localName) ||
              order.indexOf(e.localName) > order.indexOf(element)
          );
          parent.insertBefore(spacing, insert || null);
        }
      }
    }
    if (current.align !== prior.align || changed('align'))
      ensure(p, A, 'a:pPr', p.firstElementChild).setAttribute(
        'algn',
        align(current.align || o.align)
      );
    const styleChanged = (key) =>
      changed(key) ||
      Boolean(
        current.base &&
        prior.base &&
        (current.base[key] !== prior.base[key] ||
          current.runs.some(
            (r, i) => prior.runs[i] && r[key] !== prior.runs[i][key]
          ))
      );
    if (
      ![
        'size',
        'font',
        'eastAsianFont',
        'bold',
        'italic',
        'underline',
        'strike',
        'color',
        'letterSpacing',
      ].some(styleChanged)
    )
      continue;
    const ppr = ensure(p, A, 'a:pPr', p.firstElementChild);
    const props = [
      ensure(ppr, A, 'a:defRPr', child(ppr, 'extLst')),
      ...children(p)
        .filter((r) => ['r', 'br', 'fld'].includes(r.localName))
        .map((r) => ensure(r, A, 'a:rPr', r.firstElementChild)),
      ensure(p, A, 'a:endParaRPr'),
    ];
    for (const [i, rp] of props.entries()) {
      const style = current.runs?.[i - 1] || current.base || o;
      const size = style.size;
      for (const [k, xmlKey, v] of [
        ['size', 'sz', Math.round(size * 100)],
        ['letterSpacing', 'spc', Math.round((style.letterSpacing || 0) * 100)],
        ['bold', 'b', +style.bold],
        ['italic', 'i', +style.italic],
        ['underline', 'u', style.underline || 'none'],
        ['strike', 'strike', style.strike || 'noStrike'],
      ])
        if (styleChanged(k)) rp.setAttribute(xmlKey, v);
      if (styleChanged('color'))
        replacePaint(
          rp,
          style.color,
          children(rp).find(
            (el) =>
              el.localName !== 'ln' && !fillNames.includes(el.localName)
          )
        );
      if (styleChanged('font') || styleChanged('eastAsianFont')) {
        const order = [
          'latin',
          'ea',
          'cs',
          'sym',
          'hlinkClick',
          'hlinkMouseOver',
          'rtl',
          'extLst',
        ];
        for (const f of order.slice(0, 3)) {
          const face = ensure(
            rp,
            A,
            'a:' + f,
            children(rp).find(
              (el) => order.indexOf(el.localName) > order.indexOf(f)
            )
          );
          const name =
            f === 'ea' ? style.eastAsianFont || style.font : style.font;
          if (attr(face, 'typeface') !== name) {
            face.removeAttribute('panose');
            face.removeAttribute('pitchFamily');
          }
          face.setAttribute('typeface', name);
          const charset =
            f === 'ea' ? style.eastAsianCharset : style.fontCharset;
          if (charset) face.setAttribute('charset', charset);
          else face.removeAttribute('charset');
        }
      }
    }
  }
}
// Cell alignment and margins live on tcPr. Pass only paragraph data to the
// shared writer so vertical alignment cannot override paragraph alignment.
function writeCellText(node, cell, prior) {
  const content = ({ paragraphs, text }) => ({
    paragraphs,
    text: text ?? paragraphs.map((p) => p.runs.map((r) => r.text).join('')).join('\n'),
  });
  const current = content(cell);
  const body = child(node, 'txBody');
  if (prior && body) return patchText(node, current, content(prior));
  const paragraphs = paragraphsOf(current)
    .map((p) => paragraphXml(p, current, true))
    .join('');
  const created = fragment(
    node.ownerDocument,
    `<a:txBody><a:bodyPr/><a:lstStyle/>${paragraphs || '<a:p/>'}</a:txBody>`
  );
  if (body) body.replaceWith(created);
  else node.insertBefore(created, node.firstElementChild);
}
export function exportDeck(deck, base, assets = {}) {
  const original = base?.parts || template();
  const resized = !sameSlideSize(deck, base?.deck || slideSizes[0]);
  const addedLayouts = layoutPatches(deck, original.xml, base);
  const source = { ...original, xml: { ...original.xml, ...addedLayouts } },
    xml = source.xml;
  const commentNodes = new Map();
  const changes = { xml: base ? { ...addedLayouts } : { ...xml }, media: {} };
  const presPath = base?.presPath || 'ppt/presentation.xml',
    dir = presPath.slice(0, presPath.lastIndexOf('/') + 1);
  const pres = parse(xml[presPath]),
    pr = parse(xml[relfile(presPath)]),
    types = parse(xml['[Content_Types].xml']);
  const list =
    desc(pres, 'sldIdLst') ||
    ensure(pres.documentElement, P, 'p:sldIdLst', desc(pres, 'sldSz'));
  if (resized) {
    const size = ensure(
      pres.documentElement, P, 'p:sldSz', list.nextElementSibling
    );
    size.setAttribute('cx', emu(deck.w));
    size.setAttribute('cy', emu(deck.h));
    size.removeAttribute('type');
  }
  const numbers = pageNumbers(deck);
  const settingChanged = writePageNumberSetting(pres, deck.showPageNumbers);
  const order = [];
  const detachedMedia = new Set();
  let sequence = Math.max(
      255,
      ...children(list).map((n) => Number(attr(n, 'id')))
    ),
    partIndex = 1,
    structure = false,
    typesChanged = false;
  function relation(doc, type, target) {
    let i = 1;
    const root = doc.documentElement,
      used = new Set(children(root).map((el) => attr(el, 'Id')));
    while (used.has('rId' + i)) i++;
    const el = doc.createElementNS(PKG, 'Relationship');
    el.setAttribute('Id', 'rId' + i);
    el.setAttribute('Type', R + '/' + type);
    el.setAttribute('Target', target);
    root.appendChild(el);
    return 'rId' + i;
  }
  const defaultLayout = Object.keys(xml).find((p) =>
    /\/slideLayouts\/[^/]+\.xml$/.test(p)
  );
  for (const s of deck.slides) {
    const old = base?.deck.slides.find((x) => x.id === (s.copyOf || s.id));
    const pageNumber = numbers.get(s.id);
    const priorLabel = base?.pageNumberLabels
      ? base.pageNumberLabels.get(old?.source)
      : old?.source && readPageNumberLabel(parse(xml[old.source]));
    const labelChanged = pageNumber
      ? resized ||
        priorLabel?.text !== String(pageNumber) ||
        priorLabel?.color !== pageNumberColor(s.bg)
      : Boolean(priorLabel);
    if (s.relId) order.push(s.relId);
    if (
      old &&
      !base.slidesToRepair?.has(old.source) &&
      !labelChanged &&
      JSON.stringify(s) === JSON.stringify(old)
    )
      continue;
    let path = s.source,
      sr,
      doc;
    if (!path) {
      do {
        path = dir + 'slides/slide' + partIndex + '.xml';
        partIndex++;
      } while (xml[path] || changes.xml[path]);
      const rel = relation(pr, 'slide', relative(presPath, path));
      order.push(rel);
      const si = pres.createElementNS(P, 'p:sldId');
      si.setAttribute('id', ++sequence);
      si.setAttributeNS(R, 'r:id', rel);
      list.appendChild(si);
      const override = types.createElementNS(TYPES, 'Override');
      override.setAttribute('PartName', '/' + path);
      override.setAttribute('ContentType', slideType);
      types.documentElement.appendChild(override);
      structure = true;
      typesChanged = true;
    }
    if (old?.source) {
      doc = parse(xml[old.source]);
      sr = parse(xml[relfile(old.source)] || rels([]));
      if (s.copyOf) {
        // Notes and comments are allocated anew by writeDocumentMetadata.
        // The remaining relationships keep layout, animations, media and charts.
        for (const r of children(sr.documentElement)) {
          if (/\/(notesSlide|comments)$/.test(attr(r, 'Type'))) r.remove();
          else if (attr(r, 'TargetMode') !== 'External')
            r.setAttribute(
              'Target',
              relative(path, resolve(old.source, attr(r, 'Target')))
            );
        }
        for (const ref of [...doc.getElementsByTagNameNS('*', 'commentRel')])
          ref.remove();
        const creation = desc(child(desc(doc, 'cSld'), 'extLst'), 'creationId');
        if (creation?.hasAttribute('val'))
          creation.setAttribute('val', parseInt(s.id.slice(0, 8), 16));
        doc.documentElement.removeAttribute('show');
      }
      if (s.bg !== old.bg) {
        const c = desc(doc, 'cSld'),
          bg = fragment(
            doc,
            `<p:bg><p:bgPr>${solid(s.bg)}<a:effectLst/></p:bgPr></p:bg>`
          );
        if (child(c, 'bg')) child(c, 'bg').replaceWith(bg);
        else c.insertBefore(bg, c.firstElementChild);
      }
      if (s.name !== old.name) desc(doc, 'cSld').setAttribute('name', s.name);
    } else {
      const layoutPath = xml[s.layoutPath] ? s.layoutPath : defaultLayout;
      if (!layoutPath) throw Error('The slide layout is missing.');
      sr = parse(rels([['rId1', 'slideLayout', relative(path, layoutPath)]]));
      doc = parse(rawSlide(s.name, s.bg));
      if (s.inheritBackground === s.bg) desc(doc, 'bg')?.remove();
      if (s.hideMasterShapes)
        doc.documentElement.setAttribute('showMasterSp', '0');
    }
    const tree = desc(doc, 'spTree');
    let id = Math.max(
      1,
      ...Array.from(doc.getElementsByTagNameNS('*', 'cNvPr'), (n) =>
        Number(attr(n, 'id', 1))
      )
    );
    let relChanged = !s.source;
    const pictures = createPictureWriter({
      doc,
      path,
      sr,
      types,
      changes,
      assets,
      source,
      onRelationsChanged: () => {
        relChanged = true;
      },
      onTypesChanged: () => {
        typesChanged = true;
      },
    });
    syncLayerTree(
      tree,
      sourceLayers(old?.items || []),
      s.items,
      (o) => {
        id++;
        if (o.officeCopy)
          return writeOfficeCopy(o, {
            doc,
            path,
            sr,
            base,
            id,
            nextId: () => ++id,
            patch: patchOriginal,
            onRelationsChanged: () => {
              relChanged = true;
            },
          });
        if (o.kind === 'table') {
          const frame = fragment(doc, tableFrameXML(o, id, xfrm(o)));
          writeTable(frame, o, null, fragment, writeCellText);
          return frame;
        }
        if (o.placeholder && o.layoutOriginal) {
          const node = fragment(doc, placeholderShape(o, id));
          patchOriginal(node, o, o.layoutOriginal);
          return node;
        }
        if (o.kind === 'group') return fragment(doc, groupXML(o, id));
        if (o.kind === 'image' || o.kind === 'video')
          return fragment(doc, pictures.create(o, id, xfrm(o)));
        return fragment(doc, shapeXML(o, id));
      },
      (node, o, initial, reparented) => {
        patchOriginal(node, o, initial, reparented);
        if (o.kind === 'image' || o.kind === 'video')
          pictures.patch(node, o, initial);
      },
      s.comments?.some((c) => c.objectId)
        ? (o, node) => commentNodes.set(o.id, { node })
        : null
    );
    const previousLabels = children(tree).filter(isPageNumberShape);
    const labelId = attr(desc(previousLabels[0], 'cNvPr'), 'id') || id + 1;
    previousLabels.forEach((node) => node.remove());
    if (pageNumber) {
      const label = fragment(
        doc, shapeXML(pageNumberItem(deck, pageNumber, s.bg), labelId)
      );
      tree.insertBefore(label, child(tree, 'extLst') || null);
    }
    pictures.finish(detachedMedia);
    // Covers older files and imported preset connectors edited into freeforms.
    for (const connector of customConnectors(doc)) {
      const shape = connectorToFreeform(connector);
      for (const c of s.comments || []) {
        if (commentNodes.get(c.objectId)?.node === connector)
          commentNodes.set(c.objectId, { node: shape, wasConnector: true });
      }
    }
    changes.xml[path] = serialize(doc);
    if (relChanged) changes.xml[relfile(path)] = serialize(sr);
  }
  const deleted = (base?.deck.slides || []).filter(
    (s) => !deck.slides.some((current) => current.id === s.id)
  );
  const deadPaths = new Set(deleted.map((s) => s.source));
  for (const s of deleted) {
    children(list)
      .find((n) => rid(n) === s.relId)
      ?.remove();
    children(pr.documentElement)
      .find((n) => attr(n, 'Id') === s.relId)
      ?.remove();
    for (const n of pres.getElementsByTagNameNS('*', 'sld'))
      if (rid(n) === s.relId) n.remove();
    for (const n of [...pres.getElementsByTagNameNS('*', 'sldId')])
      if (attr(n, 'id') === s.slideId) n.remove();
    structure = true;
  }
  if (children(list).map(rid).join('/') !== order.join('/')) {
    const nodes = new Map(children(list).map((n) => [rid(n), n]));
    for (const id of order) if (nodes.has(id)) list.appendChild(nodes.get(id));
    structure = true;
  }
  if (structure || resized || settingChanged) changes.xml[presPath] = serialize(pres);
  if (structure) changes.xml[relfile(presPath)] = serialize(pr);
  if (deleted.length) {
    // Links and notes may point back to a deleted slide. Drop those references,
    // then remove only parts that became unreachable because of the deletion.
    const edited = { ...xml, ...changes.xml };
    for (const path of Object.keys(edited).filter(
      (k) => k.includes('/_rels/') && k.endsWith('.rels')
    )) {
      const owner = path.replace('/_rels/', '/').slice(0, -5);
      const gone = relationships(edited, owner).filter((r) =>
        deadPaths.has(r.target)
      );
      if (!gone.length || !edited[owner]) continue;
      const relDoc = parse(edited[path]),
        partDoc = parse(edited[owner]);
      for (const r of gone) {
        children(relDoc.documentElement)
          .find((n) => attr(n, 'Id') === r.id)
          ?.remove();
        for (const n of [...partDoc.getElementsByTagName('*')])
          if (rid(n) === r.id) {
            if (n.localName.startsWith('hlink')) n.remove();
            else n.removeAttributeNS(R, 'id');
          }
      }
      changes.xml[path] = edited[path] = serialize(relDoc);
      changes.xml[owner] = edited[owner] = serialize(partDoc);
    }
    function reachable(parts) {
      const seen = new Set(),
        stack = children(parse(parts['_rels/.rels']).documentElement)
          .filter((n) => attr(n, 'TargetMode') !== 'External')
          .map((n) => attr(n, 'Target').replace(/^\//, ''));
      while (stack.length) {
        const p = stack.pop();
        if (seen.has(p)) continue;
        seen.add(p);
        if (parts[relfile(p)]) {
          seen.add(relfile(p));
          for (const r of relationships(parts, p))
            if (r.target) stack.push(r.target);
        }
      }
      return seen;
    }
    const after = reachable(edited);
    changes.removed = [...reachable(xml)].filter((p) => !after.has(p));
    for (const p of changes.removed) {
      delete changes.xml[p];
      children(types.documentElement)
        .find((el) => attr(el, 'PartName') === '/' + p)
        ?.remove();
    }
    typesChanged = true;
  }
  if (discardUnlinkedMedia(xml, changes, types, detachedMedia))
    typesChanged = true;
  if (typesChanged) changes.xml['[Content_Types].xml'] = serialize(types);
  writeDocumentMetadata(deck, base, changes, xml, presPath, commentNodes);
  if (
    xml[presPath].includes('http://purl.oclc.org/ooxml/presentationml/main')
  ) {
    for (const [name, value] of Object.entries(changes.xml))
      changes.xml[name] = namespaceDialect(value, true);
  }
  return changes;
}
