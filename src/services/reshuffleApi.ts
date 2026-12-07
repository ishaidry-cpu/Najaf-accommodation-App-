import type { ReshuffleSettings, ReshuffleSnapshot } from './reshuffle';

export interface ReshuffleState { snapshot: ReshuffleSnapshot; settings: ReshuffleSettings; running: boolean }

async function call<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch('/api/reshuffle' + path, body === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok) throw new Error(data?.error || `The reshuffle request failed (${response.status}).`);
  return data as T;
}

export const loadReshuffle = () => call<ReshuffleState>('');
/** Read NKERP live (Approved list, chats, dashboard) for the settings' arrival window. Read only. */
export const refreshReshuffle = (settings: ReshuffleSettings) => call<ReshuffleState>('/refresh', { settings });
export const saveReshuffleSettings = (settings: ReshuffleSettings) => call<ReshuffleState>('/settings', { settings });
