/** Reshuffle: the what-if replan of approved Tour IDs with a hotel option, on small made-up scenarios. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as XLSX from 'xlsx';
import highs from 'highs';
import type { DayCell, Segment } from '../approvalPlanner';
import {
  changeKind, normalizeReshuffleSettings, officeAllowed, officeMode, planReshuffle, presence, refMatches, type ReshuffleSettings,
  type ReshuffleSnapshot, type ReshuffleTour, sizeText, summaryLine, swapSizeAllowed,
} from '../reshuffle';
import { reshuffleWorkbook } from '../reshuffleExport';

const seg = (city: 'KARBALA' | 'NAJAF', start: string, end: string): Segment => ({ city, start, end });
let next = 1;
function tour(o: Partial<ReshuffleTour> & { pax: number; office: string }): ReshuffleTour {
  const id = next++;
  return {
    id, ref: `NKERP/TOUR/2026/${String(400 + id).padStart(4, '0')}`, toName: '', partnerOffice: '',
    arrivalAt: '2026-12-01T06:00:00', departureAt: '2026-12-05T06:00:00', paxTotal: o.pax, paxFaiz: o.pax, paxHotel: 0,
    approved: [seg('KARBALA', '2026-12-01', '2026-12-03'), seg('NAJAF', '2026-12-03', '2026-12-05')], messages: [], ...o,
  };
}
/** NKERP's dashboard for these approved tours (and extra load per city-day from tours outside the window). */
function snapshotOf(tours: ReshuffleTour[], extra: { id: number; city: 'KARBALA' | 'NAJAF'; date: string; faiz: number }[] = []): ReshuffleSnapshot {
  const cells = new Map<string, DayCell>();
  const add = (id: number, city: 'KARBALA' | 'NAJAF', date: string, faiz: number) => {
    const k = `${city}|${date}`;
    const c = cells.get(k) ?? { date, city, approved: 0, hotel: 0, occupants: [] };
    c.approved += faiz;
    c.occupants.push({ id, ref: String(id), office: '', faiz, hotel: 0 });
    cells.set(k, c);
  };
  for (let d = 1; d <= 10; d++) for (const city of ['KARBALA', 'NAJAF'] as const) {
    const date = `2026-12-${String(d).padStart(2, '0')}`;
    cells.set(`${city}|${date}`, { date, city, approved: 0, hotel: 0, occupants: [] });
  }
  for (const t of tours) for (const p of presence(t.approved)) add(t.id, p.city, p.date, t.paxFaiz);
  for (const e of extra) add(e.id, e.city, e.date, e.faiz);
  return { collectedAt: '2026-11-25T08:00:00Z', window: { from: '2026-11-25', to: '2026-12-10' }, tours, dashboard: [...cells.values()], errors: [] };
}
const settings = (o: Partial<ReshuffleSettings> = {}): ReshuffleSettings =>
  normalizeReshuffleSettings({ from: '2026-12-01', to: '2026-12-05', limits: { NAJAF: 10, KARBALA: 10 }, hotelOffices: 'Karachi, Mumbai', swapPaxMin: 0, ...o }, '2026-11-25');
const solver = await highs();
const runPlan = (snapshot: ReshuffleSnapshot, s: ReshuffleSettings) => planReshuffle(snapshot, s, solver as never);
const fits = (r: ReturnType<typeof planReshuffle>) => r.days.every(d => d.after <= d.limit);

test('counts days the way NKERP\'s dashboard does: the transfer day in the new city, the departure day in the last', () => {
  assert.deepEqual(presence([seg('KARBALA', '2026-12-01', '2026-12-03'), seg('NAJAF', '2026-12-03', '2026-12-05')]).map(p => `${p.city[0]}${p.date.slice(8)}`),
    ['K01', 'K02', 'N03', 'N04', 'N05']);
});

test('swaps a group\'s city order before sending anyone to a hotel', () => {
  const a = tour({ office: 'Faiz E Husainy Karachi', pax: 8 });
  const b = tour({ office: 'Faiz E Husainy Kenya', pax: 6 });
  const r = runPlan(snapshotOf([a, b]), settings());
  assert.equal(r.overNow > 0, true);
  assert.equal(r.hotelMoves.length, 0);
  assert.equal(r.swaps.length, 1);
  assert.equal(changeKind(r.swaps[0]), 'order');
  assert.equal(r.overAfter, 0);
  assert.ok(fits(r));
  assert.match(summaryLine(r), /No group needs a hotel\. 1 group swaps city order/);
});

test('sends the fewest groups to a hotel, only from the offices allowed', () => {
  const a = tour({ office: 'Faiz E Husainy Karachi', pax: 8 });
  const b = tour({ office: 'Faiz E Husainy Kenya', pax: 6 });
  const c = tour({ office: 'Fayz E Husayni Trust Mumbai', pax: 5 });
  const r = runPlan(snapshotOf([a, b, c]), settings());
  assert.equal(r.infeasible, false);
  assert.equal(r.hotelMoves.length, 1);
  assert.ok(r.hotelMoves.every(p => officeAllowed(p.tour, ['karachi', 'mumbai'])));
  assert.ok(!r.hotelMoves.some(p => p.tour.id === b.id));
  assert.ok(fits(r));
  assert.equal(r.planned.length, 3);
  assert.equal(r.hotelMoves.length + r.swaps.length + r.unchanged.length, 3);

  // Kenya alone may go to a hotel: then it is the one that goes.
  const kenya = runPlan(snapshotOf([a, b, c]), settings({ hotelOffices: 'Kenya' }));
  assert.deepEqual(kenya.hotelMoves.map(p => p.tour.id), [b.id]);
  assert.ok(fits(kenya));
});

test('when no plan fits, still gives the plan with the least overflow and says which days stay over', () => {
  const a = tour({ office: 'Faiz E Husainy Karachi', pax: 8 });
  const b = tour({ office: 'Faiz E Husainy Kenya', pax: 11 });
  const r = runPlan(snapshotOf([a, b]), settings({ hotelOffices: 'Nowhere' }));
  assert.equal(r.infeasible, true);
  assert.equal(r.hotelMoves.length, 0);
  // Opposite orders: only the 11-pax group's own days are over, by 1 pax each.
  assert.notEqual(r.planned[0].segments[0].city, r.planned[1].segments[0].city);
  assert.ok(r.days.every(d => d.after <= 11));
  assert.equal(r.overAfter, 5);
  assert.ok(r.notes.some(n => /still over the limit with every allowed group in a hotel \(worst .*, 11\/10\)\. Allow more offices/.test(n)));
  assert.match(summaryLine(r), /Still over the limit on 5 city-days\./);
});

test('a day already over the limit because of groups outside the window is reported, not chased', () => {
  const a = tour({ office: 'Faiz E Husainy Karachi', pax: 8 });
  const b = tour({ office: 'Faiz E Husainy Kenya', pax: 6 });
  // 12 Najaf places on 1 Dec are held by a group that arrived earlier: over the limit of 10 whatever happens.
  const r = runPlan(snapshotOf([a, b], [{ id: 999, city: 'NAJAF', date: '2026-12-01', faiz: 12 }]), settings());
  // Without that day the two groups fit by swapping one order: nobody is sent to a hotel to shave the day.
  assert.equal(r.hotelMoves.length, 0);
  assert.ok(r.days.filter(d => !(d.city === 'NAJAF' && d.date === '2026-12-01')).every(d => d.after <= d.limit));
  assert.ok(r.notes.some(n => /Najaf 1 Dec: already over the limit with approved groups arriving outside 1 Dec–5 Dec \(12\/10/.test(n)));
  assert.ok(r.notes.some(n => /Widen the arrival dates/.test(n)));
});

test('follows a chat request\'s dates, and keeps other approved load as it is', () => {
  const a = tour({ office: 'Faiz E Husainy Karachi', pax: 8, approved: [seg('KARBALA', '2026-12-01', '2026-12-03'), seg('NAJAF', '2026-12-03', '2026-12-05')],
    messages: [{ text: 'First stay Najaf 1 Dec to 4 Dec, then Karbala 4 Dec to 5 Dec', at: '2026-11-20T08:00:00', sender: 'TO', fromOperator: true }] });
  // A tour that arrived before the window holds 5 Karbala places on 1–2 Dec; it is not replanned.
  const outside = [{ id: 999, city: 'KARBALA' as const, date: '2026-12-01', faiz: 5 }, { id: 999, city: 'KARBALA' as const, date: '2026-12-02', faiz: 5 }];
  const r = runPlan(snapshotOf([a], outside), settings({ keepApproved: false }));
  assert.deepEqual(r.planned[0].segments, [seg('NAJAF', '2026-12-01', '2026-12-04'), seg('KARBALA', '2026-12-04', '2026-12-05')]);
  assert.equal(r.planned[0].rule, 'chat-dates');
  const k1 = r.days.find(d => d.city === 'KARBALA' && d.date === '2026-12-01')!;
  assert.equal(k1.now, 13);
  assert.equal(k1.others, 5);
  assert.equal(k1.after, 5);
});

test('moves Tour IDs linked in chat together', () => {
  const a = tour({ office: 'Faiz E Husainy Karachi', pax: 6 });
  const b = tour({ office: 'Faiz E Husainy Karachi', pax: 6 });
  a.messages = [{ text: `Please link this tour id with ${b.ref.split('/').pop()} and give same schedule`, at: '2026-11-20T08:00:00', sender: 'TO', fromOperator: true }];
  const c = tour({ office: 'Faiz E Husainy Karachi', pax: 9 });
  const r = runPlan(snapshotOf([a, b, c]), settings({ limits: { NAJAF: 12, KARBALA: 12 } }));
  const pa = r.planned.find(p => p.tour.id === a.id)!, pb = r.planned.find(p => p.tour.id === b.id)!;
  assert.deepEqual(pa.hotel, pb.hotel);
  assert.equal(pa.segments[0].city, pb.segments[0].city);
  assert.deepEqual(pa.linked, [b.ref.replace('NKERP/TOUR/', '')]);
  assert.ok(fits(r));
});

test('one trip at most in a hotel when hotels for both trips are not allowed', () => {
  const a = tour({ office: 'Faiz E Husainy Karachi', pax: 8 });
  const b = tour({ office: 'Faiz E Husainy Kenya', pax: 6 });
  const c = tour({ office: 'Fayz E Husayni Trust Mumbai', pax: 5 });
  const r = runPlan(snapshotOf([a, b, c]), settings({ allowBothHotel: false }));
  assert.ok(r.planned.every(p => p.hotel.length <= 1));
  assert.ok(r.infeasible || fits(r));
});

test('the Excel workbook has the plan (changes first) and the daily counts', () => {
  const a = tour({ office: 'Faiz E Husainy Karachi', pax: 8 });
  const b = tour({ office: 'Faiz E Husainy Kenya', pax: 6 });
  const c = tour({ office: 'Fayz E Husayni Trust Mumbai', pax: 5 });
  const r = runPlan(snapshotOf([a, b, c]), settings());
  const book = reshuffleWorkbook(r, new Date('2026-11-25T09:00:00Z'));
  assert.deepEqual(book.SheetNames, ['Plan', 'Daily']);
  const plan = XLSX.utils.sheet_to_json<string[]>(book.Sheets.Plan, { header: 1 });
  assert.match(String(plan[0][0]), /Reshuffle of approved tours arriving 1 Dec–5 Dec 2026 {2}\(Najaf 10 \/ Karbala 10\)/);
  assert.equal(plan[1][0], summaryLine(r));
  const header = plan.findIndex(row => row[0] === 'Tour ID');
  assert.deepEqual(plan[header], ['Tour ID', 'Office', 'Faiz pax', 'Karbala dates', 'Karbala', 'Najaf dates', 'Najaf', 'Change', 'Approved now']);
  const rows = plan.slice(header + 1);
  assert.equal(rows.length, 3);
  assert.match(String(rows[0][7]), /^Hotel/);
  const daily = XLSX.utils.sheet_to_json<(string | number)[]>(book.Sheets.Daily, { header: 1 });
  assert.deepEqual(daily[3], ['Date', 'Najaf now', 'Najaf after (limit 10)', 'Karbala now', 'Karbala after (limit 10)', 'Over the limit now']);
  assert.equal(daily.length, 4 + 5);
});

test('only groups of the chosen size go to a hotel', () => {
  const a = tour({ office: 'Faiz E Husainy Karachi', pax: 8 });
  const b = tour({ office: 'Faiz E Husainy Kenya', pax: 6 });
  const c = tour({ office: 'Fayz E Husayni Trust Mumbai', pax: 5 });
  const big = runPlan(snapshotOf([a, b, c]), settings({ hotelPaxMin: 8 }));
  assert.deepEqual(big.hotelMoves.map(p => p.tour.id), [a.id]);
  assert.deepEqual(big.planned.filter(p => p.hotelAllowed).map(p => p.tour.id), [a.id]);
  assert.ok(fits(big));

  const small = runPlan(snapshotOf([a, b, c]), settings({ hotelPaxMax: 5 }));
  assert.deepEqual(small.hotelMoves.map(p => p.tour.id), [c.id]);
  assert.ok(fits(small));

  const exact = runPlan(snapshotOf([a, b, c]), settings({ hotelPaxMin: 8, hotelPaxMax: 8 }));
  assert.deepEqual(exact.hotelMoves.map(p => p.tour.id), [a.id]);

  // No allowed group of that size: nobody goes, the plan says why and stays over the limit.
  const none = runPlan(snapshotOf([a, b, c]), settings({ hotelPaxMin: 20 }));
  assert.equal(none.hotelMoves.length, 0);
  assert.ok(none.overAfter > 0);
  assert.ok(none.notes.some(n => /has 20 Faiz pax or more/.test(n)));
});

test('group size reads plainly and is kept within bounds', () => {
  assert.equal(sizeText({ hotelPaxMin: 0, hotelPaxMax: 0 }), 'any size');
  assert.equal(sizeText({ hotelPaxMin: 20, hotelPaxMax: 0 }), '20 Faiz pax or more');
  assert.equal(sizeText({ hotelPaxMin: 0, hotelPaxMax: 15 }), 'up to 15 Faiz pax');
  assert.equal(sizeText({ hotelPaxMin: 10, hotelPaxMax: 30 }), '10–30 Faiz pax');
  assert.equal(sizeText({ hotelPaxMin: 12, hotelPaxMax: 12 }), 'exactly 12 Faiz pax');
  const swapped = normalizeReshuffleSettings({ hotelPaxMin: 30, hotelPaxMax: 10 }, '2026-11-25');
  assert.deepEqual([swapped.hotelPaxMin, swapped.hotelPaxMax], [10, 30]);
  const junk = normalizeReshuffleSettings({ hotelPaxMin: -4, hotelPaxMax: 'x' }, '2026-11-25');
  assert.deepEqual([junk.hotelPaxMin, junk.hotelPaxMax], [0, 0]);
});

test('settings are kept within sensible bounds', () => {
  const s = normalizeReshuffleSettings({ from: '2026-12-10', to: '2026-12-01', limits: { NAJAF: -3, KARBALA: '390' }, hotelOffices: 7 }, '2026-11-25');
  assert.equal(s.to, '2026-12-10');
  assert.equal(s.limits.NAJAF, 290);
  assert.equal(s.limits.KARBALA, 390);
  assert.equal(s.hotelOffices, 'Karachi, UAE, Mumbai');
  assert.equal(normalizeReshuffleSettings({ from: '2026-12-01', to: '2027-12-01' }, '2026-11-25').to, '2027-03-31');
});

test('a pre-exited Tour ID goes to a hotel in the chosen city whatever its office, and the plan works around it', () => {
  const a = tour({ office: 'Faiz E Husainy Karachi', pax: 8 });
  const b = tour({ office: 'Faiz E Husainy Kenya', pax: 6 });
  const c = tour({ office: 'Fayz E Husayni Trust Mumbai', pax: 5 });
  // Kenya is not allowed a hotel by the words, and alone the plan would send Karachi or Mumbai.
  const r = runPlan(snapshotOf([a, b, c]), settings({ preExits: [{ ref: b.ref.split('/').pop()!, cities: ['NAJAF'] }] }));
  const pb = r.planned.find(p => p.tour.id === b.id)!;
  assert.deepEqual(pb.hotel, ['NAJAF']);
  assert.deepEqual(pb.preExit, ['NAJAF']);
  assert.equal(pb.hotelAllowed, false);
  assert.ok(r.hotelMoves.some(p => p.tour.id === b.id));
  assert.ok(fits(r));
  assert.match(summaryLine(r), /pre-exited by Tour ID/);
  const book = reshuffleWorkbook(r);
  const plan = XLSX.utils.sheet_to_json<string[]>(book.Sheets.Plan, { header: 1 });
  assert.ok(plan.some(row => /Pre-exit: 2026\/\d+ \(Najaf\)/.test(String(row[0]))));
  assert.ok(plan.some(row => row[0] === b.ref.replace('NKERP/TOUR/', '') && /\(pre-exit\)$/.test(String(row[7]))));

  // Both cities, with hotels for both trips switched off: still both, as asked.
  const both = runPlan(snapshotOf([a, b, c]), settings({ allowBothHotel: false, preExits: [{ ref: b.ref, cities: ['KARBALA', 'NAJAF'] }] }));
  assert.deepEqual(both.planned.find(p => p.tour.id === b.id)!.hotel, ['KARBALA', 'NAJAF']);
  assert.ok(both.planned.filter(p => p.tour.id !== b.id).every(p => p.hotel.length <= 1));

  // Even when the limits need nobody in a hotel.
  const roomy = runPlan(snapshotOf([a, b, c]), settings({ limits: { NAJAF: 100, KARBALA: 100 }, preExits: [{ ref: a.ref, cities: ['KARBALA'] }] }));
  assert.deepEqual(roomy.hotelMoves.map(p => [p.tour.id, p.hotel]), [[a.id, ['KARBALA']]]);
});

test('a pre-exit that names no Tour ID in the window says so', () => {
  const a = tour({ office: 'Faiz E Husainy Karachi', pax: 8 });
  const late = tour({ office: 'Faiz E Husainy Kenya', pax: 6, arrivalAt: '2026-12-07T06:00:00', departureAt: '2026-12-09T06:00:00',
    approved: [seg('KARBALA', '2026-12-07', '2026-12-08'), seg('NAJAF', '2026-12-08', '2026-12-09')] });
  const r = runPlan(snapshotOf([a, late]), settings({ limits: { NAJAF: 100, KARBALA: 100 }, preExits: [{ ref: '9999', cities: ['NAJAF'] }, { ref: late.ref, cities: ['NAJAF'] }] }));
  assert.equal(r.hotelMoves.length, 0);
  assert.ok(r.notes.some(n => /^Pre-exit 9999: no approved Tour ID/.test(n)));
  assert.ok(r.notes.some(n => /arrives 7 Dec, outside 1 Dec–5 Dec/.test(n)));
});

test('office by office: swap only keeps an office in Faiz, exit and swap lets any office go', () => {
  const a = tour({ office: 'Faiz E Husainy Karachi', pax: 8 });
  const b = tour({ office: 'Faiz E Husainy Kenya', pax: 6 });
  const c = tour({ office: 'Fayz E Husayni Trust Mumbai', pax: 5 });
  // Mumbai swap only, every other office exit and swap (Kenya too, though the words leave it out).
  const rules = { 'fayz e husayni trust mumbai': 'swap', 'faiz e husainy karachi': 'exit', 'faiz e husainy kenya': 'exit' } as const;
  const r = runPlan(snapshotOf([a, b, c]), settings({ officeRules: rules }));
  assert.ok(!r.hotelMoves.some(p => p.tour.id === c.id));
  assert.equal(r.planned.find(p => p.tour.id === c.id)!.hotelAllowed, false);
  assert.equal(r.planned.find(p => p.tour.id === b.id)!.hotelAllowed, true);
  assert.deepEqual(r.matchedOffices, ['Faiz E Husainy Karachi', 'Faiz E Husainy Kenya']);
  assert.ok(fits(r));
  // Kenya alone may exit: the hotel group is Kenya's.
  const kenya = runPlan(snapshotOf([a, b, c]), settings({ officeRules: { 'faiz e husainy karachi': 'swap', 'fayz e husayni trust mumbai': 'swap', 'faiz e husainy kenya': 'exit' } }));
  assert.deepEqual(kenya.hotelMoves.map(p => p.tour.id), [b.id]);
  assert.match(summaryLine(kenya), /from Faiz E Husainy Kenya\./);
  // Every office swap only: nobody goes to a hotel.
  const none = runPlan(snapshotOf([a, b, c]), settings({ officeRules: { 'faiz e husainy karachi': 'swap', 'fayz e husayni trust mumbai': 'swap', 'faiz e husainy kenya': 'swap' } }));
  assert.equal(none.hotelMoves.length, 0);
  assert.ok(none.notes.some(n => /set to swap only/.test(n)));
  // An office not set follows the words.
  assert.equal(officeMode(a, settings({ officeRules: { 'faiz e husainy kenya': 'exit' } })), 'exit');
  assert.equal(officeMode(b, settings()), 'swap');
});

test('pre-exits and office choices are kept within bounds', () => {
  const s = normalizeReshuffleSettings({
    officeRules: { '  Fayz  E Husayni Trust MUMBAI ': 'swap', Karachi: 'hotel', '': 'exit' },
    preExits: [{ ref: ' 2026/3161 ', cities: ['NAJAF', 'BAGHDAD'] }, { ref: '3162', cities: [] }, { ref: 'NKERP/TOUR/2026/3161', cities: ['KARBALA'] }, 'x'],
  }, '2026-11-25');
  assert.deepEqual(s.officeRules, { 'fayz e husayni trust mumbai': 'swap' });
  assert.deepEqual(s.preExits, [{ ref: 'NKERP/TOUR/2026/3161', cities: ['KARBALA'] }]);
  assert.deepEqual(normalizeReshuffleSettings({ officeRules: ['exit'], preExits: 'x' }, '2026-11-25').officeRules, {});
  assert.ok(refMatches('NKERP/TOUR/2026/3161', '3161'));
  assert.ok(refMatches('NKERP/TOUR/2026/3161', '2026/3161'));
  assert.ok(!refMatches('NKERP/TOUR/2026/13161', '3161'));
  assert.ok(!refMatches('NKERP/TOUR/2026/3161', ''));
});

test('only groups of the swap size change their order or dates; the others keep what is approved', () => {
  const a = tour({ office: 'Faiz E Husainy Karachi', pax: 8 });
  const b = tour({ office: 'Faiz E Husainy Kenya', pax: 6 });
  // Any group may swap: the smaller one would do as well, and either fits.
  const big = runPlan(snapshotOf([a, b]), settings({ swapPaxMin: 7 }));
  assert.equal(big.hotelMoves.length, 0);
  assert.deepEqual(big.swaps.map(p => p.tour.id), [a.id]);
  assert.ok(fits(big));
  assert.ok(big.notes.some(n => /Only groups of 7 Faiz pax or more may change.*the other 1 keep/.test(n)));
  // No group is the swap size: the plan sends the Karachi group to a hotel instead of swapping.
  const none = runPlan(snapshotOf([a, b]), settings({ swapPaxMin: 9 }));
  assert.equal(none.swaps.length, 0);
  assert.equal(none.hotelMoves.length, 1);
  assert.equal(none.hotelMoves[0].tour.id, a.id);
  assert.ok(fits(none));
});

test('swap size is kept within bounds and defaults to groups of 10 or more', () => {
  const d = normalizeReshuffleSettings({}, '2026-11-25');
  assert.equal(d.swapPaxMin, 10);
  assert.equal(d.swapPaxMax, 0);
  const s = normalizeReshuffleSettings({ swapPaxMin: 30, swapPaxMax: 12 }, '2026-11-25');
  assert.deepEqual([s.swapPaxMin, s.swapPaxMax], [12, 30]);
  assert.ok(swapSizeAllowed({ paxFaiz: 12 }, s) && !swapSizeAllowed({ paxFaiz: 31 }, s));
});
