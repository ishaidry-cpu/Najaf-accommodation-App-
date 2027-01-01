/** Approval queues collection, Tour ID history and the one-shot Approve action, against a fake NKERP. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { read, write, withStore, type StorageDriver } from '../../accommodation-store.js';
import { accommodationApi } from '../../accommodation-api.js';
import { reconcileNkerp, type StoredReservation } from '../../nkerp-pull.js';
import { approveTour, collectApprovals, mergeRecords, records, type ApprovalApi, APPROVE, approvalReads, SAVE_CHAT, sendChat, snapshot,
  saveAccommodation, UPDATE_APPLICANTS, UPDATE_TOUR, ZIYARAT_SCHEDULE, searchApproved, openApproved, reapproveApproved, saveEdit, saveRemarks,
  approvedList, approvedOpen, saveWhatIf, sendForReapproval, tourPassengers, whatIfPlans } from '../../nkerp-approvals.js';
import { Rejected } from '../nkerpClient.js';
import type { NkRecord } from '../types.js';

function memory(): StorageDriver {
  const m = new Map<string, string>();
  return { read: (k, f) => (m.has(k) ? JSON.parse(m.get(k)!) : f), write: (k, v) => { m.set(k, JSON.stringify(v)); },
    remove: k => { m.delete(k); }, transaction: fn => fn() };
}
const row = (o: NkRecord = {}): NkRecord => ({
  Id: 101, ReferenceNo: 'NKERP/TOUR/2026/101', PartnerOfficeName: 'Faiz E Husaini UAE', TOId: 9, TOName: 'TO', IsReApproval: false,
  StartDate: '2026-12-10T05:00:00', EndDate: '2026-12-14T05:00:00', PaxCount: 4, PaxRequiredAcc: 4, PaxNotRequiredAcc: 0,
  AccomodationOptionId: 2, Option: 'Required', VenueName: 'IRAQ', IsRead: false, IsActive: true, IsLocked: false,
  IsMuwaficaLocked: true, MuwaficaStateId: 31, ModifiedOn: '2026-11-20T10:00:00', CurrentStatusId: 23, TimeZone: 3,
  TourEventHistory: [], TransportItinerary: [{ ArrivalTransportCode: 'IA 123', ArrivalDateTimeZone: '2026-12-10T08:00:00', DepartureTransportCode: 'IA 124', DepartureDateTimeZone: '2026-12-14T09:00:00' }], ...o,
});

class FakeNkerp implements ApprovalApi {
  calls: string[] = [];
  writes: unknown[] = [];
  queues: Record<'new' | 're', NkRecord[]> = { new: [row()], re: [] };
  detail: NkRecord = { ...row(), NoOfDays: 5, Remarks: '', PackageId: null, EntryPortId: 1, ExitPortId: 1, TourSubvenuePlan: [] };
  answer: () => NkRecord = () => ({ ReturnStatus: true });
  chat: NkRecord[] = [{ Message: 'Najaf first please', CreatedOn: '2026-11-20T10:00:00', SenderGroupId: 4 }];
  chatAnswer: (body: NkRecord) => NkRecord = body => {
    this.chat.push({ Message: body.Message, CreatedOn: '2026-11-27T07:00:00', SenderName: 'Faiz Admin', SenderGroupId: 74 });
    return { ReturnStatus: true, Chat: [{ Message: body.Message }] };
  };
  async read(path: string, body?: NkRecord): Promise<NkRecord> {
    assert.ok(approvalReads(path), `unexpected read ${path}`);
    this.calls.push(path);
    if (path === 'api/tours/getpendingtours') {
      const list = body!.IsReApprovedTours ? this.queues.re : this.queues.new;
      return { Tours: list, TotalRows: list.length };
    }
    if (path === 'api/tours/getAccommodationStatusDashBoard') return { AccommodationStatusSubVenueDetails: [] };
    if (path.startsWith('api/masters/retrieveChat/')) return { listChat: this.chat.map(m => ({ ...m })) };
    if (path.startsWith('api/tours/getTourSubVenue/')) return { TourPlan: this.detail };
    if (path.startsWith('api/tours/getTourDetail/')) return { Tour: { Id: this.detail.Id, LinkTourId: 0 } };
    throw new Error('unknown');
  }
  async readAny(path: string, body?: NkRecord): Promise<unknown> { return this.read(path, body); }
  chatWrites: NkRecord[] = [];
  async write(path: string, body: unknown): Promise<NkRecord> {
    if (path === SAVE_CHAT) { this.chatWrites.push(body as NkRecord); return this.chatAnswer(body as NkRecord); }
    assert.equal(path, APPROVE);
    this.writes.push(body);
    return this.answer();
  }
}

const now = Date.parse('2026-11-27T10:00:00+03:00');

test('collects the queues and chats, then approves once with the approver\'s dates', () => withStore(memory(), async () => {
  const nk = new FakeNkerp();
  const snap = await collectApprovals(nk, now);
  assert.equal(snap.tours.length, 1);
  assert.equal(snap.tours[0].messages[0].text, 'Najaf first please');
  assert.equal(snap.tours[0].dustbin, false);
  assert.equal(records()['101'].status, 'new');

  // A second refresh reuses the cached chat when nothing changed and it is read.
  nk.queues.new = [row({ IsRead: true })];
  await collectApprovals(nk, now + 60_000);
  const chatsBefore = nk.calls.filter(c => c.startsWith('api/masters')).length;
  await collectApprovals(nk, now + 120_000);
  assert.equal(nk.calls.filter(c => c.startsWith('api/masters')).length, chatsBefore);

  const segments = [{ city: 'NAJAF' as const, start: '2026-12-10', end: '2026-12-12' }, { city: 'KARBALA' as const, start: '2026-12-12', end: '2026-12-14' }];
  await assert.rejects(approveTour(nk, { id: 101, segments, modifiedOn: 'older' }, now), /changed this tour/);
  assert.equal(nk.writes.length, 0);
  const rec = await approveTour(nk, { id: 101, segments, modifiedOn: '2026-11-20T10:00:00' }, now);
  assert.equal(rec.approval?.state, 'api_reported_approved');
  assert.equal(rec.status, 'approved');
  assert.equal(nk.writes.length, 1);
  const body = nk.writes[0] as NkRecord;
  assert.equal(body.TourSubvenuePlan.length, 2);
  assert.equal(body.TourSubvenuePlan[0].SubvenueName, 'NAJAF');
  // Never sent twice.
  await assert.rejects(approveTour(nk, { id: 101, segments, modifiedOn: '2026-11-20T10:00:00' }, now), /already accepted/);
  assert.equal(nk.writes.length, 1);
}));

test('reads the fly mark and blocks approval only while the itinerary is not saved', () => withStore(memory(), async () => {
  const nk = new FakeNkerp();
  nk.queues.new = [row({ TransportItinerary: [] })];
  let snap = await collectApprovals(nk, now);
  assert.equal(snap.tours[0].itinerarySaved, false);
  const segments = [{ city: 'NAJAF' as const, start: '2026-12-10', end: '2026-12-12' }, { city: 'KARBALA' as const, start: '2026-12-12', end: '2026-12-14' }];
  await assert.rejects(approveTour(nk, { id: 101, segments, modifiedOn: '2026-11-20T10:00:00' }, now), /itinerary is not saved/);
  assert.equal(nk.writes.length, 0);
  // A dustbin sign does not block: once the itinerary is saved the approval goes through.
  nk.queues.new = [row({ IsMuwaficaLocked: false, MuwaficaStateId: 38 })];
  snap = await collectApprovals(nk, now + 60_000);
  assert.equal(snap.tours[0].dustbin, true);
  assert.equal(snap.tours[0].itinerarySaved, true);
  assert.equal(snap.tours[0].itinerary?.arrivalCode, 'IA 123');
  const rec = await approveTour(nk, { id: 101, segments, modifiedOn: '2026-11-20T10:00:00' }, now + 60_000);
  assert.equal(rec.approval?.state, 'api_reported_approved');
}));

test('sends the approver\'s message to the Tour ID\'s NKERP chat box once and refreshes its history', () => withStore(memory(), async () => {
  const nk = new FakeNkerp();
  await collectApprovals(nk, now);
  await assert.rejects(sendChat(nk, { id: 101, message: '   ' }, now), /Type a message/);
  const out = await sendChat(nk, { id: 101, message: 'Kindly save the itinerary.' }, now);
  assert.deepEqual(nk.chatWrites, [{ Message: 'Kindly save the itinerary.', RecieverId: 9, TourId: 101, group: 74 }]);
  assert.equal(out.visible, true);
  assert.equal(out.record.chats?.at(-1)?.state, 'sent');
  assert.ok(snapshot().tours[0].messages.some(m => m.text === 'Kindly save the itinerary.' && !m.fromOperator));
  assert.ok(records()['101'].history.some(h => h.kind === 'chat-sent'));
  // The same text a moment later is not sent twice.
  await assert.rejects(sendChat(nk, { id: 101, message: 'Kindly  save the itinerary.' }, now + 30_000), /already sent/);
  assert.equal(nk.chatWrites.length, 1);
  // Refused and lost answers are recorded; a lost answer is not resent.
  nk.chatAnswer = () => { throw new Rejected('NKERP refused api/masters/saveChat: Not allowed'); };
  await assert.rejects(sendChat(nk, { id: 101, message: 'Second note' }, now + 60_000), /did not accept/);
  nk.chatAnswer = () => { throw new Error('socket hang up'); };
  await assert.rejects(sendChat(nk, { id: 101, message: 'Third note' }, now + 90_000), /not known whether/);
  await assert.rejects(sendChat(nk, { id: 101, message: 'Third note' }, now + 120_000), /answer is unknown/);
  assert.equal(nk.chatWrites.length, 3);
  assert.deepEqual(records()['101'].chats?.map(c => c.state), ['sent', 'refused', 'uncertain']);
}));

test('records a refusal and an unknown result; an unknown result is never resent', () => withStore(memory(), async () => {
  const nk = new FakeNkerp();
  await collectApprovals(nk, now);
  const segments = [{ city: 'KARBALA' as const, start: '2026-12-10', end: '2026-12-12' }, { city: 'NAJAF' as const, start: '2026-12-12', end: '2026-12-14' }];
  nk.answer = () => ({ ReturnStatus: false, ReturnMessage: 'Capacity full' });
  assert.equal((await approveTour(nk, { id: 101, segments, modifiedOn: '2026-11-20T10:00:00' }, now)).approval?.state, 'api_rejected');
  nk.answer = () => { throw new Rejected('NKERP refused: bad'); };
  assert.equal((await approveTour(nk, { id: 101, segments, modifiedOn: '2026-11-20T10:00:00' }, now)).approval?.state, 'api_rejected');
  nk.answer = () => { throw new Error('socket hang up'); };
  assert.equal((await approveTour(nk, { id: 101, segments, modifiedOn: '2026-11-20T10:00:00' }, now)).approval?.state, 'uncertain_no_retry');
  await assert.rejects(approveTour(nk, { id: 101, segments, modifiedOn: '2026-11-20T10:00:00' }, now), /not sent twice/);
  assert.equal(nk.writes.length, 3);
}));

test('a Tour ID that returns for re-approval keeps its earlier details as the original', () => {
  const stamp = '2026-11-20T10:00:00.000Z';
  const tour = (o: Partial<Parameters<typeof mergeRecords>[1][number]> = {}) => ({
    id: 5, ref: 'R5', office: 'O', toName: '', toId: 1, reapproval: false, arrivalAt: '2026-12-10T05:00:00', departureAt: '2026-12-14T05:00:00',
    paxTotal: 4, paxFaiz: 4, paxHotel: 0, option: 2, optionLabel: '', venue: 'IRAQ', unread: false, dustbin: false, muwafiqaState: 31,
    locked: false, muwafiqaLocked: true, packageId: 0, linkedTourId: 0, modifiedOn: 'm1', entryPort: '', exitPort: '', mawaid: false,
    transport: false, cutOffDays: 15, remarks: '', events: [], messages: [], previousPlans: [], ...o,
  });
  let r = mergeRecords({}, [tour()], stamp);
  assert.equal(r['5'].status, 'new');
  r = mergeRecords(r, [], '2026-11-21T10:00:00.000Z');
  assert.equal(r['5'].status, 'left-queue');
  r = mergeRecords(r, [tour({ reapproval: true, paxFaiz: 6, paxTotal: 6, modifiedOn: 'm2' })], '2026-11-22T10:00:00.000Z');
  assert.equal(r['5'].status, 'reapproval-pending');
  assert.equal(r['5'].approvedFacts?.paxFaiz, 4);
  r['5'] = { ...r['5'], status: 'reapproval-reviewed', reviewedModifiedOn: 'm2' };
  r = mergeRecords(r, [tour({ reapproval: true, modifiedOn: 'm3' })], '2026-11-23T10:00:00.000Z');
  assert.equal(r['5'].status, 'reapproval-pending', 'a change after review needs a new review');
});

test('records each B→A slip once and counts reprints', async () => {
  const { recordSlip, slips, SlipError } = await import('../../slips.js');
  const { write } = await import('../../accommodation-store.js');
  withStore(memory(), () => {
    write('reservations', [{ id: 'a', itsId: '1', applicantName: 'One', tourRefNo: 'T1', officeName: 'O', arrivalDate: '2026-12-01', departureDate: '2026-12-03', building: 'Saifee', roomNumber: '101', category: 'B to A', moneyGiven: 'Yes' },
      { id: 'b', itsId: '2', applicantName: 'Two', tourRefNo: 'T1', officeName: 'O', arrivalDate: '2026-12-01', departureDate: '2026-12-03' }]);
    const first = recordSlip({ slipNo: 'SLIP-1', reservationIds: ['a', 'b'], action: 'print' }, now);
    assert.equal(first.paxCount, 2);
    assert.equal(first.pax[0].room, 'Saifee 101');
    recordSlip({ slipNo: 'SLIP-1', reservationIds: ['b', 'a'], action: 'pdf' }, now + 1000);
    assert.equal(slips().length, 1);
    assert.equal(slips()[0].issues.length, 2);
    recordSlip({ slipNo: 'SLIP-2', reservationIds: ['a'], action: 'pdf' }, now + 2000);
    assert.deepEqual(slips().map(s => s.slipNo), ['SLIP-2', 'SLIP-1']);
    assert.throws(() => recordSlip({ slipNo: 'X', reservationIds: ['zzz'] }), SlipError);
    assert.throws(() => recordSlip({ slipNo: '', reservationIds: ['a'] }), SlipError);
  });
});

/** A fake NKERP that also answers the applicant reads, the applicants' Faiz save and the approved-tour Update. */
class FullFake extends FakeNkerp {
  applicants: NkRecord[] = [1, 2, 3, 4].map(i => ({ Id: 500 + i, AccomodationOptionId: 2, IsActive: true, IsInfant: false, IsDummy: false, IsCancellation: false,
    User: { ITSId: String(40000 + i), FirstName: `Zair${i}` } }));
  applicantAnswer: () => NkRecord = () => ({ ReturnStatus: true });
  transport: NkRecord = { AccommodationSchedule: [], lstvehicleAssignment: [{ Id: 3 }] };
  ziyarat: NkRecord = { lstZiyaratSchedule: [], IsZiyaratGroup: false };
  updateAnswer: (body: NkRecord) => NkRecord | Promise<NkRecord> = body => {
    if (body.IsAccommodationChanged) this.transport.AccommodationSchedule = [];
    if (body.IsZiyaratCreated) this.ziyarat.lstZiyaratSchedule = [];
    if (body.IsZiyaratGroupReset) this.ziyarat.IsZiyaratGroup = false;
    this.detail = { ...this.detail, CurrentStatusId: 23, IsReApproval: true, ModifiedOn: '2026-11-28T09:00:00' };
    return { ReturnStatus: true };
  };
  approvedRows: NkRecord[] = [];
  order: string[] = [];
  override async read(path: string, body?: NkRecord): Promise<NkRecord> {
    if (path === 'api/tours/getTransportDetails/101' || path === ZIYARAT_SCHEDULE) {
      assert.ok(approvalReads(path));
      this.calls.push(path);
      if (path === ZIYARAT_SCHEDULE) { assert.equal(body, 101, 'the POST takes a bare tour id'); return this.ziyarat; }
      assert.equal(body, undefined, 'transport details use GET');
      return this.transport;
    }
    if (path.startsWith('api/tours/getApplicants/')) { this.calls.push(path); return { Applicants: this.applicants }; }
    if (path.startsWith('api/tours/getTourStatus/')) { this.calls.push(path); return { TourPlan: this.detail }; }
    if (path === 'api/tours/getpendingtours' && body?.StateId === 2) { this.calls.push('approved-list'); return { Tours: this.approvedRows, TotalRows: this.approvedRows.length }; }
    return super.read(path, body);
  }
  override async readAny(path: string, body?: NkRecord): Promise<unknown> {
    assert.ok(approvalReads(path), `unexpected read ${path}`);
    if (path.startsWith('api/tours/getApplicantCountForAccommodation/')) return this.applicants.filter(a => a.AccomodationOptionId === 2).length;
    if (path.startsWith('api/tours/getApplicantCount/')) return this.applicants.length;
    return super.readAny(path, body);
  }
  override async write(path: string, body: unknown): Promise<NkRecord> {
    this.order.push(path);
    if (path === UPDATE_APPLICANTS) { this.writes.push(body); return this.applicantAnswer(); }
    if (path === UPDATE_TOUR) { this.writes.push(body); return this.updateAnswer(body as NkRecord); }
    return super.write(path, body);
  }
}
const SEGS = [{ city: 'KARBALA' as const, start: '2026-12-10', end: '2026-12-12' }, { city: 'NAJAF' as const, start: '2026-12-12', end: '2026-12-14' }];

test('moves Faiz pax to hotel: the applicants\' Faiz flags first, as NKERP\'s form asks, then one approval with the new pax', () => withStore(memory(), async () => {
  const nk = new FullFake();
  nk.queues.new = [row({ MuwaficaStateId: 38, IsMuwaficaLocked: false })];
  await collectApprovals(nk, now);
  assert.throws(() => saveAccommodation({ id: 101, paxFaiz: 3, paxHotel: 3 }), /add up to the tour's 4 pax/);
  saveAccommodation({ id: 101, paxFaiz: 0, paxHotel: 4, by: 'Admin A' });
  const rec = records()['101'];
  assert.deepEqual(rec.accommodation?.nkerp, { faiz: 4, hotel: 0 }, 'NKERP\'s original requirement is kept');
  assert.equal(rec.revisions?.at(-1)?.kind, 'accommodation');
  assert.equal(rec.revisions?.at(-1)?.by, 'Admin A');
  // Muwafiqa state 38: NKERP's form does not ask for the applicants, so only the approval is sent.
  let out = await approveTour(nk, { id: 101, segments: SEGS, modifiedOn: '2026-11-20T10:00:00', by: 'Admin A' }, now);
  assert.equal(out.approval?.state, 'api_reported_approved');
  assert.deepEqual(nk.order, [APPROVE]);
  const body = nk.writes[0] as NkRecord;
  assert.equal(body.PaxRequiredAcc, 0);
  assert.equal(body.PaxNotRequiredAcc, 4);
  assert.equal(body.IsApprovedWithAccommodation, false);
  assert.equal(body.IsMawaidRequired, false);
  assert.equal(out.approvedFacts?.paxHotel, 4);
  const rev = out.revisions?.at(-1)!;
  assert.deepEqual([rev.original.paxFaiz, rev.revised.paxFaiz, rev.previousStatus, rev.latestStatus], [4, 0, 'Awaiting approval', 'Approved']);
}));

test('a partial Faiz change needs the applicants chosen, and a refused applicant update stops before the approval', () => withStore(memory(), async () => {
  const nk = new FullFake();
  await collectApprovals(nk, now); // Muwafiqa state 31 and locked: NKERP asks for the applicants
  saveAccommodation({ id: 101, paxFaiz: 2, paxHotel: 2 });
  await assert.rejects(approveTour(nk, { id: 101, segments: SEGS, modifiedOn: '2026-11-20T10:00:00' }, now), /choose 2 applicants/);
  await assert.rejects(approveTour(nk, { id: 101, segments: SEGS, modifiedOn: '2026-11-20T10:00:00', faizApplicants: [501] }, now), /select 2 pax/);
  assert.equal(nk.writes.length, 0);
  nk.applicantAnswer = () => ({ ReturnStatus: false, ReturnMessage: 'Locked' });
  let out = await approveTour(nk, { id: 101, segments: SEGS, modifiedOn: '2026-11-20T10:00:00', faizApplicants: [501, 502] }, now);
  assert.equal(out.approval?.state, 'api_rejected');
  assert.match(out.approval?.message ?? '', /Nothing was approved/);
  assert.deepEqual(nk.order, [UPDATE_APPLICANTS]);
  const sent = nk.writes[0] as NkRecord[];
  assert.deepEqual(sent.map(a => [a.Id, a.IsAccRequired, a.AccomodationOptionId]), [[501, true, 2], [502, true, 2], [503, false, 3], [504, false, 3]]);
  nk.applicantAnswer = () => ({ ReturnStatus: true });
  out = await approveTour(nk, { id: 101, segments: SEGS, modifiedOn: '2026-11-20T10:00:00', faizApplicants: [501, 502] }, now);
  assert.equal(out.approval?.state, 'api_reported_approved');
  assert.deepEqual(nk.order, [UPDATE_APPLICANTS, UPDATE_APPLICANTS, APPROVE]);
  assert.equal((nk.writes[2] as NkRecord).PaxRequiredAcc, 2);
}));

test('re-approves an approved Tour ID from the app: Update returns it to the queue, then one approval with the changes', () => withStore(memory(), async () => {
  const nk = new FullFake();
  const approvedRow = row({ CurrentStatusId: 2, IsReApproval: false, ModifiedOn: '2026-11-25T10:00:00', IsRead: true,
    TourSubvenuePlan: [{ Id: 9, SubvenueId: 4, StartDate: '2026-12-09T21:00:00', EndDate: '2026-12-13T21:00:00', IsActive: true }] });
  nk.approvedRows = [approvedRow];
  nk.detail = { ...approvedRow, NoOfDays: 5, Remarks: 'R', PackageId: null, EntryPortId: 1, ExitPortId: 1, CountryId: 0, CityId: 0, IsTransportRequired: true,
    TourSubvenuePlan: approvedRow.TourSubvenuePlan, TransportItinerary: approvedRow.TransportItinerary };
  await searchApproved(nk, { refresh: true }, now);
  const opened = await openApproved(nk, { id: 101 }, now);
  assert.deepEqual(opened.segments, [{ city: 'KARBALA', start: '2026-12-10', end: '2026-12-14' }]);
  saveEdit({ id: 101, segments: SEGS, modifiedOn: opened.tour.modifiedOn, by: 'Admin B' });
  saveAccommodation({ id: 101, paxFaiz: 0, paxHotel: 4, by: 'Admin B' });
  nk.applicants = nk.applicants.map(a => ({ ...a, AccomodationOptionId: 3 })); // already hotel: no applicant update needed
  await assert.rejects(reapproveApproved(nk, { id: 101, segments: SEGS, modifiedOn: 'older' }, now), /changed this tour/);
  const out = await reapproveApproved(nk, { id: 101, segments: SEGS, modifiedOn: '2026-11-25T10:00:00', by: 'Admin B' }, now);
  assert.deepEqual(nk.order, [UPDATE_TOUR, APPROVE]);
  const update = nk.writes[0] as NkRecord;
  assert.equal(update.TourId, 101);
  assert.equal(update.ModifiedOn, undefined, 'the Update form does not send ModifiedOn');
  assert.equal(update.StartDate, '2026-12-10T05:00:00.000Z');
  assert.deepEqual([update.IsZiyaratCreated, update.IsTransportChanged, update.IsAccommodationChanged, update.CountryId], [true, false, true, -1]);
  assert.equal(update.IsZiyaratGroupReset, false);
  assert.equal(update.TourSubvenuePlan[0].planEndDate, '2026-12-13T21:00:00');
  const approve = nk.writes[1] as NkRecord;
  assert.equal(approve.ModifiedOn, '2026-11-28T09:00:00', 'the approval carries the reopened tour\'s ModifiedOn');
  assert.equal(approve.PaxRequiredAcc, 0);
  assert.equal(approve.TourSubvenuePlan.length, 2);
  assert.equal(out.status, 're-approved');
  const rev = out.revisions?.at(-1)!;
  assert.equal(rev.kind, 'approved-edit');
  assert.deepEqual([rev.previousStatus, rev.latestStatus, rev.by], ['Approved', 'Re-approved', 'Admin B']);
  assert.equal(rev.original.segments[0].city, 'KARBALA');
  assert.equal(rev.revised.paxHotel, 4);
}));

test('an approved-tour Update that gets no answer is never followed by an approval or sent again', () => withStore(memory(), async () => {
  const nk = new FullFake();
  const approvedRow = row({ CurrentStatusId: 2, ModifiedOn: '2026-11-25T10:00:00', TourSubvenuePlan: [] });
  nk.approvedRows = [approvedRow];
  nk.detail = { ...approvedRow, NoOfDays: 5, PackageId: null, EntryPortId: 1, ExitPortId: 1, TransportItinerary: approvedRow.TransportItinerary };
  await searchApproved(nk, { refresh: true }, now);
  await openApproved(nk, { id: 101 }, now);
  nk.updateAnswer = () => { throw new Error('socket hang up'); };
  const out = await reapproveApproved(nk, { id: 101, segments: SEGS, modifiedOn: '2026-11-25T10:00:00' }, now);
  assert.equal(out.reopen?.state, 'uncertain');
  assert.deepEqual(nk.order, [UPDATE_TOUR]);
  await assert.rejects(reapproveApproved(nk, { id: 101, segments: SEGS, modifiedOn: '2026-11-25T10:00:00' }, now), /not sent twice/);
  assert.deepEqual(nk.order, [UPDATE_TOUR]);
}));

test('keeps the approver\'s remarks with the Tour ID for the awaiting-approvals report, through a refresh', () => withStore(memory(), async () => {
  const nk = new FakeNkerp();
  await collectApprovals(nk, now);
  const rec = saveRemarks({ id: 101, remarks: '  Najaf full on 12 Dec: suggest Karbala first.\r\n', by: 'Admin A' });
  assert.equal(rec.remarks?.text, 'Najaf full on 12 Dec: suggest Karbala first.');
  assert.equal(rec.remarks?.by, 'Admin A');
  assert.equal(records()['101'].history.at(-1)?.kind, 'remarks');
  // Saving the same text again changes nothing.
  const n = records()['101'].history.length;
  saveRemarks({ id: 101, remarks: 'Najaf full on 12 Dec: suggest Karbala first.', by: 'Admin A' });
  assert.equal(records()['101'].history.length, n);
  await collectApprovals(nk, now + 60_000);
  assert.equal(records()['101'].remarks?.text, 'Najaf full on 12 Dec: suggest Karbala first.');
  saveRemarks({ id: 101, remarks: '' });
  assert.equal(records()['101'].remarks, undefined);
  assert.throws(() => saveRemarks({ id: 999, remarks: 'x' }), /not in the latest approval queues/);
}));

test('What-If plans are kept by name in the app and change neither NKERP nor a Tour ID\'s record', () => withStore(memory(), async () => {
  const nk = new FakeNkerp();
  await collectApprovals(nk, now);
  const before = JSON.stringify([records(), snapshot()]), calls = nk.calls.length;
  const items = [{ id: 101, ref: 'NKERP/TOUR/2026/101', modifiedOn: 'v1', segments: [{ city: 'KARBALA', start: '2026-12-10', end: '2026-12-14' }], paxFaiz: 4, paxHotel: 0 }];
  saveWhatIf({ name: 'Najaf first', items, by: 'Admin A' });
  saveWhatIf({ name: 'Other', items });
  saveWhatIf({ name: ' najaf FIRST ', items: [{ ...items[0], paxFaiz: 2, paxHotel: 2 }] });
  assert.deepEqual(whatIfPlans().map(p => [p.name, p.items[0].paxFaiz]), [['najaf FIRST', 2], ['Other', 4]]);
  assert.throws(() => saveWhatIf({ name: ' ', items }), /name/);
  assert.throws(() => saveWhatIf({ name: 'Empty', items: [] }), /Add a Tour ID/);
  saveWhatIf({ name: 'Other', items: null });
  assert.equal(whatIfPlans().length, 1);
  assert.equal(JSON.stringify([records(), snapshot()]), before);
  assert.deepEqual([nk.calls.length, nk.writes.length], [calls, 0]);
}));

const approvedFake = async (o: NkRecord = {}) => {
  const nk = new FullFake();
  const approvedRow = row({ CurrentStatusId: 2, ModifiedOn: '2026-11-25T10:00:00', IsRead: true,
    TourEventHistory: [{ Event: 'Tour request has been approved', Remarks: 'ok', ActionBy: 'Admin', ActionOn: '2026-11-25T10:00:00' }],
    TourSubvenuePlan: [{ Id: 9, SubvenueId: 4, StartDate: '2026-12-09T21:00:00', EndDate: '2026-12-13T21:00:00', IsActive: true }], ...o });
  nk.queues.new = [];
  nk.approvedRows = [approvedRow];
  nk.detail = { ...approvedRow, NoOfDays: 5, Remarks: 'Old remark', PackageId: null, EntryPortId: 1, ExitPortId: 1 };
  await collectApprovals(nk, now);
  await searchApproved(nk, { refresh: true }, now);
  return nk;
};

test('both approved-tour routes require explicit deallocation confirmation, including from older tabs', () => withStore(memory(), async () => {
  const api = accommodationApi();
  for (const route of ['send-back', 'reapprove']) {
    for (const flags of [{ confirm: true }, { confirmDeallocation: true }, { confirm: true, confirmDeallocation: 'true' }]) {
      const response = await api.fetch(new Request('http://app/api/approvals/approved/' + route,
        { method: 'POST', body: JSON.stringify({ id: 101, remark: 'Dates', ...flags }) }));
      assert.equal(response.status, 400);
      assert.match(await response.text(), /Confirm deallocation/);
    }
  }
  assert.deepEqual(records(), {});
  assert.equal(approvalReads('api/tours/getTransportDetails/101/other'), false);
  assert.equal(approvalReads('api/vehicle/getZiyaratSchedule/101'), false);
  assert.equal(approvalReads(UPDATE_TOUR), false);
}));

test('resets every NKERP room, schedule and group for this tour only, then verifies both before moving it', () => withStore(memory(), async () => {
  const nk = await approvedFake();
  nk.transport.AccommodationSchedule = [3, 4].map(SubVenueId => ({ ScheduleDates: [{ SubVenueId }, { SubVenueId }] }));
  nk.ziyarat = { lstZiyaratSchedule: [{ Id: 1 }, { Id: 2 }], IsZiyaratGroup: true };
  const update = nk.updateAnswer;
  nk.updateAnswer = body => {
    assert.deepEqual(nk.calls.slice(-2), ['api/tours/getTransportDetails/101', ZIYARAT_SCHEDULE]);
    assert.deepEqual([body.TourId, body.IsAccommodationChanged, body.IsZiyaratCreated, body.IsZiyaratGroupReset], [101, true, true, true]);
    assert.deepEqual([body.IsMawaidChanged, body.IsTransportChanged], [false, false]);
    assert.equal(records()['101'].reopen?.state, 'sending');
    assert.equal(snapshot().tours.length, 0);
    assert.equal(approvedList().tours.length, 1);
    return update(body);
  };
  const rec = await sendForReapproval(nk, { id: 101, remark: 'Check dates' }, now);
  assert.deepEqual(nk.order, [UPDATE_TOUR]);
  assert.equal(nk.calls.filter(path => path === ZIYARAT_SCHEDULE).length, 2);
  assert.equal(nk.calls.filter(path => path === 'api/tours/getTransportDetails/101').length, 2);
  assert.equal(rec.reopen?.state, 'sent');
  assert.equal(snapshot().tours[0].reapproval, true);
  assert.equal(approvedList().tours.length, 0);
}));

test('unreadable or mismatched schedules stop the send before any NKERP write', async () => {
  for (const bad of [{ transport: {} }, { transport: { AccommodationSchedule: [], TourId: 1 } },
    { ziyarat: { lstZiyaratSchedule: null } }, { ziyarat: { lstZiyaratSchedule: [], IsZiyaratGroup: 'unknown' } },
    { ziyarat: { lstZiyaratSchedule: [], ReturnStatus: false } }]) {
    await withStore(memory(), async () => {
      const nk = await approvedFake();
      Object.assign(nk, bad);
      await assert.rejects(sendForReapproval(nk, { id: 101, remark: 'Check dates' }, now), /No update was sent/);
      assert.deepEqual(nk.order, []);
      assert.equal(approvedList().tours.length, 1);
      assert.equal(snapshot().tours.length, 0);
    });
  }
});

test('a partial or unverified result never moves the tour, even if NKERP accepted the Update', async () => {
  const cases: [string, (nk: FullFake) => void, RegExp][] = [
    ['room left', nk => { nk.transport.AccommodationSchedule = [{ ScheduleDates: [{}] }]; }, /room allocations/],
    ['schedule left', nk => { nk.ziyarat.lstZiyaratSchedule = [{}]; }, /Ziyarat schedules/],
    ['group left', nk => { nk.ziyarat.IsZiyaratGroup = true; }, /Ziyarat group/],
    ['missing group result', nk => { delete nk.ziyarat.IsZiyaratGroup; }, /group reset/],
    ['missing rooms', nk => { nk.transport = {}; }, /both schedules/],
    ['missing Ziyarat', nk => { nk.ziyarat = {}; }, /both schedules/],
    ['read failed', nk => { nk.read = async () => { throw new Error('timeout'); }; }, /could not be verified/],
    ['wrong tour', nk => { nk.detail.Id = 999; }, /pending re-approval/],
    ['wrong reference', nk => { nk.detail.ReferenceNo = 'Other Tour'; }, /pending re-approval/],
    ['not a re-approval', nk => { nk.detail.IsReApproval = false; }, /pending re-approval/],
    ['still approved', nk => { nk.detail.CurrentStatusId = 2; }, /pending re-approval/],
  ];
  for (const [label, change, warning] of cases) {
    await withStore(memory(), async () => {
      const nk = await approvedFake();
      await openApproved(nk, { id: 101 }, now);
      nk.ziyarat.IsZiyaratGroup = true;
      const update = nk.updateAnswer;
      nk.updateAnswer = async body => { const answer = await update(body); change(nk); return answer; };
      const rec = await sendForReapproval(nk, { id: 101, remark: 'Review' }, now);
      assert.equal(rec.reopen?.state, 'uncertain', label);
      assert.match(rec.reopen?.message || '', warning, label);
      assert.equal(rec.status, 'approved', label);
      assert.equal(snapshot().tours.length, 0, label);
      assert.equal(approvedList().tours.length, 1, label);
      assert.ok(approvedOpen()['101'], label);
      assert.deepEqual(nk.order, [UPDATE_TOUR], label);
    });
  }
});

test('a refresh cannot bypass a partial reset, and can confirm a later recovery without sending another update', () => withStore(memory(), async () => {
  const nk = await approvedFake();
  await openApproved(nk, { id: 101 }, now);
  const update = nk.updateAnswer;
  nk.updateAnswer = async body => {
    const answer = await update(body);
    nk.queues.re = [nk.detail];
    nk.approvedRows = [];
    assert.equal((await collectApprovals(nk, now + 1000)).tours.length, 0, 'in flight');
    nk.ziyarat.lstZiyaratSchedule = [{ Id: 8 }];
    return answer;
  };
  await sendForReapproval(nk, { id: 101, remark: 'Review' }, now);
  const held = await collectApprovals(nk, now + 60_000);
  assert.equal(held.tours.length, 0);
  assert.match(held.errors.join(' '), /Ziyarat schedules/);
  assert.equal((await searchApproved(nk, { refresh: true }, now)).tours.length, 1);
  assert.equal(records()['101'].status, 'approved');
  await assert.rejects(approveTour(nk, { id: 101, segments: SEGS, modifiedOn: nk.detail.ModifiedOn }), /not in the latest/);
  nk.ziyarat.lstZiyaratSchedule = [];
  const pending = nk.detail;
  nk.detail = { ...pending, CurrentStatusId: 2 };
  const stale = await collectApprovals(nk, now + 90_000);
  assert.equal(stale.tours.length, 0, 'a stale re-approval queue cannot override non-pending tour details');
  assert.match(stale.errors.join(' '), /pending re-approval/);
  nk.detail = pending;
  const recovered = await collectApprovals(nk, now + 120_000);
  assert.equal(recovered.tours[0].id, 101);
  assert.equal(records()['101'].reopen?.state, 'sent');
  assert.equal(records()['101'].status, 'reapproval-pending');
  assert.equal(approvedList().tours.length, 0);
  assert.deepEqual(approvedOpen(), {});
  assert.deepEqual(nk.order, [UPDATE_TOUR]);
}));

test('a cached earlier round cannot expose the tour in Re-approvals after a failed reset', () => withStore(memory(), async () => {
  const nk = await approvedFake();
  nk.queues.re = [row({ IsReApproval: true })];
  await collectApprovals(nk, now);
  const history = records()['101'].history;
  assert.equal(snapshot().tours.length, 1);
  nk.updateAnswer = () => ({ ReturnStatus: false, ReturnMessage: 'Locked' });
  const rec = await sendForReapproval(nk, { id: 101, remark: 'Review' }, now);
  assert.equal(rec.status, 'approved');
  assert.deepEqual(rec.history.slice(0, history.length), history);
  assert.equal(snapshot().tours.length, 0);
  assert.equal(approvedList().tours.length, 1);
}));

test('edited approved tours also stop before any applicant or approval write on incomplete deallocation', () => withStore(memory(), async () => {
  const nk = await approvedFake();
  const opened = await openApproved(nk, { id: 101 }, now);
  saveAccommodation({ id: 101, paxFaiz: 2, paxHotel: 2 });
  nk.transport.AccommodationSchedule = [{}];
  nk.updateAnswer = () => ({ ReturnStatus: true });
  const rec = await reapproveApproved(nk, { id: 101, modifiedOn: opened.tour.modifiedOn, segments: SEGS, faizApplicants: [501, 502] }, now);
  assert.match(rec.reopen?.message ?? '', /room allocations/);
  assert.equal(rec.status, 'approved');
  assert.deepEqual(nk.order, [UPDATE_TOUR]);
}));

test('two concurrent sends and an ambiguous update response cannot produce a second write', () => withStore(memory(), async () => {
  const nk = await approvedFake();
  nk.updateAnswer = () => ({});
  const send = () => sendForReapproval(nk, { id: 101, remark: 'Review' }, now);
  const results = await Promise.allSettled([send(), send()]);
  assert.equal(results.filter(r => r.status === 'rejected').length, 1);
  assert.equal(records()['101'].reopen?.state, 'uncertain');
  await assert.rejects(send(), /not sent twice/);
  assert.deepEqual(nk.order, [UPDATE_TOUR]);
  assert.equal(snapshot().tours.length, 0);
}));

test('portal rooms, split stays and sync history survive the reset, an in-flight pull and later empty NKERP schedules', async t => {
  // The store reads split stays as of today. Use the same Baghdad day as the fixture's pull.
  t.mock.timers.enable({ apis: ['Date'], now });
  for (const partial of [false, true]) {
    await withStore(memory(), async () => {
      const nk = await approvedFake();
      const ref = nk.detail.ReferenceNo;
      const stay = (itsId: string, tourRefNo = ref): StoredReservation => ({
        id: 'nkerp-' + itsId, itsId, tourRefNo, applicantName: 'Fixture ' + itsId, age: 40, category: 'Mumineen',
        gender: 'Female', family: 'F-1', idara: '', officeName: 'Test', groupLeadName: 'Fixture',
        arrivalDate: '2026-12-10', departureDate: '2026-12-14', createdAt: '', updatedAt: '', moneyGiven: 'No',
        building: 'Burhani', roomNumber: '101', nkerpBaseline: { building: 'Burhani', roomNumber: '101' }, isUploadedToPortal: true,
      });
      const blank = (r: StoredReservation) => ({ ...r, building: '', roomNumber: '', roomPeriods: undefined,
        nkerpBaseline: { building: '', roomNumber: '' }, isUploadedToPortal: false });
      const split = { ...stay('11'), roomPeriods: [{ from: '2026-12-10', building: 'Burhani', roomNumber: '101' },
        { from: '2026-12-12', building: 'Saifee', roomNumber: '202' }] };
      const other = stay('33', 'NKERP/TOUR/2026/102');
      write('rooms', [{ id: 'r', building: 'Burhani', roomNumber: '101' }]);
      write('history', [{ 'Tour ID': ref, ITS: '11', Arrival: '2026-12-10', Action: 'ALLOCATE', Result: 'done' }]);
      reconcileNkerp([split, stay('22'), other], now);
      const local = () => ({ stays: read<StoredReservation[]>('reservations', []).filter(r => r.tourRefNo === ref),
        rooms: read('rooms', []), history: read('history', []), removed: read('removed-stays', {}) });
      const original = local();
      assert.equal(original.stays.length, 2);
      assert.equal(original.stays[0].roomPeriods?.length, 2);
      assert.equal(original.history.length, 1);
      const update = nk.updateAnswer;
      let during: ReturnType<typeof local> | undefined;
      nk.updateAnswer = async body => {
        const answer = await update(body);
        reconcileNkerp([blank(split), blank(other)], now + 1000);
        during = local();
        if (partial) nk.ziyarat.lstZiyaratSchedule = [{}];
        return answer;
      };
      const record = await sendForReapproval(nk, { id: 101, remark: 'Review dates' }, now);
      assert.deepEqual(during, original, 'no empty-room overwrite or deletion mark during the write');
      assert.equal(record.reopen?.state, partial ? 'uncertain' : 'sent');
      assert.deepEqual(local(), original);
      reconcileNkerp([blank(split), blank(stay('22')), blank(other)], now + 60_000);
      assert.deepEqual(local(), original, 'the next scheduled pull leaves all saved room records intact');
      reconcileNkerp([stay('11'), blank(stay('22')), blank(other)], now + 120_000);
      assert.deepEqual(local(), original, 'a late partial schedule cannot collapse a split stay');
      assert.equal(read<StoredReservation[]>('reservations', []).find(r => r.itsId === '33')?.roomNumber, '', 'other tours still sync');
    });
  }
});

test('sends an approved Tour ID for re-approval with a required reason, moves it to the re-approvals and keeps its history', () => withStore(memory(), async () => {
  const nk = await approvedFake({ TransportItinerary: [] }); // an unsaved itinerary does not stop sending it back
  await openApproved(nk, { id: 101 }, now);
  await assert.rejects(sendForReapproval(nk, { id: 101, remark: '  ' }, now), /Enter the reason/);
  await assert.rejects(sendForReapproval(nk, { id: 101, remark: 'x'.repeat(501) }, now), /too long/);
  await assert.rejects(sendForReapproval(nk, { id: 999, remark: 'x' }, now), /Read the approved Tour IDs/);
  assert.deepEqual(nk.order, []);
  const rec = await sendForReapproval(nk, { id: 101, remark: ' Najaf is full on 12 Dec ', by: 'Admin B' }, now);
  assert.deepEqual(nk.order, [UPDATE_TOUR], 'one Update, no approval');
  assert.equal((nk.writes[0] as NkRecord).Remarks, 'Najaf is full on 12 Dec', 'NKERP keeps the reason in its Tour History');
  assert.equal(rec.status, 'reapproval-pending');
  assert.equal(rec.approvedFacts?.segments[0].city, 'KARBALA');
  const rev = rec.revisions!.at(-1)!;
  assert.deepEqual([rev.kind, rev.by, rev.previousStatus, rev.latestStatus, rev.note], ['sent-back', 'Admin B', 'Approved', 'Re-approval pending', 'Reason: Najaf is full on 12 Dec']);
  const t = snapshot().tours.find(x => x.id === 101)!;
  assert.equal(t.reapproval, true);
  assert.ok(!t.approvedEdit);
  assert.equal(t.modifiedOn, '2026-11-28T09:00:00', 'an approval carries NKERP\'s new ModifiedOn');
  assert.deepEqual(t.events.map(e => e.event), ['Tour request has been approved', 'Tour has been sent for re-approval']);
  assert.equal(approvedList().tours.length, 0);
  assert.deepEqual(approvedOpen(), {});
  // A refresh reads it from NKERP's re-approval queue: same record, same history.
  nk.queues.re = [{ ...nk.detail, TransportItinerary: row().TransportItinerary }];
  const before = records()['101'].history.length;
  await collectApprovals(nk, now + 60_000);
  assert.equal(records()['101'].status, 'reapproval-pending');
  assert.equal(records()['101'].history.length, before);
}));

test('a refused or unanswered send-back leaves the Tour ID approved, and an unanswered one is not sent twice', () => withStore(memory(), async () => {
  const nk = await approvedFake();
  nk.updateAnswer = () => ({ ReturnStatus: false, ReturnMessage: 'Locked' });
  let rec = await sendForReapproval(nk, { id: 101, remark: 'Check dates' }, now);
  assert.deepEqual([rec.reopen?.state, rec.reopen?.message, rec.status], ['refused', 'Locked', 'approved']);
  nk.updateAnswer = () => { throw new Error('socket hang up'); };
  rec = await sendForReapproval(nk, { id: 101, remark: 'Check dates' }, now);
  assert.deepEqual([rec.reopen?.state, rec.status], ['uncertain', 'approved']);
  await assert.rejects(sendForReapproval(nk, { id: 101, remark: 'Check dates' }, now), /not sent twice/);
  assert.equal(nk.order.length, 2);
  assert.equal(approvedList().tours.length, 1);
  assert.equal(snapshot().tours.length, 0);
}));

test('does not send back a trip that is over', () => withStore(memory(), async () => {
  const nk = await approvedFake({ StartDate: '2026-11-10T05:00:00', EndDate: '2026-11-14T05:00:00' });
  await assert.rejects(sendForReapproval(nk, { id: 101, remark: 'Check' }, now), /trip is over/);
  assert.deepEqual(nk.order, []);
}));

test('a Tour ID sent for re-approval again can be approved again; the same round is still never sent twice', () => withStore(memory(), async () => {
  const nk = new FullFake();
  const inQueue = (events: NkRecord[], modifiedOn: string) => { nk.queues.new = []; nk.detail = { ...nk.detail, ModifiedOn: modifiedOn }; nk.queues.re = [row({ IsReApproval: true, ModifiedOn: modifiedOn, TourEventHistory: events })]; };
  const sentAt = (d: Date) => ({ Event: 'Tour has been sent for re-approval', Remarks: 'New dates', ActionBy: 'TO', ActionOn: d.toISOString().slice(0, 19) });
  const first = sentAt(new Date(Date.now() - 3_600_000));
  inQueue([first], 'm1');
  await collectApprovals(nk, now);
  assert.equal((await approveTour(nk, { id: 101, segments: SEGS, modifiedOn: 'm1' }, now)).status, 're-approved');
  await collectApprovals(nk, now + 60_000); // NKERP still lists it for a moment
  await assert.rejects(approveTour(nk, { id: 101, segments: SEGS, modifiedOn: 'm1' }, now), /already accepted/);
  const history = records()['101'].history.length;
  inQueue([first, sentAt(new Date(Date.now() + 3_600_000))], 'm2');
  await collectApprovals(nk, now + 120_000);
  assert.ok(records()['101'].history.length >= history, 'the earlier approval stays in the history');
  assert.equal((await approveTour(nk, { id: 101, segments: SEGS, modifiedOn: 'm2' }, now)).status, 're-approved');
  assert.equal(nk.order.filter(x => x === APPROVE).length, 2);
}));

test('reads a Tour ID\'s passenger list, and keeps every approval event of a long NKERP history', () => withStore(memory(), async () => {
  const nk = new FullFake();
  nk.queues.new = [row({ TourEventHistory: [{ Event: 'Tour request has been approved', ActionOn: '2026-10-01T00:00:00' },
    ...Array.from({ length: 40 }, (_, i) => ({ Event: 'Room Allocation has been done', ActionOn: `2026-11-01T00:00:${i + 10}` }))] })];
  await collectApprovals(nk, now);
  assert.equal(snapshot().tours[0].events.length, 31);
  assert.equal(snapshot().tours[0].events[0].event, 'Tour request has been approved');
  nk.applicants = [
    { Id: 1, User: { ITSId: '40001', FirstName: 'Zair', LastName: 'One' }, DateOfBirth: '1980-05-01T00:00:00', Age: 46, GenderName: 'Male', IsLead: true, AccomodationOptionId: 2, Nationality: 'India' },
    { Id: 2, User: { ITSId: '40002', FirstName: 'Zair', LastName: 'Two' }, IsInfant: true, AccomodationOptionId: 3 },
    { Id: 3, User: { ITSId: '40003', FirstName: 'Left' }, IsCancellation: true }];
  const { passengers } = await tourPassengers(nk, 101);
  assert.deepEqual(passengers.map(a => [a.its, a.name, a.dob, a.gender, a.lead, a.infant, a.faiz, a.nationality]),
    [['40001', 'Zair One', '1980-05-01', 'Male', true, false, true, 'India'], ['40002', 'Zair Two', '', '', false, true, false, '']]);
  await assert.rejects(tourPassengers(nk, 999), /not in the planner/);
  nk.approvedRows = [row({ Id: 202, CurrentStatusId: 2 })];
  await searchApproved(nk, { refresh: true }, now);
  assert.equal((await tourPassengers(nk, 202)).passengers.length, 2, 'a Tour ID on the Approved list, not opened');
}));

test('View Applicants shows the details of NKERP\'s own list, passport included, without inactive applicants', () => withStore(memory(), async () => {
  const nk = new FullFake();
  await collectApprovals(nk, now);
  const zair = { Id: 1, User: { ITSId: '40001', FirstName: 'Zair' }, IsActive: true, BirthPlace: 'Surat', SafaiChitthiDate: '0001-01-01T00:00:00', AccomodationOptionId: 1,
    PassportNumber: 'P1', PassportFirstName: 'ZAIR', PassportLastName: 'ONE', PlaceOfIssue: 'Mumbai', PassportIssuesDate: '2020-01-02T00:00:00', PassportExpiryDate: '2030-01-01T00:00:00' };
  nk.applicants = [zair, { ...zair, Id: 2, IsActive: false }];
  const { passengers } = await tourPassengers(nk, 101);
  assert.deepEqual(passengers.map(a => [a.id, a.birthPlace, a.safaiChitthi, a.accommodation]), [[1, 'Surat', '', true]]);
  assert.deepEqual(passengers[0].passport, { number: 'P1', name: 'ZAIR ONE', issuedAt: 'Mumbai', issued: '2020-01-02', expires: '2030-01-01' });
}));
