"""Weather navigation, preview and explicit send; no external calls or sockets."""
import unittest, os, subprocess, json
from pathlib import Path
from urllib.parse import urlsplit,parse_qs
from playwright.sync_api import sync_playwright,expect
PUBLIC=Path(__file__).resolve().parents[1]/'app/public'

class Weather(unittest.TestCase):
 def test_mounted(self):
  with sync_playwright() as p:
   b=p.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE') or p.chromium.executable_path)
   page=b.new_page(viewport={'width':320,'height':760},has_touch=True); posts=[]
   script="import {weatherCities} from './app/src/studio-weather.js';console.log(JSON.stringify(await weatherCities('q=perth')));"
   perth=json.loads(subprocess.check_output(['node','--input-type=module','-e',script],cwd=PUBLIC.parents[1]))['rows']
   self.assertEqual([r[1] for r in perth[:5]],['Perth']*5)
   agua=json.loads(subprocess.check_output(['node','--input-type=module','-e',script.replace('q=perth','q=agua%20fria%20nm')],cwd=PUBLIC.parents[1]))['rows']
   def intercept(route):
    req=route.request; u=urlsplit(req.url); key=u.path.removeprefix('/lumatess/'); params=parse_qs(u.query)
    if key=='api/off':posts.append((key,req.post_data_json));return route.fulfill(json={'ok':True,'responseHex':'00 00 10 00 0d 0a'})
    if req.method=='POST':
     posts.append((key, req.post_data_json)); return route.fulfill(json={'ok':True,'weatherAckVerified':True,'cityId':req.post_data_json['cityId'],'unit':req.post_data_json['unit'],'observation':{'city_id':req.post_data_json['cityId'],'city_name':'Fixture','weather_icon':2,'temp':122,'humidity':41,'weather_description':'clear sky','updated_at':1796539999}})
    if key=='api/studio/weather/cities' and params.get('q')==['agua fria nm']:return route.fulfill(json={'total':len(agua),'rows':agua})
    if key=='api/studio/weather/cities' and params.get('q')==['perth']:return route.fulfill(json={'total':len(perth),'rows':perth})
    if key=='api/studio/weather/cities':return route.fulfill(json={'total':1,'rows':[[5809844,'Seattle','WA','US',47.6062,-122.3321]] if params.get('q')==['Seattle'] else [[2950159,'Berlin','BE','DE',52.5,13.4]]})
    if key=='api/studio/weather/current':return route.fulfill(json={'city_id':int(params['id'][0]),'city_name':'Test','weather_icon':11 if params['id'][0]=='5809844' else 258,'temp':97,'humidity':90,'weather_description':'mist','updated_at':1796539706})
    if key=='api/saved-tittles':return route.fulfill(json={'tittles':[]})
    if key=='api/studio/modes':return route.fulfill(json={'presets':[]})
    if key.startswith('factory-pack/previews/'):
     path=PUBLIC.parent/'resources'/key
     if path.is_file():return route.fulfill(path=path,content_type='image/webp')
    path=PUBLIC/(key or 'studio.html'); mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}
    if path.is_file():return route.fulfill(path=path,content_type=mime.get(path.suffix,'text/plain'))
    route.fulfill(status=404,body='absent')
   page.route('**/*',intercept);page.goto('http://fixture.invalid/lumatess/')
   weather=page.get_by_role('tab',name='Weather',exact=True); weather.click()
   location=page.locator('#weather-location'); temp=page.locator('#weather-temp'); fahrenheit=page.get_by_label('°F',exact=True); celsius=page.get_by_label('°C',exact=True)
   def defaults():
    expect(location).to_have_text('Seattle, WA, US');expect(fahrenheit).to_be_checked();expect(temp).to_have_text('26.6 °F');expect(page.locator('#weather-desc')).to_have_text('mist');expect(page.locator('#weather-pattern')).to_have_text('Animation: Snow')
   def berlin():
    expect(location).to_have_text('Berlin, BE, DE');expect(celsius).to_be_checked();expect(temp).to_have_text('-3 °C')
   def change():
    page.get_by_label('Find a city').fill('2950159');page.locator('#weather-matches button').filter(has_text='Berlin').click();celsius.check();expect(location).to_have_text('Berlin, BE, DE');expect(temp).to_have_text('-3 °C');expect(page.locator('#weather-pattern')).to_have_text('Animation: Unknown')
   defaults();expect(page.get_by_role('img',name='Weather preview: Snow')).to_be_visible()
   q=page.get_by_label('Find a city');menu=page.locator('#weather-menu');results=page.locator('#weather-matches button');queries=[]
   page.on('request',lambda req: queries.append(parse_qs(urlsplit(req.url).query).get('q',[''])[0]) if urlsplit(req.url).path.endswith('/weather/cities') else None)
   q.focus()
   for short in ['', 'p', 'pe', ' pe ']:
    q.fill(short);q.press('ArrowDown');page.wait_for_timeout(240);self.assertEqual(queries,[]);expect(menu).to_be_hidden()
   q.fill('per');expect(results).to_have_count(1);self.assertEqual(queries,['per'])
   q.fill('pe');expect(menu).to_be_hidden();expect(results).to_have_count(0);page.wait_for_timeout(240);self.assertEqual(queries,['per'])
   q.fill('perth');expect(results).to_have_count(len(perth));self.assertEqual(len(perth),20)
   for idx,region_country in enumerate(['Western Australia, Australia','Tasmania, Australia','Ontario, Canada','New Brunswick, Canada','Scotland, United Kingdom']):
    self.assertEqual(results.nth(idx).inner_text().splitlines(),['Perth',region_country])
   for width in [320,390,1280]:
    page.set_viewport_size({'width':width,'height':760});self.assertTrue(page.evaluate('document.documentElement.scrollWidth <= innerWidth'));self.assertTrue(results.nth(2).evaluate('b=>b.getBoundingClientRect().bottom<=b.closest("ul").getBoundingClientRect().bottom'))
   page.get_by_role('button',name='Perth Scotland, United Kingdom',exact=True).tap();expect(location).to_have_text('Perth, GB');self.assertEqual(page.evaluate("JSON.parse(localStorage.getItem('lumatess.weather.v1')).city[0]"),2640358);self.assertEqual(posts,[])
   q.fill('agua fria nm');expect(results).to_have_count(2)
   for idx,id_ in enumerate([5454355,5454357]):
    self.assertEqual(results.nth(idx).inner_text().splitlines(),['Agua Fria',f'New Mexico, United States · #{id_}'])
   change();expect(page.get_by_role('img',name='Weather preview unavailable')).to_be_visible();expect(page.get_by_role('button',name='Use Weather mode')).to_be_disabled();self.assertEqual(posts,[])
   for width in [320,390,680,800,1000,1280]:
    page.set_viewport_size({'width':width,'height':760});self.assertTrue(page.evaluate('document.documentElement.scrollWidth <= innerWidth'))
    edges=page.evaluate("['#control-mode','#panel-weather'].map(s=>document.querySelector(s).getBoundingClientRect().right)")
    self.assertLessEqual(abs(edges[0]-edges[1]),0.5,f'{width}px: tab strip and Weather panel right edges {edges}')
    for mode in ('lamp','clock','music','animation'):
     page.locator('#tab-'+mode).click();panel=page.locator('#panel-'+mode);expect(panel).to_be_visible()
     right=panel.evaluate('el=>el.getBoundingClientRect().right')
     self.assertAlmostEqual(edges[1],right,delta=0.5,msg=f'{width}px: Weather right={edges[1]}, {mode} right={right}')
    weather.click()
   page.get_by_role('tab',name='Lamp',exact=True).click();expect(page.locator('#panel-weather')).to_be_hidden();page.go_back();berlin();page.reload();berlin();self.assertEqual(posts,[])
   # Hold a read for Berlin, fail the replacement Seattle read, then deliver the obsolete reply.
   # Synchronize on the browser handler, not a sleep, before asserting the stale response was ignored.
   page.evaluate("""()=>{const fetch=window.fetch.bind(window);window.fetch=(url,...args)=>{
     if(String(url).includes('weather/current?id=2950159'))return new Promise(resolve=>{window.lateWeather=()=>resolve(Response.json({city_id:2950159,weather_icon:2,weather_description:'late sky',temp:120,humidity:50,updated_at:1796539999}))});
     if(String(url).includes('weather/current?id=5809844'))return Promise.resolve(new Response(null,{status:502}));
     return fetch(url,...args);
   }}""")
   q=page.get_by_label('Find a city');q.fill('2950159');page.locator('#weather-matches button').filter(has_text='Berlin').click();page.wait_for_function('typeof lateWeather === "function"');expect(page.locator('#weather-pattern')).to_be_empty()
   q.fill('Seattle');page.locator('#weather-matches button').filter(has_text='Seattle').click();expect(page.locator('#weather-desc')).to_have_text('Weather unavailable for this city.')
   page.evaluate('async()=>{lateWeather();await new Promise(requestAnimationFrame)}');expect(location).to_have_text('Seattle, WA, US');expect(page.locator('#weather-pattern')).to_be_empty();expect(temp).to_be_empty();expect(page.get_by_role('button',name='Use Weather mode')).to_be_disabled();self.assertEqual(posts,[])
   page.reload();expect(location).to_have_text('Seattle, WA, US');expect(celsius).to_be_checked();fahrenheit.check();defaults()
   # Mount with a verified fixture target; use the real handler and controls.
   page.evaluate("""async()=>{let root=document.querySelector('#control');let {mountControl}=await import('./studio-control.js');let c=mountControl(root,{getDevice:()=>({ip:'192.168.1.21',ipAddress:'192.168.1.21',port:9999,modeSelection:'selection-token'}),headerStatus:(s,msg)=>{document.querySelector('#power-status').textContent=msg||''}});window.testControl=c;await c.show();c.selectMode('weather')}""");defaults();change();page.evaluate("async()=>{await testControl.show();testControl.refreshDevice();testControl.selectMode('weather')}");expect(celsius).to_be_checked();expect(location).to_have_text('Berlin, BE, DE');self.assertEqual(posts,[]);page.get_by_role('button',name='Use Weather mode').click();expect(page.locator('#power-status')).to_contain_text('acknowledged');self.assertEqual(len(posts),1);self.assertEqual(posts[0][1]['unit'],'C');self.assertEqual(posts[0][1]['cityId'],2950159);expect(page.locator('#weather-pattern')).to_have_text('Animation: Moon');expect(temp).to_have_text('22 °C')
   page.evaluate("testControl.selectMode('lamp');testControl.selectMode('weather')");berlin();q.fill('Seattle');page.locator('#weather-matches button').filter(has_text='Seattle').click();fahrenheit.check();defaults();page.get_by_role('button',name='Use Weather mode').click();expect(temp).to_have_text('71.6 °F');self.assertEqual([(key,body['cityId'],body['unit']) for key,body in posts],[('api/studio/weather/start',2950159,'C'),('api/studio/weather/start',5809844,'F')]);
   # Change the preview only: On must restore the acknowledged Seattle/F payload, not Berlin/C.
   change();page.evaluate('testControl.hide()');page.locator('#header-brightness').fill('17')
   expect(page.locator('#device-resume')).to_have_attribute('aria-pressed','true')
   self.assertEqual(posts[-1],(posts[1][0],dict(posts[1][1],brightness=17)))
   page.locator('#device-power').click();expect(page.locator('#selection-mode')).to_have_text('Acknowledged: Off')
   page.locator('#device-resume').click();expect(page.locator('#selection-mode')).to_have_text('Acknowledged: Weather')
   self.assertEqual(posts[-2:],[('api/off',{'ip':'192.168.1.21'}),posts[-3]]);b.close()
if __name__=='__main__':unittest.main()
