// Compile the supported Markdown subset used in docs/platform-help.md. No runtime Markdown or network requests.
import {readFileSync,writeFileSync} from 'node:fs';
const src=new URL('../docs/platform-help.md',import.meta.url),dst=new URL('../app/public/platform-guide-content.js',import.meta.url);
const text=readFileSync(src,'utf8').replaceAll('\r\n','\n');
const chapters=text=>new Map([...text.matchAll(/^## (.+)\n([\s\S]*?)(?=^## |(?![\s\S]))/gm)].map(m=>[m[1],m[2].trim()]));
const sections=chapters(text);
const esc=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const slug=s=>s.toLowerCase().replace(/[^a-z0-9 -]/g,'').replaceAll(' ','-');
function inline(s){return esc(s).replace(/`([^`]+)`/g,'<code>$1</code>').replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>').replace(/\[([^\]]+)\]\(#([a-z0-9-]+)\)/g,'<a href="#$2">$1</a>');}
function body(title, from=sections){const source=from.get(title);if(!source)throw Error('Missing chapter: '+title);
 return source.split(/\n\s*\n/).map(block=>{
  const lines=block.split('\n');
  if(block.startsWith('### ')){const name=block.slice(4);return `<h3 id="${slug(name)}">${esc(name)}</h3>`;}
  if(lines.every(l=>/^\d+\. /.test(l)))return '<ol>'+lines.map(l=>`<li>${inline(l.replace(/^\d+\. /,''))}</li>`).join('')+'</ol>';
  if(block.startsWith('|')){if(!lines[1]?.match(/^\|[ |:-]+\|$/))throw Error('Unsupported table');
   const cells=l=>l.slice(1,-1).split('|').map(t=>inline(t.trim()));
   return '<table><thead><tr>'+cells(lines[0]).map(c=>`<th scope="col">${c}</th>`).join('')+'</tr></thead><tbody>'+lines.slice(2).map(l=>'<tr>'+cells(l).map(c=>`<td>${c}</td>`).join('')+'</tr>').join('')+'</tbody></table>';}
  if(/^(?:[#>|*-] |```)/.test(block))throw Error('Unsupported markup: '+block.slice(0,24));return `<p>${inline(block)}</p>`;
 }).join('\n');}
// The Mac packager appends Windows' legal block. The Android package README
// has no separate legal block; use the public project notices for Android/Web.
function releaseNotices(desktop){
 const file=desktop?'../platforms/desktop/WINDOWS.md':'../README.md';
 const readme=chapters(readFileSync(new URL(file,import.meta.url),'utf8').replaceAll('\r\n','\n'));
 return (desktop?['Licenses','Warning','Disclaimer']:['Licenses','Disclaimer']).map(t=>
  `<h3 id="${slug(t)}">${esc(t)}</h3>\n${body(t,readme)}`).join('\n');
}
const guides={};
for(const title of ['Windows','macOS','Android','Web']){
 const desktop=title==='Windows'||title==='macOS';
 const topics=[...(desktop?['AP setup','Smart setup']:[]),'Find and select your Tittle','Use the controls','Troubleshooting'];
 const links=[...topics,'Licenses'].map(t=>`<li><a href="#${slug(t)}">${esc(t)}</a></li>`).join('');
 guides[title.toLowerCase()]=[
  `<h2 id="platform-help-title">${title} help</h2>`,
  `<nav aria-label="Help topics"><ul>${links}</ul></nav>`,
  body(title),
  ...topics.map(t=>`<h3 id="${slug(t)}">${esc(t)}</h3>\n${body(t)}`),
  releaseNotices(desktop)
 ].join('\n');
}
const result='// Generated from docs/platform-help.md by tools/build-platform-guides.mjs.\nexport const guides = '+JSON.stringify(guides,null,2)+';\n';
if(process.argv.includes('--check')){if(readFileSync(dst,'utf8').replaceAll('\r\n','\n')!==result)throw Error('Platform guide content is stale');}else writeFileSync(dst,result);
