/**
 * Default subvenue (Najaf) timings: zaereen check in at 10:00 AM and check out at 8:00 AM.
 * NKERP stays take these times unless someone has changed a stay's time in the app.
 */
export const SUBVENUE_ARRIVAL_TIME = '10:00 AM';
export const SUBVENUE_DEPARTURE_TIME = '08:00 AM';

/** Times offered in the arrival and departure time dropdowns: every half hour, from 12:00 AM. */
export const TIME_OPTIONS: string[] = Array.from({ length: 48 }, (_, i) => {
  const h24 = Math.floor(i / 2);
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, '0')}:${i % 2 ? '30' : '00'} ${h24 < 12 ? 'AM' : 'PM'}`;
});

/** `8:00 am`, `08:00`, `20:00` and the like as `08:00 AM` / `08:00 PM`; anything unreadable as it is. */
export function normalizeTime(value?: string): string {
  const text = String(value ?? '').trim();
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?$/i.exec(text);
  if (!m) return text;
  let h = Number(m[1]);
  const meridiem = m[3]?.toUpperCase();
  if (h > 23 || Number(m[2]) > 59) return text;
  if (!meridiem) {
    const pm = h >= 12;
    h = h % 12 === 0 ? 12 : h % 12;
    return `${String(h).padStart(2, '0')}:${m[2]} ${pm ? 'PM' : 'AM'}`;
  }
  if (h === 0 || h > 12) return text;
  return `${String(h).padStart(2, '0')}:${m[2]} ${meridiem}`;
}

/** The dropdown's choices, keeping a stay's own time when it is not on the half hour. */
export function timeOptionsWith(current?: string): string[] {
  const value = normalizeTime(current);
  return value && !TIME_OPTIONS.includes(value) ? [value, ...TIME_OPTIONS] : TIME_OPTIONS;
}

/** The parts of a stay that say when it leaves its room. */
type DepartingStay = { departureDate?: string; departureTime?: string; movesTo?: string; departureTravel?: { kind: string; serviceDate?: string; location?: string; localTime?: string }[] };

/** Minutes after midnight for `08:00 AM`, `16:00`, `4:00 pm` and the like; undefined when unreadable. */
function minutesOf(value?: string): number | undefined {
  const m = /^(\d{1,2}):(\d{2})/.exec(normalizeTime(value));
  const meridiem = /\b(AM|PM)$/.exec(normalizeTime(value))?.[1];
  if (!m || !meridiem) return undefined;
  return ((Number(m[1]) % 12) + (meridiem === 'PM' ? 12 : 0)) * 60 + Number(m[2]);
}

/** Zaereen leaving by Safwan or to another subvenue always read these, whatever time NKERP's transport list holds. */
export const FIXED_DEPARTURES: Record<string, { point: string; time: string }> = {
  saffan: { point: 'Safwan', time: '11:00 AM' },
  subvenue: { point: 'Subvenue', time: '8:00 AM' },
};

/** The travel legs that leave on the stay's departure day, earliest first. */
const departureLegs = (r: DepartingStay) => {
  const date = String(r.departureDate || '').slice(0, 10);
  return (r.departureTravel || [])
    .filter((l) => (FIXED_DEPARTURES[l.kind] ? l.serviceDate === date : l.localTime?.slice(0, 10) === date && /T\d\d:\d\d/.test(l.localTime)))
    .sort((a, b) => (a.localTime ?? '').localeCompare(b.localTime ?? ''));
};

/**
 * Where a stay departs from and when, as every screen, slip and report shows it: `Najaf Airport – 4:05 PM` (the
 * flight's take-off from NKERP's travel details), `Safwan – 11:00 AM` or `Subvenue – 8:00 AM`. Never the accommodation
 * check-out time; `—` when NKERP holds no travel for that day. A tour with two flights that day shows both, as NKERP
 * lists them by tour. A zair who only changes room that day shows the room they move to.
 */
export function departurePoint(r?: DepartingStay | null): string {
  if (r?.movesTo) return `Moves to ${r.movesTo}`;
  const legs = r ? departureLegs(r) : [];
  const flights = legs.filter((l) => l.kind === 'flight');
  const points = (flights.length ? flights : legs).map((l) => {
    const { point, time } = FIXED_DEPARTURES[l.kind] ??
      { point: l.location || 'Airport', time: normalizeTime(l.localTime!.slice(11, 16)).replace(/^0/, '') };
    return `${point} – ${time}`;
  });
  return [...new Set(points)].join(' / ') || '—';
}

/** The departure points of several zaereen (a room, a slip line), each once. */
export const departurePoints = (list: DepartingStay[]): string => [...new Set(list.map(departurePoint))].join(', ');

/** How long before take-off zaereen leave their room: 4 hours for Najaf Airport, 8 for Baghdad (any other airport). */
const hoursBeforeTakeoff = (location?: string) => (/najaf/i.test(location || '') ? 4 : 8);

/**
 * When a stay leaves its room, in minutes after midnight of the departure day: 4 or 8 hours before its flight takes
 * off (negative when that is the evening before), else its check-out time, also for Safwan and another subvenue
 * (08:00 AM when none is set; NKERP's bare 23:59 means "unknown").
 */
export function departureMinutes(r: DepartingStay): number {
  const flight = departureLegs(r).find((l) => l.kind === 'flight');
  if (flight) return minutesOf(flight.localTime!.slice(11, 16))! - hoursBeforeTakeoff(flight.location) * 60;
  const own = String(r.departureTime || '').trim();
  return (/^(23:59|11:59\s*pm)$/i.test(own) ? undefined : minutesOf(own)) ?? minutesOf(SUBVENUE_DEPARTURE_TIME)!;
}

/** departureMinutes as `HH:MM` for same-day turnover checks; 00:00 when they left the evening before. */
export function roomLeaveTime(r: DepartingStay): string {
  const minutes = Math.max(0, departureMinutes(r));
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** The moment (epoch ms) a stay leaves its room, in Najaf (Baghdad, UTC+3) time. NaN without a departure date. */
export function departureMoment(r: DepartingStay): number {
  const date = String(r.departureDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
  return Date.parse(`${date}T00:00:00+03:00`) + departureMinutes(r) * 60_000;
}

/** True once a stay that leaves on `date` has reached its departure moment by `now` (epoch ms). */
export function hasLeft(r: DepartingStay, date: string, now: number): boolean {
  return String(r.departureDate || '').slice(0, 10) === date && departureMoment(r) <= now;
}
