import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, ArrowRight, Download, BadgeCheck, Ban, CalendarCheck, CheckCircle2, ChevronDown, ChevronRight, ClipboardList, Clock, Flag, FlaskConical, FolderOpen,
  History, Hotel, Info, Copy, Loader2, MessageSquare, Navigation, NavigationOff, RefreshCw, Repeat2, RotateCcw, Save, Send, Trash2,
  Users, X,
} from 'lucide-react';
import {
  btn, btnSm, card, chip, type ChipTone, field, fieldLabel, fieldSm, modalCard, modalClose, modalFooter, modalHeader, modalScrim, modalTitle,
  PageHeader,
} from './ui';
import {
  type Applicant, type ApprovalPlan, type ApprovalRecord, type ApprovalSettings, type ApprovalTour, approvalWarnings, CHANGE_CATEGORIES, chatTemplates, CITY_NAME, type City, cityNights,
  fmtDay, fmtSegments, followUpMessage, fromSubvenueDates, inProposal, lastReapprovalRequest, needsFollowUp, nightsOf, officeFollowUps, localDay, localTime, cityReport, overlayRecords, type PaxSplit, planApprovals, reapprovalStatus,
  type Revision, type Segment, type SegmentSource, segmentProblems, splitInOrder, type SubvenueDates, suggestion, toSubvenueDates, type TourPlan, tripEnd,
  type TourEvent, tripStart,
} from '../services/approvalPlanner';
import {
  type Arrangement, type ArrangementKey, evaluateWhatIf, isOver, itemOf, liveItems, requestChanged, sameItems, sameStays, whatIfChanges, whatIfDays,
  type WhatIfItem, type WhatIfPlan,
} from '../services/approvalWhatIf';
import { PlanStopped, reshufflePlanner } from '../services/reshufflePlan';
import {
  type ApprovalState, approveInNkerp, loadApplicants, loadApprovals, openApprovedTour, reapproveApprovedTour, refreshApprovals, reloadTourChat,
  saveApprovalAccommodation, saveApprovalEdit, saveApprovalRemarks, saveApprovalReview, saveApprovalSettings, saveWhatIfPlan, searchApprovedTours,
  sendChatToNkerp, sendTourForReapproval,
} from '../services/approvalsApi';
import { APPROVAL_STATUSES, approvalStatus, isFiltered, type ListFilters, type ListRow, listTours, NO_FILTERS } from '../services/approvalList';
import { DeallocationConfirmation, FilterBar, PassengersButton, PassengersDialog, SendBackDialog } from './ApprovalListTools';
import { ApprovalExportDialog } from './ApprovalExportDialog';
import { awaitingApproval } from '../services/approvalExport';

type Section = 'proposal' | 'reapproval' | 'awaiting' | 'pending' | 'whatif' | 'approved' | 'capacity' | 'najaf' | 'karbala' | 'remaining' | 'all';

const SECTIONS: { id: Section; label: string }[] = [
  { id: 'proposal', label: 'Ready to approve' },
  { id: 'reapproval', label: 'Re-approvals' },
  { id: 'awaiting', label: 'Awaiting' },
  { id: 'pending', label: 'Pending submission' },
  { id: 'whatif', label: 'What-If plan' },
  { id: 'approved', label: 'Approved Tour IDs' },
  { id: 'capacity', label: 'Capacity' },
  { id: 'najaf', label: 'Najaf report' },
  { id: 'karbala', label: 'Karbala report' },
  { id: 'remaining', label: 'Remaining tours' },
  { id: 'all', label: 'All Tour IDs' },
];

const SOURCE_LABEL: Record<SegmentSource, string> = {
  edited: 'Approver\'s dates', 'chat-dates': 'Exact chat dates', 'chat-order': 'Chat sequence, days split (odd day to Karbala)',
  balanced: 'Balanced split (odd day to Karbala)', previous: 'Previously approved stays', none: 'No dates yet',
};
const REC_STYLE: Record<TourPlan['recommendation'], { label: string; tone: ChipTone }> = {
  approve: { label: 'Approve', tone: 'ok' },
  'confirm-dates': { label: 'Confirm dates', tone: 'wait' },
  'review-changes': { label: 'Review changes', tone: 'wait' },
  'hold-capacity': { label: 'Hold: capacity', tone: 'bad' },
  wait: { label: 'Wait for TO', tone: 'neutral' },
  'follow-up': { label: 'Follow up now', tone: 'bad' },
  'needs-chat': { label: 'Needs chat dates', tone: 'wait' },
  'needs-itinerary': { label: 'Blocked: itinerary', tone: 'bad' },
  resolve: { label: 'Resolve', tone: 'bad' },
  done: { label: 'Sent to NKERP', tone: 'neutral' },
};
const RecChip: React.FC<{ plan: TourPlan }> = ({ plan: p }) => (
  <span className={chip(REC_STYLE[p.recommendation].tone)} title={p.problems[0]}>
    {p.recommendation === 'done' && <CheckCircle2 className="w-3 h-3" />}{REC_STYLE[p.recommendation].label}
  </span>
);
const planRow = (p: TourPlan): ListRow => ({ tour: p.tour, status: approvalStatus(p), next: REC_STYLE[p.recommendation].label });
const approvedRow = (t: ApprovalTour): ListRow => ({ tour: t, status: lastReapprovalRequest(t.events) ? 'Re-approved' : 'Approved' });
const REAPPROVAL_TONE: Record<ReturnType<typeof reapprovalStatus>, ChipTone> = { Approved: 'ok', Reviewed: 'info', Pending: 'wait' };
const KIND_LABEL: Record<TourPlan['kind'], string> = { faiz: 'Faiz', hotel: 'Hotel', mixed: 'Faiz + hotel', preferred: 'Preferred' };

/** A day is "near the limit" when less than a tenth of the city's limit is still free. */
const nearLimit = (free: number, limit: number) => free >= 0 && free < limit * 0.1;
const freeTone = (free: number | undefined, limit: number | undefined) =>
  free === undefined || limit === undefined ? '' : free < 0 ? 'text-rose-700 font-semibold bg-rose-50' : nearLimit(free, limit) ? 'text-amber-800 font-semibold bg-amber-50' : 'text-stone-900';

const tourLabel = (ref: string) => ref.replace(/^NKERP\/TOUR\//, '');
const th = 'text-left font-semibold px-3 py-2.5 whitespace-nowrap';
const thR = 'text-right font-semibold px-3 py-2.5 whitespace-nowrap';
const thead = 'bg-stone-50 text-xs font-semibold text-stone-600';
const subhead = 'text-[13px] font-semibold text-stone-700';

const Card: React.FC<{ title: React.ReactNode; right?: React.ReactNode; children: React.ReactNode; className?: string }> = ({ title, right, children, className = '' }) => (
  <section className={`${card} overflow-hidden ${className}`}>
    <header className="flex flex-col gap-3 px-4 sm:px-5 py-3.5 border-b border-stone-200 md:flex-row md:flex-wrap md:items-center md:justify-between">
      <h2 className="text-base font-semibold leading-snug text-stone-950 tabular-nums">{title}</h2>
      {right && <div className="flex flex-wrap items-center gap-2 md:justify-end">{right}</div>}
    </header>
    {children}
  </section>
);
const CardNote: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="px-4 sm:px-5 py-3 text-[13px] leading-relaxed text-stone-600 border-b border-stone-200"><span className="block max-w-[110ch]">{children}</span></p>
);
const when = (v: string) => (v ? `${fmtDay(localDay(v), true)}, ${localTime(v)}` : '—');
const ago = (iso: string | null) => {
  if (!iso) return 'never';
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};

/** The table turns into a stacked list on phones, where a wide table would hide the status and the detail. */
const useNarrow = () => {
  const query = '(max-width: 767px)';
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return narrow;
};

/** The city-stay sequence, e.g. Najaf 20 Nov–23 Nov → Karbala 23 Nov–27 Nov. */
const Stays: React.FC<{ segments: Segment[] }> = ({ segments }) => (segments.length ? (
  <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums">
    {segments.map((s, i) => (
      <React.Fragment key={i}>
        {i > 0 && <ArrowRight className="w-3.5 h-3.5 shrink-0 text-stone-400" aria-label="then" />}
        <span className="whitespace-nowrap"><span className="font-medium text-stone-900">{CITY_NAME[s.city]}</span> <span className="text-stone-600">{fmtDay(s.start)}–{fmtDay(s.end)}</span></span>
      </React.Fragment>
    ))}
  </span>
) : <span className="text-stone-400">—</span>);

/** NKERP's fly mark: red once the Tour Operator has saved the transport itinerary. */
const FlyMark: React.FC<{ saved: boolean | null | undefined }> = ({ saved }) => (saved
  ? <span title="Itinerary saved (fly mark red)"><Navigation className="w-4 h-4 text-rose-600 fill-rose-600" aria-label="Itinerary saved (fly mark red)" /></span>
  : <span title={saved === false ? 'Itinerary not saved (fly mark not red): approval blocked' : 'Itinerary status not read yet: refresh from NKERP'}>
    <NavigationOff className="w-4 h-4 text-stone-500" aria-label="Itinerary not saved: approval blocked" /></span>);

/** Small marks beside a Tour ID: fly mark, urgent follow-up, came for re-approval, dustbin sign, unread chat. */
const TourMarks: React.FC<{ plan: TourPlan }> = ({ plan: { tour: t, urgent } }) => (
  <span className="ml-2 inline-flex items-center gap-1.5 align-middle">
    <FlyMark saved={t.itinerarySaved} />
    {urgent && <span title="Urgent follow-up: details pending inside the cut-off"><Flag className="w-4 h-4 text-rose-700 fill-rose-100" aria-label="Urgent follow-up" /></span>}
    {(t.reapproval || t.dustbin || t.unread) && <>
      {t.reapproval && <span title="Came for re-approval"><Repeat2 className="w-4 h-4 text-amber-700" aria-label="Re-approval" /></span>}
      {t.dustbin && <span title="Dustbin sign: submission incomplete"><Trash2 className="w-4 h-4 text-amber-700" aria-label="Dustbin sign: submission incomplete" /></span>}
      {t.unread && <span title="Unread chat in NKERP"><MessageSquare className="w-4 h-4 text-blue-700" aria-label="Unread chat in NKERP" /></span>}
    </>}
  </span>
);

// ------------------------------------------------------------------------------------------------ confirm

function checkReopen(record: ApprovalRecord) {
  if (record.reopen?.deallocation && record.reopen.state === 'sent') return;
  const message = record.reopen?.message || 'NKERP did not confirm deallocation.';
  throw new Error(`Re-approval stopped. ${message} Check the rooms and Ziyarat schedules in NKERP, then choose “Refresh from NKERP”.`);
}

interface ConfirmState { title: string; body: React.ReactNode; action: string; onConfirm: () => void; deallocation?: boolean }
const ConfirmDialog: React.FC<{ state: ConfirmState; onClose: () => void }> = ({ state, onClose }) => {
  const [confirmed, setConfirmed] = useState(false);
  return (
    <div className={`${modalScrim} !z-[80]`} role="dialog" aria-modal="true" aria-label={state.title}>
      <div className={`${modalCard} max-w-lg`}>
        <div className={modalHeader}>
          <h3 className={modalTitle}>{state.title}</h3>
          <button type="button" onClick={onClose} className={`${modalClose} max-md:w-10 max-md:h-10`} aria-label="Close"><X className="w-5 h-5" /></button>
        </div>
        <div className="px-5 sm:px-6 py-5 text-sm leading-relaxed text-stone-700 space-y-3 overflow-y-auto">
          {state.body}
          {state.deallocation && <DeallocationConfirmation checked={confirmed} onChange={setConfirmed} />}
        </div>
        <div className={modalFooter}>
          <button type="button" className={btn.secondary} onClick={onClose}>Cancel</button>
          <button type="button" className={btn.primary} disabled={state.deallocation && !confirmed} onClick={() => { onClose(); state.onConfirm(); }}>{state.action}</button>
        </div>
      </div>
    </div>
  );
};

// ------------------------------------------------------------------------------------------------ WhatsApp

async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch {
    const area = document.createElement('textarea');
    area.value = text; document.body.appendChild(area); area.select();
    const ok = document.execCommand('copy'); area.remove(); return ok;
  }
}
const WhatsAppBox: React.FC<{ title: string; message: string; note?: React.ReactNode }> = ({ title, message, note }) => {
  const [copied, setCopied] = useState(false);
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 mb-2">
        <h3 className="text-sm font-semibold text-stone-950">{title}</h3>
        <div className="flex gap-2">
          <button type="button" className={`${btnSm.secondary} max-md:h-10 max-md:px-3.5`} onClick={async () => { setCopied(await copyText(message)); window.setTimeout(() => setCopied(false), 2500); }}>
            {copied ? <CheckCircle2 className="w-4 h-4 text-emerald-700" /> : <Copy className="w-4 h-4" />}{copied ? 'Copied' : 'Copy'}</button>
          <a className={`${btnSm.ghost} max-md:h-10`} href={`https://wa.me/?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer">Open WhatsApp</a>
        </div>
      </div>
      <pre className="whitespace-pre-wrap break-words font-sans text-[13px] leading-relaxed text-stone-800 bg-white rounded-lg ring-1 ring-inset ring-stone-200 px-3.5 py-3 max-h-64 overflow-y-auto">{message}</pre>
      {note && <p className="mt-1.5 text-xs text-stone-500">{note}</p>}
    </div>
  );
};

const FollowUpsDialog: React.FC<{ plans: TourPlan[]; onClose: () => void }> = ({ plans, onClose }) => {
  const groups = officeFollowUps(plans);
  return (
    <div className={`${modalScrim} !z-[80]`} role="dialog" aria-modal="true" aria-label="WhatsApp follow-ups">
      <div className={`${modalCard} max-w-2xl`}>
        <div className={modalHeader}>
          <div className="min-w-0">
            <h3 className={modalTitle}>WhatsApp follow-ups · {groups.length} office{groups.length === 1 ? '' : 's'}</h3>
            <p className="mt-1.5 text-[13px] leading-relaxed text-stone-600">One message per office for every Tour ID inside the cut-off that still shows the dustbin sign or has no city dates in chat. Copy it into the office's WhatsApp chat. Nothing is sent from the app.</p>
          </div>
          <button type="button" onClick={onClose} className={`${modalClose} max-md:w-10 max-md:h-10`} aria-label="Close"><X className="w-5 h-5" /></button>
        </div>
        <div className="px-5 sm:px-6 py-5 space-y-6 overflow-y-auto bg-stone-50 rounded-b-2xl">
          {groups.length ? groups.map(g => <WhatsAppBox key={g.office} title={`${g.office} · ${g.tours.length} Tour ID${g.tours.length === 1 ? '' : 's'}`} message={g.message} />)
            : <p className="text-sm text-stone-600">Nobody needs chasing right now. A message appears here for each office with a Tour ID inside the cut-off that is still incomplete.</p>}
        </div>
      </div>
    </div>
  );
};

// ------------------------------------------------------------------------------------------------ NKERP chat

const SEND_STATE: Record<string, { label: string; tone: string }> = {
  sent: { label: 'Sent to NKERP', tone: 'text-emerald-800' }, sending: { label: 'Sending…', tone: 'text-stone-600' },
  refused: { label: 'Refused by NKERP', tone: 'text-rose-700' }, uncertain: { label: 'No answer from NKERP: check before resending', tone: 'text-amber-800' },
};

/** The Tour ID's NKERP chat box: its history, and a composer that sends to the real chat box in NKERP. */
const ChatPanel: React.FC<{
  plan: TourPlan;
  text: string;
  onText: (text: string) => void;
  onSend: (text: string) => Promise<boolean>;
  onReload: () => Promise<void>;
  busy: boolean;
  composerRef: React.RefObject<HTMLTextAreaElement | null>;
}> = ({ plan: p, text, onText, onSend, onReload, busy, composerRef }) => {
  const t = p.tour;
  const [sending, setSending] = useState(false);
  const [reloading, setReloading] = useState(false);
  const evidence = new Set(p.chat.evidence);
  const listRef = useRef<HTMLOListElement | null>(null);
  const sentHere = p.record?.chats ?? [];
  const norm = (x: string) => x.replace(/\s+/g, ' ').trim();
  // Messages the planner sent that NKERP's list does not show yet (or whose answer was lost).
  const pending = sentHere.filter(c => c.state !== 'refused' && !t.messages.some(m => norm(m.text) === norm(c.text)));
  useEffect(() => { const el = listRef.current; if (el) el.scrollTop = el.scrollHeight; }, [t.messages.length, pending.length]);
  const templates = chatTemplates(p);
  const last = sentHere[sentHere.length - 1];
  const send = async () => {
    setSending(true);
    try { if (await onSend(text)) onText(''); }
    finally { setSending(false); }
  };
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <h3 className={`${subhead} flex flex-wrap items-center gap-2`}>
          <MessageSquare className="w-4 h-4 text-stone-500" />NKERP chat box {t.unread && <span className={chip('info')}>Unread in NKERP</span>}
        </h3>
        <button type="button" className={`${btnSm.ghost} max-md:h-10`} disabled={reloading || busy} onClick={async () => { setReloading(true); try { await onReload(); } finally { setReloading(false); } }}>
          {reloading ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}Reload chat</button>
      </div>
      {t.messages.length || pending.length ? (
        <ol ref={listRef} className="max-h-72 overflow-y-auto rounded-lg bg-white ring-1 ring-inset ring-stone-200 divide-y divide-stone-200" aria-label={`Chat history for ${t.ref}`}>
          {[...t.messages].sort((a, b) => a.at.localeCompare(b.at)).map((m, i) => {
            const hit = m.text.split(/\r?\n/).some(l => evidence.has(l.trim())) || evidence.has(m.text.trim());
            return (
              <li key={i} className={`px-3.5 py-2.5 ${hit ? 'bg-emerald-50' : m.fromOperator ? '' : 'bg-stone-50'}`}>
                <span className="block text-xs text-stone-500 tabular-nums">{when(m.at)} · <span className={m.fromOperator ? 'font-medium text-stone-700' : ''}>{m.sender || (m.fromOperator ? 'Tour Operator' : 'NKERP')}</span>{m.fromOperator ? '' : ' · Faiz'}</span>
                <p className="mt-0.5 text-[13px] leading-relaxed text-stone-900 whitespace-pre-wrap break-words">{m.text}</p>
              </li>
            );
          })}
          {pending.map((c, i) => (
            <li key={'s' + i} className="px-3.5 py-2.5 bg-stone-50">
              <span className="block text-xs text-stone-500 tabular-nums">{ago(c.at)} · from this planner · <span className={SEND_STATE[c.state]?.tone}>{c.state === 'sent' ? 'sent, not in NKERP\'s list yet' : SEND_STATE[c.state]?.label}</span></span>
              <p className="mt-0.5 text-[13px] leading-relaxed text-stone-900 whitespace-pre-wrap break-words">{c.text}</p>
            </li>
          ))}
        </ol>
      ) : <p className="text-[13px] text-stone-600">No messages yet.</p>}

      <div className="mt-3 rounded-lg bg-white ring-1 ring-inset ring-stone-200 p-3">
        <label className="block">
          <span className={fieldLabel}>Message to {t.toName || 'the Tour Operator'} ({t.office || 'office'})</span>
          <textarea ref={composerRef} value={text} onChange={e => onText(e.target.value)} rows={4} maxLength={2000}
            placeholder="Type a message for this Tour ID's chat box"
            className={`${field} !h-auto py-2 leading-relaxed resize-y`} />
        </label>
        {templates.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-stone-600">Follow-up:</span>
            {templates.map(x => <button key={x.label} type="button" className={`${btnSm.secondary} max-md:h-10`} onClick={() => { onText(x.text); composerRef.current?.focus(); }}>{x.label}</button>)}
          </div>
        )}
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-stone-500 max-w-[46ch]">Sends to this Tour ID's chat box in NKERP; the Tour Operator sees it there.{last ? <> Last sent {ago(last.at)}: <span className={SEND_STATE[last.state]?.tone}>{SEND_STATE[last.state]?.label}</span>{last.message ? ` (${last.message})` : ''}.</> : ''}</p>
          <button type="button" className={btn.primary} disabled={!text.trim() || sending || busy} onClick={send}>
            {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}{sending ? 'Sending…' : 'Send to NKERP chat'}</button>
        </div>
      </div>
    </div>
  );
};

// ------------------------------------------------------------------------------------------------ tour detail

const ImpactTable: React.FC<{ plan: TourPlan }> = ({ plan }) => {
  if (!plan.impact.length) return <p className="text-[13px] text-stone-600">No Faiz pax: this tour does not use Faiz capacity.</p>;
  const days = [...new Set(plan.impact.map(i => i.date))];
  const cell = (city: City, date: string) => plan.impact.find(i => i.city === city && i.date === date);
  return (
    <div className="overflow-x-auto">
      <table className="text-[13px] min-w-full tabular-nums">
        <thead className="text-xs text-stone-600">
          <tr>
            <th rowSpan={2} className="text-left font-semibold pb-1.5 pr-3 align-bottom">Date</th>
            {(['KARBALA', 'NAJAF'] as City[]).map(c => <th key={c} colSpan={2} className="text-right font-semibold pt-0.5 pl-4">{CITY_NAME[c]}</th>)}
          </tr>
          <tr>
            {(['KARBALA', 'NAJAF'] as City[]).flatMap(c => [
              <th key={c + 'n'} className="text-right font-medium pb-1.5 pl-4">Now</th>,
              <th key={c + 'e'} className="text-right font-medium pb-1.5 pl-3 whitespace-nowrap">Expected before → after / limit</th>,
            ])}
          </tr>
        </thead>
        <tbody>
          {days.map(d => (
            <tr key={d} className="border-t border-stone-200">
              <td className="py-1.5 pr-3 text-stone-800 whitespace-nowrap">{fmtDay(d)}</td>
              {(['KARBALA', 'NAJAF'] as City[]).flatMap(c => {
                const i = cell(c, d);
                if (!i) return [<td key={c + 'n'} className="py-1.5 pl-4 text-right text-stone-400">—</td>, <td key={c + 'e'} className="py-1.5 pl-3 text-right text-stone-400">—</td>];
                const over = i.after > i.limit;
                return [
                  <td key={c + 'n'} className="py-1.5 pl-4 text-right text-stone-600" title="Approved in NKERP now">{i.present}</td>,
                  <td key={c + 'e'} className="py-1.5 pl-3 text-right whitespace-nowrap text-stone-600">
                    {i.before} → <span className={over ? 'font-semibold text-rose-700' : 'font-semibold text-emerald-800'}>{i.after}</span> <span className="text-stone-500">/ {i.limit}</span>
                  </td>,
                ];
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

/** The approver's choice of applicants for Faiz accommodation, as NKERP's approval form asks for it. */
export interface ApplicantPick { loading: boolean; error?: string; list?: Applicant[]; mustMatch?: boolean; chosen: number[]; forFaiz: number }

const REVISION_KIND: Record<Revision['kind'], string> = {
  dates: 'City dates', accommodation: 'Accommodation', approval: 'Approval', 'approved-edit': 'Change to an approved Tour ID', 'sent-back': 'Sent for re-approval',
};
/** The reason a Tour ID came (back) for re-approval; NKERP's own filler text is not a reason. */
const reapprovalReason = (t: ApprovalTour) => {
  const e = lastReapprovalRequest(t.events);
  return e && e.remarks && e.remarks !== 'Tour has been updated' ? e : undefined;
};
const ReapprovalReason: React.FC<{ tour: ApprovalTour; className?: string }> = ({ tour, className = '' }) => {
  const e = reapprovalReason(tour);
  return e ? <span className={`block break-words ${className}`}><span className="text-stone-500">Reason: </span>{e.remarks}{e.by && <span className="text-stone-500"> ({e.by}, {fmtDay(localDay(e.at))})</span>}</span> : null;
};
const paxText = (x: { paxFaiz: number; paxHotel: number }) => `${x.paxFaiz} Faiz / ${x.paxHotel} hotel`;

/** Every change made from the planner, latest first (original and revised details, who, when, status), and NKERP's Tour History. */
const ChangeHistory: React.FC<{ record?: ApprovalRecord; events: TourEvent[] }> = ({ record, events }) => {
  const revisions = [...(record?.revisions ?? [])].reverse();
  const log = [...(record?.history ?? [])].reverse();
  if (!revisions.length && !log.length && !events.length) return null;
  return (
    <div>
      <h3 className={`${subhead} mb-2 flex items-center gap-2`}><History className="w-4 h-4 text-stone-500" />Change and approval history</h3>
      {revisions.length > 0 ? (
        <ol className="rounded-lg bg-white ring-1 ring-inset ring-stone-200 divide-y divide-stone-200 max-h-80 overflow-y-auto text-[13px] leading-relaxed">
          {revisions.map((r, i) => (
            <li key={i} className="px-3.5 py-2.5">
              <span className="block text-xs text-stone-500 tabular-nums">{when(r.at)} · {r.by || 'name not given'} · <span className="font-medium text-stone-700">{REVISION_KIND[r.kind]}</span></span>
              <span className="block text-stone-700"><span className="text-stone-500">{r.kind === 'sent-back' ? 'Approved' : 'Original'}: </span>{fmtSegments(r.original.segments)} · {paxText(r.original)}</span>
              {r.kind !== 'sent-back' && <span className="block text-stone-950"><span className="text-stone-500">Revised: </span>{fmtSegments(r.revised.segments)} · {paxText(r.revised)}</span>}
              <span className="block text-stone-700"><span className="text-stone-500">Status: </span>{r.previousStatus} <ArrowRight className="inline w-3 h-3 -mt-0.5 text-stone-500" /> <span className="font-medium text-stone-900">{r.latestStatus}</span></span>
              {r.note && <span className="block text-stone-600">{r.note}</span>}
            </li>
          ))}
        </ol>
      ) : <p className="text-[13px] text-stone-600">No change from the planner yet.</p>}
      {log.length > 0 && (
        <details className="mt-2 text-[13px]">
          <summary className="cursor-pointer text-stone-600 hover:text-stone-950">Full log ({log.length})</summary>
          <ul className="mt-1.5 space-y-0.5 text-stone-600 max-h-48 overflow-y-auto">
            {log.map((h, i) => <li key={i} className="tabular-nums"><span className="text-stone-500">{when(h.at)}</span> · {h.kind.replace(/-/g, ' ')}{h.by ? ` · ${h.by}` : ''}{h.note ? `: ${h.note}` : ''}</li>)}
          </ul>
        </details>
      )}
      {events.length > 0 && (
        <details className="mt-2 text-[13px]">
          <summary className="cursor-pointer text-stone-600 hover:text-stone-950">NKERP tour history ({events.length})</summary>
          <ul className="mt-1.5 space-y-1 text-stone-600 max-h-64 overflow-y-auto">
            {[...events].reverse().map((e, i) => <li key={i} className="tabular-nums break-words"><span className="text-stone-500">{when(e.at)}</span> · <span className="text-stone-900">{e.event || 'Updated'}</span>{e.by ? ` · ${e.by}` : ''}{e.remarks && e.remarks !== e.event ? `: ${e.remarks}` : ''}</li>)}
          </ul>
        </details>
      )}
    </div>
  );
};

/** Faiz ↔ hotel: how many of the tour's pax get Faiz accommodation. NKERP is updated with the approval. */
const AccommodationEditor: React.FC<{
  plan: TourPlan;
  draft?: PaxSplit;
  onDraft: (v: PaxSplit | undefined) => void;
  onSave: (v: PaxSplit | null) => Promise<void>;
  pick?: ApplicantPick;
  onLoadApplicants: () => void;
  onPick: (ids: number[]) => void;
  busy: boolean;
}> = ({ plan: p, draft, onDraft, onSave, pick, onLoadApplicants, onPick, busy }) => {
  const t = p.tour;
  const nk = p.nkerpPax ?? { faiz: t.paxFaiz, hotel: t.paxHotel };
  const cur = draft ?? { faiz: t.paxFaiz, hotel: t.paxHotel };
  const locked = p.recommendation === 'done' || t.option === 1;
  const set = (faiz: number) => { const f = Math.max(0, Math.min(t.paxTotal, Math.round(faiz) || 0)); onDraft({ faiz: f, hotel: t.paxTotal - f }); };
  const acc = p.record?.accommodation;
  const chosen = new Set(pick?.chosen ?? []);
  const countedChosen = (pick?.list ?? []).filter(a => a.counted && chosen.has(a.id)).length;
  return (
    <div>
      <h3 className={`${subhead} mb-2 flex items-center gap-2`}><Hotel className="w-4 h-4 text-stone-500" />Accommodation requirement</h3>
      <div className="rounded-lg bg-white ring-1 ring-inset ring-stone-200 p-3 space-y-3">
        <p className="text-[13px] text-stone-600 tabular-nums">NKERP: <span className="font-semibold text-stone-900">{paxText({ paxFaiz: nk.faiz, paxHotel: nk.hotel })}</span> of {t.paxTotal} pax · {t.optionLabel || '—'}
          {p.nkerpPax && acc && <> · <span className="text-amber-800">changed to {paxText(acc)} by {acc.by || 'the approver'} {ago(acc.at)}</span></>}</p>
        {t.option === 1 ? <p className="text-[13px] text-amber-800">Accommodation option is "Preferred": confirm Required or Not Required in NKERP first.</p> : (
          <div className="flex flex-wrap items-end gap-x-3 gap-y-2.5">
            <label className="block"><span className={fieldLabel}>Faiz pax</span>
              <input type="number" min={0} max={t.paxTotal} value={cur.faiz} disabled={locked || busy} onChange={e => set(Number(e.target.value))} className={`${fieldSm} max-md:h-10 w-20 tabular-nums`} /></label>
            <label className="block"><span className={fieldLabel}>Hotel pax</span>
              <input type="number" min={0} max={t.paxTotal} value={cur.hotel} disabled={locked || busy} onChange={e => set(t.paxTotal - Number(e.target.value))} className={`${fieldSm} max-md:h-10 w-20 tabular-nums`} /></label>
            <div className="flex flex-wrap gap-1.5">
              <button type="button" className={`${btnSm.secondary} max-md:h-10`} disabled={locked || busy || cur.faiz === 0} onClick={() => set(0)}>All {t.paxTotal} to hotel</button>
              <button type="button" className={`${btnSm.secondary} max-md:h-10`} disabled={locked || busy || cur.faiz === t.paxTotal} onClick={() => set(t.paxTotal)}>All {t.paxTotal} to Faiz</button>
            </div>
          </div>
        )}
        {(draft || p.nkerpPax) && !locked && (
          <div className="flex flex-wrap gap-2">
            {draft && <button type="button" className={btn.secondary} disabled={busy} onClick={() => onSave(draft)}><Save className="w-4 h-4 text-brand-700" />Save accommodation</button>}
            <button type="button" className={btn.secondary} disabled={busy} onClick={() => { onDraft(undefined); if (p.nkerpPax) void onSave(null); }}><RotateCcw className="w-4 h-4" />Back to NKERP's {nk.faiz} / {nk.hotel}</button>
          </div>
        )}
        {draft && <p className="text-xs text-amber-800">Not saved yet: the capacity below already shows the change.</p>}
        {p.nkerpPax && !draft && (
          <div className="border-t border-stone-200 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[13px] text-stone-700 max-w-[60ch]">NKERP's approval form may ask which applicants get Faiz accommodation when the Faiz pax change. {pick?.list ? '' : 'Load them to check.'}</p>
              <button type="button" className={`${btnSm.secondary} max-md:h-10`} disabled={busy || pick?.loading} onClick={onLoadApplicants}>
                {pick?.loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Users className="w-4 h-4" />}{pick?.list ? 'Reload applicants' : 'Load applicants'}</button>
            </div>
            {pick?.error && <p className="mt-2 text-[13px] text-rose-700">{pick.error}</p>}
            {pick?.list && !pick.mustMatch && <p className="mt-2 text-[13px] text-emerald-800">NKERP does not need the applicants chosen for this change; the new pax figures go with the approval.</p>}
            {pick?.list && pick.mustMatch && (
              <div className="mt-2">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                  <p className={`text-[13px] tabular-nums ${countedChosen === t.paxFaiz ? 'text-emerald-800' : 'text-amber-800'}`}>{countedChosen} of {t.paxFaiz} Faiz pax chosen (infants are not counted)</p>
                  <span className="flex gap-1.5">
                    <button type="button" className={`${btnSm.ghost} max-md:h-10`} onClick={() => onPick(pick.list!.map(a => a.id))}>All</button>
                    <button type="button" className={`${btnSm.ghost} max-md:h-10`} onClick={() => onPick([])}>None</button>
                  </span>
                </div>
                <ul className="max-h-60 overflow-y-auto rounded-lg ring-1 ring-inset ring-stone-200 divide-y divide-stone-200 text-[13px]">
                  {pick.list.map(a => (
                    <li key={a.id}><label className="flex items-center gap-2.5 px-3 min-h-10 cursor-pointer hover:bg-stone-50">
                      <input type="checkbox" className={check} checked={chosen.has(a.id)} onChange={() => onPick(chosen.has(a.id) ? [...chosen].filter(x => x !== a.id) : [...chosen, a.id])} />
                      <span className="flex-1 min-w-0 truncate text-stone-900">{a.name || '—'}</span>
                      <span className="text-stone-500 tabular-nums">{a.its}{a.age !== null ? ` · ${a.age}y` : ''}{a.infant ? ' · infant' : ''}{!a.counted && !a.infant ? ' · not counted' : ''}</span>
                    </label></li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

const TourDetail: React.FC<{
  plan: TourPlan;
  draft: Segment[] | undefined;
  onDraft: (segments: Segment[] | undefined) => void;
  onSave: (segments: Segment[] | null, confirmed?: boolean) => Promise<void>;
  onReview: (reviewed: boolean) => Promise<void>;
  onApprove: () => void;
  onSendChat: (text: string) => Promise<boolean>;
  onReloadChat: () => Promise<void>;
  accDraft?: PaxSplit;
  onAccDraft: (v: PaxSplit | undefined) => void;
  onSaveAcc: (v: PaxSplit | null) => Promise<void>;
  pick?: ApplicantPick;
  onLoadApplicants: () => void;
  onPick: (ids: number[]) => void;
  /** An approved Tour ID opened to change it: the action re-approves it in NKERP. */
  approved?: { segments: Segment[] };
  busy: boolean;
}> = ({ plan: p, draft, onDraft, onSave, onReview, onApprove, onSendChat, onReloadChat, accDraft, onAccDraft, onSaveAcc, pick, onLoadApplicants, onPick, approved, busy }) => {
  const t = p.tour;
  const fields = toSubvenueDates(p.segments);
  const multi = p.segments.filter(s => s.city === 'KARBALA').length > 1 || p.segments.filter(s => s.city === 'NAJAF').length > 1;
  const set = (key: keyof SubvenueDates, value: string) => onDraft(fromSubvenueDates({ ...fields, [key]: value }));
  const nights = cityNights(p.segments);
  const status = t.reapproval ? reapprovalStatus(p) : null;
  const saved = p.record?.edits?.segments;
  const [chatText, setChatText] = useState('');
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const followUp = chatTemplates(p)[0];
  const writeFollowUp = () => { if (followUp) setChatText(followUp.text); window.setTimeout(() => { composerRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }); composerRef.current?.focus(); }, 0); };
  const attention = p.problems.filter(x => !p.blockers.includes(x));
  const unsaved = draft !== undefined || accDraft !== undefined;
  const sentState = p.record?.approval;
  const overDays = p.impact.filter(i => i.after > i.limit).length;
  return (
    <div className="bg-stone-50 border-t border-stone-200 px-4 sm:px-5 py-5 text-left">
      {(p.blockers.length > 0 && p.recommendation !== 'done') || p.urgent || (t.dustbin && !p.urgent && p.recommendation !== 'done') ? (
        <div className="mb-5 space-y-2.5">
          {p.blockers.length > 0 && p.recommendation !== 'done' && (
            <div role="alert" className="rounded-xl bg-rose-50 ring-1 ring-inset ring-rose-200 px-4 py-3">
              <p className="flex items-center gap-2 text-sm font-semibold text-rose-800"><Ban className="w-4 h-4 shrink-0" />Approval blocked</p>
              <ul className="mt-1 space-y-0.5 text-[13px] leading-relaxed text-rose-800 list-disc pl-10">{p.blockers.map((x, i) => <li key={i}>{x}</li>)}</ul>
            </div>
          )}
          {p.urgent && (
            <div role="alert" className="rounded-xl bg-amber-50 ring-1 ring-inset ring-amber-300 px-4 py-3 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="flex items-center gap-2 text-sm font-semibold text-amber-900"><Flag className="w-4 h-4 shrink-0" />Urgent follow-up: some details are still pending</p>
                <p className="mt-0.5 text-[13px] leading-relaxed text-amber-900">Dustbin sign visible with {p.submission.daysToArrival} days to arrival, inside the {p.submission.cutoffDays}-day cut-off. Contact {t.toName || 'the Tour Operator'} ({t.office || 'office'}).{p.approvable ? ' You can still approve if required.' : ''}</p>
              </div>
              <button type="button" className={`${btn.secondary} shrink-0`} onClick={writeFollowUp}><MessageSquare className="w-4 h-4" />Write follow-up</button>
            </div>
          )}
          {t.dustbin && !p.urgent && p.recommendation !== 'done' && (
            <p className="flex gap-2 text-[13px] leading-relaxed text-stone-700"><Trash2 className="w-4 h-4 mt-0.5 shrink-0 text-amber-700" />Dustbin sign visible, {p.submission.daysToArrival} days to arrival: beyond the {p.submission.cutoffDays}-day cut-off, so wait for the Tour Operator to complete the submission. It is a warning only; you can approve if required.</p>
          )}
        </div>
      ) : null}
      {p.confirm.length > 0 && p.recommendation !== 'done' && draft === undefined && (
        <div role="status" className="mb-5 rounded-xl bg-amber-50 ring-1 ring-inset ring-amber-300 px-4 py-3 flex flex-col gap-2.5 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-sm font-semibold text-amber-900"><CalendarCheck className="w-4 h-4 shrink-0" />Confirm the subvenue dates: {fmtSegments(p.segments)}</p>
            <ul className="mt-1 space-y-0.5 text-[13px] leading-relaxed text-amber-900 list-disc pl-10">{p.confirm.map((x, i) => <li key={i}>{x}</li>)}</ul>
            <p className="mt-1 text-xs text-amber-900/80">The lines the AI read are highlighted in the chat box. Correct the dates below if they are wrong.</p>
          </div>
          <button type="button" className={`${btn.secondary} shrink-0`} disabled={busy || segmentProblems(p.segments, tripStart(t), tripEnd(t)).length > 0} onClick={() => void onSave(p.segments, true)}><CheckCircle2 className="w-4 h-4 text-emerald-700" />Confirm dates</button>
        </div>
      )}
      <div className="grid gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {/* Left: details, dates, capacity */}
        <div className="space-y-6 min-w-0">
          <div>
            <h3 className={`${subhead} mb-2`}>Tour details</h3>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3 text-sm">
              <div>
                <dt className="text-xs text-stone-600">Tour ID</dt>
                <dd className="mt-0.5 font-semibold text-stone-950 tabular-nums break-words">{t.ref}</dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-xs text-stone-600">Office name</dt>
                <dd className="mt-0.5 text-stone-900">{t.office || '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-stone-600">Iraq arrival date</dt>
                <dd className="mt-0.5 text-stone-900 tabular-nums">{when(t.arrivalAt)}</dd>
              </div>
              <div>
                <dt className="text-xs text-stone-600">Iraq departure date</dt>
                <dd className="mt-0.5 text-stone-900 tabular-nums">{when(t.departureAt)}</dd>
              </div>
              <div>
                <dt className="text-xs text-stone-600">Total pax</dt>
                <dd className="mt-0.5 text-stone-900 tabular-nums"><span className="font-semibold text-stone-950">{t.paxTotal}</span> <span className="text-[13px] text-stone-600">({t.paxFaiz} Faiz · {t.paxHotel} hotel)</span></dd>
              </div>
            </dl>
          </div>

          <div>
            <h3 className={`${subhead} mb-2`}>Subvenue details</h3>
            {multi ? (
              <p className="text-sm text-stone-800"><Stays segments={p.segments} /> <span className="text-[13px] text-stone-600">(a repeated city visit; change it in NKERP)</span></p>
            ) : (
              <div className="grid grid-cols-2 xl:grid-cols-4 gap-x-2.5 gap-y-3">
                {([['karbalaArrival', 'Karbala arrival'], ['karbalaDeparture', 'Karbala departure'], ['najafArrival', 'Najaf arrival'], ['najafDeparture', 'Najaf departure']] as [keyof SubvenueDates, string][]).map(([key, label]) => (
                  <label key={key} className="block min-w-0">
                    <span className={fieldLabel}>{label}</span>
                    <input type="date" value={fields[key]} min={tripStart(t)} max={tripEnd(t)} disabled={p.recommendation === 'done'}
                      onChange={e => set(key, e.target.value)}
                      className={`${field} !px-2.5 tabular-nums`} />
                  </label>
                ))}
              </div>
            )}
            <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-stone-600 tabular-nums">
              <span><span className="font-semibold text-stone-800">{SOURCE_LABEL[unsaved ? 'edited' : p.source]}</span>{unsaved && <span className="text-amber-800"> (not saved yet)</span>}</span>
              {p.segments.length > 0 && <span>Karbala {nights.KARBALA} night{nights.KARBALA === 1 ? '' : 's'} · Najaf {nights.NAJAF} night{nights.NAJAF === 1 ? '' : 's'}</span>}
              {p.segments.length > 0 && <span>Faiz: {t.paxFaiz} pax · Hotel: {t.paxHotel} pax in each stay</span>}
            </div>
            {p.recommendation !== 'done' && (unsaved || saved || p.alternative) && (
              <div className="mt-3 flex flex-wrap gap-2">
                {unsaved && <button type="button" className={btn.secondary} disabled={busy || segmentProblems(p.segments, tripStart(t), tripEnd(t)).length > 0} onClick={() => onSave(draft!)}><Save className="w-4 h-4 text-brand-700" />Save dates</button>}
                {(unsaved || saved) && <button type="button" className={btn.secondary} disabled={busy} onClick={() => { onDraft(undefined); if (saved) void onSave(null); }}><RotateCcw className="w-4 h-4" />Back to AI suggestion</button>}
                {p.alternative && <button type="button" className={btn.secondary} disabled={busy} onClick={() => onDraft(p.alternative!.segments)}>
                  <Repeat2 className="w-4 h-4" />Try {CITY_NAME[p.alternative.segments[0].city]} first</button>}
              </div>
            )}
          </div>

          <AccommodationEditor plan={p} draft={accDraft} onDraft={onAccDraft} onSave={onSaveAcc} pick={pick} onLoadApplicants={onLoadApplicants} onPick={onPick} busy={busy} />

          {(attention.length > 0 || p.notes.length > 0) && (
            <div className="space-y-1.5 text-sm leading-relaxed">
              {attention.map((x, i) => <p key={'p' + i} className="flex gap-2 text-amber-800"><AlertTriangle className="w-4 h-4 mt-1 shrink-0" />{x}</p>)}
              {p.notes.map((x, i) => <p key={'n' + i} className="flex gap-2 text-stone-600"><Info className="w-4 h-4 mt-1 shrink-0 text-stone-400" />{x}</p>)}
            </div>
          )}

          <div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 mb-2">
              <h3 className={subhead}>Capacity before → after (Faiz pax)</h3>
              {p.impact.length > 0 && (overDays
                ? <span className={chip('bad')}>Over the limit on {overDays} {overDays === 1 ? 'day' : 'days'}</span>
                : <span className={chip('ok')}>Within the limits</span>)}
            </div>
            <ImpactTable plan={p} />
            <p className="mt-2 text-xs leading-relaxed text-stone-500 max-w-[80ch]"><span className="font-semibold text-stone-600">Now</span>: approved in NKERP today. <span className="font-semibold text-stone-600">Expected</span>: now + tours waiting for approval + tours that haven't finished submitting. Before → after is the expected count without and with this tour.</p>
            {p.alternative && (
              <p className="mt-2 text-[13px] text-stone-600">Other order ({fmtSegments(p.alternative.segments)}): <span className={p.alternative.fits ? 'font-semibold text-emerald-800' : 'font-semibold text-rose-700'}>{p.alternative.fits ? 'fits' : 'does not fit'}</span>{p.alternative.over.length ? ` · over on ${p.alternative.over.map(o => `${fmtDay(o.date)} ${CITY_NAME[o.city]}`).join(', ')}` : ''}.</p>
            )}
          </div>

          <dl className="text-[13px] leading-relaxed text-stone-600 space-y-1">
            <div><dt className="inline font-semibold text-stone-800">Itinerary (fly mark): </dt><dd className="inline">{t.itinerarySaved
              ? <span className="text-stone-800"><Navigation className="inline w-3.5 h-3.5 -mt-0.5 text-rose-600 fill-rose-600" /> Saved{t.itinerary ? ` · arrives ${t.itinerary.arrivalCode || '—'} ${when(t.itinerary.arrivalAt)} · departs ${t.itinerary.departureCode || '—'} ${when(t.itinerary.departureAt)}` : ''}</span>
              : <span className="font-semibold text-rose-700">{t.itinerarySaved === false ? 'Not saved: approval blocked until the Tour Operator saves it' : 'Not read yet: refresh from NKERP'}</span>}</dd></div>
            <div><dt className="inline font-semibold text-stone-800">Submission: </dt><dd className="inline">{t.dustbin ? <span className="text-amber-800"><Trash2 className="inline w-3.5 h-3.5 -mt-0.5" /> Dustbin sign visible: something is still pending</span> : 'Complete (no dustbin sign)'} · {p.submission.daysToArrival} days to arrival · cut-off {p.submission.cutoffDays} days</dd></div>
            <div><dt className="inline font-semibold text-stone-800">Accommodation in Faiz: </dt><dd className="inline">{t.optionLabel || t.option} · {t.entryPort || '—'} → {t.exitPort || '—'}{t.mawaid ? ' · Mawaid' : ''}</dd></div>
          </dl>
        </div>

        {/* Right: re-approval, chat, message to the Tour Operator */}
        <div className="space-y-6 min-w-0">
          {t.reapproval && (
            <div className="rounded-xl bg-amber-50 ring-1 ring-inset ring-amber-200 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-amber-900 flex flex-wrap items-center gap-2">{approved ? 'Changes to the approved Tour ID' : <>Re-approval required {status && <span className={chip(REAPPROVAL_TONE[status])}>{status}</span>}</>}</h3>
                {status !== 'Approved' && !approved && (
                  <button type="button" className={`${btnSm.secondary} max-md:h-10 max-md:px-3.5`} disabled={busy} onClick={() => onReview(status !== 'Reviewed')}>
                    <BadgeCheck className="w-4 h-4" />{status === 'Reviewed' ? 'Undo reviewed' : 'Mark reviewed'}
                  </button>
                )}
              </div>
              <dl className="mt-3 space-y-2 text-[13px] leading-relaxed">
                <div>
                  <dt className="text-xs text-amber-900/80">Previously approved</dt>
                  <dd className="text-stone-900">{fmtSegments(p.original?.segments ?? [])}{p.original?.paxFaiz !== undefined ? ` · ${p.original.paxFaiz} Faiz pax` : ''}{p.original?.paxHotel !== undefined ? ` · ${p.original.paxHotel} hotel pax` : ''}
                    <span className="text-stone-600"> ({p.originalSource === 'app' ? 'app history' : 'from NKERP'})</span></dd>
                </div>
                <div>
                  <dt className="text-xs text-amber-900/80">Latest request</dt>
                  <dd className="text-stone-900">{fmtSegments(p.segments)} · {t.paxFaiz} Faiz · {t.paxHotel} hotel · {fmtDay(tripStart(t))}–{fmtDay(tripEnd(t))}</dd>
                </div>
              </dl>
              <ReapprovalReason tour={t} className="mt-2 text-[13px] leading-relaxed text-stone-900" />
              {p.changes.length ? (
                <ul className="mt-3 pt-3 border-t border-amber-200 space-y-1.5">
                  {p.changes.map((c, i) => (
                    <li key={i} className="text-[13px] leading-snug flex flex-wrap gap-x-1.5 gap-y-0.5 items-baseline">
                      <span className="font-semibold text-amber-900">{c.category}</span>
                      <span className="text-stone-600">{c.field}:</span>
                      {c.before && <span className="line-through text-stone-500">{c.before}</span>}
                      {c.before && <ArrowRight className="w-3 h-3 self-center text-stone-500" />}
                      <span className="font-semibold text-stone-950">{c.after}</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="mt-3 text-[13px] text-stone-700">No change found against the previous approval.</p>}
            </div>
          )}

          <ChatPanel plan={p} text={chatText} onText={setChatText} onSend={onSendChat} onReload={onReloadChat} busy={busy} composerRef={composerRef} />

          <ChangeHistory record={p.record} events={t.events} />

          {needsFollowUp(p) && <WhatsAppBox title="WhatsApp message to the Tour Operator" message={followUpMessage(p)} note="Copy it into the Tour Operator's WhatsApp chat; WhatsApp is not sent from the app." />}
        </div>
      </div>

      <div className="mt-6 flex flex-col gap-3 border-t border-stone-200 pt-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="text-[13px] leading-relaxed text-stone-600">
          {approved && p.record?.reopen?.state === 'uncertain' &&
            <p className="mb-1.5 font-semibold text-rose-700">Deallocation unverified. {p.record.reopen.message} Check NKERP and refresh.</p>}
          {approved ? <>Approved in NKERP: <span className="font-semibold text-stone-900">{fmtSegments(approved.segments)}</span>. Re-approving deallocates all rooms and Ziyarat schedules in NKERP before approving these dates and pax. Portal rooms stay unchanged.</>
            : sentState ? <>Last approval: <span className="font-semibold text-stone-900">{sentState.state === 'api_reported_approved' ? 'accepted by NKERP' : sentState.state === 'api_rejected' ? 'refused by NKERP' : sentState.state === 'attempting' ? 'sending' : 'result unknown (not resent)'}</span> {ago(sentState.at)}{sentState.message ? ` · ${sentState.message}` : ''}</> : 'Not approved from the planner yet.'}
        </div>
        <button type="button" className={`${btn.primary} shrink-0`} onClick={onApprove}
          disabled={busy || !p.approvable || unsaved}
          title={unsaved ? 'Save the dates and accommodation first' : p.recommendation === 'done' ? 'Already sent to NKERP' : p.blockers[0] ?? ''}>
          <Send className="w-4 h-4" />{approved ? 'Re-approve in NKERP' : 'Approve in NKERP'}
        </button>
      </div>
    </div>
  );
};

// ------------------------------------------------------------------------------------------------ lists

const Caret: React.FC<{ open: boolean; label: string }> = ({ open, label }) => (
  <button type="button" className="w-8 h-8 rounded-lg flex items-center justify-center text-stone-500 cursor-pointer" aria-expanded={open} aria-label={`${open ? 'Close' : 'Open'} ${label}`}>
    {open ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
  </button>
);
const check = 'w-4 h-4 accent-brand-700 cursor-pointer';

const DATE_FIELDS: [keyof SubvenueDates, string][] = [['karbalaArrival', 'Karbala arrival'], ['karbalaDeparture', 'Karbala departure'], ['najafArrival', 'Najaf arrival'], ['najafDeparture', 'Najaf departure']];
/** Dates as a pair of city stays the four fields can show (one Karbala and one Najaf stay at most). */
const fourFields = (segments: Segment[]) => segments.filter(s => s.city === 'KARBALA').length <= 1 && segments.filter(s => s.city === 'NAJAF').length <= 1;

/** The four editable subvenue date columns of a list row: changing one recalculates the plan at once. */
const DateCells: React.FC<{ plan: TourPlan; draft?: Segment[]; onDates: (segments: Segment[] | undefined) => void; onSave: () => void; busy: boolean }> = ({ plan: p, draft, onDates, onSave, busy }) => {
  const t = p.tour;
  const locked = p.recommendation === 'done';
  if (!fourFields(p.segments)) {
    return <td colSpan={4} className="px-3 py-3 text-[13px]"><Stays segments={p.segments} /><span className="block text-xs text-stone-500">Repeated city visit: open the Tour ID to see it.</span></td>;
  }
  const f = toSubvenueDates(p.segments);
  const bad = segmentProblems(p.segments, tripStart(t), tripEnd(t)).length > 0;
  return <>
    {DATE_FIELDS.map(([key, label], i) => (
      <td key={key} className={`px-1.5 py-2 ${i === 0 ? 'pl-3' : ''}`} onClick={e => e.stopPropagation()}>
        <input type="date" aria-label={`${label} for ${t.ref}`} value={f[key]} min={tripStart(t)} max={tripEnd(t)} disabled={locked || busy}
          onChange={e => onDates(fromSubvenueDates({ ...f, [key]: e.target.value }))}
          className={`${fieldSm} !w-[8.6rem] !px-2 tabular-nums ${draft ? '!border-amber-400 bg-amber-50/60' : ''} ${draft && bad ? '!border-rose-400' : ''}`} />
        {i === 3 && draft && (
          <span className="mt-1 flex items-center gap-1.5 whitespace-nowrap">
            <button type="button" className={`${btnSm.secondary} !h-7 !px-2`} disabled={busy || bad} onClick={onSave}><Save className="w-3.5 h-3.5 text-brand-700" />Save</button>
            <button type="button" className={`${btnSm.ghost} !h-7 !px-2`} disabled={busy} onClick={() => onDates(undefined)} aria-label={`Undo the date change for ${t.ref}`}><RotateCcw className="w-3.5 h-3.5" /></button>
          </span>
        )}
      </td>
    ))}
  </>;
};

const TourTable: React.FC<{
  plans: TourPlan[];
  selectable?: boolean;
  selected?: Set<number>;
  onToggle?: (id: number) => void;
  onToggleAll?: (ids: number[], on: boolean) => void;
  expanded: number | null;
  onExpand: (id: number | null) => void;
  renderDetail: (p: TourPlan) => React.ReactNode;
  empty: string;
  /** Show the four subvenue dates as editable columns. */
  dates?: { drafts: Record<string, Segment[]>; onDates: (p: TourPlan, segments: Segment[] | undefined) => void; onSave: (p: TourPlan) => void; busy: boolean };
  onPassengers: (t: ApprovalTour) => void;
}> = ({ plans, selectable, selected, onToggle, onToggleAll, expanded, onExpand, renderDetail, empty, dates, onPassengers }) => {
  const narrow = useNarrow();
  if (!plans.length) return <p className="px-4 sm:px-5 py-8 text-sm text-stone-600">{empty}</p>;
  const ids = plans.filter(p => p.approvable).map(p => p.tour.id);
  const all = selectable && ids.length > 0 && ids.every(id => selected?.has(id));
  if (narrow) {
    return (
      <div>
        {selectable && (
          <label className="flex items-center gap-3 px-4 min-h-11 border-b border-stone-200 bg-stone-50 text-[13px] font-medium text-stone-700 cursor-pointer">
            <input type="checkbox" className={check} checked={Boolean(all)} disabled={!ids.length} onChange={e => onToggleAll?.(ids, e.target.checked)} />Select all that can be approved ({ids.length})
          </label>
        )}
        <ul className="divide-y divide-stone-200">
          {plans.map(p => {
            const t = p.tour;
            const open = expanded === t.id;
            return (
              <li key={t.id}>
                <div className={`flex items-start gap-1 pl-2 pr-4 py-2.5 ${open ? 'bg-stone-50' : ''}`}>
                  {selectable && (
                    <label className="flex h-10 w-9 shrink-0 items-center justify-center cursor-pointer">
                      <input type="checkbox" className={`${check} disabled:cursor-not-allowed disabled:opacity-40`} aria-label={`Select ${t.ref}`} disabled={!p.approvable} title={p.approvable ? '' : p.blockers[0] ?? 'Already sent to NKERP'} checked={p.approvable && (selected?.has(t.id) ?? false)} onChange={() => onToggle?.(t.id)} />
                    </label>
                  )}
                  <button type="button" className={`flex-1 min-w-0 text-left cursor-pointer rounded-lg py-1 ${selectable ? '' : 'pl-2'}`} aria-expanded={open} onClick={() => onExpand(open ? null : t.id)}>
                    <span className="flex items-start justify-between gap-2">
                      <span className="min-w-0">
                        <span className="text-[15px] font-semibold text-stone-950 tabular-nums">{tourLabel(t.ref)}</span>
                        <TourMarks plan={p} />
                      </span>
                      <span className="inline-flex items-center gap-1.5 shrink-0">
                        <RecChip plan={p} />
                        {open ? <ChevronDown className="w-4 h-4 text-stone-500" /> : <ChevronRight className="w-4 h-4 text-stone-500" />}
                      </span>
                    </span>
                    <span className="block mt-0.5 text-sm text-stone-700">{t.office || '—'}</span>
                    <span className="block mt-0.5 text-[13px] text-stone-600 tabular-nums">{fmtDay(tripStart(t))} → {fmtDay(tripEnd(t))} · {t.paxTotal} pax ({t.paxFaiz} Faiz / {t.paxHotel} hotel) · {KIND_LABEL[p.kind]}</span>
                    <span className="block mt-1 text-[13px]"><Stays segments={p.segments} /></span>
                  </button>
                </div>
                <PassengersButton tour={t} onOpen={onPassengers} className={`mb-3 ${selectable ? 'ml-12' : 'ml-5'}`} />
                {open && renderDetail(p)}
              </li>
            );
          })}
        </ul>
      </div>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead className={thead}>
          <tr>
            {selectable && <th className="pl-4 sm:pl-5 pr-1 py-2.5 w-8"><input type="checkbox" className={`${check} block disabled:opacity-40`} aria-label="Select all that can be approved" title="Select all that can be approved" disabled={!ids.length} checked={Boolean(all)} onChange={e => onToggleAll?.(ids, e.target.checked)} /></th>}
            <th className="w-10" />
            <th className={`${th} !pl-1`}>Tour ID</th>
            {dates ? <th className={th}>Office · trip</th> : <th className={th}>Office</th>}
            {!dates && <th className={th}>Arrival → Departure</th>}
            <th className={thR}>Pax <span className="font-normal text-stone-500">(Faiz / hotel)</span></th>
            {dates ? DATE_FIELDS.map(([k, label], i) => <th key={k} className={`${th} !px-1.5 ${i === 0 ? '!pl-3' : ''}`}>{label}</th>) : <th className={th}>City stays</th>}
            <th className={th}>Status</th>
          </tr>
        </thead>
        <tbody>
          {plans.map(p => {
            const t = p.tour;
            const open = expanded === t.id;
            return (
              <React.Fragment key={t.id}>
                <tr className={`border-t border-stone-200 hover:bg-stone-50 cursor-pointer ${open ? 'bg-stone-50' : ''}`} onClick={() => onExpand(open ? null : t.id)}>
                  {selectable && <td className="pl-4 sm:pl-5 pr-1 py-3" onClick={e => e.stopPropagation()}>
                    <input type="checkbox" className={`${check} block disabled:cursor-not-allowed disabled:opacity-40`} aria-label={`Select ${t.ref}`} disabled={!p.approvable} title={p.approvable ? '' : p.blockers[0] ?? 'Already sent to NKERP'} checked={p.approvable && (selected?.has(t.id) ?? false)} onChange={() => onToggle?.(t.id)} /></td>}
                  <td className="pl-2"><Caret open={open} label={t.ref} /></td>
                  <td className="pl-1 pr-3 py-3 whitespace-nowrap">
                    <span className="font-semibold text-stone-950 tabular-nums">{tourLabel(t.ref)}</span>
                    <TourMarks plan={p} />
                    <PassengersButton tour={t} onOpen={onPassengers} className="mt-1.5 !flex" />
                  </td>
                  {dates ? (
                    <td className="px-3 py-3 max-w-[200px]">
                      <span className="block truncate text-stone-800" title={t.office}>{t.office || '—'}</span>
                      <span className="block text-[13px] text-stone-600 tabular-nums whitespace-nowrap">{fmtDay(tripStart(t))} → {fmtDay(tripEnd(t))} · {KIND_LABEL[p.kind]}</span>
                    </td>
                  ) : <td className="px-3 py-3 max-w-[220px] truncate text-stone-800" title={t.office}>{t.office || '—'}</td>}
                  {!dates && <td className="px-3 py-3 whitespace-nowrap text-stone-700 tabular-nums">{fmtDay(tripStart(t))} → {fmtDay(tripEnd(t))}</td>}
                  <td className="px-3 py-3 text-right tabular-nums whitespace-nowrap text-stone-900">{t.paxTotal} <span className="text-stone-500 text-[13px]">({t.paxFaiz} / {t.paxHotel})</span>{p.nkerpPax && <span className="block text-xs text-amber-800" title={`NKERP has ${p.nkerpPax.faiz} Faiz / ${p.nkerpPax.hotel} hotel`}>changed</span>}</td>
                  {dates ? <DateCells plan={p} draft={dates.drafts[String(t.id)]} busy={dates.busy} onDates={segs => dates.onDates(p, segs)} onSave={() => dates.onSave(p)} />
                    : <td className="px-3 py-3 text-[13px]"><span className="block text-xs text-stone-500">{KIND_LABEL[p.kind]}</span><Stays segments={p.segments} /></td>}
                  <td className="px-3 py-3"><RecChip plan={p} /></td>
                </tr>
                {open && <tr><td colSpan={(selectable ? 8 : 7) + (dates ? 2 : 0)} className="p-0">{renderDetail(p)}</td></tr>}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

/** Re-approvals: what was approved before, what changed, and where the review stands. */
const ReapprovalTable: React.FC<{
  plans: TourPlan[];
  expanded: number | null;
  onExpand: (id: number | null) => void;
  renderDetail: (p: TourPlan) => React.ReactNode;
  selected: Set<number>;
  onToggle: (id: number) => void;
  onPassengers: (t: ApprovalTour) => void;
  empty: string;
}> = ({ plans, expanded, onExpand, renderDetail, selected, onToggle, onPassengers, empty }) => {
  const box = (p: TourPlan, extra = '') => (
    <input type="checkbox" className={`${check} ${extra} disabled:cursor-not-allowed disabled:opacity-40`} aria-label={`Select ${p.tour.ref}`} disabled={!p.approvable}
      title={p.approvable ? '' : p.blockers[0] ?? 'Already sent to NKERP'} checked={p.approvable && selected.has(p.tour.id)} onChange={() => onToggle(p.tour.id)} />
  );
  const narrow = useNarrow();
  if (!plans.length) return <p className="px-4 sm:px-5 py-8 text-sm text-stone-600">{empty}</p>;
  const changed = (p: TourPlan) => [...new Set(p.changes.map(x => x.category))];
  if (narrow) {
    return (
      <ul className="divide-y divide-stone-200">
        {plans.map(p => {
          const open = expanded === p.tour.id;
          const st = reapprovalStatus(p);
          return (
            <li key={p.tour.id}>
              <div className={`flex items-start gap-1 pl-2 ${open ? 'bg-stone-50' : ''}`}>
              <label className="flex h-12 w-9 shrink-0 items-center justify-center cursor-pointer">{box(p)}</label>
              <button type="button" className="flex-1 min-w-0 text-left pr-4 py-3 cursor-pointer" aria-expanded={open} onClick={() => onExpand(open ? null : p.tour.id)}>
                <span className="flex items-start justify-between gap-2">
                  <span className="text-[15px] font-semibold text-stone-950 tabular-nums">{tourLabel(p.tour.ref)}<TourMarks plan={p} /></span>
                  <span className="inline-flex items-center gap-1.5 shrink-0">
                    <span className={chip(REAPPROVAL_TONE[st])}>{st}</span>
                    {open ? <ChevronDown className="w-4 h-4 text-stone-500" /> : <ChevronRight className="w-4 h-4 text-stone-500" />}
                  </span>
                </span>
                <span className="block mt-0.5 text-sm text-stone-700">{p.tour.office}</span>
                <span className="block mt-0.5 text-[13px] text-stone-600 tabular-nums">{fmtDay(tripStart(p.tour))} → {fmtDay(tripEnd(p.tour))}</span>
                <span className="block mt-1 text-[13px] text-stone-600"><span className="text-stone-500">Was: </span>{fmtSegments(p.original?.segments ?? [])}{p.original?.paxFaiz !== undefined ? ` · ${p.original.paxFaiz} Faiz` : ''}</span>
                <span className="block mt-0.5 text-[13px] text-stone-800"><span className="text-stone-500">Changed: </span>{changed(p).join(' · ') || 'No change found'}</span>
                <ReapprovalReason tour={p.tour} className="mt-0.5 text-[13px] text-stone-800" />
                <span className="block mt-0.5 text-[13px] text-stone-600">{REC_STYLE[p.recommendation].label}</span>
              </button>
              </div>
              <PassengersButton tour={p.tour} onOpen={onPassengers} className="ml-12 mb-3" />
              {open && renderDetail(p)}
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead className={thead}><tr>
          <th className="pl-4 sm:pl-5 pr-1 py-2.5 w-8"><span className="sr-only">Select</span></th>
          <th className="w-10" />
          <th className={`${th} !pl-1`}>Tour ID</th><th className={th}>Office · trip</th>
          <th className={th}>Original approval</th><th className={th}>Latest requested changes</th>
          <th className={th}>Re-approval status</th>
        </tr></thead>
        <tbody>
          {plans.map(p => {
            const open = expanded === p.tour.id;
            const st = reapprovalStatus(p);
            return (
              <React.Fragment key={p.tour.id}>
                <tr className={`border-t border-stone-200 align-top hover:bg-stone-50 cursor-pointer ${open ? 'bg-stone-50' : ''}`} onClick={() => onExpand(open ? null : p.tour.id)}>
                  <td className="pl-4 sm:pl-5 pr-1 py-3" onClick={e => e.stopPropagation()}>{box(p, 'block')}</td>
                  <td className="pl-2 py-1.5"><Caret open={open} label={p.tour.ref} /></td>
                  <td className="pl-1 pr-3 py-3 font-semibold text-stone-950 tabular-nums whitespace-nowrap">{tourLabel(p.tour.ref)}<TourMarks plan={p} /><PassengersButton tour={p.tour} onOpen={onPassengers} className="mt-1.5 !flex" /></td>
                  <td className="px-3 py-3 text-stone-800">{p.tour.office}<span className="block text-[13px] text-stone-600 tabular-nums whitespace-nowrap">{fmtDay(tripStart(p.tour))} → {fmtDay(tripEnd(p.tour))}</span></td>
                  <td className="px-3 py-3 text-[13px] text-stone-700"><Stays segments={p.original?.segments ?? []} />{p.original?.paxFaiz !== undefined ? <span className="block text-stone-600 tabular-nums">{p.original.paxFaiz} Faiz</span> : null}</td>
                  <td className="px-3 py-3 text-[13px] text-stone-800">{changed(p).join(' · ') || <span className="text-stone-500">No change found</span>}<ReapprovalReason tour={p.tour} className="mt-0.5 max-w-[26rem]" /></td>
                  <td className="px-3 py-3 whitespace-nowrap">
                    <span className={chip(REAPPROVAL_TONE[st])}>{st}</span>
                    <span className="ml-2 text-[13px] text-stone-600">{REC_STYLE[p.recommendation].label}</span>
                  </td>
                </tr>
                {open && <tr><td colSpan={7} className="p-0">{renderDetail(p)}</td></tr>}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

const CapacitySection: React.FC<{ plan: ApprovalPlan }> = ({ plan }) => {
  const [date, setDate] = useState(plan.days[0] ?? '');
  useEffect(() => { if (!plan.days.includes(date)) setDate(plan.days[0] ?? ''); }, [plan.days, date]);
  const row = (city: City) => plan.capacity.find(c => c.date === date && c.city === city);
  const n = row('NAJAF'), k = row('KARBALA');
  const lines: [string, (r: typeof n) => React.ReactNode][] = [
    ['Maximum capacity', r => r?.limit],
    ['Present: approved pax (as in NKERP now)', r => r?.present],
    ['Pending approval pax', r => r?.pendingApproval],
    ['Estimated pending submission pax (buffer)', r => r?.buffer],
    ['Expected total (approved + pending + buffer)', r => r && <span className="font-semibold text-stone-950">{r.expected}</span>],
    ['Available capacity (limit − expected)', r => r && <span className={`font-semibold ${r.available < 0 ? 'text-rose-700' : nearLimit(r.available, r.limit) ? 'text-amber-800' : 'text-emerald-800'}`}>{r.available}</span>],
    ['Recommended additional allocation', r => r?.recommended],
    ['Hotel pax approved (not Faiz)', r => r?.hotelApproved],
    ['Hotel pax pending approval', r => r?.hotelPending],
  ];
  return (
    <div className="space-y-6">
      <Card title="Daily capacity overview" right={
        <label className="inline-flex items-center gap-2 text-[13px] text-stone-600">Day
          <select value={date} onChange={e => setDate(e.target.value)} className={`${fieldSm} max-md:h-10 tabular-nums`}>
            {plan.days.map(d => <option key={d} value={d}>{fmtDay(d, true)}</option>)}
          </select>
        </label>}>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className={thead}><tr>
              <th className={`${th} !px-4 sm:!px-5`}>Details</th><th className={`${thR} w-28`}>Najaf</th><th className={`${thR} w-28 !pr-4 sm:!pr-5`}>Karbala</th>
            </tr></thead>
            <tbody>{lines.map(([label, f]) => (
              <tr key={label} className="border-t border-stone-200"><td className="px-4 sm:px-5 py-2.5 text-stone-700">{label}</td>
                <td className="px-3 py-2.5 text-right tabular-nums text-stone-900">{f(n) ?? '—'}</td><td className="pl-3 pr-4 sm:pr-5 py-2.5 text-right tabular-nums text-stone-900">{f(k) ?? '—'}</td></tr>
            ))}</tbody>
          </table>
        </div>
        <p className="px-4 sm:px-5 py-3 text-xs leading-relaxed text-stone-500 border-t border-stone-200"><span className="block max-w-[110ch]">Present is NKERP's own approved count. In the expected total, tours being re-approved are counted once, with their new plan. Pending approval is this plan's Faiz pax. The buffer keeps {plan.settings.bufferPercent}% of unsubmitted tours' Faiz pax free. Transfer days count in both cities.</span></p>
      </Card>

      <Card title="Shift opportunities (whole Tour IDs only)">
        {plan.shifts.length ? (
          <ul className="divide-y divide-stone-200">
            {plan.shifts.map((s, i) => (
              <li key={i} className="px-4 sm:px-5 py-3.5">
                <p className="text-sm font-medium text-stone-950">{s.benefit}</p>
                <p className="text-[13px] leading-relaxed text-stone-700 mt-1"><span className="font-semibold tabular-nums">{s.move.tour.ref}</span>: {fmtSegments(s.from)} → <span className="font-semibold text-stone-950">{fmtSegments(s.to)}</span> · <span className="font-semibold tabular-nums">{s.admits.tour.ref}</span>: {fmtSegments(s.admitsWith)}</p>
                <p className="text-[13px] text-stone-600 mt-0.5 tabular-nums">Expected: {s.impact.map(x => `${fmtDay(x.date)} ${CITY_NAME[x.city]} ${x.before}→${x.after}`).join(' · ')}</p>
              </li>
            ))}
          </ul>
        ) : <p className="px-4 sm:px-5 py-6 text-sm text-stone-600">No whole-tour shift would let a held tour fit right now. Flexible tours are already placed in the order that fits best.</p>}
      </Card>

      <Card title="Day by day (Faiz pax)" right={
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-stone-600">
          <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-rose-200 ring-1 ring-rose-300" />Over the limit</span>
          <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-amber-200 ring-1 ring-amber-300" />Under 10% free</span>
        </span>}>
        <div className="overflow-x-auto max-h-[520px]">
          <table className="min-w-full text-[13px]">
            <thead className={`${thead} sticky top-0`}>
              <tr>
                <th rowSpan={2} className={`${th} !px-4 sm:!px-5 align-bottom`}>Date</th>
                {(['NAJAF', 'KARBALA'] as City[]).map(c => <th key={c} colSpan={5} className="text-center font-semibold px-3 pt-2.5 pb-1 border-l border-stone-200 text-stone-800 tabular-nums">{CITY_NAME[c]} <span className="font-normal text-stone-500">limit {plan.settings.limits[c]}</span></th>)}
              </tr>
              <tr>
                {(['NAJAF', 'KARBALA'] as City[]).flatMap(c => ['Present', 'Pending', 'Buffer', 'Expected', 'Available'].map((h, i) => <th key={c + h} className={`text-right font-medium px-3 pb-2 ${i === 0 ? 'border-l border-stone-200' : ''}`}>{h}</th>))}
              </tr>
            </thead>
            <tbody>
              {plan.days.map(d => (
                <tr key={d} className="border-t border-stone-200 hover:bg-stone-50">
                  <td className="px-4 sm:px-5 py-2 whitespace-nowrap text-stone-800 tabular-nums">{fmtDay(d)}</td>
                  {(['NAJAF', 'KARBALA'] as City[]).flatMap(c => {
                    const r = plan.capacity.find(x => x.date === d && x.city === c);
                    return [r?.present, r?.pendingApproval, r?.buffer, r?.expected, r?.available].map((v, i) => (
                      <td key={c + i} className={`px-3 py-2 text-right tabular-nums ${i === 0 ? 'border-l border-stone-200' : ''} ${i === 3 ? 'font-semibold text-stone-950' : i === 4 ? freeTone(r?.available, r?.limit) : 'text-stone-700'}`}>{v ?? '—'}</td>
                    ));
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
};

// ------------------------------------------------------------------------------------------------ what-if

const ARRANGEMENT: Record<ArrangementKey, { label: string; hint: string }> = {
  asked: { label: 'As requested', hint: 'Every chat request and saved date as it is; the rest in the order proposed now.' },
  fit: { label: 'Best fit, requests kept', hint: 'Only Tour IDs with no request change their city order.' },
  swap: { label: 'Best fit, orders may swap', hint: 'Also swaps the order some Tour Operators asked for: agree it with them first.' },
};
const iconBtn = 'shrink-0 w-8 h-8 max-md:w-10 max-md:h-10 rounded-lg inline-flex items-center justify-center text-stone-500 hover:text-stone-950 hover:bg-stone-200/70 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed';

/**
 * What-If approval plan: place several Tour IDs awaiting approval together, compare arrangements and adjust them.
 * Everything here stays in the app; NKERP is only reached by Approve, after its own confirmation.
 */
const WhatIfSection: React.FC<{
  state: ApprovalState;
  records: Record<string, ApprovalRecord>;
  settings: ApprovalSettings;
  /** The Tour IDs awaiting approval that the filters allow. */
  choices: TourPlan[];
  empty: string;
  items: WhatIfItem[];
  onItems: (items: WhatIfItem[]) => void;
  onSave: (name: string, items: WhatIfItem[]) => void;
  onDelete: (name: string) => void;
  onApprove: (plans: TourPlan[]) => void;
  busy: boolean;
}> = ({ state, records, settings, choices, empty, items: input, onItems, onSave, onDelete, onApprove, busy }) => {
  const { snapshot } = state;
  const saved = state.whatIfs ?? [];
  const [name, setName] = useState('');
  const r = useMemo(() => evaluateWhatIf(snapshot, records, settings, input), [snapshot, records, settings, input]);
  const { items, proposal, days } = r;
  const proposed = useMemo(() => new Map(proposal.plans.map(p => [p.tour.id, p])), [proposal]);

  // The solver runs in a Web Worker; the arrangements depend on the Tour IDs and their pax, not on the dates typed below.
  const planner = useMemo(() => reshufflePlanner(), []);
  useEffect(() => () => planner.stop(), [planner]);
  const [options, setOptions] = useState<{ list?: Arrangement[]; error?: string }>({});
  const load = items.map(i => `${i.id}:${i.paxFaiz}`).join();
  useEffect(() => {
    setOptions({});
    if (!load) return;
    let current = true;
    const timer = window.setTimeout(() => {
      planner.arrange(snapshot, proposal, items).then(list => { if (current) setOptions({ list }); },
        e => { if (current && !(e instanceof PlanStopped)) setOptions({ error: e instanceof Error ? e.message : 'The other arrangements could not be worked out.' }); });
    }, 250);
    return () => { current = false; window.clearTimeout(timer); };
  }, [planner, load, snapshot, records, settings]);

  const compared = useMemo(() => {
    const rows: { key: string; label: string; hint: string; items: WhatIfItem[]; saved?: WhatIfPlan }[] = [
      ...(options.list ?? []).map(a => ({ key: a.key, label: ARRANGEMENT[a.key].label, items: a.items,
        hint: ARRANGEMENT[a.key].hint + (a.timedOut ? ' The solver stopped at its time limit, so a better order may exist: plan fewer Tour IDs at once.' : '') })),
      ...saved.map(w => ({ key: `saved ${w.name}`, label: w.name, items: liveItems(proposal, w.items), saved: w,
        hint: `Saved ${ago(w.at)}${w.by ? ` by ${w.by}` : ''} · ${w.items.length} Tour ID${w.items.length === 1 ? '' : 's'}` })),
    ];
    if (options.list && items.length && !rows.some(x => sameItems(x.items, items))) rows.unshift({ key: 'own', label: 'Your changes', hint: 'Save the plan to keep them.', items });
    return rows.map(x => {
      const ds = whatIfDays(snapshot, proposal, x.items);
      const peak = (city: City) => ds.filter(d => d.city === city && d.plan > 0 && d.after !== null).reduce<number | null>((m, d) => Math.max(m ?? 0, d.after!), null);
      return { ...x, inUse: items.length > 0 && sameItems(x.items, items), over: ds.filter(isOver), NAJAF: peak('NAJAF'), KARBALA: peak('KARBALA'),
        faiz: x.items.reduce((n, i) => n + i.paxFaiz, 0), changed: x.items.filter(i => requestChanged(proposed.get(i.id), i)).length };
    });
  }, [options.list, state.whatIfs, items, proposal, snapshot]);

  const chosen = new Set(input.map(i => i.id));
  const add = (ps: TourPlan[]) => onItems([...input, ...ps.filter(p => !chosen.has(p.tour.id)).map(itemOf)]);
  const remove = (ids: Set<number>) => onItems(input.filter(i => !ids.has(i.id)));
  const change = (p: TourPlan, patch: Partial<WhatIfItem>) => {
    const item = items.find(i => i.id === p.tour.id)!;
    onItems(input.map(i => (i.id === item.id ? { ...item, ...patch, modifiedOn: p.tour.modifiedOn } : i)));
  };
  const allShown = choices.length > 0 && choices.every(p => chosen.has(p.tour.id));
  const over = days.filter(isOver);
  const unread = days.filter(d => d.plan > 0 && d.after === null);
  const ready = r.plans.filter(p => p.approvable);
  const plans = [...r.plans].sort((a, b) => a.tour.arrivalAt.localeCompare(b.tour.arrivalAt) || a.tour.id - b.tour.id);
  const faiz = items.reduce((n, i) => n + i.paxFaiz, 0);
  const tours = (n: number) => `${n} Tour ID${n === 1 ? '' : 's'}`;
  /** Najaf and Karbala on the same date are two city-days, as on the Reshuffle screen. */
  const overText = (ds: { date: string }[]) => `Over the limit on ${ds.length} city-day${ds.length === 1 ? '' : 's'}`;
  const exists = saved.some(w => w.name.toLowerCase() === name.trim().toLowerCase());
  return (
    <div className="space-y-6">
      <Card title={`1. Tour IDs to plan · ${items.length} chosen`} right={input.length > 0 && <button type="button" className={btn.secondary} disabled={busy} onClick={() => onItems([])}>Start again</button>}>
        <CardNote><span className="font-semibold text-stone-800">Nothing on this tab changes NKERP or a Tour ID's saved dates.</span> Tick the Tour IDs awaiting approval that you want to place together. Each starts with the Tour Operator's request, or the balanced split when there is none. Approving is a separate step at the end.</CardNote>
        {choices.length ? (
          <div className="overflow-auto max-h-[380px]">
            <table className="min-w-full text-sm">
              <thead className={`${thead} sticky top-0 z-10`}><tr>
                <th className="pl-4 sm:pl-5 pr-1 py-2.5 w-8"><input type="checkbox" className={`${check} block`} aria-label="Add every Tour ID shown to the plan" disabled={busy} checked={allShown}
                  onChange={() => (allShown ? remove(new Set(choices.map(p => p.tour.id))) : add(choices))} /></th>
                <th className={th}>Tour ID</th><th className={th}>Office</th><th className={th}>Arrival → Departure</th>
                <th className={thR}>Pax <span className="font-normal text-stone-500">(Faiz / hotel)</span></th><th className={th}>Requested or proposed stays</th><th className={th}>Status</th>
              </tr></thead>
              <tbody>{choices.map(p => {
                const t = p.tour;
                const toggle = () => { if (!busy) { if (chosen.has(t.id)) remove(new Set([t.id])); else add([p]); } };
                return (
                  <tr key={t.id} className={`border-t border-stone-200 hover:bg-stone-50 cursor-pointer ${chosen.has(t.id) ? 'bg-brand-50/50' : ''}`} onClick={toggle}>
                    <td className="pl-4 sm:pl-5 pr-1 py-2.5"><input type="checkbox" className={`${check} block`} aria-label={`Add ${t.ref} to the plan`} disabled={busy} checked={chosen.has(t.id)} onClick={e => e.stopPropagation()} onChange={toggle} /></td>
                    <td className="px-3 py-2.5 font-semibold text-stone-950 tabular-nums whitespace-nowrap">{tourLabel(t.ref)}<TourMarks plan={p} /></td>
                    <td className="px-3 py-2.5 max-w-[220px] truncate text-stone-800" title={t.office}>{t.office || '—'}</td>
                    <td className="px-3 py-2.5 whitespace-nowrap text-stone-700 tabular-nums">{fmtDay(tripStart(t))} → {fmtDay(tripEnd(t))}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap text-stone-900">{t.paxTotal} <span className="text-stone-500 text-[13px]">({t.paxFaiz} / {t.paxHotel})</span></td>
                    <td className="px-3 py-2.5 text-[13px]"><span className="block text-xs text-stone-500">{SOURCE_LABEL[p.source]}</span><Stays segments={p.segments} /></td>
                    <td className="px-3 py-2.5"><RecChip plan={p} /></td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        ) : <p className="px-4 sm:px-5 py-8 text-sm text-stone-600">{empty}</p>}
      </Card>

      {r.gone.length > 0 && (
        <p role="status" className="flex gap-2 text-sm text-amber-800"><Info className="w-4 h-4 mt-0.5 shrink-0" />Approved, or no longer in NKERP's approval queues, so left out of this plan: {r.gone.map(i => tourLabel(i.ref)).join(', ')}.</p>
      )}

      {(items.length > 0 || saved.length > 0) && (
        <Card title="2. Compare arrangements">
          <CardNote>The same Tour IDs placed in different ways, and the plans you saved. <span className="font-semibold text-stone-800">Use</span> puts an arrangement in the plan below, where you can still change it.</CardNote>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className={thead}><tr>
                <th className={`${th} !pl-4 sm:!pl-5`}>Arrangement</th><th className={thR}>Faiz pax</th><th className={th}>Capacity</th>
                <th className={thR}>Busiest Najaf day <span className="font-normal text-stone-500">/ {settings.limits.NAJAF}</span></th>
                <th className={thR}>Busiest Karbala day <span className="font-normal text-stone-500">/ {settings.limits.KARBALA}</span></th>
                <th className={thR}>Requests changed</th><th className="px-3 py-2.5" />
              </tr></thead>
              <tbody>
                {compared.map(x => (
                  <tr key={x.key} className={`border-t border-stone-200 ${x.inUse ? 'bg-brand-50/50' : ''}`}>
                    <td className="pl-4 sm:pl-5 pr-3 py-3 min-w-[16rem]"><span className="font-semibold text-stone-950">{x.label}</span><span className="block text-[13px] text-stone-600">{x.hint}</span></td>
                    <td className="px-3 py-3 text-right tabular-nums text-stone-900">{x.faiz}</td>
                    <td className="px-3 py-3">{!x.items.length ? <span className={chip()}>None awaiting approval</span> : x.over.length ? <><span className={chip('bad')}>{overText(x.over)}</span>
                      <span className="block mt-1 text-[13px] text-stone-600 tabular-nums">{x.over.reduce((n, d) => n + d.after! - d.limit, 0)} pax over, all days together</span></> : <span className={chip('ok')}>Fits every day</span>}</td>
                    {(['NAJAF', 'KARBALA'] as const).map(c => <td key={c} className={`px-3 py-3 text-right tabular-nums ${(x[c] ?? 0) > settings.limits[c] ? 'font-semibold text-rose-700' : 'text-stone-900'}`}>{x[c] ?? '—'}</td>)}
                    <td className={`px-3 py-3 text-right tabular-nums ${x.changed ? 'text-amber-800 font-semibold' : 'text-stone-900'}`}>{x.changed}</td>
                    <td className="pl-3 pr-4 sm:pr-5 py-2 text-right whitespace-nowrap">
                      {x.inUse ? <span className={chip('info')}><CheckCircle2 className="w-3 h-3" />In use</span>
                        : <button type="button" className={`${btnSm.secondary} max-md:h-10`} disabled={busy || !x.items.length} aria-label={`Use ${x.label}`} onClick={() => { onItems(x.saved?.items ?? x.items); if (x.saved) setName(x.saved.name); }}>Use</button>}
                      {x.saved && <button type="button" className={`${iconBtn} ml-1 align-middle`} disabled={busy} aria-label={`Delete the saved plan ${x.label}`} title="Delete this saved plan" onClick={() => onDelete(x.saved!.name)}><Trash2 className="w-4 h-4" /></button>}
                    </td>
                  </tr>
                ))}
                {items.length > 0 && !options.list && <tr className="border-t border-stone-200"><td colSpan={7} className="px-4 sm:px-5 py-3 text-[13px] text-stone-600">
                  {options.error ? <span role="alert" className="text-rose-700">{options.error}</span> : <><Loader2 className="inline w-4 h-4 mr-2 animate-spin" />Working out the arrangements…</>}</td></tr>}
              </tbody>
            </table>
          </div>
          {options.list?.length === 1 && <p className="px-4 sm:px-5 py-3 text-[13px] text-stone-600 border-t border-stone-200">{over.length ? 'No other city order fits these Tour IDs better: change the dates or move pax to hotel below, or plan fewer together.' : 'No other city order places these Tour IDs better.'}</p>}
        </Card>
      )}

      {items.length > 0 && <>
        <Card title={`3. The plan · ${tours(items.length)}, ${faiz} Faiz pax`} right={over.length ? <span className={chip('bad')}>{overText(over)}</span> : <span className={chip('ok')}>Fits every day</span>}>
          <CardNote>Change the dates, swap the city order, or move pax between Faiz and hotel; everything recalculates at once. The last stay must end on the Iraq departure date, and each stay starts on the day the one before it ends.</CardNote>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className={thead}><tr>
                <th className={`${th} !pl-4 sm:!pl-5`}>Tour ID</th><th className={th}>Office · trip · nights</th>
                {DATE_FIELDS.map(([k, label], i) => <th key={k} className={`${th} !px-1.5 ${i === 0 ? '!pl-3' : ''}`}>{label}</th>)}
                <th className={th}>Faiz pax <span className="font-normal text-stone-500">· hotel</span></th><th className={th}>Check</th>
              </tr></thead>
              <tbody>{plans.map(p => {
                const t = p.tour;
                const item = items.find(i => i.id === t.id)!;
                const asked = proposed.get(t.id)!;
                const other = [1, 2].includes(p.segments.length) ? splitInOrder(tripStart(t), tripEnd(t), p.segments[0].city === 'KARBALA' ? 'NAJAF' : 'KARBALA') : [];
                const worst = p.over.reduce((m, o) => (!m || o.after - o.limit > m.after - m.limit ? o : m), p.over[0]);
                return (
                  <tr key={t.id} className="border-t border-stone-200 align-top">
                    <td className="pl-4 sm:pl-5 pr-3 py-3 whitespace-nowrap"><span className="font-semibold text-stone-950 tabular-nums">{tourLabel(t.ref)}</span><TourMarks plan={p} />
                      <span className="mt-1 -ml-2 flex">
                      <button type="button" className={iconBtn} disabled={busy || !other.length} title="Swap the city order" aria-label={`Swap the city order of ${t.ref}`} onClick={() => change(p, { segments: other })}><Repeat2 className="w-4 h-4" /></button>
                      <button type="button" className={iconBtn} disabled={busy || sameStays(asked.segments, item.segments)} title="Back to the requested or proposed dates" aria-label={`Back to the requested or proposed dates of ${t.ref}`} onClick={() => change(p, { segments: asked.segments })}><RotateCcw className="w-4 h-4" /></button>
                      <button type="button" className={iconBtn} disabled={busy} title="Take out of the plan" aria-label={`Take ${t.ref} out of the plan`} onClick={() => remove(new Set([t.id]))}><X className="w-4 h-4" /></button>
                      </span></td>
                    <td className="px-3 py-3 max-w-[200px] text-[13px] text-stone-600 tabular-nums whitespace-nowrap"><span className="block truncate text-sm text-stone-800" title={t.office}>{t.office || '—'}</span>
                      <span className="block">{fmtDay(tripStart(t))} → {fmtDay(tripEnd(t))}</span>
                      {p.segments.map((x, i) => <span key={i} className="block">{CITY_NAME[x.city]} <span className="font-semibold text-stone-950">{nightsOf(x) > 0 ? nightsOf(x) : '—'}</span> night{nightsOf(x) === 1 ? '' : 's'}</span>)}</td>
                    <DateCells plan={p} busy={busy} onDates={segments => segments && change(p, { segments })} onSave={() => {}} />
                    <td className="px-3 py-2 whitespace-nowrap text-[13px] text-stone-600 tabular-nums">
                      <input type="number" min={0} max={t.paxTotal} value={item.paxFaiz} aria-label={`Faiz pax for ${t.ref}`} disabled={busy || t.option === 1} className={`${fieldSm} !w-[3.75rem] tabular-nums`}
                        onChange={e => { const n = Math.max(0, Math.min(t.paxTotal, Math.round(Number(e.target.value)) || 0)); change(p, { paxFaiz: n, paxHotel: t.paxTotal - n }); }} /> · {item.paxHotel}
                      {p.nkerpPax && <span className="block text-xs text-amber-800">NKERP has {p.nkerpPax.faiz} · {p.nkerpPax.hotel}</span>}</td>
                    <td className="px-3 py-3 text-[13px] leading-snug min-w-[10rem]">
                      {p.blockers.length ? <span className={chip('wait')}>Cannot be approved yet</span> : p.over.length ? <span className={chip('bad')}>Over the limit</span>
                        : item.paxFaiz ? <span className={chip('ok')}>Fits</span> : <span className={chip()}>Hotel: no Faiz places</span>}
                      {p.blockers.map(x => <span key={x} className="block mt-1 text-amber-800">{x}</span>)}
                      {worst && <span className="block mt-1 text-rose-700 tabular-nums">{CITY_NAME[worst.city]} {fmtDay(worst.date)}: {worst.after} / {worst.limit}{p.over.length > 1 ? `, and ${p.over.length - 1} more` : ''}</span>}
                      {requestChanged(asked, item) && <span className="block mt-1 text-amber-800">{asked.source === 'edited' ? 'Saved dates' : asked.source === 'previous' ? 'Approved before' : 'Asked for'}: {fmtSegments(asked.segments)}</span>}
                      {p.confirm.length > 0 && <span className="block mt-1 text-amber-800" title={p.confirm.join(' ')}>The chat dates were interpreted: check the chat box.</span>}
                      {item.modifiedOn !== t.modifiedOn && <span className="block mt-1 text-amber-800">NKERP changed this Tour ID after it was planned: check its dates and pax.</span>}
                    </td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        </Card>

        <Card title="4. Daily capacity with this plan (Faiz pax)">
          <CardNote><span className="font-semibold text-stone-800">Approved now</span> is NKERP's count at the last read. <span className="font-semibold text-stone-800">After</span> adds this plan (a re-approval replaces what it held). <span className="font-semibold text-stone-800">Others waiting</span> are new Tour IDs awaiting approval that are not in this plan; they are not counted in After. Transfer days count in both cities.
            {unread.length > 0 && <span className="block mt-1 text-amber-800">NKERP's count was not read for {fmtDay(unread[0].date)}{unread.length > 1 ? ' and other days' : ''} (shown as —), so the plan is not checked on those days.</span>}</CardNote>
          <div className="overflow-auto max-h-[520px]">
            <table className="min-w-full text-[13px]">
              <thead className={`${thead} sticky top-0`}>
                <tr><th rowSpan={2} className={`${th} !px-4 sm:!px-5 align-bottom`}>Date</th>
                  {(['NAJAF', 'KARBALA'] as City[]).map(c => <th key={c} colSpan={5} className="text-center font-semibold px-3 pt-2.5 pb-1 border-l border-stone-200 text-stone-800 tabular-nums">{CITY_NAME[c]} <span className="font-normal text-stone-500">limit {settings.limits[c]}</span></th>)}</tr>
                <tr>{(['NAJAF', 'KARBALA'] as City[]).flatMap(c => ['Approved now', 'This plan', 'After', 'Free', 'Others waiting'].map((h, i) => <th key={c + h} className={`text-right font-medium px-3 pb-2 whitespace-nowrap ${i === 0 ? 'border-l border-stone-200' : ''}`}>{h}</th>))}</tr>
              </thead>
              <tbody>{[...new Set(days.map(d => d.date))].map(date => (
                <tr key={date} className="border-t border-stone-200 hover:bg-stone-50">
                  <td className="px-4 sm:px-5 py-2 whitespace-nowrap text-stone-800 tabular-nums">{fmtDay(date)}</td>
                  {(['NAJAF', 'KARBALA'] as City[]).flatMap(c => {
                    const d = days.find(x => x.date === date && x.city === c)!;
                    const free = d.after === null ? undefined : d.limit - d.after;
                    return [d.now, d.plan, d.after, free, d.waiting].map((v, i) => (
                      <td key={c + i} className={`px-3 py-2 text-right tabular-nums ${i === 0 ? 'border-l border-stone-200' : ''} ${i === 2 ? 'font-semibold text-stone-950' : i === 3 ? freeTone(free, d.limit) : i === 4 ? 'text-stone-500' : 'text-stone-700'}`}>{v ?? '—'}</td>
                    ));
                  })}
                </tr>
              ))}</tbody>
            </table>
          </div>
        </Card>

        <Card title="5. Keep or approve this plan">
          <div className="px-4 sm:px-5 py-4 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); onSave(name.trim(), items); }}>
              <label className="block"><span className={fieldLabel}>Plan name</span>
                <input value={name} onChange={e => setName(e.target.value)} maxLength={80} placeholder="For example: 12 Dec arrivals, Najaf first" className={`${field} sm:!w-80`} /></label>
              <button type="submit" className={btn.secondary} disabled={busy || !name.trim()}><Save className="w-4 h-4 text-brand-700" />{exists ? 'Replace saved plan' : 'Save plan'}</button>
            </form>
            <div className="lg:text-right">
              <button type="button" className={`${btn.primary} max-md:w-full`} disabled={busy || !ready.length} onClick={() => onApprove(ready)}><Send className="w-4 h-4" />Approve this plan in NKERP ({ready.length})</button>
              <p className="mt-1.5 text-[13px] text-stone-600">{ready.length < items.length && <span className="text-amber-800">{tours(items.length - ready.length)} cannot be approved yet and would be left out. </span>}You confirm the list before anything is sent.</p>
            </div>
          </div>
        </Card>
      </>}
    </div>
  );
};

// ------------------------------------------------------------------------------------------------ view

export const ApprovalsView: React.FC = () => {
  const [state, setState] = useState<ApprovalState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [section, setSection] = useState<Section>('proposal');
  const [expanded, setExpanded] = useState<number | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Segment[]>>({});
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [filters, setFilters] = useState<ListFilters>(NO_FILTERS);
  const [passengersOf, setPassengersOf] = useState<ApprovalTour | null>(null);
  const [sendBack, setSendBack] = useState<ApprovalTour | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [batch, setBatch] = useState<{ total: number; done: number; results: { ref: string; state: string; message?: string }[] } | null>(null);
  const [settingsDraft, setSettingsDraft] = useState<ApprovalSettings | null>(null);
  const [followUps, setFollowUps] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [accDrafts, setAccDrafts] = useState<Record<string, PaxSplit>>({});
  // Tour IDs edited in the Awaiting list stay there while you work on them, even once they become ready.
  const [stay, setStay] = useState<Set<number>>(new Set());
  const [picks, setPicks] = useState<Record<string, ApplicantPick>>({});
  /** The What-If plan being worked on: kept apart from the lists' own dates and drafts. */
  const [whatIf, setWhatIf] = useState<WhatIfItem[]>([]);
  const [approvedBusy, setApprovedBusy] = useState<'search' | number | null>(null);
  // The approver's name for the change history: kept in this browser only.
  const [adminName, setAdminName] = useState(() => { try { return localStorage.getItem('approvals-admin-name') ?? ''; } catch { return ''; } });
  useEffect(() => { try { localStorage.setItem('approvals-admin-name', adminName); } catch { /* private window */ } }, [adminName]);
  const by = adminName.trim() || undefined;
  const autoRefreshed = useRef(false);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    try { setState(await refreshApprovals()); }
    catch (e) { setError(e instanceof Error ? e.message : 'NKERP could not be read.'); }
    finally { setRefreshing(false); }
  }, []);

  useEffect(() => {
    loadApprovals().then(s => {
      setState(s);
      const age = s.snapshot.collectedAt ? Date.now() - Date.parse(s.snapshot.collectedAt) : Infinity;
      if (age > 15 * 60_000 && !autoRefreshed.current) { autoRefreshed.current = true; void refresh(); }
    }, e => setError(e instanceof Error ? e.message : 'The approvals could not be loaded.'));
  }, [refresh]);
  useEffect(() => { if (state) setSettingsDraft(state.settings); }, [state?.settings]);

  const opened = useMemo(() => Object.values(state?.approved?.open ?? {}).sort((a, b) => b.readAt.localeCompare(a.readAt)), [state?.approved?.open]);
  /** The planner's records with the approver's unsaved dates and accommodation in them, so the plan recalculates at once. */
  const draftRecords = useMemo(() => {
    if (!state) return {};
    const tours = [...state.snapshot.tours, ...Object.values(state.approved?.open ?? {}).map(o => o.tour)];
    return overlayRecords(state.records, tours, drafts, accDrafts);
  }, [state, drafts, accDrafts]);
  const plan = useMemo(() => state ? planApprovals(state.snapshot, draftRecords, settingsDraft ?? state.settings) : null, [state, draftRecords, settingsDraft]);
  // Approved Tour IDs opened for a change, planned with the queues: their old stays come out and the new ones go in.
  const approvedPlans = useMemo(() => {
    if (!state || !opened.length) return [] as TourPlan[];
    const records: Record<string, ApprovalRecord> = { ...draftRecords };
    for (const o of opened) { const r = records[String(o.tour.id)]; if (r) records[String(o.tour.id)] = { ...r, approval: undefined }; }
    const inQueue = new Set(state.snapshot.tours.map(t => t.id));
    const snap = { ...state.snapshot, tours: [...state.snapshot.tours, ...opened.map(o => o.tour).filter(t => !inQueue.has(t.id))] };
    return planApprovals(snap, records, settingsDraft ?? state.settings).plans.filter(p => p.tour.approvedEdit);
  }, [state, opened, draftRecords, settingsDraft]);

  const lists = useMemo(() => {
    const plans = plan?.plans ?? [];
    return {
      proposal: plans.filter(p => !p.tour.reapproval && p.recommendation === 'approve').concat(plans.filter(p => p.tour.reapproval && p.recommendation === 'approve')),
      reapproval: plans.filter(p => p.tour.reapproval),
      awaiting: plans.filter(p => p.category === 'awaiting' || (stay.has(p.tour.id) && p.category === 'ready')),
      pending: plans.filter(p => p.category === 'pending-submission').sort((a, b) => a.submission.daysToArrival - b.submission.daysToArrival),
      remaining: plans.filter(p => !inProposal(p)),
      whatif: plans.filter(p => p.recommendation !== 'done'),
      all: plans,
    };
  }, [plan, stay]);

  const persistEdit = async (p: TourPlan, segments: Segment[] | null, confirmed = false) => {
    setBusy(true);
    try {
      setState(await saveApprovalEdit(p.tour.id, segments, p.tour.modifiedOn, by, confirmed));
      setDrafts(d => { const n = { ...d }; delete n[String(p.tour.id)]; return n; });
      if (confirmed) setNotice(`Dates confirmed for ${p.tour.ref}: ${fmtSegments(segments ?? [])}.`);
    } catch (e) { setError(e instanceof Error ? e.message : 'The dates could not be saved.'); }
    finally { setBusy(false); }
  };
  const setDraft = (p: TourPlan, segments: Segment[] | undefined) =>
    setDrafts(d => { const n = { ...d }; if (segments) n[String(p.tour.id)] = segments; else delete n[String(p.tour.id)]; return n; });
  const persistAcc = async (p: TourPlan, v: PaxSplit | null) => {
    setBusy(true);
    try {
      setState(await saveApprovalAccommodation(p.tour.id, v ? v.faiz : null, v ? v.hotel : null, by));
      setAccDrafts(d => { const n = { ...d }; delete n[String(p.tour.id)]; return n; });
      setPicks(x => { const n = { ...x }; delete n[String(p.tour.id)]; return n; });
    } catch (e) { setError(e instanceof Error ? e.message : 'The accommodation could not be saved.'); }
    finally { setBusy(false); }
  };
  /** Read the applicants and NKERP's rule; preselect who keeps or gets Faiz accommodation. */
  const loadPick = async (p: TourPlan): Promise<ApplicantPick> => {
    const id = String(p.tour.id);
    setPicks(x => ({ ...x, [id]: { ...(x[id] ?? { chosen: [], forFaiz: p.tour.paxFaiz }), loading: true, error: undefined } }));
    try {
      const r = await loadApplicants(p.tour.id, p.tour.paxFaiz);
      const counted = r.applicants.filter(a => a.counted);
      // Everyone, nobody, or those already marked Faiz first: the approver adjusts the rest.
      const chosen = p.tour.paxFaiz === 0 ? [] : p.tour.paxFaiz >= counted.length ? r.applicants.map(a => a.id)
        : [...counted.filter(a => a.faiz), ...counted.filter(a => !a.faiz)].slice(0, p.tour.paxFaiz).map(a => a.id);
      const pick: ApplicantPick = { loading: false, list: r.applicants, mustMatch: r.mustMatch, chosen, forFaiz: p.tour.paxFaiz };
      setPicks(x => ({ ...x, [id]: pick }));
      return pick;
    } catch (e) {
      const pick: ApplicantPick = { loading: false, error: e instanceof Error ? e.message : 'The applicants could not be read.', chosen: [], forFaiz: p.tour.paxFaiz };
      setPicks(x => ({ ...x, [id]: pick }));
      return pick;
    }
  };
  /** The applicants chosen for Faiz accommodation to send with the approval, when NKERP needs them. */
  const faizApplicantsFor = async (p: TourPlan): Promise<number[] | undefined> => {
    if (!p.nkerpPax) return undefined;
    let pick = picks[String(p.tour.id)];
    if (!pick?.list || pick.forFaiz !== p.tour.paxFaiz) pick = await loadPick(p);
    if (pick.error) throw new Error(pick.error);
    return pick.mustMatch ? pick.chosen : undefined;
  };
  const review = async (p: TourPlan, reviewed: boolean) => {
    setBusy(true);
    try { setState(await saveApprovalReview(p.tour.id, reviewed)); }
    catch (e) { setError(e instanceof Error ? e.message : 'The review could not be saved.'); }
    finally { setBusy(false); }
  };

  const sendChat = async (p: TourPlan, text: string) => {
    try {
      const r = await sendChatToNkerp(p.tour.id, text, by);
      setState(r);
      setNotice(r.visible === false ? `Sent to the NKERP chat box of ${p.tour.ref}; NKERP's list does not show it yet. Reload the chat in a minute.` : `Sent to the NKERP chat box of ${p.tour.ref}.`);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The message could not be sent.');
      try { setState(await loadApprovals()); } catch { /* keep the current view */ }
      return false;
    }
  };
  const reloadChat = async (p: TourPlan) => {
    try { setState(await reloadTourChat(p.tour.id)); }
    catch (e) { setError(e instanceof Error ? e.message : 'The chat could not be read.'); }
  };

  /** Send one approval per Tour ID. A What-If plan's dates and pax are saved with each Tour ID first, as if entered in the lists. */
  const sendApprovals = async (items: TourPlan[], fromWhatIf = false) => {
    setBusy(true);
    setBatch({ total: items.length, done: 0, results: [] });
    for (const p of items) {
      let result: { ref: string; state: string; message?: string };
      try {
        const id = String(p.tour.id);
        const planned = fromWhatIf ? whatIfChanges(p, state!.snapshot.tours.find(t => t.id === p.tour.id)!, state!.records[id]) : null;
        // Dates typed in the list (or set in the plan) are saved with the Tour ID's history before they are sent.
        const dates = planned ? planned.segments : drafts[id];
        if (dates) setState(await saveApprovalEdit(p.tour.id, dates, p.tour.modifiedOn, by));
        if (dates || planned) setDrafts(d => { const n = { ...d }; delete n[id]; return n; });
        if (planned) {
          if (planned.pax) setState(await saveApprovalAccommodation(p.tour.id, planned.pax.faiz, planned.pax.hotel, by));
          setAccDrafts(d => { const n = { ...d }; delete n[id]; return n; });
        } else if (accDrafts[id]) throw new Error('Save the accommodation change first.');
        const faizApplicants = await faizApplicantsFor(p);
        const s = await approveInNkerp(p.tour.id, p.segments, p.tour.modifiedOn, by, faizApplicants);
        setState(s);
        result = { ref: p.tour.ref, state: s.record.approval?.state ?? 'unknown', message: s.record.approval?.message };
      } catch (e) {
        result = { ref: p.tour.ref, state: 'not sent', message: e instanceof Error ? e.message : 'Failed' };
      }
      setBatch(b => b && { ...b, done: b.done + 1, results: [...b.results, result] });
    }
    setSelected(new Set());
    setBusy(false);
  };
  const askReapprove = (p: TourPlan) => {
    const o = state?.approved?.open[String(p.tour.id)];
    if (!o) return;
    const warnings = approvalWarnings(p).filter(w => !/^Re-approval:/.test(w));
    setConfirm({
      title: `Re-approve ${p.tour.ref} in NKERP?`,
      action: 'Re-approve in NKERP',
      deallocation: true,
      body: <>
        <p>Once NKERP confirms deallocation and returns this Tour ID to its queue, the app will approve the new dates and pax.</p>
        <ul className="rounded-lg bg-stone-50 ring-1 ring-inset ring-stone-200 divide-y divide-stone-200 text-[13px] leading-relaxed">
          <li className="px-3.5 py-2"><span className="text-stone-500">Approved now: </span>{fmtSegments(o.segments)} · {paxText({ paxFaiz: p.nkerpPax?.faiz ?? p.tour.paxFaiz, paxHotel: p.nkerpPax?.hotel ?? p.tour.paxHotel })}</li>
          <li className="px-3.5 py-2"><span className="text-stone-500">New: </span><span className="font-semibold text-stone-950">{fmtSegments(p.segments)} · {paxText(p.tour)}</span></li>
        </ul>
        {warnings.length > 0 && <ul className="space-y-0.5 text-[13px] text-amber-800">{warnings.map((w, i) => <li key={i} className="flex gap-1.5"><AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />{w}</li>)}</ul>}
        <p className="text-[13px] text-stone-600">Each step is sent once. If NKERP refuses a step or does not answer, the rest is not sent and the Tour ID's history says where it stopped. Recorded as changed by <span className="font-semibold text-stone-900">{by || 'name not given'}</span>.</p>
      </>,
      onConfirm: async () => {
        setBusy(true);
        setError(null);
        setNotice(null);
        try {
          const faizApplicants = await faizApplicantsFor(p);
          const r = await reapproveApprovedTour(p.tour.id, p.segments, p.tour.modifiedOn, by, faizApplicants);
          setState(r);
          checkReopen(r.record);
          const last = r.record.revisions?.[r.record.revisions.length - 1];
          setNotice(`${p.tour.ref}: ${last?.latestStatus ?? 'sent'}${last?.note ? ` · ${last.note}` : ''}`);
        } catch (e) { setError(e instanceof Error ? e.message : 'The Tour ID could not be re-approved.'); }
        finally { setBusy(false); }
      },
    });
  };
  const askApprove = (items: TourPlan[], fromWhatIf = false) => {
    const faiz = items.reduce((s, p) => s + p.tour.paxFaiz, 0);
    const warned = items.map(p => ({ p, warnings: approvalWarnings(p) }));
    const withWarnings = warned.filter(x => x.warnings.length).length;
    setConfirm({
      title: items.length === 1 ? `Approve ${items[0].tour.ref} in NKERP?` : `Approve ${items.length} Tour IDs in NKERP?`,
      action: items.length === 1 ? 'Approve in NKERP' : `Approve ${items.length} in NKERP`,
      body: <>
        <p>{fromWhatIf && 'This approves your What-If plan: the dates and pax below are saved with each Tour ID, then sent. '}Each Tour ID is sent once, with these city stays. A result that does not come back is never sent again automatically.</p>
        <ul className="max-h-72 overflow-y-auto rounded-lg bg-stone-50 ring-1 ring-inset ring-stone-200 divide-y divide-stone-200 text-[13px] leading-relaxed">
          {warned.map(({ p, warnings }) => <li key={p.tour.id} className="px-3.5 py-2"><span className="font-semibold text-stone-950 tabular-nums">{p.tour.ref}</span> · {p.tour.office} · {p.tour.paxFaiz} Faiz / {p.tour.paxHotel} hotel<br />{fmtSegments(p.segments)}{p.tour.reapproval ? ' · re-approval' : ''}{p.category === 'awaiting' ? ' · awaiting' : ''}
            {warnings.length > 0 && <ul className="mt-1 space-y-0.5 text-amber-800">{warnings.map((w, i) => <li key={i} className="flex gap-1.5"><AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />{w}</li>)}</ul>}</li>)}
        </ul>
        <p className="text-[13px] text-stone-600 tabular-nums">{faiz} Faiz pax in total.</p>
        {fromWhatIf && items.some(p => p.nkerpPax && p.tour.paxFaiz > 0 && p.tour.paxHotel > 0) && <p className="flex gap-2 text-amber-800"><AlertTriangle className="w-4 h-4 mt-1 shrink-0" />Part of a group moves between Faiz and hotel. If NKERP asks which applicants get Faiz accommodation, those already marked Faiz are taken first. To choose them yourself, leave that Tour ID out and approve it from its own list.</p>}
        {withWarnings > 0 && <p className="flex gap-2 text-amber-800"><AlertTriangle className="w-4 h-4 mt-1 shrink-0" />{withWarnings} of these carry warnings (above). They do not block approval; approving them is your decision.</p>}
        <p className="text-[13px] text-stone-600">Recorded as approved by <span className="font-semibold text-stone-900">{by || 'name not given'}</span>{by ? '' : ' (enter your name under Planning settings)'}.</p>
      </>,
      onConfirm: () => void sendApprovals(items, fromWhatIf),
    });
  };

  const saveWhatIf = async (name: string, items: WhatIfItem[] | null) => {
    setBusy(true);
    try {
      setState(await saveWhatIfPlan(name, items, by));
      setNotice(items ? `What-If plan "${name}" saved. Nothing was sent to NKERP.` : `What-If plan "${name}" deleted.`);
    } catch (e) { setError(e instanceof Error ? e.message : 'The plan could not be saved.'); }
    finally { setBusy(false); }
  };

  const saveSettings = async (next: ApprovalSettings) => {
    setSettingsDraft(next);
    try { setState(await saveApprovalSettings(next)); }
    catch (e) { setError(e instanceof Error ? e.message : 'Settings could not be saved.'); }
  };

  const detail = (p: TourPlan) => {
    const id = String(p.tour.id);
    const approvedOpen = p.tour.approvedEdit ? state?.approved?.open[id] : undefined;
    return (
      <TourDetail plan={p} draft={drafts[id]} busy={busy} approved={approvedOpen ? { segments: approvedOpen.segments } : undefined}
        onDraft={segments => setDraft(p, segments)}
        onSave={(segments, confirmed) => persistEdit(p, segments, confirmed)} onReview={reviewed => review(p, reviewed)}
        onApprove={() => (approvedOpen ? askReapprove(p) : askApprove([p]))}
        onSendChat={text => sendChat(p, text)} onReloadChat={() => reloadChat(p)}
        accDraft={accDrafts[id]} onAccDraft={v => setAccDrafts(d => { const n = { ...d }; if (v) n[id] = v; else delete n[id]; return n; })}
        onSaveAcc={v => persistAcc(p, v)} pick={picks[id]} onLoadApplicants={() => void loadPick(p)}
        onPick={ids => setPicks(x => ({ ...x, [id]: { ...(x[id] ?? { loading: false, forFaiz: p.tour.paxFaiz }), chosen: ids } }))} />
    );
  };
  const dateColumns = { drafts, busy, onDates: (p: TourPlan, segs: Segment[] | undefined) => {
    if (section === 'awaiting') setStay(x => (x.has(p.tour.id) ? x : new Set(x).add(p.tour.id)));
    setDraft(p, segs);
  }, onSave: (p: TourPlan) => void persistEdit(p, drafts[String(p.tour.id)] ?? null) };
  const searchApproved = async (fresh: boolean) => {
    setApprovedBusy('search');
    try { setState(await searchApprovedTours(fresh)); }
    catch (e) { setError(e instanceof Error ? e.message : 'NKERP\'s approved Tour IDs could not be read.'); }
    finally { setApprovedBusy(null); }
  };
  const openApproved = async (id: number) => {
    setApprovedBusy(id);
    try { setState(await openApprovedTour(id)); setExpanded(id); }
    catch (e) { setError(e instanceof Error ? e.message : 'The Tour ID could not be opened.'); }
    finally { setApprovedBusy(null); }
  };

  const sendForReapproval = async (t: ApprovalTour, remark: string) => {
    setError(null);
    setNotice(null);
    const r = await sendTourForReapproval(t.id, remark, by);
    setState(r);
    checkReopen(r.record);
    setNotice(`NKERP confirmed all rooms and Ziyarat schedules are clear for ${t.ref}. It is now under Re-approvals. Portal rooms are unchanged.`);
  };

  if (!state || !plan) {
    return (
      <div className="py-16 text-center text-sm text-stone-600">
        {error ? <p role="alert" className="text-rose-700">{error}</p> : <><Loader2 className="w-5 h-5 animate-spin inline mr-2" />Loading approvals…</>}
      </div>
    );
  }
  const c = plan.counts;
  const s = settingsDraft ?? state.settings;
  const reasons = CHANGE_CATEGORIES.map(cat => ({ cat, n: lists.reapproval.filter(p => p.changes.some(x => x.category === cat)).length })).filter(x => x.n);
  // One selection across every list (ready, re-approvals, awaiting, pending submission); only approvable Tour IDs count.
  const selectedPlans = plan.plans.filter(p => p.approvable && selected.has(p.tour.id));
  const toggle = (id: number) => setSelected(sel => { const n = new Set(sel); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const toggleAll = (ids: number[], on: boolean) => setSelected(sel => { const n = new Set(sel); for (const id of ids) { if (on) n.add(id); else n.delete(id); } return n; });
  const approveSelected = (
    <button type="button" className={`${btn.primary} max-md:w-full`} disabled={busy || !selectedPlans.length} onClick={() => askApprove(selectedPlans)}>
      <Send className="w-4 h-4" />Approve selected ({selectedPlans.length})</button>
  );
  const tiles: { label: string; value: number; tone: string; go: Section; hint: string }[] = [
    { label: 'New approvals', value: c.newApprovals, tone: 'text-stone-950', go: 'all', hint: 'Awaiting first approval' },
    { label: 'Re-approval pending', value: c.reapprovalPending, tone: c.reapprovalPending ? 'text-amber-700' : 'text-stone-950', go: 'reapproval', hint: 'Submitted again' },
    { label: 'Re-approval reviewed', value: c.reapprovalReviewed, tone: 'text-stone-950', go: 'reapproval', hint: 'Changes checked' },
    { label: 'Re-approved', value: c.reApproved, tone: 'text-stone-950', go: 'reapproval', hint: 'From this planner' },
    { label: 'Ready to approve', value: c.ready, tone: c.ready ? 'text-emerald-700' : 'text-stone-950', go: 'proposal', hint: 'Submitted, fits capacity' },
    { label: 'Awaiting', value: c.awaiting, tone: 'text-stone-950', go: 'awaiting', hint: 'Can be selected and approved' },
    { label: 'Follow up now', value: c.urgent, tone: c.urgent ? 'text-rose-700' : 'text-stone-950', go: 'pending', hint: `Dustbin sign inside ${s.cutoffDays} days` },
    { label: 'Itinerary not saved', value: c.itineraryMissing, tone: c.itineraryMissing ? 'text-rose-700' : 'text-stone-950', go: 'awaiting', hint: 'Fly mark not red: blocked' },
  ];
  const sectionLabel = (id: Section) => SECTIONS.find(x => x.id === id)?.label ?? '';
  // The open list, its filters and its rows. A status the open list does not have is not applied (the box shows "Any status").
  const approvedTours = state.approved?.tours ?? [];
  const planList: TourPlan[] | null = section in lists ? lists[section as keyof typeof lists] : null;
  const rows = planList?.map(planRow) ?? (section === 'approved' ? approvedTours.map(approvedRow) : []);
  const present = new Set(rows.flatMap(r => [r.status, r.next]));
  const statuses = [{ label: 'Approval status', options: APPROVAL_STATUSES.filter(x => present.has(x)) as string[] },
    { label: 'Next step', options: Object.values(REC_STYLE).map(x => x.label).filter(x => present.has(x) && !(APPROVAL_STATUSES as readonly string[]).includes(x)) }].filter(g => g.options.length > 1);
  const active = statuses.some(g => g.options.includes(filters.status)) ? filters : { ...filters, status: '' };
  const shown = planList ? listTours(planList, active, planRow, plan.today) : [];
  const shownApproved = section === 'approved' ? listTours(approvedTours, active, approvedRow, plan.today) : [];
  const offices = [...new Set([...plan.plans.map(p => p.tour.office), ...approvedTours.map(t => t.office)])].filter(Boolean).sort((a, b) => a.localeCompare(b));
  const none = (text: string) => (isFiltered(active) ? 'No Tour ID matches these filters.' : text);
  const numField = `${fieldSm} max-md:h-10 w-[4.5rem] tabular-nums`;
  const unit = 'text-[13px] text-stone-600';

  return (
    <div className="space-y-6">
      <PageHeader title="Tour approvals"
        description="Nizam approvals for Najaf and Karbala from NKERP's Tour Admin queues: exact chat dates, whole-tour capacity planning, re-approval checks and the submission cut-off."
        meta={<p className="text-[13px] text-stone-600 tabular-nums">Read from NKERP {ago(state.snapshot.collectedAt)}{state.snapshot.window ? ` · arrivals ${fmtDay(state.snapshot.window.from)}–${fmtDay(state.snapshot.window.to, true)} plus every re-approval` : ''}{state.snapshot.errors.length ? ` · ${state.snapshot.errors.length} read problem${state.snapshot.errors.length === 1 ? '' : 's'}` : ''}</p>}
        actions={<>
          <button type="button" className={btn.secondary} onClick={() => setExporting(true)} title="Download the Tour IDs awaiting approval as Excel or PDF for Idara officials">
            <Download className="w-4 h-4" />Export awaiting ({awaitingApproval(plan).length})</button>
          <button type="button" className={btn.secondary} onClick={refresh} disabled={refreshing}>
            {refreshing ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}{refreshing ? 'Reading NKERP…' : 'Refresh from NKERP'}</button>
        </>} />

      {exporting && <ApprovalExportDialog plan={plan} readAt={state.snapshot.collectedAt} preparedBy={by} preselect={selected} onClose={() => setExporting(false)}
        onSaveRemarks={async (id, text) => { setState(await saveApprovalRemarks(id, text, by)); }} />}

      {error && (
        <div role="alert" className="rounded-xl bg-rose-50 ring-1 ring-inset ring-rose-200 pl-4 pr-2 py-2 text-sm text-rose-700 flex items-center gap-2.5">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span className="min-w-0 flex-1 py-1 break-words">{error}</span>
          <button type="button" className="shrink-0 w-9 h-9 max-md:w-10 max-md:h-10 rounded-lg flex items-center justify-center hover:bg-rose-100 cursor-pointer" onClick={() => setError(null)} aria-label="Dismiss"><X className="w-4 h-4" /></button>
        </div>
      )}

      {notice && (
        <div role="status" className="rounded-xl bg-emerald-50 ring-1 ring-inset ring-emerald-200 pl-4 pr-2 py-2 text-sm text-emerald-900 flex items-center gap-2.5">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span className="min-w-0 flex-1 py-1 break-words">{notice}</span>
          <button type="button" className="shrink-0 w-9 h-9 max-md:w-10 max-md:h-10 rounded-lg flex items-center justify-center hover:bg-emerald-100 cursor-pointer" onClick={() => setNotice(null)} aria-label="Dismiss"><X className="w-4 h-4" /></button>
        </div>
      )}

      {c.urgent > 0 && (
        <button type="button" onClick={() => setSection('pending')} className="group w-full text-left rounded-xl bg-rose-50 ring-1 ring-inset ring-rose-200 px-4 py-3 hover:bg-rose-100/70 transition cursor-pointer flex items-center gap-3">
          <Flag className="w-4 h-4 shrink-0 text-rose-700" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-rose-800 tabular-nums">{c.urgent} Tour ID{c.urgent === 1 ? ' is' : 's are'} flagged for urgent follow-up: details still pending inside the {s.cutoffDays}-day cut-off</span>
            <span className="block text-[13px] text-rose-800 mt-0.5">Contact the Tour Operators from each Tour ID's NKERP chat box. You can still approve them if required.</span>
          </span>
          <span className="shrink-0 inline-flex items-center gap-1 text-[13px] font-medium text-rose-800"><span className="max-sm:hidden">Follow up</span><ChevronRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" /></span>
        </button>
      )}

      {lists.reapproval.length > 0 && (
        <button type="button" onClick={() => setSection('reapproval')} className="group w-full text-left rounded-xl bg-amber-50 ring-1 ring-inset ring-amber-200 px-4 py-3 hover:bg-amber-100/70 transition cursor-pointer flex items-center gap-3">
          <Repeat2 className="w-4 h-4 shrink-0 text-amber-700" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-amber-900 tabular-nums">{lists.reapproval.length} Tour ID{lists.reapproval.length === 1 ? ' has' : 's have'} come for re-approval and {lists.reapproval.length === 1 ? 'is' : 'are'} on your review list ({c.reapprovalPending} pending, {c.reapprovalReviewed} reviewed)</span>
            {reasons.length > 0 && <span className="block text-[13px] text-amber-800 mt-0.5 tabular-nums">{reasons.map(r => `${r.cat}: ${r.n}`).join(' · ')}</span>}
          </span>
          <span className="shrink-0 inline-flex items-center gap-1 text-[13px] font-medium text-amber-900"><span className="max-sm:hidden">Review</span><ChevronRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" /></span>
        </button>
      )}

      <section className={`${card} overflow-hidden`} aria-label="Approval counts">
        <div className="grid grid-cols-2 sm:grid-cols-4 2xl:grid-cols-8 gap-px bg-stone-200">
          {tiles.map(t => (
            <button key={t.label} type="button" onClick={() => setSection(t.go)} title={`Open ${sectionLabel(t.go)}`}
              className="group relative text-left bg-white px-4 py-3.5 hover:bg-stone-50 transition cursor-pointer">
              <ChevronRight className="absolute top-3.5 right-3 w-4 h-4 text-stone-300 transition group-hover:text-stone-600 group-hover:translate-x-0.5" />
              <span className={`block type-display text-[28px] leading-none tabular-nums ${t.tone}`}>{t.value}</span>
              <span className="block mt-2 text-[13px] font-medium text-stone-900">{t.label}</span>
              <span className="block text-xs text-stone-500">{t.hint}</span>
            </button>
          ))}
        </div>
      </section>

      {/* Planning settings: rarely changed, so the row stays quieter than the tabs and tables. */}
      <section className="rounded-xl bg-stone-50 ring-1 ring-inset ring-stone-200 px-4 sm:px-5 py-3.5" aria-label="Planning settings">
        <div className="flex flex-wrap items-end gap-x-6 gap-y-3.5">
          <div>
            <span className={fieldLabel}>Submission cut-off</span>
            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-lg bg-stone-200/70 p-0.5" role="group" aria-label="Cut-off presets">
                {[15, 30].map(d => <button key={d} type="button" aria-pressed={s.cutoffDays === d} onClick={() => void saveSettings({ ...s, cutoffDays: d })}
                  className={`h-8 max-md:h-10 px-3 rounded-md text-[13px] font-medium tabular-nums cursor-pointer transition ${s.cutoffDays === d ? 'bg-white text-stone-950 ring-1 ring-stone-300' : 'text-stone-600 hover:text-stone-950'}`}>{d} days</button>)}
              </div>
              <input type="number" min={1} max={120} value={s.cutoffDays} aria-label="Cut-off days"
                onChange={e => setSettingsDraft({ ...s, cutoffDays: Number(e.target.value) || s.cutoffDays })} onBlur={() => void saveSettings(s)}
                className={numField} />
              <span className={unit}>days</span>
            </div>
          </div>
          {(['NAJAF', 'KARBALA'] as City[]).map(city => (
            <label key={city} className="block"><span className={fieldLabel}>{CITY_NAME[city]} limit</span>
              <span className="flex items-center gap-2">
                <input type="number" min={1} value={s.limits[city]} onChange={e => setSettingsDraft({ ...s, limits: { ...s.limits, [city]: Number(e.target.value) || s.limits[city] } })}
                  onBlur={() => void saveSettings(s)} className={numField} />
                <span className={unit}>pax</span>
              </span>
            </label>
          ))}
          <label className="block"><span className={fieldLabel}>Buffer for unsubmitted tours</span>
            <span className="flex items-center gap-2"><input type="number" min={0} max={200} value={s.bufferPercent} onChange={e => setSettingsDraft({ ...s, bufferPercent: Number(e.target.value) })}
              onBlur={() => void saveSettings(s)} className={numField} /><span className={unit}>%</span></span></label>
          <label className="block"><span className={fieldLabel}>Plan arrivals ahead</span>
            <span className="flex items-center gap-2"><input type="number" min={7} max={120} value={s.horizonDays} onChange={e => setSettingsDraft({ ...s, horizonDays: Number(e.target.value) || s.horizonDays })}
              onBlur={() => void saveSettings(s)} className={numField} /><span className={unit}>days</span></span></label>
          <label className="block"><span className={fieldLabel}>Your name <span className="font-normal text-stone-500">(for the change history)</span></span>
            <input value={adminName} onChange={e => setAdminName(e.target.value)} maxLength={80} placeholder="Approver's name" className={`${fieldSm} max-md:h-10 w-48`} /></label>
        </div>
      </section>

      {/* Tabs */}
      <div className="border-b border-stone-300 overflow-x-auto overflow-y-hidden" role="tablist" aria-label="Approval lists">
        <div className="flex min-w-max gap-1 xl:max-[1639px]:gap-0">
          {SECTIONS.map(x => {
            const n = x.id === 'proposal' ? lists.proposal.length : x.id === 'reapproval' ? lists.reapproval.length : x.id === 'awaiting' ? lists.awaiting.length : x.id === 'pending' ? lists.pending.length : x.id === 'whatif' ? whatIf.length || null : x.id === 'all' ? lists.all.length : x.id === 'approved' ? approvedTours.length || null : null;
            const on = section === x.id;
            return (
              <button key={x.id} type="button" role="tab" aria-selected={on} onClick={() => setSection(x.id)}
                className={`relative h-11 px-2.5 xl:max-[1639px]:px-2 xl:max-[1535px]:text-[13px] text-sm whitespace-nowrap cursor-pointer transition inline-flex items-center gap-1.5 border-b-2 -mb-px ${on ? 'border-brand-700 text-stone-950 font-semibold' : 'border-transparent text-stone-600 font-medium hover:text-stone-950 hover:border-stone-300'}`}>
                {x.label}
                {n !== null && <span className={`min-w-5 h-5 px-1.5 rounded-full text-[11px] font-medium leading-5 text-center tabular-nums ${on ? 'bg-brand-50 text-brand-800' : 'bg-stone-200/70 text-stone-600'}`}>{n}</span>}
              </button>
            );
          })}
        </div>
      </div>

      {batch && (
        <div role="status" className={`${card} px-4 sm:px-5 py-4 text-sm`}>
          <div className="flex items-center justify-between gap-2">
            <p className="font-semibold text-stone-950 tabular-nums">{batch.done < batch.total ? <><Loader2 className="inline w-4 h-4 animate-spin mr-1.5" />Sending {batch.done + 1} of {batch.total}…</> : `Sent ${batch.total}: ${batch.results.filter(r => r.state === 'api_reported_approved').length} accepted, ${batch.results.filter(r => r.state === 'api_rejected' || r.state === 'not sent').length} refused, ${batch.results.filter(r => r.state === 'uncertain_no_retry').length} unknown`}</p>
            {batch.done === batch.total && <button type="button" className={`${modalClose} !mr-0`} onClick={() => setBatch(null)} aria-label="Close"><X className="w-4 h-4" /></button>}
          </div>
          <ul className="mt-2 max-h-40 overflow-y-auto text-[13px] leading-relaxed space-y-1">
            {batch.results.map((r, i) => <li key={i} className={`flex items-start gap-1.5 ${r.state === 'api_reported_approved' ? 'text-emerald-800' : r.state === 'uncertain_no_retry' ? 'text-amber-800' : 'text-rose-700'}`}>
              {r.state === 'api_reported_approved' ? <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" /> : <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />}<span><span className="font-semibold tabular-nums">{r.ref}</span>: {r.state === 'api_reported_approved' ? 'accepted' : r.state === 'uncertain_no_retry' ? 'no answer (check NKERP; not resent)' : r.message || r.state}</span></li>)}
          </ul>
        </div>
      )}

      {selectedPlans.length > 0 && section !== 'whatif' && (
        <div className={`${card} sticky top-2 z-20 px-4 sm:px-5 py-3 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between`} role="region" aria-label="Selected Tour IDs">
          <p className="text-sm text-stone-800 tabular-nums"><span className="font-semibold text-stone-950">{selectedPlans.length} selected</span> · {selectedPlans.reduce((n, p) => n + p.tour.paxFaiz, 0)} Faiz pax
            {(['ready', 'reapproval', 'awaiting', 'pending-submission'] as const).map(cat => {
              const n = selectedPlans.filter(p => p.category === cat).length;
              return n ? <span key={cat} className="text-stone-600"> · {n} {cat === 'ready' ? 'ready' : cat === 'reapproval' ? 're-approval' : cat === 'awaiting' ? 'awaiting' : 'pending submission'}</span> : null;
            })}</p>
          <div className="flex gap-2">
            <button type="button" className={btn.secondary} onClick={() => setSelected(new Set())}>Clear</button>
            <button type="button" className={btn.secondary} disabled={busy} title="Try arrangements for these Tour IDs before approving them"
              onClick={() => { setWhatIf(w => [...w, ...selectedPlans.filter(p => !w.some(i => i.id === p.tour.id)).map(itemOf)]); setSection('whatif'); }}><FlaskConical className="w-4 h-4" />Plan as What-If</button>
            {approveSelected}
          </div>
        </div>
      )}

      {(planList || section === 'approved') && <FilterBar filters={active} onChange={setFilters} offices={offices} statuses={statuses} shown={planList ? shown.length : shownApproved.length} total={rows.length} />}

      {section === 'proposal' && (
        <Card title={`Proposal · ${lists.proposal.length} Tour IDs ready (${lists.proposal.reduce((n, p) => n + p.tour.paxFaiz, 0)} Faiz pax)`}
          right={approveSelected}>
          <CardNote>Submitted (no dustbin), fly mark red, city stays resolved, and within the limits after keeping the buffer. Order: re-approvals, then Faiz Husaini offices, then the rest, by arrival. Open a Tour ID to check its chat and dates before approving. Awaiting, re-approval and pending-submission Tour IDs can be selected from their own lists too; the selection is shared.</CardNote>
          <TourTable plans={shown} selectable selected={selected} expanded={expanded} onExpand={setExpanded} renderDetail={detail}
            onToggle={toggle} onToggleAll={toggleAll} dates={dateColumns} onPassengers={setPassengersOf}
            empty={none('Nothing is ready to approve right now. Tour IDs appear here once they are submitted and fit the limits.')} />
        </Card>
      )}

      {section === 'reapproval' && (
        <Card title={`Re-approval review list · ${lists.reapproval.length}`} right={approveSelected}>
          <CardNote>Every Tour ID that comes for re-approval is flagged here for your review, with what changed since the previous approval (venue, subvenue, departure dates, hotel and Faiz accommodation). Marking it reviewed is optional: you can approve it once you have checked the changes. Only an unsaved itinerary (fly mark not red) blocks approval.</CardNote>
          <ReapprovalTable plans={shown} expanded={expanded} onExpand={setExpanded} renderDetail={detail} selected={selected} onToggle={toggle} onPassengers={setPassengersOf}
            empty={none('No Tour ID has come for re-approval. Tours submitted again after an approval appear here with what changed.')} />
        </Card>
      )}

      {section === 'awaiting' && (
        <Card title={`Submitted, awaiting approval · ${lists.awaiting.length}`} right={approveSelected}>
          <CardNote>Complete submissions held back: over capacity, dates the AI read from the chat that need your confirmation, missing chat dates, itinerary not saved, or something to resolve. The reason shows on each row. Edit the Karbala and Najaf dates in the row (the plan and capacity recalculate at once), tick the Tour IDs and approve them together. Awaiting status does not stop approval. Only Tour IDs whose itinerary is not saved (fly mark not red), or that NKERP cannot take from the planner, cannot be selected; a hotel tour becomes selectable once its dates are entered.</CardNote>
          <TourTable plans={shown} selectable selected={selected} onToggle={toggle} onToggleAll={toggleAll} expanded={expanded} onExpand={setExpanded} renderDetail={detail} dates={dateColumns} onPassengers={setPassengersOf} empty={none('Nothing is waiting.')} />
        </Card>
      )}

      {section === 'pending' && (
        <Card title={`Pending submission (dustbin sign) · ${lists.pending.length}`}
          right={<><button type="button" className={`${btn.secondary} max-md:w-full`} onClick={() => setFollowUps(true)}><MessageSquare className="w-4 h-4" />WhatsApp follow-ups ({plan.plans.filter(needsFollowUp).length})</button>{approveSelected}</>}>
          <CardNote><span className="font-semibold text-stone-800 tabular-nums">Cut-off: {s.cutoffDays} days before arrival.</span> Outside the cut-off: wait for the Tour Operator. Inside it: the Tour ID is flagged for urgent follow-up; contact the Tour Operator from its NKERP chat box (or WhatsApp) until the dustbin sign disappears. The dustbin sign is a warning, not a restriction: you can still select and approve a Tour ID if required. Once it disappears the Tour ID moves to the normal approval lists. Their Faiz pax are kept free as buffer.</CardNote>
          <TourTable plans={shown} selectable selected={selected} onToggle={toggle} onToggleAll={toggleAll} expanded={expanded} onExpand={setExpanded} renderDetail={detail} dates={dateColumns} onPassengers={setPassengersOf} empty={none('Every Tour ID in the window has completed its submission.')} />
        </Card>
      )}

      {section === 'whatif' && (
        <WhatIfSection state={state} records={draftRecords} settings={s} choices={shown} items={whatIf} onItems={setWhatIf} busy={busy}
          empty={none('No Tour ID is waiting for approval.')} onSave={(name, items) => void saveWhatIf(name, items)} onApprove={plans => askApprove(plans, true)}
          onDelete={name => setConfirm({ title: `Delete the plan "${name}"?`, action: 'Delete plan', onConfirm: () => void saveWhatIf(name, null),
            body: <p>The saved What-If plan is removed for everyone. No Tour ID changes, here or in NKERP.</p> })} />
      )}

      {section === 'all' && (
        <Card title={`All Tour IDs · ${lists.all.length}`} right={approveSelected}>
          <CardNote>New approvals, re-approvals, awaiting and pending-submission Tour IDs together. Select the ones you want to approve; nothing is selected for you.</CardNote>
          <TourTable plans={shown} selectable selected={selected} onToggle={toggle} onToggleAll={toggleAll} expanded={expanded} onExpand={setExpanded} renderDetail={detail} dates={dateColumns} onPassengers={setPassengersOf} empty={none('No Tour IDs in the queues.')} />
        </Card>
      )}

      {section === 'approved' && (() => {
        const openIds = new Set(opened.map(o => o.tour.id));
        return (
          <div className="space-y-6">
            <Card title="Approved Tour IDs: change and re-approve" right={
              <button type="button" className={`${btn.secondary} max-md:w-full`} disabled={approvedBusy !== null} onClick={() => void searchApproved(true)}>
                {approvedBusy === 'search' ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}{state.approved?.at ? 'Read again from NKERP' : 'Read approved Tour IDs from NKERP'}</button>}>
              <CardNote><span className="font-semibold text-stone-800">Send for re-approval</span> asks for a reason and keeps the approval history. Or open a tour to change its city dates or Faiz and hotel pax and re-approve it. Both actions require deallocating all rooms and Ziyarat schedules in NKERP. Room allocations in this portal stay unchanged. {state.approved?.at ? <>Read from NKERP {ago(state.approved.at)}{state.approved.window ? ` · arrivals ${fmtDay(state.approved.window.from)}–${fmtDay(state.approved.window.to, true)}` : ''}.</> : 'Nothing read yet.'}</CardNote>
              {approvedTours.length ? (
                <div className="overflow-x-auto max-h-[420px]">
                  <table className="min-w-full text-sm">
                    <thead className={`${thead} sticky top-0`}><tr>
                      <th className={`${th} !pl-4 sm:!pl-5`}>Tour ID</th><th className={th}>Office</th><th className={th}>Trip</th>
                      <th className={thR}>Pax <span className="font-normal text-stone-500">(Faiz / hotel)</span></th><th className={th}>Approved stays</th><th className="px-3 py-2.5" />
                    </tr></thead>
                    <tbody>
                      {shownApproved.slice(0, 200).map(t => (
                        <tr key={t.id} className="border-t border-stone-200 hover:bg-stone-50">
                          <td className="pl-4 sm:pl-5 pr-3 py-2.5 font-semibold text-stone-950 tabular-nums whitespace-nowrap">{tourLabel(t.ref)}{state.records[String(t.id)]?.revisions?.length ? <span title="Changed from the planner before"><History className="inline w-3.5 h-3.5 ml-1.5 -mt-0.5 text-stone-500" /></span> : null}<PassengersButton tour={t} onOpen={setPassengersOf} className="mt-1.5 !flex" /></td>
                          <td className="px-3 py-2.5 text-stone-800 max-w-[220px] truncate" title={t.office}>{t.office || '—'}</td>
                          <td className="px-3 py-2.5 whitespace-nowrap tabular-nums text-stone-700">{fmtDay(tripStart(t))} → {fmtDay(tripEnd(t))}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap text-stone-900">{t.paxTotal} <span className="text-stone-500 text-[13px]">({t.paxFaiz} / {t.paxHotel})</span></td>
                          <td className="px-3 py-2.5 text-[13px]"><Stays segments={t.previousPlans} /></td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {state.records[String(t.id)]?.reopen?.state === 'uncertain' &&
                              <p className="mb-1.5 text-[13px] text-rose-700">Deallocation unverified. Check NKERP and refresh.</p>}
                            <button type="button" className={`${btnSm.secondary} max-md:h-10 mr-1.5`} disabled={busy || approvedBusy !== null} onClick={() => setSendBack(t)}>
                              <Repeat2 className="w-4 h-4" />Send for re-approval</button>
                            <button type="button" className={`${btnSm.secondary} max-md:h-10`} disabled={approvedBusy !== null} onClick={() => void openApproved(t.id)}>
                              {approvedBusy === t.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <FolderOpen className="w-4 h-4" />}{openIds.has(t.id) ? 'Open again' : 'Open'}</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!shownApproved.length && <p className="px-4 sm:px-5 py-6 text-sm text-stone-600">No approved Tour ID matches these filters.</p>}
                  {shownApproved.length > 200 && <p className="px-4 sm:px-5 py-3 text-[13px] text-stone-600">Showing 200 of {shownApproved.length}; narrow the filters.</p>}
                </div>
              ) : <p className="px-4 sm:px-5 py-8 text-sm text-stone-600">{state.approved?.at ? 'NKERP lists no approved Tour IDs in this window.' : 'Read the approved Tour IDs from NKERP to search them.'}</p>}
            </Card>

            <Card title={`Opened for a change · ${approvedPlans.length}`}>
              <CardNote>Each opened Tour ID is planned with the queues: its approved stays come out of the capacity and your new dates and pax go in. Unsaved dates and accommodation show in the capacity at once; save them, then Re-approve in NKERP.</CardNote>
              <TourTable plans={approvedPlans} expanded={expanded} onExpand={setExpanded} renderDetail={detail} dates={dateColumns} onPassengers={setPassengersOf}
                empty="No approved Tour ID is open. Search above and open one to change it." />
            </Card>
          </div>
        );
      })()}

      {section === 'capacity' && <CapacitySection plan={plan} />}

      {(section === 'najaf' || section === 'karbala') && (() => {
        const city: City = section === 'najaf' ? 'NAJAF' : 'KARBALA';
        return (
        <Card title={`${CITY_NAME[city]}-only daily report`} right={<span className="text-[13px] text-stone-600">Faiz pax only · arrivals are the proposal's {CITY_NAME[city]} stays</span>}>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className={thead}><tr>
                <th className={`${th} !px-4 sm:!px-5`}>Date</th><th className={thR}>Limit</th>
                <th className={thR}>Present (NKERP)</th><th className={thR}>Expected</th><th className={thR}>Headroom</th>
                <th className={`${th} !pl-6`}>Arriving <span className="font-normal text-stone-500">(Tour ID · Faiz pax · office)</span></th>
              </tr></thead>
              <tbody>
                {cityReport(plan, city).map(r => (
                  <tr key={r.date} className="border-t border-stone-200 align-top hover:bg-stone-50">
                    <td className="px-4 sm:px-5 py-2.5 whitespace-nowrap text-stone-800 tabular-nums">{fmtDay(r.date, true)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-stone-600">{r.limit}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-stone-700">{r.present}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums font-semibold text-stone-950">{r.expected}</td>
                    <td className={`px-3 py-2.5 text-right tabular-nums ${freeTone(r.headroom, r.limit)}`}>{r.headroom}</td>
                    <td className="pl-6 pr-4 py-2.5 text-[13px] text-stone-700">
                      {r.arrivals.length ? r.arrivals.map(a => (
                        <div key={a.id} className="leading-relaxed"><span className="font-semibold text-stone-950 tabular-nums">{tourLabel(a.ref)}</span> · <span className="tabular-nums">{a.pax}</span> · {a.office}</div>
                      )) : <span className="text-stone-400">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        );
      })()}

      {section === 'remaining' && (
        <Card title="Remaining tours and suggested resolution" right={<span className="text-[13px] text-stone-600">From the NKERP read {ago(state.snapshot.collectedAt)}</span>}>
          <div className="overflow-x-auto">
            <table className="min-w-full text-[13px]">
              <thead className={thead}><tr>
                <th className={`${th} !px-4 sm:!px-5`}>Tour ID</th><th className={th}>Office</th>
                <th className={thR}>Pax <span className="font-normal text-stone-500">(Faiz)</span></th><th className={th}>Trip</th>
                <th className={th}>Issue</th><th className={th}>Suggested resolution</th>
              </tr></thead>
              <tbody>
                {shown.map(p => {
                  const sug = suggestion(p, plan);
                  return (
                    <tr key={p.tour.id} className="border-t border-stone-200 align-top hover:bg-stone-50">
                      <td className="px-4 sm:px-5 py-2.5 font-semibold text-stone-950 tabular-nums whitespace-nowrap text-sm">
                        {tourLabel(p.tour.ref)}{p.tour.reapproval && <span title="Came for re-approval"><Repeat2 className="inline w-3.5 h-3.5 ml-1.5 -mt-0.5 text-amber-700" aria-label="Re-approval" /></span>}
                      </td>
                      <td className="px-3 py-2.5 text-stone-800 min-w-[9rem]">{p.tour.office}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap text-stone-900">{p.tour.paxTotal} <span className="text-stone-500">({p.tour.paxFaiz})</span></td>
                      <td className="px-3 py-2.5 whitespace-nowrap tabular-nums text-stone-700">{fmtDay(tripStart(p.tour))}–{fmtDay(tripEnd(p.tour))}</td>
                      <td className="px-3 py-2.5 text-stone-700 leading-relaxed min-w-[14rem]">{sug.issue}</td>
                      <td className="px-3 py-2.5 text-stone-950 leading-relaxed min-w-[14rem]">{sug.next}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <ul className="flex flex-col gap-x-6 gap-y-1.5 text-xs text-stone-500 lg:flex-row lg:flex-wrap">
        <li className="flex items-start gap-1.5"><Clock className="w-3.5 h-3.5 mt-0.5 shrink-0" />The queues refresh every 15 minutes and when you press Refresh.</li>
        <li className="flex items-start gap-1.5"><Hotel className="w-3.5 h-3.5 mt-0.5 shrink-0" />Hotel tours are approved only on the Tour Operator's chat dates.</li>
        <li className="flex items-start gap-1.5"><ClipboardList className="w-3.5 h-3.5 mt-0.5 shrink-0" />Every approval and chat message sent is logged with the Tour ID's history.</li>
        <li className="flex items-start gap-1.5"><Navigation className="w-3.5 h-3.5 mt-0.5 shrink-0 text-rose-600 fill-rose-600" />Fly mark red: itinerary saved. Only an unsaved itinerary blocks approval.</li>
      </ul>

      {confirm && <ConfirmDialog state={confirm} onClose={() => setConfirm(null)} />}
      {passengersOf && <PassengersDialog tour={passengersOf} onClose={() => setPassengersOf(null)} />}
      {sendBack && <SendBackDialog tour={sendBack} by={by} onSend={remark => sendForReapproval(sendBack, remark)} onClose={() => setSendBack(null)} />}
      {followUps && <FollowUpsDialog plans={plan.plans} onClose={() => setFollowUps(false)} />}
    </div>
  );
};
