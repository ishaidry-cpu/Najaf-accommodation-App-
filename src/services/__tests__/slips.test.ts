import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Reservation, Room } from '../../types';
import { buildSimpleSlipEntries } from '../../components/ReceptionDailySlipModal.tsx';
import { moveToRoom } from '../roomPeriods.ts';

const stay = (id: string, building: string, roomNumber: string, over: Partial<Reservation> = {}) => ({
  id, itsId: id, applicantName: `Zair ${id}`, age: 40, category: 'Mumineen', gender: 'Male', family: id, tourRefNo: `T${id}`, officeName: 'Office',
  groupLeadName: '', arrivalDate: '2027-01-01', departureDate: '2027-01-06', building, roomNumber, moneyGiven: 'No', isUploadedToPortal: false,
  createdAt: '', updatedAt: '', ...over,
}) as Reservation;
const rooms = [['Burhani', '101'], ['Saifee', '205'], ['Mohammedi', '107'], ['Badri', '103']].map(([building, roomNumber]) => ({ id: building, building, roomNumber }) as Room);
const slip = (list: Reservation[], date: string, type: 'arrival' | 'departure') => {
  const s = buildSimpleSlipEntries(list, list, date, type, rooms);
  return [...s.sections.map((b) => `${b.heading}: ${b.entries.map((e) => [e.roomNumber, e.roomNote].filter(Boolean).join(', ')).join('; ')}`),
    `Unallotted: ${s.unallotted.map((e) => e.paxNamesDisplay).join('; ')}`];
};

test('every allotted zair is under their own building, and only zaereen without a room are unallotted', () => {
  const list = [stay('1', 'Burhani', '101'), stay('2', 'SAIFEE', '205'), stay('3', 'Mohammedi', '107'), stay('4', 'Badri', '103'),
    stay('5', 'Badri', ''), stay('6', 'Qasr Nobola', '9')];
  const expected = ['Burhani Faiz: 101', 'Saifee Faiz: 205', 'Mohammadi Faiz: 107', 'Badri Faiz: 103', 'Qasr Nobola Faiz: 9', 'Unallotted: Zair 5'];
  assert.deepEqual(slip(list, '2027-01-01', 'arrival'), expected);
  assert.deepEqual(slip(list, '2027-01-06', 'departure'), expected);
});

test('a room change: the arrival slip has the first room, the departure list the last', () => {
  const list = [moveToRoom(stay('1', 'Burhani', '101'), { building: 'Badri', roomNumber: '103' }, { from: '2027-01-03' })];
  assert.deepEqual(slip(list, '2027-01-01', 'arrival'), ['Burhani Faiz: 101, Then Badri Faiz 103 from 3 Jan', 'Saifee Faiz: ', 'Mohammadi Faiz: ', 'Badri Faiz: ', 'Unallotted: ']);
  assert.deepEqual(slip(list, '2027-01-06', 'departure'), ['Burhani Faiz: ', 'Saifee Faiz: ', 'Mohammadi Faiz: ', 'Badri Faiz: 103, Earlier Burhani Faiz 101 until 3 Jan', 'Unallotted: ']);
});
