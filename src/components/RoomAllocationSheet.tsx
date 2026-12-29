import React from 'react';
import { BuildingStats, RoomAllocationReport, RoomAllocationRow, RoomAllocationStatus, reportDate } from '../services/roomAllocationReport';

/** Green vacant, orange part occupied, red full: the same colours as the room grid. */
const STATUS_TONE: Record<RoomAllocationStatus, string> = {
  Occupied: 'bg-rose-50 text-rose-800 ring-rose-200',
  'Part occupied': 'bg-orange-50 text-orange-800 ring-orange-200',
  Vacant: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
  Blocked: 'bg-stone-100 text-stone-700 ring-stone-300',
  'Not in inventory': 'bg-amber-50 text-amber-900 ring-amber-300',
};

const StatusChip: React.FC<{ status: RoomAllocationStatus }> = ({ status }) => (
  <span className={`inline-flex items-center whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${STATUS_TONE[status]}`}>
    {status}
  </span>
);

const Stat: React.FC<{ label: string; value: number; tone?: string }> = ({ label, value, tone = 'text-stone-950' }) => (
  <div className="min-w-[5.5rem]">
    <div className="text-[11px] font-medium text-stone-500">{label}</div>
    <div className={`text-base font-semibold tabular-nums ${tone}`}>{value}</div>
  </div>
);

const StatsRow: React.FC<{ s: BuildingStats }> = ({ s }) => (
  <div className="flex flex-wrap gap-x-5 gap-y-2">
    <Stat label="Rooms" value={s.rooms} />
    <Stat label="Beds" value={s.capacity} />
    <Stat label="Occupied" value={s.occupied} tone="text-rose-700" />
    <Stat label="Part occupied" value={s.partOccupied} tone="text-orange-700" />
    <Stat label="Vacant" value={s.vacant} tone="text-emerald-700" />
    {s.blocked > 0 && <Stat label="Blocked" value={s.blocked} tone="text-stone-600" />}
    <Stat label="Pax in" value={s.pax} />
    <Stat label="Beds free" value={s.vacantBeds} tone="text-emerald-700" />
    <Stat label="Tours" value={s.tours} />
  </div>
);

const RoomRows: React.FC<{ row: RoomAllocationRow }> = ({ row }) => {
  const span = Math.max(1, row.occupants.length);
  const roomCells = (
    <>
      <td rowSpan={span} className="font-semibold text-stone-950 tabular-nums whitespace-nowrap">{row.roomNumber}</td>
      <td rowSpan={span} className="text-stone-600 whitespace-nowrap">{row.floorLabel || '—'}</td>
      <td rowSpan={span} className="text-center tabular-nums">
        {row.capacity || '—'}
        {row.buffer > 0 && <span className="text-stone-500"> +{row.buffer}</span>}
      </td>
      <td rowSpan={span} className="text-center tabular-nums font-semibold">{row.pax}</td>
      <td rowSpan={span} className="text-center tabular-nums">
        {row.status === 'Blocked' || row.status === 'Not in inventory' ? '—' : row.vacant}
      </td>
      <td rowSpan={span}><StatusChip status={row.status} /></td>
    </>
  );

  if (row.occupants.length === 0) {
    return (
      <tr className="[&>td]:px-2 [&>td]:py-1.5 [&>td]:align-top [&>td]:border-b [&>td]:border-stone-200">
        {roomCells}
        <td colSpan={3} className="text-stone-400">{row.status === 'Blocked' ? row.blockedReason : '—'}</td>
      </tr>
    );
  }

  return (
    <>
      {row.occupants.map((o, i) => (
        <tr key={`${o.id}-${i}`} className={`[&>td]:px-2 [&>td]:py-1.5 [&>td]:align-top ${i === row.occupants.length - 1 ? '[&>td]:border-b [&>td]:border-stone-200' : ''}`}>
          {i === 0 && roomCells}
          <td className="min-w-[12rem]">
            <div className={`font-medium ${o.onDate ? 'text-stone-950' : 'text-stone-500'}`}>
              {!o.onDate && <span className="mr-1 text-[11px] font-semibold text-sky-700">Next</span>}
              {o.name}
            </div>
            <div className="text-[11px] text-stone-500 tabular-nums">
              {[o.itsId && `ITS ${o.itsId}`, o.gender, o.age && `Age ${o.age}`, o.pax === 0 && 'infant'].filter(Boolean).join(' · ')}
            </div>
          </td>
          <td className="whitespace-nowrap tabular-nums">
            <div className="text-stone-900">{o.tourId || '—'}</div>
            {o.family && <div className="text-[11px] text-stone-500">Family {o.family}</div>}
          </td>
          <td className="whitespace-nowrap tabular-nums text-stone-700">
            <div>{[reportDate(o.arrivalDate), o.arrivalTime].filter(Boolean).join(' ') || '—'}</div>
            <div className="text-[11px] text-stone-500">to {[reportDate(o.departureDate), o.departureTime].filter(Boolean).join(' ') || '—'}</div>
          </td>
        </tr>
      ))}
    </>
  );
};

/**
 * The room allocation printout: a summary when it covers several buildings, then a
 * table per building. In print, each building starts on a new page.
 */
export const RoomAllocationSheet: React.FC<{ report: RoomAllocationReport }> = ({ report }) => {
  const consolidated = report.buildingFilter === 'ALL';

  if (report.buildings.length === 0) {
    return <p className="py-10 text-center text-sm text-stone-600">No buildings or rooms in the inventory yet.</p>;
  }

  return (
    <div className="space-y-6 text-[13px]">
      {consolidated && report.buildings.length > 1 && (
        <section aria-label="Summary by building" className="space-y-2">
          <h4 className="text-sm font-semibold text-stone-950">Summary by building</h4>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left tabular-nums">
              <thead className="bg-stone-50 text-xs text-stone-600">
                <tr className="[&>th]:px-2 [&>th]:py-2 [&>th]:font-semibold [&>th]:border-b [&>th]:border-stone-300 [&>th]:whitespace-nowrap">
                  <th scope="col">Building</th>
                  <th scope="col" className="text-right">Rooms</th>
                  <th scope="col" className="text-right">Beds</th>
                  <th scope="col" className="text-right">Occupied</th>
                  <th scope="col" className="text-right">Part occupied</th>
                  <th scope="col" className="text-right">Vacant</th>
                  <th scope="col" className="text-right">Blocked</th>
                  <th scope="col" className="text-right">Pax in</th>
                  <th scope="col" className="text-right">Beds free</th>
                  <th scope="col" className="text-right">Tours</th>
                </tr>
              </thead>
              <tbody>
                {[...report.buildings.map((b) => ({ name: b.building, s: b.stats, total: false })), { name: 'All buildings', s: report.totals, total: true }].map(({ name, s, total }) => (
                  <tr key={name} className={`[&>td]:px-2 [&>td]:py-1.5 [&>td]:border-b [&>td]:border-stone-200 ${total ? 'font-semibold bg-stone-50' : ''}`}>
                    <td className="font-semibold text-stone-950">{name}</td>
                    <td className="text-right">{s.rooms}</td>
                    <td className="text-right">{s.capacity}</td>
                    <td className="text-right text-rose-700">{s.occupied}</td>
                    <td className="text-right text-orange-700">{s.partOccupied}</td>
                    <td className="text-right text-emerald-700">{s.vacant}</td>
                    <td className="text-right">{s.blocked}</td>
                    <td className="text-right">{s.pax}</td>
                    <td className="text-right">{s.vacantBeds}</td>
                    <td className="text-right">{s.tours}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {report.buildings.map((section) => (
        <section
          key={section.building}
          aria-label={`${section.building} room allocation`}
          className="space-y-3"
          style={consolidated && report.buildings.length > 1 ? { breakBefore: 'page' } : undefined}
        >
          <div className="rounded-lg bg-brand-700 px-3 py-2 text-white">
            <h4 className="text-[15px] font-semibold">{section.building}</h4>
            <p className="text-xs text-brand-100 tabular-nums">
              {section.stats.rooms} rooms · {section.stats.zaereen} zaereen in the rooms
            </p>
          </div>
          <StatsRow s={section.stats} />
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead className="bg-stone-50 text-xs text-stone-600">
                <tr className="[&>th]:px-2 [&>th]:py-2 [&>th]:font-semibold [&>th]:border-b [&>th]:border-stone-300 [&>th]:whitespace-nowrap">
                  <th scope="col">Room</th>
                  <th scope="col">Floor</th>
                  <th scope="col" className="text-center">Capacity</th>
                  <th scope="col" className="text-center">Pax</th>
                  <th scope="col" className="text-center">Free</th>
                  <th scope="col">Status</th>
                  <th scope="col">Zaereen</th>
                  <th scope="col">Tour ID</th>
                  <th scope="col">Stay</th>
                </tr>
              </thead>
              <tbody>
                {section.rows.length > 0 ? (
                  section.rows.map((row) => <RoomRows key={`${row.building}-${row.roomNumber}`} row={row} />)
                ) : (
                  <tr>
                    <td colSpan={9} className="px-2 py-6 text-center text-stone-600">No rooms in this building.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </div>
  );
};
