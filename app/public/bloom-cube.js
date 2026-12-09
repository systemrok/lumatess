// Presentation only. Coordinates are on the 8 × 8 × 8 lattice (y up, z away).
// All raster work is at the approved study's resolution; CSS scales both layers together.
const W=381, H=334;
export function project(x,y,z){
  x-=3.5; y-=3.5; z-=3.5;
  return [191+23.7*x+12.2*z,155-24.8*y-7.4*z+3.1*x];
}
function canvas(doc) {
  const c=doc.createElement('canvas'); c.width=W; c.height=H; return c;
}
function shell(ctx){
  const lo=-.66, hi=7.66;
  function path(points,edge,fill){
    ctx.beginPath();points.forEach((p,i)=>ctx[i?'lineTo':'moveTo'](...project(...p)));
    if(fill){ctx.closePath();ctx.fillStyle=fill;ctx.fill();}
    ctx.strokeStyle=edge;ctx.stroke();
  }
  path([[lo,lo,lo],[hi,lo,lo],[hi,hi,lo],[lo,hi,lo]],'#384045','#090c11');
  path([[hi,lo,lo],[hi,lo,hi],[hi,hi,hi],[hi,hi,lo]],'#293036','#0d1216');
  path([[lo,hi,lo],[hi,hi,lo],[hi,hi,hi],[lo,hi,hi]],'#4a4e4f','#121619');
  for(const z of [lo,hi])for(const x of [lo,hi])path([[x,lo,z],[x,hi,z]],'#2e3033');
  for(let z=0;z<8;z++)for(let y=0;y<8;y++)path([[0,y,z],[7,y,z]],'#13171a');
  path([[lo,lo,lo],[hi,lo,lo],[hi,lo-.5,lo],[lo,lo-.5,lo]],'#4c4a48','#565048');
  path([[hi,lo,lo],[hi,lo,hi],[hi,lo-.5,hi],[hi,lo-.5,lo]],'#4c4a48','#3a3734');
}
// Scratch planes are shared between synchronous draws, never retained per card.
let scratch;
function planes(doc){
  const light=new Float32Array(W*H*3), rad=new Float32Array(light.length);
  const source=canvas(doc), ctx=source.getContext('2d');
  const blur=canvas(doc).getContext('2d',{willReadFrequently:true});
  return {light,rad,source,ctx,blur,image:ctx.createImageData(W,H)};
}
function paint(target,points){
  const output=target.getContext('2d');
  if(!points.length){output.clearRect(0,0,W,H);return;}
  const {light,rad,source,ctx,blur,image}=scratch??=planes(target.ownerDocument);
  light.fill(0);rad.fill(0);
  // Low-light study 04: chromatic emitter, narrow pale core and depth falloff.
  for(const [x,y,z,rgb] of points){
    const [u,v]=project(x,y,z), px=Math.round(u), py=Math.round(v);
    const c=rgb.map(b=>(b/255)**.78), peak=Math.max(...c), depth=.65+.35*(7-z)/7;
    for(let j=py-5;j<=py+5;j++)for(let i=px-5;i<=px+5;i++){
      const g=Math.exp(-.5*(((i-u)/1.38)**2+((j-v)/(1.38*.85))**2));
      const at=3*(j*W+i);
      for(let k=0;k<3;k++){
        light[at+k]+=depth*g*c[k];
        rad[at+k]+=depth*(200*g*c[k]+174*g*g*(.36*c[k]+.64*peak));
      }
    }
  }
  // Headroom before convolution, then the three 04 optical radii, in source pixels.
  const bytes=image.data;
  for(let i=0,p=0;i<light.length;i+=3,p+=4){
    for(let k=0;k<3;k++)bytes[p+k]=Math.floor(light[i+k]*80);
    bytes[p+3]=255;
  }
  ctx.putImageData(image,0,0);
  for(const [radius,gain] of [[2.3,200],[6,760],[11,540]]){
    blur.clearRect(0,0,W,H);blur.filter=`blur(${radius}px)`;blur.drawImage(source,0,0);
    const band=blur.getImageData(0,0,W,H).data;
    for(let i=0,p=0;i<rad.length;i+=3,p+=4){
      for(let k=0;k<3;k++)rad[i+k]+=band[p+k]*gain/80;
    }
  }
  for(let i=0,p=0;i<rad.length;i+=3,p+=4){
    for(let k=0;k<3;k++)bytes[p+k]=255*(1-Math.exp(-rad[i+k]/220));
  }
  output.putImageData(image,0,0);
}
// Only this layer emits light; darkening it must never darken the enclosure.
export function mountCube(stage){
  const doc=stage.ownerDocument, body=canvas(doc), emitters=doc.createElement('span'), leds=canvas(doc);
  body.className='bloom-shell';emitters.className='emitters';leds.className='signal';
  let previous, failed=false;
  function unavailable(){
    failed=true;stage.textContent='Illustration unavailable';stage.classList.add('bloom-unavailable');return false;
  }
  try {
    const ctx=body.getContext('2d');
    if(!ctx)unavailable();
    else {shell(ctx);emitters.append(leds);stage.replaceChildren(body,emitters);}
  } catch { unavailable(); }
  return (key,makePoints)=>{
    if(failed)return false;
    if(key!==previous){
      // Privacy settings or graphics allocation failures must not disable the controls.
      try {paint(leds,makePoints());previous=key;} catch {return unavailable();}
    }
    return true;
  };
}
export function lampPoints(hex){
  const rgb=hex.slice(1).match(/../g).map(v=>parseInt(v,16));
  return Array.from({length:512},(_,i)=>[i%8,(i>>3)%8,i>>6,rgb]);
}
