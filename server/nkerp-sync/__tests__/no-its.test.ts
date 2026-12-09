/**
 * Zaereen without an ITS: NKERP lists some before their ITS is made. They are imported like everyone else and
 * matched by name for allocation, reallocation and the sync history.
 *   npm run test:sync
 */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { Reservation } from '../../../src/types/index.js';
import { memory } from '../sheets';
import { cleanIts, personKey } from '../util';
import { app, FakeNKERP, FILL, go, placed, row, T1 } from './fakes';

process.env.NAJAF_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'najaf-no-its-test-'));
const { guests, setup, write, localStore } = await import('../../local-store.js');
const { withStore } = await import('../../accommodation-store.js');
const { collectNkerp, reconcileNkerp } = await import('../../nkerp-pull.js');

/** An app row for someone without an ITS, keyed by name as the app builds it. */
const byName = (n: number, name: string, building = 'SAIFEE', room = '107') =>
  ({ ...row(n, personKey('', name), T1, building, room), name });

describe('person key', () => {
  it('treats blank, zero and placeholder ITS values as no ITS', () => {
    for (const v of [null, undefined, '', ' ', '0', '00000000', '-', 'NA', 'N/A', "'"]) assert.equal(cleanIts(v), '', String(v));
    assert.equal(cleanIts("'30123456"), '30123456');
    assert.equal(personKey(30123456, 'Ali'), '30123456');
    assert.equal(personKey(null, '  zainab   bai '), 'NAME:ZAINAB BAI');
    assert.equal(personKey('', ''), '');
  });
});

describe('sync by name', () => {
  it('allocates an applicant without an ITS to the room the app gives their name', async () => {
    const pending = { ...app(1, T1, ''), ITSId: null, ApplicantName: '  p1 ' };
    const { rep, tab } = await go([...FILL, byName(2, 'P1')], new FakeNKERP({ apps: [pending, app(2, T1, '222')] }));
    assert.deepEqual(rep.done.map((e) => [e.action, e.people]), [['allocate', ['p1']]]);
    assert.deepEqual(rep.done[0].by, ['ITS']);
    const logged = tab.appended.find((h) => h.Action === 'ALLOCATE')!;
    assert.deepEqual([logged.ITS, logged.Name, logged['Sheet Room']], ['', 'p1', '107']);
    // The next run finds them again by name.
    assert.deepEqual([...memory(tab.appended, '2026-01-01').keys()], [JSON.stringify([T1, 'NAME:P1'])]);
  });

  it('reallocates someone without an ITS by name', async () => {
    const fake = new FakeNKERP({ occ: placed('SAIFEE', '107', '2026-11-20', '2026-11-22', 1, '', T1) });
    const { rep } = await go([...FILL, byName(2, 'P1', 'SAIFEE', '108')], fake);
    assert.deepEqual(rep.done.map((e) => [e.action, e.group]), [['reallocate', `${T1} Saifee 108`]]);
    assert.equal(rep.problems.length, 0);
  });

  it('never guesses between two people with the same name and no ITS', async () => {
    const twins = [{ ...app(1, T1, ''), ApplicantName: 'Ali' }, { ...app(2, T1, ''), ApplicantName: 'ALI' }];
    const { rep } = await go([...FILL, byName(2, 'Ali')], new FakeNKERP({ apps: twins }), { apply: false });
    assert.deepEqual(rep.planned, []);
    assert.ok('same name twice on a tour without ITS (skipped)' in rep.notes);
  });
});

describe('import without ITS', () => {
  const now = Date.parse('2026-11-21T10:00:00+03:00');
  const start = '2026-11-20T11:00:00';
  const end = '2026-11-23T09:00:00';
  const tours = { tourList: async () => [{ TourReferenceId: 'A', TourSubvenuePlan: [
    { SubvenueId: 3, SubvenueName: 'Najaf', StartDateTimeZone: start, EndDateTimeZone: end, AccomudationStatusID: 2 }],
    ApplicantList: [{ ITSId: null, ApplicantName: 'Fatema Bai' }] }] };

  it('imports every NKERP entry, with its room, when the ITS is not made yet', async () => {
    const records = await collectNkerp({
      pending: async () => [{ ITSId: null, ApplicantName: 'Husain Bhai', TourRefenceNO: 'A', SubVenueID: 3,
        TourIternaryDates: [{ ArrivalDate: start, DepartureDate: end }] },
      { ITSId: 0, ApplicantName: 'Ammar Bhai', TourRefenceNO: 'A', SubVenueID: 3,
        TourIternaryDates: [{ ArrivalDate: start, DepartureDate: end }] }],
      currentForTours: async () => [{ OccupiedDate: '2026-11-21', PropertyName: 'BURHANI', RoomNo: '101',
        RoomAllocatedDates_Current: [{ AppicantITSId: null, ApplicantId: 7, ApplicantName: 'Husain  Bhai', TourReferenceNo: 'A' }] }],
    }, tours, '2026-11-21', now);
    const got = Object.fromEntries(records.map((r) => [r.applicantName, [r.itsId, r.building, r.roomNumber]]));
    assert.deepEqual(got, {
      'Husain Bhai': ['', 'Burhani', '101'], 'Ammar Bhai': ['', '', ''], 'Fatema Bai': ['', '', ''],
    });
    withStore(localStore, () => {
      setup();
      assert.equal(reconcileNkerp(records, now).changed, 3);
      assert.equal(guests().length, 3);
      assert.equal(reconcileNkerp(records, now).changed, 0);   // the same people again, not new ones
    });
  });

  it('keeps the saved stay and its room once NKERP gives the ITS', () => withStore(localStore, () => {
    const stay = (its: string): Reservation => ({ id: 'x', tourRefNo: 'B', itsId: its, applicantName: 'Sakina Bai', age: 30,
      category: 'Mumineen', gender: 'Female', family: 'F-1', idara: '', officeName: 'Test', groupLeadName: '',
      building: '', roomNumber: '', moneyGiven: 'No', isUploadedToPortal: false, arrivalDate: '2026-11-20',
      departureDate: '2026-11-23', departureTime: '9:00 AM', createdAt: '', updatedAt: '' });
    write('reservations', []);
    reconcileNkerp([stay('')], now);
    const saved = guests()[0];
    write('reservations', [{ ...saved, building: 'Saifee', roomNumber: '107', localFields: ['building', 'roomNumber'] }]);
    reconcileNkerp([stay('30123456')], now);
    assert.deepEqual(guests().map((r) => [r.id, r.itsId, r.building, r.roomNumber]), [[saved.id, '30123456', 'Saifee', '107']]);
  }));
});
