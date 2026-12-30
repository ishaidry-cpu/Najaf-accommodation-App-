/** Search, filters and sorting shared by every Tour ID list on the Approvals screen. */
import { type ApprovalTour, reapprovalStatus, todayBaghdad, type TourPlan, tripEnd, tripStart } from './approvalPlanner';

export type SortKey = '' | 'arrival-near' | 'arrival-old' | 'departure-near' | 'departure-old' | 'office' | 'tour' | 'status';
export const SORTS: { id: SortKey; label: string }[] = [
  { id: '', label: 'Recommended order' },
  { id: 'arrival-near', label: 'Arrival: nearest first' },
  { id: 'arrival-old', label: 'Arrival: oldest first' },
  { id: 'departure-near', label: 'Departure: nearest first' },
  { id: 'departure-old', label: 'Departure: oldest first' },
  { id: 'office', label: 'Office name' },
  { id: 'tour', label: 'Tour ID' },
  { id: 'status', label: 'Approval status' },
];

export interface ListFilters {
  /** Part of the Tour ID, the office or the Tour Operator's name. */
  q: string;
  office: string;
  dateOf: 'arrival' | 'departure';
  /** Baghdad dates, inclusive; either may be blank. */
  from: string;
  to: string;
  status: string;
  sort: SortKey;
}
export const NO_FILTERS: ListFilters = { q: '', office: '', dateOf: 'arrival', from: '', to: '', status: '', sort: '' };
export const isFiltered = (f: ListFilters) => Boolean(f.q.trim() || f.office || f.from || f.to || f.status);

/** Choosing the first date selects that day; the second date then widens it to a range. */
export const withFrom = (f: ListFilters, from: string): ListFilters => ({ ...f, from, to: !f.to || f.to === f.from || f.to < from ? from : f.to });

export const APPROVAL_STATUSES = ['Ready to approve', 'Re-approval pending', 'Re-approval reviewed', 'Awaiting', 'Pending submission',
  'Sent to NKERP', 'Approved', 'Re-approved'] as const;
export type ApprovalStatus = typeof APPROVAL_STATUSES[number];
export const approvalStatus = (p: TourPlan): ApprovalStatus => p.recommendation === 'done' ? 'Sent to NKERP'
  : p.category === 'reapproval' ? (reapprovalStatus(p) === 'Reviewed' ? 'Re-approval reviewed' : 'Re-approval pending')
  : p.category === 'ready' ? 'Ready to approve' : p.category === 'awaiting' ? 'Awaiting' : 'Pending submission';

/** One list row: its tour, its approval status, and what the planner says to do next (the Status column). */
export interface ListRow { tour: ApprovalTour; status: ApprovalStatus; next?: string }

const text = new Intl.Collator('en', { numeric: true, sensitivity: 'base' }).compare;
/** Today and later first, soonest at the top; then past dates, the latest first. */
const nearest = (a: string, b: string, today: string) =>
  a >= today && b >= today ? text(a, b) : a < today && b < today ? text(b, a) : a >= today ? -1 : 1;

/** The rows every filter allows, sorted. Rows that tie keep the list's own order. */
export function listTours<T>(items: T[], f: ListFilters, rowOf: (item: T) => ListRow, today = todayBaghdad()): T[] {
  const q = f.q.trim().toLowerCase();
  const rows = items.map(item => ({ item, ...rowOf(item) })).filter(({ tour, status, next }) => {
    const day = f.dateOf === 'arrival' ? tripStart(tour) : tripEnd(tour);
    return (!q || `${tour.ref} ${tour.office} ${tour.toName}`.toLowerCase().includes(q)) && (!f.office || tour.office === f.office) &&
      (!f.from || day >= f.from) && (!f.to || day <= f.to) && (!f.status || status === f.status || next === f.status);
  });
  type Row = typeof rows[number];
  const compare: Record<Exclude<SortKey, ''>, (a: Row, b: Row) => number> = {
    'arrival-near': (a, b) => nearest(tripStart(a.tour), tripStart(b.tour), today),
    'arrival-old': (a, b) => text(tripStart(a.tour), tripStart(b.tour)),
    'departure-near': (a, b) => nearest(tripEnd(a.tour), tripEnd(b.tour), today),
    'departure-old': (a, b) => text(tripEnd(a.tour), tripEnd(b.tour)),
    office: (a, b) => text(a.tour.office, b.tour.office) || text(tripStart(a.tour), tripStart(b.tour)),
    tour: (a, b) => text(a.tour.ref, b.tour.ref),
    status: (a, b) => APPROVAL_STATUSES.indexOf(a.status) - APPROVAL_STATUSES.indexOf(b.status) || text(a.next ?? '', b.next ?? ''),
  };
  return (f.sort ? rows.sort(compare[f.sort]) : rows).map(r => r.item);
}
