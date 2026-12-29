/**
 * NKERP date changes and deleted stays: a moved stay updates its saved record, and a deletion only hides the
 * exact stay that was deleted.   npm run test:sync
 */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { StoredReservation } from '../../nkerp-pull.js';

process.env.NAJAF_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'najaf-dates-test-'));
process.env.NAJAF_AUTO_PULL = 'false';
const { guests, read, setup, write, localStore } = await import('../../local-store.js');
const { withStore } = await import('../../accommodation-store.js');
const { reconcileNkerp, removalKey } = await import('../../nkerp-pull.js');
const { accommodationApi } = await import('../../accommodation-api.js');

const now = Date.parse('2026-11-21T10:00:00+03:00');
/** An NKERP stay as collectNkerp builds it. */
const nkerp = (its: string, arrival: string, departure: string, room = ''): StoredReservation => ({
  id: 'nkerp-'+its+arrival, tourRefNo: 'NKERP/TOUR/2026/3737', tourId: 'NKERP/TOUR/2026/3737', itsId: its,
  applicantName: 'Zair '+its, age: '40', gender: 'Female', category: 'Mumineen', family: 'F-1', familyNo: 'F-1',
  idara: '', officeName: 'Hakimi Tours And Travels', groupLeadName: 'Zair '+its,
  arrivalDate: arrival.slice(0,10), arrivalTime: arrival.slice(11,16), rawArrivalStr: arrival, arrivalDateTime: arrival,
  departureDate: departure.slice(0,10), departureTime: departure.slice(11,16), rawDepartureStr: departure, departureDateTime: departure,
  building: room ? 'Burhani' : '', roomNumber: room, nkerpBaseline: { building: room ? 'Burhani' : '', roomNumber: room },
  isUploadedToPortal: Boolean(room), moneyGiven: 'No', paxCount: 1, createdAt: '', updatedAt: '',
});
const reset = () => { setup(); write('reservations', []); write('removed-stays', {}); write('hidden-stays', []); };
const api = accommodationApi();
const call = (route: string, body?: unknown) => api.fetch(new Request('http://app'+route, body === undefined ? undefined :
  { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));

test('a stay NKERP moves to dates that do not overlap updates the saved stay instead of adding a second one', () => withStore(localStore, () => {
  reset();
  reconcileNkerp([nkerp('1', '2026-11-22T11:00:00', '2026-11-24T19:00:00')], now);
  const [saved] = guests();
  write('reservations', [{ ...saved, building: 'Saifee', roomNumber: '305', allocationObservedOnly: false, localFields: ['roomNumber','building'] }]);
  assert.equal(reconcileNkerp([nkerp('1', '2026-11-28T11:00:00', '2026-12-02T19:00:00')], now).changed, 1);
  const stays = guests();
  assert.equal(stays.length, 1);
  assert.deepEqual([stays[0].id, stays[0].arrivalDate, stays[0].departureDate, stays[0].departureTime, stays[0].roomNumber],
    [saved.id, '2026-11-28', '2026-12-02', '08:00 AM', '305']);
}));

test('the Idara follows NKERP when changed or cleared, stays when NKERP leaves it out, and an edit here wins', () => withStore(localStore, () => {
  reset();
  const pull = (idara?: string) => {
    reconcileNkerp([{ ...nkerp('1', '2026-11-22T11:00:00', '2026-11-24T19:00:00'), idara }], now);
    return guests()[0].idara;
  };
  assert.deepEqual([pull('Attalimiyah'), pull('Muntasebeen'), pull(undefined), pull('')], ['Attalimiyah', 'Muntasebeen', 'Muntasebeen', '']);
  write('reservations', [{ ...guests()[0], idara: 'Typed here', localFields: ['idara'] }]);
  assert.deepEqual([pull('Attalimiyah'), pull('')], ['Typed here', 'Typed here']);
}));

const flagged = () => (guests() as StoredReservation[]).filter(r => r.nkerpDeletedAt).map(r => r.itsId+' '+r.arrivalDate);

test('a stay deleted in NKERP is kept and marked, and the mark goes once NKERP lists it again', () => withStore(localStore, () => {
  reset();
  const a = nkerp('1', '2026-11-22T11:00:00', '2026-11-24T19:00:00', '203');
  const b = nkerp('2', '2026-11-22T11:00:00', '2026-11-24T19:00:00');
  reconcileNkerp([a, b], now);
  assert.deepEqual(flagged(), []);
  assert.equal(reconcileNkerp([b], now).changed, 1);
  assert.deepEqual([guests().length, flagged()], [2, ['1 2026-11-22']]);
  assert.equal(guests().find(r => r.itsId === '1')?.roomNumber, '203');
  assert.equal(reconcileNkerp([b], now).changed, 0);
  reconcileNkerp([a, b], now);
  assert.deepEqual([guests().length, flagged()], [2, []]);
  // An empty answer is not a deletion of everyone.
  assert.equal(reconcileNkerp([], now).changed, 0);
}));

test('one of two stays on a tour deleted in NKERP is kept and marked, with or without a room', () => withStore(localStore, () => {
  reset();
  const first = nkerp('2', '2026-11-22T11:00:00', '2026-11-24T19:00:00');
  const second = nkerp('2', '2026-11-28T11:00:00', '2026-12-02T19:00:00', '305');
  reconcileNkerp([first, second], now);
  reconcileNkerp([second], now);
  assert.deepEqual([guests().length, flagged()], [2, ['2 2026-11-22']]);
}));

test('a stay past NKERP\'s own departure window is not marked, though the app keeps it until 8:00 AM', () => withStore(localStore, () => {
  reset();
  const ends = nkerp('8', '2026-11-20T11:00:00', '2026-11-22T01:00:00');
  const other = nkerp('9', '2026-11-22T11:00:00', '2026-11-30T19:00:00');
  reconcileNkerp([ends, other], now);
  reconcileNkerp([other], Date.parse('2026-11-25T05:00:00+03:00'));
  assert.deepEqual([guests().length, flagged()], [2, []]);
}));

test('entries made in the portal are never marked, moved, overwritten or removed by a pull', async () => {
  await withStore(localStore, async () => {
    reset();
    const { nkerpBaseline: _, ...typed } = { ...nkerp('3', '2099-11-22T11:00:00', '2099-11-24T19:00:00'), id: 'b2a-1', category: 'B to A',
      building: 'Saifee', roomNumber: '305', departureDate: '2099-11-26' };
    // The browser cannot claim an entry came from NKERP.
    const saved = await call('/api/changes', { collection: 'reservations', changes: [{ id: 'b2a-1', before: null,
      after: { ...typed, nkerpBaseline: { building: '', roomNumber: '' }, nkerpDeletedAt: 'x', nkerpDates: 'x' } }] });
    assert.equal(saved.status, 200);
    const entry = () => (guests() as StoredReservation[]).find(r => r.id === 'b2a-1')!;
    const before = entry();
    assert.deepEqual([before.nkerpBaseline, before.nkerpDeletedAt, before.nkerpDates], [undefined, undefined, undefined]);
    // NKERP lists nothing for the guest, then the same guest and tour on other dates.
    reconcileNkerp([nkerp('4', '2099-11-22T11:00:00', '2099-11-24T19:00:00')], now);
    reconcileNkerp([nkerp('3', '2099-11-28T11:00:00', '2099-12-02T19:00:00')], now);
    assert.deepEqual(entry(), before);
    assert.equal(guests().length, 3);
    // NKERP lists that very stay: now an NKERP entry, with everything the admin typed.
    reconcileNkerp([nkerp('3', '2099-11-22T11:00:00', '2099-11-24T19:00:00')], now);
    assert.ok(entry().nkerpBaseline);
    assert.deepEqual([entry().departureDate, entry().roomNumber, entry().category], ['2099-11-26', '305', 'B to A']);
  });
});

test('a pull never writes a moved NKERP stay over a portal entry for the same guest and day', () => withStore(localStore, () => {
  reset();
  const { nkerpBaseline: _, ...manual } = { ...nkerp('5', '2026-11-28T11:00:00', '2026-11-30T19:00:00'), id: 'res-1' };
  const linked = { ...nkerp('5', '2026-11-28T11:00:00', '2026-11-30T19:00:00'), id: 'nkerp-x', localFields: ['arrivalDate'],
    nkerpDates: '["2026-11-22","11:00","2026-11-30","19:00"]' };
  write('reservations', [manual, linked]);
  reconcileNkerp([nkerp('5', '2026-11-22T11:00:00', '2026-11-30T19:00:00')], now);
  assert.deepEqual(guests().map(r => r.id).sort(), ['nkerp-x', 'res-1']);
}));

test('a marked stay the admin deletes goes for good, and is imported again if NKERP lists it again', async () => {
  await withStore(localStore, async () => {
    reset();
    const gone = nkerp('6', '2026-11-22T11:00:00', '2026-11-24T19:00:00');
    const other = nkerp('7', '2026-11-22T11:00:00', '2026-11-24T19:00:00');
    reconcileNkerp([gone, other], now);
    reconcileNkerp([other], now);
    const row = guests().find(r => r.itsId === '6')!;
    await call('/api/changes', { collection: 'reservations', changes: [{ id: row.id, before: row, after: null }] });
    reconcileNkerp([other], now);
    assert.deepEqual(guests().map(r => r.itsId), ['7']);
    reconcileNkerp([gone, other], now);
    assert.equal(guests().length, 2);
  });
});

test("NKERP's new dates replace an earlier date edit in the app; an unchanged NKERP date keeps the edit", () => withStore(localStore, () => {
  reset();
  reconcileNkerp([nkerp('3', '2026-11-22T11:00:00', '2026-11-24T19:00:00')], now);
  const [saved] = guests();
  write('reservations', [{ ...saved, departureTime: '08:00', localFields: ['departureTime'] }]);
  reconcileNkerp([nkerp('3', '2026-11-22T11:00:00', '2026-11-24T19:00:00')], now);
  assert.equal(guests()[0].departureTime, '08:00');
  reconcileNkerp([nkerp('3', '2026-11-22T11:00:00', '2026-11-25T19:00:00')], now);
  assert.deepEqual([guests()[0].departureDate, guests()[0].departureTime, (guests()[0] as StoredReservation).localFields], ['2026-11-25', '08:00 AM', []]);
}));

test('NKERP stays take the 10:00 AM arrival and 8:00 AM departure; a time changed in the app is kept', () => withStore(localStore, () => {
  reset();
  reconcileNkerp([nkerp('6', '2026-11-22T00:00:00', '2026-11-24T23:59:00')], now);
  const [saved] = guests();
  assert.deepEqual([saved.arrivalTime, saved.departureTime], ['10:00 AM', '08:00 AM']);
  write('reservations', [{ ...saved, departureTime: '06:30 AM', localFields: ['departureTime'] }]);
  reconcileNkerp([nkerp('6', '2026-11-22T00:00:00', '2026-11-24T23:59:00')], now);
  assert.deepEqual([guests()[0].arrivalTime, guests()[0].departureTime], ['10:00 AM', '06:30 AM']);
}));

test('records saved before NKERP dates were tracked follow a changed NKERP day even when the dates were edited', () => withStore(localStore, () => {
  reset();
  const manual = { ...nkerp('4', '2026-11-22T11:00:00', '2026-11-24T19:00:00'), id: 'manual-4',
    localFields: ['arrivalDate','departureDate','departureTime','rawDepartureStr','departureDateTime'] };
  write('reservations', [manual]);
  reconcileNkerp([nkerp('4', '2026-11-22T11:00:00', '2026-11-26T19:00:00')], now);
  assert.deepEqual([guests().length, guests()[0].id, guests()[0].departureDate], [1, 'manual-4', '2026-11-26']);
}));

test('a deleted stay stays hidden and listed until NKERP moves it; restoring brings it straight back', async () => {
  await withStore(localStore, async () => {
    reset();
    reconcileNkerp([nkerp('5', '2026-11-22T11:00:00', '2026-11-24T19:00:00')], now);
    const [saved] = guests();
    const deleted = await call('/api/changes', { collection: 'reservations', changes: [{ id: saved.id, before: saved, after: null }] });
    assert.equal(deleted.status, 200);
    assert.equal(reconcileNkerp([nkerp('5', '2026-11-22T11:00:00', '2026-11-24T19:00:00')], now).changed, 0);
    const hidden = read<{key:string; its:string}[]>('hidden-stays', []);
    assert.deepEqual(hidden.map(h => h.its), ['5']);
    assert.equal(((await (await call('/api/status')).json()) as {hiddenStays:number}).hiddenStays, 1);
    // NKERP moves the departure: a different stay, so it comes back.
    assert.equal(reconcileNkerp([nkerp('5', '2026-11-22T11:00:00', '2026-11-25T19:00:00')], now).changed, 1);
    assert.equal(guests().length, 1);
    assert.deepEqual(read('hidden-stays', []), []);

    // Deleted again, then restored from the Zaereen page.
    const [again] = guests();
    await call('/api/changes', { collection: 'reservations', changes: [{ id: again.id, before: again, after: null }] });
    reconcileNkerp([nkerp('5', '2026-11-22T11:00:00', '2026-11-25T19:00:00')], now);
    assert.equal(guests().length, 0);
    const restore = await call('/api/hidden-stays/restore', { keys: [removalKey(again)] });
    assert.deepEqual(await restore.json(), { restored: 1 });
    assert.equal(reconcileNkerp([nkerp('5', '2026-11-22T11:00:00', '2026-11-25T19:00:00')], now).changed, 1);
    assert.equal(guests().length, 1);
  });
});

test('an older deletion (expiry only) hides the same stay but not one whose departure NKERP changed', () => withStore(localStore, () => {
  reset();
  const stay = nkerp('6', '2026-11-22T11:00:00', '2026-11-24T19:00:00');
  write('removed-stays', { [removalKey(stay)]: Date.parse('2026-11-27T19:00:00+03:00') });
  assert.equal(reconcileNkerp([stay], now).changed, 0);
  assert.equal(read<unknown[]>('hidden-stays', []).length, 1);
  assert.equal(reconcileNkerp([nkerp('6', '2026-11-22T11:00:00', '2026-11-25T19:00:00')], now).changed, 1);
  assert.equal(guests().length, 1);
}));

test('rooms changed by date in the app survive a pull, reach the sync, and count as uploaded only when NKERP has every night', () => withStore(localStore, async () => {
  reset();
  const at = Date.now();
  const on = (n: number) => new Date(at + n * 86_400_000).toISOString().slice(0, 10);
  const source = nkerp('1', `${on(2)}T11:00:00`, `${on(7)}T19:00:00`, '101');
  reconcileNkerp([source], at);
  const [saved] = guests();
  const roomPeriods = [{ from: on(2), building: 'Burhani', roomNumber: '101' }, { from: on(4), building: 'Saifee', roomNumber: '205' }];
  assert.equal((await call('/api/changes', { collection: 'reservations', changes: [{ id: saved.id, before: saved, after: { roomPeriods } }] })).status, 200);
  reconcileNkerp([source], at);
  assert.deepEqual([guests()[0].roomPeriods, guests()[0].roomNumber, guests()[0].isUploadedToPortal], [roomPeriods, '101', false]);
  assert.equal(reconcileNkerp([{ ...source, roomPeriods }], at).changed, 1);
  assert.equal(guests()[0].isUploadedToPortal, true);
  const dated = guests()[0];
  assert.equal((await call('/api/changes', { collection: 'reservations', changes: [{ id: dated.id, before: dated, after: { roomNumber: '110' } }] })).status, 200);
  assert.deepEqual([guests()[0].roomPeriods, guests()[0].roomNumber], [undefined, '110']);
  // The day of the change makes the new room the stay's current one without anyone editing it.
  write('reservations', [{ ...guests()[0], roomPeriods: [{ ...roomPeriods[0], from: on(-3) }, { ...roomPeriods[1], from: on(-1) }], arrivalDate: on(-3) }]);
  assert.deepEqual([guests()[0].building, guests()[0].roomNumber], ['Saifee', '205']);
}));

test('a room change NKERP reports is imported night by night, keeping rooms from before the nights it lists', () => withStore(localStore, () => {
  reset();
  const base = nkerp('1', '2026-11-14T11:00:00', '2026-11-26T19:00:00', '101');
  const room = (from: string, roomNumber: string) => ({ from, building: 'Burhani', roomNumber });
  reconcileNkerp([{ ...base, roomPeriods: [room('2026-11-14', '101')] }], now);
  assert.equal(guests()[0].roomPeriods, undefined);
  // Three days on NKERP lists only nights from the 17th, all in the new room.
  const later = { ...base, roomNumber: '205', roomPeriods: [room('2026-11-17', '205')] };
  assert.equal(reconcileNkerp([later], now).changed, 1);
  assert.deepEqual(guests()[0].roomPeriods, [room('2026-11-14', '101'), room('2026-11-17', '205')]);
  assert.equal(reconcileNkerp([later], now).changed, 0);
}));
