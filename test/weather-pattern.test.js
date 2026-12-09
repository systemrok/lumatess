import test from 'node:test';
import assert from 'node:assert/strict';
import * as panel from '../app/public/studio-weather.js';

// These are stock Weather selectors, not OpenWeather IDs or stored animation IDs.
test('stock 2.10 setup AND draw select the named pattern; other values stay unknown',()=>{
  assert.equal(typeof panel.weatherPattern,'function');
  for(const [icon,name] of [[1,'Sunny'],[2,'Moon'],[3,'Few clouds'],[4,'Few clouds'],
    [5,'Scattered clouds'],[6,'Broken clouds'],[7,'Rain showers'],[8,'Rain'],[9,'Rain'],
    [10,'Thunderstorm'],[11,'Snow'],[12,'Mist'],[13,'Tornado'],[18,'Drizzle']]) assert.equal(panel.weatherPattern(icon),name,`icon ${icon}`);
  for(const icon of [0,14,15,16,17,19,258,804,3882,65535,'1',null,undefined])
    assert.equal(panel.weatherPattern(icon),'Unknown',String(icon));
});
