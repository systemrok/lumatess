// Local illustration only. This module has no target, selection or transport capability.

const controllers = new WeakMap();
// Keep native button activation (including click-only assistive technology).
// Space activates on keyup, Enter on keydown, and pointer click after pointerup.
// A later event must not borrow eligibility from a different press or window focus.
const focusEpochs = new WeakMap();
export function focusEpoch(doc) {
  if (!focusEpochs.has(doc)) {
    focusEpochs.set(doc, 0);
    const cancel = () => focusEpochs.set(doc, focusEpochs.get(doc) + 1);
    doc.defaultView.addEventListener('blur', cancel);
    doc.addEventListener('visibilitychange', () => { if (doc.hidden) cancel(); });
  }
  return focusEpochs.get(doc);
}
export function guardButtonGesture(button, epoch) {
  const stamp = () => `${focusEpoch(button.ownerDocument)}:${epoch()}`;
  let space, pointer;
  button.addEventListener('keydown', e => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    if (e.repeat) e.preventDefault();
    else if (e.key === ' ') space = stamp();
  });
  button.addEventListener('keyup', e => {
    if (e.key !== ' ') return;
    if (space !== stamp()) e.preventDefault();
    space = undefined;
  });
  button.addEventListener('pointerdown', e => { if (e.button === 0) pointer = {id:e.pointerId, stamp:stamp()}; });
  button.addEventListener('pointercancel', () => { pointer = undefined; });
  button.addEventListener('blur', () => { space = pointer = undefined; });
  button.addEventListener('click', e => {
    if (!e.detail && !e.pointerType) return; // No pointer predecessor (keyboard/AT).
    if (!pointer || pointer.stamp !== stamp() || (e.pointerType && e.pointerId !== pointer.id)) {
      e.preventDefault(); e.stopImmediatePropagation();
    }
    pointer = undefined;
  }, true);
}
export function desktopPreviews(doc) {
  if (doc.documentElement.dataset.helpEdition === 'android') return null;
  if (controllers.has(doc)) return controllers.get(doc);
  const controller=createPreviewController(doc);
  controllers.set(doc,controller);return controller;
}
// Android preset taps use the same selection controller, without synthetic hover/focus.
export function createPreviewController(doc, {hover=true, enabled=()=>true}={}) {
  const win = doc.defaultView, reduced = win.matchMedia('(prefers-reduced-motion: reduce)'),
    mouse = win.matchMedia('(any-hover: hover)'), starts = new WeakMap();
  let over, focus, selected, active, stop, keyboard = true, suspended = false;
  const visible = card => card?.isConnected && !card.closest('[hidden],[inert]') && card.getClientRects().length;
  function refresh() {
    if (!starts.has(over) || !visible(over) || !mouse.matches) over = null;
    if (!starts.has(focus) || !visible(focus)) focus = null;
    const next = (enabled() && !reduced.matches && !doc.hidden && !suspended &&
      (over || focus || (starts.has(selected) && visible(selected) && selected))) || null;
    if (active === next) return;
    stop?.(); active?.removeAttribute('data-previewing');
    active = next; stop = null;
    if (active) {
      active.dataset.previewing = 'true';
      stop = starts.get(active)?.();
    }
  }
  doc.addEventListener('keydown', () => { keyboard = true; }, true);
  doc.addEventListener('pointerdown', e => {
    keyboard = false; focus = null;
    if (e.pointerType !== 'mouse') over = null;
    refresh();
  }, true);
  reduced.addEventListener('change', refresh); mouse.addEventListener('change', refresh);
  doc.addEventListener('visibilitychange', refresh);
  win.addEventListener('blur', () => { suspended = true; focus = over = null; refresh(); });
  win.addEventListener('focus', () => { suspended = false; refresh(); });
  const controller = {refresh, select(card) { selected = card; refresh(); },
    unregister(card) { starts.delete(card); refresh(); },
    register(card, start) {
      starts.set(card, start);
      card.addEventListener('pointerenter', e => {
        if (hover && e.pointerType === 'mouse' && mouse.matches) { over = card; refresh(); }
      });
      card.addEventListener('pointerleave', () => { if (over === card) { over = null; refresh(); } });
      card.addEventListener('focus', () => { if (hover && keyboard) { over = null; focus = card; refresh(); } });
      card.addEventListener('blur', () => { if (focus === card) { focus = null; refresh(); } });
    }};
  return controller;
}
