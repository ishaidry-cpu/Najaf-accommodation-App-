import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Reservation, Room } from '../../types';
import { buildRoomAllocationReport, isStayingOn, reportBuildings } from '../roomAllocationReport';
import { roomAllocationWorkbook } from '../roomAllocationExport';

const room = (building: string, roomNumber: string, over: Partial<Room> = {}): Room => ({
  id: `rm-${building}-${roomNumber}`, building, roomNumber, floor: Number(roomNumber[0]) || 0, capacity: 3,
  category: 'Category B (Standard)', status: 'available', amenities: [], ...over,
});

let seq = 0;
const zair = (building: string, roomNumber: string, arrivalDate: string, departureDate: string, over: Partial<Reservation> = {}): Reservation => ({
  id: `z${++seq}`, itsId: String(30000000 + seq), applicantName: `Zair ${seq}`, age: 40, category: 'Mumineen', gender: 'Male',
  family: 'F-1', idara: '', tourRefNo: 'NKERP/TOUR/2026/1333', officeName: 'Mumbai', groupLeadName: 'Lead',
  arrivalDate, departureDate, building, roomNumber, moneyGiven: 'No', isUploadedToPortal: false,
  createdAt: '', updatedAt: '', ...over,
});

const rooms = [
  room('Saifee', '101'), room('Saifee', '102'),
  room('Burhani', 'G1'),
  room('Badri', '103', { status: 'blocked', blockedReason: 'Leak' }),
  room('Mohammedi', '201', { capacity: 2 }),
];

test('every building with rooms is in the report, an added building included, in inventory order', () => {
  assert.deepEqual(reportBuildings(rooms, []), ['Burhani', 'Saifee', 'Badri', 'Mohammedi']);
});

test('a building that only an allocation names is still reported', () => {
  const list = reportBuildings(rooms, [zair('Qasr Nobola', '5', '2026-11-28', '2026-11-30')]);
  assert.equal(list.at(-1), 'Qasr Nobola');
});

test('rooms show occupied, part occupied, vacant and blocked for the date, with names and Tour IDs', () => {
  const res = [
    zair('Saifee', '101', '2026-11-27', '2026-11-30'),
    zair('saifee hotel', '101', '2026-11-27', '2026-11-30'),
    zair('SAIFEE', '101', '2026-11-28', '2026-12-01'),
    zair('Mohammedi', '201', '2026-11-28', '2026-11-29', { tourRefNo: 'NKERP/TOUR/2026/1400' }),
    zair('Saifee', '102', '2026-11-20', '2026-11-28'), // left that morning
  ];
  const report = buildRoomAllocationReport(rooms, res, { date: '2026-11-28' });
  const saifee = report.buildings.find((b) => b.building === 'Saifee')!;
  const r101 = saifee.rows.find((r) => r.roomNumber === '101')!;
  assert.equal(r101.status, 'Occupied');
  assert.equal(r101.pax, 3);
  assert.equal(r101.vacant, 0);
  assert.deepEqual(r101.tourIds, ['2026/1333']);
  assert.equal(saifee.rows.find((r) => r.roomNumber === '102')!.status, 'Vacant');

  const moh = report.buildings.find((b) => b.building === 'Mohammedi')!.rows[0];
  assert.equal(moh.status, 'Part occupied');
  assert.equal(moh.vacant, 1);
  assert.equal(moh.occupants[0].tourId, '2026/1400');

  assert.equal(report.buildings.find((b) => b.building === 'Badri')!.rows[0].status, 'Blocked');
  assert.equal(report.totals.rooms, 5);
  assert.equal(report.totals.pax, 4);
});

test('one building only, and later stays listed as next in the from-date scope', () => {
  const res = [zair('Burhani', 'G1', '2026-12-05', '2026-12-08')];
  const onDate = buildRoomAllocationReport(rooms, res, { date: '2026-11-28', building: 'burhani' });
  assert.deepEqual(onDate.buildings.map((b) => b.building), ['Burhani']);
  assert.equal(onDate.buildings[0].rows[0].occupants.length, 0);

  const later = buildRoomAllocationReport(rooms, res, { date: '2026-11-28', building: 'Burhani', scope: 'from_date' });
  const g1 = later.buildings[0].rows[0];
  assert.equal(g1.status, 'Vacant');
  assert.equal(g1.occupants.length, 1);
  assert.equal(g1.occupants[0].onDate, false);
});

test('an allocation to a room missing from the inventory is listed, not dropped', () => {
  const report = buildRoomAllocationReport(rooms, [zair('Badri', '999', '2026-11-28', '2026-11-30')], { date: '2026-11-28', building: 'Badri' });
  const stray = report.buildings[0].rows.find((r) => r.roomNumber === '999')!;
  assert.equal(stray.status, 'Not in inventory');
  assert.equal(stray.occupants.length, 1);
});

test('same-day stays count; the departure night does not', () => {
  assert.equal(isStayingOn(zair('Saifee', '101', '2026-11-28', '2026-11-28'), '2026-11-28'), true);
  assert.equal(isStayingOn(zair('Saifee', '101', '2026-11-26', '2026-11-28'), '2026-11-28'), false);
});

test('the consolidated workbook has a summary, a sheet per building and an all-buildings sheet', () => {
  const book = roomAllocationWorkbook(buildRoomAllocationReport(rooms, [], { date: '2026-11-28' }));
  assert.deepEqual(book.SheetNames, ['Summary', 'Burhani', 'Saifee', 'Badri', 'Mohammedi', 'All buildings']);
});
