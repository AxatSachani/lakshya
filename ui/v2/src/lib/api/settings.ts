// Server-side settings client — /api/settings (SQLite-backed key/value).
// Global across devices. Load once on Settings page mount, save individual
// keys as user edits.

import { api } from './client';

export type SettingsMap = Record<string, unknown>;

export interface SettingsResp {
  settings: SettingsMap;
  telegram_configured: boolean;
}

export const settingsApi = {
  get: () => api.get<SettingsResp>('/api/settings'),
  set: (patch: SettingsMap) => api.post<{ ok: boolean; updated: SettingsMap }>('/api/settings', patch),
};
