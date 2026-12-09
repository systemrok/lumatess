import { guides } from './platform-guide-content.js';

// The packaged shell chooses the edition; browser UA, URL and saved settings do not.
const edition = document.documentElement.dataset.helpEdition;
const link = document.querySelector('#platform-help-open');
const dialog = document.querySelector('#platform-help');
const article = dialog.querySelector('article');
const template = document.createElement('template');
// Only the bundled, build-time generated guide HTML is rendered here.
template.innerHTML = guides[edition];
link.hidden = false;

function syncDialog() {
  if (history.state?.platformHelp === true) {
    if (dialog.open) return;
    article.replaceChildren(template.content.cloneNode(true));
    dialog.showModal();
    article.scrollTop = 0;
  } else if (dialog.open) {
    dialog.close();
    article.replaceChildren();
  }
}
link.addEventListener('click', event => {
  event.preventDefault();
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
    target.tabIndex = -1;
    target.focus({preventScroll:true});
    target.scrollIntoView({block:'start'});
  }
});
