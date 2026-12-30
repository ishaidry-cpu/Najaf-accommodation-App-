/** What-If approval plans: several Tour IDs placed together before approval, on small made-up queues. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import highs from 'highs';
import { addDays, type ApprovalRecord, type ApprovalSnapshot, type ApprovalTour, CITIES, type City, DEFAULT_APPROVAL_SETTINGS, planApprovals, splitInOrder } from '../approvalPlanner';
import { evaluateWhatIf, isOver, itemOf, normalizeWhatIfItems, requestChanged, whatIfArrangements, whatIfChanges, whatIfDays, type WhatIfItem } from '../approvalWhatIf';

const TODAY = '2026-11-27';
const settings = { ...DEFAULT_APPROVAL_SETTINGS, limits: { NAJAF: 100, KARBALA: 100 } };
let nextId = 1;
const tour = (pax: number, o: Partial<ApprovalTour> = {}): ApprovalTour => ({
  id: nextId++, ref: `NKERP/TOUR/2026/${9000 + nextId}`, office: 'Test Travels', toName: 'TO', toId: 7, reapproval: false,
  arrivalAt: '2026-12-10T05:00:00', departureAt: '2026-12-14T05:00:00', paxTotal: pax, paxFaiz: pax, paxHotel: 0,
  option: 2, optionLabel: 'Required', venue: 'IRAQ', unread: false, dustbin: false, muwafiqaState: 31, locked: false,
  muwafiqaLocked: true, itinerarySaved: true, packageId: 0, linkedTourId: 0, modifiedOn: 'v1', entryPort: '', exitPort: '',
  mawaid: true, transport: true, cutOffDays: 15, remarks: '', events: [], messages: [], previousPlans: [], ...o,
});
const asks = (text: string) => ({ messages: [{ text, at: '2026-11-20T10:00:00', sender: 'TO', fromOperator: true }] });
/** Every day from 1 to 30 Dec read from NKERP, empty but for `load`. */
const snap = (tours: ApprovalTour[], load: { city: City; date: string; id: number; faiz: number }[] = []): ApprovalSnapshot => ({
  collectedAt: '2026-11-27T08:00:00Z', window: null, tours, errors: [],
  dashboard: Array.from({ length: 30 }, (_, i) => addDays('2026-12-01', i)).flatMap(date => CITIES.map(city => {
    const occupants = load.filter(l => l.city === city && l.date === date).map(l => ({ id: l.id, ref: '', office: '', faiz: l.faiz, hotel: 0 }));
    return { date, city, approved: occupants.reduce((n, o) => n + o.faiz, 0), hotel: 0, occupants };
  })),
});
const itemsOf = (s: ApprovalSnapshot, tours = s.tours, records: Record<string, ApprovalRecord> = {}) =>
  planApprovals(s, records, settings, TODAY).plans.filter(p => tours.includes(p.tour)).map(itemOf);
const evaluate = (s: ApprovalSnapshot, items: WhatIfItem[], records: Record<string, ApprovalRecord> = {}) => evaluateWhatIf(s, records, settings, items, TODAY);
const day = (r: { days: ReturnType<typeof whatIfDays> }, city: City, date: string) => r.days.find(d => d.city === city && d.date === date)!;

test('places every chosen Tour ID, over the limit or not, and shows each day before and after', () => {
  const a = tour(60, asks('First Najaf, second Karbala')), b = tour(60, asks('First Najaf, second Karbala')), other = tour(15, asks('First Najaf, second Karbala'));
  const s = snap([a, b, other], [{ city: 'NAJAF', date: '2026-12-10', id: 900, faiz: 10 }]);
  const r = evaluate(s, itemsOf(s, [a, b]));
  assert.deepEqual(day(r, 'NAJAF', '2026-12-10'), { date: '2026-12-10', city: 'NAJAF', limit: 100, now: 10, plan: 120, after: 130, waiting: 15 });
  assert.equal(isOver(day(r, 'NAJAF', '2026-12-10')), true);
  assert.equal(r.plans.every(p => !p.fits && p.approvable), true);
  assert.equal(r.plans[0].over[0].before, 70);
  // The plan leaves the lists' own planning and the snapshot alone.
  assert.equal(s.tours[0].paxFaiz, 60);
});

test('a dustbin Tour ID counts in full, a re-approval replaces what it held, and unread days are not taken as empty', () => {
  const pending = tour(40, { dustbin: true, ...asks('First Najaf, second Karbala') });
  const again = tour(30, { reapproval: true, ...asks('First Karbala, second Najaf') });
  const s = snap([pending, again], [{ city: 'NAJAF', date: '2026-12-10', id: again.id, faiz: 30 }]);
  s.dashboard = s.dashboard.filter(c => c.date !== '2026-12-13');
  const r = evaluate(s, itemsOf(s));
  const first = day(r, 'NAJAF', '2026-12-10');
  assert.deepEqual([first.now, first.plan, first.after], [30, 40, 40]);
  assert.deepEqual([day(r, 'NAJAF', '2026-12-13').now, day(r, 'NAJAF', '2026-12-13').after], [null, null]);
});

test('compares arrangements: requests kept where they fit, requested orders swapped only when that is what it takes', async () => {
  const solver = await highs() as never;
  const najafFirst = asks('First Najaf, second Karbala');
  const fixed = tour(60, najafFirst), free = tour(60);
  const s = snap([fixed, free]);
  // Both in Najaf first does not fit; the group with no request moves and the request stays.
  const start = itemsOf(s).map(i => ({ ...i, segments: splitInOrder('2026-12-10', '2026-12-14', 'NAJAF') }));
  const r = evaluate(s, start);
  assert.equal(r.days.filter(isOver).length > 0, true);
  const [asked] = whatIfArrangements(s, r.proposal, r.items, solver);
  assert.equal(whatIfDays(s, r.proposal, asked.items).some(d => isOver(d) && d.date === '2026-12-10'), false);

  const two = snap([tour(60, najafFirst), tour(60, najafFirst)]);
  const both = evaluate(two, itemsOf(two));
  const list = whatIfArrangements(two, both.proposal, both.items, solver);
  assert.deepEqual(list.map(a => a.key), ['asked', 'swap']);
  const plans = new Map(both.proposal.plans.map(p => [p.tour.id, p]));
  assert.equal(list[1].items.filter(i => requestChanged(plans.get(i.id), i)).length, 1);
});

test('the best fit is the best there is (checked against every combination)', async () => {
  const solver = await highs() as never;
  let seed = 11;
  const pick = (a: number, b: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return a + Math.floor((seed / 2147483648) * (b - a + 1)); };
  for (let round = 0; round < 25; round++) {
    const tours = Array.from({ length: 6 }, () => {
      const start = addDays('2026-12-05', pick(0, 4));
      return tour(pick(10, 50), { arrivalAt: `${start}T05:00:00`, departureAt: `${addDays(start, pick(3, 8))}T05:00:00` });
    });
    const s = snap(tours, Array.from({ length: 30 }, (_, i) => ({ city: CITIES[i % 2], date: addDays('2026-12-03', i >> 1), id: 900 + i, faiz: pick(0, 50) })));
    const r = evaluate(s, itemsOf(s));
    const excess = (items: WhatIfItem[]) => whatIfDays(s, r.proposal, items).reduce((n, d) => n + Math.max(0, d.after! - d.limit), 0);
    const found = Math.min(...whatIfArrangements(s, r.proposal, r.items, solver).map(a => excess(a.items)));
    let best = Infinity;
    for (let mask = 0; mask < 64; mask++) {
      best = Math.min(best, excess(r.items.map((item, i) => {
        const t = tours.find(x => x.id === item.id)!;
        return { ...item, segments: splitInOrder(t.arrivalAt.slice(0, 10), t.departureAt.slice(0, 10), (mask >> i) & 1 ? 'NAJAF' : 'KARBALA') };
      })));
    }
    assert.equal(found, best);
  }
});

test('dates and pax changed in the plan are what gets saved and approved; untouched ones are not saved again', () => {
  const a = tour(20, asks('First Najaf, second Karbala')), b = tour(20, asks('First Najaf, second Karbala'));
  const s = snap([a, b]);
  const [ia, ib] = [a, b].map(t => itemsOf(s, [t])[0]);
  const segments = splitInOrder('2026-12-10', '2026-12-14', 'KARBALA');
  const r = evaluate(s, [{ ...ia, segments, paxFaiz: 5, paxHotel: 15 }, ib]);
  const [pa, pb] = r.plans;
  assert.deepEqual([pa.segments, pa.tour.paxFaiz, pa.nkerpPax, pa.approvable], [segments, 5, { faiz: 20, hotel: 0 }, true]);
  assert.deepEqual(whatIfChanges(pa, a), { segments, pax: { faiz: 5, hotel: 15 } });
  assert.deepEqual(whatIfChanges(pb, b), {});
  // A split saved earlier on the lists is undone when the plan goes back to NKERP's.
  const saved = { id: a.id, history: [], accommodation: { paxFaiz: 5, paxHotel: 15, at: '', modifiedOn: 'v1', nkerp: { faiz: 20, hotel: 0 } } } as unknown as ApprovalRecord;
  assert.deepEqual(whatIfChanges(evaluate(s, [ia], { [a.id]: saved }).plans[0], a, saved).pax, { faiz: 20, hotel: 0 });
});

test('a date being typed, a missing hotel request and a Tour ID that left the queue never break the plan', () => {
  const a = tour(20, { paxTotal: 25, paxHotel: 5 }), hotel = tour(0, { paxTotal: 8, paxHotel: 8, option: 3 }), sent = tour(30);
  const s = snap([a, hotel, sent]);
  const items = itemsOf(s);
  const typing = items.map(i => i.id === a.id ? { ...i, segments: [{ city: 'NAJAF' as const, start: '', end: '2026-12-12' }] } : i);
  const approval = { [sent.id]: { id: sent.id, history: [], approval: { state: 'api_reported_approved', at: '', segments: [], reapproval: false } } as unknown as ApprovalRecord };
  const r = evaluate(s, [...typing, { ...items[0], id: 12345, ref: 'gone' }], approval);
  assert.deepEqual(r.gone.map(i => i.id).sort(), [sent.id, 12345].sort());
  assert.equal(r.plans.every(p => !p.approvable), true);
  // An approval sent from here still takes its places until NKERP's next read shows it.
  assert.equal(day(r, 'KARBALA', '2026-12-10').now, 30);
});

test('checks a plan before it is kept', () => {
  assert.deepEqual(normalizeWhatIfItems([{ id: 5, ref: 'x', modifiedOn: 'v', segments: [{ city: 'NAJAF', start: '2026-12-01', end: '<b>' }, { city: 'BASRA', start: '', end: '' }], paxFaiz: -1, paxHotel: 3 },
    { id: 5 }, { id: 'a' }, null]), [{ id: 5, ref: 'x', modifiedOn: 'v', segments: [{ city: 'NAJAF', start: '2026-12-01', end: '' }], paxFaiz: 0, paxHotel: 3 }]);
  assert.deepEqual(normalizeWhatIfItems('nonsense'), []);
});
