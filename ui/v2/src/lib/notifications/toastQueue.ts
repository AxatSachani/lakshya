// In-tab toast queue. Multiple new ideas in rapid succession stack — each
// gets its own 8s lifetime — but the queue caps at 4 so a long stretch of
// ideas doesn't bury everything else on screen.
import { writable } from 'svelte/store';

export type ToastKind = 'idea' | 'idea_timestop' | 'idea_trail_break' | 'idea_partial_book' | 'idea_thesis_invalidated' | 'idea_oi_flip';
// V3: actionable toasts can carry an idea id + suggested action so the
// ToastHost can render "Mark exited" / "Mark booked" inline buttons.
export interface ToastAction {
  label: string;
  status: 'followed' | 'hit_t1' | 'hit_t2' | 'hit_stop' | 'dismissed';
  reason: 'trail_break' | 'time_stop' | 'partial_book' | 'manual';
}
export interface ToastItem {
  id: number;
  kind: ToastKind;
  title: string;
  body: string;
  href?: string;
  ce?: boolean;
  ttlMs: number;
  createdAt: number;
  ideaId?: number;
  actions?: ToastAction[];
}

let _nextId = 1;
const MAX = 4;
const _store = writable<ToastItem[]>([]);

export const toasts = { subscribe: _store.subscribe };

export function pushToast(t: Omit<ToastItem, 'id' | 'createdAt'>): number {
  const id = _nextId++;
  const item: ToastItem = { ...t, id, createdAt: Date.now() };
  _store.update((arr) => {
    const next = [...arr, item];
    return next.length > MAX ? next.slice(-MAX) : next;
  });
  if (item.ttlMs > 0) {
    setTimeout(() => dismissToast(id), item.ttlMs);
  }
  return id;
}

export function dismissToast(id: number) {
  _store.update((arr) => arr.filter((t) => t.id !== id));
}

export function clearAllToasts() {
  _store.set([]);
}
