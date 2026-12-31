import {alphabetic} from './studio-preview.js';

// Originals are curated works, not Factory catalog IDs or editable Studio records.
function checkedRows({animations}) {
  const text = value => typeof value === 'string' && value.trim();
  if (!Array.isArray(animations) || animations.length !== 8 || animations.some(row =>
    !row || !text(row.slug) || /[^a-zA-Z0-9_-]/.test(row.slug) || !text(row.title) || !text(row.description) ||
    typeof row.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(row.sha256) || !Number.isSafeInteger(row.bytes) || row.bytes <= 0) ||
    new Set(animations.map(row => row.slug)).size !== animations.length) throw Error('Invalid Originals manifest');
  return animations;
}

export function mountOriginals(root, {picker,count,headerStatus}) {
  const doc = root.ownerDocument;
  const el = (tag, text = '', cls = '') => {
    const node = doc.createElement(tag); node.textContent = text; node.className = cls; return node;
  };
  const button = (label, cls) => { const node = el('button',label,cls); node.type='button'; return node; };
  const grid = el('div','','factory-grid preset-picker'), retry = button('Retry', 'factory-retry'); retry.hidden=true;
  root.replaceChildren(retry, grid);
  function cardFor(row) {
    return picker.cardFor({name:row.title, selection:{originalSlug:row.slug}, originalBytes:row.bytes, projected:true,
      poster:`originals/${row.slug}/poster.webp`, motion:`originals/${row.slug}/motion.webp`});
  }
  let loaded=false, loading=null;
  async function show() {
    root.hidden=false;
    if (loaded) { count.textContent=String(grid.querySelectorAll('button.factory-card').length); picker.refresh(); return; }
    if (loading) return;
    const task=new AbortController(); loading=task;
    count.textContent='…'; retry.hidden=true;
    try {
      const res=await fetch('originals/manifest.json',{mode:'same-origin',redirect:'error',cache:'no-cache',signal:task.signal});
      if (!res.ok) throw Error('New animations unavailable');
      const rows=checkedRows(await res.json());
      if (task.signal.aborted) return;
      const ordered = [...rows].sort((a,b) => alphabetic.compare(a.title,b.title));
      grid.replaceChildren(...ordered.map(cardFor)); count.textContent=String(rows.length); loaded=true;
    } catch {
      if (!task.signal.aborted) { count.textContent='—'; headerStatus('error', 'New animations unavailable. Check the collection and try again.'); retry.hidden=false; }
    } finally { if (loading===task) loading=null; }
  }
  retry.onclick=show;
  function hide() { root.hidden=true; picker.refresh(); loading?.abort(); loading=null; }
  return {show,hide};
}
