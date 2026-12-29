import type { Reservation, RoomPeriod } from '../types';
import { SUBVENUE_ARRIVAL_TIME, SUBVENUE_DEPARTURE_TIME } from './stayTimes';

/**
 * Date-wise rooms. A stay keeps one room (`building` + `roomNumber`) unless `roomPeriods` says it changes room, and
 * then each room runs from its own date until the next one starts. Everything is counted in nights: a change on the
 * 3rd leaves the old room free for the night of the 3rd and puts the new room in use from that night. Because a
 * period ends where the next begins, a stay can never hold two rooms on one night or lose a night.
 */

type RoomRef = Pick<Reservation, 'building' | 'roomNumber'>;
type Stay = RoomRef & Pick<Reservation, 'arrivalDate' | 'departureDate' | 'roomPeriods'>;
/** A room for the nights from `from` up to, not including, `to`. */
export interface StayRoom extends RoomPeriod { to: string }

const day = (v: unknown) => String(v ?? '').slice(0, 10);
const low = (v: unknown) => String(v ?? '').trim().toLowerCase();
/** Baghdad calendar date. */
const baghdadToday = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);

export const sameRoom = (a: RoomRef, b: RoomRef) => low(a.building) === low(b.building) && low(a.roomNumber) === low(b.roomNumber);

/** A stay's rooms in date order, covering arrival to departure whatever the stay's dates have since become. */
export function stayRooms(r: Stay): StayRoom[] {
  const arrival = day(r.arrivalDate);
  const departure = day(r.departureDate) || arrival;
  const saved = Array.isArray(r.roomPeriods) ? [...r.roomPeriods].sort((a, b) => day(a.from).localeCompare(day(b.from))) : [];
  const first = saved.filter((p) => day(p.from) <= arrival).pop() ?? saved[0] ?? r;
  const out: StayRoom[] = [{ from: arrival, to: departure, building: first.building || '', roomNumber: first.roomNumber || '' }];
  for (const p of saved) {
    const from = day(p.from);
    const last = out[out.length - 1];
    if (from <= arrival || from >= departure || sameRoom(last, p)) continue;
    last.to = from;
    out.push({ from, to: departure, building: p.building || '', roomNumber: p.roomNumber || '' });
  }
  return out;
}

/** The room for the night of `date`: before arrival the first one, from departure on the last one. */
export function roomOn(r: Stay, date: string): StayRoom {
  const rooms = stayRooms(r);
  return rooms.filter((p) => p.from <= date).pop() ?? rooms[0];
}

/** The stay with `building` and `roomNumber` as on `date`. Saved stays always read as on today; slips use the day they are for. */
export function withRoomOn<T extends Stay>(r: T, date = baghdadToday()): T {
  if (!r.roomPeriods?.length) return r;
  const { building, roomNumber } = roomOn(r, date);
  return { ...r, building, roomNumber };
}

export interface RoomNights {
  /** First night in the room; blank for the stay's arrival. */
  from?: string;
  /** The day they leave the room; blank for the stay's departure. */
  to?: string;
}

/** The nights of `r` that `nights` covers, or null when it covers none. */
export function nightsWithin(r: Stay, { from = '', to = '' }: RoomNights): { from: string; to: string } | null {
  const arrival = day(r.arrivalDate);
  const departure = day(r.departureDate) || arrival;
  if (!from && !to) return { from: arrival, to: departure };
  const start = from > arrival ? from : arrival;
  const end = to && to < departure ? to : departure;
  return start < end || (arrival === departure && start === arrival) ? { from: start, to: end } : null;
}

/** The rooms a stay has during those nights, cut to them. */
export function roomsDuring(r: Stay, nights: RoomNights): StayRoom[] {
  const span = nightsWithin(r, nights);
  return span ? stayRooms(r).filter((p) => p.from === p.to || (p.from < span.to && p.to > span.from))
    .map((p) => ({ ...p, from: p.from > span.from ? p.from : span.from, to: p.to < span.to ? p.to : span.to })) : [];
}

/** Only those nights of a stay, as if they were the whole of it: for availability and rule checks, never saved. */
export function partOfStay(r: Reservation, { from, to }: { from: string; to: string }): Reservation {
  return { ...r, roomPeriods: undefined, arrivalDate: from, departureDate: to,
    ...(from > day(r.arrivalDate) ? { arrivalTime: SUBVENUE_ARRIVAL_TIME, arrivalTravel: undefined } : {}),
    ...(to < day(r.departureDate) ? { departureTime: SUBVENUE_DEPARTURE_TIME, departureTravel: undefined } : {}) };
}

/** Puts a stay in `room` for those nights and records the change. Its other nights keep the rooms they had. */
export function moveToRoom(r: Reservation, room: RoomRef, nights: RoomNights = {}, reason = '', now = new Date().toISOString()): Reservation {
  const span = nightsWithin(r, nights);
  if (!span) return r;
  const before = stayRooms(r);
  const departure = before[before.length - 1].to;
  const target = { building: room.building, roomNumber: room.roomNumber };
  const rooms = stayRooms({ ...r, roomPeriods: [
    ...before.filter((p) => p.from < span.from),
    { ...target, from: span.from },
    ...(span.to < departure ? [{ ...roomOn(r, span.to), from: span.to }] : []),
    ...before.filter((p) => p.from > span.to),
  ] });
  const changes = !room.roomNumber ? [] : roomsDuring(r, nights).filter((p) => p.roomNumber && !sameRoom(p, room)).map((p) => ({
    fromRoom: p.roomNumber, fromBuilding: p.building, toRoom: room.roomNumber, toBuilding: room.building, changedAt: now, reason,
    nightsFrom: p.from, nightsTo: p.to,
  }));
  return withRoomOn({
    ...r, building: rooms[0].building, roomNumber: rooms[0].roomNumber,
    roomPeriods: rooms.length > 1 ? rooms.map(({ from, building, roomNumber }) => ({ from, building, roomNumber })) : undefined,
    isRoomChanged: r.isRoomChanged || changes.length > 0,
    roomChangeHistory: [...(r.roomChangeHistory || []), ...changes],
    updatedAt: now,
  });
}

/** An edit that sets a stay's room without touching its room dates (a form, an import) means the whole stay. */
export const settleRooms = (before: Reservation | undefined, after: Reservation): Reservation =>
  before && after.roomPeriods && !sameRoom(before, after) && JSON.stringify(after.roomPeriods) === JSON.stringify(before.roomPeriods)
    ? { ...after, roomPeriods: undefined } : after;

const byRoomCache = new WeakMap<Reservation[], Reservation[]>();
/**
 * For anything that asks who is in a room: a stay that changes room becomes one entry per room, with that room's own
 * dates. All other stays are passed through as they are. Never save these entries: look the stay up by its id.
 */
export function byRoom(reservations: Reservation[]): Reservation[] {
  if (!reservations.some((r) => r.roomPeriods?.length)) return reservations;
  const cached = byRoomCache.get(reservations);
  if (cached) return cached;
  const out = reservations.flatMap((r) => {
    if (!r.roomPeriods?.length) return [r];
    const rooms = stayRooms(r);
    return rooms.map((p, i): Reservation => ({
      ...partOfStay(r, p), building: p.building, roomNumber: p.roomNumber,
      ...(i > 0 ? { movesFrom: roomText(rooms[i - 1]) } : {}),
      ...(i < rooms.length - 1 ? { movesTo: roomText(rooms[i + 1]) } : {}),
    }));
  });
  byRoomCache.set(reservations, out);
  return out;
}

/** For lists by building: one row per room, keeping the stay's own dates and saying which nights that room is for. */
export const perRoom = (reservations: Reservation[]): (Reservation & { roomNights?: string })[] => reservations.flatMap((r) => {
  if (!r.roomPeriods?.length) return [r];
  const rooms = stayRooms(r);
  return rooms.map((p) => ({ ...r, building: p.building, roomNumber: p.roomNumber, roomNights: rooms.length > 1 ? nightsText(p) : undefined }));
});

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** `2027-01-03` reads `3 Jan`. */
export const shortDay = (v: string) => {
  const m = /^\d{4}-(\d{2})-(\d{2})/.exec(v);
  return m ? `${Number(m[2])} ${MONTHS[Number(m[1]) - 1]}` : v;
};
export const roomText = (r: RoomRef) => (r.roomNumber ? `${r.building || ''} ${r.roomNumber}`.trim() : 'no room');
export const nightsText = (p: { from: string; to: string }) => `${shortDay(p.from)} – ${shortDay(p.to)}`;
export const nightCount = (p: { from: string; to: string }) => Math.round((Date.parse(p.to) - Date.parse(p.from)) / 86400_000) || 1;

/** Every room of a stay: `Burhani 101`, or `Burhani 101 → Saifee 205 from 3 Jan`. Blank when it has none. */
export function roomsText(r: Stay): string {
  const rooms = stayRooms(r);
  if (!rooms.some((p) => p.roomNumber)) return '';
  return rooms.map((p, i) => (i ? `${roomText(p)} from ${shortDay(p.from)}` : roomText(p))).join(' → ');
}
