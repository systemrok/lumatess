import {alphabetic,desktopPreviews,guardButtonGesture} from './studio-preview.js';
import {mountDevicePlay} from './studio-play.js';

const pack = 'factory-pack/';

// Filenames are identities, not free-form URLs: compare exact whole strings
// before assigning any source, link, or inspection request.
function assets(row) {
  const {id} = row;
  if (!Number.isSafeInteger(id) || id < 0) return {};
  const original = [`originals/${id}.bin`, `originals/${id}.frames.json`].find(path => path === row.original);
  const poster = `previews/${id}.webp`, motion = `previews/${id}-excerpt.webp`;
  const revision = typeof row.posterSha256 === 'string' && /^[0-9a-f]{64}$/.test(row.posterSha256) ? `?v=${row.posterSha256}` : '';
  const motionRevision = typeof row.motionSha256 === 'string' && /^[0-9a-f]{64}$/.test(row.motionSha256) ? `?v=${row.motionSha256}` : '';
  return {original, poster:row.poster === poster ? poster + revision : null, motion:row.motion === motion ? motion + motionRevision : null};
}

// Gallery cards remain addressable before their local artwork is loaded.
export function createAnimationPicker(doc, {getTarget, beginAnimation, headerStatus, commandEpoch=()=>''}) {
  let sender = null, busy = false, shown = null;
  const host = doc.createElement('div');
  function refreshTarget() { const target=getTarget(); shown=target ? {...target} : null; sender?.refreshTarget(); }
  const previews = desktopPreviews(doc);
  const refresh = () => previews?.refresh();
  // Native lazy loading can fetch nearly the entire gallery. Observe once per
  // poster, not per scroll; retain loaded cards across category/tab changes.
  const waiting = new WeakMap();
  const Observer = doc.defaultView.IntersectionObserver;
  const nearby = Observer && new Observer(entries => {
    for (const {target,isIntersecting} of entries) {
      if (isIntersecting && target.isConnected && !target.closest('[hidden]')) waiting.get(target)?.();
    }
  }, {rootMargin:'150px 0px'});
  function cardFor({name, poster, motion, projected, selection, previewNote, originalBytes}) {
    const card = doc.createElement('button'); card.type = 'button'; card.className = 'factory-card';
    card.setAttribute('aria-label', name);
    if (previewNote) card.setAttribute('aria-describedby', previewNote.id);
    const frame = doc.createElement('span'); frame.className = 'factory-image';
    const caption = doc.createElement('span'); caption.className = 'preset-caption';
    const title = doc.createElement('strong'); title.textContent = name;
    caption.append(title); card.append(frame, caption);
    const image = doc.createElement('img'); image.alt = ''; image.loading = 'lazy'; image.decoding = 'async';
    if (projected) image.className = 'factory-projection';
    const missing = doc.createElement('span'); missing.className = 'factory-missing'; missing.textContent = 'Preview unavailable';
    const failed = new Set();
    let previewing = false;
    function render() {
      const animate = previewing && motion && !failed.has(motion);
      const path = animate ? motion : poster;
      if (!path || failed.has(path)) { image.removeAttribute('src'); frame.replaceChildren(missing); }
      else if (image.getAttribute('src') !== path) { image.src = path; frame.replaceChildren(image); }
    }
    image.onerror = () => {
      const path = image.getAttribute('src');
      if (!path) return;
      failed.add(path);
      if (path === motion) previews?.unregister(card);
      render();
    };
    guardButtonGesture(card,()=>`${commandEpoch()}:${busy}:${shown?.ip}:${shown?.modeSelection}:${shown?.macAddress}`);
    function reveal() {
      if (!waiting.delete(card)) return;
      nearby.unobserve(card);
      render();
    }
    if (poster && nearby) {
      frame.append(image);
      waiting.set(card,reveal);
      nearby.observe(card);
      card.addEventListener('focus',reveal,{once:true});
    } else render();
    if (motion) previews?.register(card, () => {
      previewing = true; reveal(); render();
      return () => { previewing = false; render(); };
    });
    card.onclick = async () => {
      if (busy || !card.isConnected || card.closest('[hidden]')) return;
      if (doc.documentElement.dataset.helpEdition === 'android') previews.select(card);
      sender?.dispose();sender=null;
      if (previewNote || !selection) {
        headerStatus('info', `${name}: preview only. Nothing sent.`, previewNote?.textContent);
        return;
      }
      sender = mountDevicePlay(host, {getTarget, beginAnimation, headerStatus, selection, name, originalBytes, inline:true});
      busy = true;
      try { await sender.activate(shown); }
      finally { busy = false; }
    };
    return card;
  }
  return {cardFor, refresh, refreshTarget, leave() { sender?.leave(); }};
}

export function mountFactory(root, {category,count,picker,headerStatus}) {
  const doc = root.ownerDocument;
  const el = (tag, text, cls) => {
    const node = doc.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const button = (text, cls) => { const b = el('button', text, cls); b.type = 'button'; return b; };
  const panel = el('div', null, 'studio-factory');
  const grid = el('div', null, 'factory-grid preset-picker');
  const empty = el('p', 'No animations in this collection.'); empty.hidden = true;
  panel.append(empty, grid, el('small', 'Factory animations copyright 2016 SPIN-R Ltd.', 'factory-credit'));
  root.replaceChildren(panel);
  let cards = [], loaded = false;
  category.onchange = () => { if (!root.hidden) filter(); };
  function filter() {
    const group = category.value;
    let matches = 0;
    for (const {row, card} of cards) {
      card.hidden = Boolean(group && row.group !== group);
      if (!card.hidden) matches++;
    }
    count.textContent = String(matches);
    empty.hidden = matches > 0; picker.refresh();
  }

  function cardFor(row) {
    const paths = assets(row);
    return {row, card:picker.cardFor({name:row.name,
      selection:paths.original && Number.isSafeInteger(row.bytes) && row.bytes > 0 &&
        typeof row.sha256 === 'string' && /^[0-9a-f]{64}$/.test(row.sha256) ? {id:row.id} : null,
      poster:paths.poster && pack + paths.poster, motion:paths.motion && pack + paths.motion,
      projected:row.previewRevision === 'contiguous-v1' || /^(?:Original frames$|Firmware 2\.10 (?:replay$|logical replay\b))/.test(row.basis || '')})};
  }

  const retry = button('Retry', 'factory-retry'); retry.hidden = true; panel.append(retry);
  let loading = null;
  async function load(request, fromRetry) {
    const {signal} = request.controller;
    try {
      const res = await fetch(pack + 'manifest.json', {mode:'same-origin', redirect:'error', cache:'no-cache', signal});
      if (!res.ok) throw Error('Missing manifest');
      const {animations, available} = await res.json();
      if (available === false) throw Error('Pack not installed');
      if (signal.aborted) return;
      if (!Array.isArray(animations) || animations.some(r => !Number.isSafeInteger(r?.id) || r.id < 0 ||
        typeof r.name !== 'string' || !r.name.trim() || typeof r.group !== 'string' || !r.group.trim()) ||
        new Set(animations.map(r => r.id)).size !== animations.length) throw Error('Invalid manifest');
      const ordered = [...animations].sort((a,b) =>
        alphabetic.compare(a.name,b.name) || a.id - b.id);
      const labels = [...new Set(ordered.map(r => r.group))].sort(alphabetic.compare);
      category.replaceChildren(...['', ...labels].map(value => {
        const option = el('option', value || 'All categories'); option.value = value; return option;
      }));
      cards = ordered.map(cardFor); grid.replaceChildren(...cards.map(c => c.card));
      loaded = true; category.disabled = false; filter();
      if (fromRetry) category.focus();
    } catch {
      if (signal.aborted) return;
      headerStatus('error', 'Local factory pack unavailable. Check that the pack is installed, then retry.');
      retry.hidden = false; if (fromRetry) retry.focus();
    } finally { if (loading === request) loading = null; }
  }
  function startLoad(fromRetry) {
    if (loaded || root.hidden) return;
    if (loading) return loading.promise;
    category.disabled = true; retry.hidden = true; empty.hidden = true; count.textContent = '…';
    const request = {controller:new AbortController()}; loading = request;
    request.promise = load(request, fromRetry); return request.promise;
  }
  retry.addEventListener('click', () => startLoad(true));
  function show() { root.hidden = false; if (loaded) { category.disabled = false; filter(); } else return startLoad(false); }
  function hide() {
    root.hidden = true; picker.refresh();
    loading?.controller.abort(); loading = null;
  }
  return {show, hide};
}
