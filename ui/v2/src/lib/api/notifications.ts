// Client for the Postgres-backed notifications endpoints on
// /api/archive/notifications.

import { api } from './client';

export interface NotificationRow {
  id: number;
  created_at: string;
  kind: 'idea' | 'idea_timestop' | 'idea_trail_break' | 'idea_partial_book' | 'idea_thesis_invalidated' | 'idea_oi_flip' | 'system';
  priority: 'critical' | 'high' | 'medium' | 'low' | 'info';
  title: string;
  body: string | null;
  href: string | null;
  idea_id: number | null;
  symbol: string | null;
  strike: number | null;
  trade_type: string | null;
  leg_symbol: string | null;
  actions_json: Array<{ label: string; status: string; reason: string }> | null;
  context_json: unknown | null;
  toast_shown: boolean;
  sound_played: boolean;
  desktop_shown: boolean;
  read: boolean;
  read_at: string | null;
  clicked_at: string | null;
  action_taken: string | null;
  action_reason: string | null;
  action_at: string | null;
  dismissed: boolean;
  dismissed_at: string | null;
}

export interface NotificationsResp { notifications: NotificationRow[] }
export interface NotificationResp { notification: NotificationRow }
export interface NotificationStats {
  total: number;
  unread: number;
  dismissed: number;
  clicked: number;
  acted: number;
  by_kind: Array<{ kind: string; c: number }> | null;
  by_priority: Array<{ priority: string; c: number }> | null;
}

export interface ListFilters {
  limit?: number;
  sinceId?: number;
  sinceDays?: number;
  kind?: string;
  priority?: string;
  symbol?: string;
  unread?: boolean;
  showDismissed?: boolean;
  search?: string;
}

function qs(f: ListFilters): string {
  const p = new URLSearchParams();
  if (f.limit) p.set('limit', String(f.limit));
  if (f.sinceId != null) p.set('sinceId', String(f.sinceId));
  if (f.sinceDays) p.set('sinceDays', String(f.sinceDays));
  if (f.kind) p.set('kind', f.kind);
  if (f.priority) p.set('priority', f.priority);
  if (f.symbol) p.set('symbol', f.symbol);
  if (f.unread) p.set('unread', '1');
  if (f.showDismissed) p.set('showDismissed', '1');
  if (f.search) p.set('search', f.search);
  const s = p.toString();
  return s ? `?${s}` : '';
}

export interface NotificationCreate {
  kind: NotificationRow['kind'];
  priority: NotificationRow['priority'];
  title: string;
  body?: string;
  href?: string;
  idea_id?: number;
  symbol?: string;
  strike?: number;
  trade_type?: string;
  leg_symbol?: string;
  actions?: Array<{ label: string; status: string; reason: string }>;
  context?: unknown;
  toast_shown?: boolean;
  sound_played?: boolean;
  desktop_shown?: boolean;
}

export const notificationsApi = {
  list: (f: ListFilters = {}) =>
    api.get<NotificationsResp>(`/api/archive/notifications${qs(f)}`),
  create: (n: NotificationCreate) =>
    api.post<NotificationResp>('/api/archive/notifications', n),
  read: (id: number) =>
    api.post<NotificationResp>(`/api/archive/notifications/${id}/read`, {}),
  click: (id: number) =>
    api.post<NotificationResp>(`/api/archive/notifications/${id}/click`, {}),
  action: (id: number, status: string, reason: string) =>
    api.post<NotificationResp>(`/api/archive/notifications/${id}/action`, { status, reason }),
  dismiss: (id: number) =>
    api.post<NotificationResp>(`/api/archive/notifications/${id}/dismiss`, {}),
  undismiss: (id: number) =>
    api.post<NotificationResp>(`/api/archive/notifications/${id}/undismiss`, {}),
  markAllRead: () =>
    api.post<{ updated: number }>('/api/archive/notifications/mark-all-read', {}),
  stats: (sinceDays = 30) =>
    api.get<NotificationStats>(`/api/archive/notifications/stats?sinceDays=${sinceDays}`),
};
