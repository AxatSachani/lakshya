// Tracks whether the L0 dashboard's index card row is currently visible.
// When `false` (cards scrolled out), the navbar swaps its link row for a
// compact live ticker so the user never loses sight of the indices.
import { writable } from 'svelte/store';

export const indexCardsVisible = writable<boolean>(true);
