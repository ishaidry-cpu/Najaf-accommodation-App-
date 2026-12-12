/**
 * Reshuffle report as an Excel workbook: the plan (changes first, then every other group) and the daily Faiz
 * counts now and after, against the scenario limits. Same content as the Reshuffle tab's preview.
 */
import * as XLSX from 'xlsx';
import { CITY_NAME, fmtDay } from './approvalPlanner';
import { CHANGE_LABEL, changeKind, cityDates, cityStay, officeName, preExitText, refMatches, type ReshuffleReport, sizeText, staysText, summaryLine, swapSizeText, tourLabel } from './reshuffle';

const stamp = (iso: string | null) => {
  if (!iso) return 'not yet';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Baghdad' });
};

export function reshuffleWorkbook(r: ReshuffleReport, generatedAt = new Date()): XLSX.WorkBook {
  const { NAJAF: nLimit, KARBALA: kLimit } = r.settings.limits;
  const window = `${fmtDay(r.settings.from)}–${fmtDay(r.settings.to, true)}`;
  const head = ['Tour ID', 'Office', 'Faiz pax', 'Karbala dates', 'Karbala', 'Najaf dates', 'Najaf', 'Change', 'Approved now'];
  const top = [
    [`Reshuffle of approved tours arriving ${window}  (Najaf ${nLimit} / Karbala ${kLimit})`],
    [summaryLine(r)],
    [`Highest day now: Najaf ${r.peaks.now.NAJAF}, Karbala ${r.peaks.now.KARBALA}. After: Najaf ${r.peaks.after.NAJAF}, Karbala ${r.peaks.after.KARBALA}.`],
    [`Offices that may go to hotel: ${Object.keys(r.settings.officeRules).length ? (r.matchedOffices.join(', ') || 'none (swap only)') : r.settings.hotelOffices.trim() || 'any office'}` +
      `${r.settings.preExits.length ? ` · Pre-exit: ${r.settings.preExits.map(e => `${tourLabel(r.planned.find(p => refMatches(p.tour.ref, e.ref))?.tour.ref ?? e.ref)} (${preExitText(e.cities)})`).join(', ')}` : ''} · Group size: ${sizeText(r.settings)} · Swap size: ${swapSizeText(r.settings)} · Hotel for both trips: ${r.settings.allowBothHotel ? 'allowed' : 'not allowed'} · NKERP read ${stamp(r.collectedAt)} · Generated ${stamp(generatedAt.toISOString())}`],
    ...r.notes.map(n => [n]),
    [],
  ];
  const upper = (s: string) => (s === 'Hotel' ? 'HOTEL' : s);
  const body = [...r.hotelMoves, ...r.swaps, ...r.unchanged].map(p => [
    tourLabel(p.tour.ref), officeName(p.tour), p.tour.paxFaiz,
    cityDates(p.segments, 'KARBALA'), upper(cityStay(p, 'KARBALA')), cityDates(p.segments, 'NAJAF'), upper(cityStay(p, 'NAJAF')),
    `${CHANGE_LABEL[changeKind(p)]}${p.preExit.length ? ' (pre-exit)' : ''}`, staysText(p.tour.approved),
  ]);
  const ws = XLSX.utils.aoa_to_sheet([...top, head, ...body]);
  const headerRow = top.length;
  ws['!merges'] = top.slice(0, -1).map((_, row) => ({ s: { r: row, c: 0 }, e: { r: row, c: head.length - 1 } }));
  ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: headerRow, c: 0 }, e: { r: headerRow + Math.max(body.length, 1), c: head.length - 1 } }) };
  ws['!cols'] = [13, 34, 9, 17, 9, 17, 9, 18, 46].map(wch => ({ wch }));

  const dHead = ['Date', 'Najaf now', `Najaf after (limit ${nLimit})`, 'Karbala now', `Karbala after (limit ${kLimit})`, 'Over the limit now'];
  const dates = [...new Set(r.days.map(d => d.date))];
  const dBody = dates.map(date => {
    const n = r.days.find(d => d.date === date && d.city === 'NAJAF')!;
    const k = r.days.find(d => d.date === date && d.city === 'KARBALA')!;
    const over = [n, k].filter(x => x.now > x.limit).map(x => CITY_NAME[x.city]).join(', ');
    return [fmtDay(date), n.now, n.after, k.now, k.after, over];
  });
  const dTop = [['Faiz pax per day: now vs after the reshuffle'], ['"Now" is NKERP\'s dashboard (column A). "After" keeps every other approved tour as it is.'], []];
  const ds = XLSX.utils.aoa_to_sheet([...dTop, dHead, ...dBody]);
  ds['!merges'] = [0, 1].map(row => ({ s: { r: row, c: 0 }, e: { r: row, c: dHead.length - 1 } }));
  ds['!cols'] = [12, 11, 20, 12, 22, 18].map(wch => ({ wch }));

  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, ws, 'Plan');
  XLSX.utils.book_append_sheet(book, ds, 'Daily');
  book.Props = { Title: `Reshuffle ${window}`, Subject: 'Faiz-e-Husaini Najaf and Karbala reshuffle', CreatedDate: generatedAt };
  return book;
}

export const reshuffleFileName = (r: ReshuffleReport) => `Reshuffle-${r.settings.from}-to-${r.settings.to}.xlsx`;

export function downloadReshuffleExcel(r: ReshuffleReport) {
  XLSX.writeFile(reshuffleWorkbook(r), reshuffleFileName(r));
}
