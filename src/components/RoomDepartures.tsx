import React from 'react';
import type { Reservation } from '../types';
import { extractCleanTime } from '../utils/turnoverTiming';
import { SUBVENUE_ARRIVAL_TIME, takeoffTime } from '../services/stayTimes';
import { formatDay } from './BuildingBoard';
import { TravelDetails, travelLegsOn } from './TravelDetails';
import { chip, panel } from './ui';

/* ------------------------------------------------------------------ */
/* How stay times read on screen. The Overview's Buildings board and   */
/* the room timeline both use these, so a departure reads the same in  */
/* both places.                                                         */
/* ------------------------------------------------------------------ */

/** `23:59`, `11:00 AM`, `06:00 pm` and the like read `11:59 PM`; anything unrecognised is shown as it is. */
export const formatTime = (value?: string | null): string => {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  return raw.split(' / ').map((t) => extractCleanTime(t, undefined, undefined, t).replace(/^0(?=\d:)/, '')).join(' / ');
};

/** A day and, when there is one, its time: `28 Nov, 11:00 AM`. */
export const formatStay = (date?: string | null, time?: string | null): string => {
  const day = formatDay(date);
  const t = formatTime(time);
  return t ? `${day}, ${t}` : day;
};

/** A stay's arrival time as the app uses it: the saved time, or the subvenue default. */
export const arrivalTimeOf = (r: Pick<Reservation, 'arrivalTime'>): string => formatTime(r.arrivalTime || SUBVENUE_ARRIVAL_TIME);
/** A stay's departure time as the app shows it: its flight's take-off (see takeoffTime). */
export const departureTimeOf = (r: Pick<Reservation, 'departureDate' | 'departureTravel'>): string => formatTime(takeoffTime(r));

/** Tour IDs all start `NKERP/TOUR/`; tight lists show the part that differs (the full ID stays in the tooltip). */
export const shortTour = (id?: string | null): string => String(id ?? '').trim().replace(/^NKERP\/TOUR\//i, '');

/** Occupants by departure, earliest first, then by family, so a room's departures read in order. */
export const sortByDeparture = (list: Reservation[]): Reservation[] =>
  [...list].sort(
    (a, b) =>
      (a.departureDate || '').slice(0, 10).localeCompare((b.departureDate || '').slice(0, 10)) ||
      String(a.family || '').localeCompare(String(b.family || ''), undefined, { numeric: true }) ||
      a.applicantName.localeCompare(b.applicantName)
  );

/**
 * A room's departures at a glance: one line per departure date, time and tour, with how many zaereen leave
 * and the travel NKERP holds for it. The same details the Zaereen list shows, gathered room by room.
 */
export const RoomDepartures: React.FC<{ occupants: Reservation[]; selectedDate: string; isToday: boolean }> = ({ occupants, selectedDate, isToday }) => {
  const groups = new Map<string, { date: string; time: string; tour: string; people: Reservation[] }>();
  sortByDeparture(occupants).forEach((o) => {
    const date = (o.departureDate || '').slice(0, 10);
    const time = departureTimeOf(o);
    const tour = (o.tourRefNo || o.tourId || '').trim();
    const key = `${date}|${time}|${tour.toLowerCase()}`;
    if (!groups.has(key)) groups.set(key, { date, time, tour, people: [] });
    groups.get(key)!.people.push(o);
  });
  const list = Array.from(groups.values());
  if (list.length === 0) return null;
  return (
    <div className={`${panel} mt-2 px-3.5 py-3`}>
      <h5 className="text-[13px] font-medium text-stone-700">Departures from this room</h5>
      <ul className="mt-1.5 space-y-2">
        {list.map((g) => {
          const leavingNow = g.date === selectedDate;
          // Everyone in a group shares the date, so the first zair with travel legs for that day speaks for it.
          const withTravel = g.people.find((p) => travelLegsOn(p.departureTravel, p.departureDate).length > 0);
          return (
            <li key={`${g.date}|${g.time}|${g.tour}`} className="text-[13px] leading-snug">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 tabular-nums">
                <span className="font-semibold text-stone-950">{formatStay(g.date, g.time)}</span>
                {leavingNow && <span className={chip('wait')}>Leaving {isToday ? 'today' : 'this day'}</span>}
                <span className="text-stone-600">
                  {g.people.length} {g.people.length === 1 ? 'zair' : 'zaereen'}
                  {g.tour ? ` · Tour ${shortTour(g.tour)}` : ''}
                </span>
              </div>
              {withTravel && (
                <TravelDetails legs={withTravel.departureTravel} date={withTravel.departureDate} direction="departure" flush />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
};
