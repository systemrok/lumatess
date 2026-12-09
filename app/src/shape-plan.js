// The provider chooses composition; only this compiler writes voxel coordinates.
import {buildScene} from './studio-build.js';
const object = properties => ({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const integer = (minimum,maximum) => ({type:'integer',minimum,maximum});
const array = (items,minItems,maxItems) => ({type:'array',items,minItems,maxItems});
const choice = (...values) => ({type:'string',enum:values});
const common={height:integer(2,8),colors:array({type:'string',pattern:'^#[0-9A-Fa-f]{6}$'},1,4)};
const layer=(shape,motions,extra={})=>object({shape:choice(shape),motion:choice(...motions),...common,...extra});
export const PLAN_SCHEMA=object({title:{type:'string',minLength:1,maxLength:120},tick:integer(40,1000),layers:array({anyOf:[
  layer('helix',['clockwise','counterclockwise'],{turns:integer(1,2)}),
  layer('ring',['rise','fall']),layer('wave',['forward','backward'])
]},1,3)});
export const DESIGN_PROMPT=`Design a looping animation for an 8 x 8 x 8 RGB LED Tittle. Return a single JSON design matching the supplied schema, not code or coordinates. Use the simplest composition that reads as the requested shape. A spiral is a rotating helix: each color makes a separate strand, all strands visible along the full chosen height, one turn unless requested otherwise. A ring moves vertically; a wave sweeps a surface across the Tittle. Height is the number of layers above the floor (8 fills the Tittle). Use bright #RRGGBB colors in requested order. Layers paint in order. Tick is preview milliseconds per pose, usually 100–160. Each loop has eight poses.`;

// Providers need not enforce their advertised schema. Validate the same bounded
// subset locally before expanding any input or passing strings into scene source.
function matches(s,v) {
  if(s.anyOf) return s.anyOf.some(branch=>matches(branch,v));
  switch(s.type) {
    case 'object': return v!==null && typeof v==='object' && !Array.isArray(v) && Object.keys(v).length===s.required.length && s.required.every(k=>Object.hasOwn(v,k)&&matches(s.properties[k],v[k]));
    case 'array': return Array.isArray(v)&&v.length>=s.minItems&&v.length<=s.maxItems&&v.every(x=>matches(s.items,x));
    case 'integer': return Number.isInteger(v)&&v>=s.minimum&&v<=s.maximum;
    case 'string': return typeof v==='string' && !/[\x00-\x1f\x7f\u2028\u2029]/u.test(v) && v.trim().length>0 && v.length<=(s.maxLength??120) && (!s.enum||s.enum.includes(v)) && (!s.pattern||new RegExp(s.pattern).test(v));
    default:return false;
  }
}
const rim=[[6,3],[6,5],[4,6],[2,6],[1,4],[1,2],[3,1],[5,1]];
const mod8=n=>(n%8+8)%8;
export function compileDesign(plan) {
  if(!matches(PLAN_SCHEMA,plan)) throw Error('Invalid shape, motion, color or design field.');
  const lines=[`title ${plan.title.trim()}`,'loop 8',`tick ${plan.tick}`];
  for(const l of plan.layers) {
    const palette=l.colors.map(c=>[1,3,5].map(i=>parseInt(c.slice(i,i+2),16)).join(' '));
    if(palette.includes('0 0 0')) throw Error('Choose visible strand and surface colors.');
    const path=(color,position)=>lines.push(`path 1 0 ${color} `+Array.from({length:8},(_,p)=>position(p).join(',')).join(';'));
    lines.push(`# ${l.shape}: ${l.motion}, height ${l.height}`);
    if(l.shape==='helix') {
      const sign=l.motion==='clockwise'?1:-1;
      for(let y=0;y<l.height;y++) for(const [i,color] of palette.entries()) {
        const offset=Math.floor(8*l.turns*y/l.height)+Math.floor(8*i/palette.length);
        path(color,p=>{const [x,z]=rim[mod8(offset+sign*p)];return [x,y,z];});
      }
    } else if(l.shape==='ring') {
      rim.forEach(([x,z],i)=>path(palette[i%palette.length],p=>[x,Math.floor((l.motion==='rise'?p:7-p)*l.height/8),z]));
    } else {
      const wave=[0,1,3,5,7,6,4,2], sign=l.motion==='forward'?-1:1;
      for(let x=0;x<8;x++) for(const z of [0,2,5,7]) path(palette[x%palette.length],p=>[x,Math.round(wave[mod8(x+sign*p)]*(l.height-1)/7),z]);
    }
  }
  const source=lines.join('\n');buildScene(source); // Includes strict parse and actual native byte limit.
  return source;
}
