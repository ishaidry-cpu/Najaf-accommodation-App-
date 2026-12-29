/**
 * AI allocation planner.
 *
 * Plans rooms for zaereen who do not have one yet. It works from rules learned from the
 * allocations already saved in the app (current and recent stays), and from the room inventory:
 *
 *  - only members of the same family group share a room; any other sharing is the user's own choice in the
 *    planner. A family group is the GROUP_ID when there is one, else the NKERP family number (F-1, F-2 …
 *    within a tour), else the HOF ID for tours that give every zair their own family number
 *    (see utils/familyGroups);
 *  - a family stays together in one room when a room is big enough. Only a family no room can hold is
 *    split, into the parts that leave the fewest empty beds;
 *  - the room is sized to the family so as few beds as possible stay empty: an exact fit first, then a
 *    buffer bed, and an empty bed last; habits only decide between rooms that fit equally well;
 *  - starred zaereen (personal requests and Idara members) always stay in Burhani and are placed first; their remarks decide the room;
 *  - a tour is kept in one building and close together on the same floors;
 *  - each office's usual buildings and room types (as allocated before) are preferred;
 *  - infants under 3 do not take a bed;
 *  - same-day turnovers where the previous guests leave after the new guests arrive are avoided;
 *  - everyone in these hotels is Category A. Zaereen shifted A→B are in external hotels and are not planned;
 *    zaereen who do not fit are the ones to shift A→B.
 *
 * The module is pure: it never saves anything. The planner screen lets the user change the plan
 * and then allocates it through the app's normal save path.
 */
import type { Reservation, Room } from '../types';
import { checkTurnoverTimingConflict, getReservationEffectivePax, isInfant } from '../utils/turnoverTiming';
import { roomLeaveTime } from './stayTimes';
import { byRoom } from './roomPeriods';
import { type FamilyGroup, familyGroups, groupOf } from '../utils/familyGroups';
import { isStarred, starRemarks } from '../utils/idara';
import {
  AMATULLAH_VENUES, APPROVAL_ROOMS, DEFAULT_PLANNER_RULES, GENDER_OVERFLOW, type PlannerRules, genderLetter, genderRoomOf, genderRooms,
  instructionApprovesRoom, instructionBlocksRoom, isAmatullah, isApprovalRoom, isKunHr, isKunHrRoom, kunHrPreferredRooms, KUN_HR_BUILDING,
  officeMatches, ruleRoomKey, type RuleWarning, surnameOf,
} from './allocationRules';

export interface PlannerOptions {
  /** First arrival date to plan (YYYY-MM-DD). */
  fromDate: string;
  /** Last arrival date to plan (YYYY-MM-DD). */
  toDate: string;
  /** Use rooms' buffer beds when that keeps a family together. */
  allowBuffer: boolean;
  /** Keep each tour in one building where possible. */
  keepTourTogether: boolean;
  /** Prefer the buildings and room types each office was given before. */
  followOfficeHabits: boolean;
  /** Also plan stays that already arrived but still have no room. */
  includeArrived: boolean;
  /** Buildings the planner may use. Empty means every building. */
  buildings: string[];
  /** Standing rules and chat-box instructions (see allocationRules). */
  rules?: PlannerRules;
  /** Reserved rooms (Burhani 409, 410, G2) someone approved for this plan, as room keys. */
  approvedRooms?: string[];
}

export interface PlanMember {
  id: string;
  name: string;
  itsId: string;
  gender: string;
  age: string;
  infant: boolean;
  starred: boolean;
  remarks?: string;
  hofId?: string;
  /** Other records of the same zair on this tour with overlapping dates; they get the same room. */
  alsoIds?: string[];
}

/** One group that is placed in one room: a family, or part of a family when it had to be split. */
export interface PlanUnit {
  key: string;
  tourRefNo: string;
  officeName: string;
  groupLeadName: string;
  /** Family as shown: `F-3`, or every family number of a household grouped by HOF ID or group ID. */
  family: string;
  /** Who may share the room: the family group's identity within the tour (see utils/familyGroups). */
  familyKey: string;
  /** Why several family numbers are one group, e.g. the shared HOF ID. */
  familyNote?: string;
  arrivalDate: string;
  departureDate: string;
  arrivalTime?: string;
  departureTime?: string;
  members: PlanMember[];
  /** Beds the unit needs (infants under 3 do not count). */
  pax: number;
  /** A building already chosen for these zaereen without a room number. */
  presetBuilding?: string;
  starred: boolean;
  /** Set when the family had to be split across rooms. */
  splitFrom?: string;
  /** The planner split a family of gents and ladies: its parts never take the reserved gents and ladies rooms. */
  splitFromMixed?: boolean;
  /** The user split this family; refreshing keeps the split. */
  userSplit?: boolean;
  /** These zaereen already have this room on another record for the same tour. */
  followRoom?: { building: string; roomNumber: string };
  /** Everyone on the tour (KUN HR: the small group uses 107, the big group 103/104/203/204/205). */
  tourPax?: number;
  /** Packed by surname for Amatullah Aai Saheba Trust. */
  packed?: boolean;
}

export interface PlanAssignment {
  building: string;
  roomNumber: string;
  reasons: string[];
  warnings: string[];
  /** The user chose this room; re-planning keeps it. */
  locked?: boolean;
  /** The Admin chose it against the allocation rules after the warning prompt; logged when the plan is allocated. */
  override?: { admin: string; at: string; rules: RuleWarning[] };
}

export interface AllocationPlan {
  generatedAt: string;
  options: PlannerOptions;
  units: PlanUnit[];
  /** unit key → room, or null when the unit is left without a room. */
  assignments: Record<string, PlanAssignment | null>;
  /** unit key → why no room was found. */
  unplaced: Record<string, string>;
  /** Reserved rooms that would give a room to zaereen still without one, once approved. */
  approvalNeeded?: { building: string; roomNumber: string; unitKeys: string[]; people: number }[];
}

export interface RoomOption {
  room: Room;
  /** free: the planner would use it; share: another family of this tour is there (your call); unsuitable: adds a warning. */
  kind: 'free' | 'share' | 'unsuitable';
  score: number;
  freeBeds: number;
  note: string;
  /** A standing rule forbids this room for these zaereen; it can't be chosen. */
  blocked?: boolean;
  /** Reserved room that needs an approval prompt before it is used. */
  needsApproval?: boolean;
}

export interface LearnedPatterns {
  allocatedStays: number;
  tours: number;
  familiesTogetherPct: number;
  toursOneBuildingPct: number;
  bufferUsePct: number;
  /** Rooms staff shared between different families by hand. */
  manualSharePct: number;
  starredBurhaniPct: number;
  /** family size → most used room size and building. */
  sizeHabits: { size: string; capacity: number; building: string; pct: number; samples: number }[];
  /** office → share of its guests per `building|category`. */
  officeHabits: Record<string, Record<string, number>>;
  /** bucket is `building|room type`. */
  officeTop: { office: string; bucket: string; pct: number; samples: number }[];
  /** family size label (1–4, 5+) → share of such families per building. */
  sizeBuildingHabits: Record<string, Record<string, number>>;
  globalHabits: Record<string, number>;
}

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------

const lower = (v: unknown) => String(v ?? '').trim().toLowerCase();
const day = (v?: string) => String(v || '').slice(0, 10);
export const roomKey = (building: string, roomNumber: string) => `${lower(building)}|${lower(roomNumber)}`;
/** The room's type as labelled in the inventory. Every room in these hotels is Category A for the zaereen. */
export const roomTier = (room: Room) => (/nizaam|category a|executive/i.test(room.category) ? 'Nizaam' : 'Standard');
const bucketOf = (room: Room) => `${room.building}|${roomTier(room)}`;
export const STARRED_BUILDING = 'Burhani';
const maxBeds = (room: Room) => (room.capacity || room.pax || 2) + (room.buffer || 0);
const baseBeds = (room: Room) => room.capacity || room.pax || 2;

export function addDays(date: string, days: number) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Baghdad calendar date. */
export function baghdadToday(now = Date.now()) {
  return new Date(now + 3 * 3600_000).toISOString().slice(0, 10);
}

/** Nights a stay occupies: [arrival, departure). A same-day stay occupies its one date. */
function nights(arrival: string, departure: string) {
  if (!arrival || !departure || departure <= arrival) return arrival ? [arrival] : [];
  const out: string[] = [];
  for (let d = arrival; d < departure && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}
const covers = (a: string, d: string, night: string) => (a === d ? night === a : a <= night && night < d);
const overlaps = (a1: string, d1: string, a2: string, d2: string) => nights(a1, d1).some((n) => covers(a2, d2, n));

const ageNum = (age: unknown) => {
  const n = parseFloat(String(age ?? ''));
  return Number.isFinite(n) ? n : NaN;
};
/** Adults (12+ or unknown age); a split family keeps children with the women. */
const isAdult = (m: { age: string }) => !(ageNum(m.age) < 12);
const genderOf = (g: string) => (/^f/i.test(g) ? 'F' : /^m/i.test(g) ? 'M' : '');

/**
 * The time a zair actually arrives in or leaves the room (see roomLeaveTime). An arrival takes the travel plan's time
 * when there is one, and NKERP's bare 23:59 (end of day) is treated as unknown.
 */
export function stayTime(r: Reservation, kind: 'arrival' | 'departure'): string | undefined {
  if (kind === 'departure') return roomLeaveTime(r);
  const leg = (r.arrivalTravel || []).find((l) => l.localTime && day(l.localTime) === day(r.arrivalDate));
  const fromLeg = leg?.localTime && /T(\d\d:\d\d)/.exec(leg.localTime)?.[1];
  if (fromLeg) return fromLeg;
  const raw = String(r.arrivalTime || '').trim();
  if (!raw || /^(23:59|11:59\s*pm)$/i.test(raw)) return undefined;
  return raw;
}

/** Shifted A→B: the zair stays in an external hotel, so the planner leaves them out. */
export function shiftedOut(r: Reservation) {
  return r.shiftDirection === 'A_TO_B' || Boolean(r.refundSlipNo) || r.accommodationCategory === 'Category B (Standard)';
}

function sortRooms(rooms: Room[]) {
  return [...rooms].sort((a, b) =>
    a.building.localeCompare(b.building) || (a.floor ?? 0) - (b.floor ?? 0) ||
    a.roomNumber.localeCompare(b.roomNumber, undefined, { numeric: true }));
}

// ---------------------------------------------------------------------------------------------
// Learning from saved allocations
// ---------------------------------------------------------------------------------------------

export function learnPatterns(reservations: Reservation[], rooms: Room[]): LearnedPatterns {
  const groups = familyGroups(reservations);
  const famOf = (r: Reservation) => `${lower(r.tourRefNo)}|${groupOf(groups, r).key}`;
  const byKey = new Map(rooms.map((r) => [roomKey(r.building, r.roomNumber), r]));
  const allocated = reservations.filter((r) => r.roomNumber && byKey.has(roomKey(r.building, r.roomNumber)));
  const roomOf = (r: Reservation) => byKey.get(roomKey(r.building, r.roomNumber))!;

  const families = new Map<string, Set<string>>();
  const tours = new Map<string, Set<string>>();
  const stays = new Map<string, Reservation[]>();
  const office: Record<string, Record<string, number>> = {};
  const global: Record<string, number> = {};
  for (const r of allocated) {
    const room = roomOf(r);
    const fam = famOf(r);
    families.set(fam, (families.get(fam) || new Set()).add(roomKey(room.building, room.roomNumber)));
    tours.set(lower(r.tourRefNo), (tours.get(lower(r.tourRefNo)) || new Set()).add(room.building));
    const stayId = `${roomKey(room.building, room.roomNumber)}|${day(r.arrivalDate)}`;
    stays.set(stayId, [...(stays.get(stayId) || []), r]);
    const o = (office[r.officeName || '—'] ||= {});
    o[bucketOf(room)] = (o[bucketOf(room)] || 0) + 1;
    global[bucketOf(room)] = (global[bucketOf(room)] || 0) + 1;
  }
  const normalize = (m: Record<string, number>) => {
    const total = Object.values(m).reduce((s, v) => s + v, 0) || 1;
    return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v / total]));
  };

  let buffer = 0, shared = 0;
  for (const [id, list] of stays) {
    const room = byKey.get(id.split('|').slice(0, 2).join('|'))!;
    const pax = list.reduce((s, r) => s + getReservationEffectivePax(r), 0);
    if (pax > baseBeds(room)) buffer++;
    const fams = new Set(list.map(famOf));
    if (fams.size > 1) shared++;
  }

  // Family size → room size actually used, when the whole family had one room.
  const famMembers = new Map<string, Reservation[]>();
  for (const r of allocated) {
    const fam = famOf(r);
    famMembers.set(fam, [...(famMembers.get(fam) || []), r]);
  }
  const sizeCounts: Record<string, Record<string, number>> = {};
  for (const [fam, list] of famMembers) {
    if (families.get(fam)!.size !== 1) continue;
    const size = Math.min(5, list.reduce((s, r) => s + getReservationEffectivePax(r), 0));
    if (!size) continue;
    const room = roomOf(list[0]);
    const label = size >= 5 ? '5+' : String(size);
    const k = `${baseBeds(room)}|${room.building}`;
    (sizeCounts[label] ||= {})[k] = ((sizeCounts[label] ||= {})[k] || 0) + 1;
  }
  const sizeHabits = Object.entries(sizeCounts).sort(([a], [b]) => a.localeCompare(b)).map(([size, m]) => {
    const total = Object.values(m).reduce((s, v) => s + v, 0);
    const [top, n] = Object.entries(m).sort((a, b) => b[1] - a[1])[0];
    const [capacity, building] = top.split('|');
    return { size, capacity: Number(capacity), building, pct: Math.round((n / total) * 100), samples: total };
  });

  const sizeBuildingHabits: Record<string, Record<string, number>> = {};
  for (const [label, m] of Object.entries(sizeCounts)) {
    const perBuilding: Record<string, number> = {};
    for (const [k, v] of Object.entries(m)) perBuilding[k.split('|')[1]] = (perBuilding[k.split('|')[1]] || 0) + v;
    sizeBuildingHabits[label] = normalize(perBuilding);
  }

  const officeHabits = Object.fromEntries(Object.entries(office).map(([k, v]) => [k, normalize(v)]));
  const officeTop = Object.entries(office)
    .map(([o, m]) => {
      const total = Object.values(m).reduce((s, v) => s + v, 0);
      const [bucket, n] = Object.entries(m).sort((a, b) => b[1] - a[1])[0];
      return { office: o, bucket, pct: Math.round((n / total) * 100), samples: total };
    })
    .filter((x) => x.samples >= 5)
    .sort((a, b) => b.samples - a.samples);

  const starred = allocated.filter(isStarred);
  const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
  return {
    allocatedStays: allocated.length,
    tours: tours.size,
    familiesTogetherPct: pct([...families.values()].filter((s) => s.size === 1).length, families.size),
    toursOneBuildingPct: pct([...tours.values()].filter((s) => s.size === 1).length, tours.size),
    bufferUsePct: pct(buffer, stays.size),
    manualSharePct: pct(shared, stays.size),
    starredBurhaniPct: pct(starred.filter((r) => r.building === 'Burhani').length, starred.length),
    sizeHabits,
    officeHabits,
    officeTop,
    sizeBuildingHabits,
    globalHabits: normalize(global),
  };
}

// ---------------------------------------------------------------------------------------------
// Units: who needs a room
// ---------------------------------------------------------------------------------------------

export function needsRoom(r: Reservation, options: PlannerOptions, today: string) {
  if (String(r.roomNumber || '').trim() || shiftedOut(r)) return false;
  const a = day(r.arrivalDate);
  const d = day(r.departureDate) || a;
  if (!a || !r.tourRefNo) return false;
  if (d < today) return false;
  if (a > options.toDate) return false;
  if (a < options.fromDate && !(options.includeArrived && d >= today)) return false;
  return true;
}

function member(r: Reservation): PlanMember {
  return {
    id: r.id, name: r.applicantName, itsId: String(r.itsId ?? ''), gender: r.gender, age: String(r.age ?? ''),
    infant: isInfant(r), starred: isStarred(r), remarks: starRemarks(r) || undefined,
    ...(r.hofId ? { hofId: String(r.hofId) } : {}),
  };
}

const personKey = (r: Reservation) => `${lower(r.tourRefNo)}|${String(r.itsId ?? '').replace(/^['’]/, '').trim()}`;
const stayStart = (r: Reservation) => day(r.arrivalDate);
const stayEnd = (r: Reservation) => day(r.departureDate) || day(r.arrivalDate);
const sameStay = (a: Reservation, b: Reservation) =>
  stayStart(a) === stayStart(b) || overlaps(stayStart(a), stayEnd(a), stayStart(b), stayEnd(b));

/** Zaereen per tour (each person once), shifted A→B left out. */
function tourSizes(reservations: Reservation[]) {
  const people = new Map<string, Set<string>>();
  for (const r of reservations) {
    if (!r.tourRefNo || shiftedOut(r)) continue;
    const t = lower(r.tourRefNo);
    people.set(t, (people.get(t) || new Set()).add(String(r.itsId ?? '').replace(/^['’]/, '').trim() || r.id));
  }
  return new Map([...people].map(([t, set]) => [t, set.size]));
}

export function collectUnits(reservations: Reservation[], options: PlannerOptions, today = baghdadToday()): PlanUnit[] {
  const families = familyGroups(reservations);
  const fam = (r: Reservation) => groupOf(families, r);
  const sizes = tourSizes(reservations);
  // NKERP sometimes lists the same zair twice on a tour (for example after an arrival date changed).
  // Such a record follows the room the other record already has, or both records are planned once.
  const byPerson = new Map<string, Reservation[]>();
  for (const r of reservations) {
    if (!String(r.itsId ?? '').trim() || !r.tourRefNo) continue;
    byPerson.set(personKey(r), [...(byPerson.get(personKey(r)) || []), r]);
  }
  const absorbed = new Set<string>();
  const twinsOf = new Map<string, Reservation[]>();
  const followers = new Map<string, { list: Reservation[]; room: Reservation }>();
  const groups = new Map<string, Reservation[]>();
  const span = new Map<string, { start: string; end: string }>();
  for (const r of reservations) {
    if (absorbed.has(r.id) || !needsRoom(r, options, today)) continue;
    const twins = (byPerson.get(personKey(r)) || []).filter((s) => s.id !== r.id && sameStay(r, s));
    const roomed = twins.find((s) => String(s.roomNumber || '').trim());
    if (roomed) {
      const k = [lower(r.tourRefNo), fam(r).key, lower(roomed.building), lower(roomed.roomNumber)].join('|');
      const entry = followers.get(k) || { list: [], room: roomed };
      entry.list.push(r);
      followers.set(k, entry);
      continue;
    }
    let primary = r;
    if (twins.length) {
      const all = [r, ...twins];
      // The record NKERP sends now is the current one; otherwise the latest arrival.
      primary = [...all].sort((a, b) => Number(b.id.startsWith('nkerp-')) - Number(a.id.startsWith('nkerp-')) ||
        stayStart(b).localeCompare(stayStart(a)))[0];
      all.forEach((x) => x.id !== primary.id && absorbed.add(x.id));
      twinsOf.set(primary.id, all.filter((x) => x.id !== primary.id));
      span.set(primary.id, {
        start: all.map(stayStart).sort()[0],
        end: all.map(stayEnd).sort().reverse()[0],
      });
    }
    const start = span.get(primary.id)?.start || stayStart(primary);
    const end = span.get(primary.id)?.end || stayEnd(primary);
    const key = [lower(primary.tourRefNo), fam(primary).key, start, end].join('|');
    groups.set(key, [...(groups.get(key) || []).filter((x) => x.id !== primary.id), primary]);
  }
  const units: PlanUnit[] = [];
  for (const [key, { list, room }] of followers) {
    const first = list[0];
    units.push({
      key: `follow|${key}`,
      tourRefNo: first.tourRefNo, officeName: first.officeName || '', groupLeadName: first.groupLeadName || '',
      ...familyFields(fam(first)),
      arrivalDate: stayStart(first), departureDate: stayEnd(first), arrivalTime: stayTime(first, 'arrival'), departureTime: stayTime(first, 'departure'),
      members: list.map(member), pax: 0, starred: list.some(isStarred),
      followRoom: { building: room.building, roomNumber: room.roomNumber },
      tourPax: sizes.get(lower(first.tourRefNo)),
    });
  }
  for (const [key, list] of groups) {
    const first = list[0];
    const preset = list.flatMap((r) => [r, ...(twinsOf.get(r.id) || [])]).map((r) => String(r.building || '').trim()).find(Boolean);
    units.push({
      key,
      tourRefNo: first.tourRefNo,
      officeName: first.officeName || '',
      groupLeadName: first.groupLeadName || '',
      ...familyFields(fam(first)),
      arrivalDate: span.get(first.id)?.start || stayStart(first),
      departureDate: span.get(first.id)?.end || stayEnd(first),
      arrivalTime: stayTime(first, 'arrival'),
      departureTime: stayTime(first, 'departure'),
      members: list.map((r) => {
        const m = member(r);
        const twins = twinsOf.get(r.id);
        return twins ? { ...m, alsoIds: twins.map((t) => t.id) } : m;
      }).sort((a, b) => (ageNum(b.age) || 0) - (ageNum(a.age) || 0)),
      pax: list.reduce((s, r) => s + getReservationEffectivePax(r), 0),
      presetBuilding: preset,
      starred: list.some(isStarred),
      tourPax: sizes.get(lower(first.tourRefNo)),
    });
  }
  return units;
}

/** 'M' or 'F' when everyone who takes a bed is one gender; 'X' when mixed; '' when unknown. */
export function unitGender(unit: Pick<PlanUnit, 'members'>): 'M' | 'F' | 'X' | '' {
  const set = new Set(unit.members.filter((m) => !m.infant).map((m) => genderLetter(m.gender)));
  if (set.has('') && set.size === 1) return '';
  set.delete('');
  return set.size === 1 ? ([...set][0] as 'M' | 'F') : set.size ? 'X' : '';
}

/**
 * One-gender zaereen who may share a room with other families of their gender (never with the other gender):
 * not starred guests, and not KUN HR or Amatullah Aai Saheba Trust, which have their own rooms and packing.
 */
export function sameGenderSharer(unit: PlanUnit) {
  const g = unitGender(unit);
  return (g === 'M' || g === 'F') && unit.pax >= 1 && !unit.starred && !isKunHr(unit.officeName) && !isAmatullah(unit.officeName);
}

/**
 * One or two zaereen of one gender, who may take Saifee's reserved gents or ladies rooms and share them with others
 * of their gender. A family of gents and ladies the planner had to split is not: it is never split to fill them.
 */
export function genderEligible(unit: PlanUnit) {
  return sameGenderSharer(unit) && unit.pax <= 2 && !(unit.splitFromMixed && !unit.userSplit);
}

const familyFields = (g: FamilyGroup) => ({ family: g.label, familyKey: g.key, ...(g.note ? { familyNote: g.note } : {}) });

/**
 * Splits a unit, keeping each gender together and children with the women. By default it splits into
 * `parts` equal halves; `firstBeds` instead gives the first part that many beds and the second the rest.
 */
export function splitUnit(unit: PlanUnit, parts = 2, firstBeds?: number): PlanUnit[] {
  if (unit.members.length < 2) return [unit];
  const ordered = [...unit.members].sort((a, b) => {
    const ga = genderOf(a.gender) === 'M' && isAdult(a) ? 1 : 0;
    const gb = genderOf(b.gender) === 'M' && isAdult(b) ? 1 : 0;
    return ga - gb || (ageNum(b.age) || 0) - (ageNum(a.age) || 0);
  });
  const beds = ordered.filter((m) => !m.infant).length;
  const size = Math.max(1, firstBeds ?? Math.ceil(beds / parts));
  const chunks: PlanMember[][] = [];
  let current: PlanMember[] = [];
  let used = 0;
  for (const m of ordered) {
    if (!m.infant && used >= size && chunks.length < parts - 1) {
      chunks.push(current);
      current = [];
      used = 0;
    }
    current.push(m);
    if (!m.infant) used++;
  }
  chunks.push(current);
  return chunks.filter((c) => c.length).map((c, i) => ({
    ...unit,
    key: `${unit.key}#${i + 1}`,
    members: c,
    pax: c.filter((m) => !m.infant).length,
    starred: c.some((m) => m.starred),
    splitFrom: unit.splitFrom || unit.key,
    splitFromMixed: unit.splitFromMixed || unitGender(unit) === 'X',
  }));
}

/** Splits a unit into one unit per member, so each can be moved separately. */
export function splitIntoMembers(unit: PlanUnit): PlanUnit[] {
  return unit.members.map((m, i) => ({
    ...unit,
    key: `${unit.key}#m${i + 1}`,
    members: [m],
    pax: m.infant ? 0 : 1,
    starred: m.starred,
    splitFrom: unit.splitFrom || unit.key,
    userSplit: true,
  }));
}

// ---------------------------------------------------------------------------------------------
// Occupancy
// ---------------------------------------------------------------------------------------------

interface Stay {
  arrival: string;
  departure: string;
  arrivalTime?: string;
  departureTime?: string;
  pax: number;
  tour: string;
  family: string;
  /** Family label as shown (F-3). */
  label: string;
  unitKey?: string;
  /** M or F for one-gender stays, X for a mixed family, '' for infants and unknown. */
  gender: string;
  office: string;
  /** Who is in it, for surname grouping (Amatullah Aai Saheba Trust). */
  people?: { gender: string; surname: string; hof: string }[];
  /** A starred guest: the planner never puts strangers with them. */
  starred?: boolean;
}

class Occupancy {
  private readonly byRoom = new Map<string, Stay[]>();

  /** `groups` must be worked out from every reservation, so saved relatives match the planned family. */
  static fromReservations(reservations: Reservation[], rooms: Room[], groups: Map<string, FamilyGroup>) {
    const occ = new Occupancy();
    const known = new Set(rooms.map((r) => roomKey(r.building, r.roomNumber)));
    for (const r of byRoom(reservations)) {
      if (!String(r.roomNumber || '').trim()) continue;
      const key = roomKey(r.building, r.roomNumber);
      if (!known.has(key)) continue;
      occ.add(key, {
        arrival: day(r.arrivalDate), departure: day(r.departureDate) || day(r.arrivalDate),
        arrivalTime: stayTime(r, 'arrival'), departureTime: stayTime(r, 'departure'),
        pax: getReservationEffectivePax(r), tour: lower(r.tourRefNo), family: groupOf(groups, r).key,
        label: groupOf(groups, r).label || r.applicantName,
        gender: isInfant(r) ? '' : genderLetter(r.gender), office: r.officeName || '', starred: isStarred(r),
        people: isInfant(r) ? [] : [{ gender: genderLetter(r.gender), surname: lower(surnameOf(r.applicantName)), hof: lower(r.hofId) }],
      });
    }
    return occ;
  }

  add(key: string, stay: Stay) {
    this.byRoom.set(key, [...(this.byRoom.get(key) || []), stay]);
  }

  addUnit(key: string, unit: PlanUnit) {
    this.add(key, unitStay(unit));
  }

  removeUnit(key: string, unitKey: string) {
    this.byRoom.set(key, this.stays(key).filter((s) => s.unitKey !== unitKey));
  }

  stays(key: string) {
    return this.byRoom.get(key) || [];
  }
}

function unitStay(unit: PlanUnit): Stay {
  return {
    arrival: unit.arrivalDate, departure: unit.departureDate, arrivalTime: unit.arrivalTime, departureTime: unit.departureTime,
    pax: unit.pax, tour: lower(unit.tourRefNo), family: unit.familyKey, label: unit.family, unitKey: unit.key,
    gender: unitGender(unit), office: unit.officeName, starred: unit.starred,
    people: unit.members.filter((m) => !m.infant).map((m) => ({ gender: genderLetter(m.gender), surname: lower(surnameOf(m.name)), hof: lower(m.hofId) })),
  };
}

// ---------------------------------------------------------------------------------------------
// Scoring one room for one unit
// ---------------------------------------------------------------------------------------------

/**
 * How strongly each preference counts; lower total score wins. An empty bed outweighs every habit put
 * together, so the planner always takes the room that leaves the fewest beds empty, and a buffer bed
 * comes before an empty one. Building, floor and office habits only decide between rooms that fit as well.
 */
const WEIGHT = {
  emptyBed: 25,
  bufferBed: 10,
  newBuilding: 5,
  sizeHabit: 5,
};

interface TourFootprint {
  buildings: Map<string, number>;
  floors: Map<string, number[]>;
}

interface Context {
  options: PlannerOptions;
  patterns: LearnedPatterns;
  occupancy: Occupancy;
  footprint: Map<string, TourFootprint>;
  rules: PlannerRules;
  /** Saifee rooms kept for gents (M) and ladies (F). */
  reserved: { M: Room[]; F: Room[] };
  /** Reserved rooms approved for this plan (room keys). */
  approved: Set<string>;
}

function makeContext(options: PlannerOptions, patterns: LearnedPatterns, occupancy: Occupancy, footprint: Map<string, TourFootprint>, rooms: Room[]): Context {
  const rules = options.rules || DEFAULT_PLANNER_RULES;
  return { options, patterns, occupancy, footprint, rules, reserved: genderRooms(rooms, rules), approved: new Set(options.approvedRooms || []) };
}

interface Evaluation {
  ok: boolean;
  score: number;
  freeBeds: number;
  /** Regular beds this room would leave empty with the unit in it. */
  emptyBeds: number;
  reasons: string[];
  warnings: string[];
  reject?: string;
  /** A standing rule forbids it outright (the user can't pick it either). */
  hard?: boolean;
  /** A reserved room that needs an approval first. */
  needsApproval?: boolean;
}

interface RuleOutcome {
  score: number;
  reasons: string[];
  warnings: string[];
  reject?: string;
  hard?: boolean;
  needsApproval?: boolean;
  /** Other families of this gender may share the room (gender rooms, KUN HR rooms). */
  clubWith?: 'M' | 'F';
  /** Only KUN HR zaereen may share it. */
  clubKunOnly?: boolean;
}

const genderWord = (g: string) => (g === 'M' ? 'gents' : 'ladies');

/** The standing rules and chat-box instructions for one room and one unit. */
function applyRules(unit: PlanUnit, room: Room, ctx: Context, mode: Mode, sharing: Stay[]): RuleOutcome {
  const out: RuleOutcome = { score: 0, reasons: [], warnings: [] };
  const office = unit.officeName;
  const label = `${room.building} ${room.roomNumber}`;
  /** soft: auto skips it, a user may still pick it with a warning. hard: nobody may pick it. */
  const fail = (why: string, hard = false): RuleOutcome => {
    if (mode === 'force' || (mode === 'manual' && !hard)) { out.warnings.push(why); out.score += 40; return out; }
    return { ...out, reject: why, hard };
  };
  const key = ruleRoomKey(room.building, room.roomNumber);
  const instructions = ctx.rules.instructions;
  const approvedByInstruction = instructions.some((i) => instructionApprovesRoom(i, room));

  // Chat-box instructions.
  const blocking = instructions.find((i) => instructionBlocksRoom(i, room));
  if (blocking && !approvedByInstruction) { const r = fail(`Your instruction: "${blocking.text}"`); if (r.reject) return r; }
  for (const i of instructions) {
    const inList = (i.rooms || []).some((r) => ruleRoomKey(r.building, r.roomNumber) === key);
    const inBuildings = (i.buildings || []).some((b) => lower(b) === lower(room.building));
    const mine = officeMatches(i.office, office);
    if (i.kind === 'reserve-rooms' && inList) {
      if (!mine) { const r = fail(`Reserved for ${i.office}`, true); if (r.reject) return r; }
      else { out.score -= 40; out.reasons.push(`Reserved for ${office}`); }
    }
    if (i.kind === 'office-only' && mine && !inBuildings) { const r = fail(`Your instruction: "${i.text}"`); if (r.reject) return r; }
    if (i.kind === 'office-avoid' && mine && inBuildings) { const r = fail(`Your instruction: "${i.text}"`); if (r.reject) return r; }
    if (i.kind === 'office-prefer' && mine) {
      if (inBuildings) { out.score -= 15; out.reasons.push(`Your instruction: ${office} in ${room.building}`); } else out.score += 10;
    }
  }

  // KUN HR: Badri 103, 104, 203, 204, 205 and 107 are theirs alone.
  const kun = isKunHr(office);
  if (isKunHrRoom(room)) {
    if (!kun) { const r = fail(`${label} is reserved for KUN HR`, true); if (r.reject) return r; }
    else {
      const pref = kunHrPreferredRooms(unit.tourPax || unit.pax);
      const small = pref.first.length === 1;
      if (pref.first.includes(room.roomNumber.toUpperCase())) { out.score -= 300; out.reasons.push(`KUN HR ${small ? 'small group' : 'group'} room`); }
      else { out.score -= 150; out.reasons.push('KUN HR reserved room'); }
      out.clubKunOnly = true;
      const g = unitGender(unit);
      if (g === 'M' || g === 'F') out.clubWith = g;
    }
  } else if (kun) {
    if (lower(room.building) === lower(KUN_HR_BUILDING)) out.score -= 40;
    out.warnings.push('KUN HR outside its reserved Badri rooms');
  }

  // Burhani 409, 410 and G2 stay empty unless someone approves them.
  if (isApprovalRoom(room)) {
    if (ctx.approved.has(key) || approvedByInstruction) out.reasons.push(`${label} approved for use`);
    else if (mode === 'auto') return { ...out, reject: `${label} is kept free: approval needed`, needsApproval: true };
    else { out.warnings.push(`${label} is kept free: approval needed`); out.needsApproval = true; }
  }

  // Saifee single-gender rooms, then Mohammedi (gents) and Badri (ladies).
  const g = genderRoomOf(room, ctx.reserved);
  const ug = unitGender(unit);
  const eligible = genderEligible(unit);
  if (g) {
    if (ug !== g && ug !== '') { const r = fail(`${label} is kept for ${genderWord(g)} only: gents and ladies never share it`, true); if (r.reject) return r; }
    if (sharing.some((s) => s.pax > 0 && s.gender !== g)) { const r = fail(`Gents and ladies never share ${label}`, true); if (r.reject) return r; }
    if (eligible) { out.score -= 200; out.reasons.push(`Saifee room kept for ${genderWord(g)}`); out.clubWith = g; }
    else { const r = fail(`${label} is kept for single ${genderWord(g)}`); if (r.reject) return r; }
  } else if (eligible && lower(room.building) === lower(GENDER_OVERFLOW[ug as 'M' | 'F'])) {
    // Outweighs any number of empty beds, so they come here (and are joined by others of their gender) before any ordinary room.
    out.score -= 120;
    out.reasons.push(`${room.building} takes ${genderWord(ug)} when Saifee's ${genderWord(ug)} rooms are full`);
    out.clubWith = ug as 'M' | 'F';
  } else if (!out.clubWith && sameGenderSharer(unit)) {
    // Any other room: families of one gender may share it to fill its beds; gents and ladies never mix.
    out.clubWith = ug as 'M' | 'F';
  }

  // Amatullah Aai Saheba Trust: Saifee, Badri, Mohammedi, Burhani, in that order.
  if (isAmatullah(office)) {
    const rank = AMATULLAH_VENUES.findIndex((v) => lower(v) === lower(room.building));
    out.score += 60 * (rank < 0 ? AMATULLAH_VENUES.length : rank);
    if (rank === 0) out.reasons.push('Amatullah Aai Saheba Trust: Saifee first');
  }
  return out;
}

/**
 * auto: what the planner may do on its own. manual: a room the user picks, which may also be shared with
 * another family of the same tour. force: anything, with warnings for what breaks the rules.
 */
type Mode = 'auto' | 'manual' | 'force';

function evaluate(unit: PlanUnit, room: Room, ctx: Context, mode: Mode = 'auto'): Evaluation {
  const key = roomKey(room.building, room.roomNumber);
  const reasons: string[] = [];
  const warnings: string[] = [];
  const reject = (why: string, extra: Partial<Evaluation> = {}): Evaluation => ({ ok: false, score: Infinity, freeBeds: 0, emptyBeds: 0, reasons, warnings, reject: why, ...extra });
  const force = mode === 'force';

  if (room.status === 'blocked' && !force) return reject(`Room is blocked${room.blockedReason ? `: ${room.blockedReason}` : ''}`);
  if (mode === 'auto' && ctx.options.buildings.length && !ctx.options.buildings.includes(room.building)) return reject('Building not selected');
  if (unit.starred && room.building !== STARRED_BUILDING) {
    if (mode === 'auto') return reject(`Starred zaereen stay in ${STARRED_BUILDING}`);
    warnings.push(`Starred: normally ${STARRED_BUILDING}`);
  }

  const stays = ctx.occupancy.stays(key).filter((s) => s.unitKey !== unit.key);
  const sharing = stays.filter((s) => overlaps(unit.arrivalDate, unit.departureDate, s.arrival, s.departure));
  const rule = applyRules(unit, room, ctx, mode, sharing);
  if (rule.reject) return reject(rule.reject, { hard: rule.hard, needsApproval: rule.needsApproval });
  warnings.push(...rule.warnings);
  let peak = 0;
  for (const n of nights(unit.arrivalDate, unit.departureDate)) {
    peak = Math.max(peak, sharing.filter((s) => covers(s.arrival, s.departure, n)).reduce((sum, s) => sum + s.pax, 0));
  }
  // Amatullah Aai Saheba Trust always uses the buffer beds.
  const limit = ctx.options.allowBuffer || isAmatullah(unit.officeName) ? maxBeds(room) : baseBeds(room);
  const freeBeds = Math.max(0, limit - peak);
  const after = peak + unit.pax;
  let score = rule.score;

  if (after > limit) {
    if (!force) return reject(peak ? `Only ${freeBeds} of ${limit} beds free` : `Room has ${limit} beds for ${unit.pax} pax`);
    warnings.push(`Over capacity: ${after} pax in ${limit} beds`);
    score += 50;
  }

  // Only one family shares a room. Sharing with another family is the user's call.
  const otherFamilies = sharing.filter((s) => !(s.tour === lower(unit.tourRefNo) && s.family === unit.familyKey));
  const sharesWith = [...new Set(otherFamilies.map((s) => s.label))].join(', ');
  // Same-gender zaereen may share a gender room, and KUN HR zaereen their reserved rooms, across families and tours.
  const clubbed = otherFamilies.length > 0 && !!rule.clubWith &&
    otherFamilies.every((s) => !s.starred && (s.pax === 0 || (s.gender === rule.clubWith && (!rule.clubKunOnly || isKunHr(s.office)))));
  if (clubbed) {
    reasons.push(rule.clubKunOnly ? `Shares with other KUN HR ${genderWord(rule.clubWith!)}` : `Shares with other ${genderWord(rule.clubWith!)} (same gender)`);
    // Among same-gender rooms that fit as well, those with the same surname or tour come first.
    const surnames = new Set(unit.members.map((m) => lower(surnameOf(m.name))).filter(Boolean));
    if (otherFamilies.some((s) => s.people?.some((p) => p.surname && surnames.has(p.surname)))) { score -= 3; reasons.push('Same surname'); }
    else if (otherFamilies.every((s) => s.tour === lower(unit.tourRefNo))) score -= 1;
  } else if (otherFamilies.length) {
    if (otherFamilies.some((s) => s.tour !== lower(unit.tourRefNo))) {
      if (!force) return reject('Occupied by another tour');
      warnings.push('Shares with another tour');
    } else if (mode === 'auto') {
      return reject(`${sharesWith} of this tour is there`);
    }
    score += 2;
    reasons.push(`Shares with ${sharesWith} (your choice)`);
  } else if (sharing.length) {
    score -= 4;
    reasons.push('Joins the rest of the family');
  }

  // Fit: avoid empty beds, use buffer beds only when needed.
  const base = baseBeds(room);
  const emptyBeds = Math.max(0, base - after);
  if (after <= base) {
    const empty = base - after;
    score += WEIGHT.emptyBed * empty;
    if (!otherFamilies.length || clubbed) reasons.push(empty === 0 ? `Exact fit: ${base} beds for ${after} pax` : `${after} pax in a ${base}-bed room`);
  } else {
    const buf = after - base;
    score += WEIGHT.bufferBed * buf;
    reasons.push(`${base}-bed room + ${buf} buffer bed${buf > 1 ? 's' : ''}`);
  }

  // Turnover timing on the arrival and departure days.
  for (const s of stays) {
    if (s.departure === unit.arrivalDate && s.departure !== s.arrival) {
      const t = checkTurnoverTimingConflict(s.departure, s.departureTime, unit.arrivalDate, unit.arrivalTime);
      if (t.isDepLaterThanArr) {
        score += 2 * t.diffHours;
        warnings.push(`Previous guests leave ${t.depTimeFormatted}, after this arrival at ${t.arrTimeFormatted}`);
      }
    }
    if (unit.departureDate === s.arrival && s.departure !== s.arrival) {
      const t = checkTurnoverTimingConflict(unit.departureDate, unit.departureTime, s.arrival, s.arrivalTime);
      if (t.isDepLaterThanArr) {
        score += 2 * t.diffHours;
        warnings.push(`Leaves ${t.depTimeFormatted}, after the next guests arrive at ${t.arrTimeFormatted}`);
      }
    }
  }

  // Building already chosen for these zaereen.
  if (unit.presetBuilding) {
    if (lower(unit.presetBuilding) === lower(room.building)) {
      score -= 10;
      reasons.push(`${room.building} was already chosen for them`);
    } else score += 4;
  }

  // Tour cohesion.
  const fp = ctx.footprint.get(lower(unit.tourRefNo));
  if (ctx.options.keepTourTogether && fp && fp.buildings.size) {
    if (fp.buildings.has(room.building)) {
      const floors = fp.floors.get(room.building) || [];
      const distance = floors.length ? Math.min(...floors.map((f) => Math.abs(f - (room.floor ?? 0)))) : 0;
      score += 0.6 * distance;
      reasons.push(distance === 0 ? `Same floor as the tour` : `Keeps the tour in ${room.building}`);
    } else {
      score += WEIGHT.newBuilding;
    }
  }

  if (unit.starred) {
    const remarks = [...new Set(unit.members.map((m) => m.remarks).filter(Boolean))].join('; ');
    reasons.push(`Starred: ${STARRED_BUILDING}${remarks ? `, check remarks: ${remarks}` : ''}`);
  }

  // Office habit learned from earlier allocations.
  if (ctx.options.followOfficeHabits) {
    const habits = ctx.patterns.officeHabits[unit.officeName];
    const source = habits || ctx.patterns.globalHabits;
    const best = Math.max(0.0001, ...Object.values(source));
    const share = source[bucketOf(room)] || 0;
    score += 8 * (1 - share / best);
    if (habits && share / best > 0.7) reasons.push(`${unit.officeName} usually stays in ${room.building} ${roomTier(room)} rooms (${Math.round(share * 100)}%)`);
    // Families of this size usually went to this building (e.g. 4–5 pax to Burhani, couples to Saifee).
    const bySize = ctx.patterns.sizeBuildingHabits[unit.pax >= 5 ? '5+' : String(Math.max(1, unit.pax))];
    if (bySize) {
      const top = Math.max(0.0001, ...Object.values(bySize));
      score += WEIGHT.sizeHabit * (1 - (bySize[room.building] || 0) / top);
    }
  }

  // Elderly guests: lower floors and western toilets.
  if (unit.members.some((m) => ageNum(m.age) >= 70)) {
    score += 0.4 * Math.max(0, room.floor ?? 0);
    if (/western/i.test(room.toiletType || '')) reasons.push('Western toilet for elderly');
    else score += 1.5;
  }

  if (unit.familyNote && !otherFamilies.length) reasons.push(unit.familyNote);
  reasons.unshift(...rule.reasons);
  return { ok: true, score, freeBeds, emptyBeds, reasons, warnings, needsApproval: rule.needsApproval };
}

function footprintFrom(reservations: Reservation[], rooms: Room[]) {
  const byKey = new Map(rooms.map((r) => [roomKey(r.building, r.roomNumber), r]));
  const fp = new Map<string, TourFootprint>();
  for (const r of byRoom(reservations)) {
    if (!r.roomNumber) continue;
    const room = byKey.get(roomKey(r.building, r.roomNumber));
    if (room) addFootprint(fp, lower(r.tourRefNo), room);
  }
  return fp;
}
function addFootprint(fp: Map<string, TourFootprint>, tour: string, room: Room) {
  const entry = fp.get(tour) || { buildings: new Map(), floors: new Map() };
  entry.buildings.set(room.building, (entry.buildings.get(room.building) || 0) + 1);
  entry.floors.set(room.building, [...(entry.floors.get(room.building) || []), room.floor ?? 0]);
  fp.set(tour, entry);
}

// ---------------------------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------------------------

export interface PlanInput {
  reservations: Reservation[];
  rooms: Room[];
  options: PlannerOptions;
  patterns?: LearnedPatterns;
  /** Units to plan; defaults to every stay that needs a room in the options' range. */
  units?: PlanUnit[];
  /** Units whose room the user already chose. */
  locked?: Record<string, PlanAssignment | null>;
  today?: string;
}

export function planAllocation(input: PlanInput): AllocationPlan {
  const { reservations, rooms, options } = input;
  const patterns = input.patterns || learnPatterns(reservations, rooms);
  const sorted = sortRooms(rooms);
  const inPlan = new Set<string>();
  const startUnits = input.units || collectUnits(reservations, options, input.today);
  startUnits.forEach((u) => u.members.forEach((m) => [m.id, ...(m.alsoIds || [])].forEach((id) => inPlan.add(id))));
  const existing = reservations.filter((r) => !inPlan.has(r.id));
  const ctx = makeContext(options, patterns, Occupancy.fromReservations(existing, rooms, familyGroups(reservations)), footprintFrom(existing, rooms), rooms);
  const byKey = new Map(rooms.map((r) => [roomKey(r.building, r.roomNumber), r]));
  const assignments: Record<string, PlanAssignment | null> = {};
  const unplaced: Record<string, string> = {};
  const units: PlanUnit[] = [];

  const place = (unit: PlanUnit, room: Room, a: PlanAssignment) => {
    ctx.occupancy.addUnit(roomKey(room.building, room.roomNumber), unit);
    addFootprint(ctx.footprint, lower(unit.tourRefNo), room);
    assignments[unit.key] = a;
  };

  // The user's choices go first, exactly as chosen.
  const queue: PlanUnit[] = [];
  for (const unit of startUnits) {
    if (unit.followRoom && input.locked?.[unit.key] === undefined) {
      units.push(unit);
      const room = byKey.get(roomKey(unit.followRoom.building, unit.followRoom.roomNumber));
      if (!room) { assignments[unit.key] = null; unplaced[unit.key] = 'Their other record\'s room is no longer in the inventory'; continue; }
      place(unit, room, { building: room.building, roomNumber: room.roomNumber, reasons: ['Already has this room on another record for this tour'], warnings: [] });
      continue;
    }
    const choice = input.locked?.[unit.key];
    if (choice === undefined) { queue.push(unit); continue; }
    units.push(unit);
    if (choice === null) { assignments[unit.key] = null; unplaced[unit.key] = LEFT_EMPTY; continue; }
    const room = byKey.get(roomKey(choice.building, choice.roomNumber));
    if (!room) { assignments[unit.key] = null; unplaced[unit.key] = 'Chosen room is no longer in the inventory'; continue; }
    const ev = evaluate(unit, room, ctx, 'force');
    place(unit, room, { building: room.building, roomNumber: room.roomNumber, reasons: choice.reasons.length ? choice.reasons : ['Chosen by you'], warnings: ev.warnings, locked: true, ...(choice.override ? { override: choice.override } : {}) });
  }

  // Starred zaereen first, so Burhani still has room for them. Then earliest arrivals; within a day,
  // bigger tours first; within a tour, the biggest families, so smaller ones fill the remaining rooms.
  const tourSize = new Map<string, number>();
  for (const u of queue) tourSize.set(lower(u.tourRefNo), (tourSize.get(lower(u.tourRefNo)) || 0) + u.pax);
  const tourStart = new Map<string, string>();
  for (const u of queue) {
    const t = lower(u.tourRefNo);
    if (!tourStart.has(t) || u.arrivalDate < tourStart.get(t)!) tourStart.set(t, u.arrivalDate);
  }
  queue.sort((a, b) =>
    Number(b.starred) - Number(a.starred) ||
    tourStart.get(lower(a.tourRefNo))!.localeCompare(tourStart.get(lower(b.tourRefNo))!) ||
    (tourSize.get(lower(b.tourRefNo))! - tourSize.get(lower(a.tourRefNo))!) ||
    lower(a.tourRefNo).localeCompare(lower(b.tourRefNo)) ||
    b.pax - a.pax || a.arrivalDate.localeCompare(b.arrivalDate) || a.key.localeCompare(b.key));

  const roomOfUnit = new Map<string, Room>();
  const placedUnits = new Map<string, PlanUnit>();
  const userChosen = new Set(Object.keys(input.locked || {}));
  const bestRoom = (unit: PlanUnit, skip?: string) => {
    let best: { room: Room; ev: Evaluation } | null = null;
    let lastReject = '';
    for (const room of sorted) {
      if (skip && roomKey(room.building, room.roomNumber) === skip) continue;
      const ev = evaluate(unit, room, ctx);
      if (!ev.ok) { lastReject = ev.reject || lastReject; continue; }
      if (!best || ev.score < best.ev.score) best = { room, ev };
    }
    return { best, lastReject };
  };
  const placeBest = (unit: PlanUnit, room: Room, ev: Evaluation, extra: string[] = []) => {
    const reasons = [...extra, ...new Set(ev.reasons)];
    if (unit.splitFrom && !unit.userSplit) reasons.unshift('Family split: no single free room fits everyone');
    if (unit.members.some((m) => m.alsoIds?.length)) reasons.push('Listed twice on this tour: both records get this room');
    place(unit, room, { building: room.building, roomNumber: room.roomNumber, reasons, warnings: ev.warnings });
    roomOfUnit.set(unit.key, room);
    placedUnits.set(unit.key, unit);
  };
  const unplace = (unit: PlanUnit) => {
    const room = roomOfUnit.get(unit.key)!;
    ctx.occupancy.removeUnit(roomKey(room.building, room.roomNumber), unit.key);
    roomOfUnit.delete(unit.key);
    placedUnits.delete(unit.key);
    delete assignments[unit.key];
  };

  /**
   * Fill the gaps: when nothing is free for a family, move up to two families the planner placed
   * earlier to other free rooms, if that frees a room that fits. Saved allocations and the user's
   * choices never move. Limited in time so a full week can't stall the screen.
   */
  const deadline = Date.now() + 1000;
  const relocate = (unit: PlanUnit): boolean => {
    if (!unit.pax) return false;
    const candidates = sorted
      .filter((r) => r.status !== 'blocked' && (options.allowBuffer ? maxBeds(r) : baseBeds(r)) >= unit.pax)
      .filter((r) => !unit.starred || r.building === STARRED_BUILDING)
      .filter((r) => !options.buildings.length || options.buildings.includes(r.building))
      .sort((a, b) => maxBeds(a) - maxBeds(b));
    for (const room of candidates) {
      if (Date.now() > deadline) return false;
      const key = roomKey(room.building, room.roomNumber);
      const overlapping = ctx.occupancy.stays(key).filter((s) => overlaps(unit.arrivalDate, unit.departureDate, s.arrival, s.departure));
      if (!overlapping.length || overlapping.length > 2) continue;
      const blockers = overlapping.map((s) => (s.unitKey ? placedUnits.get(s.unitKey) : undefined));
      if (blockers.some((b) => !b || userChosen.has(b.key) || b.followRoom)) continue;
      const moving = blockers as PlanUnit[];
      const before = moving.map((b) => ({ unit: b, room: roomOfUnit.get(b.key)!, a: assignments[b.key]! }));
      moving.forEach(unplace);
      const fit = evaluate(unit, room, ctx);
      if (fit.ok) {
        placeBest(unit, room, fit);
        const moved: PlanUnit[] = [];
        let ok = true;
        for (const b of moving) {
          const { best } = bestRoom(b, key);
          if (!best) { ok = false; break; }
          placeBest(b, best.room, best.ev, ['Moved to make room for another family']);
          moved.push(b);
        }
        if (ok) return true;
        moved.forEach(unplace);
        unplace(unit);
      }
      for (const { unit: b, room: r, a } of before) {
        place(b, r, a);
        roomOfUnit.set(b.key, r);
        placedUnits.set(b.key, b);
      }
    }
    return false;
  };

  /**
   * Tries an even split and a split sized to each room size, places both parts as a test, and keeps the
   * split whose rooms leave the fewest empty beds (a part that finds no room counts heavily against it).
   */
  const bestSplit = (unit: PlanUnit): PlanUnit[] => {
    const beds = unit.members.filter((m) => !m.infant).length;
    const sizes = new Set<number>([Math.ceil(beds / 2)]);
    for (const r of sorted) {
      if (r.status === 'blocked') continue;
      for (const s of [baseBeds(r), options.allowBuffer ? maxBeds(r) : 0]) if (s >= 1 && s < beds) sizes.add(s);
    }
    let best: { parts: PlanUnit[]; cost: number } | null = null;
    for (const size of sizes) {
      const parts = splitUnit(unit, 2, size);
      if (parts.length < 2) continue;
      const trial: { room: string; key: string }[] = [];
      let cost = 0;
      for (const part of parts) {
        const found = bestRoom(part).best;
        if (!found) { cost += 1000 * Math.max(1, part.pax); continue; }
        cost += found.ev.score;
        const room = roomKey(found.room.building, found.room.roomNumber);
        ctx.occupancy.addUnit(room, part);
        trial.push({ room, key: part.key });
      }
      trial.forEach((t) => ctx.occupancy.removeUnit(t.room, t.key));
      if (!best || cost < best.cost) best = { parts, cost };
    }
    return best?.parts || splitUnit(unit);
  };

  const planUnit = (unit: PlanUnit, depth = 0): void => {
    const { best, lastReject } = bestRoom(unit);
    const largestRoom = Math.max(0, ...sorted.filter((r) => r.status !== 'blocked').map((r) => (options.allowBuffer ? maxBeds(r) : baseBeds(r))));
    if (!best && unit.pax <= largestRoom && relocate(unit)) { units.push(unit); return; }
    // Only a family that no free room can hold is split, into the two parts that leave the fewest empty beds.
    const tooBig = unit.pax > largestRoom;
    if ((!best || tooBig) && unit.members.filter((m) => !m.infant).length > 1 && depth < 4) {
      const from = units.length;
      for (const part of bestSplit(unit)) planUnit(part, depth + 1);
      const parts = units.slice(from);
      if (parts.some((p) => assignments[p.key])) return;
      // No part found a room: keep the family as one row, so it can be shifted A→B in one go.
      units.splice(from);
      for (const p of parts) { delete assignments[p.key]; delete unplaced[p.key]; }
      units.push(unit);
      assignments[unit.key] = null;
      unplaced[unit.key] = unit.pax > largestRoom ? `No free rooms for ${unit.pax} pax from ${unit.arrivalDate} to ${unit.departureDate}`
        : `No free room for ${unit.pax} pax from ${unit.arrivalDate} to ${unit.departureDate}`;
      return;
    }
    units.push(unit);
    if (!best) {
      assignments[unit.key] = null;
      unplaced[unit.key] = unit.pax > largestRoom
        ? `No room has ${unit.pax} beds`
        : unit.starred && lastReject.startsWith('Starred')
          ? `No free ${STARRED_BUILDING} room from ${unit.arrivalDate} to ${unit.departureDate}`
          : `No free room for ${unit.pax} pax from ${unit.arrivalDate} to ${unit.departureDate}`;
      return;
    }
    placeBest(unit, best.room, best.ev);
  };

  /**
   * Amatullah Aai Saheba Trust: no family numbers, so zaereen are grouped by surname and packed into rooms up to
   * the last bed including buffer, venue by venue (Saifee, Badri, Mohammedi, Burhani). A venue is only left
   * when none of its rooms can take anyone else. Different surnames share a room only to fill it, and then
   * only gents with gents and ladies with ladies.
   */
  const resById = new Map(reservations.map((r) => [r.id, r]));
  const packAmatullah = (bundle: PlanUnit[]) => {
    const first = bundle[0];
    const tour = lower(first.tourRefNo);
    const start = bundle.map((u) => u.arrivalDate).sort()[0];
    const end = bundle.map((u) => u.departureDate).sort().reverse()[0];
    type Person = { m: PlanMember; surname: string; hof: string; gender: string; bed: number };
    const people: Person[] = bundle.flatMap((u) => u.members).map((m) => ({
      m, surname: lower(surnameOf(m.name)), hof: lower(m.hofId || resById.get(m.id)?.hofId), gender: m.infant ? '' : genderLetter(m.gender), bed: m.infant ? 0 : 1,
    }));
    // Surname groups. A surname shared by several households with both genders is split by household (HOF).
    const bySurname = new Map<string, Person[]>();
    for (const p of people) bySurname.set(p.surname, [...(bySurname.get(p.surname) || []), p]);
    let groups: Person[][] = [];
    for (const list of bySurname.values()) {
      const genders = new Set(list.map((p) => p.gender).filter(Boolean));
      const hofs = new Set(list.map((p) => p.hof).filter(Boolean));
      if (genders.size > 1 && hofs.size > 1) {
        const byHof = new Map<string, Person[]>();
        for (const p of list) byHof.set(p.hof || p.m.id, [...(byHof.get(p.hof || p.m.id) || []), p]);
        groups.push(...byHof.values());
      } else groups.push(list);
    }
    const beds = (g: Person[]) => g.reduce((n, p) => n + p.bed, 0);
    type Who = { gender: string; surname: string; hof: string };
    const together = (a: Who, b: Who) => !a.gender || !b.gender || a.gender === b.gender || (a.surname === b.surname && (a.hof === b.hof || !a.hof || !b.hof));

    const stub: PlanUnit = { ...first, key: `ama-probe|${tour}`, members: [], pax: 1, arrivalDate: start, departureDate: end, familyKey: `ama-probe|${tour}`, starred: false };
    const unitsBefore = units.length;
    for (const venue of AMATULLAH_VENUES) {
      if (!groups.length) break;
      // Rooms of this venue that the rules allow, empty on these dates or shared only with this tour.
      const slots = sorted.filter((room) => lower(room.building) === lower(venue)).flatMap((room) => {
        if (room.status === 'blocked' || (options.buildings.length && !options.buildings.includes(room.building))) return [];
        const k = roomKey(room.building, room.roomNumber);
        const sharing = ctx.occupancy.stays(k).filter((s) => overlaps(start, end, s.arrival, s.departure));
        if (sharing.some((s) => s.tour !== tour)) return [];
        if (applyRules(stub, room, ctx, 'auto', sharing).reject) return [];
        let peak = 0;
        for (const n of nights(start, end)) peak = Math.max(peak, sharing.filter((s) => covers(s.arrival, s.departure, n)).reduce((sum, s) => sum + s.pax, 0));
        const free = maxBeds(room) - peak;
        if (free <= 0) return [];
        return [{ room, free, present: sharing.flatMap((s) => s.people || []) as Who[], placed: [] as Person[] }];
      });
      type Slot = (typeof slots)[number];
      const fill = (mixFirst: boolean) => {
        const trial: Slot[] = slots.map((sl) => ({ ...sl, placed: [] as Person[] }));
        const fits = (slot: Slot, g: Person[], mixing: boolean) => {
          if (beds(g) > slot.free) return false;
          const inRoom: Who[] = [...slot.present, ...slot.placed];
          if (!mixing && inRoom.some((p) => !g.some((q) => q.surname === p.surname))) return false;
          return inRoom.every((p) => g.every((q) => together(p, q)));
        };
        const put = (slot: Slot, g: Person[]) => { slot.placed.push(...g); slot.free -= beds(g); };
        const bestSlot = (g: Person[], mixing: boolean) => trial
          .filter((sl) => fits(sl, g, mixing))
          .sort((a, b) => (a.free - beds(g)) - (b.free - beds(g)) ||
            Number(b.placed.some((p) => g.some((q) => q.surname === p.surname))) - Number(a.placed.some((p) => g.some((q) => q.surname === p.surname))))[0];
        const left: Person[][] = [];
        // 1. Whole surname groups, biggest first, in the room they fill best: in rooms of their own, or (when that
        //    leaves people without a bed) sharing with the same gender from the start.
        for (const g of [...groups].sort((a, b) => beds(b) - beds(a))) {
          const slot = bestSlot(g, mixFirst);
          if (slot) put(slot, g); else left.push(g);
        }
        // 2. Fill the beds that are left: whole groups, then by gender, then one by one.
        const rest: Person[][] = [];
        for (const g of left) {
          const slot = bestSlot(g, true);
          if (slot) { put(slot, g); continue; }
          const parts = [g.filter((p) => p.gender === 'M'), g.filter((p) => p.gender !== 'M')].filter((x) => x.length);
          for (const part of parts) {
            const sl = parts.length > 1 ? bestSlot(part, true) : undefined;
            if (sl) { put(sl, part); continue; }
            // Infants go with a woman of their family.
            const adults = part.filter((p) => p.bed);
            const infants = part.filter((p) => !p.bed);
            const unplacedPart: Person[] = [];
            for (const p of adults) {
              const one = bestSlot([p], true);
              if (one) put(one, [p]); else unplacedPart.push(p);
            }
            for (const inf of infants) {
              const host = trial.find((sl2) => sl2.placed.some((p) => p.surname === inf.surname && p.gender === 'F')) ||
                trial.find((sl2) => sl2.placed.some((p) => p.surname === inf.surname));
              if (host) host.placed.push(inf); else unplacedPart.push(inf);
            }
            if (unplacedPart.length) rest.push(unplacedPart);
          }
        }
        const mixedRooms = trial.filter((sl) => new Set(sl.placed.map((p) => p.surname)).size > 1).length;
        return { trial, rest, waiting: rest.reduce((n2, g) => n2 + g.length, 0), mixedRooms };
      };
      // Surnames stay apart unless mixing them gives more zaereen a bed in this venue.
      const apart = fill(false);
      const mixed = apart.waiting ? fill(true) : apart;
      const chosen = mixed.waiting < apart.waiting ? mixed : apart;
      groups = chosen.rest;
      for (const slot of chosen.trial) {
        if (!slot.placed.length) continue;
        const room = slot.room;
        const k = roomKey(room.building, room.roomNumber);
        const counts = new Map<string, number>();
        for (const p of slot.placed) counts.set(surnameOf(p.m.name), (counts.get(surnameOf(p.m.name)) || 0) + 1);
        const surnames = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([n, c]) => `${n}${c > 1 ? ` (${c})` : ''}`);
        const pax = beds(slot.placed);
        const used = maxBeds(room) - slot.free;
        const unit: PlanUnit = {
          ...first,
          key: `ama|${tour}|${start}|${end}|${k}`,
          family: surnames.length <= 3 ? surnames.join(', ') : `${surnames.slice(0, 2).join(', ')} +${surnames.length - 2}`,
          familyKey: `ama|${k}`,
          familyNote: 'Amatullah Aai Saheba Trust: grouped by surname',
          arrivalDate: start, departureDate: end,
          members: slot.placed.map((p) => p.m),
          pax, starred: false, packed: true, splitFrom: undefined, presetBuilding: undefined,
        };
        units.push(unit);
        const venueRank = AMATULLAH_VENUES.findIndex((v) => lower(v) === lower(room.building)) + 1;
        const reasons = [
          `Amatullah Aai Saheba Trust: ${room.building} (venue ${venueRank} of ${AMATULLAH_VENUES.length})`,
          counts.size > 1 ? `Surnames ${surnames.join(', ')} share to fill the room` : `Surname ${surnames[0]} together`,
          `${used} of ${maxBeds(room)} beds used, buffer included`,
        ];
        place(unit, room, { building: room.building, roomNumber: room.roomNumber, reasons, warnings: [] });
      }
    }
    // Nobody could take them in any venue.
    for (const g of groups) {
      const unit: PlanUnit = {
        ...first, key: `ama|${tour}|${start}|${end}|left|${g[0].m.id}`,
        family: surnameOf(g[0].m.name), familyKey: `ama|left|${g[0].m.id}`, familyNote: 'Amatullah Aai Saheba Trust: grouped by surname',
        arrivalDate: start, departureDate: end, members: g.map((p) => p.m), pax: beds(g), starred: false, packed: true,
      };
      units.push(unit);
      assignments[unit.key] = null;
      unplaced[unit.key] = `No free bed in ${AMATULLAH_VENUES.join(', ')} from ${start} to ${end}`;
    }
    return units.length - unitsBefore;
  };

  const bundleKey = (u: PlanUnit) => [lower(u.tourRefNo), u.arrivalDate, u.departureDate].join('|');
  const packable = (u: PlanUnit) => isAmatullah(u.officeName) && !u.starred && !u.userSplit && !u.followRoom;
  const packed = new Set<string>();
  for (const unit of queue) {
    if (packable(unit)) {
      const k = bundleKey(unit);
      if (!packed.has(k)) {
        packed.add(k);
        packAmatullah(queue.filter((u) => packable(u) && bundleKey(u) === k));
      }
      continue;
    }
    planUnit(unit);
  }
  // A unit can lose its room to a relocation and get a new one; assignments always holds the latest.
  for (const u of units) if (assignments[u.key] === undefined) { assignments[u.key] = null; unplaced[u.key] ||= 'No free room'; }
  for (const u of units) if (assignments[u.key]) delete unplaced[u.key];

  // Reserved rooms (Burhani 409, 410, G2) that would give a room to someone still waiting, once approved.
  const approvalNeeded: NonNullable<AllocationPlan['approvalNeeded']> = [];
  const waiting = units.filter((u) => !assignments[u.key] && unplaced[u.key] !== LEFT_EMPTY && !u.followRoom);
  if (waiting.length) {
    for (const room of sorted.filter((r) => isApprovalRoom(r) && !ctx.approved.has(roomKey(r.building, r.roomNumber)))) {
      const k = roomKey(room.building, room.roomNumber);
      ctx.approved.add(k);
      const fit = waiting.filter((u) => evaluate(u, room, ctx).ok);
      ctx.approved.delete(k);
      if (fit.length) approvalNeeded.push({ building: room.building, roomNumber: room.roomNumber, unitKeys: fit.map((u) => u.key), people: fit.reduce((n, u) => n + u.members.length, 0) });
    }
  }

  // Keep the screen order stable: by tour, then family.
  units.sort((a, b) => tourStart.get(lower(a.tourRefNo))?.localeCompare(tourStart.get(lower(b.tourRefNo)) || '') ||
    lower(a.tourRefNo).localeCompare(lower(b.tourRefNo)) ||
    a.family.localeCompare(b.family, undefined, { numeric: true }) || a.key.localeCompare(b.key));
  return { generatedAt: new Date().toISOString(), options, units, assignments, unplaced, ...(approvalNeeded.length ? { approvalNeeded } : {}) };
}

// ---------------------------------------------------------------------------------------------
// Editing support
// ---------------------------------------------------------------------------------------------

/**
 * Refresh after manual changes: keeps every room the user chose, every family left without a room on
 * purpose and every split the user made, then re-fits everyone else (including anyone new in the date
 * range) around them, using freed space as well as it can.
 */
export function refreshPlan(plan: AllocationPlan, input: Omit<PlanInput, 'units' | 'locked'>): AllocationPlan {
  const locked: Record<string, PlanAssignment | null> = {};
  const kept: PlanUnit[] = [];
  // A family already in a room the user put someone else into stays there too.
  const chosen = plan.units.filter((u) => plan.assignments[u.key]?.locked);
  const anchored = new Set(plan.units.filter((u) => {
    const a = plan.assignments[u.key];
    return a && !a.locked && chosen.some((c) => {
      const b = plan.assignments[c.key]!;
      return roomKey(a.building, a.roomNumber) === roomKey(b.building, b.roomNumber) &&
        overlaps(u.arrivalDate, u.departureDate, c.arrivalDate, c.departureDate);
    });
  }).map((u) => u.key));
  for (const u of plan.units) {
    const a = plan.assignments[u.key];
    if (a && anchored.has(u.key)) locked[u.key] = { ...a, reasons: ['Kept: you placed another family in this room'], locked: true };
    else if (a?.locked) locked[u.key] = a;
    else if (!a && plan.unplaced[u.key] === LEFT_EMPTY) locked[u.key] = null;
    else if (!u.userSplit) continue;
    kept.push(u);
  }
  const keptIds = new Set(kept.flatMap(memberIds));
  const fresh = collectUnits(input.reservations, input.options, input.today).flatMap((u) => {
    const members = u.members.filter((m) => !keptIds.has(m.id));
    if (!members.length) return [];
    return [members.length === u.members.length ? u : { ...u, members, pax: members.filter((m) => !m.infant).length }];
  });
  return planAllocation({ ...input, units: [...kept, ...fresh], locked });
}

export const LEFT_EMPTY = 'Left without a room';

export const memberIds = (unit: PlanUnit) => unit.members.flatMap((m) => [m.id, ...(m.alsoIds || [])]);

function contextWithout(plan: AllocationPlan, reservations: Reservation[], rooms: Room[], patterns: LearnedPatterns, exclude?: string): Context {
  const inPlan = new Set(plan.units.flatMap(memberIds));
  const existing = reservations.filter((r) => !inPlan.has(r.id));
  const occupancy = Occupancy.fromReservations(existing, rooms, familyGroups(reservations));
  const footprint = footprintFrom(existing, rooms);
  const byKey = new Map(rooms.map((r) => [roomKey(r.building, r.roomNumber), r]));
  for (const u of plan.units) {
    const a = plan.assignments[u.key];
    if (!a || u.key === exclude) continue;
    const room = byKey.get(roomKey(a.building, a.roomNumber));
    if (!room) continue;
    occupancy.addUnit(roomKey(room.building, room.roomNumber), u);
    addFootprint(footprint, lower(u.tourRefNo), room);
  }
  return makeContext(plan.options, patterns, occupancy, footprint, rooms);
}

/** Every room for one unit, best first, given the rest of the plan. */
export function roomOptionsFor(unit: PlanUnit, plan: AllocationPlan, reservations: Reservation[], rooms: Room[], patterns: LearnedPatterns): RoomOption[] {
  const ctx = contextWithout(plan, reservations, rooms, patterns, unit.key);
  const rank = { free: 0, share: 1, unsuitable: 2 } as const;
  return sortRooms(rooms)
    .map((room): RoomOption => {
      const auto = evaluate(unit, room, ctx);
      if (auto.ok) return { room, kind: 'free', score: auto.score, freeBeds: auto.freeBeds, note: `${auto.freeBeds} free` };
      const manual = evaluate(unit, room, ctx, 'manual');
      if (!manual.ok && manual.hard) return { room, kind: 'unsuitable', score: Infinity, freeBeds: 0, note: manual.reject || 'Not allowed', blocked: true };
      if (manual.needsApproval) return { room, kind: 'unsuitable', score: manual.ok ? manual.score : Infinity, freeBeds: manual.freeBeds, note: manual.ok ? `Needs approval · ${manual.freeBeds} free` : manual.reject || 'Needs approval', needsApproval: true };
      if (manual.ok && !manual.warnings.length) {
        const shared = manual.reasons.find((r) => r.startsWith('Shares with'))?.replace(' (your choice)', '').replace('Shares with', 'Share with');
        return { room, kind: 'share', score: manual.score, freeBeds: manual.freeBeds, note: shared ? `${shared} · ${manual.freeBeds} free` : `${manual.freeBeds} free` };
      }
      return { room, kind: 'unsuitable', score: auto.score, freeBeds: 0, note: manual.ok ? manual.warnings[0] : manual.reject || auto.reject || 'Not available' };
    })
    .sort((a, b) => rank[a.kind] - rank[b.kind] || Number(!!a.blocked) - Number(!!b.blocked) || a.score - b.score);
}

/**
 * The allocation rules choosing `room` for `unit` would break, given the rest of the plan. Empty when the planner
 * itself could pick it. The Admin may still choose it after a warning prompt.
 */
export function manualOverrideWarnings(unit: PlanUnit, room: Room, plan: AllocationPlan, reservations: Reservation[], rooms: Room[], patterns: LearnedPatterns): string[] {
  const ctx = contextWithout(plan, reservations, rooms, patterns, unit.key);
  const forced = evaluate(unit, room, ctx, 'force');
  const strict = evaluate(unit, room, ctx, 'manual');
  const out = [...forced.warnings];
  if (room.status === 'blocked') out.unshift(`Room is blocked${room.blockedReason ? `: ${room.blockedReason}` : ''}`);
  if (!strict.ok && strict.reject && !out.length) out.push(strict.reject);
  return [...new Set(out)];
}

/** Recomputes every assigned unit's warnings against the whole plan, after the user changed it. */
export function revalidatePlan(plan: AllocationPlan, reservations: Reservation[], rooms: Room[], patterns: LearnedPatterns): AllocationPlan {
  const byKey = new Map(rooms.map((r) => [roomKey(r.building, r.roomNumber), r]));
  const ctx = contextWithout(plan, reservations, rooms, patterns);
  const assignments: Record<string, PlanAssignment | null> = {};
  for (const u of plan.units) {
    const a = plan.assignments[u.key];
    if (!a) { assignments[u.key] = a ?? null; continue; }
    // A follower is already in that room on its other record; nothing new to check.
    if (u.followRoom && a.building === u.followRoom.building && a.roomNumber === u.followRoom.roomNumber) { assignments[u.key] = a; continue; }
    const room = byKey.get(roomKey(a.building, a.roomNumber));
    if (!room) { assignments[u.key] = { ...a, warnings: ['Room is no longer in the inventory'] }; continue; }
    // evaluate() ignores the unit's own stay, so the shared context can be used as is.
    const ev = evaluate(u, room, ctx, 'force');
    const strict = evaluate(u, room, ctx, 'manual');
    const warnings = [...ev.warnings];
    if (!strict.ok && strict.reject && !warnings.length) warnings.push(strict.reject);
    assignments[u.key] = { ...a, warnings: [...new Set(warnings)] };
  }
  return { ...plan, assignments };
}

/**
 * Regular beds the plan leaves empty: for each room it uses, the beds its planned family does not fill.
 * Zaereen already saved in that room on those dates count as filling their beds.
 */
export function planEmptyBeds(plan: AllocationPlan, rooms: Room[], reservations: Reservation[] = []) {
  const byKey = new Map(rooms.map((r) => [roomKey(r.building, r.roomNumber), r]));
  const inPlan = new Set(plan.units.flatMap(memberIds));
  const stays = new Map<string, { start: string; end: string; pax: number }[]>();
  for (const u of plan.units) {
    const a = plan.assignments[u.key];
    if (!a || u.followRoom) continue;
    const k = roomKey(a.building, a.roomNumber);
    stays.set(k, [...(stays.get(k) || []), { start: u.arrivalDate, end: u.departureDate, pax: u.pax }]);
  }
  let empty = 0;
  for (const [k, list] of stays) {
    const room = byKey.get(k);
    if (!room) continue;
    const saved = byRoom(reservations).filter((r) => !inPlan.has(r.id) && r.roomNumber && roomKey(r.building, r.roomNumber) === k);
    // Count each arrival night once: the planned family's first night in the room.
    for (const night of new Set(list.map((x) => x.start))) {
      const planned = list.filter((x) => covers(x.start, x.end, night)).reduce((sum, x) => sum + x.pax, 0);
      const already = saved.filter((r) => covers(day(r.arrivalDate), day(r.departureDate) || day(r.arrivalDate), night))
        .reduce((sum, r) => sum + getReservationEffectivePax(r), 0);
      empty += Math.max(0, baseBeds(room) - planned - already);
    }
  }
  return empty;
}

/** Totals for the summary row. */
export function planSummary(plan: AllocationPlan) {
  const assigned = plan.units.filter((u) => plan.assignments[u.key]);
  const rooms = new Set(assigned.map((u) => roomKey(plan.assignments[u.key]!.building, plan.assignments[u.key]!.roomNumber)));
  const zaereen = plan.units.reduce((s, u) => s + u.members.length, 0);
  const placed = assigned.reduce((s, u) => s + u.members.length, 0);
  const warnings = assigned.filter((u) => plan.assignments[u.key]!.warnings.length).length;
  const starred = plan.units.reduce((s, u) => s + u.members.filter((m) => m.starred).length, 0);
  const buildings: Record<string, number> = {};
  for (const u of assigned) buildings[plan.assignments[u.key]!.building] = (buildings[plan.assignments[u.key]!.building] || 0) + u.members.length;
  return { zaereen, placed, unplaced: zaereen - placed, rooms: rooms.size, warnings, starred, tours: new Set(plan.units.map((u) => lower(u.tourRefNo))).size, buildings };
}

/** Beds in use per night (saved allocations plus the plan) against total beds. */
export function nightlyLoad(plan: AllocationPlan, reservations: Reservation[], rooms: Room[], from: string, to: string) {
  const open = rooms.filter((r) => r.status !== 'blocked');
  const beds = open.reduce((s, r) => s + baseBeds(r), 0);
  const inPlan = new Set(plan.units.flatMap(memberIds));
  const known = new Set(rooms.map((r) => roomKey(r.building, r.roomNumber)));
  const out: { date: string; saved: number; planned: number; waiting: number; beds: number }[] = [];
  for (let d = from; d <= to && out.length < 62; d = addDays(d, 1)) {
    let saved = 0;
    for (const r of byRoom(reservations)) {
      if (inPlan.has(r.id) || !r.roomNumber || !known.has(roomKey(r.building, r.roomNumber))) continue;
      if (covers(day(r.arrivalDate), day(r.departureDate) || day(r.arrivalDate), d)) saved += getReservationEffectivePax(r);
    }
    let planned = 0;
    let waiting = 0;
    for (const u of plan.units) {
      if (!covers(u.arrivalDate, u.departureDate, d)) continue;
      if (plan.assignments[u.key]) planned += u.pax;
      else waiting += u.pax;
    }
    out.push({ date: d, saved, planned, waiting, beds });
  }
  return out;
}

export const DEFAULT_PLANNER_OPTIONS = (today = baghdadToday()): PlannerOptions => ({
  fromDate: today,
  toDate: addDays(today, 14),
  allowBuffer: true,
  keepTourTogether: true,
  followOfficeHabits: true,
  includeArrived: false,
  buildings: [],
});
