// Server-backed notification history. Postgres via /api/archive/notifications.
//
// - Fetches on mount + polls every 30s for new (with sinceId incremental).
// - All mutations (read / dismiss / action / clear) go through server first;
//   local store is updated from server response on success.
// - localStorage caches the last-known list so a fresh page load is instant
//   even before the first fetch completes.

import { writable, derived, get } from 'svelte/store';
import { browser } from '$app/environment';
import type { Priority } from './prefs';
import {
  notificationsApi,
  type NotificationRow,
  type NotificationCreate,
} from '$lib/api/notifications';

export type NotificationKind = NotificationRow['kind'];

// Public entry type is the server row (canonical). Legacy alias for existing UI code.
export type NotificationEntry = NotificationRow;

const CACHE_KEY = 'notifications.history.cache';
const CACHE_MAX = 200;

function loadCache(): NotificationRow[] {
  if (!browser) return [];
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as NotificationRow[]) : [];
  } catch { return []; }
}
function saveCache(arr: NotificationRow[]) {
  if (!browser) return;
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(arr.slice(0, CACHE_MAX))); } catch { /* quota */ }
}

const _store = writable<NotificationRow[]>(loadCache());
export const notificationHistory = { subscribe: _store.subscribe };

let started = false;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let lastSeenId = 0;
let showDismissed = false;

// ── fetching ─────────────────────────────────────────────────────────

async function fetchFull() {
  try {
    const r = await notificationsApi.list({ sinceDays: 60, limit: 200, showDismissed });
    _store.set(r.notifications);
    saveCache(r.notifications);
    if (r.notifications.length > 0) {
      lastSeenId = Math.max(lastSeenId, ...r.notifications.map((n) => n.id));
    }
  } catch { /* swallow — cached data stays visible */ }
}

async function fetchIncremental() {
  if (!lastSeenId) { await fetchFull(); return; }
  try {
    const r = await notificationsApi.list({ sinceId: lastSeenId, sinceDays: 60, limit: 100, showDismissed });
    if (r.notifications.length === 0) return;
    lastSeenId = Math.max(lastSeenId, ...r.notifications.map((n) => n.id));
    _store.update((arr) => {
      // Merge, dedup by id, keep server rows on conflict
      const byId = new Map<number, NotificationRow>();
      for (const n of arr) byId.set(n.id, n);
      for (const n of r.notifications) byId.set(n.id, n);
      const merged = Array.from(byId.values()).sort((a, b) => b.id - a.id);
      saveCache(merged);
      return merged;
    });
  } catch { /* ignore */ }
}

/** Start background polling. Called once from layout on mount. */
export function startHistoryPolling(intervalMs = 30_000) {
  if (started || !browser) return;
  started = true;
  fetchFull();
  pollTimer = setInterval(fetchIncremental, intervalMs);
}
export function stopHistoryPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
  started = false;
}

/** Manually trigger a fresh fetch (from panel open, filter change, etc). */
export function refreshHistory() { return fetchFull(); }

/** Toggle the show-dismissed mode. Refetches. */
export function setShowDismissed(v: boolean) {
  if (showDismissed === v) return;
  showDismissed = v;
  fetchFull();
}
export function isShowDismissed() { return showDismissed; }

// ── mutations (server-first) ─────────────────────────────────────────

export async function addNotification(payload: NotificationCreate): Promise<NotificationRow | null> {
  try {
    const r = await notificationsApi.create(payload);
    _store.update((arr) => {
      const others = arr.filter((n) => n.id !== r.notification.id);
      const next = [r.notification, ...others];
      saveCache(next);
      return next;
    });
    lastSeenId = Math.max(lastSeenId, r.notification.id);
    return r.notification;
  } catch { return null; }
}

export async function markRead(id: number) {
  const optimistic = (arr: NotificationRow[]) =>
    arr.map((n) => (n.id === id ? { ...n, read: true, read_at: n.read_at || new Date().toISOString() } : n));
  _store.update(optimistic);
  try {
    const r = await notificationsApi.read(id);
    _store.update((arr) => arr.map((n) => (n.id === id ? r.notification : n)));
  } catch { /* keep optimistic */ }
}

export async function markAllRead() {
  _store.update((arr) => arr.map((n) => ({ ...n, read: true, read_at: n.read_at || new Date().toISOString() })));
  try { await notificationsApi.markAllRead(); } catch { /* ignore */ }
}

export async function dismissNotification(id: number) {
  // Soft dismiss: keep in DB, hide from UI unless showDismissed=true
  _store.update((arr) => arr.map((n) => (n.id === id ? { ...n, dismissed: true, dismissed_at: new Date().toISOString() } : n)));
  try { await notificationsApi.dismiss(id); } catch { /* ignore */ }
}

export async function undismissNotification(id: number) {
  _store.update((arr) => arr.map((n) => (n.id === id ? { ...n, dismissed: false, dismissed_at: null } : n)));
  try { await notificationsApi.undismiss(id); } catch { /* ignore */ }
}

export async function clickNotification(id: number) {
  _store.update((arr) => arr.map((n) => (n.id === id ? { ...n, clicked_at: n.clicked_at || new Date().toISOString(), read: true, read_at: n.read_at || new Date().toISOString() } : n)));
  try { await notificationsApi.click(id); } catch { /* ignore */ }
}

export async function fireAction(id: number, status: string, reason: string) {
  _store.update((arr) => arr.map((n) => (n.id === id ? { ...n, action_taken: status, action_reason: reason, action_at: new Date().toISOString(), read: true } : n)));
  try { await notificationsApi.action(id, status, reason); } catch { /* ignore */ }
}

// ── derived selectors ────────────────────────────────────────────────

export const unreadCount = derived(notificationHistory, ($h) =>
  $h.filter((n) => !n.read && !n.dismissed).length
);

export const kindCounts = derived(notificationHistory, ($h) => {
  const c: Record<NotificationKind | 'all' | 'dismissed', number> = {
    all: 0, idea: 0, idea_timestop: 0, idea_trail_break: 0, idea_partial_book: 0, idea_thesis_invalidated: 0, idea_oi_flip: 0, system: 0, dismissed: 0,
  };
  for (const n of $h) {
    if (n.dismissed) c.dismissed++;
    else { c.all++; c[n.kind]++; }
  }
  return c;
});
