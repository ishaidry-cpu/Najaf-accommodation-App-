/**
 * Reshuffle: a what-if plan for Tour IDs NKERP has already approved. It takes every approved Tour ID arriving in
 * a window, sets its approved city stays aside and plans the group again against scenario limits (Najaf 290 and
 * Karbala 390 Faiz pax at a time by default), with one new option: a group from an allowed office may stay in a
 * hotel for its Karbala trip, its Najaf trip, or both.
 *
 * The plan, in this order of importance:
 *  1. move as few groups to a hotel as possible (so the largest groups go first);
 *  2. then change as few approved city stays as possible;
 *  3. then keep as many Faiz pax-nights in Faiz as possible.
 * It is solved exactly (integer programming with HiGHS), not by trial and error. Only groups of the chosen swap size
 * may change their stays; every other group keeps what is approved, so the plan moves a few large groups, not many small ones.
 *
 * City stays follow the approval engine (approvalPlanner.ts): a chat request (dates or sequence) is followed as
 * written; otherwise the balanced split (equal nights, Karbala one extra night when odd), with only the order
 * chosen. A group whose approved stays are uneven with no chat request may keep them or take the balanced split,
 * and a group approved for one city only keeps that. With "keep approved stays", each group may also keep exactly
 * what is approved now. A Tour ID always moves as a whole, and Tour IDs the Tour Operator asked in chat to link
 * get the same hotel choice (and the same order when their trips match).
 *
 * Days are counted the way NKERP's dashboard (column A) counts them: a city stay counts from its arrival to the day
 * before the transfer, and the last city also counts the departure day. Tours outside the window keep their
 * approved load, read from the dashboard. Nothing here writes to NKERP.
 */
import {
  addDays, CITIES, CITY_NAME, type ChatMessage, type City, type DayCell, daysBetween, fmtDay, localDay, readChat, type Segment,
  segmentProblems, splitInOrder,
} from './approvalPlanner';

/** One approved Tour ID as NKERP's Approved list gives it, with its chat box. */
export interface ReshuffleTour {
  id: number;
  ref: string;
  office: string;
  toName: string;
  partnerOffice: string;
  /** NKERP instants (UTC, no suffix). */
  arrivalAt: string;
  departureAt: string;
  paxTotal: number;
  paxFaiz: number;
  paxHotel: number;
  /** The approved city stays (NKERP's active city plan). */
  approved: Segment[];
  messages: ChatMessage[];
}

export interface ReshuffleSnapshot {
  collectedAt: string | null;
  /** The arrival window that was read (Baghdad dates). */
  window: { from: string; to: string } | null;
  tours: ReshuffleTour[];
  /** NKERP's Accommodation Status dashboard, both cities, from the window start through the last departure. */
  dashboard: DayCell[];
  errors: string[];
}

export interface ReshuffleSettings {
  /** Arrival window of the Tour IDs to reshuffle (Baghdad dates, inclusive). */
  from: string;
  to: string;
  limits: Record<City, number>;
  /** Offices whose groups may go to a hotel: words matched in the office, Tour Operator or partner office name. Blank: any office. */
  hotelOffices: string;
  /**
   * Size of the groups that may go to a hotel, in Faiz pax (inclusive). 0 means no bound: `hotelPaxMin` 0 takes
   * any small group, `hotelPaxMax` 0 any large one. The same number in both picks groups of exactly that size.
   */
  hotelPaxMin: number;
  hotelPaxMax: number;
  /** A group may stay in a hotel for both trips (otherwise one trip at most). */
  allowBothHotel: boolean;
  /** A group may keep exactly the city stays approved now. */
  keepApproved: boolean;
  /**
   * Size of the groups that may change their city order or dates, in Faiz pax (inclusive), as for hotel moves:
   * 0 means no bound. A group outside it keeps the stays approved now.
   */
  swapPaxMin: number;
  swapPaxMax: number;
  /**
   * Office by office: 'exit' lets the office's groups go to a hotel and swap, 'swap' keeps them in Faiz (they may only
   * swap order or dates). Keyed by the office name in lower case (`officeKey`); an office not listed follows `hotelOffices`.
   */
  officeRules: Record<string, OfficeMode>;
  /** Tour IDs sent to a hotel in the chosen cities whatever the other settings say; the plan works around them. */
  preExits: PreExit[];
}

export type OfficeMode = 'exit' | 'swap';
export interface PreExit {
  /** The Tour ID as typed: the full reference, "2026/3161" or "3161". */
  ref: string;
  cities: City[];
}

export const defaultReshuffleSettings = (today: string): ReshuffleSettings => ({
  from: today, to: addDays(today, 15), limits: { NAJAF: 290, KARBALA: 390 },
  hotelOffices: 'Karachi, UAE, Mumbai', hotelPaxMin: 0, hotelPaxMax: 0, allowBothHotel: true, keepApproved: true,
  swapPaxMin: 10, swapPaxMax: 0, officeRules: {}, preExits: [],
});

const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v);
export function normalizeReshuffleSettings(input: unknown, today: string): ReshuffleSettings {
  const d = defaultReshuffleSettings(today);
  const x = (input && typeof input === 'object' ? input : {}) as Partial<ReshuffleSettings>;
  const limit = (v: unknown, fallback: number) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n >= 0 && n <= 5000 ? n : fallback;
  };
  const from = isDay(x.from) ? x.from : d.from;
  let to = isDay(x.to) ? x.to : d.to;
  if (to < from) to = from;
  if (daysBetween(from, to) > 120) to = addDays(from, 120);
  let paxMin = limit(x.hotelPaxMin, d.hotelPaxMin);
  let paxMax = limit(x.hotelPaxMax, d.hotelPaxMax);
  if (paxMax > 0 && paxMax < paxMin) [paxMin, paxMax] = [paxMax, paxMin];
  let swapMin = limit(x.swapPaxMin, d.swapPaxMin);
  let swapMax = limit(x.swapPaxMax, d.swapPaxMax);
  if (swapMax > 0 && swapMax < swapMin) [swapMin, swapMax] = [swapMax, swapMin];
  const officeRules: Record<string, OfficeMode> = {};
  if (x.officeRules && typeof x.officeRules === 'object' && !Array.isArray(x.officeRules)) {
    for (const [k, v] of Object.entries(x.officeRules).slice(0, 300)) {
      const name = k.replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 160);
      if (name && (v === 'exit' || v === 'swap')) officeRules[name] = v;
    }
  }
  const preExits: PreExit[] = [];
  for (const e of Array.isArray(x.preExits) ? x.preExits.slice(0, 200) : []) {
    const ref = typeof e?.ref === 'string' ? e.ref.replace(/\s+/g, '').slice(0, 60) : '';
    const cities = CITIES.filter(c => Array.isArray(e?.cities) && e.cities.includes(c));
    if (!ref || !cities.length) continue;
    const at = preExits.findIndex(p => refKey(p.ref) === refKey(ref));
    if (at >= 0) preExits.splice(at, 1);
    if (preExits.length < 100) preExits.push({ ref, cities });
  }
  return {
    from, to,
    limits: { NAJAF: limit(x.limits?.NAJAF, d.limits.NAJAF), KARBALA: limit(x.limits?.KARBALA, d.limits.KARBALA) },
    hotelOffices: typeof x.hotelOffices === 'string' ? x.hotelOffices.slice(0, 300) : d.hotelOffices,
    hotelPaxMin: paxMin, hotelPaxMax: paxMax,
    allowBothHotel: typeof x.allowBothHotel === 'boolean' ? x.allowBothHotel : d.allowBothHotel,
    keepApproved: typeof x.keepApproved === 'boolean' ? x.keepApproved : d.keepApproved,
    swapPaxMin: swapMin, swapPaxMax: swapMax,
    officeRules, preExits,
  };
}

// ------------------------------------------------------------------------------------------------ helpers

export const tripStart = (t: Pick<ReshuffleTour, 'arrivalAt'>) => localDay(t.arrivalAt);
export const tripEnd = (t: Pick<ReshuffleTour, 'departureAt'>) => localDay(t.departureAt);
/** The name the report shows: the office, else the Tour Operator, else the partner office. */
export const officeName = (t: Pick<ReshuffleTour, 'office' | 'toName' | 'partnerOffice'>) =>
  (t.office || t.toName || t.partnerOffice).replace(/\s+/g, ' ').trim();
export const tourLabel = (ref: string) => ref.replace(/^NKERP\/TOUR\//, '');
const sameSegments = (a: Segment[], b: Segment[]) =>
  a.length === b.length && a.every((s, i) => s.city === b[i].city && s.start === b[i].start && s.end === b[i].end);
const key = (city: City, date: string) => `${city}|${date}`;

/** The words that pick the offices allowed to go to a hotel ("Karachi, UAE, Mumbai"). */
export const officeWords = (text: string) => text.split(/[,;\n]+/).map(w => w.trim().toLowerCase()).filter(Boolean);
export function officeAllowed(t: Pick<ReshuffleTour, 'office' | 'toName' | 'partnerOffice'>, words: string[]) {
  if (!words.length) return true;
  const name = `${t.office} ${t.toName} ${t.partnerOffice}`.toLowerCase();
  return words.some(w => name.includes(w));
}

/** City-days a set of stays fills on NKERP's dashboard: arrival to the day before transfer; the last city also its departure day. */
export function presence(segments: Segment[]): { city: City; date: string }[] {
  const out: { city: City; date: string }[] = [];
  segments.forEach((s, i) => {
    const last = i === segments.length - 1 ? s.end : addDays(s.end, -1);
    for (let d = s.start; d <= last; d = addDays(d, 1)) out.push({ city: s.city, date: d });
  });
  return out;
}

/** One stay per city, in order, without the duplicate rows NKERP sometimes keeps active. */
function cleanSegments(segments: Segment[]) {
  const out: Segment[] = [];
  for (const s of segments) if (!out.some(o => o.city === s.city && o.start === s.start && o.end === s.end)) out.push(s);
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

/** The key of an office in `officeRules`. */
export const officeKey = (t: Pick<ReshuffleTour, 'office' | 'toName' | 'partnerOffice'>) => officeName(t).toLowerCase();
/** Exit and swap, or swap only: the office's own choice, else the hotel-office words. */
export function officeMode(t: Pick<ReshuffleTour, 'office' | 'toName' | 'partnerOffice'>, s: Pick<ReshuffleSettings, 'hotelOffices' | 'officeRules'>,
  words = officeWords(s.hotelOffices)): OfficeMode {
  return s.officeRules?.[officeKey(t)] ?? (officeAllowed(t, words) ? 'exit' : 'swap');
}
/** The group may go to a hotel under these settings: its office exits and its size is in range (a pre-exit aside). */
export function exitAllowed(t: Pick<ReshuffleTour, 'office' | 'toName' | 'partnerOffice' | 'paxFaiz'>, s: ReshuffleSettings, words = officeWords(s.hotelOffices)) {
  return officeMode(t, s, words) === 'exit' && sizeAllowed(t, s);
}

/** "NKERP/TOUR/2026/3161", "2026/3161" and "3161" as one comparable form. */
function refKey(ref: string) { return tourLabel(ref.replace(/\s+/g, '')).toLowerCase(); }
/** The typed Tour ID names this tour: the whole reference, or its end ("3161", "2026/3161"). */
export function refMatches(ref: string, typed: string) {
  const a = refKey(ref), b = refKey(typed);
  return Boolean(b) && (a === b || a.endsWith(`/${b}`));
}
/** The cities the tour is pre-exited to, if one of the pre-exits names it. */
export function preExitOf(t: Pick<ReshuffleTour, 'ref'>, preExits: PreExit[]): City[] {
  const hit = preExits.find(p => refMatches(t.ref, p.ref));
  return hit ? hit.cities : [];
}
/** "Najaf", "Karbala", "Najaf and Karbala". */
export const preExitText = (cities: City[]) => cities.map(c => CITY_NAME[c]).join(' and ');

/** The group's Faiz pax is within the chosen size for hotel moves. */
export function sizeAllowed(t: Pick<ReshuffleTour, 'paxFaiz'>, s: Pick<ReshuffleSettings, 'hotelPaxMin' | 'hotelPaxMax'>) {
  return t.paxFaiz >= (s.hotelPaxMin || 0) && (!s.hotelPaxMax || t.paxFaiz <= s.hotelPaxMax);
}
/** The group's Faiz pax is within the chosen size for changing city order or dates. */
export function swapSizeAllowed(t: Pick<ReshuffleTour, 'paxFaiz'>, s: Pick<ReshuffleSettings, 'swapPaxMin' | 'swapPaxMax'>) {
  return t.paxFaiz >= (s.swapPaxMin || 0) && (!s.swapPaxMax || t.paxFaiz <= s.swapPaxMax);
}
/** "any size", "20 Faiz pax or more", "up to 15 Faiz pax", "10–30 Faiz pax", "exactly 12 Faiz pax". */
export function sizeText(s: Pick<ReshuffleSettings, 'hotelPaxMin' | 'hotelPaxMax'>) {
  return rangeText(s.hotelPaxMin, s.hotelPaxMax);
}
export const swapSizeText = (s: Pick<ReshuffleSettings, 'swapPaxMin' | 'swapPaxMax'>) => rangeText(s.swapPaxMin, s.swapPaxMax);
function rangeText(min: number, max: number) {
  const lo = min || 0, hi = max || 0;
  if (!lo && !hi) return 'any size';
  if (lo && hi) return lo === hi ? `exactly ${lo} Faiz pax` : `${lo}–${hi} Faiz pax`;
  return lo ? `${lo} Faiz pax or more` : `up to ${hi} Faiz pax`;
}

// ------------------------------------------------------------------------------------------------ model

export type StayRule = 'chat-dates' | 'chat-order' | 'balanced' | 'uneven-approved' | 'one-city';
export const STAY_RULE_LABEL: Record<StayRule, string> = {
  'chat-dates': 'Chat request (dates)', 'chat-order': 'Chat request (sequence)', balanced: 'Balanced split, order free',
  'uneven-approved': 'Approved stays uneven, no chat request', 'one-city': 'Approved for one city',
};

interface Option {
  tour: number;
  segments: Segment[];
  hotel: City[];
  /** City-days filled in Faiz. */
  fills: string[];
  changed: boolean;
  faizNights: number;
}

export interface PlannedTour {
  tour: ReshuffleTour;
  rule: StayRule;
  /** The stays this plan gives the group. */
  segments: Segment[];
  /** Cities where the group stays in a hotel instead of Faiz. */
  hotel: City[];
  /** The city stays (dates or order) differ from what is approved now. */
  changed: boolean;
  /** Faiz pax × nights still in Faiz. */
  faizNights: number;
  /** The group may go to a hotel under these settings (office and group size). */
  hotelAllowed: boolean;
  /** Pre-exited by Tour ID: the cities where it goes to a hotel whatever else the plan does. */
  preExit: City[];
  /** Tour IDs this one is linked to in chat (moved together). */
  linked: string[];
}

export type ChangeKind = 'hotel-both' | 'hotel-karbala' | 'hotel-najaf' | 'hotel-only-city' | 'order' | 'dates' | 'none';
export function changeKind(p: Pick<PlannedTour, 'hotel' | 'segments' | 'changed' | 'tour'>): ChangeKind {
  if (p.hotel.length) {
    const cities = new Set(p.segments.map(s => s.city));
    if (p.hotel.length === cities.size) return cities.size === 1 ? 'hotel-only-city' : 'hotel-both';
    return p.hotel[0] === 'KARBALA' ? 'hotel-karbala' : 'hotel-najaf';
  }
  if (!p.changed) return 'none';
  return p.segments[0]?.city !== p.tour.approved[0]?.city ? 'order' : 'dates';
}
export const CHANGE_LABEL: Record<ChangeKind, string> = {
  'hotel-both': 'Hotel both trips', 'hotel-karbala': 'Hotel in Karbala', 'hotel-najaf': 'Hotel in Najaf',
  'hotel-only-city': 'Hotel (whole stay)', order: 'Order swapped', dates: 'Dates changed', none: 'No change',
};

export interface DayRow { date: string; city: City; limit: number; now: number; after: number; others: number }

export interface ReshuffleReport {
  settings: ReshuffleSettings;
  collectedAt: string | null;
  /** Approved Tour IDs arriving in the window with Faiz pax, planned again. */
  planned: PlannedTour[];
  /** Approved hotel-only Tour IDs arriving in the window: no Faiz load, left as approved. */
  hotelOnly: ReshuffleTour[];
  hotelMoves: PlannedTour[];
  swaps: PlannedTour[];
  unchanged: PlannedTour[];
  days: DayRow[];
  peaks: { now: Record<City, number>; after: Record<City, number> };
  /** City-days over the limit with the approved stays, and with this plan. */
  overNow: number;
  overAfter: number;
  faizNights: { requested: number; kept: number };
  /** Some day stays over its limit even with this plan (kept as low as possible), or no plan could be worked out. */
  infeasible: boolean;
  /** The solver hit its time limit: the plan may not be the best possible. */
  timedOut: boolean;
  /** Offices matched by the hotel-office words, with their Faiz groups in the window. */
  matchedOffices: string[];
  notes: string[];
  ms: number;
}

/**
 * The stays a group may take, by the approval engine's rules. A group that may not swap (outside the swap size) keeps
 * what is approved now, unless the approved stays do not fit its trip.
 */
function stayChoices(t: ReshuffleTour, keepApproved: boolean, maySwap = true): { rule: StayRule; choices: Segment[][]; fixed: boolean } {
  const start = tripStart(t), end = tripEnd(t);
  const approved = cleanSegments(t.approved);
  const approvedOk = approved.length > 0 && !segmentProblems(approved, start, end).length;
  const balanced = [splitInOrder(start, end, 'KARBALA'), splitInOrder(start, end, 'NAJAF')].filter(s => s.length);
  const chat = readChat(t.messages, { start, end });
  let rule: StayRule;
  let choices: Segment[][];
  if (chat.segments && !segmentProblems(chat.segments, start, end).length) { rule = 'chat-dates'; choices = [chat.segments]; }
  else if (chat.order) { rule = 'chat-order'; choices = [splitInOrder(start, end, chat.order)].filter(s => s.length); }
  else if (!approvedOk || balanced.some(b => sameSegments(b, approved))) { rule = 'balanced'; choices = balanced; }
  else if (new Set(approved.map(s => s.city)).size === 1) { rule = 'one-city'; choices = [approved]; }
  else { rule = 'uneven-approved'; choices = [approved, ...balanced]; }
  if (keepApproved && approvedOk) choices = [approved, ...choices];
  const unique: Segment[][] = [];
  for (const c of choices) if (c.length && !unique.some(u => sameSegments(u, c))) unique.push(c);
  if (!maySwap && approvedOk) return { rule, choices: [approved], fixed: true };
  return { rule, choices: unique, fixed: false };
}

/** Tour IDs the Tour Operator asked in chat to link ("link this tour id with 4007", "3795, 3796 and 3797 linked together"). */
function linkedGroups(tours: ReshuffleTour[]): number[][] {
  const bySuffix = new Map<string, number>();
  for (const t of tours) bySuffix.set(tourLabel(t.ref).split('/').pop() || '', t.id);
  const parent = new Map<number, number>(tours.map(t => [t.id, t.id]));
  const find = (x: number): number => (parent.get(x) === x ? x : find(parent.get(x)!));
  for (const t of tours) {
    const year = tourLabel(t.ref).split('/')[0];
    for (const m of t.messages) {
      if (!/\blink(ed|ing)?\b|together|same schedule/i.test(m.text)) continue;
      for (const n of m.text.match(/\b\d{3,6}\b/g) ?? []) {
        if (n === year) continue;
        const other = bySuffix.get(n);
        if (other !== undefined && other !== t.id) parent.set(find(other), find(t.id));
      }
    }
  }
  const groups = new Map<number, number[]>();
  for (const t of tours) groups.set(find(t.id), [...(groups.get(find(t.id)) ?? []), t.id]);
  return [...groups.values()].filter(g => g.length > 1);
}

/** The part of HiGHS (the `highs` package) the plan uses: solve a model written in CPLEX LP format. */
export interface MipSolver {
  solve(problem: string, options?: Record<string, string | number | boolean>): { Status: string; Columns: Record<string, { Primal?: number }> };
}

type Sense = '<=' | '>=' | '=';
/** A small mixed-integer model with several objectives, solved one after another (each kept at its best while the next is optimised). */
export class MipModel {
  private rows = new Map<string, { sense: Sense; rhs: number }>();
  private columns: { name: string; binary: boolean; coef: Record<string, number>; obj: Record<string, number> }[] = [];
  row(name: string, sense: Sense, rhs: number) { this.rows.set(name, { sense, rhs }); }
  has(name: string) { return this.rows.has(name); }
  column(name: string, binary: boolean, coef: Record<string, number>, obj: Record<string, number>) { this.columns.push({ name, binary, coef, obj }); }

  /** CPLEX LP text. Rows are named r0, r1…, so the names used here never reach the parser. */
  private lp(objective: string, sense: 'min' | 'max', bounds: { objective: string; sense: Sense; rhs: number }[]) {
    const ids = new Map([...this.rows.keys()].map((k, i) => [k, i]));
    const terms: string[][] = Array.from({ length: ids.size + bounds.length }, () => []);
    const obj: string[] = [];
    const term = (c: number, n: string) => `${c < 0 ? '-' : '+'} ${Math.abs(c)} ${n}`;
    for (const col of this.columns) {
      for (const [r, c] of Object.entries(col.coef)) if (c && ids.has(r)) terms[ids.get(r)!].push(term(c, col.name));
      const o = col.obj[objective] ?? 0;
      if (o) obj.push(term(o, col.name));
      bounds.forEach((b, i) => { const c = col.obj[b.objective] ?? 0; if (c) terms[ids.size + i].push(term(c, col.name)); });
    }
    const wrap = (xs: string[]) => {
      const out: string[] = [];
      for (let i = 0; i < xs.length; i += 12) out.push(xs.slice(i, i + 12).join(' '));
      return out.join('\n  ');
    };
    const lines = [sense === 'min' ? 'Minimize' : 'Maximize', ` obj: ${obj.length ? wrap(obj) : `0 ${this.columns[0].name}`}`, 'Subject To'];
    const all = [...this.rows.values(), ...bounds];
    all.forEach((r, i) => { if (terms[i].length) lines.push(` r${i}: ${wrap(terms[i])} ${r.sense} ${r.rhs}`); });
    const binaries = this.columns.filter(c => c.binary).map(c => c.name);
    lines.push('Binary');
    for (let i = 0; i < binaries.length; i += 12) lines.push(` ${binaries.slice(i, i + 12).join(' ')}`);
    lines.push('End');
    return lines.join('\n');
  }

  /**
   * Optimise each objective in turn, keeping the earlier ones at their best. `ok` checks a solution can be used;
   * the last good one is returned. All stages together get `timeLimitMs`.
   */
  solveLex(solver: MipSolver, stages: [string, 'min' | 'max'][], ok: (values: Record<string, number>) => boolean, timeLimitMs: number) {
    const deadline = Date.now() + timeLimitMs;
    const bounds: { objective: string; sense: Sense; rhs: number }[] = [];
    let values: Record<string, number> | null = null;
    let timedOut = false;
    if (!this.columns.length) return { values, timedOut };
    for (const [objective, sense] of stages) {
      const left = (deadline - Date.now()) / 1000;
      if (left < 0.2) { timedOut = true; break; }
      let result: ReturnType<MipSolver['solve']>;
      try {
        result = solver.solve(this.lp(objective, sense, bounds), { time_limit: left, output_flag: false });
      } catch {
        break;
      }
      const v: Record<string, number> = {};
      for (const [name, col] of Object.entries(result.Columns ?? {})) v[name] = Number(col?.Primal ?? 0);
      const usable = (result.Status === 'Optimal' || result.Status === 'Time limit reached') && ok(v);
      if (result.Status !== 'Optimal') timedOut = timedOut || result.Status === 'Time limit reached';
      if (!usable) break;
      values = v;
      if (result.Status !== 'Optimal') break;
      // Keep this objective at the value reached (all data are whole numbers) while the next one is optimised.
      const reached = this.columns.reduce((n, c) => n + (c.obj[objective] ?? 0) * (v[c.name] ?? 0), 0);
      bounds.push({ objective, sense: sense === 'min' ? '<=' : '>=', rhs: sense === 'min' ? Math.round(reached) + 0.5 : Math.round(reached) - 0.5 });
    }
    return { values, timedOut };
  }
}

/** Time the solver may take for one plan, all objectives together. */
export const PLAN_TIME_LIMIT_MS = 25_000;

/**
 * Plan the approved Tour IDs arriving in the window again. `snapshot` is a read of NKERP (server/reshuffle.ts);
 * `mipSolver` is a loaded HiGHS (`await highs()`). The browser runs it in a Web Worker (reshuffle.worker.ts).
 */
export function planReshuffle(snapshot: ReshuffleSnapshot, input: ReshuffleSettings, mipSolver: MipSolver, timeLimitMs = PLAN_TIME_LIMIT_MS): ReshuffleReport {
  const t0 = Date.now();
  const settings = input;
  const limits = settings.limits;
  const words = officeWords(settings.hotelOffices);
  const notes: string[] = [];
  const cohort = snapshot.tours.filter(t => { const a = tripStart(t); return a >= settings.from && a <= settings.to; });
  const inCohort = new Set(cohort.map(t => t.id));
  const faizTours = cohort.filter(t => t.paxFaiz > 0 && daysBetween(tripStart(t), tripEnd(t)) >= 1)
    .sort((a, b) => tripStart(a).localeCompare(tripStart(b)) || a.ref.localeCompare(b.ref));
  const hotelOnly = cohort.filter(t => t.paxFaiz <= 0).sort((a, b) => tripStart(a).localeCompare(tripStart(b)) || a.ref.localeCompare(b.ref));
  for (const t of cohort) if (t.paxFaiz > 0 && !faizTours.includes(t)) {
    notes.push(`${tourLabel(t.ref)}: NKERP's arrival and departure give no night, so it was left as approved.`);
  }

  // NKERP's count now, and the approved load of every other tour (it stays as approved).
  const now = new Map<string, number>();
  const others = new Map<string, number>();
  for (const cell of snapshot.dashboard) {
    const k = key(cell.city, cell.date);
    now.set(k, cell.approved);
    others.set(k, cell.approved - cell.occupants.filter(o => inCohort.has(o.id)).reduce((s, o) => s + o.faiz, 0));
  }

  // Every way each group may be placed.
  const options: Option[] = [];
  const rules = new Map<number, StayRule>();
  const allowed = new Map<number, boolean>();
  const forcedOf = new Map<number, City[]>();
  faizTours.forEach((t, i) => {
    const maySwap = swapSizeAllowed(t, settings);
    const stays = stayChoices(t, settings.keepApproved, maySwap);
    const rule = stays.rule;
    let all = stays.choices;
    rules.set(t.id, rule);
    const may = exitAllowed(t, settings, words);
    allowed.set(t.id, may);
    // A pre-exit fixes the hotel in its cities; a city the group never stays in is left out of it.
    const asked = preExitOf(t, settings.preExits);
    const visits = new Set(all.flatMap(c => c.map(s => s.city)));
    let forced = asked.filter(c => visits.has(c));
    // A pre-exit the approved stays cannot carry (it never visits that city) may still take the rules' stays.
    if (!maySwap && asked.length && forced.length < asked.length) {
      const free = stayChoices(t, settings.keepApproved, true).choices;
      const freeVisits = new Set(free.flatMap(c => c.map(s => s.city)));
      if (asked.filter(c => freeVisits.has(c)).length > forced.length) {
        all = free;
        forced = asked.filter(c => freeVisits.has(c));
        visits.clear();
        for (const c of freeVisits) visits.add(c);
      }
    }
    if (asked.length && forced.length < asked.length) {
      const gone = asked.filter(c => !visits.has(c));
      notes.push(`${tourLabel(t.ref)} does not stay in ${preExitText(gone)}, so it ${forced.length ? `is pre-exited in ${preExitText(forced)} only` : 'was not pre-exited'}.`);
    }
    let choices = forced.length ? all.filter(c => forced.every(city => c.some(s => s.city === city))) : all;
    if (!choices.length) {
      notes.push(`${tourLabel(t.ref)} never stays in both cities, so it was not pre-exited.`);
      forced = [];
      choices = all;
    }
    if (forced.length) forcedOf.set(t.id, forced);
    const seen = new Set<string>();
    for (const segments of choices) {
      const cities = [...new Set(segments.map(s => s.city))];
      let hotelSets: City[][] = [[]];
      if (may) {
        if (cities.length === 1) hotelSets.push(cities);
        else {
          hotelSets.push(['KARBALA'], ['NAJAF']);
          if (settings.allowBothHotel) hotelSets.push(['KARBALA', 'NAJAF']);
        }
      }
      if (forced.length) {
        // The pre-exit itself, and any wider hotel choice the settings allow on top of it.
        hotelSets = [forced, ...hotelSets.filter(h => forced.every(c => h.includes(c)))]
          .map(h => (['KARBALA', 'NAJAF'] as City[]).filter(c => h.includes(c)));
      }
      for (const hotel of hotelSets) {
        const sig = JSON.stringify([segments, hotel]);
        if (seen.has(sig)) continue;
        seen.add(sig);
        const fills = presence(segments).filter(p => !hotel.includes(p.city)).map(p => key(p.city, p.date));
        const faizNights = segments.filter(s => !hotel.includes(s.city)).reduce((n, s) => n + daysBetween(s.start, s.end), 0) * t.paxFaiz;
        options.push({ tour: i, segments, hotel, fills, changed: !sameSegments(segments, cleanSegments(t.approved)), faizNights });
      }
    }
  });

  // The integer programme: one option per group, each city-day within its limit, linked groups together.
  const model = new MipModel();
  faizTours.forEach((_, i) => model.row(`one${i}`, '=', 1));
  // A day the groups outside the window already fill beyond the limit cannot be fixed by this plan: it is left out and
  // reported, so it does not push every allowed group off that day for nothing.
  const rows = [...new Set(options.flatMap(o => o.fills))].filter(k => (others.get(k) ?? 0) <= limits[k.split('|')[0] as City]);
  const rowSet = new Set(rows);
  for (const k of rows) {
    const [city] = k.split('|') as [City];
    model.row(`cap|${k}`, '<=', limits[city] - (others.get(k) ?? 0));
  }
  const index = new Map(faizTours.map((t, i) => [t.id, i]));
  const links = linkedGroups(faizTours);
  links.forEach((group, g) => {
    if (group.some(id => forcedOf.has(id))) {
      const names = group.filter(id => forcedOf.has(id)).map(id => tourLabel(faizTours[index.get(id)!].ref));
      notes.push(`${joinWords(names)} ${names.length === 1 ? 'is' : 'are'} pre-exited, so the Tour IDs linked to ${names.length === 1 ? 'it' : 'them'} in chat choose their hotel on their own.`);
    }
    for (let m = 1; m < group.length; m++) {
      const a = index.get(group[0])!, b = index.get(group[m])!;
      const free = !forcedOf.has(group[0]) && !forcedOf.has(group[m]);
      if (free) for (const city of CITIES) model.row(`link${g}_${m}_${city}`, '=', 0);
      const ta = faizTours[a], tb = faizTours[b];
      if (tripStart(ta) === tripStart(tb) && tripEnd(ta) === tripEnd(tb)) model.row(`link${g}_${m}_first`, '=', 0);
    }
  });
  options.forEach((o, j) => {
    const v: Record<string, number> = { [`one${o.tour}`]: 1 };
    const pax = faizTours[o.tour].paxFaiz;
    for (const k of o.fills) if (rowSet.has(k)) v[`cap|${k}`] = (v[`cap|${k}`] ?? 0) + pax;
    links.forEach((group, g) => {
      for (let m = 1; m < group.length; m++) {
        const sign = faizTours[o.tour].id === group[0] ? 1 : faizTours[o.tour].id === group[m] ? -1 : 0;
        if (!sign) continue;
        for (const city of CITIES) if (o.hotel.includes(city) && model.has(`link${g}_${m}_${city}`)) v[`link${g}_${m}_${city}`] = sign;
        if (model.has(`link${g}_${m}_first`) && o.segments[0]?.city === 'KARBALA') v[`link${g}_${m}_first`] = sign;
      }
    });
    model.column(`x${j}`, true, v, { moved: o.hotel.length ? 1 : 0, changed: o.changed ? 1 : 0, nights: o.faizNights });
  });
  // A day may be over its limit already because of groups outside the window: allow overflow, and keep it as low as possible first.
  rows.forEach((k, i) => model.column(`v${i}`, false, { [`cap|${k}`]: -1 }, { overflow: 1 }));

  let timedOut = false;
  let chosen: Option[] | null = null;
  if (options.length) {
    // In order: least overflow, fewest groups in a hotel, fewest changed stays, most Faiz pax-nights.
    const picksOf = (values: Record<string, number>) => options.filter((_, j) => (values[`x${j}`] ?? 0) > 0.5);
    const valid = (picks: Option[]) => picks.length === faizTours.length && new Set(picks.map(p => p.tour)).size === faizTours.length;
    const r = model.solveLex(mipSolver, [['overflow', 'min'], ['moved', 'min'], ['changed', 'min'], ['nights', 'max']], values => valid(picksOf(values)), timeLimitMs);
    timedOut = r.timedOut;
    if (r.values) chosen = picksOf(r.values);
  }
  if (faizTours.length && !chosen) notes.push(timedOut ? 'The plan could not be worked out in time, so the approved stays are shown. Try a shorter window.'
    : 'The plan could not be worked out, so the approved stays are shown. Try a shorter window.');
  else if (timedOut) notes.push('The solver stopped at its time limit: this plan may not be the smallest change possible.');
  const fixedCount = faizTours.filter(t => !swapSizeAllowed(t, settings)).length;
  if ((settings.swapPaxMin || settings.swapPaxMax) && fixedCount) {
    notes.push(`Only groups of ${swapSizeText(settings)} may change their city order or dates: the other ${fixedCount} keep the stays approved now.`);
  }

  const linkedNames = new Map<number, string[]>();
  for (const g of links) for (const id of g) linkedNames.set(id, g.filter(x => x !== id).map(x => tourLabel(faizTours[index.get(x)!].ref)));
  const planned: PlannedTour[] = faizTours.map((t, i) => {
    const o = chosen?.find(c => c.tour === i);
    const segments = o ? o.segments : cleanSegments(t.approved);
    const hotel = o ? o.hotel : [];
    const faizNights = o ? o.faizNights : segments.reduce((n, s) => n + daysBetween(s.start, s.end), 0) * t.paxFaiz;
    return { tour: t, rule: rules.get(t.id)!, segments, hotel, changed: o ? o.changed : false, faizNights,
      hotelAllowed: allowed.get(t.id) ?? false, preExit: forcedOf.get(t.id) ?? [], linked: linkedNames.get(t.id) ?? [] };
  });

  // Daily counts: now (NKERP) and after (others + this plan).
  const after = new Map(others);
  for (const p of planned) {
    for (const d of presence(p.segments)) if (!p.hotel.includes(d.city)) after.set(key(d.city, d.date), (after.get(key(d.city, d.date)) ?? 0) + p.tour.paxFaiz);
  }
  const lastDay = planned.reduce((m, p) => (tripEnd(p.tour) > m ? tripEnd(p.tour) : m), settings.to);
  const days: DayRow[] = [];
  for (let d = settings.from; d <= lastDay; d = addDays(d, 1)) {
    for (const city of ['NAJAF', 'KARBALA'] as City[]) {
      const k = key(city, d);
      days.push({ date: d, city, limit: limits[city], now: now.get(k) ?? 0, after: after.get(k) ?? 0, others: others.get(k) ?? 0 });
    }
  }
  const over = days.filter(r => r.after > r.limit);
  const infeasible = faizTours.length > 0 && (!chosen || over.length > 0);
  const outside = over.filter(r => r.others > r.limit);
  const inside = over.filter(r => r.others <= r.limit);
  const dayList = (xs: DayRow[]) => xs.slice(0, 4).map(r => `${CITY_NAME[r.city]} ${fmtDay(r.date)}`).join(', ') + (xs.length > 4 ? ` and ${xs.length - 4} more` : '');
  if (outside.length) {
    notes.push(`${dayList(outside)}: already over the limit with approved groups arriving outside ${fmtDay(settings.from)}–${fmtDay(settings.to)} ` +
      `(${outside[0].others}/${outside[0].limit} before this window's groups). Widen the arrival dates to include them.`);
  }
  if (inside.length) {
    const worst = inside.reduce((m, r) => (r.after - r.limit > m.after - m.limit ? r : m), inside[0]);
    notes.push(`${dayList(inside)}: still over the limit with every allowed group in a hotel (worst ${CITY_NAME[worst.city]} ${fmtDay(worst.date)}, ${worst.after}/${worst.limit}). ` +
      `Allow more offices, a wider group size${settings.hotelPaxMin || settings.hotelPaxMax ? ` (now ${sizeText(settings)})` : ''} or hotels for both trips, or raise the limit.`);
  }
  const missing = days.filter(r => !snapshot.dashboard.some(c => c.city === r.city && c.date === r.date));
  if (missing.length) notes.push(`NKERP's dashboard was not read for ${fmtDay(missing[0].date)}${missing.length > 2 ? ' and later days' : ''}: refresh from NKERP to cover the whole window.`);
  const peak = (field: 'now' | 'after') => Object.fromEntries(CITIES.map(c => [c, days.filter(r => r.city === c).reduce((m, r) => Math.max(m, r[field]), 0)])) as Record<City, number>;

  const hotelMoves = planned.filter(p => p.hotel.length).sort((a, b) => b.tour.paxFaiz - a.tour.paxFaiz || a.tour.ref.localeCompare(b.tour.ref));
  const swaps = planned.filter(p => !p.hotel.length && p.changed);
  const unchanged = planned.filter(p => !p.hotel.length && !p.changed);
  const matchedOffices = [...new Set(faizTours.filter(t => officeMode(t, settings, words) === 'exit').map(officeName))].sort();
  const ruled = Object.keys(settings.officeRules).length > 0;
  if (faizTours.length && !matchedOffices.length) {
    notes.push(ruled || !words.length ? 'Every office in the window is set to swap only, so no group goes to a hotel except the pre-exits.'
      : `No group arriving in the window is from an office matching "${settings.hotelOffices}".`);
  } else if ((settings.hotelPaxMin || settings.hotelPaxMax) && !faizTours.some(t => allowed.get(t.id))) {
    notes.push(`No group arriving in the window from ${words.length || ruled ? 'these offices' : 'any office'} has ${sizeText(settings)}, so none can go to a hotel.`);
  }
  for (const e of settings.preExits) {
    if (faizTours.some(t => refMatches(t.ref, e.ref))) continue;
    const other = snapshot.tours.find(t => refMatches(t.ref, e.ref));
    notes.push(`Pre-exit ${e.ref}: ${!other ? 'no approved Tour ID in the last NKERP read matches it.'
      : !inCohort.has(other.id) ? `${tourLabel(other.ref)} arrives ${fmtDay(tripStart(other))}, outside ${fmtDay(settings.from)}–${fmtDay(settings.to)}.`
      : `${tourLabel(other.ref)} has no Faiz pax to move.`}`);
  }
  return {
    settings, collectedAt: snapshot.collectedAt, planned, hotelOnly, hotelMoves, swaps, unchanged, days,
    peaks: { now: peak('now'), after: peak('after') },
    overNow: days.filter(r => r.now > r.limit).length,
    overAfter: days.filter(r => r.after > r.limit).length,
    faizNights: {
      requested: planned.reduce((n, p) => n + p.tour.paxFaiz * daysBetween(tripStart(p.tour), tripEnd(p.tour)), 0),
      kept: planned.reduce((n, p) => n + p.faizNights, 0),
    },
    infeasible, timedOut, matchedOffices, notes, ms: Date.now() - t0,
  };
}

/** "Karbala 20 Dec–25 Dec → Najaf 25 Dec–29 Dec" */
export const staysText = (segments: Segment[]) =>
  segments.length ? segments.map(s => `${CITY_NAME[s.city]} ${fmtDay(s.start)}–${fmtDay(s.end)}`).join(' → ') : '—';
/** "20 Dec – 25 Dec" for one city, or "—" when the group does not visit it. */
export const cityDates = (segments: Segment[], city: City) => {
  const s = segments.find(x => x.city === city);
  return s ? `${fmtDay(s.start)} – ${fmtDay(s.end)}` : '—';
};
export const cityStay = (p: Pick<PlannedTour, 'segments' | 'hotel'>, city: City): 'Faiz' | 'Hotel' | '—' =>
  !p.segments.some(s => s.city === city) ? '—' : p.hotel.includes(city) ? 'Hotel' : 'Faiz';

const joinWords = (xs: string[]) => xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
const titleCase = (w: string) => (w.length <= 3 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1));
/** "4 groups go to hotel (131 pax), from Karachi and Mumbai. 5 groups swap city order. Everyone else (72 groups): no change." */
export function summaryLine(r: ReshuffleReport): string {
  if (!r.planned.length) return 'No approved Tour ID with Faiz pax arrives in this window.';
  const words = officeWords(r.settings.hotelOffices);
  const chosen = r.hotelMoves.filter(p => !p.preExit.length);
  const pre = r.hotelMoves.length - chosen.length;
  // Name offices by the words that picked them, else by their own name (chosen office by office).
  const from = [
    ...words.filter(w => chosen.some(p => !r.settings.officeRules[officeKey(p.tour)] && officeAllowed(p.tour, [w]))).map(titleCase),
    ...new Set(chosen.filter(p => r.settings.officeRules[officeKey(p.tour)] || !words.some(w => officeAllowed(p.tour, [w]))).map(p => officeName(p.tour))),
  ];
  const pax = r.hotelMoves.reduce((n, p) => n + p.tour.paxFaiz, 0);
  const g = (n: number) => `${n} group${n === 1 ? '' : 's'}`;
  // ", from Karachi" · ", pre-exited by Tour ID" · ": 1 pre-exited by Tour ID, 2 from Karachi and Mumbai"
  const whence = !pre ? (from.length ? `, from ${joinWords(from)}` : '')
    : !chosen.length ? `, ${pre === 1 ? '' : 'all '}pre-exited by Tour ID`
    : `: ${pre} pre-exited by Tour ID, ${chosen.length}${from.length ? ` from ${joinWords(from)}` : ' more'}`;
  const parts = [
    r.hotelMoves.length ? `${g(r.hotelMoves.length)} go${r.hotelMoves.length === 1 ? 'es' : ''} to hotel (${pax} pax)${whence}.` : 'No group needs a hotel.',
    !r.swaps.length ? '' : r.swaps.every(p => changeKind(p) === 'order')
      ? `${g(r.swaps.length)} swap${r.swaps.length === 1 ? 's' : ''} city order (still in Faiz).`
      : `${g(r.swaps.length)} ${r.swaps.length === 1 ? 'changes its' : 'change their'} city order or dates (still in Faiz).`,
    `Everyone else (${g(r.unchanged.length)}): no change.`,
    r.overAfter ? `Still over the limit on ${r.overAfter} city-day${r.overAfter === 1 ? '' : 's'}.` : '',
  ];
  return parts.filter(Boolean).join(' ');
}
