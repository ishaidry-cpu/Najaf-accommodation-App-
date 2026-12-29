import React, { useMemo } from 'react';
import { Reservation, Room } from '../types';
import { getDistinctBuildings, normalizeBuildingName } from '../services/storage';
import { LogIn, LogOut, ArrowLeftRight } from 'lucide-react';
import { card } from './ui';

/* ------------------------------------------------------------------ */
/* "Buildings today": every building drawn floor by floor, highest      */
/* floor on top, so the free rooms can be seen at a glance.             */
/* ------------------------------------------------------------------ */

/** `2026-11-28` (or an ISO string starting with it) reads `28 Nov`; the year is added when it is not this year. */
export const formatDay = (value?: string | null): string => {
  const raw = (value || '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (!m) return raw;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(d.getTime())) return raw;
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString('en-GB', sameYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
};

/** What the Overview already works out for a room on its chosen date (Dashboard's `getMatrixState`). */
export interface BoardRoomState {
  status: 'blocked' | 'full' | 'partial' | 'available';
  occupants: Reservation[];
  currentOccupancy: number;
  maxCapacity: number;
  remainingSlots: number;
  /** A VIP Tour ID (VIP written in the Tour ID) is in the room: the cell carries a small gold "v". */
  isVip?: boolean;
  vipTourIds?: string[];
  /** Occupants who no longer take a place but still mark the room: today, once their departure time has passed; on any other day, everyone leaving, as the room is free that night. */
  departed?: Reservation[];
}

/** Which rooms the board brings forward. The others stay in place, faded, so the floors keep their shape. */
export type BoardFilter = 'all' | Occupancy | 'vip';

/** How full a room is on the chosen day. The cell colour says this and nothing else. */
type Occupancy = BoardRoomState['status'];
/** Movement on the chosen day, shown as a small mark in the cell's corner. */
type Movement = 'leaving' | 'arriving' | 'turnover';

export const HATCH: React.CSSProperties = {
  backgroundImage: 'repeating-linear-gradient(135deg, transparent 0 4px, var(--color-stone-300) 4px 5px)',
};

/**
 * Room colours shared by the Buildings board and the Overview room grid:
 * green = vacant, orange = occupied with space, red = full, hatched grey = blocked.
 * The fills also step from light to dark (vacant lightest, full darkest) so they read without colour.
 */
export const ROOM_LOOK: Record<Occupancy, string> = {
  available: 'bg-emerald-100 text-emerald-900 font-bold ring-2 ring-inset ring-emerald-500',
  partial: 'bg-orange-200 text-orange-950 font-semibold ring-2 ring-inset ring-orange-500',
  full: 'bg-rose-600 text-white font-semibold ring-2 ring-inset ring-rose-700',
  blocked: 'bg-stone-100 text-stone-500 font-medium',
};

/** A legend swatch in the room colours. */
export const RoomSwatch: React.FC<{ status: Occupancy; className?: string }> = ({ status, className = 'w-3.5 h-3.5 rounded-[4px]' }) => (
  <span
    aria-hidden="true"
    className={`shrink-0 ${className} ${ROOM_LOOK[status].replace(/ring-2/, 'ring-[1.5px]')}`}
    style={status === 'blocked' ? HATCH : undefined}
  />
);

/** The small gold "v" on a room with a VIP Tour ID. */
const VipMark: React.FC<{ className?: string }> = ({ className = 'absolute -top-1 -left-1' }) => (
  <span
    aria-hidden="true"
    className={`${className} min-w-3.5 h-3.5 px-0.5 rounded-full bg-gold-300 text-[11px] leading-[14px] font-semibold text-stone-950 text-center`}
  >
    v
  </span>
);

const LEGEND_LABEL: Record<Occupancy, string> = { available: 'Vacant', partial: 'Has space', full: 'Full', blocked: 'Blocked' };
const FILTER_PHRASE: Record<BoardFilter, string> = {
  all: 'every room',
  available: 'vacant rooms',
  partial: 'occupied rooms with space',
  full: 'full rooms',
  blocked: 'blocked rooms',
  vip: 'rooms with a VIP Tour ID',
};

/** A legend entry that doubles as a filter: quiet until chosen, then raised like a pressed chip. */
export const legendBtn = (on: boolean) =>
  `inline-flex items-center gap-1.5 -mx-1.5 px-1.5 h-7 max-lg:h-10 rounded-md cursor-pointer transition ${
    on ? 'bg-stone-900 text-white [&>span:last-child]:text-stone-300' : 'hover:bg-stone-100'
  }`;

const MOVEMENT_ICON: Record<Movement, React.FC<{ className?: string; 'aria-hidden'?: boolean }>> = {
  leaving: LogOut,
  arriving: LogIn,
  turnover: ArrowLeftRight,
};

const dayOf = (v?: string) => (v || '').slice(0, 10);
const people = (n: number) => `${n} ${n === 1 ? 'zair' : 'zaereen'}`;
const roomNo = (r: Room) => parseInt((r.roomNumber || '').replace(/\D/g, ''), 10) || 0;

const tourList = (list: Reservation[]) => {
  const ids = Array.from(
    new Set(list.map((o) => (o.tourRefNo || o.tourId || '').trim().replace(/^NKERP\/TOUR\//i, '')).filter(Boolean))
  );
  if (ids.length === 0) return '';
  return ids.length > 2 ? `Tours ${ids.slice(0, 2).join(', ')} and ${ids.length - 2} more` : `${ids.length > 1 ? 'Tours' : 'Tour'} ${ids.join(', ')}`;
};

const floorLabelOf = (r: Room) =>
  (r.floorLabel || '').trim() || (r.floor === 0 ? 'Ground' : r.floor === 0.5 ? 'Mezzanine' : `Floor ${r.floor}`);

interface BoardCell {
  room: Room;
  occupancy: Occupancy;
  movement: Movement | null;
  isVip: boolean;
  name: string;
}

interface BoardBuilding {
  name: string;
  total: number;
  free: number;
  columns: number;
  floors: { key: string; label: string; cells: BoardCell[] }[];
}

interface BuildingBoardProps {
  rooms: Room[];
  /** The same per-room state the Overview uses for its Vacant / Occupied / Blocked figures and the room grid. */
  getRoomState: (room: Room) => BoardRoomState;
  /** The day the states are worked out for, `YYYY-MM-DD`. */
  date: string;
  isToday: boolean;
  /** Opens the room's details. Without it the cells are not interactive. */
  onSelectRoom?: (room: Room) => void;
  /** The room whose details are open, outlined on the board. */
  selectedRoomId?: string | null;
  /** The room-state filter. With `onFilterChange` the legend entries become the filter buttons. */
  filter?: BoardFilter;
  onFilterChange?: (filter: BoardFilter) => void;
  /** Extra controls under the heading: the date, Today, Refresh and the building choice. */
  controls?: React.ReactNode;
}

export const BuildingBoard: React.FC<BuildingBoardProps> = ({
  rooms,
  getRoomState,
  date,
  isToday,
  onSelectRoom,
  selectedRoomId,
  filter = 'all',
  onFilterChange,
  controls,
}) => {
  const dayWord = isToday ? 'today' : `on ${formatDay(date)}`;

  const { buildings, totals, moves, vipCount } = useMemo(() => {
    const totals: Record<Occupancy, number> = { available: 0, partial: 0, full: 0, blocked: 0 };
    let vipCount = 0;
    const moves: Record<Movement, number> = { leaving: 0, arriving: 0, turnover: 0 };
    const when = isToday ? 'today' : `on ${formatDay(date)}`;

    const toCell = (room: Room, buildingName: string): BoardCell => {
      const st = getRoomState(room);
      const who = st.occupants;
      const gone = st.departed ?? [];
      const present = gone.length ? who.filter((o) => !gone.includes(o)) : who;
      const leavers = who.filter((o) => dayOf(o.departureDate) === date);
      const arrivers = who.filter((o) => dayOf(o.arrivalDate) === date && dayOf(o.departureDate) !== date);
      const lastOut = present.reduce((max, o) => (dayOf(o.departureDate) > max ? dayOf(o.departureDate) : max), '');

      const occupancy: Occupancy = st.status;
      const movement: Movement | null =
        occupancy === 'blocked' || who.length === 0
          ? null
          : leavers.length > 0 && arrivers.length > 0
          ? 'turnover'
          : leavers.length > 0
          ? 'leaving'
          : arrivers.length > 0
          ? 'arriving'
          : null;

      const parts: string[] = [];
      if (occupancy === 'blocked') {
        parts.push(`blocked${room.blockedReason ? `, ${room.blockedReason}` : ''}`);
      } else if (occupancy === 'available') {
        const base = room.capacity || room.pax || 2;
        parts.push(`vacant, sleeps ${base}${room.buffer ? ` plus ${room.buffer}` : ''}`);
        if (present.length > 0) parts.push(`${people(present.length)} not taking a bed`);
      } else {
        parts.push(occupancy === 'full' ? 'full' : `has space for ${st.remainingSlots} more`);
        parts.push(people(present.length));
        parts.push(`${st.currentOccupancy} of ${st.maxCapacity} places taken`);
        if (tourList(present)) parts.push(tourList(present));
        if (lastOut) parts.push(`leaves ${formatDay(lastOut)}`);
      }
      const isVip = occupancy !== 'blocked' && !!st.isVip;
      if (isVip) parts.push(`VIP tour${st.vipTourIds?.length ? ` ${st.vipTourIds.join(', ')}` : ''}`);
      const left = isToday ? gone.length : 0;
      if (left > 0) parts.push(`${people(left)} left ${when}`);
      if (leavers.length > left) parts.push(`${people(leavers.length - left)} leaving ${when}`);
      if (arrivers.length > 0) parts.push(`${people(arrivers.length)} arriving ${when}`);

      totals[occupancy] += 1;
      if (movement) moves[movement] += 1;
      if (isVip) vipCount += 1;
      return { room, occupancy, movement, isVip, name: `${buildingName} ${room.roomNumber}, ${parts.join(', ')}` };
    };
    // Buildings in the order the rest of the app lists them, keeping only those that have rooms.
    const byBuilding = new Map<string, Room[]>();
    rooms.forEach((r) => {
      const key = (normalizeBuildingName(r.building) || (r.building || '').trim()).toLowerCase();
      if (!key) return;
      if (!byBuilding.has(key)) byBuilding.set(key, []);
      byBuilding.get(key)!.push(r);
    });

    const buildings: BoardBuilding[] = [];
    getDistinctBuildings(rooms).forEach((name) => {
      const list = byBuilding.get(name.toLowerCase());
      if (!list || list.length === 0) return;

      const floorMap = new Map<string, { floor: number; label: string; rooms: Room[] }>();
      list.forEach((r) => {
        const label = floorLabelOf(r);
        const key = `${r.floor}|${label}`;
        if (!floorMap.has(key)) floorMap.set(key, { floor: Number(r.floor) || 0, label, rooms: [] });
        floorMap.get(key)!.rooms.push(r);
      });

      const floors = Array.from(floorMap.entries())
        .sort((a, b) => b[1].floor - a[1].floor || a[1].label.localeCompare(b[1].label))
        .map(([key, f]) => ({
          key,
          label: f.label,
          cells: [...f.rooms]
            .sort((a, b) => roomNo(a) - roomNo(b) || a.roomNumber.localeCompare(b.roomNumber))
            .map((r) => toCell(r, name)),
        }));

      buildings.push({
        name,
        total: list.length,
        free: floors.reduce((n, f) => n + f.cells.filter((c) => c.occupancy === 'available').length, 0),
        columns: Math.min(10, Math.max(1, ...floors.map((f) => f.cells.length))),
        floors,
      });
    });

    return { buildings, totals, moves, vipCount };
  }, [rooms, getRoomState, date, isToday]);

  const shown = (c: BoardCell) => filter === 'all' || (filter === 'vip' ? c.isVip : c.occupancy === filter);

  const legend: { status: Occupancy; label: string }[] = (['available', 'partial', 'full', 'blocked'] as Occupancy[]).map((status) => ({
    status,
    label: LEGEND_LABEL[status],
  }));
  const movementLegend: { kind: Movement; label: string }[] = [
    { kind: 'leaving', label: `Leaving ${dayWord}` },
    { kind: 'arriving', label: `Arriving ${dayWord}` },
    // Same-day turnover only earns a place in the legend on days that have one.
    ...(moves.turnover > 0 ? [{ kind: 'turnover' as Movement, label: `Turnover ${dayWord}` }] : []),
  ];

  if (buildings.length === 0) return null;

  return (
    <section aria-label={`Buildings ${dayWord}`} className={`${card} p-4 sm:p-6`}>
      <div className="grid grid-cols-1 xl:grid-cols-[auto_minmax(0,1fr)] gap-x-6">
        <h2 className="text-lg font-semibold leading-tight text-stone-950">Buildings {dayWord}</h2>
        <p className="mt-1 text-[13px] text-stone-600 xl:order-3 xl:col-span-2">
          Every room, floor by floor.{onSelectRoom ? ' Choose a room to see who is in it and when they depart.' : ''}
        </p>
        <ul className="mt-3 xl:mt-0 flex flex-wrap items-center gap-x-4 gap-y-1.5 xl:order-2 xl:justify-end" aria-label="Room states">
          {legend.map((l) => {
            const inner = (
              <>
                <RoomSwatch status={l.status} />
                <span>{l.label}</span>
                <span className="tabular-nums text-stone-500">{totals[l.status]}</span>
              </>
            );
            return (
              <li key={l.status} className="flex items-center gap-1.5 text-[13px] text-stone-700">
                {onFilterChange ? (
                  <button
                    type="button"
                    aria-pressed={filter === l.status}
                    onClick={() => onFilterChange(filter === l.status ? 'all' : l.status)}
                    title={filter === l.status ? 'Show every room again' : `Bring forward the ${l.label.toLowerCase()} rooms`}
                    className={legendBtn(filter === l.status)}
                  >
                    {inner}
                  </button>
                ) : (
                  inner
                )}
              </li>
            );
          })}
          {onFilterChange && (vipCount > 0 || filter === 'vip') && (
            <li className="flex items-center gap-1.5 text-[13px] text-stone-700">
              <button
                type="button"
                aria-pressed={filter === 'vip'}
                onClick={() => onFilterChange(filter === 'vip' ? 'all' : 'vip')}
                title={filter === 'vip' ? 'Show every room again' : 'Bring forward the rooms with a VIP Tour ID'}
                className={legendBtn(filter === 'vip')}
              >
                <VipMark className="static" />
                <span>VIP</span>
                <span className="tabular-nums text-stone-500">{vipCount}</span>
              </button>
            </li>
          )}
          {movementLegend.map((l) => {
            const Icon = MOVEMENT_ICON[l.kind];
            return (
              <li key={l.kind} className="flex items-center gap-1.5 text-[13px] text-stone-700">
                <Icon aria-hidden className="w-3.5 h-3.5 shrink-0 text-stone-600" />
                <span>{l.label}</span>
                <span className="tabular-nums text-stone-500">{moves[l.kind]}</span>
              </li>
            );
          })}
        </ul>
      </div>

      {controls && <div className="mt-4">{controls}</div>}

      {filter !== 'all' && (
        <p className="mt-3 flex flex-wrap items-center gap-x-2 text-[13px] text-stone-600" role="status">
          Showing {FILTER_PHRASE[filter]}; the other rooms are faded.
          {onFilterChange && (
            <button type="button" onClick={() => onFilterChange('all')} className="font-medium text-brand-700 hover:underline cursor-pointer max-lg:py-2">
              Show all rooms
            </button>
          )}
        </p>
      )}

      <div className="mt-5 grid grid-cols-1 xl:grid-cols-2 gap-x-8 gap-y-6 border-t border-stone-200 pt-5">
        {buildings.map((b) => (
          <section key={b.name} aria-label={b.name} className="flex flex-col min-w-0">
            <div className="flex items-baseline justify-between gap-3">
              <h3 className="text-[15px] font-semibold text-stone-950">{b.name}</h3>
              <p className="text-[13px] text-stone-600 tabular-nums">
                <span className={b.free > 0 ? 'font-semibold text-emerald-800' : 'font-medium text-stone-700'}>{b.free} vacant</span> of {b.total}
              </p>
            </div>

            {/* Floors stand on the same ground line, so a shorter building leaves its space at the top. */}
            <div className="mt-auto pt-3 space-y-2.5 sm:space-y-1">
              {b.floors.map((f) => (
                <div key={f.key} role="group" aria-label={`${b.name}, ${f.label}`} className="flex items-start gap-2">
                  <div className="w-16 shrink-0 h-10 sm:h-8 flex items-center text-xs text-stone-500 truncate" title={f.label}>
                    {f.label}
                  </div>
                  <div
                    className="flex-1 min-w-0 grid gap-1 grid-cols-5 sm:grid-cols-[repeat(var(--board-cols),minmax(0,2.5rem))]"
                    style={{ '--board-cols': b.columns } as React.CSSProperties}
                  >
                    {f.cells.map((c) => {
                      const faded = !shown(c);
                      const cls = `relative h-10 sm:h-8 rounded-md flex items-center justify-center text-xs tabular-nums transition-opacity ${ROOM_LOOK[c.occupancy]} ${
                        faded ? 'opacity-25' : ''
                      } ${selectedRoomId === c.room.id ? 'outline-2 outline-offset-1 outline-stone-900' : ''}`;
                      const style = c.occupancy === 'blocked' ? HATCH : undefined;
                      const Mark = c.movement ? MOVEMENT_ICON[c.movement] : null;
                      const content = (
                        <>
                          {c.room.roomNumber}
                          {Mark && <Mark aria-hidden className="absolute top-0.5 right-0.5 w-2.5 h-2.5 opacity-90" />}
                          {c.isVip && <VipMark />}
                        </>
                      );
                      return onSelectRoom ? (
                        <button
                          key={c.room.id}
                          type="button"
                          onClick={() => onSelectRoom(c.room)}
                          title={c.name}
                          aria-label={c.name}
                          style={style}
                          className={`${cls} cursor-pointer hover:outline-2 hover:outline-offset-1 hover:outline-brand-500/70`}
                        >
                          {content}
                        </button>
                      ) : (
                        <div key={c.room.id} role="img" title={c.name} aria-label={c.name} style={style} className={cls}>
                          {content}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </section>
  );
};
