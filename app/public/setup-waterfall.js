// Firmware 2.10 display frames only. Repeating two cycles per color is an
// illustration, not a signal to advance the wizard or change networks.
import {mountCube,lampPoints} from './bloom-cube.js';

// A still illustration, not a playback request. Warnings keep a neutral enclosure.
export function receiptImage(stage,lit){
  const draw=mountCube(stage);
  if(lit)draw('receipt',()=>lampPoints('#20ff69'));
}

const palette = {white:'#ffffff', yellow:'#ffe070', blue:'#93bfff', orange:'#ffb163', purple:'#ecaafa'};
export function waterfallFrame(elapsed, count) {
  const tick = Math.floor(elapsed / 11);
  return {index:Math.floor(tick / 200) % count, frame:tick % 100};
}

export function waterfall(container, colors) {
  const doc = container.ownerDocument, win = doc.defaultView;
  if (!colors.length || !colors.every(c => Object.hasOwn(palette,c))) throw Error('Unknown setup light');
  const reduce = win.matchMedia('(prefers-reduced-motion: reduce)');
  const strip = doc.createElement('div');
  strip.className = 'setup-waterfall';
  strip.setAttribute('role','img');
  strip.setAttribute('aria-label',colors.join(', then ') + ' waterfall animation');
  container.append(strip);
  // The desktop chooser and preparation pair mount independent single-color cues.
  // Keep a lit illustration while the large sprite sheet is decoding, even offline.
  const preview = colors.length===1 && ['white','yellow'].includes(colors[0]) &&
    ['windows','macos'].includes(doc.documentElement.dataset.helpEdition);
  const views = colors.map(color => {
    const item = doc.createElement('div'), stage = doc.createElement('div'), label = doc.createElement('span');
    item.className = 'waterfall-phase';
    stage.className = 'bloom-stage';
    strip.append(item); item.append(stage);
    if (colors.length > 1) {
      label.textContent = color[0].toUpperCase() + color.slice(1);
      label.style.color = palette[color]; item.append(label);
    }
    const draw = mountCube(stage);
    const poster = preview && draw(color,()=>lampPoints(palette[color]).filter(([,y])=>y===4));
    const canvas = stage.querySelector('.signal');
    const ctx = canvas?.getContext('2d');
    if (canvas && !poster) { canvas.width = 252; canvas.height = 222; }
    if (color === 'blue' && canvas) canvas.style.filter = 'brightness(1.48)';
    const image = new win.Image();
    image.src = new URL(`./setup/${color}.webp`, import.meta.url).href;
    return {image, item, ctx, poster};
  });
  let stopped = false, loaded = false, id = 0, origin, last;
  function stop() {
    stopped = true;
    win.cancelAnimationFrame(id);
    reduce.removeEventListener('change',restart);
    doc.removeEventListener('visibilitychange',restart);
    strip.remove();
  }
  function paint(now) {
    if (stopped || !strip.isConnected) return stop();
    const still = reduce.matches;
    const {index,frame} = still ? {index:-1,frame:42} : waterfallFrame(now-origin,views.length);
    if (index !== last) {
      strip.classList.toggle('running', !still && views.length > 1);
      views.forEach(({item},i) => item.classList.toggle('current',i===index));
      last = index;
    }
    for (const [i,{ctx,image}] of views.entries()) {
      if (!still && i!==index) continue;
      // Frame zero in both instruction sheets is black. Hold the previous
      // lit frame for this one tick without shifting the animation clock.
      if (preview && frame===0) continue;
      if (ctx.canvas.width!==252) { ctx.canvas.width=252; ctx.canvas.height=222; }
      ctx.drawImage(image, (frame%10)*252, Math.floor(frame/10)*222,252,222,0,0,252,222);
    }
    if (!still) id = win.requestAnimationFrame(paint);
  }
  function restart() {
    win.cancelAnimationFrame(id);
    if (stopped || doc.hidden || !loaded) return;
    origin = win.performance.now() - 42*11;
    paint(win.performance.now());
  }
  reduce.addEventListener('change',restart);
  doc.addEventListener('visibilitychange',restart);
  Promise.all(views.map(({image}) => image.decode())).then(() => {
    if (stopped) return;
    if (!views.every(({ctx,image}) => ctx && image.naturalWidth===2520 && image.naturalHeight===2220)) throw Error();
    loaded = true; restart();
  }).catch(() => {
    if (stopped) return;
    if (!loaded && views[0].poster) return; // Keep the still until the caller disposes it.
    stop();
    const message = doc.createElement('p');
    message.textContent = 'Waterfall: ' + colors.join(' → ');
    container.append(message);
  });
  return stop;
}
