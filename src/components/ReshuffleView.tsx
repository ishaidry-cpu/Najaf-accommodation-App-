import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, Download, Hotel, Info, Loader2, RefreshCw, Shuffle, Wand2, X } from 'lucide-react';
import { btn, card, chip, field, fieldLabel, PageHeader, panel } from './ui';
import { type City, fmtDay, todayBaghdad } from '../services/approvalPlanner';
import {
  CHANGE_LABEL, changeKind, cityDates, cityStay, defaultReshuffleSettings, normalizeReshuffleSettings, officeAllowed, officeName, officeWords,
  type PlannedTour, planReshuffle, type ReshuffleReport, type ReshuffleSettings, type ReshuffleSnapshot, sizeAllowed, sizeText, staysText, summaryLine,
  tourLabel, tripStart,
} from '../services/reshuffle';
import { loadReshuffle, refreshReshuffle, saveReshuffleSettings } from '../services/reshuffleApi';
import { downloadReshuffleExcel } from '../services/reshuffleExport';

const ago = (iso: string | null) => {
  if (!iso) return 'never';
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
const th = 'text-left font-semibold px-3 py-2.5 whitespace-nowrap';
const thR = 'text-right font-semibold px-3 py-2.5 whitespace-nowrap';
const thead = 'bg-stone-50 text-xs font-semibold text-stone-600';
const td = 'px-3 py-2.5 align-top';
const tdR = 'px-3 py-2.5 align-top text-right tabular-nums';
const sameSettings = (a: ReshuffleSettings, b: ReshuffleSettings) => JSON.stringify(a) === JSON.stringify(b);
/** The read covers the settings' arrival window. */
const covers = (snap: ReshuffleSnapshot, s: ReshuffleSettings) => Boolean(snap.window && snap.window.from <= s.from && snap.window.to >= s.to);

const StayCell: React.FC<{ p: PlannedTour; city: City }> = ({ p, city }) => {
  const stay = cityStay(p, city);
  if (stay === '—') return <span className="text-stone-400">—</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="tabular-nums whitespace-nowrap">{cityDates(p.segments, city)}</span>
      <span className={chip(stay === 'Hotel' ? 'wait' : 'ok')}>{stay === 'Hotel' ? <><Hotel className="w-3 h-3" />Hotel</> : 'Faiz'}</span>
    </span>
  );
};

const Section: React.FC<{ title: React.ReactNode; hint?: React.ReactNode; children: React.ReactNode }> = ({ title, hint, children }) => (
  <div className="border-t border-stone-200">
    <div className="px-4 sm:px-5 pt-4 pb-3">
      <h3 className="text-[15px] font-semibold text-stone-950 tabular-nums">{title}</h3>
      {hint && <p className="mt-0.5 text-[13px] text-stone-600">{hint}</p>}
    </div>
    {children}
  </div>
);

function GroupTable({ rows, mode }: { rows: PlannedTour[]; mode: 'hotel' | 'swap' | 'all' }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className={thead}>
          <tr>
            <th className={th}>Tour ID</th><th className={th}>Office</th><th className={thR}>Faiz pax</th>
            {mode === 'swap' ? <><th className={th}>Approved now</th><th className={th}>New</th></>
              : <><th className={th}>Karbala</th><th className={th}>Najaf</th></>}
            {mode === 'all' && <><th className={th}>Change</th><th className={th}>Approved now</th></>}
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-100">
          {rows.map(p => {
            const kind = changeKind(p);
            return (
              <tr key={p.tour.id} className={p.hotel.length ? 'bg-amber-50/40' : ''}>
                <td className={`${td} font-medium tabular-nums whitespace-nowrap text-stone-950`}>{tourLabel(p.tour.ref)}</td>
                <td className={`${td} text-stone-800 min-w-[12rem]`}>{officeName(p.tour)}
                  {p.linked.length > 0 && <span className="block text-xs text-stone-500">Linked with {p.linked.join(', ')}</span>}</td>
                <td className={`${tdR} font-semibold text-stone-950`}>{p.tour.paxFaiz}</td>
                {mode === 'swap'
                  ? <><td className={`${td} text-stone-600 tabular-nums min-w-[15rem]`}>{staysText(p.tour.approved)}</td>
                    <td className={`${td} text-stone-950 font-medium tabular-nums min-w-[15rem]`}>{staysText(p.segments)}</td></>
                  : <><td className={td}><StayCell p={p} city="KARBALA" /></td><td className={td}><StayCell p={p} city="NAJAF" /></td></>}
                {mode === 'all' && <>
                  <td className={`${td} whitespace-nowrap`}>
                    <span className={chip(kind === 'none' ? 'neutral' : p.hotel.length ? 'wait' : 'info')}>{CHANGE_LABEL[kind]}</span></td>
                  <td className={`${td} text-stone-600 tabular-nums min-w-[15rem]`}>{staysText(p.tour.approved)}</td>
                </>}
              </tr>
            );
          })}
        </tbody>
        {mode === 'hotel' && rows.length > 1 && (
          <tfoot className="border-t border-stone-200">
            <tr><td className={td} /><td className={`${td} font-semibold text-stone-900`}>Total</td>
              <td className={`${tdR} font-semibold text-stone-950`}>{rows.reduce((n, p) => n + p.tour.paxFaiz, 0)}</td><td className={td} /><td className={td} /></tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

function DailyTable({ report }: { report: ReshuffleReport }) {
  const dates = [...new Set(report.days.map(d => d.date))];
  const cell = (n: number, limit: number, after: boolean) =>
    `${tdR} ${n > limit ? 'bg-rose-50 text-rose-700 font-semibold' : after && n >= limit - 5 ? 'bg-emerald-50 text-emerald-800 font-semibold' : 'text-stone-900'}`;
  const { NAJAF: nl, KARBALA: kl } = report.settings.limits;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className={thead}>
          <tr><th className={th}>Date</th><th className={thR}>Najaf now</th><th className={thR}>Najaf after ({nl})</th>
            <th className={thR}>Karbala now</th><th className={thR}>Karbala after ({kl})</th></tr>
        </thead>
        <tbody className="divide-y divide-stone-100">
          {dates.map(date => {
            const n = report.days.find(d => d.date === date && d.city === 'NAJAF')!;
            const k = report.days.find(d => d.date === date && d.city === 'KARBALA')!;
            return (
              <tr key={date}>
                <td className={`${td} tabular-nums whitespace-nowrap text-stone-900`}>{fmtDay(date)}</td>
                <td className={cell(n.now, nl, false)}>{n.now}</td><td className={cell(n.after, nl, true)}>{n.after}</td>
                <td className={cell(k.now, kl, false)}>{k.now}</td><td className={cell(k.after, kl, true)}>{k.after}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export const ReshuffleView: React.FC = () => {
  const today = todayBaghdad();
  const [snapshot, setSnapshot] = useState<ReshuffleSnapshot | null>(null);
  const [draft, setDraft] = useState<ReshuffleSettings>(() => defaultReshuffleSettings(today));
  const [report, setReport] = useState<ReshuffleReport | null>(null);
  const [busy, setBusy] = useState<null | 'loading' | 'reading' | 'planning'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  /** Plan on the next frame, so the "Working out the plan" state paints first. */
  const plan = useCallback((snap: ReshuffleSnapshot, settings: ReshuffleSettings) => new Promise<void>(resolve => {
    setBusy('planning');
    setTimeout(() => {
      try { if (alive.current) setReport(planReshuffle(snap, settings)); }
      catch (e) { setError(e instanceof Error ? `The plan could not be worked out: ${e.message}` : 'The plan could not be worked out.'); }
      finally { if (alive.current) setBusy(null); resolve(); }
    }, 30);
  }), []);

  useEffect(() => {
    loadReshuffle().then(async state => {
      if (!alive.current) return;
      setSnapshot(state.snapshot);
      setDraft(state.settings);
      if (state.snapshot.collectedAt && covers(state.snapshot, state.settings)) await plan(state.snapshot, state.settings);
      else setBusy(null);
    }, e => { setError(e instanceof Error ? e.message : 'The reshuffle could not be loaded.'); setBusy(null); });
  }, [plan]);

  const settings = useMemo(() => normalizeReshuffleSettings(draft, today), [draft, today]);
  const needsRead = !snapshot?.collectedAt || !covers(snapshot, settings);

  const readNkerp = async () => {
    setError(null);
    setBusy('reading');
    try {
      const state = await refreshReshuffle(settings);
      if (!alive.current) return;
      setSnapshot(state.snapshot);
      await plan(state.snapshot, settings);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'NKERP could not be read.');
      setBusy(null);
    }
  };
  const generate = async () => {
    if (needsRead || !snapshot) return readNkerp();
    setError(null);
    saveReshuffleSettings(settings).catch(() => { /* the plan still shows; the settings are saved on the next read */ });
    await plan(snapshot, settings);
  };

  const set = <K extends keyof ReshuffleSettings>(k: K, v: ReshuffleSettings[K]) => setDraft(d => ({ ...d, [k]: v }));
  const setLimit = (city: City, v: string) => setDraft(d => ({ ...d, limits: { ...d.limits, [city]: Number(v) } }));
  const stale = report && !sameSettings(report.settings, settings);
  const working = busy === 'reading' || busy === 'planning';
  const matched = useMemo(() => {
    if (!snapshot) return [];
    const words = officeWords(settings.hotelOffices);
    return [...new Set(snapshot.tours.filter(t => t.paxFaiz > 0 && officeAllowed(t, words)).map(officeName))].sort();
  }, [snapshot, settings.hotelOffices]);
  /** Faiz groups arriving in the window from the allowed offices, and how many of them are the chosen size. */
  const sizeMatch = useMemo(() => {
    if (!snapshot) return null;
    const words = officeWords(settings.hotelOffices);
    const fromOffices = snapshot.tours.filter(t => t.paxFaiz > 0 && officeAllowed(t, words) && tripStart(t) >= settings.from && tripStart(t) <= settings.to);
    const sized = fromOffices.filter(t => sizeAllowed(t, settings));
    return { offices: fromOffices.length, sized: sized.length, pax: sized.reduce((n, t) => n + t.paxFaiz, 0) };
  }, [snapshot, settings]);
  const setPax = (k: 'hotelPaxMin' | 'hotelPaxMax', v: string) => set(k, Math.max(0, Math.round(Number(v)) || 0));

  const r = report;
  const span = r ? `${fmtDay(r.settings.from)}–${fmtDay(r.settings.to)}` : '';
  const tiles = r ? [
    { label: 'Groups to hotel', value: `${r.hotelMoves.length}`, hint: `${r.hotelMoves.reduce((n, p) => n + p.tour.paxFaiz, 0)} Faiz pax`, tone: r.hotelMoves.length ? 'text-amber-700' : 'text-stone-950' },
    { label: 'Order swaps', value: `${r.swaps.length}`, hint: 'Still in Faiz', tone: 'text-stone-950' },
    { label: 'No change', value: `${r.unchanged.length}`, hint: `of ${r.planned.length} Faiz groups`, tone: 'text-stone-950' },
    { label: 'Busiest Najaf day', value: `${r.peaks.now.NAJAF} → ${r.peaks.after.NAJAF}`, hint: `Now → after · limit ${r.settings.limits.NAJAF}`,
      tone: r.peaks.after.NAJAF > r.settings.limits.NAJAF ? 'text-rose-700' : 'text-stone-950' },
    { label: 'Busiest Karbala day', value: `${r.peaks.now.KARBALA} → ${r.peaks.after.KARBALA}`, hint: `Now → after · limit ${r.settings.limits.KARBALA}`,
      tone: r.peaks.after.KARBALA > r.settings.limits.KARBALA ? 'text-rose-700' : 'text-stone-950' },
  ] : [];

  return (
    <div className="space-y-6">
      <PageHeader title="Reshuffle"
        description="A what-if plan for Tour IDs NKERP has already approved: which groups go to a hotel and which swap city order, so every day fits the limits you set. Nothing is changed in NKERP."
        meta={<p className="text-[13px] text-stone-600 tabular-nums">
          Read from NKERP {ago(snapshot?.collectedAt ?? null)}{snapshot?.window ? ` · approved arrivals ${fmtDay(snapshot.window.from)}–${fmtDay(snapshot.window.to, true)}` : ''}
          {snapshot?.errors.length ? ` · ${snapshot.errors.length} read problem${snapshot.errors.length === 1 ? '' : 's'}` : ''}</p>}
        actions={<>
          <button type="button" className={btn.secondary} disabled={!r || working || !r.planned.length} onClick={() => r && downloadReshuffleExcel(r)}
            title="Download this report as an Excel workbook"><Download className="w-4 h-4" />Download Excel</button>
          <button type="button" className={btn.secondary} onClick={readNkerp} disabled={working || busy === 'loading'}>
            {busy === 'reading' ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
            {busy === 'reading' ? 'Reading NKERP…' : 'Refresh from NKERP'}</button>
        </>} />

      {error && (
        <div role="alert" className="rounded-xl bg-rose-50 ring-1 ring-inset ring-rose-200 pl-4 pr-2 py-2 text-sm text-rose-700 flex items-center gap-2.5">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span className="min-w-0 flex-1 py-1 break-words">{error}</span>
          <button type="button" className="shrink-0 w-9 h-9 rounded-lg flex items-center justify-center hover:bg-rose-100 cursor-pointer" onClick={() => setError(null)} aria-label="Dismiss"><X className="w-4 h-4" /></button>
        </div>
      )}

      <section className={`${card} overflow-hidden`} aria-labelledby="reshuffle-settings">
        <header className="px-4 sm:px-5 py-3.5 border-b border-stone-200">
          <h2 id="reshuffle-settings" className="text-base font-semibold text-stone-950">Report settings</h2>
        </header>
        {/* Locked until the saved settings arrive, so they never overwrite what someone has typed. */}
        <fieldset disabled={busy === 'loading'} className="min-w-0 border-0 p-4 sm:p-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4 disabled:opacity-60">
          <label className="block"><span className={fieldLabel}>Arrivals from</span>
            <input type="date" className={`${field} tabular-nums`} value={draft.from} onChange={e => set('from', e.target.value)} /></label>
          <label className="block"><span className={fieldLabel}>Arrivals to</span>
            <input type="date" className={`${field} tabular-nums`} value={draft.to} min={draft.from} onChange={e => set('to', e.target.value)} /></label>
          <label className="block"><span className={fieldLabel}>Najaf limit (Faiz pax at a time)</span>
            <input type="number" min={0} max={5000} inputMode="numeric" className={`${field} tabular-nums`} value={draft.limits.NAJAF} onChange={e => setLimit('NAJAF', e.target.value)} /></label>
          <label className="block"><span className={fieldLabel}>Karbala limit (Faiz pax at a time)</span>
            <input type="number" min={0} max={5000} inputMode="numeric" className={`${field} tabular-nums`} value={draft.limits.KARBALA} onChange={e => setLimit('KARBALA', e.target.value)} /></label>
          <div className="sm:col-span-2">
            <label className="block"><span className={fieldLabel}>Offices that can go to a hotel</span>
              <input className={field} value={draft.hotelOffices} placeholder="Any office" onChange={e => set('hotelOffices', e.target.value)} /></label>
            <p className="mt-1.5 text-[13px] text-stone-600">Words from the office name, separated by commas. Leave blank to let any office go to a hotel.</p>
            {snapshot?.collectedAt && (
              <p className="mt-1.5 text-[13px] text-stone-600">{matched.length
                ? <>Matches: {matched.join(' · ')}</>
                : <span className="text-amber-800">No approved group in the last read matches these words.</span>}</p>
            )}
          </div>
          <div className="sm:col-span-2">
            <span id="reshuffle-size" className={fieldLabel}>Size of the groups to take out (Faiz pax)</span>
            <div role="group" aria-labelledby="reshuffle-size" className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-2 text-sm text-stone-700">From
                <input type="number" min={0} max={5000} inputMode="numeric" className={`${field} !w-24 tabular-nums`} placeholder="Any"
                  aria-label="Smallest group, Faiz pax" value={draft.hotelPaxMin || ''} onChange={e => setPax('hotelPaxMin', e.target.value)} /></label>
              <label className="flex items-center gap-2 text-sm text-stone-700">to
                <input type="number" min={0} max={5000} inputMode="numeric" className={`${field} !w-24 tabular-nums`} placeholder="Any"
                  aria-label="Largest group, Faiz pax" value={draft.hotelPaxMax || ''} onChange={e => setPax('hotelPaxMax', e.target.value)} /></label>
              <span className="text-sm text-stone-700">pax</span>
            </div>
            <p className="mt-1.5 text-[13px] text-stone-600">Only groups of this size can go to a hotel. Leave both blank for any size; the same number in both picks groups of exactly that size.</p>
            {snapshot?.collectedAt && sizeMatch && (settings.hotelPaxMin > 0 || settings.hotelPaxMax > 0) && (
              <p className={`mt-1.5 text-[13px] tabular-nums ${sizeMatch.sized ? 'text-stone-600' : 'text-amber-800'}`}>
                {sizeMatch.sized
                  ? <>{sizeMatch.sized} of {sizeMatch.offices} group{sizeMatch.offices === 1 ? '' : 's'} from these offices arriving in these dates {sizeMatch.sized === 1 ? 'has' : 'have'} {sizeText(settings)} ({sizeMatch.pax} Faiz pax in all).</>
                  : <>None of the {sizeMatch.offices} group{sizeMatch.offices === 1 ? '' : 's'} from these offices arriving in these dates has {sizeText(settings)}.</>}</p>
            )}
          </div>
          <div className="sm:col-span-2 lg:col-span-4 grid gap-3 lg:grid-cols-2">
            <label className="flex items-start gap-2.5 text-sm text-stone-800 cursor-pointer">
              <input type="checkbox" className="mt-0.5 w-4 h-4 accent-brand-700" checked={draft.allowBothHotel} onChange={e => set('allowBothHotel', e.target.checked)} />
              <span>A group may stay in a hotel for both trips<span className="block text-[13px] text-stone-600">Off: a group goes to a hotel for one city at most.</span></span>
            </label>
            <label className="flex items-start gap-2.5 text-sm text-stone-800 cursor-pointer">
              <input type="checkbox" className="mt-0.5 w-4 h-4 accent-brand-700" checked={draft.keepApproved} onChange={e => set('keepApproved', e.target.checked)} />
              <span>A group may keep the dates approved now<span className="block text-[13px] text-stone-600">Off: every group follows the approval rules (chat request, else the balanced split).</span></span>
            </label>
          </div>
        </fieldset>
        <footer className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-5 py-3.5 border-t border-stone-200 bg-stone-50">
          <p className="text-[13px] text-stone-600 max-w-[60ch]">
            {needsRead ? 'Generating reads the approved Tour IDs for these dates from NKERP first (about half a minute).'
              : `Uses the NKERP read from ${ago(snapshot?.collectedAt ?? null)}. Refresh from NKERP for the latest approvals.`}</p>
          <button type="button" className={btn.primary} onClick={generate} disabled={working || busy === 'loading'}>
            {working ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
            {busy === 'reading' ? 'Reading NKERP…' : busy === 'planning' ? 'Working out the plan…' : 'Generate report'}</button>
        </footer>
      </section>

      {busy === 'loading' && <div className={`${card} p-8 flex items-center justify-center gap-2 text-sm text-stone-600`}><Loader2 className="w-4 h-4 animate-spin" />Loading…</div>}

      {!r && busy !== 'loading' && !working && (
        <div className={`${card} p-8 text-center`}>
          <Shuffle className="w-6 h-6 mx-auto text-stone-400" />
          <p className="mt-2 text-sm text-stone-700">Choose the arrival dates and limits, then generate the report.</p>
        </div>
      )}

      {r && (
        <section className={`${card} overflow-hidden ${working ? 'opacity-60' : ''}`} aria-labelledby="reshuffle-report">
          <header className="px-4 sm:px-5 py-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="reshuffle-report" className="text-lg font-semibold text-stone-950 tabular-nums">Reshuffle: approved tours arriving {span}</h2>
              <span className={chip('neutral')}>Najaf {r.settings.limits.NAJAF} · Karbala {r.settings.limits.KARBALA}</span>
              {(r.settings.hotelPaxMin > 0 || r.settings.hotelPaxMax > 0) && <span className={chip('neutral')}>Hotel groups: {sizeText(r.settings)}</span>}
              {stale && <span className={chip('wait')}>Settings changed: generate again</span>}
            </div>
            <p className="mt-2 text-[15px] text-stone-800 max-w-[80ch]">{summaryLine(r)}</p>
            {r.planned.length > 0 && (
              <p className="mt-1 text-sm text-stone-600 tabular-nums">Today the approved tours go up to Najaf {r.peaks.now.NAJAF} and Karbala {r.peaks.now.KARBALA}.{' '}
                {r.overAfter ? <span className="text-rose-700 font-medium">{r.overAfter} city-day{r.overAfter === 1 ? '' : 's'} still over the limit.</span>
                  : `After this reshuffle the busiest days are Najaf ${r.peaks.after.NAJAF} and Karbala ${r.peaks.after.KARBALA}: every day fits.`}</p>
            )}
          </header>

          {(r.notes.length > 0 || (snapshot?.errors.length ?? 0) > 0) && (
            <div className={`${panel} mx-4 sm:mx-5 mb-4 px-4 py-3 text-[13px] text-stone-700 space-y-1`}>
              {[...r.notes, ...(snapshot?.errors ?? [])].map(n => <p key={n} className="flex gap-2"><Info className="w-4 h-4 shrink-0 text-amber-700 mt-px" />{n}</p>)}
            </div>
          )}

          {r.planned.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-px bg-stone-200 border-t border-stone-200">
              {tiles.map(t => (
                <div key={t.label} className="bg-white px-4 py-3.5">
                  <span className={`block type-display text-[24px] leading-none tabular-nums ${t.tone}`}>{t.value}</span>
                  <span className="block mt-2 text-[13px] font-medium text-stone-900">{t.label}</span>
                  <span className="block text-xs text-stone-500 tabular-nums">{t.hint}</span>
                </div>
              ))}
            </div>
          )}

          {r.planned.length > 0 && <>
            <Section title={`1. Groups that go to hotel${r.hotelMoves.length ? ` (${r.hotelMoves.length})` : ''}`}
              hint={r.hotelMoves.length ? 'Talk to these Tour Operators first.' : 'Every group fits in Faiz.'}>
              {r.hotelMoves.length > 0 && <GroupTable rows={r.hotelMoves} mode="hotel" />}
            </Section>
            <Section title={`2. Groups that ${r.swaps.every(p => changeKind(p) === 'order') ? 'swap city order' : 'change city order or dates'}${r.swaps.length ? ` (${r.swaps.length})` : ''}`}
              hint={r.swaps.length ? 'They stay in Faiz; only their order or dates change.' : 'No group changes its approved dates.'}>
              {r.swaps.length > 0 && <GroupTable rows={r.swaps} mode="swap" />}
            </Section>
            <div className="border-t border-stone-200">
              <button type="button" onClick={() => setShowAll(v => !v)} aria-expanded={showAll}
                className="w-full flex items-center justify-between gap-3 px-4 sm:px-5 py-4 text-left hover:bg-stone-50 cursor-pointer">
                <span className="text-[15px] font-semibold text-stone-950 tabular-nums">3. Everyone else ({r.unchanged.length} group{r.unchanged.length === 1 ? '' : 's'}): no change</span>
                <span className="inline-flex items-center gap-1 text-[13px] font-medium text-stone-600">{showAll ? 'Hide' : 'Show'} all {r.planned.length} groups
                  {showAll ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}</span>
              </button>
              {showAll && <GroupTable rows={[...r.hotelMoves, ...r.swaps, ...r.unchanged]} mode="all" />}
            </div>
          </>}

          {r.planned.length > 0 && (
            <Section title="Faiz pax per day: now vs after" hint="Red: over the limit. Green: within 5 pax of it.">
              <DailyTable report={r} />
            </Section>
          )}
          {r.hotelOnly.length > 0 && (
            <p className="border-t border-stone-200 px-4 sm:px-5 py-3 text-[13px] text-stone-600 tabular-nums">
              {r.hotelOnly.length} approved hotel-only Tour ID{r.hotelOnly.length === 1 ? '' : 's'} in this window use no Faiz places and stay as approved.</p>
          )}
        </section>
      )}
    </div>
  );
};

