import { el, icon, scene } from './view.js';
import { uid } from './model.js';
import { pageNumbers } from './page-numbers.js';

export function sectionRuns(deck) {
  const runs = [];
  deck.slides.forEach((slide, index) => {
    const id = slide.sectionId || null;
    let run = runs.at(-1);
    if (!run || run.id !== id) {
      run = {
        id,
        name: deck.sections?.find((s) => s.id === id)?.name || 'Unsectioned',
        slides: [],
      };
      runs.push(run);
    }
    run.slides.push({ slide, index });
  });
  for (const section of deck.sections || [])
    if (!runs.some((r) => r.id === section.id))
      runs.push({ ...section, slides: [] });
  return runs;
}
export function moveIntoSection(deck, ids, sectionId, beforeId = null) {
  const moving = deck.slides.filter((s) => ids.has(s.id));
  const rest = deck.slides.filter((s) => !ids.has(s.id));
  let at = beforeId ? rest.findIndex((s) => s.id === beforeId) : -1;
  if (at < 0) {
    const inSection = rest.filter((s) => (s.sectionId || null) === sectionId);
    if (inSection.length) at = rest.indexOf(inSection.at(-1)) + 1;
    else {
      const order = [null, ...(deck.sections || []).map((s) => s.id)];
      at = rest.findIndex(
        (s) => order.indexOf(s.sectionId || null) > order.indexOf(sectionId)
      );
      if (at < 0) at = rest.length;
    }
  }
  moving.forEach((s) => {
    s.sectionId = sectionId;
  });
  rest.splice(at, 0, ...moving);
  deck.slides = rest;
}
export function addSection(deck, name, ids) {
  const section = { id: uid(), name };
  const earlier = deck.sections || [];
  const first = deck.slides.findIndex((s) => ids.has(s.id));
  if (first < 0) return;
  const chosen = deck.slides.filter((s) => ids.has(s.id));
  const rest = deck.slides.filter((s) => !ids.has(s.id));
  rest.splice(first, 0, ...chosen);
  const unassigned = { id: uid(), name: 'Default section' };
  const byId = new Map([...earlier, section, unassigned].map((s) => [s.id, s]));
  const ordered = [],
    seen = new Set();
  let previous, run;
  for (const slide of rest) {
    const id = ids.has(slide.id)
      ? section.id
      : slide.sectionId || unassigned.id;
    if (previous !== id) {
      const original = byId.get(id);
      run = seen.has(id) ? { id: uid(), name: original.name } : original;
      seen.add(id);
      ordered.push(run);
      previous = id;
    }
    slide.sectionId = run.id;
  }
  deck.sections = [
    ...ordered,
    ...earlier.filter(
      (s) =>
        !seen.has(s.id) &&
        !deck.slides.some((slide) => slide.sectionId === s.id)
    ),
  ];
  deck.slides = rest;
  return section;
}
function trackSlideDrag(start, host, createPreview, drop) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let preview, target, scrollFrame;
  function updateTarget(pointer) {
    cancelAnimationFrame(scrollFrame);
    const hit = document.elementFromPoint(pointer.clientX, pointer.clientY);
    const list = hit?.closest('.thumbs,.sorter');
    const next = list && (hit.closest('.slide-tile,.section-label') || list);
    if (next !== target) {
      target?.classList.remove('drop-target');
      target = next;
      if (target && target !== list) target.classList.add('drop-target');
    }
    if (!list) return;
    const bounds = list.getBoundingClientRect();
    const step =
      Math.min(0, pointer.clientY - bounds.top - 32) +
      Math.max(0, pointer.clientY - bounds.bottom + 32);
    if (step) {
      scrollFrame = requestAnimationFrame(() => {
        const previous = list.scrollTop;
        list.scrollTop += Math.sign(step) * Math.ceil(Math.abs(step) / 3);
        if (list.scrollTop !== previous) updateTarget(pointer);
      });
    }
  }
  function move(pointer) {
    if (pointer.pointerId !== start.pointerId) return;
    if (!start.target.isConnected || !pointer.buttons) return finish(pointer);
    const dx = pointer.clientX - start.clientX;
    const dy = pointer.clientY - start.clientY;
    if (!preview) {
      if (Math.hypot(dx, dy) < 4) return;
      host.setPointerCapture(start.pointerId);
      preview = createPreview();
      document.body.append(preview);
      host.classList.add('dragging-slides');
    }
    preview.style.transform = `translate(${dx}px, ${dy}px)`;
    updateTarget(pointer);
  }
  function finish(event) {
    if (event.pointerId != null && event.pointerId !== start.pointerId) return;
    if (event.type === 'lostpointercapture' && event.target !== host) return;
    lifetime.abort();
    if (!preview) return;
    if (event.type === 'pointerup') updateTarget(event);
    cancelAnimationFrame(scrollFrame);
    preview.remove();
    host.classList.remove('dragging-slides');
    target?.classList.remove('drop-target');
    if (event.type === 'pointerup' && target && start.target.isConnected)
      drop(target);
  }
  function escape(event) {
    if (event.key !== 'Escape' || !preview) return;
    event.preventDefault();
    event.stopPropagation();
    finish(event);
  }
  window.addEventListener('pointermove', move, { signal });
  window.addEventListener('pointerup', finish, { signal });
  window.addEventListener('pointercancel', finish, { signal });
  window.addEventListener('blur', finish, { signal });
  window.addEventListener('keydown', escape, { capture: true, signal });
  host.addEventListener('lostpointercapture', finish, { signal });
}
export function slideBrowser(host, { sorter = false, prepareSlide } = {}) {
  let state,
    layout,
    activeId,
    selected = new Set();
  const collapsed = new Set();
  const buttons = new Map();
  function preview(frame, width) {
    const slide = state.deck.slides[Number(frame.dataset.preview)];
    prepareSlide?.(slide);
    const node = scene(slide, state.deck, state.assets, false, false, state.numbers);
    node.style.transform = `scale(${width / state.deck.w})`;
    frame.replaceChildren(node);
  }
  const sizes = new ResizeObserver((entries) => {
    if (!state) return;
    for (const { target, contentRect } of entries) {
      if (target.isConnected && target.firstElementChild)
        target.firstElementChild.style.transform = `scale(${contentRect.width / state.deck.w})`;
    }
  });
  const lazy = new IntersectionObserver(
    (entries) => {
      if (!state) return;
      const entering = [];
      for (const entry of entries) {
        const frame = entry.target;
        if (!frame.isConnected) continue;
        if (!entry.isIntersecting) {
          sizes.unobserve(frame);
          if (frame.firstElementChild) frame.replaceChildren();
          continue;
        }
        if (!frame.firstElementChild) entering.push(frame);
      }
      const widths = entering.map((frame) => frame.clientWidth);
      for (const [i, frame] of entering.entries()) {
        preview(frame, widths[i]);
        sizes.observe(frame);
      }
    },
    { root: host, rootMargin: '240px' }
  );
  function highlight(index, ids) {
    const next = state.deck.slides[index].id;
    if (activeId !== next) {
      buttons.get(activeId)?.classList.remove('active');
      buttons.get(next)?.classList.add('active');
      activeId = next;
    }
    for (const id of new Set([...selected, ...ids])) {
      const b = buttons.get(id);
      if (b && selected.has(id) !== ids.has(id)) {
        b.classList.toggle('chosen', ids.has(id));
        b.setAttribute('aria-selected', ids.has(id));
      }
    }
    selected = new Set(ids);
  }
  function updateIndex(button, slide, index) {
    button.dataset.slide = index;
    button.title = 'Slide ' + (index + 1) + (slide.hidden ? ' · Hidden' : '');
    button.setAttribute('aria-label', button.title);
    button.firstElementChild.dataset.preview = index;
    button.lastElementChild.textContent = index + 1;
    const hide = button.nextElementSibling;
    hide.dataset.hideSlide = index;
    hide.title = (slide.hidden ? 'Show' : 'Hide') + ' slide ' + (index + 1);
    hide.setAttribute('aria-label', hide.title);
  }
  function createTile(slide, index) {
    const tile = el('div', 'slide-tile' + (slide.hidden ? ' slide-hidden' : ''));
    const button = el('button', 'select-slide');
    button.type = 'button';
    button.setAttribute('aria-selected', 'false');
    const frame = el('div', 'thumb-frame');
    frame.style.aspectRatio = state.deck.w + '/' + state.deck.h;
    button.append(frame, el('span', 'thumb-num'));
    const hide = el('button', 'slide-eye');
    hide.type = 'button';
    hide.innerHTML = icon(slide.hidden ? 'hidden' : 'eye', 13);
    tile.append(button, hide);
    updateIndex(button, slide, index);
    buttons.set(slide.id, button);
    lazy.observe(frame);
    return tile;
  }
  function layoutKey(deck, slides) {
    return JSON.stringify([
      deck.w,
      deck.h,
      deck.showPageNumbers,
      deck.sections,
      slides.map((s) => [s.id, s.sectionId, s.hidden]),
    ]);
  }
  function insertTiles(deck, index, count) {
    const previous = buttons.get(deck.slides[index - 1]?.id)?.parentElement;
    if (!previous) return false;
    const slides = deck.slides.slice();
    const added = slides.splice(index, count);
    if (added.some((slide) => slide.sectionId !== slides[index - 1].sectionId) ||
        layoutKey(deck, slides) !== layout) return false;
    const cards = previous.parentElement;
    const fragment = document.createDocumentFragment();
    added.forEach((slide, offset) => fragment.append(createTile(slide, index + offset)));
    cards.insertBefore(fragment, previous.nextSibling);
    if (deck.sections?.length)
      cards.previousElementSibling.querySelector('small').textContent = cards.childElementCount;
    state.numbers = pageNumbers(deck);
    const refresh = [];
    for (let position = index + count; position < deck.slides.length; position++) {
      const slide = deck.slides[position];
      const button = buttons.get(slide.id);
      if (!button) continue;
      updateIndex(button, slide, position);
      const frame = button.firstElementChild;
      if (deck.showPageNumbers && frame.firstElementChild && !slide.hidden)
        refresh.push(frame);
    }
    const widths = refresh.map((frame) => frame.clientWidth);
    refresh.forEach((frame, index) => preview(frame, widths[index]));
    return true;
  }
  function render(deck, assets, index, ids, refreshPreview = true) {
    const nextLayout = layoutKey(deck, deck.slides);
    const sameDocument = state?.deck === deck && state.assets === assets;
    const count = deck.slides.length - state?.count;
    if (sameDocument && count > 0 && insertTiles(deck, index, count)) {
      state.count = deck.slides.length;
      layout = nextLayout;
      highlight(index, ids);
      return;
    }
    if (sameDocument && layout === nextLayout) {
      highlight(index, ids);
      if (refreshPreview) {
        const frame = buttons.get(activeId)?.firstElementChild;
        if (frame?.firstElementChild) preview(frame, frame.clientWidth);
      }
      return;
    }
    const scroll = host.scrollTop;
    state = { deck, assets, numbers: pageNumbers(deck), count: deck.slides.length };
    layout = nextLayout;
    activeId = null;
    selected.clear();
    buttons.clear();
    sizes.disconnect();
    lazy.disconnect();
    host.replaceChildren();
    const runs = sectionRuns(deck);
    for (const run of runs) {
      if (deck.sections?.length) {
        const header = el('button', 'section-label');
        header.dataset.section = run.id || '';
        header.draggable = false;
        const closed = collapsed.has(run.id);
        header.setAttribute('aria-expanded', !closed);
        header.innerHTML = icon(closed ? 'right' : 'down', 12);
        const title = el('span');
        title.textContent = run.name;
        header.append(title);
        const count = el('small');
        count.textContent = run.slides.length;
        header.append(count);
        host.append(header);
      }
      if (collapsed.has(run.id)) continue;
      const cards = el('div', sorter ? 'sorter-grid' : 'rail-list');
      for (const { slide, index } of run.slides) cards.append(createTile(slide, index));
      host.append(cards);
    }
    highlight(index, ids);
    host.scrollTop = scroll;
  }
  function dragPreview(event, tile, front, ids) {
    const { deck, assets, numbers } = state;
    const cards = [front];
    for (const slide of deck.slides) {
      if (cards.length === Math.min(3, ids.size)) break;
      if (slide !== front && ids.has(slide.id)) cards.push(slide);
    }
    const rect = tile.querySelector('.thumb-frame').getBoundingClientRect();
    const width = Math.min(160, rect.width);
    const height = (width * deck.h) / deck.w;
    const offset = (cards.length - 1) * 5;
    const preview = el('div', 'slide-drag-preview');
    preview.setAttribute('aria-hidden', 'true');
    const grabX = Math.max(
      0,
      Math.min(1, (event.clientX - rect.left) / rect.width)
    );
    const grabY = Math.max(
      0,
      Math.min(1, (event.clientY - rect.top) / rect.height)
    );
    Object.assign(preview.style, {
      left: event.clientX - grabX * width + 'px',
      top: event.clientY - grabY * height + 'px',
      width: width + offset + 'px',
      height: height + offset + 'px',
    });
    for (let index = cards.length - 1; index >= 0; index--) {
      const card = el('div', 'drag-card');
      Object.assign(card.style, {
        width: width + 'px',
        height: height + 'px',
        left: index * 5 + 'px',
        top: index * 5 + 'px',
      });
      const slide = cards[index];
      let content = buttons.get(slide.id)?.querySelector('.scene')?.cloneNode(true);
      if (!content) {
        prepareSlide?.(slide);
        content = scene(slide, deck, assets, false, false, numbers);
      }
      content.style.transform = `scale(${width / deck.w})`;
      card.append(content);
      preview.append(card);
    }
    if (ids.size > 1) {
      const count = el('span', 'drag-count');
      count.textContent = ids.size;
      preview.append(count);
    }
    return preview;
  }
  return {
    render,
    highlight,
    bindDrag(drop) {
      host.addEventListener('pointerdown', (event) => {
        const tile = event.target.closest('[data-slide]');
        if (!tile || event.button !== 0 || !event.isPrimary) return;
        const front = state.deck.slides[Number(tile.dataset.slide)];
        const ids = selected.has(front.id) ? selected : new Set([front.id]);
        trackSlideDrag(
          event,
          host,
          () => dragPreview(event, tile, front, ids),
          (target) => drop(ids, target)
        );
      });
    },
    toggleSection(id) {
      layout = null;
      id = id || null;
      if (collapsed.has(id)) collapsed.delete(id);
      else collapsed.add(id);
    },
    clear() {
      state = null;
      layout = null;
      activeId = null;
      selected.clear();
      buttons.clear();
      collapsed.clear();
      sizes.disconnect();
      lazy.disconnect();
      host.replaceChildren();
    },
    reveal(s) {
      if (collapsed.delete(s.sectionId || null)) layout = null;
    },
  };
}
