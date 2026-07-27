// Tab title badge — appends "(N)" to the document title so a backgrounded
// tab signals unread items. Clearing on visibility change keeps the count
// truthful: once you look at the tab, the badge resets.
import { browser } from '$app/environment';

let baseTitle = '';
let unread = 0;

function apply() {
  if (!browser) return;
  document.title = unread > 0 ? `(${unread}) ${baseTitle}` : baseTitle;
}

export function initTitleBadge() {
  if (!browser) return;
  if (!baseTitle) baseTitle = document.title.replace(/^\(\d+\)\s*/, '');
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      unread = 0;
      apply();
    }
  });
}

// Bump unread count, but only when the tab isn't actively visible —
// foregrounded tab means the user can already see the new idea.
export function bumpTitleBadge() {
  if (!browser) return;
  if (document.visibilityState !== 'visible') {
    unread++;
    apply();
  }
}

export function resetTitleBadge() {
  unread = 0;
  apply();
}
