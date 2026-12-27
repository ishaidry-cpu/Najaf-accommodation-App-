import { test } from 'node:test';
import assert from 'node:assert/strict';
import { departureMoment, hasLeft, roomLeaveTime, departurePoint, departurePoints } from '../stayTimes.ts';

const at = (iso: string) => Date.parse(iso + '+03:00');

test('a zair leaves the room 4 hours before a Najaf flight', () => {
  const stay = {
    departureDate: '2026-12-15',
    departureTime: '08:00 AM',
    departureTravel: [
      { kind: 'land', serviceDate: '2026-12-15', location: 'Najaf Airport', localTime: '2026-12-15T12:00' },
      { kind: 'flight', serviceDate: '2026-12-15', location: 'Najaf Airport', localTime: '2026-12-15T16:00' },
    ],
  };
  assert.equal(departureMoment(stay), at('2026-12-15T12:00:00'));
  assert.equal(hasLeft(stay, '2026-12-15', at('2026-12-15T11:59:00')), false);
  assert.equal(hasLeft(stay, '2026-12-15', at('2026-12-15T12:00:00')), true);
});

test('without travel legs the stay time is used, and 08:00 AM when none is set', () => {
  assert.equal(departureMoment({ departureDate: '2026-12-15', departureTime: '02:30 PM' }), at('2026-12-15T14:30:00'));
  assert.equal(departureMoment({ departureDate: '2026-12-15' }), at('2026-12-15T08:00:00'));
  assert.equal(departureMoment({ departureDate: '2026-12-15', departureTime: '23:59' }), at('2026-12-15T08:00:00'));
});

test('a stay leaving on another day has not left', () => {
  assert.equal(hasLeft({ departureDate: '2026-12-16' }, '2026-12-15', at('2026-12-15T23:00:00')), false);
});

test('a departure shows its point and time, never the check-out time or "No flight"', () => {
  const leg = (kind: string, localTime?: string) => ({ kind, serviceDate: '2026-12-15', location: 'x', localTime });
  const stay = (...departureTravel: ReturnType<typeof leg>[]) => ({ departureDate: '2026-12-15', departureTime: '08:00 AM', departureTravel });
  assert.equal(departurePoint(stay(leg('land', '2026-12-15T12:00'), leg('flight', '2026-12-15T16:05'))), 'x – 4:05 PM');
  assert.equal(departurePoint(stay(leg('flight', '2026-12-15T21:00'), leg('flight', '2026-12-15T04:20'))), 'x – 4:20 AM / x – 9:00 PM');
  assert.equal(departurePoint(stay(leg('subvenue', '2026-12-15T08:00'))), 'Subvenue – 8:00 AM');
  assert.equal(departurePoint(stay(leg('subvenue'))), 'Subvenue – 8:00 AM');
  assert.equal(departurePoint(stay(leg('saffan', '2026-12-15T10:00'))), 'Safwan – 11:00 AM');
  assert.equal(departurePoint(stay()), '—');
  assert.equal(departurePoint(stay(leg('flight', '2026-12-14T16:00'))), '—');
  assert.equal(departurePoint(undefined), '—');
  assert.equal(departurePoints([stay(leg('flight', '2026-12-15T04:20')), stay(leg('flight', '2026-12-15T04:20')), stay(leg('saffan', '2026-12-15T10:00'))]), 'x – 4:20 AM, Safwan – 11:00 AM');
});

test('the room is left 8 hours before a Baghdad flight, and at check-out for Saffan and Karbala', () => {
  const by = (kind: string, location: string, time: string) =>
    ({ departureDate: '2026-12-15', departureTime: '08:00 AM', departureTravel: [{ kind, location, localTime: `2026-12-15T${time}` }] });
  assert.equal(roomLeaveTime(by('flight', 'Baghdad Airport', '22:30')), '14:30');
  assert.equal(roomLeaveTime(by('flight', 'Najaf Airport', '22:30')), '18:30');
  assert.equal(roomLeaveTime(by('saffan', 'Saffan', '10:00')), '08:00');
  assert.equal(roomLeaveTime(by('subvenue', 'KARBALA', '12:00')), '08:00');
  // A 04:20 flight from Baghdad: they left the evening before, so the room is free all day.
  assert.equal(departureMoment(by('flight', 'Baghdad Airport', '04:20')), at('2026-12-14T20:20:00'));
  assert.equal(roomLeaveTime(by('flight', 'Baghdad Airport', '04:20')), '00:00');
});
