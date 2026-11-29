/**
 * The allocation log of manual overrides: each time an Admin allots a room that breaks an allocation rule
 * (venue priority, reserved rooms, gender separation, room capacity, surname grouping …) after the warning prompt.
 * Records the room, the Tour IDs and zaereen, the rules overridden, who did it and when. Kept for 400 days.
 */
import { randomUUID } from 'node:crypto';
import { read, transaction, write } from './accommodation-store.js';

export type OverrideAction = 'allot' | 'family-allot' | 'switch' | 'swap' | 'planner';
const ACTIONS: OverrideAction[] = ['allot', 'family-allot', 'switch', 'swap', 'planner'];

export interface OverridePax { reservationId: string; name: string; its: string; tour: string; family: string; office: string }
export interface OverrideRecord {
  id: string;
  at: string;
  action: OverrideAction;
  building: string;
  roomNumber: string;
  /** The room they were in before, for switches. */
  fromRoom?: string;
  tours: string[];
  pax: OverridePax[];
  rules: { rule: string; title: string; detail: string }[];
  admin: { name: string; role: string };
}

export class OverrideError extends Error {}
const KEY = 'allocation-overrides';
const text = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
export const overrides = () => read<OverrideRecord[]>(KEY, []);

/** Adds one or more override records (one per room move) and returns them. */
export function recordOverrides(input: unknown, now = Date.now()): OverrideRecord[] {
  const list = Array.isArray((input as { records?: unknown })?.records) ? (input as { records: unknown[] }).records : [];
  if (!list.length || list.length > 20) throw new OverrideError('Send between one and twenty override records.');
  const at = new Date(now).toISOString();
  const records = list.map((raw): OverrideRecord => {
    const body = (raw ?? {}) as Record<string, unknown>;
    const action = ACTIONS.includes(body.action as OverrideAction) ? body.action as OverrideAction : 'allot';
    const building = text(body.building, 60);
    const roomNumber = text(body.roomNumber, 20);
    const pax = (Array.isArray(body.pax) ? body.pax : []).slice(0, 500).map((p) => {
      const x = (p ?? {}) as Record<string, unknown>;
      return { reservationId: text(x.reservationId, 120), name: text(x.name, 120), its: text(x.its, 30), tour: text(x.tour, 80),
        family: text(x.family, 40), office: text(x.office, 120) };
    });
    const rules = (Array.isArray(body.rules) ? body.rules : []).slice(0, 30).map((r) => {
      const x = (r ?? {}) as Record<string, unknown>;
      return { rule: text(x.rule, 40), title: text(x.title, 80), detail: text(x.detail, 600) };
    }).filter((r) => r.title || r.detail);
    const admin = (body.admin ?? {}) as Record<string, unknown>;
    const name = text(admin.name, 80);
    if (!building || !roomNumber || !pax.length || !rules.length) throw new OverrideError('An override needs the room, the zaereen and the rules overridden.');
    if (!name) throw new OverrideError('Add the Admin name for the override log.');
    return { id: randomUUID(), at, action, building, roomNumber, fromRoom: text(body.fromRoom, 80) || undefined,
      tours: [...new Set(pax.map((p) => p.tour).filter(Boolean))], pax, rules, admin: { name, role: text(admin.role, 30) || 'admin' } };
  });
  return transaction(() => {
    const cutoff = now - 400 * 86_400_000;
    write(KEY, [...records, ...overrides().filter((r) => Date.parse(r.at) > cutoff)].slice(0, 5000));
    return records;
  });
}
