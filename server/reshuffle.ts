/**
 * Reshuffle, server side: one read-only pass over NKERP for the what-if plan in src/services/reshuffle.ts.
 * Reads NKERP's Approved list (Tour Admin, state 2) for an arrival window, the chat box of every approved Tour ID
 * with Faiz pax in it, and the Najaf/Karbala Accommodation Status dashboard from the window start through the
 * last departure. Nothing is written to NKERP. The read is kept in the app database so the Reshuffle tab opens
 * on it at once, and anyone can recalculate the plan from it with other settings.
 */
import type { NkRecord } from './nkerp-sync/types.js';
import { read, transaction, write } from './accommodation-store.js';
import { type ApprovalApi, chatMessages, readApproved, readDashboard } from './nkerp-approvals.js';
import { addDays, latestPlanSet, localDay, todayBaghdad } from '../src/services/approvalPlanner.js';
import { normalizeReshuffleSettings, type ReshuffleSettings, type ReshuffleSnapshot, type ReshuffleTour } from '../src/services/reshuffle.js';

const str = (v: unknown) => String(v ?? '').trim();
const int = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

export const EMPTY_RESHUFFLE: ReshuffleSnapshot = { collectedAt: null, window: null, tours: [], dashboard: [], errors: [] };
export const reshuffleSnapshot = () => read<ReshuffleSnapshot>('reshuffle-snapshot', EMPTY_RESHUFFLE);
export const reshuffleSettings = (now = Date.now()): ReshuffleSettings =>
  normalizeReshuffleSettings(read('reshuffle-settings', null), todayBaghdad(now));
export function saveReshuffleSettings(input: unknown, now = Date.now()) {
  const next = normalizeReshuffleSettings(input, todayBaghdad(now));
  write('reshuffle-settings', next);
  return next;
}

export class ReshuffleError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

export function mapApproved(row: NkRecord, messages: ReshuffleTour['messages']): ReshuffleTour {
  return {
    id: int(row.Id), ref: str(row.ReferenceNo), office: str(row.OfficeName), toName: str(row.TOName), partnerOffice: str(row.PartnerOfficeName),
    arrivalAt: str(row.StartDate), departureAt: str(row.EndDate),
    paxTotal: int(row.PaxCount), paxFaiz: int(row.PaxRequiredAcc), paxHotel: int(row.PaxNotRequiredAcc),
    approved: latestPlanSet(row.TourSubvenuePlan || []), messages,
  };
}

/** Read NKERP for the approved Tour IDs arriving `from`–`to` (Baghdad dates) and keep the read. */
export async function collectReshuffle(client: ApprovalApi, input: { from?: unknown; to?: unknown }, now = Date.now()): Promise<ReshuffleSnapshot> {
  const window = normalizeReshuffleSettings({ ...reshuffleSettings(now), from: input.from, to: input.to }, todayBaghdad(now));
  const { from, to } = window;
  const errors: string[] = [];
  // NKERP filters on its own instants; read a day either side and keep the Baghdad arrival dates asked for.
  const rows = (await readApproved(client, addDays(from, -1), addDays(to, 1)))
    .filter(r => int(r.CurrentStatusId ?? 2) === 2)
    .filter(r => { const a = localDay(str(r.StartDate)); return a >= from && a <= to; });
  const messages = new Map<number, ReshuffleTour['messages']>();
  // Chat requests decide the city stays of Faiz groups; hotel-only groups keep what is approved.
  await pool(rows.filter(r => int(r.PaxRequiredAcc) > 0), 5, async row => {
    try {
      const r = await client.read(`api/masters/retrieveChat/${int(row.TOId)}/${int(row.Id)}/74`);
      messages.set(int(row.Id), chatMessages(r, int(row.TOId)));
    } catch (err) {
      errors.push(`${str(row.ReferenceNo)}: chat could not be read (${err instanceof Error ? err.message : 'error'}); planned without its chat requests.`);
    }
  });
  const tours = rows.map(r => mapApproved(r, messages.get(int(r.Id)) ?? []))
    .sort((a, b) => a.arrivalAt.localeCompare(b.arrivalAt) || a.ref.localeCompare(b.ref));
  const lastDay = tours.reduce((m, t) => (localDay(t.departureAt) > m ? localDay(t.departureAt) : m), to);
  const dashEnd = lastDay < addDays(from, 150) ? lastDay : addDays(from, 150);
  const dashboard = await readDashboard(client, from, dashEnd);
  const snap: ReshuffleSnapshot = { collectedAt: new Date(now).toISOString(), window: { from, to }, tours, dashboard, errors };
  transaction(() => {
    write('reshuffle-snapshot', snap);
    write('reshuffle-settings', { ...reshuffleSettings(now), from, to });
  });
  return snap;
}

/** One NKERP read at a time: a second Refresh while one runs waits for it instead of reading twice. */
let running: Promise<ReshuffleSnapshot> | null = null;
export function refreshReshuffle(client: () => ApprovalApi, input: { from?: unknown; to?: unknown }) {
  if (!running) running = collectReshuffle(client(), input).finally(() => { running = null; });
  return running;
}
export const reshuffleRunning = () => running !== null;
