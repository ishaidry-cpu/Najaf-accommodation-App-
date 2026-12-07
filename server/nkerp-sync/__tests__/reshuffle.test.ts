/** Reshuffle's NKERP read: approved Tour IDs in a window, their chats and the dashboard, read only and kept. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withStore, type StorageDriver } from '../../accommodation-store.js';
import { approvalReads, type ApprovalApi } from '../../nkerp-approvals.js';
import { collectReshuffle, reshuffleSettings, reshuffleSnapshot, saveReshuffleSettings } from '../../reshuffle.js';
import type { NkRecord } from '../types.js';

function memory(): StorageDriver {
  const m = new Map<string, string>();
  return { read: (k, f) => (m.has(k) ? JSON.parse(m.get(k)!) : f), write: (k, v) => { m.set(k, JSON.stringify(v)); },
    remove: k => { m.delete(k); }, transaction: fn => fn() };
}
const plan = (id: number, city: number, start: string, end: string): NkRecord =>
  ({ Id: id, TourId: 1, SubvenueId: city, StartDate: start, EndDate: end, IsActive: true, IsRemoved: false });
const approved = (o: NkRecord): NkRecord => ({
  ReferenceNo: `NKERP/TOUR/2026/${o.Id}`, OfficeName: 'Faiz E Husainy Karachi', TOName: 'TO', PartnerOfficeName: '', TOId: 9,
  StartDate: '2026-12-15T06:00:00', EndDate: '2026-12-19T06:00:00', PaxCount: 4, PaxRequiredAcc: 4, PaxNotRequiredAcc: 0, CurrentStatusId: 2,
  // NKERP's city-plan instants: local midnight start, end 2 ms before local midnight.
  TourSubvenuePlan: [plan(1, 4, '2026-12-14T21:00:00', '2026-12-16T20:59:59.998'), plan(2, 3, '2026-12-16T21:00:00', '2026-12-18T20:59:59.998')], ...o,
});

class FakeNkerp implements ApprovalApi {
  calls: { path: string; body?: NkRecord }[] = [];
  rows = [
    approved({ Id: 501 }),
    approved({ Id: 502, PaxRequiredAcc: 0, PaxNotRequiredAcc: 4 }),
    // Arrives (Baghdad) on 13 Dec: outside the window.
    approved({ Id: 503, StartDate: '2026-12-13T06:00:00' }),
  ];
  async read(path: string, body?: NkRecord): Promise<NkRecord> {
    assert.ok(approvalReads(path), `unexpected read ${path}`);
    this.calls.push({ path, body });
    if (path === 'api/tours/getpendingtours') return { Tours: this.rows, TotalRows: this.rows.length };
    if (path.startsWith('api/masters/retrieveChat/')) return { listChat: [{ Message: 'Najaf first please', CreatedOn: '2026-11-20T10:00:00', SenderGroupId: 4 }] };
    if (path === 'api/tours/getAccommodationStatusDashBoard') {
      return { AccommodationStatusSubVenueDetails: [{ SubVenueId: 3, SubVenue: 'NAJAF', AccommodationStatusDetails: [
        { Date: '2026-12-17T00:00:00', TotalCountAccommodationYes: 4, CapacityTours: [{ TourId: 501, TourReferenceNo: 'NKERP/TOUR/2026/501', PaxRequiredCount: 4 }] },
      ] }] };
    }
    throw new Error('unknown');
  }
  async readAny(path: string, body?: NkRecord): Promise<unknown> { return this.read(path, body); }
  async write(): Promise<NkRecord> { throw new Error('the reshuffle never writes to NKERP'); }
}

const now = Date.parse('2026-12-07T10:00:00+03:00');

test('reads the approved Tour IDs arriving in the window, their chats and the dashboard, and keeps the read', () => withStore(memory(), async () => {
  const nk = new FakeNkerp();
  const snap = await collectReshuffle(nk, { from: '2026-12-15', to: '2026-12-30' }, now);
  const list = nk.calls.find(c => c.path === 'api/tours/getpendingtours')!;
  assert.equal(list.body!.StateId, 2);
  assert.equal(list.body!.FromDateFromSearch, '2026-12-14');
  assert.deepEqual(snap.tours.map(t => t.id), [501, 502]);
  // Only the Faiz group's chat is read.
  assert.deepEqual(nk.calls.filter(c => c.path.startsWith('api/masters/retrieveChat/')).map(c => c.path), ['api/masters/retrieveChat/9/501/74']);
  const t = snap.tours[0];
  assert.equal(t.office, 'Faiz E Husainy Karachi');
  assert.deepEqual(t.approved, [{ city: 'KARBALA', start: '2026-12-15', end: '2026-12-17' }, { city: 'NAJAF', start: '2026-12-17', end: '2026-12-19' }]);
  assert.equal(t.messages[0].text, 'Najaf first please');
  assert.equal(t.messages[0].fromOperator, true);
  const dash = nk.calls.find(c => c.path === 'api/tours/getAccommodationStatusDashBoard')!;
  assert.ok(dash.body);
  assert.deepEqual(snap.dashboard.map(c => [c.city, c.date, c.approved, c.occupants[0]?.faiz]), [['NAJAF', '2026-12-17', 4, 4]]);
  assert.deepEqual(snap.window, { from: '2026-12-15', to: '2026-12-30' });
  assert.deepEqual(reshuffleSnapshot(), snap);
  assert.equal(reshuffleSettings(now).from, '2026-12-15');
}));

test('a chat that cannot be read is reported, and the group is still planned', () => withStore(memory(), async () => {
  const nk = new FakeNkerp();
  const read = nk.read.bind(nk);
  nk.read = async (path, body) => { if (path.startsWith('api/masters/retrieveChat/')) throw new Error('timeout'); return read(path, body); };
  const snap = await collectReshuffle(nk, { from: '2026-12-15', to: '2026-12-30' }, now);
  assert.equal(snap.tours.length, 2);
  assert.deepEqual(snap.tours[0].messages, []);
  assert.match(snap.errors[0], /NKERP\/TOUR\/2026\/501: chat could not be read/);
}));

test('report settings are saved for everyone, within bounds', () => withStore(memory(), () => {
  const s = saveReshuffleSettings({ from: '2026-12-15', to: '2026-12-30', limits: { NAJAF: 280, KARBALA: 'x' }, hotelOffices: 'Karachi', allowBothHotel: false }, now);
  assert.deepEqual(reshuffleSettings(now), s);
  assert.equal(s.limits.NAJAF, 280);
  assert.equal(s.limits.KARBALA, 390);
  assert.equal(s.allowBothHotel, false);
}));
