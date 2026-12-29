import type { Reservation, Room } from '../types';
import { normalizeDate } from './excelService';
import { getCanonicalRoomKey, getDistinctBuildings, normalizeBuildingName, normalizeRoomNumber } from './storage';
import { getReservationEffectivePax } from '../utils/turnoverTiming';
import { byRoom } from './roomPeriods';
import { departurePoint } from './stayTimes';

/**
 * Room allocation report: every building, every room, who is in it.
 *
 * The building list comes from the room inventory and the allocations themselves,
 * so a building added to the system shows up here without any further change.
 */

export type AllocationScope = 'on_date' | 'from_date';

export type RoomAllocationStatus = 'Occupied' | 'Part occupied' | 'Vacant' | 'Blocked' | 'Not in inventory';

export interface AllocationOccupant {
  id: string;
  name: string;
  itsId: string;
  gender: string;
  age: string;
  family: string;
  tourId: string;
  officeName: string;
  groupLeadName: string;
  arrivalDate: string;
  arrivalTime: string;
  departureDate: string;
  /** Where they depart from and when (see departurePoint). */
  departureTime: string;
  pax: number;
  /** True when this zair is in the room on the report date (false: a later stay, in the "from date" scope). */
  onDate: boolean;
}

export interface RoomAllocationRow {
  building: string;
  roomNumber: string;
  floor: number;
  floorLabel: string;
  category: string;
  /** Guests the room sleeps. */
  capacity: number;
  /** Extra guests allowed over capacity. */
  buffer: number;
  /** Pax in the room on the report date (infants under 3 are not counted). */
  pax: number;
  /** Beds still free on the report date (never below 0). */
  vacant: number;
  status: RoomAllocationStatus;
  blockedReason: string;
  occupants: AllocationOccupant[];
  tourIds: string[];
}

export interface BuildingStats {
  rooms: number;
  occupied: number;
  partOccupied: number;
  vacant: number;
  blocked: number;
  capacity: number;
  pax: number;
  vacantBeds: number;
  zaereen: number;
  tours: number;
}

export interface BuildingAllocation {
  building: string;
  rows: RoomAllocationRow[];
  stats: BuildingStats;
}

export interface RoomAllocationReport {
  date: string;
  scope: AllocationScope;
  /** 'ALL' or the one building the report was made for. */
  buildingFilter: string;
  buildings: BuildingAllocation[];
  totals: BuildingStats;
}

/** Tour IDs read better without the "NKERP/TOUR/" prefix on paper. */
export function shortTourId(value?: string): string {
  return String(value || '').trim().replace(/^NKERP\/TOUR\//i, '');
}

const arrivalOf = (r: Reservation) => normalizeDate(r.arrivalDate || r.arrivalDateTime || r.rawArrivalStr);
const departureOf = (r: Reservation) => normalizeDate(r.departureDate || r.departureDateTime || r.rawDepartureStr);

/** In the room on the night of `date`; a same-day stay (arrives and leaves that day) also counts. */
export function isStayingOn(r: Reservation, date: string): boolean {
  const arr = arrivalOf(r);
  const dep = departureOf(r);
  if (!arr) return false;
  if (arr > date) return false;
  if (!dep) return true;
  return dep > date || (dep === date && arr === date);
}

/** Has a stay that is not over by `date` (staying that night, or arriving later). */
function isCurrentOrUpcoming(r: Reservation, date: string): boolean {
  if (isStayingOn(r, date)) return true;
  const arr = arrivalOf(r);
  return !!arr && arr > date;
}

/**
 * Every building the report covers: the inventory's buildings (core buildings first,
 * then any added ones) plus any building an allocation names that has no rooms yet.
 * A core building with no rooms and no allocations is left out.
 */
export function reportBuildings(rooms: Room[], reservations: Reservation[]): string[] {
  const withRooms = new Set(rooms.map((r) => normalizeBuildingName(r.building).toLowerCase()).filter(Boolean));
  const list = getDistinctBuildings(rooms).filter((b) => withRooms.has(b.toLowerCase()));
  const seen = new Set(list.map((b) => b.toLowerCase()));
  for (const r of reservations) {
    const b = normalizeBuildingName(r.building);
    if (!b || !normalizeRoomNumber(r.roomNumber)) continue;
    if (!seen.has(b.toLowerCase())) {
      seen.add(b.toLowerCase());
      list.push(b);
    }
  }
  return list;
}

const compareRoomNumbers = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

function floorLabelOf(room: Room): string {
  if (room.floorLabel) return room.floorLabel;
  if (room.floor === 0) return 'Ground';
  return Number.isFinite(room.floor) ? `Floor ${room.floor}` : '';
}

function toOccupant(r: Reservation, date: string): AllocationOccupant {
  return {
    id: r.id,
    name: (r.applicantName || r.groupLeadName || 'Zair').trim(),
    itsId: String(r.itsId || '').trim(),
    gender: String(r.gender || '').trim(),
    age: r.age === undefined || r.age === null ? '' : String(r.age).trim(),
    family: String(r.family || '').trim(),
    tourId: shortTourId(r.tourRefNo || r.tourId),
    officeName: String(r.officeName || '').trim(),
    groupLeadName: String(r.groupLeadName || '').trim(),
    arrivalDate: arrivalOf(r),
    arrivalTime: String(r.arrivalTime || '').trim(),
    departureDate: departureOf(r),
    departureTime: departurePoint(r),
    pax: getReservationEffectivePax(r),
    onDate: isStayingOn(r, date),
  };
}

const emptyStats = (): BuildingStats => ({
  rooms: 0, occupied: 0, partOccupied: 0, vacant: 0, blocked: 0, capacity: 0, pax: 0, vacantBeds: 0, zaereen: 0, tours: 0,
});

function statsOf(rows: RoomAllocationRow[]): BuildingStats {
  const s = emptyStats();
  const tours = new Set<string>();
  for (const row of rows) {
    if (row.status !== 'Not in inventory') {
      s.rooms += 1;
      s.capacity += row.capacity;
    }
    if (row.status === 'Occupied') s.occupied += 1;
    else if (row.status === 'Part occupied') s.partOccupied += 1;
    else if (row.status === 'Vacant') s.vacant += 1;
    else if (row.status === 'Blocked') s.blocked += 1;
    s.pax += row.pax;
    if (row.status !== 'Blocked' && row.status !== 'Not in inventory') s.vacantBeds += row.vacant;
    for (const o of row.occupants) {
      if (o.onDate) s.zaereen += 1;
      if (o.tourId) tours.add(o.tourId);
    }
  }
  s.tours = tours.size;
  return s;
}

function sumStats(list: BuildingStats[]): BuildingStats {
  const t = emptyStats();
  for (const s of list) {
    (Object.keys(t) as (keyof BuildingStats)[]).forEach((k) => { t[k] += s[k]; });
  }
  return t;
}

/**
 * Builds the room allocation report for one building or all of them.
 *
 * - `on_date`: the zaereen in each room on the night of `date`.
 * - `from_date`: those, plus every later allocation, so the sheet shows who comes next.
 * Room status (occupied / part occupied / vacant / blocked) is always for `date`.
 */
export function buildRoomAllocationReport(
  rooms: Room[],
  reservations: Reservation[],
  options: { date: string; building?: string; scope?: AllocationScope }
): RoomAllocationReport {
  const date = options.date;
  const scope: AllocationScope = options.scope || 'on_date';
  const filter = options.building && options.building !== 'ALL' ? normalizeBuildingName(options.building) : 'ALL';
  const safeRooms = Array.isArray(rooms) ? rooms.filter(Boolean) : [];
  const safeReservations = byRoom(Array.isArray(reservations) ? reservations.filter(Boolean) : []);

  // Allocations by room, keeping only the stays the scope asks for.
  const atRoom = new Map<string, Reservation[]>();
  for (const r of safeReservations) {
    const key = getCanonicalRoomKey(r.building, r.roomNumber);
    if (!key) continue;
    const keep = scope === 'on_date' ? isStayingOn(r, date) : isCurrentOrUpcoming(r, date);
    if (!keep) continue;
    const list = atRoom.get(key);
    if (list) list.push(r);
    else atRoom.set(key, [r]);
  }

  const buildingNames = reportBuildings(safeRooms, safeReservations)
    .filter((b) => filter === 'ALL' || b.toLowerCase() === filter.toLowerCase());
  if (filter !== 'ALL' && buildingNames.length === 0) buildingNames.push(filter);

  const sortOccupants = (list: AllocationOccupant[]) =>
    list.sort((a, b) =>
      Number(b.onDate) - Number(a.onDate) ||
      a.arrivalDate.localeCompare(b.arrivalDate) ||
      a.tourId.localeCompare(b.tourId, undefined, { numeric: true }) ||
      a.family.localeCompare(b.family, undefined, { numeric: true }) ||
      a.name.localeCompare(b.name));

  const buildings: BuildingAllocation[] = buildingNames.map((building) => {
    const lower = building.toLowerCase();
    const seenKeys = new Set<string>();
    const rows: RoomAllocationRow[] = [];

    const buildingRooms = safeRooms
      .filter((rm) => normalizeBuildingName(rm.building).toLowerCase() === lower)
      .sort((a, b) => (a.floor ?? 0) - (b.floor ?? 0) || compareRoomNumbers(normalizeRoomNumber(a.roomNumber), normalizeRoomNumber(b.roomNumber)));

    for (const room of buildingRooms) {
      const key = getCanonicalRoomKey(room.building, room.roomNumber);
      if (!key || seenKeys.has(key)) continue;
      seenKeys.add(key);
      const occupants = sortOccupants((atRoom.get(key) || []).map((r) => toOccupant(r, date)));
      const pax = occupants.filter((o) => o.onDate).reduce((n, o) => n + o.pax, 0);
      const capacity = Number(room.capacity || room.pax || 0) || 0;
      const blocked = room.status === 'blocked';
      const status: RoomAllocationStatus = blocked
        ? 'Blocked'
        : pax <= 0
        ? 'Vacant'
        : capacity > 0 && pax < capacity
        ? 'Part occupied'
        : 'Occupied';
      rows.push({
        building,
        roomNumber: normalizeRoomNumber(room.roomNumber),
        floor: room.floor ?? 0,
        floorLabel: floorLabelOf(room),
        category: room.category || '',
        capacity,
        buffer: Number(room.buffer || 0) || 0,
        pax,
        vacant: blocked ? 0 : Math.max(0, capacity - pax),
        status,
        blockedReason: blocked ? (room.blockedReason || 'Blocked') : '',
        occupants,
        tourIds: Array.from(new Set(occupants.map((o) => o.tourId).filter(Boolean))),
      });
    }

    // Allocations to a room number the inventory does not have: listed, never dropped.
    const strays = Array.from(atRoom.entries())
      .filter(([key]) => key.startsWith(`${lower}::`) && !seenKeys.has(key))
      .sort(([a], [b]) => compareRoomNumbers(a, b));
    for (const [, list] of strays) {
      const occupants = sortOccupants(list.map((r) => toOccupant(r, date)));
      rows.push({
        building,
        roomNumber: normalizeRoomNumber(list[0].roomNumber),
        floor: 0,
        floorLabel: '',
        category: '',
        capacity: 0,
        buffer: 0,
        pax: occupants.filter((o) => o.onDate).reduce((n, o) => n + o.pax, 0),
        vacant: 0,
        status: 'Not in inventory',
        blockedReason: '',
        occupants,
        tourIds: Array.from(new Set(occupants.map((o) => o.tourId).filter(Boolean))),
      });
    }

    return { building, rows, stats: statsOf(rows) };
  });

  return {
    date,
    scope,
    buildingFilter: filter,
    buildings,
    totals: sumStats(buildings.map((b) => b.stats)),
  };
}

/** "28 Nov 2026" from a yyyy-mm-dd date; anything else is returned as it is. */
export function reportDate(value?: string): string {
  if (!value) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return value;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? value : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** File-name safe slug of the report's scope, e.g. "All_buildings" or "Badri". */
export function reportFileStem(report: RoomAllocationReport): string {
  const scope = report.buildingFilter === 'ALL' ? 'All_buildings' : report.buildingFilter.replace(/[^a-z0-9]+/gi, '_');
  return `Room_allocation_${scope}_${report.date}`;
}
