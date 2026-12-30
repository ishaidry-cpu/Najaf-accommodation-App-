/** Search, filters and sorting of the Approvals lists.   npm run test:planner */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApprovalTour } from '../approvalPlanner';
import { isFiltered, type ListFilters, type ListRow, listTours, NO_FILTERS, withFrom } from '../approvalList';

const TODAY = '2026-12-30';
const row = (n: number, office: string, arrival: string, departure: string, status: ListRow['status'], next?: string): ListRow => ({
  tour: { id: n, ref: `NKERP/TOUR/2026/${n}`, office, toName: `TO ${n}`, arrivalAt: `${arrival}T05:00:00`, departureAt: `${departure}T05:00:00` } as ApprovalTour, status, next });
const rows = [
  row(1200, 'Mumbai', '2027-01-05', '2027-01-12', 'Awaiting', 'Hold: capacity'),
  row(900, 'Karachi', '2026-12-28', '2027-01-20', 'Re-approval pending', 'Review changes'),
  row(1300, 'Mumbai', '2026-12-31', '2027-01-04', 'Ready to approve', 'Approve'),
  row(1100, 'UAE', '2026-12-20', '2026-12-29', 'Awaiting', 'Confirm dates'),
];
const ids = (f: Partial<ListFilters>) => listTours(rows, { ...NO_FILTERS, ...f }, r => r, TODAY).map(r => r.tour.id);

test('sorts by arrival, departure, office, Tour ID and status; ties and no choice keep the list\'s own order', () => {
  assert.deepEqual(ids({}), [1200, 900, 1300, 1100]);
  assert.deepEqual(ids({ sort: 'arrival-near' }), [1300, 1200, 900, 1100], 'coming arrivals first, then the latest past one');
  assert.deepEqual(ids({ sort: 'arrival-old' }), [1100, 900, 1300, 1200]);
  assert.deepEqual(ids({ sort: 'departure-near' }), [1300, 1200, 900, 1100]);
  assert.deepEqual(ids({ sort: 'departure-old' }), [1100, 1300, 1200, 900]);
  assert.deepEqual(ids({ sort: 'office' }), [900, 1300, 1200, 1100]);
  assert.deepEqual(ids({ sort: 'tour' }), [900, 1100, 1200, 1300], 'by number, not letter by letter');
  assert.deepEqual(ids({ sort: 'status' }), [1300, 900, 1100, 1200]);
  assert.equal(rows[0].tour.id, 1200, 'the list itself is not reordered');
});

test('filters by Tour ID, office, date, range and status, all together', () => {
  assert.deepEqual(ids({ q: '130' }), [1300]);
  assert.deepEqual(ids({ q: ' mumb ' }), [1200, 1300]);
  assert.deepEqual(ids({ office: 'Mumbai', from: '2027-01-01', to: '2027-01-10' }), [1200]);
  assert.deepEqual(ids({ office: 'Mumbai', dateOf: 'departure', from: '2027-01-01', to: '2027-01-10' }), [1300]);
  assert.deepEqual(ids({ from: '2026-12-31', to: '2026-12-31' }), [1300]);
  assert.deepEqual(ids({ to: '2026-12-28' }), [900, 1100]);
  assert.deepEqual(ids({ status: 'Awaiting' }), [1200, 1100]);
  assert.deepEqual(ids({ status: 'Hold: capacity', q: '1200', office: 'Mumbai' }), [1200]);
  assert.deepEqual(ids({ status: 'Awaiting', office: 'Karachi' }), []);
});

test('the first date picks one day; a later second date makes a range that then stays', () => {
  const day = withFrom(NO_FILTERS, '2027-01-05');
  assert.deepEqual([day.from, day.to], ['2027-01-05', '2027-01-05']);
  assert.equal(withFrom(day, '2027-01-06').to, '2027-01-06');
  const range = { ...day, to: '2027-01-09' };
  assert.equal(withFrom(range, '2027-01-07').to, '2027-01-09');
  assert.equal(withFrom(range, '2027-01-12').to, '2027-01-12');
  assert.equal(withFrom(day, '').to, '', 'clearing the day clears the filter');
  assert.equal(isFiltered({ ...NO_FILTERS, sort: 'tour' }), false);
});
