/** The allocation log of manual Admin overrides (server/allocation-overrides.ts). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withStore, type StorageDriver } from '../../accommodation-store.js';
import { OverrideError, overrides, recordOverrides } from '../../allocation-overrides.js';

function memory(): StorageDriver {
  const m = new Map<string, string>();
  return { read: (k, f) => (m.has(k) ? JSON.parse(m.get(k)!) : f), write: (k, v) => { m.set(k, JSON.stringify(v)); },
    remove: k => { m.delete(k); }, transaction: fn => fn() };
}
const entry = (o: Record<string, unknown> = {}) => ({
  action: 'allot', building: 'Badri', roomNumber: '103', fromRoom: 'Saifee 301',
  pax: [{ reservationId: 'r1', name: 'Example Zair', its: '30300001', tour: 'NKERP/TOUR/2026/101', family: 'F-1', office: 'Faiz E Husaini UAE' }],
  rules: [{ rule: 'reserved-room', title: 'Reserved room', detail: 'Badri 103 is reserved for KUN HR.' }],
  admin: { name: 'Test Admin', role: 'admin' }, ...o,
});

test('records the room, Tour ID, rules, Admin and time of each override, newest first', () => withStore(memory(), () => {
  const now = Date.parse('2026-11-29T09:00:00Z');
  const [first] = recordOverrides({ records: [entry()] }, now);
  assert.equal(first.at, '2026-11-29T09:00:00.000Z');
  assert.deepEqual(first.tours, ['NKERP/TOUR/2026/101']);
  assert.equal(first.admin.name, 'Test Admin');
  assert.equal(first.rules[0].title, 'Reserved room');
  recordOverrides({ records: [entry({ action: 'swap', roomNumber: '104' })] }, now + 1000);
  assert.deepEqual(overrides().map((r) => r.roomNumber), ['104', '103']);
}));

test('needs the Admin name, the room, the zaereen and at least one rule', () => withStore(memory(), () => {
  assert.throws(() => recordOverrides({ records: [entry({ admin: { name: ' ' } })] }), OverrideError);
  assert.throws(() => recordOverrides({ records: [entry({ rules: [] })] }), OverrideError);
  assert.throws(() => recordOverrides({ records: [entry({ pax: [] })] }), OverrideError);
  assert.throws(() => recordOverrides({ records: [] }), OverrideError);
  assert.deepEqual(overrides(), []);
}));

test('keeps records for 400 days', () => withStore(memory(), () => {
  const day = 86_400_000;
  const start = Date.parse('2026-01-01T00:00:00Z');
  recordOverrides({ records: [entry()] }, start);
  recordOverrides({ records: [entry({ roomNumber: '204' })] }, start + 401 * day);
  assert.deepEqual(overrides().map((r) => r.roomNumber), ['204']);
}));
