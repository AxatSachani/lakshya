// User notification preferences. Persisted to localStorage so they survive
// refresh and tab navigation.
import { writable } from 'svelte/store';
import { browser } from '$app/environment';

export type Priority = 'critical' | 'high' | 'medium' | 'low' | 'info';

export type SoundName = 'chime' | 'beep' | 'ding' | 'alert' | 'soft' | 'pop' | 'synth';

export interface NotificationPrefs {
  sound: boolean;
  desktop: boolean;
  // Volume 0..1, applied to base Web Audio gain
  volume: number;
  // Do-not-disturb — when true, no sound/desktop/toast; history still records.
  dnd: boolean;
  // Snooze until this timestamp (0 = not snoozed). Auto-expires.
  snoozeUntil: number;
  // Per-type overrides — if user wants ideas silent but trail-breaks loud, for example.
  typeMute: {
    idea: boolean;
    idea_timestop: boolean;
    idea_trail_break: boolean;
    idea_partial_book: boolean;
    idea_thesis_invalidated: boolean;
    idea_oi_flip: boolean;
  };
  // Sound selection per priority level. 'synth' falls back to Web Audio synthesis.
  soundChoice: {
    critical: SoundName;
    high: SoundName;
    medium: SoundName;
    low: SoundName;
  };
  // How many times to play the sound per notification (1..3). Repeats fire
  // sequentially with a small gap so a distracted user hears at least one.
  soundRepeats: number;
  // Auto-hide toasts when the history panel is open (prevents duplicate visual)
  hideToastsWhenPanelOpen: boolean;
}

const KEY = 'notifications.prefs';
const DEFAULT: NotificationPrefs = {
  sound: true,
  desktop: true,
  volume: 0.85,
  dnd: false,
  snoozeUntil: 0,
  typeMute: {
    idea: false,
    idea_timestop: false,
    idea_trail_break: false,
    idea_partial_book: false,
    idea_thesis_invalidated: false,
    idea_oi_flip: false,
  },
  soundChoice: {
    critical: 'alert',
    high: 'chime',
    medium: 'ding',
    low: 'pop',
  },
  soundRepeats: 2,
  hideToastsWhenPanelOpen: true,
};

function load(): NotificationPrefs {
  if (!browser) return DEFAULT;
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return DEFAULT;
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT,
      ...parsed,
      typeMute: { ...DEFAULT.typeMute, ...(parsed.typeMute || {}) },
      soundChoice: { ...DEFAULT.soundChoice, ...(parsed.soundChoice || {}) },
    };
  } catch { return DEFAULT; }
}

function save(p: NotificationPrefs) {
  if (!browser) return;
  try { window.localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* ignore */ }
}

const _store = writable<NotificationPrefs>(load());

export const notificationPrefs = {
  subscribe: _store.subscribe,
  set(p: NotificationPrefs) { save(p); _store.set(p); },
  update(fn: (p: NotificationPrefs) => NotificationPrefs) {
    _store.update((cur) => {
      const next = fn(cur);
      save(next);
      return next;
    });
  }
};

/** Should we silence this notification right now? Checks DND + snooze + type mute. */
export function shouldSilence(p: NotificationPrefs, type: keyof NotificationPrefs['typeMute']): boolean {
  if (p.dnd) return true;
  if (p.snoozeUntil > Date.now()) return true;
  if (p.typeMute[type]) return true;
  return false;
}
