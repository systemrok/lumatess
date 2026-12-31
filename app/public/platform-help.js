// The packaged shell chooses the edition; browser UA, URL and saved settings do not.
const edition = document.documentElement.dataset.helpEdition;
const link = document.querySelector('#platform-help-open');
const dialog = document.querySelector('#platform-help');
const article = dialog.querySelector('article');
let template, visit=0;
link.hidden = false;

async function syncDialog() {
  const id=++visit;
  if (history.state?.platformHelp === true) {
    if (!dialog.open) dialog.showModal();
    if (!template) {
      article.textContent='Loading help…';
      try {
        const {guides}=await import('./platform-guide-content.js');
        if (id!==visit || !dialog.open || closing) return;
        if (typeof guides[edition]!=='string') throw Error();
        template=document.createElement('template');
        template.innerHTML=guides[edition];
      } catch {
        if (id===visit && dialog.open) article.textContent='Help could not be loaded. Reopen Lumatess and try again.';
        return;
      }
    }
    article.replaceChildren(template.content.cloneNode(true));
    article.scrollTop = 0;
  } else if (dialog.open) {
    dialog.close();
    article.replaceChildren();
  }
}
link.addEventListener('click', event => {
  event.preventDefault();
  if (dialog.open || closing) return;
  history.pushState({platformHelp:true}, ''); // Preserve the Studio route, including its hash.
  syncDialog();
});
let closing = false;
function dismiss() {
  if (!closing && dialog.open) {
    closing = true;
    history.back();
  }
}
// popstate runs before the browser finishes restoring the underlying page.
dialog.addEventListener('close', () => { if (!dialog.open) link.focus(); });
dialog.querySelector('button').addEventListener('click', dismiss);
dialog.addEventListener('cancel', event => { event.preventDefault(); dismiss(); });
window.addEventListener('popstate', () => { closing = false; syncDialog(); });
syncDialog();

// A guide fragment is not a Studio route. Move both the reading position and
// keyboard focus inside the scrollable article without changing location.hash.
article.addEventListener('click', event => {
  const anchor = event.target.closest('a[href]');
  if (!anchor) return;
  event.preventDefault();
  const href = anchor.getAttribute('href');
  if (!href.startsWith('#') || href.length === 1) return;
  const target = article.querySelector('#' + CSS.escape(href.slice(1)));
  if (target) {
    // Topic shortcuts reveal the full offline instructions before moving focus.
    const disclosure = target.closest('details');
    if (disclosure) disclosure.open = true;
    target.tabIndex = -1;
    target.focus({preventScroll:true});
    target.scrollIntoView({block:'start'});
  }
});
