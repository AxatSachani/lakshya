// Desktop / OS-level notifications via the Notification API. Renders a
// system tray toast that works even when the browser is minimized or the
// dashboard is on a non-focused tab. Click → focuses the original tab.
//
// Permission is requested lazily on first call rather than at page load,
// so the prompt only appears once the user has signalled intent (toggled
// the desktop notifications switch).

import { browser } from '$app/environment';

export function desktopSupported(): boolean {
  return browser && 'Notification' in window;
}

export function desktopPermission(): NotificationPermission {
  if (!desktopSupported()) return 'denied';
  return Notification.permission;
}

export async function requestDesktopPermission(): Promise<NotificationPermission> {
  if (!desktopSupported()) return 'denied';
  if (Notification.permission !== 'default') return Notification.permission;
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export interface DesktopOptions {
  title: string;
  body?: string;
  tag?: string;          // dedupe key — newer notification with same tag replaces older
  onClick?: () => void;  // called when user clicks the OS notification
  requireInteraction?: boolean; // stays visible until user dismisses (Chromium)
}

export function showDesktop(opts: DesktopOptions) {
  if (!desktopSupported() || Notification.permission !== 'granted') return;
  try {
    const n = new Notification(opts.title, {
      body: opts.body,
      tag: opts.tag,
      icon: '/v2/favicon.svg',
      silent: true,  // we play our own louder custom sound via Web Audio
      requireInteraction: !!opts.requireInteraction,
    });
    n.onclick = () => {
      try { window.focus(); } catch { /* ignore */ }
      opts.onClick?.();
      n.close();
    };
    // Auto-close after 15s unless the notification requires interaction.
    if (!opts.requireInteraction) {
      setTimeout(() => { try { n.close(); } catch { /* */ } }, 15_000);
    }
  } catch { /* ignore */ }
}
