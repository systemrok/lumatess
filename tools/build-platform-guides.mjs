// Compile the supported Markdown subset in the platform and setup guides. No runtime Markdown or network requests.
import {readFileSync,writeFileSync} from 'node:fs';
const src=new URL('../docs/platform-help.md',import.meta.url),dst=new URL('../app/public/platform-guide-content.js',import.meta.url);
const text=readFileSync(src,'utf8').replaceAll('\r\n','\n');
const chapters=text=>new Map([...text.matchAll(/^## (.+)\n([\s\S]*?)(?=^## |(?![\s\S]))/gm)].map(m=>[m[1],m[2].trim()]));
const sections=chapters(text);
const esc=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const slug=s=>s.toLowerCase().replace(/[^a-z0-9 -]/g,'').replaceAll(' ','-');
function inline(s){return esc(s).replace(/`([^`]+)`/g,'<code>$1</code>').replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>').replace(/\[([^\]]+)\]\(#([a-z0-9-]+)\)/g,'<a href="#$2">$1</a>');}
function body(title, from=sections){const source=from.get(title);if(!source)throw Error('Missing chapter: '+title);
 return render(source);
}
function render(source,edition,desktopMergedAP=false){
 const blocks=source.split(/\n\s*\n/);
 // Limit edition-specific instructions to their matching guides.
 return blocks.filter(block=>{
  if(!edition)return true;
  if(edition!=='Android' && block.endsWith(' (Android only)'))return false;
  if(edition!=='Windows' && block.startsWith('**Windows only:'))return false;
  if(edition!=='macOS' && block.startsWith('**macOS only:**'))return false;
  if(edition==='Android' && block.startsWith('**Desktop:**'))return false;
  if(edition!=='Android' && block.startsWith('**Android:**'))return false;
  return edition==='Android' || !block.startsWith('**Android only');
 }).map(block=>{
  if(edition){
   block=block.replace(/^\*\*(?:Desktop|Android|Windows only|macOS only):\*\* /,'').replace(/ \(Android only\)$/,'');
   block=block.replace(/\*\*Connect\*\* \(desktop: (\*\*[^*]+\*\*)\)/g,edition!=='Android'?'$1':'**Connect**');
   if(desktopMergedAP)block=block.replace(/^## ([4-6])\. /,(_,n)=>`## ${Number(n)-1}. `);
   if(edition==='Android' && block==='## 1. Your home Wi-Fi')block='## 1. Your Wi-Fi';
   const heading=block.match(/^(#{2,3}) ([^\n]+)$/);
   if(heading){
    const level=heading[1].length+2;
    // One numbered step, two native labels in the shared AP guide.
    const title=heading[2].replace(/^(\d+\. )(.+) \(Windows: ([^()]+)\)$/,edition==='Windows'?'$1$3':'$1$2');
    return `<h${level}>${esc(title)}</h${level}>`;
   }
   const code=block.match(/^```(?:cmd|sh|text)\n([^`]+)\n```$/);
   if(code)return `<pre><code>${esc(code[1])}</code></pre>`;
   if(block.startsWith('> '))return `<blockquote>${inline(block.slice(2))}</blockquote>`;
  }
  const lines=block.split('\n');
  if(block.startsWith('### ')){const name=block.slice(4);return `<h3 id="${slug(name)}">${esc(name)}</h3>`;}
  if(lines.every(l=>/^\d+\. /.test(l)))return '<ol>'+lines.map(l=>`<li>${inline(l.replace(/^\d+\. /,''))}</li>`).join('')+'</ol>';
  if(block.startsWith('|')){if(!lines[1]?.match(/^\|[ |:-]+\|$/))throw Error('Unsupported table');
   const cells=l=>l.slice(1,-1).split('|').map(t=>inline(t.trim()));
   return '<table><thead><tr>'+cells(lines[0]).map(c=>`<th scope="col">${c}</th>`).join('')+'</tr></thead><tbody>'+lines.slice(2).map(l=>'<tr>'+cells(l).map(c=>`<td>${c}</td>`).join('')+'</tr>').join('')+'</tbody></table>';}
  if(/^(?:[#>|*-] |```)/.test(block))throw Error('Unsupported markup: '+block.slice(0,24));return `<p>${inline(block)}</p>`;
 }).join('\n');}
// Keep navigation in the offline article. Third-party text is escaped, not parsed as HTML.
function licenseText(source){
 return source.trim().split(/\n\s*\n/).map(p=>`<p>${esc(p).replaceAll('\n','<br>')}</p>`).join('\n');
}
function macNotices(){
 const source=readFileSync(new URL('macOS-framework-notices.md',src),'utf8').replaceAll('\r\n','\n');
 return [...chapters(source)].map(([name,notice])=>{
  // Keep the upstream attribution and license, omitting only our provenance metadata.
  const content=notice.replace(/^\[Upstream license\].*\n\n/,'').replaceAll('**','');
  return `<h4>${esc(name)}</h4>${licenseText(content)}`;
 }).join('\n');
}
// Keep the linked attribution in Markdown and display its names once offline.
function credits(){
 return render(sections.get('Credits and licenses').replace(/\[([^\]]+)\]\(https:\/\/[^)\s]+\)/g,'$1'));
}
function releaseNotices(title,desktop){
 const file=desktop?'../platforms/desktop/WINDOWS.md':'../README.md';
 const readme=chapters(readFileSync(new URL(file,import.meta.url),'utf8').replaceAll('\r\n','\n'));
 const mit=readFileSync(new URL('../LICENSE',import.meta.url),'utf8').replaceAll('\r\n','\n');
 return [
  '<h3 id="licenses">Credits and licenses</h3>',credits(),
  `<details><summary>Lumatess MIT License</summary>${licenseText(mit)}</details>`,
  ...(desktop?[
   '<details class="notices"><summary>Open source licenses</summary>',
   '<h4>Electron</h4>',body('Desktop notices'),body(`${title} notices`),
   ...(title==='macOS'?[macNotices()]:[]),
   '</details>'
  ]:[]),
  '<details class="legal"><summary>Disclaimer</summary>',
  ...(desktop?['Warning','Disclaimer']:['Disclaimer']).map(t=>`<h3 id="${slug(t)}">${esc(t)}</h3>\n${body(t,readme)}`),
  '</details>'
 ].join('\n');
}
// The standalone guides are the source of the two offline Help topics.
const setupDocs=new Map([['AP setup','Lumatess-AP-Setup.md'],['Smart setup','Lumatess-Smart-Setup-and-BSSID.md']]);
function topic(title,edition){
 const file=setupDocs.get(title);
 if(!file)return `<h3 id="${slug(title)}">${esc(title)}</h3>\n${body(title)}`;
 const md=readFileSync(new URL(file,src),'utf8').replaceAll('\r\n','\n').trim();
 const match=md.match(/^# ([^\n]+)\n\n([\s\S]+)$/);
 if(!match)throw Error('Missing setup guide title: '+file);
 return `<section class="setup-guide"><h3 id="${slug(title)}">${esc(match[1])}</h3>\n${render(match[2],edition,title==='AP setup' && edition!=='Android')}</section>`;
}
const guides={};
for(const title of ['Windows','macOS','Android','Web']){
 const desktop=title==='Windows'||title==='macOS';
 const setup=title==='Web'?[]:[...setupDocs.keys()];
 const everyday=['Find and select your Tittle','Use the controls','Troubleshooting'];
 const links=[...everyday,...setup,'Licenses'].map(t=>`<li><a href="#${slug(t)}">${t==='Licenses'?'Credits and licenses':esc(t)}</a></li>`).join('');
 guides[title.toLowerCase()]=[
  `<h2 id="platform-help-title">${title} help</h2>`,
  `<nav aria-label="Help topics"><ul>${links}</ul></nav>`,
  body(title),
  ...(setup.length?[body('Setup safety')]:[]),
  topic(everyday[0],title),topic(everyday[1],title),body('Weather control'),topic(everyday[2],title),
  ...setup.map(t=>`<details class="help-topic"><summary>${esc(t)}</summary>${topic(t,title)}</details>`),
  releaseNotices(title,desktop)
 ].join('\n');
}
const result='// Generated from docs/platform-help.md and the setup guides by tools/build-platform-guides.mjs.\nexport const guides = '+JSON.stringify(guides,null,2)+';\n';
if(process.argv.includes('--check')){if(readFileSync(dst,'utf8').replaceAll('\r\n','\n')!==result)throw Error('Platform guide content is stale');}else writeFileSync(dst,result);
