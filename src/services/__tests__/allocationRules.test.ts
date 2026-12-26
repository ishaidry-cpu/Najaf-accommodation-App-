/**
 * Standing allocation rules (KUN HR, Burhani reserved rooms, Saifee single-gender rooms, Amatullah Aai Saheba Trust),
 * the planner's chat-box instructions, and one row per ITS on the Zaereen page.
 *   npm run test:planner
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Reservation, Room } from '../../types';
import {
  type PlannerOptions, collectUnits, DEFAULT_PLANNER_OPTIONS, learnPatterns, manualOverrideWarnings, memberIds, planAllocation, refreshPlan, roomOptionsFor,
} from '../allocationPlanner';
import {
  type PlannerInstruction, type PlannerRules, availabilityWarnings, checkManualRoomRules, classifyPlannerWarning, DEFAULT_PLANNER_RULES,
  genderRooms, parseInstruction, surnameOf,
} from '../allocationRules';
import { checkRoomAllotmentAvailability } from '../storage';
import { oneRowPerIts } from '../../utils/deduplication';
import { entryOrigin } from '../../utils/entryOrigin';

const TODAY = '2026-11-21';
const rules = (o: Partial<PlannerRules> = {}): PlannerRules => ({ instructions: [], genderRooms: { gents: 0, ladies: 0 }, ...o });
const opts = (o: Partial<PlannerOptions> = {}): PlannerOptions => ({
  ...DEFAULT_PLANNER_OPTIONS(TODAY), toDate: '2026-12-31', followOfficeHabits: false, keepTourTogether: false, rules: rules(), ...o,
});

let n = 0;
function room(building: string, roomNumber: string, capacity: number, o: Partial<Room> = {}): Room {
  return { id: `rm-${building}-${roomNumber}`, building, roomNumber, floor: Number(String(roomNumber).replace(/\D/g, '').slice(0, 1)) || 0,
    capacity, pax: capacity, buffer: 0, category: 'Category A (Nizaam)', status: 'available', amenities: [], ...o };
}
function guest(o: Partial<Reservation> = {}): Reservation {
  n++;
  return {
    id: `g${n}`, itsId: String(50000 + n), applicantName: `Guest ${n} Testwala`, age: 40, category: 'Mumineen', gender: 'Male',
    family: `F-${n}`, idara: '', tourRefNo: 'NKERP/TOUR/2026/1', officeName: 'Office', groupLeadName: 'Lead', arrivalDate: '2026-11-22',
    departureDate: '2026-11-25', building: '', roomNumber: '', moneyGiven: 'No', isUploadedToPortal: false, createdAt: '', updatedAt: '', ...o,
  };
}
const roomOf = (plan: ReturnType<typeof planAllocation>, id: string) => {
  const unit = plan.units.find((u) => memberIds(u).includes(id));
  const a = unit && plan.assignments[unit.key];
  return a ? `${a.building} ${a.roomNumber}` : null;
};

/** Badri as in the live inventory: the KUN HR rooms plus 105, 106 and 201. */
const BADRI = [
  room('Badri', '103', 4, { buffer: 1 }), room('Badri', '104', 4, { buffer: 1 }), room('Badri', '105', 4, { buffer: 1 }),
  room('Badri', '106', 4, { buffer: 1 }), room('Badri', '107', 3), room('Badri', '201', 6, { buffer: 3 }),
  room('Badri', '203', 4, { buffer: 1 }), room('Badri', '204', 4, { buffer: 1 }), room('Badri', '205', 4, { buffer: 1 }),
];

describe('KUN HR rooms', () => {
  it('puts the big KUN HR group in Badri 103, 104, 203, 204 and 205, five to a room', () => {
    const group = Array.from({ length: 22 }, () => guest({ officeName: 'KUN HR', tourRefNo: 'NKERP/TOUR/2026/3555', family: '' }));
    const rooms = [...BADRI, room('Saifee', '301', 4), room('Burhani', '201', 4, { buffer: 1 })];
    const plan = planAllocation({ reservations: group, rooms, options: opts(), today: TODAY });
    const used = group.map((g) => roomOf(plan, g.id));
    assert.ok(used.every((r) => ['Badri 103', 'Badri 104', 'Badri 203', 'Badri 204', 'Badri 205'].includes(r!)), used.join());
    for (const r of new Set(used)) assert.ok(used.filter((x) => x === r).length <= 5);
  });

  it('puts the small KUN HR group in Badri 107 first', () => {
    const small = Array.from({ length: 3 }, () => guest({ officeName: 'KUN HR', tourRefNo: 'NKERP/TOUR/2026/3663', gender: 'Female', family: '' }));
    const plan = planAllocation({ reservations: small, rooms: [...BADRI], options: opts(), today: TODAY });
    assert.deepEqual(new Set(small.map((g) => roomOf(plan, g.id))), new Set(['Badri 107']));
  });

  it('never gives a KUN HR room to another office in the planner; by hand it warns', () => {
    const family = [guest({ family: 'F-1' }), guest({ family: 'F-1', gender: 'Female' }), guest({ family: 'F-1', age: 10 })];
    const kunOnly = BADRI.filter((r) => ['103', '104', '107', '203', '204', '205'].includes(r.roomNumber));
    const plan = planAllocation({ reservations: family, rooms: kunOnly, options: opts(), today: TODAY });
    assert.ok(family.every((g) => roomOf(plan, g.id) === null));
    const options = roomOptionsFor(plan.units[0], plan, family, kunOnly, learnPatterns(family, kunOnly));
    assert.ok(options.every((o) => o.blocked && /KUN HR/.test(o.note)));
    const manual = checkManualRoomRules(kunOnly[0], [family[0]], family, kunOnly);
    assert.equal(manual[0].rule, 'reserved-room');
    assert.match(manual[0].detail, /reserved for KUN HR/);
    assert.deepEqual(checkManualRoomRules(kunOnly[0], [guest({ officeName: 'KUN HR' })], [], kunOnly), []);
  });
});

describe('Burhani reserved rooms', () => {
  const rooms = [room('Burhani', '409', 2, { buffer: 1 }), room('Burhani', '410', 2, { buffer: 1 }), room('Burhani', 'G2', 4, { buffer: 1 })];

  it('keeps 409, 410 and G2 free and asks for approval when someone has no room', () => {
    const couple = [guest({ family: 'F-1' }), guest({ family: 'F-1', gender: 'Female' })];
    const plan = planAllocation({ reservations: couple, rooms, options: opts(), today: TODAY });
    assert.ok(couple.every((g) => roomOf(plan, g.id) === null));
    assert.deepEqual(plan.approvalNeeded!.map((a) => a.roomNumber).sort(), ['409', '410', 'G2']);
    const approved = planAllocation({ reservations: couple, rooms, options: opts({ approvedRooms: ['burhani|409'] }), today: TODAY });
    assert.equal(roomOf(approved, couple[0].id), 'Burhani 409');
  });

  it('warns before a manual allotment', () => {
    const check = checkManualRoomRules(rooms[2], [guest()], [], rooms);
    assert.deepEqual(check.map((w) => w.rule), ['approval-room']);
    assert.match(check[0].detail, /Burhani G2 has not been approved/);
  });
});

describe('Saifee single-gender rooms', () => {
  const saifee = [
    room('Saifee', '101', 2, { floor: 1 }), room('Saifee', '102', 2, { floor: 1 }), room('Saifee', '103', 2, { floor: 1 }),
    room('Saifee', '701', 2, { floor: 7 }), room('Saifee', '702', 2, { floor: 7 }), room('Saifee', '703', 3, { floor: 7 }),
  ];
  const withGender = rules({ genderRooms: { gents: 1, ladies: 1 } });

  it('picks 2-pax rooms on the 7th floor for gents and the 1st floor for ladies', () => {
    const r = genderRooms(saifee, { ...DEFAULT_PLANNER_RULES });
    assert.deepEqual(r.M.map((x) => x.roomNumber), ['701', '702']);
    assert.deepEqual(r.F.map((x) => x.roomNumber), ['101', '102']);
  });

  it('lets single gents from different tours share, and keeps ladies apart from gents', () => {
    const g1 = guest({ tourRefNo: 'NKERP/TOUR/2026/11' });
    const g2 = guest({ tourRefNo: 'NKERP/TOUR/2026/12' });
    const l1 = guest({ tourRefNo: 'NKERP/TOUR/2026/13', gender: 'Female' });
    const l2 = guest({ tourRefNo: 'NKERP/TOUR/2026/14', gender: 'Female' });
    const plan = planAllocation({ reservations: [g1, g2, l1, l2], rooms: saifee, options: opts({ rules: withGender }), today: TODAY });
    assert.equal(roomOf(plan, g1.id), 'Saifee 701');
    assert.equal(roomOf(plan, g2.id), 'Saifee 701');
    assert.equal(roomOf(plan, l1.id), 'Saifee 101');
    assert.equal(roomOf(plan, l2.id), 'Saifee 101');
  });

  it('never puts a mixed family in a single-gender room', () => {
    const couple = [guest({ family: 'F-1' }), guest({ family: 'F-1', gender: 'Female' })];
    const only = [saifee[0], saifee[3]];
    // Not even split as a last resort: a family of gents and ladies is never split to fill the reserved rooms.
    const plan = planAllocation({ reservations: couple, rooms: only, options: opts({ rules: withGender }), today: TODAY });
    assert.equal(roomOf(plan, couple[0].id), null);
    assert.equal(roomOf(plan, couple[1].id), null);
    // Together, no single-gender room can be chosen for them, even by hand.
    const unit = collectUnits(couple, opts(), TODAY)[0];
    const options = roomOptionsFor(unit, { ...plan, units: [unit], assignments: { [unit.key]: null } }, couple, only, learnPatterns(couple, only));
    assert.ok(options.every((o) => o.blocked));
    const manual = checkManualRoomRules(saifee[3], [couple[1]], [], saifee, withGender);
    assert.equal(manual[0].rule, 'gender-separation');
    assert.match(manual[0].detail, /kept for gents only/);
  });

  it('sends gents to Mohammedi and ladies to Badri when the Saifee rooms are full', () => {
    const gents = [1, 2, 3].map((i) => guest({ tourRefNo: `NKERP/TOUR/2026/2${i}` }));
    const ladies = [1, 2, 3].map((i) => guest({ tourRefNo: `NKERP/TOUR/2026/3${i}`, gender: 'Female' }));
    const rooms = [saifee[0], saifee[3], room('Saifee', '301', 2, { floor: 3 }), room('Mohammedi', '107', 3), room('Badri', '105', 4, { buffer: 1 })];
    const plan = planAllocation({ reservations: [...gents, ...ladies], rooms, options: opts({ rules: withGender }), today: TODAY });
    assert.equal(roomOf(plan, gents[2].id), 'Mohammedi 107');
    assert.equal(roomOf(plan, ladies[2].id), 'Badri 105');
    assert.equal(gents.filter((g) => roomOf(plan, g.id) === 'Saifee 701').length, 2);
  });
});

describe('Amatullah Aai Saheba Trust', () => {
  const office = 'Amatullah Aai Saheba Trust';
  const tour = 'NKERP/TOUR/2026/3046';
  const z = (name: string, gender: string, hofId: string, age = 40) => guest({ officeName: office, tourRefNo: tour, applicantName: name, gender, hofId, age });

  it('reads the surname past honorifics', () => {
    assert.equal(surnameOf('Hunaid bhai Mohammadhussain bhai Kitabwala'), 'Kitabwala');
    assert.equal(surnameOf('Alefiya bai Hunaid bhai Kitabwala'), 'Kitabwala');
  });

  it('fills Saifee first, groups surnames, uses buffer beds and only then moves to Badri', () => {
    const kit = [z('Hunaid bhai Kitabwala', 'Male', '1'), z('Alefiya bai Kitabwala', 'Female', '1'), z('Amatullah bai Kitabwala', 'Female', '1', 9)];
    const mhow = [z('Aliasgar bhai Mhowwala', 'Male', '2'), z('Tasneem bai Mhowwala', 'Female', '2')];
    const singles = [z('Moiz bhai Hotelwala', 'Male', '3'), z('Mohammed bhai Haveliwala', 'Male', '4'), z('Sakina bai Lokhandwala', 'Female', '5')];
    const rooms = [room('Burhani', '301', 4, { buffer: 1 }), room('Badri', '105', 4, { buffer: 1 }), room('Badri', '106', 4, { buffer: 1 }),
      room('Saifee', '303', 3), room('Saifee', '304', 2)];
    const all = [...kit, ...mhow, ...singles];
    const plan = planAllocation({ reservations: all, rooms, options: opts({ allowBuffer: false }), today: TODAY });
    assert.ok(kit.every((g) => roomOf(plan, g.id) === 'Saifee 303'));
    assert.ok(mhow.every((g) => roomOf(plan, g.id) === 'Saifee 304'));
    // Saifee is full, so the rest go to Badri and never Burhani; the two gents share, the lady has her own room.
    assert.ok(singles.every((g) => roomOf(plan, g.id)?.startsWith('Badri')));
    assert.equal(roomOf(plan, singles[0].id), roomOf(plan, singles[1].id));
    assert.notEqual(roomOf(plan, singles[0].id), roomOf(plan, singles[2].id));
    assert.ok(all.every((g) => roomOf(plan, g.id) !== 'Burhani 301'));
  });

  it('mixes surnames only to fill a room, and never gents with ladies', () => {
    const people = [z('A bhai One', 'Male', '1'), z('B bhai Two', 'Male', '2'), z('C bai Three', 'Female', '3'), z('D bai Four', 'Female', '4')];
    const rooms = [room('Saifee', '101', 2, { floor: 1 }), room('Saifee', '102', 2, { floor: 1 })];
    const plan = planAllocation({ reservations: people, rooms, options: opts(), today: TODAY });
    assert.equal(roomOf(plan, people[0].id), roomOf(plan, people[1].id));
    assert.equal(roomOf(plan, people[2].id), roomOf(plan, people[3].id));
    assert.notEqual(roomOf(plan, people[0].id), roomOf(plan, people[2].id));
  });
});

describe('planner instructions (chat box)', () => {
  const rooms = [room('Saifee', '101', 2), room('Saifee', '102', 2), room('Saifee', '301', 2, { floor: 3 }), room('Burhani', '305', 4, { floor: 3 }), room('Badri', '105', 4)];
  const ctx = { rooms, offices: ['Faiz E Husainy Kenya', 'Fayz E Husayni Trust Mumbai'] };
  const make = (text: string): PlannerInstruction => {
    const r = parseInstruction(text, ctx);
    assert.ok(r.ok && 'instruction' in r, `not understood: ${text}`);
    return { ...r.instruction, id: text, text, createdAt: '' };
  };

  it('understands room, floor, building and office instructions', () => {
    assert.deepEqual(make("Don't allocate Saifee 101, 102 and Burhani 305").rooms, [
      { building: 'Saifee', roomNumber: '101' }, { building: 'Saifee', roomNumber: '102' }, { building: 'Burhani', roomNumber: '305' },
    ]);
    assert.deepEqual(make('avoid rooms 101 to 102 in Saifee').rooms!.map((r) => r.roomNumber), ['101', '102']);
    const floor = make('Do not use the 3rd floor of Burhani');
    assert.equal(floor.kind, 'block-floor');
    assert.equal(floor.floor, 3);
    assert.equal(floor.building, 'Burhani');
    assert.equal(make("Don't use Badri").kind, 'block-building');
    const only = make('Put Faiz E Husainy Kenya only in Saifee');
    assert.equal(only.kind, 'office-only');
    assert.equal(only.office, 'Faiz E Husainy Kenya');
    assert.equal(make('Allow Burhani 305').kind, 'approve-rooms');
    assert.equal(make('Reserve Saifee 301 for Fayz E Husayni Trust Mumbai').kind, 'reserve-rooms');
    const counts = parseInstruction('Keep 3 rooms for gents and 1 for ladies', ctx);
    assert.ok(counts.ok && 'genderRooms' in counts);
    assert.deepEqual(counts.genderRooms, { gents: 3, ladies: 1 });
    assert.equal(parseInstruction('make tea', ctx).ok, false);
  });

  it('the planner follows them', () => {
    const couple = [guest({ family: 'F-1' }), guest({ family: 'F-1', gender: 'Female' })];
    const block = make("Don't allocate Saifee 101");
    const plan = planAllocation({ reservations: couple, rooms: rooms.slice(0, 2), options: opts({ rules: rules({ instructions: [block] }) }), today: TODAY });
    assert.equal(roomOf(plan, couple[0].id), 'Saifee 102');
    const kenya = [guest({ officeName: 'Faiz E Husainy Kenya', family: 'F-1' })];
    const onlySaifee = planAllocation({ reservations: kenya, rooms: [room('Burhani', '101', 1), room('Saifee', '301', 1)],
      options: opts({ rules: rules({ instructions: [make('Put Faiz E Husainy Kenya only in Saifee')] }) }), today: TODAY });
    assert.equal(roomOf(onlySaifee, kenya[0].id), 'Saifee 301');
  });
});

describe('Zaereen page: one row per ITS', () => {
  const nkerpBaseline = { building: '', roomNumber: '' };
  it('shows the stay covering today, else the next one, and notes the others', () => {
    const past = guest({ nkerpBaseline, itsId: '700', arrivalDate: '2026-11-10', departureDate: '2026-11-15' });
    const now = guest({ nkerpBaseline, itsId: '700', arrivalDate: '2026-11-20', departureDate: '2026-11-24', building: 'Burhani', roomNumber: '305' });
    const next = guest({ nkerpBaseline, itsId: '700', arrivalDate: '2026-12-01', departureDate: '2026-12-05' });
    const other = guest({ nkerpBaseline, itsId: '701' });
    const { rows, others } = oneRowPerIts([past, next, now, other], TODAY);
    assert.deepEqual(rows.map((r) => r.id), [now.id, other.id]);
    assert.deepEqual(others.get(now.id)!.map((r) => r.id), [past.id, next.id]);

    const upcoming = oneRowPerIts([past, next], TODAY);
    assert.deepEqual(upcoming.rows.map((r) => r.id), [next.id]);
  });

  it('gives an entry deleted from NKERP or made in the portal its own row, so its colour shows', () => {
    const now = guest({ nkerpBaseline, itsId: '700', arrivalDate: '2026-11-20', departureDate: '2026-11-24' });
    const gone = guest({ nkerpBaseline, nkerpDeletedAt: '2026-11-19T00:00:00Z', itsId: '700', arrivalDate: '2026-11-10', departureDate: '2026-11-15' });
    const manual = guest({ itsId: '700', arrivalDate: '2026-12-01', departureDate: '2026-12-05' });
    const { rows, others } = oneRowPerIts([now, gone, manual], TODAY);
    assert.deepEqual(rows.map(entryOrigin), ['nkerp', 'deleted', 'manual']);
    assert.equal(others.size, 0);
  });
});

describe('Manual allotment by the Admin: rules are warnings, never blocks', () => {
  const rulesOf = (w: { rule: string }[]) => w.map((x) => x.rule).sort();
  const instruction = (o: Partial<PlannerInstruction>): PlannerInstruction =>
    ({ id: 'i1', text: 'typed', summary: 'Understood.', kind: 'block-rooms', createdAt: '', ...o });

  it('flags nothing for an ordinary free room', () => {
    const rooms = [room('Burhani', '301', 4)];
    assert.deepEqual(checkManualRoomRules(rooms[0], [guest()], [], rooms, rules()), []);
  });

  it('names a blocked room and a planner instruction', () => {
    const rooms = [room('Saifee', '101', 2, { status: 'blocked', blockedReason: 'AC repair' })];
    const blocked = checkManualRoomRules(rooms[0], [guest()], [], rooms, rules({ instructions: [instruction({ text: "Don't allocate Saifee 101", rooms: [{ building: 'Saifee', roomNumber: '101' }] })] }));
    assert.deepEqual(rulesOf(blocked), ['planner-instruction', 'room-blocked']);
    assert.match(blocked.find((w) => w.rule === 'room-blocked')!.detail, /AC repair/);
    assert.match(blocked.find((w) => w.rule === 'planner-instruction')!.detail, /Don't allocate Saifee 101/);
  });

  it('flags a room another planner instruction reserves for a different office', () => {
    const rooms = [room('Saifee', '610', 2)];
    const r = rules({ instructions: [instruction({ kind: 'reserve-rooms', office: 'Fayz Trust Mumbai', text: 'Reserve Saifee 610 for Fayz Trust Mumbai', rooms: [{ building: 'Saifee', roomNumber: '610' }] })] });
    assert.deepEqual(rulesOf(checkManualRoomRules(rooms[0], [guest({ officeName: 'Other' })], [], rooms, r)), ['reserved-room']);
    assert.deepEqual(checkManualRoomRules(rooms[0], [guest({ officeName: 'Fayz Trust Mumbai' })], [], rooms, r), []);
  });

  it('flags venue priority only when the preferred venue still has space', () => {
    const rooms = [room('Saifee', '301', 2), room('Burhani', '301', 2)];
    const r = rules({ instructions: [instruction({ kind: 'office-prefer', office: 'Office', buildings: ['Saifee'], text: 'Prefer Saifee for Office' })] });
    const me = guest();
    assert.deepEqual(rulesOf(checkManualRoomRules(rooms[1], [me], [], rooms, r)), ['venue-priority']);
    const full = [guest({ tourRefNo: 'NKERP/TOUR/2026/9', building: 'Saifee', roomNumber: '301' }), guest({ tourRefNo: 'NKERP/TOUR/2026/9', building: 'Saifee', roomNumber: '301' })];
    assert.deepEqual(checkManualRoomRules(rooms[1], [me], full, rooms, r), []);
    const only = rules({ instructions: [instruction({ kind: 'office-only', office: 'Office', buildings: ['Saifee'], text: 'Office only in Saifee' })] });
    assert.deepEqual(rulesOf(checkManualRoomRules(rooms[1], [me], full, rooms, only)), ['venue-priority']);
  });

  it('flags Amatullah outside its venue order and mixed surnames', () => {
    const office = 'Amatullah Aai Saheba Trust';
    const rooms = [room('Saifee', '303', 3), room('Burhani', '301', 4)];
    const a = guest({ officeName: office, applicantName: 'Hunaid bhai Kitabwala' });
    const venue = checkManualRoomRules(rooms[1], [a], [], rooms, rules());
    assert.deepEqual(rulesOf(venue), ['venue-priority']);
    assert.match(venue[0].detail, /Saifee comes before Burhani/);
    const other = guest({ officeName: office, applicantName: 'Aliasgar bhai Mhowwala', building: 'Saifee', roomNumber: '303', tourRefNo: a.tourRefNo });
    const mixed = checkManualRoomRules(rooms[0], [a], [other], rooms, rules());
    assert.deepEqual(rulesOf(mixed), ['surname-grouping']);
    assert.match(mixed[0].detail, /Kitabwala, Mhowwala|Mhowwala, Kitabwala/);
  });

  it('flags a second family in the room, and gents and ladies from different families', () => {
    const rooms = [room('Burhani', '301', 4)];
    const there = guest({ family: 'F-9', gender: 'Female', building: 'Burhani', roomNumber: '301' });
    const same = guest({ family: 'F-9', building: 'Burhani', roomNumber: '' });
    assert.deepEqual(checkManualRoomRules(rooms[0], [same], [there], rooms, rules()), []);
    const stranger = guest({ family: 'F-1' });
    assert.deepEqual(rulesOf(checkManualRoomRules(rooms[0], [stranger], [there], rooms, rules())), ['family-sharing', 'gender-separation']);
    // Different dates: nobody shares.
    assert.deepEqual(checkManualRoomRules(rooms[0], [{ ...stranger, arrivalDate: '2026-11-25', departureDate: '2026-11-27' }], [there], rooms, rules()), []);
  });

  it('flags a starred zair outside Burhani and KUN HR outside its free rooms', () => {
    const rooms = [...BADRI, room('Burhani', '301', 4)];
    assert.deepEqual(rulesOf(checkManualRoomRules(rooms[2], [guest({ isSpecialGuest: true })], [], rooms, rules())), ['venue-priority']);
    assert.deepEqual(rulesOf(checkManualRoomRules(rooms[2], [guest({ officeName: 'KUN HR' })], [], rooms, rules())), ['venue-priority']);
  });

  it('reports room capacity (buffer included) and same-day turnover from the availability check', () => {
    const rooms = [room('Burhani', '301', 2, { buffer: 1 })];
    const there = [1, 2, 3].map(() => guest({ family: 'F-50', building: 'Burhani', roomNumber: '301' }));
    const check = checkRoomAllotmentAvailability('Burhani', '301', '2026-11-22', '2026-11-25', rooms, there, 1, undefined, true);
    const w = availabilityWarnings(check, 'Burhani 301', 1);
    assert.deepEqual(rulesOf(w), ['room-capacity']);
    assert.match(w[0].detail, /sleeps 3 at most.*4 in 3 beds/);
    assert.deepEqual(availabilityWarnings(checkRoomAllotmentAvailability('Burhani', '301', '2026-11-22', '2026-11-25', rooms, [], 1, undefined, true), 'Burhani 301', 1), []);
  });

  it('warns about a same-day turnover from when the previous guests leave the room, not from their take-off', () => {
    const rooms = [room('Burhani', '301', 2)];
    const warnFor = (location: string, time: string) => availabilityWarnings(checkRoomAllotmentAvailability('Burhani', '301', '2026-11-25', '2026-11-28', rooms,
      [guest({ building: 'Burhani', roomNumber: '301', arrivalDate: '2026-11-22', departureDate: '2026-11-25', departureTime: '08:00 AM',
        departureTravel: [{ kind: 'flight', serviceDate: '2026-11-25', location, localTime: `2026-11-25T${time}` }] })], 1, undefined, true, '10:00 AM'), 'Burhani 301', 1);
    assert.deepEqual(rulesOf(warnFor('Baghdad Airport', '04:20')), []);
    assert.deepEqual(rulesOf(warnFor('Baghdad Airport', '17:00')), []);
    assert.deepEqual(rulesOf(warnFor('Najaf Airport', '17:00')), ['same-day-turnover']);
    assert.match(warnFor('Baghdad Airport', '22:30')[0].detail, /leaves the room at 02:30 PM/);
  });

  it('lets the Admin pick a hard-blocked room in the planner with the rules named, and keeps the override on re-plan', () => {
    const family = [guest({ family: 'F-1' }), guest({ family: 'F-1', gender: 'Female' })];
    const kunOnly = BADRI.filter((r) => ['103', '107'].includes(r.roomNumber));
    const plan = planAllocation({ reservations: family, rooms: kunOnly, options: opts(), today: TODAY });
    const unit = plan.units[0];
    const warnings = manualOverrideWarnings(unit, kunOnly[0], plan, family, kunOnly, learnPatterns(family, kunOnly));
    assert.ok(warnings.length);
    assert.equal(classifyPlannerWarning(warnings[0]).rule, 'reserved-room');
    const override = { admin: 'Test Admin', at: '2026-11-21T10:00:00Z', rules: warnings.map(classifyPlannerWarning) };
    const chosen = { ...plan, assignments: { [unit.key]: { building: 'Badri', roomNumber: '103', reasons: ['Chosen by Test Admin: rule override'], warnings: [], locked: true, override } } };
    const again = refreshPlan(chosen, { reservations: family, rooms: kunOnly, options: opts(), today: TODAY });
    assert.equal(roomOf(again, family[0].id), 'Badri 103');
    assert.deepEqual(again.assignments[unit.key]!.override, override);
  });

  it('sorts planner warning text into the rule it breaks', () => {
    assert.equal(classifyPlannerWarning('Burhani 409 is kept free: approval needed').rule, 'approval-room');
    assert.equal(classifyPlannerWarning('Over capacity: 5 pax in 4 beds').rule, 'room-capacity');
    assert.equal(classifyPlannerWarning('Gents and ladies never share Saifee 701').rule, 'gender-separation');
    assert.equal(classifyPlannerWarning('Starred: normally Burhani').rule, 'venue-priority');
    assert.equal(classifyPlannerWarning('Shares with another tour').rule, 'family-sharing');
  });
});
