import React, { useEffect, useState } from 'react';
import { Loader2, Repeat2, Search, Users, X } from 'lucide-react';
import { btn, btnSm, chip, field, fieldLabel, modalCard, modalClose, modalFooter, modalHeader, modalScrim, modalTitle } from './ui';
import { type Applicant, type ApprovalTour, fmtDay, type PassengerList, tripEnd, tripStart } from '../services/approvalPlanner';
import { isFiltered, type ListFilters, NO_FILTERS, type SortKey, SORTS, withFrom } from '../services/approvalList';
import { loadPassengers } from '../services/approvalsApi';
import { loadKey, storeKey } from '../services/nkerpSync';

const control = `${field} !px-2.5 text-[13px] md:!h-9`;

/** Search, filters and sorting for the Tour ID lists. Every filter applies together, and stays on when the tab changes. */
export const FilterBar: React.FC<{
  filters: ListFilters;
  onChange: (f: ListFilters) => void;
  offices: string[];
  /** Statuses present in the open list: the approval status, then what the planner says to do next. */
  statuses: { label: string; options: string[] }[];
  shown: number;
  total: number;
}> = ({ filters: f, onChange, offices, statuses, shown, total }) => {
  const set = (patch: Partial<ListFilters>) => onChange({ ...f, ...patch });
  const which = f.dateOf === 'arrival' ? 'Arrival' : 'Departure';
  return (
    <div role="search" aria-label="Search, filter and sort Tour IDs" className="grid grid-cols-2 gap-2 md:flex md:flex-wrap md:items-center">
      <label className="relative block col-span-2 md:w-44">
        <span className="sr-only">Search by Tour ID or office</span>
        <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input value={f.q} onChange={e => set({ q: e.target.value })} placeholder="Tour ID or office" className={`${control} !pl-9`} />
      </label>
      <select aria-label="Office" value={f.office} onChange={e => set({ office: e.target.value })} className={`${control} col-span-2 md:!w-40`}>
        <option value="">All offices</option>
        {offices.map(o => <option key={o}>{o}</option>)}
      </select>
      <div className="col-span-2 flex items-center gap-1.5">
        <select aria-label="Filter by arrival or departure date" value={f.dateOf} onChange={e => set({ dateOf: e.target.value as ListFilters['dateOf'] })} className={`${control} !w-auto shrink-0`}>
          <option value="arrival">Arrival</option>
          <option value="departure">Departure</option>
        </select>
        <input type="date" aria-label={`${which} date, or the first day of a range`} value={f.from} onChange={e => onChange(withFrom(f, e.target.value))} className={`${control} min-w-0 md:!w-[8.4rem] tabular-nums`} />
        <span className="text-[13px] text-stone-600">to</span>
        <input type="date" aria-label={`Last ${which.toLowerCase()} day of the range`} value={f.to} min={f.from} onChange={e => set({ to: e.target.value })} className={`${control} min-w-0 md:!w-[8.4rem] tabular-nums`} />
      </div>
      <select aria-label="Approval status" value={f.status} onChange={e => set({ status: e.target.value })} className={`${control} md:!w-36`}>
        <option value="">Any status</option>
        {statuses.map(g => <optgroup key={g.label} label={g.label}>{g.options.map(o => <option key={o}>{o}</option>)}</optgroup>)}
      </select>
      <select aria-label="Sort by" value={f.sort} onChange={e => set({ sort: e.target.value as SortKey })} className={`${control} md:!w-44`}>
        {SORTS.map(s => <option key={s.id} value={s.id}>{s.id ? `Sort: ${s.label}` : s.label}</option>)}
      </select>
      {isFiltered(f) && <button type="button" className={`${btnSm.ghost} max-md:h-10`} onClick={() => onChange({ ...NO_FILTERS, dateOf: f.dateOf, sort: f.sort })}><X className="w-4 h-4" />Clear filters</button>}
      <p role="status" className="text-[13px] text-stone-600 tabular-nums max-md:self-center">{isFiltered(f) && `${shown} of ${total} Tour ID${total === 1 ? '' : 's'}`}</p>
    </div>
  );
};

const useEscape = (onClose: () => void) => useEffect(() => {
  const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
  document.addEventListener('keydown', onKey);
  return () => document.removeEventListener('keydown', onKey);
}, [onClose]);

const TourLine: React.FC<{ tour: ApprovalTour }> = ({ tour: t }) => (
  <p className="mt-1.5 text-[13px] leading-relaxed text-stone-600 tabular-nums">{t.office || '—'} · {fmtDay(tripStart(t))} → {fmtDay(tripEnd(t), true)}</p>
);

/** Beside every Tour ID in the approval lists, as NKERP's View Applicant button. */
export const PassengersButton: React.FC<{ tour: ApprovalTour; onOpen: (t: ApprovalTour) => void; className?: string }> = ({ tour, onOpen, className = '' }) => (
  <button type="button" onClick={e => { e.stopPropagation(); onOpen(tour); }} aria-label={`View Applicants of ${tour.ref}`} className={`${btnSm.secondary} max-md:h-10 ${className}`}>
    <Users className="w-4 h-4 text-brand-700" />View Applicants
  </button>
);

const COLUMNS: [string, (a: Applicant) => React.ReactNode][] = [
  ['ITS No.', a => a.its || '—'],
  ['Name', a => <span className="block min-w-[12rem] whitespace-normal font-medium text-stone-950">{a.name || '—'}</span>],
  ['Date of birth', a => fmtDay(a.dob, true)],
  ['Age', a => a.age ?? '—'],
  ['Gender', a => a.gender || '—'],
  ['Birth place', a => a.birthPlace || '—'],
  ['Nationality', a => a.nationality || '—'],
  ['Type', a => a.infant ? <span className={chip('info')}>Infant</span> : a.dummy ? <span className={chip('wait')}>Dummy</span> : 'Applicant'],
  ['Lead', a => a.lead ? 'Yes' : 'No'],
  ['Accommodation', a => a.accommodation ? 'Yes' : 'No'],
  ['Safai Chitthi date', a => a.safaiChitthi ? fmtDay(a.safaiChitthi, true) : 'N/A'],
];
const PASSPORT_COLUMNS: typeof COLUMNS = [
  ['Passport No.', a => a.passport?.number || '—'],
  ['Name in passport', a => <span className="block min-w-[12rem] whitespace-normal">{a.passport?.name || '—'}</span>],
  ['Place of issue', a => a.passport?.issuedAt || '—'],
  ['Issue date', a => fmtDay(a.passport?.issued ?? '', true)],
  ['Expiry date', a => fmtDay(a.passport?.expires ?? '', true)],
];

/** Everyone on a Tour ID, with the details of NKERP's own View Applicant list, over the list it was opened from. */
export const PassengersDialog: React.FC<{ tour: ApprovalTour; onClose: () => void }> = ({ tour: t, onClose }) => {
  const [data, setData] = useState<PassengerList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState('');
  const [keyNote, setKeyNote] = useState<string | null>(null);
  useEscape(onClose);
  useEffect(() => {
    let open = true;
    loadPassengers(t.id, loadKey()).then(r => { if (open) setData(r); }, e => { if (open) setError(e instanceof Error ? e.message : 'The applicants could not be read.'); });
    return () => { open = false; };
  }, [t.id]);
  const unlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setKeyNote('Checking…');
    try {
      const r = await loadPassengers(t.id, key.trim());
      if (r.passports !== 'shown') return setKeyNote('That access key was not accepted.');
      storeKey(key.trim());
      setData(r);
    } catch (err) { setKeyNote(err instanceof Error ? err.message : 'The applicants could not be read.'); }
  };
  const list = data?.passengers;
  const infants = list?.filter(a => a.infant).length ?? 0, dummies = list?.filter(a => a.dummy).length ?? 0;
  const columns = data?.passports === 'shown' ? [...COLUMNS, ...PASSPORT_COLUMNS] : COLUMNS;
  return (
    <div className={`${modalScrim} !z-[80]`} role="dialog" aria-modal="true" aria-label={`Applicants of ${t.ref}`} onClick={onClose}>
      <div className={`${modalCard} max-w-7xl`} onClick={e => e.stopPropagation()}>
        <div className={modalHeader}>
          <div className="min-w-0">
            <h3 className={`${modalTitle} tabular-nums`}>Applicants of {t.ref} · {t.paxTotal} pax</h3>
            <TourLine tour={t} />
          </div>
          <button type="button" autoFocus onClick={onClose} className={`${modalClose} max-md:w-10 max-md:h-10`} aria-label="Close"><X className="w-5 h-5" /></button>
        </div>
        <div className="overflow-auto">
          {error ? <p role="alert" className="px-5 sm:px-6 py-8 text-sm text-rose-700">{error}</p>
            : !list ? <p className="px-5 sm:px-6 py-8 text-sm text-stone-600"><Loader2 className="w-4 h-4 animate-spin inline mr-2" />Reading the applicants from NKERP…</p>
            : !list.length ? <p className="px-5 sm:px-6 py-8 text-sm text-stone-600">The Tour Operator has not added any applicant to this Tour ID in NKERP yet.</p> : <>
              <div className="sticky left-0 px-5 sm:px-6 py-3 space-y-2 text-[13px] text-stone-600">
                <p className="tabular-nums">
                  {list.length} applicant{list.length === 1 ? '' : 's'} added{infants ? ` · ${infants} infant${infants === 1 ? '' : 's'}` : ''}{dummies ? ` · ${dummies} dummy` : ''}
                  {list.length < t.paxTotal && <span className="text-amber-800"> · {t.paxTotal - list.length} of the {t.paxTotal} pax not added in NKERP yet</span>}
                </p>
                {data.passports === 'no-key' && <p>Passport details are not shown: the app has no access key set, so anyone with its link could read them.</p>}
                {data.passports === 'locked' && (
                  <form onSubmit={unlock} className="flex flex-wrap items-center gap-2">
                    <label htmlFor="passport-key">Passport details need the app's access key:</label>
                    <input id="passport-key" type="password" autoComplete="current-password" value={key} onChange={e => setKey(e.target.value)} className={`${control} !w-44`} />
                    <button type="submit" disabled={!key.trim() || keyNote === 'Checking…'} className={`${btnSm.secondary} max-md:h-10`}>Show passports</button>
                    <span role="status">{keyNote}</span>
                  </form>
                )}
              </div>
              <table className="min-w-full text-[13px]">
                <thead className="bg-stone-50 text-xs text-stone-600 sticky top-0"><tr>
                  {['No.', ...columns.map(([label]) => label)].map((h, i) => <th key={h} className={`text-left font-semibold whitespace-nowrap px-3 py-2.5 ${i ? '' : 'sm:pl-6'}`}>{h}</th>)}
                </tr></thead>
                <tbody>{list.map((a, i) => (
                  <tr key={a.id} className="border-t border-stone-200 text-stone-800 tabular-nums whitespace-nowrap">
                    <td className="px-3 py-2 sm:pl-6 text-stone-500">{i + 1}</td>
                    {columns.map(([label, show]) => <td key={label} className="px-3 py-2">{show(a)}</td>)}
                  </tr>
                ))}</tbody>
              </table>
            </>}
        </div>
      </div>
    </div>
  );
};

/** Send an approved Tour ID back for re-approval: the reason is required, and is kept if NKERP refuses. */
export const SendBackDialog: React.FC<{ tour: ApprovalTour; by?: string; onSend: (remark: string) => Promise<void>; onClose: () => void }> = ({ tour: t, by, onSend, onClose }) => {
  const [remark, setRemark] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => { if (!busy) onClose(); };
  useEscape(close);
  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!remark.trim() || busy) return;
    setBusy(true);
    setError(null);
    try { await onSend(remark.trim()); onClose(); }
    catch (err) { setError(err instanceof Error ? err.message : 'It could not be sent for re-approval.'); setBusy(false); }
  };
  return (
    <div className={`${modalScrim} !z-[80]`} role="dialog" aria-modal="true" aria-label={`Send ${t.ref} for re-approval`}>
      <form className={`${modalCard} max-w-lg`} onSubmit={send}>
        <div className={modalHeader}>
          <div className="min-w-0">
            <h3 className={`${modalTitle} tabular-nums`}>Send {t.ref} for re-approval</h3>
            <TourLine tour={t} />
          </div>
          <button type="button" onClick={close} disabled={busy} className={`${modalClose} max-md:w-10 max-md:h-10`} aria-label="Close"><X className="w-5 h-5" /></button>
        </div>
        <div className="px-5 sm:px-6 py-5 space-y-3 overflow-y-auto">
          <label className="block">
            <span className={fieldLabel}>Reason for re-approval <span className="font-normal text-stone-500">(required)</span></span>
            <textarea autoFocus required rows={3} maxLength={500} value={remark} onChange={e => setRemark(e.target.value)} disabled={busy}
              placeholder="For example: Najaf is over the limit on 12 Dec, review the city dates" className={`${field} !h-auto py-2 leading-relaxed resize-y`} />
          </label>
          <p className="text-[13px] leading-relaxed text-stone-600">NKERP takes the Tour ID out of Approved and keeps the reason in its Tour History. It moves to Re-approvals with its dates, pax and approval history unchanged. Recorded as sent by <span className="font-semibold text-stone-900">{by || 'name not given'}</span>.</p>
          {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        </div>
        <div className={modalFooter}>
          <button type="button" className={btn.secondary} onClick={close} disabled={busy}>Cancel</button>
          <button type="submit" className={btn.primary} disabled={busy || !remark.trim()}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Repeat2 className="w-4 h-4" />}{busy ? 'Sending…' : 'Send for re-approval'}</button>
        </div>
      </form>
    </div>
  );
};
