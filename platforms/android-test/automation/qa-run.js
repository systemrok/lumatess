// Drive real DOM controls, not Android accessibility coordinates. No selection or sender API.
(async () => {
  const $ = s => document.querySelector(s);
  const all = s => [...document.querySelectorAll(s)];
  const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));
  const box = e => e.getBoundingClientRect();
  const visible = e => e && box(e).width > 0 && box(e).height > 0;
  const fits = e => visible(e) && box(e).left >= -1 && box(e).right <= innerWidth+1 && e.scrollWidth <= e.clientWidth+2;
  const button = label => all('button').find(e => e.textContent.trim()===label && visible(e));
  const disconnected = () => $('#device-power').disabled && $('#device-resume').disabled;
  async function wait(predicate) {
    const end=performance.now()+6000;
    while (!predicate()) { if (performance.now()>=end) throw Error('readiness'); await sleep(75); }
  }
  function value(e,v) {
    e.value=v;
    for (const type of ['input','change']) e.dispatchEvent(new Event(type,{bubbles:true}));
  }
  async function check(id,ok) {
    if (!ok || document.hidden || !disconnected()) { QaHost.check(id,false); throw Error('check'); }
    await new Promise(resolve => {
      window.qaContinue = step => {
        if (step!==id) { QaHost.fail(); return; }
        delete window.qaContinue; resolve();
      };
      QaHost.check(id,true);
    });
  }
  async function tab(id) {
    const e=$('#tab-'+id);e.click();await sleep(220);scrollTo(0,0);await sleep(140);
    const panel=document.getElementById(e.getAttribute('aria-controls'));
    await check(id, e.getAttribute('aria-selected')==='true' && visible(panel) && document.documentElement.scrollWidth <= innerWidth+1);
  }
  async function grid(id,query,n) {
    await wait(()=>all(query).length===n);
    const cards=all(query);
    cards[0].scrollIntoView({block:'nearest'});
    await wait(()=>cards[0].querySelector('img')?.naturalWidth>0);
    await sleep(250);
    const shown=cards.filter(card=>box(card).bottom>0 && box(card).top<innerHeight);
    await check(id,cards.every(fits) && shown.some(e=>e.querySelector('img')?.naturalWidth>0));
  }
  await wait(()=>all('#control-face button').length===7 && !$('#studio-loading') && $('#active-device').value===QA.peer);
  await document.fonts.ready;await sleep(400);
  const saved = () => $('#lamp-count').textContent.trim()==='1 / 6';
  const celsius = () => JSON.parse(localStorage.getItem('lumatess.weather.v1')).unit==='C';
  if (QA.reload) {
    // The fold can hide Favorites. Capture the persisted state, not a second
    // identical startup frame, and check that its count is actually on screen.
    const counter=$('#lamp-count');
    counter.scrollIntoView({block:'center',behavior:'instant'});
    await wait(()=>box(counter).top>=0 && box(counter).bottom<=innerHeight);
    await sleep(240);
    QaHost.check('persisted',saved() && celsius() && disconnected() && $('#active-device').value===QA.peer &&
      JSON.parse(localStorage.getItem('lumatess.studio.current-device.v1')).ip===QA.peer);
    return;
  }
  await check('startup',$('#tab-lamp').getAttribute('aria-selected')==='true' && $('.app-version').textContent.trim()==='v'+QA.version);
  const tabs=all('[role=tab]').filter(visible), rect=tabs.map(box);
  const minimum=innerWidth>=600?50:44;
  const layout=[innerWidth,innerHeight,devicePixelRatio];
  for(const e of tabs) layout.push(box(e).height,box(e).top,e.scrollWidth-e.clientWidth,parseFloat(getComputedStyle(e).minHeight));
  QaHost.layout(JSON.stringify(layout));
  // Fractional DPR can round computed CSS lengths down. Require the physical
  // target size as well as sub-1/64 CSS-pixel agreement, not a looser breakpoint.
  const meets=h=>h>=minimum-1/64 && Math.round(h*devicePixelRatio)>=Math.round(minimum*devicePixelRatio);
  await check('tabs',tabs.map(e=>e.value).join()==='lamp,clock,music,animation,weather,settings' &&
    tabs.every(fits) && rect.every((r,i)=>meets(r.height) && meets(layout[6+i*4]) && Math.abs(r.top-rect[i<3?0:3].top)<1) && rect[3].top>=rect[0].bottom-1);
  await tab('lamp');
  const wheel=$('#lamp-wheel'), prior=wheel.getAttribute('aria-valuenow');
  for(const k of ['keydown','keyup']) wheel.dispatchEvent(new KeyboardEvent(k,{key:'ArrowRight',bubbles:true}));
  await check('wheel',wheel.getAttribute('aria-valuenow')!==prior);
  $('#lamp-favorite-toggle').click();await check('favorite',saved());
  const brightness=$('#header-brightness');value(brightness,64);
  await check('brightness',brightness.value==='64' && brightness.getAttribute('aria-valuetext')==='25%');
  await tab('clock');await grid('faces','#control-face button',7);
  await tab('music');await grid('effects','#control-effect button',12);
  value($('#control-sensitivity'),65);
  await check('sensitivity',$('#control-sensitivity').value==='65' && brightness.value==='64');
  value($('#control-music-collection'),'new');await grid('new-music','#control-effect button',2);
  await tab('animation');await grid('factory','#factory-tools .factory-card',138);
  value($('#library-collection'),'originals');await grid('originals','#originals-library .factory-card',8);
  const card=$('#originals-library [data-qa="droplight"]'), image=card.querySelector('img');
  card.scrollIntoView({block:'center'});await wait(()=>image.naturalWidth>0);
  const before=image.src;card.click();await sleep(260);
  const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
  await check('preview',image.naturalWidth>0 && (reduced?image.src===before:image.src!==before));
  await tab('weather');const query=$('#weather-query');value(query,'pe');await sleep(420);
  await check('short-query',!visible($('#weather-menu')));
  value(query,'perth');await wait(()=>all('#weather-matches button').length>1);
  await check('city-results',$('#weather-matches').textContent.includes('Perth') && $('#weather-apply').disabled);
  $('input[name=weather-unit][value=C]').click();await check('unit',celsius());
  await tab('settings');await wait(()=>button('Logs'));button('Logs').click();await sleep(330);
  const dlg=$('dialog.local-logs[open]');
  await check('logs',dlg && all('dialog.local-logs button').filter(visible).map(e=>e.textContent.trim()).join('|')==='Copy log|Close' && fits(dlg) && Math.abs(box(dlg).height-innerHeight)<3);
  button('Close').click();await check('closed',!$('dialog[open]'));
  $('#tab-lamp').click();await sleep(250);await check('reload',visible($('#lamp-wheel')));location.reload();
})().catch(()=>QaHost.fail());
