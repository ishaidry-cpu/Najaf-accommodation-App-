import { test } from 'node:test';
import assert from 'node:assert/strict';
import { departureMoment, hasLeft } from '../stayTimes.ts';

const at = (iso: string) => Date.parse(iso + '+03:00');

test('the flight take-off decides when a zair leaves the room', () => {
  const stay = {
    departureDate: '2026-12-15',
    departureTime: '08:00 AM',
    departureTravel: [
      { kind: 'land', serviceDate: '2026-12-15', location: 'Najaf Airport', localTime: '2026-12-15T12:00' },
      { kind: 'flight', serviceDate: '2026-12-15', location: 'Najaf Airport', localTime: '2026-12-15T16:00' },
    ],
  };
  assert.equal(departureMoment(stay), at('2026-12-15T16:00:00'));
  assert.equal(hasLeft(stay, '2026-12-15', at('2026-12-15T15:59:00')), false);
  assert.equal(hasLeft(stay, '2026-12-15', at('2026-12-15T16:00:00')), true);
});

test('without travel legs the stay time is used, and 08:00 AM when none is set', () => {
  assert.equal(departureMoment({ departureDate: '2026-12-15', departureTime: '02:30 PM' }), at('2026-12-15T14:30:00'));
  assert.equal(departureMoment({ departureDate: '2026-12-15' }), at('2026-12-15T08:00:00'));
  assert.equal(departureMoment({ departureDate: '2026-12-15', departureTime: '23:59' }), at('2026-12-15T08:00:00'));
});

test('a stay leaving on another day has not left', () => {
  assert.equal(hasLeft({ departureDate: '2026-12-16' }, '2026-12-15', at('2026-12-15T23:00:00')), false);
});
