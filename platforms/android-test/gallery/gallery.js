(() => {
  'use strict';
  const byId = id => document.getElementById(id);
  const catalog = window.LUMATESS_CATALOG || {};
  const labels = { factory: 'Factory', originals: 'Originals', personal: 'My scenes' };
  const rows = key => Array.isArray(catalog[key]) ? catalog[key] : [];
  const alphabetic = new Intl.Collator('en', { sensitivity: 'base' });
  const factoryRows = [...rows('factory')].sort((a,b) =>
    alphabetic.compare(a.group,b.group) || alphabetic.compare(a.title,b.title) || a.animationId - b.animationId);
  const filter = byId('filter');
  const menu = byId('categories');
  let category = '';
  const cards = byId('cards');
  const detail = byId('detail');
  const stage = byId('stage');
  const motionButton = byId('motion');
  const playButton = byId('play');
  const playStatus = byId('play-status');
  const closeButton = byId('close');
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  let view = 'factory';
  let selection = null;

  // Only accept relative, bundled assets; pass their original spelling to the WebView.
  function localAsset(path) {
    if (typeof path !== 'string' || !path || /^\s|\s$|^[a-z][\w+.-]*:|^[\/\\]|[\\\x00-\x1f]/i.test(path)) return null;
    return path;
  }

  function missing(text) {
    const node = document.createElement('span');
    node.className = 'missing';
    node.textContent = text;
    return node;
  }

  function previewImage(projected) {
    const img = document.createElement('img');
    if (projected) img.className = 'factory-projection';
    return img;
  }

  function makeCard(row) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'card';
    button.setAttribute('aria-haspopup', 'dialog');
    const thumb = document.createElement('span');
    thumb.className = 'thumb';
    thumb.setAttribute('aria-hidden', 'true');
    const poster = localAsset(row.poster);
    if (poster) {
      const img = previewImage(row.projected);
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.onerror = () => thumb.replaceChild(missing('No still available'), img);
      img.src = poster;
      thumb.appendChild(img);
    } else {
      thumb.appendChild(missing('No still available'));
    }
    const title = document.createElement('strong');
    title.textContent = row.title;
    button.append(thumb, title);
    button.addEventListener('click', () => openDetail(row, button));
    return button;
  }

  function render() {
    const factory = view === 'factory';
    const personal = view === 'personal';
    const items = factory ? factoryRows.filter(row => !category || row.group === category) : rows(view);
    byId('collection-title').textContent = factory && category ? category : labels[view];
    filter.hidden = !factory;
    for (const option of menu.children) option.setAttribute('aria-checked', String(option.value === category));
    byId('credit').hidden = !factory;
    byId('count').hidden = personal;
    byId('count').textContent = items.length + (items.length === 1 ? ' animation' : ' animations');
    byId('empty').hidden = items.length > 0;
    byId('empty').textContent = personal ? 'Coming soon' : 'No animations in this collection.';
    const fragment = document.createDocumentFragment();
    items.forEach(row => fragment.appendChild(makeCard(row)));
    cards.textContent = '';
    cards.appendChild(fragment);
    document.querySelectorAll('[data-view]').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.view === view));
    });
  }

  function setPreview(moving) {
    const state = selection;
    state.moving = moving && !!state.motion;
    const src = state.moving ? state.motion : state.poster;
    stage.textContent = '';
    if (state.moving && document.activeElement === motionButton) closeButton.focus();
    motionButton.hidden = state.moving || !state.motion;
    byId('mode').textContent = state.motionFailed && src ? 'Motion unavailable' : '';
    if (!src) {
      stage.appendChild(missing(state.motion ? 'No still available' : 'Preview unavailable'));
      return;
    }
    const img = previewImage(state.projected);
    img.alt = (state.moving ? 'Animation' : 'Still') + ' preview of ' + state.title;
    img.onerror = () => {
      if (selection !== state || img.parentNode !== stage) return;
      if (state.moving) {
        state.motion = null;
        state.motionFailed = true;
        if (document.activeElement === motionButton) closeButton.focus();
      } else {
        state.poster = null;
      }
      setPreview(false);
    };
    stage.appendChild(img);
    img.src = src;
  }

  function openDetail(row, opener) {
    if (selection) return;
    selection = { opener, projected: row.projected, key: row.key || null, kind: view, title: row.title, poster: localAsset(row.poster), motion: localAsset(row.motion) };
    byId('detail-title').textContent = row.title;
    byId('detail-group').textContent = view === 'factory' && row.group ? labels[view] + ' / ' + row.group : labels[view];
    playStatus.textContent = '';
    playButton.disabled = false;
    playButton.hidden = !selection.key || !window.LumatessAndroid;
    setPreview(!reduce.matches);
    document.body.classList.add('detail-open');
    detail.showModal();
    detail.scrollTop = 0;
    closeButton.focus();
  }

  // Android Back and every in-page dismissal share the same synchronous contract.
  function closeDetail() {
    if (!detail.open) return false;
    const opener = selection.opener;
    selection = null;
    playStatus.textContent = '';
    playButton.hidden = true;
    detail.close();
    stage.textContent = '';
    document.body.classList.remove('detail-open');
    opener.focus();
    return true;
  }
  window.closeGalleryDetail = () => closeDetail() || closeFilter();
  closeButton.addEventListener('click', closeDetail);
  detail.addEventListener('cancel', event => { event.preventDefault(); closeDetail(); });
  detail.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return;
    const last = !playButton.hidden ? playButton : (motionButton.hidden ? closeButton : motionButton);
    if (event.shiftKey && document.activeElement === closeButton) { event.preventDefault(); last.focus(); }
    if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); closeButton.focus(); }
  });
  detail.addEventListener('click', event => {
    if (event.target !== detail) return;
    const box = detail.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) closeDetail();
  });
  motionButton.addEventListener('click', () => setPreview(true));
  playButton.addEventListener('click', () => {
    if (!selection || !selection.key || !window.LumatessAndroid) return;
    playButton.disabled = true;
    playStatus.textContent = 'Sending…';
    window.LumatessAndroid.play(selection.kind, selection.key);
  });
  window.lumatessPlayResult = (key, ok, message) => {
    if (!selection || selection.key !== key) return;
    playButton.disabled = false;
    playStatus.textContent = message;
  };
  reduce.addListener(() => { if (reduce.matches && selection && selection.moving) setPreview(false); });

  // Factory rows are already in category order; Set keeps their first occurrence.
  const groups = new Set(factoryRows.map(row => row.group).filter(Boolean));
  // Native Back already asks this page to dismiss its topmost surface.
  function closeFilter(restoreFocus = true) {
    if (menu.hidden) return false;
    menu.hidden = true;
    filter.setAttribute('aria-expanded', 'false');
    if (restoreFocus) filter.focus();
    return true;
  }
  function openFilter() {
    menu.hidden = false;
    filter.setAttribute('aria-expanded', 'true');
    menu.querySelector('[aria-checked=true]').focus();
  }
  for (const name of ['', ...groups]) {
    const option = document.createElement('button');
    option.type = 'button';
    option.tabIndex = -1;
    option.setAttribute('role', 'menuitemradio');
    option.value = name;
    option.textContent = name || 'All categories';
    option.addEventListener('click', () => {
      category = name;
      closeFilter();
      render();
    });
    menu.appendChild(option);
  }
  filter.addEventListener('click', () => menu.hidden ? openFilter() : closeFilter());
  filter.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      openFilter();
    }
  });
  menu.addEventListener('keydown', event => {
    const options = Array.from(menu.children);
    const i = options.indexOf(event.target);
    const dest = { ArrowDown: (i + 1) % options.length, ArrowUp: (i + options.length - 1) % options.length,
      Home: 0, End: options.length - 1 }[event.key];
    if (event.key === 'Escape') { event.preventDefault(); closeFilter(); }
    else if (typeof dest === 'number') { event.preventDefault(); options[dest].focus(); }
    else if (event.key === 'Tab') closeFilter(); // Continue native traversal from the trigger.
  });
  document.addEventListener('click', event => {
    if (!menu.hidden && !menu.contains(event.target) && !filter.contains(event.target)) {
      closeFilter(document.activeElement === document.body || menu.contains(document.activeElement));
    }
  });
  document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => {
    closeFilter(false);
    if (view === button.dataset.view && !category) return;
    category = '';
    view = button.dataset.view;
    render();
  }));
  render();
})();
