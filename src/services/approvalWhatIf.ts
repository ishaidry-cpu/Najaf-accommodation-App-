/**
 * What-If approval plans: try arrangements for Tour IDs awaiting approval, several at once, before any is approved.
 * It works on the last NKERP read and the planner's records with the plan laid over them; nothing here writes to
 * NKERP or changes a Tour ID's saved dates. City stays follow the approval rules (approvalPlanner.ts), and days are
 * counted as on the Approvals screen: Faiz pax only, a transfer day in both cities.
 */
import {
  accommodationOf, addLoad, type ApprovalPlan, type ApprovalRecord, type ApprovalSettings, type ApprovalSnapshot, type ApprovalTour, CITIES, type City,
  type DayImpact, dayRange, emptyLoad, firstCity, type Load, overlayRecords, type PaxSplit, planApprovals, type Segment, splitInOrder, todayBaghdad,
  type TourPlan, tripEnd, tripStart,
} from './approvalPlanner';
import { MipModel, type MipSolver } from './reshuffle';

/** One Tour ID in a plan: its proposed stays and accommodation. `modifiedOn` is NKERP's version it was planned on. */
export interface WhatIfItem { id: number; ref: string; modifiedOn: string; segments: Segment[]; paxFaiz: number; paxHotel: number }
/** A plan kept in the app under its name. */
export interface WhatIfPlan { name: string; at: string; by?: string; items: WhatIfItem[] }

/** Faiz pax in one city on one day. `now` and `after` are null when NKERP's dashboard was not read for that day: never taken as empty. */
export interface WhatIfDay {
  date: string; city: City; limit: number; now: number | null;
  /** The plan's own pax. */
  plan: number;
  after: number | null;
  /** New Tour IDs awaiting approval that are not in the plan: they will want places too. */
  waiting: number;
}
export type ArrangementKey = 'asked' | 'fit' | 'swap';
/** `timedOut`: the solver stopped at its time limit, so a better order may exist. */
export interface Arrangement { key: ArrangementKey; items: WhatIfItem[]; timedOut?: boolean }
export interface WhatIfResult {
  /** The planner's own proposal for every Tour ID, with the plan's Faiz / hotel pax. */
  proposal: ApprovalPlan;
  /** The plan's Tour IDs that still await approval. */
  items: WhatIfItem[];
  /** Approved, or out of NKERP's queues, since they were added. */
  gone: WhatIfItem[];
  days: WhatIfDay[];
  /** Each item as the Approvals screen plans and approves it. `over` and `fits` are this plan's own. */
  plans: TourPlan[];
}

export const sameStays = (a: Segment[], b: Segment[]) =>
  a.length === b.length && a.every((s, i) => s.city === b[i].city && s.start === b[i].start && s.end === b[i].end);
export const sameItems = (a: WhatIfItem[], b: WhatIfItem[]) => a.length === b.length &&
  a.every(x => { const y = b.find(i => i.id === x.id); return Boolean(y) && y!.paxFaiz === x.paxFaiz && sameStays(x.segments, y!.segments); });
export const isOver = (d: WhatIfDay) => d.plan > 0 && d.after !== null && d.after > d.limit;
export const itemOf = ({ tour: t, segments }: TourPlan): WhatIfItem =>
  ({ id: t.id, ref: t.ref, modifiedOn: t.modifiedOn, segments, paxFaiz: t.paxFaiz, paxHotel: t.paxHotel });
/** The Tour Operator's request (or the dates saved on the screen) is not followed. */
export const requestChanged = (p: TourPlan | undefined, item: WhatIfItem) =>
  Boolean(p && !p.flexible && p.segments.length && !sameStays(p.segments, item.segments));

const byId = (plan: ApprovalPlan) => new Map(plan.plans.map(p => [p.tour.id, p]));

/** The items still awaiting approval. One without dates gets the proposal's; pax that no longer add up to NKERP's total are read again. */
export function liveItems(proposal: ApprovalPlan, items: WhatIfItem[]): WhatIfItem[] {
  const plans = byId(proposal);
  return items.flatMap(i => {
    const p = plans.get(i.id);
    if (!p || p.recommendation === 'done') return [];
    const pax = i.paxFaiz + i.paxHotel === p.tour.paxTotal ? {} : { paxFaiz: p.tour.paxFaiz, paxHotel: p.tour.paxHotel };
    return [{ ...i, ...pax, segments: i.segments.length ? i.segments : p.segments }];
  });
}

/** Approved load without what these Tour IDs held before, and with approvals sent from here that the last read does not show yet. */
function approvedWithout(snapshot: ApprovalSnapshot, proposal: ApprovalPlan, ids: Set<number>): Load {
  const sent = proposal.plans.filter(p => p.recommendation === 'done' && !ids.has(p.tour.id));
  const out = new Set([...ids, ...sent.map(p => p.tour.id)]);
  const load = emptyLoad();
  for (const c of snapshot.dashboard) load[c.city][c.date] = Math.max(0, c.approved - c.occupants.reduce((n, o) => n + (out.has(o.id) ? o.faiz : 0), 0));
  for (const p of sent) addLoad(load, p.segments, p.tour.paxFaiz);
  return load;
}

/** Each day of the plan's trips, from today on, in both cities. */
export function whatIfDays(snapshot: ApprovalSnapshot, proposal: ApprovalPlan, items: WhatIfItem[]): WhatIfDay[] {
  const ids = new Set(items.map(i => i.id));
  const trips = proposal.plans.filter(p => ids.has(p.tour.id)).map(p => p.tour);
  if (!trips.length) return [];
  const now = approvedWithout(snapshot, proposal, new Set());
  const base = approvedWithout(snapshot, proposal, ids);
  const plan = emptyLoad(), waiting = emptyLoad();
  for (const i of items) addLoad(plan, i.segments, i.paxFaiz);
  for (const p of proposal.plans) if (!ids.has(p.tour.id) && p.recommendation !== 'done' && !p.tour.reapproval) addLoad(waiting, p.segments, p.tour.paxFaiz);
  const read = new Set(snapshot.dashboard.map(c => c.city + c.date));
  const start = trips.map(tripStart).sort()[0], end = trips.map(tripEnd).sort().at(-1)!;
  return dayRange(start > proposal.today ? start : proposal.today, end).flatMap(date => CITIES.map(city => {
    const at = (l: Load) => l[city][date] ?? 0;
    const known = read.has(city + date);
    return { date, city, limit: proposal.settings.limits[city], now: known ? at(now) : null, plan: at(plan), after: known ? at(base) + at(plan) : null, waiting: at(waiting) };
  }));
}

/**
 * Swap the city order of whole Tour IDs (balanced split) where that helps, solved exactly like the Reshuffle plan: the
 * fewest pax-days over the limits, then the fewest requests not followed, then the lowest busiest day.
 */
function bestOrders(start: WhatIfItem[], plans: Map<number, TourPlan>, base: Load, limits: Record<City, number>, movable: (p: TourPlan) => boolean,
  solver: MipSolver): { items: WhatIfItem[]; timedOut?: boolean } {
  const load = emptyLoad();
  for (const city of CITIES) Object.assign(load[city], base[city]);
  for (const i of start) addLoad(load, i.segments, i.paxFaiz);
  const swaps = start.flatMap((item, index) => {
    const p = plans.get(item.id)!;
    const segments = splitInOrder(tripStart(p.tour), tripEnd(p.tour), firstCity(item.segments) === 'KARBALA' ? 'NAJAF' : 'KARBALA');
    if (!item.paxFaiz || !segments.length || !movable(p)) return [];
    const move = emptyLoad();
    addLoad(move, item.segments, -item.paxFaiz);
    addLoad(move, segments, item.paxFaiz);
    return [{ index, segments, asked: !p.flexible, cells: CITIES.flatMap(city => Object.entries(move[city]).map(([date, pax]) => ({ city, date, pax }))) }];
  });
  if (!swaps.length) return { items: start };
  const model = new MipModel();
  const busiest: Record<string, number> = {};
  for (const { city, date } of swaps.flatMap(s => s.cells)) {
    const day = `${city}|${date}`;
    if (model.has(`cap|${day}`)) continue;
    const now = load[city][date] ?? 0;
    model.row(`cap|${day}`, '<=', limits[city] - now);
    model.row(`busy|${day}`, '<=', -now);
    model.column(`v${Object.keys(busiest).length}`, false, { [`cap|${day}`]: -1 }, { over: 1 });
    busiest[`busy|${day}`] = -limits[city];
  }
  model.column('z', false, busiest, { busiest: 1 });
  swaps.forEach((s, i) => model.column(`x${i}`, true,
    Object.fromEntries(s.cells.flatMap(c => [[`cap|${c.city}|${c.date}`, c.pax], [`busy|${c.city}|${c.date}`, c.pax]])),
    // The small cost keeps a group where it is when swapping it changes nothing.
    { asked: s.asked ? 1 : 0, busiest: 1e-4 }));
  const { values, timedOut } = model.solveLex(solver, [['over', 'min'], ['asked', 'min'], ['busiest', 'min']], () => true, 10_000);
  if (!values) throw new Error('The other arrangements could not be worked out.');
  const swapped = new Map(swaps.filter((_, i) => values[`x${i}`] > 0.5).map(s => [s.index, s.segments]));
  return { timedOut, items: start.map((item, i) => ({ ...item, segments: swapped.get(i) ?? item.segments })) };
}

/** Different ways to place the same Tour IDs, those that differ: as requested, best fit with every request kept, best fit with requested orders swapped too. */
export function whatIfArrangements(snapshot: ApprovalSnapshot, proposal: ApprovalPlan, items: WhatIfItem[], solver: MipSolver): Arrangement[] {
  const plans = byId(proposal);
  const base = approvedWithout(snapshot, proposal, new Set(items.map(i => i.id)));
  const limits = proposal.settings.limits;
  const asked = items.map(i => ({ ...i, modifiedOn: plans.get(i.id)!.tour.modifiedOn, segments: plans.get(i.id)!.segments }));
  const fit = bestOrders(asked, plans, base, limits, p => p.flexible, solver);
  const swap = bestOrders(fit.items, plans, base, limits, p => p.flexible ||
    (p.segments.length === 2 && ['chat-dates', 'chat-order', 'previous'].includes(p.source)), solver);
  const all: Arrangement[] = [{ key: 'asked', items: asked }, { key: 'fit', ...fit }, { key: 'swap', ...swap }];
  return all.filter((a, i) => a.timedOut || !all.slice(0, i).some(b => sameItems(a.items, b.items)));
}

/** Work a plan out: its Tour IDs as they would be approved, and each day's capacity. */
export function evaluateWhatIf(snapshot: ApprovalSnapshot, records: Record<string, ApprovalRecord>, settings: ApprovalSettings, input: WhatIfItem[],
  today = todayBaghdad()): WhatIfResult {
  const pax = Object.fromEntries(input.map(i => [i.id, { faiz: i.paxFaiz, hotel: i.paxHotel }]));
  const proposal = planApprovals(snapshot, overlayRecords(records, snapshot.tours, {}, pax), settings, today);
  const proposed = byId(proposal);
  const items = liveItems(proposal, input);
  const days = whatIfDays(snapshot, proposal, items);
  // Dates that are still the chat's own are left as such, so what the AI had to interpret still asks to be confirmed.
  const stays = Object.fromEntries(items.filter(i => proposed.get(i.id)!.flexible || !sameStays(proposed.get(i.id)!.segments, i.segments)).map(i => [i.id, i.segments]));
  const planned = byId(planApprovals(snapshot, overlayRecords(records, snapshot.tours, stays, pax), settings, today));
  const plans = items.map(i => {
    const p = planned.get(i.id)!;
    const own = emptyLoad();
    addLoad(own, i.segments, i.paxFaiz);
    const over: DayImpact[] = days.filter(d => isOver(d) && own[d.city][d.date])
      .map(d => ({ city: d.city, date: d.date, present: d.now!, before: d.after! - i.paxFaiz, after: d.after!, limit: d.limit }));
    return { ...p, over, fits: !over.length };
  });
  return { proposal, items, gone: input.filter(i => !items.some(x => x.id === i.id)), days, plans };
}

/** What must be saved with a Tour ID before its What-If arrangement is approved: only what differs from the saved record. */
export function whatIfChanges(p: TourPlan, tour: ApprovalTour, record?: ApprovalRecord): { segments?: Segment[]; pax?: PaxSplit } {
  const saved = record?.edits?.modifiedOn === tour.modifiedOn ? record.edits.segments : [];
  const { paxFaiz, paxHotel } = p.tour;
  return {
    ...(p.source === 'edited' && !sameStays(saved, p.segments) ? { segments: p.segments } : {}),
    ...((accommodationOf(tour, record) ?? tour).paxFaiz !== paxFaiz ? { pax: { faiz: paxFaiz, hotel: paxHotel } } : {}),
  };
}

/** A plan's items as the browser sent them, checked before they are kept. */
export function normalizeWhatIfItems(input: unknown): WhatIfItem[] {
  const day = (v: unknown) => (/^\d{4}-\d\d-\d\d$/.test(String(v)) ? String(v) : '');
  const count = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 5000 ? v as number : 0);
  const seen = new Set<number>();
  return (Array.isArray(input) ? input : []).slice(0, 500).flatMap((x: Partial<WhatIfItem> | null) => {
    const id = Number(x?.id);
    if (!x || !Number.isInteger(id) || id <= 0 || seen.has(id)) return [];
    seen.add(id);
    const segments = (Array.isArray(x.segments) ? x.segments : []).slice(0, 10).filter(s => CITIES.includes(s?.city))
      .map(s => ({ city: s.city, start: day(s.start), end: day(s.end) }));
    return [{ id, ref: String(x.ref ?? '').slice(0, 60), modifiedOn: String(x.modifiedOn ?? '').slice(0, 40), segments, paxFaiz: count(x.paxFaiz), paxHotel: count(x.paxHotel) }];
  });
}
