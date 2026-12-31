// Stock 2.10 Weather setup/draw dispatch, not forecast condition codes or Factory IDs.
// See test/weather-wire-evidence.md for the renderer paths and their naming evidence.
const patterns=new Map([
  [1,'Sunny'],[2,'Moon'],[3,'Few clouds'],[4,'Few clouds'],[5,'Scattered clouds'],[6,'Broken clouds'],
  [7,'Rain showers'],[8,'Rain'],[9,'Rain'],[10,'Thunderstorm'],[11,'Snow'],[12,'Mist'],[13,'Tornado'],[18,'Drizzle']
]);
export function weatherPattern(icon){return patterns.get(icon) ?? 'Unknown';}

// Preview artwork only: these catalog IDs must never be sent as Weather selectors.
// The two cloud records have verified posters but no continuous motion excerpt.
const art=new Map([
  ['Sunny',3882],['Moon',3883],['Few clouds',3884],['Scattered clouds',3886],
  ['Broken clouds',3887],['Rain showers',3888],['Rain',3889],['Thunderstorm',3890],
  ['Snow',3891],['Mist',3892],['Tornado',3893],['Drizzle',5504]
]);
export function weatherPreview(pattern, motion) {
  const id=art.get(pattern);
  if(id===undefined)return null;
  const excerpt=motion && id!==3886 && id!==3887;
  return `factory-pack/previews/${id}${excerpt?'-excerpt':''}.webp`;
}

// Preview and search are read-only. Only the explicit button can request a mode change.
export function mountWeather(panel,{canStart,hasSelection,start,onObservation}) {
  const doc=panel.ownerDocument, win=doc.defaultView, el=id=>panel.querySelector('#weather-'+id);
  const query=el('query'), menu=el('menu'), matches=el('matches'), apply=el('apply');
  const cube=el('cube'), reduced=win.matchMedia('(prefers-reduced-motion: reduce)');
  const failedArt=new Set();
  const radios=[...panel.querySelectorAll('[name="weather-unit"]')];
  const seattle=[5809844,'Seattle','WA','US'], pageSize=40;
  // Keep the old preference for disconnected browsing only. Its city has no owner.
  const browseKey='lumatess.weather.v1', memory=new Map();
  let key=browseKey, city=null, showCityId=false, weather=null, opened=false;
  function read(k){
    if(memory.has(k))return memory.get(k);
    try {return JSON.parse(win.localStorage.getItem(k));} catch {return null;}
  }
  function save(k,value){
    try {win.localStorage.setItem(k,JSON.stringify(value));memory.delete(k);}
    catch {memory.set(k,value);} // Session-only when persistence is unavailable.
  }
  let unit=read(browseKey)?.unit==='C'?'C':'F', celsiusOnly=false;
  const effectiveUnit=()=>celsiusOnly?'C':unit;
  function restore(){
    const saved=read(key), row=saved?.city;
    const valid=Array.isArray(row) && row.length>=4 && Number.isSafeInteger(row[0]) && row[0]>0 &&
      row.slice(1,4).every(v=>typeof v==='string') && row[1].trim();
    city=valid ? row.slice(0,4) : key===browseKey ? seattle : null;
    showCityId=Boolean(valid && saved.ambiguous===true);
  }
  restore();
  function rememberCity(){
    save(key,{city,...(showCityId?{ambiguous:true}:{}),...(key===browseKey?{unit}:{})});
  }
  function target(device){
    const mac=device?.macAddress?.toLowerCase();
    const hasMac=/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac) && mac!=='00:00:00:00:00:00' && !(parseInt(mac,16)&1);
    const next=device ? 'lumatess.weather.city.v2.'+(hasMac?'mac.'+mac:'ip.'+device.ip) : browseKey;
    // Both native and server probes return a dotted major/minor label. Compare components, not decimals.
    const version=/^(\d+)\.(\d+)$/.exec(device?.firmwareVersionLabel ?? '');
    const limited=Boolean(version && (+version[1]<2 || (+version[1]===2 && +version[2]<10)));
    if(limited!==celsiusOnly){
      celsiusOnly=limited;el('unit-note').hidden=!limited;el('unit-choices').hidden=limited;
      for(const radio of radios){radio.disabled=limited;radio.checked=radio.value===effectiveUnit();}
      if(key===next)draw();
    }
    if(key===next)return;
    key=next;restore();
    if(opened)void choose(city);
  }
  let observation=0, searchGeneration=0, offset=0, timer;
  const label=row=>row.slice(1,4).filter(Boolean).join(', ')+(showCityId?` · #${row[0]}`:'');
  const countries=new Intl.DisplayNames(['en'],{type:'region'});
  const qualifier=([,,state,,,,region])=>region || state || '';
  function menuDetail(row){
    const [id,,,code,,,,ambiguous]=row;
    const country=/^[A-Z]{2}$/.test(code)?countries.of(code):code;
    const place=[qualifier(row),country].filter(Boolean).join(', ');
    return ambiguous?[place,`#${id}`].filter(Boolean).join(' · '):place;
  }
  async function get(path) {
    const r=await win.fetch('api/studio/weather/'+path,{mode:'same-origin',cache:'no-store',redirect:'error'});
    if(!r.ok)throw Error('Weather service unavailable');return r.json();
  }
  function sync(){
    apply.disabled=!weather || !canStart();
    el('hint').textContent=weather && !hasSelection()?'Select a connected Tittle to use Weather mode.':'';
  }
  function preview(){
    const pattern=weatherPattern(weather?.weather_icon);
    const poster=weatherPreview(pattern,false);
    let path=opened && !doc.hidden ? weatherPreview(pattern,!reduced.matches) : null;
    if(path && failedArt.has(path))path=failedArt.has(poster)?null:poster;
    if(!path){
      cube.replaceChildren();
      if(opened && weather && !doc.hidden)cube.textContent='Preview unavailable';
      cube.setAttribute('aria-label','Weather preview unavailable');return;
    }
    if(cube.firstElementChild?.getAttribute('src')===path)return;
    const image=doc.createElement('img');image.alt='';
    image.onerror=()=>{if(image.parentNode===cube){failedArt.add(path);preview();}};
    cube.setAttribute('aria-label','Weather preview: '+pattern);
    cube.replaceChildren(image);image.src=path;
  }
  function draw(){
    const pattern=weatherPattern(weather?.weather_icon);
    el('pattern').textContent=weather?'Animation: '+pattern:'';
    preview();
    const c=weather?.temp-100, displayUnit=effectiveUnit();
        el('temp').textContent=weather?`${displayUnit==='C'?c:Number((c*1.8+32).toFixed(1))} °${displayUnit}`:'';
    el('rh').textContent=weather?`Humidity · ${weather.humidity}%`:'';
    const date=weather?new Date(weather.updated_at*1000):null;
    el('time').textContent=date?'Observation · '+date.toLocaleString():'';
    if(date)el('time').dateTime=date.toISOString();else el('time').removeAttribute('datetime');
    sync();
  }
  function accept(next){
    if(next?.city_id!==city[0] || !Number.isInteger(next.temp) || !Number.isInteger(next.humidity) ||
       typeof next.weather_description!=='string' || !Number.isFinite(next.updated_at) ||
       !Number.isFinite(new Date(next.updated_at*1000).getTime()))return false;
    weather=next;el('desc').textContent=next.weather_description;return true;
  }
  async function choose(row, persist=false){
    ++searchGeneration;clearTimeout(timer);menu.hidden=true;query.value='';
    const seq=++observation;city=row;if(persist)rememberCity();weather=null;
    el('location').textContent=row?label(row):'No city selected';
    el('desc').textContent=row?'Loading weather…':'Choose a city for this Tittle.';draw();
    if(!row)return;
    try {
      const next=await get('current?id='+row[0]);if(seq!==observation)return;
      if(!accept(next))throw Error();
    } catch {if(seq!==observation)return;el('desc').textContent='Weather unavailable for this city.';}
    onObservation?.(weather!==null);
    draw();
  }
  function search(delay=0){
    const seq=++searchGeneration, term=query.value.trim();clearTimeout(timer);matches.replaceChildren();
    for(const id of ['prev','next'])el(id).disabled=true;
    el('pages').hidden=true;
    menu.hidden=[...term].length<3;
    if(menu.hidden){el('total').textContent='';return;}
    el('total').textContent='Searching…';
    timer=win.setTimeout(async()=>{
      try {
        const data=await get(`cities?q=${encodeURIComponent(term)}&start=${offset}`);if(seq!==searchGeneration)return;
        const rows=data.rows;matches.replaceChildren(...rows.map(row=>{
          const item=doc.createElement('li'),button=doc.createElement('button'),detail=doc.createElement('small');
          button.type='button';button.textContent=row[1];detail.textContent=menuDetail(row);
          button.append(detail);item.append(button);
          button.onclick=()=>{
            // Keep the same city identifiable after closing the search menu or switching cubes.
            if(seq!==searchGeneration || !opened)return;
            const [id,name,,country,,,,ambiguous]=row;
            showCityId=ambiguous===true;
            void choose([id,name,qualifier(row),country],true);
            el('location').focus({preventScroll:true});
          };return item;
        }));matches.scrollTop=0;
        el('total').textContent=data.total?`${(offset+1).toLocaleString()}–${(offset+rows.length).toLocaleString()} of ${data.total.toLocaleString()}`:'No matching cities';
        el('prev').disabled=offset===0;el('next').disabled=offset+rows.length>=data.total;el('pages').hidden=data.total<=pageSize;
      } catch {if(seq===searchGeneration)el('total').textContent='City list unavailable.';}
    },delay);
  }
  query.onfocus=()=>{offset=0;search();};query.oninput=()=>{offset=0;search(120);};
  el('prev').onclick=()=>{offset=Math.max(0,offset-pageSize);search();};el('next').onclick=()=>{offset+=pageSize;search();};
  query.onkeydown=e=>{if(e.key==='Escape')menu.hidden=true;else if(e.key==='ArrowDown'){e.preventDefault();if(menu.hidden)search();else matches.querySelector('button')?.focus();}};
  for(const radio of radios)radio.onchange=()=>{unit=radio.value;save(browseKey,{...read(browseKey),unit});draw();};
  apply.onclick=async()=>{
    if(!weather || !canStart())return;
    const seq=observation, next=await start(city,effectiveUnit());
    if(next && seq===observation && accept(next))draw();
  };
  query.disabled=false;
  return {
    open(){
      if(opened){sync();return;}
      opened=true;reduced.addEventListener('change',preview);doc.addEventListener('visibilitychange',preview);
      radios.find(r=>r.value===effectiveUnit()).checked=true;void choose(city);
    },
    close(){
      if(!opened)return;
      opened=false;++observation;++searchGeneration;clearTimeout(timer);weather=null;
      reduced.removeEventListener('change',preview);doc.removeEventListener('visibilitychange',preview);failedArt.clear();preview();
    },sync,target
  };
}
