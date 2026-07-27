import { writable } from 'svelte/store';

// Shared state for the currently-active tab on the /index/<u> page.
// NavBar reads this to decide whether to include the current index in
// its ticker pill strip (only on the Overview tab is it excluded).
export const currentIndexTab = writable<string>('overview');
