import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Reservation, Room } from '../../types';
import { byRoom, moveToRoom, perRoom, roomOn, roomsText, settleRooms, stayRooms, withRoomOn } from '../roomPeriods.ts';
import { checkRoomAllotmentAvailability, faizHeading, getRoomStatusOnDate, slipBuildings } from '../storage.ts';
import { departurePoint } from '../stayTimes.ts';

const stay = (over: Partial<Reservation> = {}) => ({
  id: 'a', itsId: '1', applicantName: 'Zair', age: 40, category: 'Mumineen', gender: 'Male', family: 'F-1', tourRefNo: 'T1',
  officeName: '', groupLeadName: '', arrivalDate: '2027-01-01', departureDate: '2027-01-06', building: 'Burhani', roomNumber: '101',
  moneyGiven: 'No', isUploadedToPortal: false, createdAt: '', updatedAt: '', ...over,
}) as Reservation;
const room = (building: string, roomNumber: string, capacity = 1): Room => ({ id: building + roomNumber, building, roomNumber, floor: 1, capacity,
  buffer: 0, category: 'Category B (Standard)', status: 'available', amenities: [] });
const R205 = { building: 'Saifee', roomNumber: '205' };
const spans = (r: Reservation) => stayRooms(r).map((p) => `${p.roomNumber} ${p.from.slice(8)}-${p.to.slice(8)}`);

test('a change on the 3rd: two nights in the old room, three in the new one, never both', () => {
  const r = moveToRoom(stay(), R205, { from: '2027-01-03' }, 'Medical');
  assert.deepEqual(spans(r), ['101 01-03', '205 03-06']);
  assert.deepEqual(['01', '02', '03', '05', '06'].map((d) => roomOn(r, `2027-01-${d}`).roomNumber), ['101', '101', '205', '205', '205']);
  const [change] = r.roomChangeHistory!;
  assert.deepEqual([change.fromRoom, change.toRoom, change.nightsFrom, change.nightsTo, change.reason], ['101', '205', '2027-01-03', '2027-01-06', 'Medical']);
  assert.equal(roomsText(r), 'Burhani 101 → Saifee 205 from 3 Jan');
});

test('a period between two dates leaves the rooms before and after it alone, and every change stays in the history', () => {
  const once = moveToRoom(stay(), R205, { from: '2027-01-03' });
  const twice = moveToRoom(once, { building: 'Badri', roomNumber: '201' }, { from: '2027-01-02', to: '2027-01-04' });
  assert.deepEqual(spans(twice), ['101 01-02', '201 02-04', '205 04-06']);
  assert.deepEqual(twice.roomChangeHistory!.map((c) => `${c.fromRoom}>${c.toRoom} ${c.nightsFrom!.slice(8)}-${c.nightsTo!.slice(8)}`),
    ['101>205 03-06', '101>201 02-03', '205>201 03-04']);
  // Back to one room for the whole stay.
  const whole = moveToRoom(twice, R205);
  assert.deepEqual([whole.roomPeriods, whole.roomNumber, spans(whole)], [undefined, '205', ['205 01-06']]);
});

test('the room dates follow the stay when its dates move, and the current room follows the calendar', () => {
  const r = moveToRoom(stay(), R205, { from: '2027-01-03' });
  assert.deepEqual(spans({ ...r, departureDate: '2027-01-08' }), ['101 01-03', '205 03-08']);
  assert.deepEqual(spans({ ...r, arrivalDate: '2027-01-04', departureDate: '2027-01-08' }), ['205 04-08']);
  assert.deepEqual(spans({ ...r, departureDate: '2027-01-03' }), ['101 01-03']);
  assert.deepEqual(['2026-12-30', '2027-01-02', '2027-01-03', '2027-02-01'].map((d) => withRoomOn(r, d).roomNumber), ['101', '101', '205', '205']);
});

test('the old room is free for the night of the change and the new one is taken from it', () => {
  const list = [moveToRoom(stay(), R205, { from: '2027-01-03' })];
  const rooms = [room('Burhani', '101'), room('Saifee', '205')];
  const status = (i: number) => ['01', '02', '03', '05', '06'].map((d) => getRoomStatusOnDate(rooms[i], `2027-01-${d}`, list)[0]).join('');
  assert.deepEqual([status(0), status(1)], ['ooaaa', 'aaooa']);
  const fits = (r: Room, from: string, to: string) => checkRoomAllotmentAvailability(r.building, r.roomNumber, from, to, rooms, list).allowed;
  assert.deepEqual([fits(rooms[0], '2027-01-03', '2027-01-06'), fits(rooms[0], '2027-01-02', '2027-01-04'),
    fits(rooms[1], '2027-01-01', '2027-01-03'), fits(rooms[1], '2027-01-01', '2027-01-04')], [true, false, true, false]);
});

test('beds are counted night by night: guests whose nights do not meet never add up', () => {
  const list = [stay({ id: 'x', departureDate: '2027-01-03' }), stay({ id: 'y', arrivalDate: '2027-01-03' })];
  const two = [room('Burhani', '101', 2)];
  const check = checkRoomAllotmentAvailability('Burhani', '101', '2027-01-01', '2027-01-06', two, list);
  assert.deepEqual([check.allowed, check.currentOccupancy], [true, 1]);
});

test('each room of a stay is listed on its own, for who is in a room and for the reports', () => {
  const saved = moveToRoom(stay({ departureTravel: [{ kind: 'flight', serviceDate: '2027-01-06', location: 'Najaf Airport', localTime: '2027-01-06T16:00' }] }), R205, { from: '2027-01-03' });
  const [first, second] = byRoom([saved]);
  assert.deepEqual([first.departureDate, departurePoint(first), departurePoint(second)], ['2027-01-03', 'Moves to Saifee 205', 'Najaf Airport – 4:00 PM']);
  assert.deepEqual(byRoom([stay()])[0], stay());
  assert.deepEqual(perRoom([saved]).map((r) => [r.roomNumber, r.roomNights, r.departureDate]), [['101', '1 Jan – 3 Jan', '2027-01-06'], ['205', '3 Jan – 6 Jan', '2027-01-06']]);
});

test('setting the room without dates means the whole stay', () => {
  const r = moveToRoom(stay(), R205, { from: '2027-01-03' });
  assert.equal(settleRooms(r, { ...r, roomNumber: '110' }).roomPeriods, undefined);
  assert.equal(settleRooms(r, { ...r, age: 41 }).roomPeriods, r.roomPeriods);
});

test('slip headings name all four buildings, however Mohammadi is spelt, and any other building with rooms', () => {
  assert.deepEqual(slipBuildings([]).map(faizHeading), ['Burhani Faiz', 'Saifee Faiz', 'Mohammadi Faiz', 'Badri Faiz']);
  assert.deepEqual(['MOHAMMEDI', 'Mohammadi Hotel', 'badri'].map(faizHeading), ['Mohammadi Faiz', 'Mohammadi Faiz', 'Badri Faiz']);
  assert.deepEqual(slipBuildings([room('Mohammedi', '101'), room('Qasr Nobola', '1')]).length, 5);
});
