import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, Loader2, RefreshCw, Search, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import type { Reservation } from '../types';
import type { RuleWarning } from '../services/allocationRules';
import { fetchOverrides, type OverrideRecord } from '../services/api';
import { btn, card, chip, field, fieldLabel, modalCard, modalClose, modalFooter, modalHeader, modalScrim, modalTitle } from './ui';

/** One room move in a manual allotment, with the allocation rules it breaks. */
export interface OverrideMove {
  members: Reservation[];
  building: string;
  roomNumber: string;
  warnings: RuleWarning[];
  /** The room they were in before, if any. */
  fromRoom?: string;
}

const ADMIN_NAME_KEY = 'najaf-override-admin-name';
const savedAdmin = () => { try { return localStorage.getItem(ADMIN_NAME_KEY) || ''; } catch { return ''; } };
const saveAdmin = (name: string) => { try { localStorage.setItem(ADMIN_NAME_KEY, name); } catch { /* the name is asked again next time */ } };

/**
 * The warning shown before a manual allotment that breaks allocation rules. It names each rule, says why the
 * allotment was flagged, and lets the Admin go ahead: manual allotment is never blocked. The Admin's name is
 * asked for the allocation log and remembered on this device.
 */
export const OverridePrompt: React.FC<{
  moves: OverrideMove[];
  guestName: string;
  /** Chosen in the AI Planner: logged when the plan is allocated. */
  planner?: boolean;
  onCancel: () => void;
  onConfirm: (admin: string) => void;
}> = ({ moves, guestName, planner, onCancel, onConfirm }) => {
  const [admin, setAdmin] = useState(savedAdmin);
  const [touched, setTouched] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const count = moves.reduce((n, m) => n + m.warnings.length, 0);
  const first = moves[0];
  const name = admin.trim();

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', key);
    if (!savedAdmin()) input.current?.focus();
    return () => window.removeEventListener('keydown', key);
  }, [onCancel]);

  const submit = (e?: React.FormEvent) => {
    e?.preventDefault();
    setTouched(true);
    if (!name) { input.current?.focus(); return; }
    saveAdmin(name);
    onConfirm(name);
  };

  return (
    <div className={modalScrim} role="dialog" aria-modal="true" aria-labelledby="override-title" aria-describedby="override-rules">
      <form onSubmit={submit} className={`${modalCard} max-w-xl`}>
        <div className={modalHeader}>
          <div className="flex items-start gap-3 min-w-0">
            <span className="mt-0.5 w-9 h-9 shrink-0 rounded-full flex items-center justify-center bg-amber-100 text-amber-700">
              <ShieldAlert className="w-5 h-5" />
            </span>
            <div className="min-w-0">
              <h3 id="override-title" className={modalTitle}>
                {count === 1 ? 'This allotment overrides an allocation rule' : `This allotment overrides ${count} allocation rules`}
              </h3>
              <p className="mt-1 text-sm text-stone-600">
                {moves.length === 1 ? `${first.building} ${first.roomNumber}` : moves.map((m) => `${m.building} ${m.roomNumber}`).join(' and ')} · for {guestName}
              </p>
            </div>
          </div>
          <button type="button" onClick={onCancel} aria-label="Close" className={modalClose}>
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 sm:px-6 py-5 space-y-4 overflow-y-auto">
          <div id="override-rules" className="space-y-3">
            {moves.map((m) => (
              <div key={`${m.building}|${m.roomNumber}`}>
                {moves.length > 1 && (
                  <p className="mb-1.5 text-[13px] font-semibold text-stone-800">
                    {m.members.length ? `${m.members.length === 1 ? m.members[0].applicantName : `${m.members.length} zaereen`} → ` : ''}{m.building} {m.roomNumber}
                  </p>
                )}
                <ul className="space-y-2">
                  {m.warnings.map((w, i) => (
                    <li key={i} className="flex items-start gap-2.5 rounded-xl px-4 py-3 bg-amber-50 ring-1 ring-inset ring-amber-200 text-amber-900">
                      <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-amber-700" />
                      <div className="min-w-0 text-[13px] leading-relaxed">
                        <p className="font-semibold">{w.title}</p>
                        <p className="mt-0.5">{w.detail}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>

          <p className="text-[13px] leading-relaxed text-stone-600">
            The AI Planner keeps to these rules. As Admin you can still allot this room: it is your decision.
            {planner ? ' The override is written to the allocation log when you allocate the plan.' : ' The override is written to the allocation log with the room, Tour ID, your name and the time.'}
          </p>

          <div>
            <label htmlFor="override-admin" className={fieldLabel}>Admin name for the allocation log</label>
            <input
              id="override-admin" ref={input} value={admin} onChange={(e) => setAdmin(e.target.value)} onBlur={() => setTouched(true)}
              autoComplete="name" maxLength={80} placeholder="Your name" className={`${field} w-full`}
              aria-invalid={touched && !name} aria-describedby={touched && !name ? 'override-admin-error' : undefined}
            />
            {touched && !name && <p id="override-admin-error" className="mt-1.5 text-[13px] text-rose-700">Add your name so the log shows who made this override.</p>}
          </div>
        </div>

        <div className={modalFooter}>
          <button type="button" onClick={onCancel} className={btn.secondary}>Cancel</button>
          <button type="submit" className={btn.primary}>
            <ShieldCheck className="w-4 h-4" />
            <span>{planner ? 'Override and choose room' : 'Override and allot'}</span>
          </button>
        </div>
      </form>
    </div>
  );
};

const when = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}, ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
};
const ACTION_LABEL: Record<OverrideRecord['action'], string> = {
  allot: 'Allot', 'family-allot': 'Family allot', switch: 'Switch room', swap: 'Swap rooms', planner: 'AI Planner choice',
};

/** The allocation log of manual overrides: room, Tour ID, rules overridden, Admin and time. */
export const OverrideLogPanel: React.FC<{ refreshKey?: unknown }> = ({ refreshKey }) => {
  const [records, setRecords] = useState<OverrideRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const load = () => fetchOverrides().then((r) => { setRecords(r); setError(null); }, (e) => setError(e instanceof Error ? e.message : 'The allocation log could not be loaded.'));
  useEffect(() => { void load(); }, [refreshKey]);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (records ?? []).filter((r) => !needle || [r.building, r.roomNumber, `${r.building} ${r.roomNumber}`, r.admin.name, ...r.tours,
      ...r.rules.map((x) => x.title), ...r.pax.flatMap((p) => [p.name, p.its, p.office])].join(' ').toLowerCase().includes(needle));
  }, [records, q]);

  return (
    <section className={`mt-6 ${card} overflow-hidden`}>
      <header className="flex flex-col gap-3 px-4 sm:px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-base font-semibold leading-snug text-stone-950">Allocation log: manual overrides</h2>
          <p className="mt-0.5 text-[13px] text-stone-600">
            {records ? `${records.length} ${records.length === 1 ? 'room allotted' : 'rooms allotted'} against an allocation rule after the warning` : 'Rooms the Admin allotted against an allocation rule'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="relative flex-1 sm:flex-none">
            <span className="sr-only">Search the allocation log</span>
            <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Room, Tour ID, rule, Admin or name" className={`${field} pl-9 sm:w-72`} />
          </label>
          <button type="button" className={`${btn.secondary} w-10 !px-0 shrink-0`} onClick={() => void load()} aria-label="Reload the allocation log" title="Reload the allocation log">
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </header>
      {error && <p role="alert" className="px-4 sm:px-5 py-3 text-sm text-rose-700 border-t border-stone-200">{error}</p>}
      {!records && !error && (
        <p className="px-4 sm:px-5 py-6 text-sm text-stone-600 border-t border-stone-200 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />Loading the allocation log…</p>
      )}
      {records && !shown.length && (
        <div className="px-4 sm:px-5 py-8 border-t border-stone-200 flex items-start gap-3">
          <ShieldCheck className="w-5 h-5 mt-0.5 shrink-0 text-stone-400" />
          {records.length ? (
            <p className="text-sm text-stone-600">No override matches “{q.trim()}”. Try a room, Tour ID, rule, Admin name or zair.</p>
          ) : (
            <div className="text-sm">
              <p className="font-medium text-stone-900">No manual override yet.</p>
              <p className="mt-0.5 text-stone-600">When an Admin allots a room that breaks an allocation rule and confirms the warning, it is recorded here.</p>
            </div>
          )}
        </div>
      )}
      {shown.length > 0 && (
        <div className="overflow-x-auto border-t border-stone-200">
          <table className="min-w-full text-sm">
            <thead className="bg-stone-50 text-xs font-semibold text-stone-600">
              <tr>
                <th className="w-9" />
                <th className="text-left font-semibold px-3 py-2.5 whitespace-nowrap">Date and time</th>
                <th className="text-left font-semibold px-3 py-2.5">Room</th>
                <th className="text-left font-semibold px-3 py-2.5">Tour ID</th>
                <th className="text-left font-semibold px-3 py-2.5">Rules overridden</th>
                <th className="text-left font-semibold px-3 py-2.5">Admin</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <React.Fragment key={r.id}>
                  <tr className={`border-t border-stone-200 hover:bg-stone-50 cursor-pointer ${open === r.id ? 'bg-stone-50' : ''}`} onClick={() => setOpen(open === r.id ? null : r.id)}>
                    <td className="pl-3 h-11">
                      <button type="button" className="w-7 h-7 rounded-lg flex items-center justify-center text-stone-500 cursor-pointer" aria-expanded={open === r.id}
                        aria-label={`${open === r.id ? 'Hide' : 'Show'} details of the override for ${r.building} ${r.roomNumber}`}>
                        {open === r.id ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                      </button>
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap text-stone-700 tabular-nums">{when(r.at)}</td>
                    <td className="px-3 py-2.5 font-semibold text-stone-950 tabular-nums whitespace-nowrap">{r.building} {r.roomNumber}</td>
                    <td className="px-3 py-2.5 text-stone-700 tabular-nums">{r.tours.join(', ') || '—'}</td>
                    <td className="px-3 py-2.5">
                      <span className="flex flex-wrap gap-1">
                        {[...new Set(r.rules.map((x) => x.title))].map((t) => <span key={t} className={chip('wait')}>{t}</span>)}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-stone-800 whitespace-nowrap">{r.admin.name}</td>
                  </tr>
                  {open === r.id && (
                    <tr className="border-t border-stone-200">
                      <td colSpan={6} className="bg-stone-50 px-4 sm:px-5 py-4 space-y-3">
                        <p className="text-[13px] text-stone-700">
                          {ACTION_LABEL[r.action] || r.action}{r.fromRoom ? ` from ${r.fromRoom}` : ''} to {r.building} {r.roomNumber} · by {r.admin.name} ({r.admin.role === 'admin' ? 'Admin' : r.admin.role}) · {when(r.at)}
                        </p>
                        <ul className="space-y-1.5">
                          {r.rules.map((x, i) => (
                            <li key={i} className="text-[13px] leading-relaxed text-stone-800"><span className="font-semibold">{x.title}:</span> {x.detail}</li>
                          ))}
                        </ul>
                        <table className="min-w-full text-[13px]">
                          <thead className="text-xs text-stone-600">
                            <tr>
                              <th className="text-left font-semibold pb-1.5 pr-3">Name</th>
                              <th className="text-left font-semibold pb-1.5 pr-3">ITS</th>
                              <th className="text-left font-semibold pb-1.5 pr-3">Tour ID</th>
                              <th className="text-left font-semibold pb-1.5 pr-3">Family</th>
                              <th className="text-left font-semibold pb-1.5">Office</th>
                            </tr>
                          </thead>
                          <tbody>{r.pax.map((p) => (
                            <tr key={p.reservationId} className="border-t border-stone-200">
                              <td className="py-2 pr-3 font-medium text-stone-900">{p.name}</td>
                              <td className="py-2 pr-3 tabular-nums text-stone-700">{p.its}</td>
                              <td className="py-2 pr-3 tabular-nums text-stone-700">{p.tour}</td>
                              <td className="py-2 pr-3 tabular-nums text-stone-700">{p.family || '—'}</td>
                              <td className="py-2 text-stone-700">{p.office || '—'}</td>
                            </tr>
                          ))}</tbody>
                        </table>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
