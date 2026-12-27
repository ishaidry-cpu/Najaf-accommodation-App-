import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import { saveOrDownloadPdf, PdfDownloadResult } from './pdfExport';
import {
  AllocationOccupant,
  BuildingAllocation,
  BuildingStats,
  RoomAllocationReport,
  RoomAllocationRow,
  reportDate,
  reportFileStem,
} from './roomAllocationReport';

const BRAND: [number, number, number] = [18, 78, 57];
const GOLD: [number, number, number] = [235, 213, 158];
const INK: [number, number, number] = [28, 25, 23];

const STATUS_FILL: Record<string, { fill: [number, number, number]; text: [number, number, number] }> = {
  Occupied: { fill: [254, 226, 226], text: [153, 27, 27] },
  'Part occupied': { fill: [255, 237, 213], text: [154, 52, 18] },
  Vacant: { fill: [220, 252, 231], text: [22, 101, 52] },
  Blocked: { fill: [231, 229, 228], text: [68, 64, 60] },
  'Not in inventory': { fill: [254, 249, 195], text: [113, 63, 18] },
};

const scopeText = (report: RoomAllocationReport) =>
  report.scope === 'on_date'
    ? `In the rooms on the night of ${reportDate(report.date)}`
    : `Staying on ${reportDate(report.date)} and every later allocation`;

const statsLine = (s: BuildingStats) =>
  `${s.rooms} rooms · ${s.capacity} beds · ${s.occupied} occupied · ${s.partOccupied} part occupied · ${s.vacant} vacant` +
  `${s.blocked ? ` · ${s.blocked} blocked` : ''} · ${s.pax} pax in · ${s.vacantBeds} beds free · ${s.tours} tours`;

const shortDay = (value: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return value;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? value : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
};

/** "29 Nov 10:00 AM to 3 Dec 08:00 AM": short enough to stay on one line. */
const stayCell = (o: AllocationOccupant) =>
  `${[shortDay(o.arrivalDate), o.arrivalTime].filter(Boolean).join(' ') || '—'} to ${[shortDay(o.departureDate), o.departureTime].filter(Boolean).join(' ') || '—'}`;

const zairCell = (o: AllocationOccupant) => {
  const bits = [o.name, o.itsId && `ITS ${o.itsId}`, [o.gender && o.gender[0], o.age].filter(Boolean).join('/')].filter(Boolean);
  return `${o.onDate ? '' : 'Next: '}${bits.join(' · ')}`;
};

type Cell = string | { content: string; rowSpan: number };

/** One table line per zair; the room's own cells span all of its zaereen. */
function roomBody(row: RoomAllocationRow): Cell[][] {
  const span = Math.max(1, row.occupants.length);
  const cell = (content: string): Cell => (span > 1 ? { content, rowSpan: span } : content);
  const roomCells: Cell[] = [
    cell(row.roomNumber),
    cell(row.floorLabel || '—'),
    cell(row.capacity ? `${row.capacity}${row.buffer ? ` +${row.buffer}` : ''}` : '—'),
    cell(String(row.pax)),
    cell(row.status === 'Blocked' || row.status === 'Not in inventory' ? '—' : String(row.vacant)),
    cell(row.status),
  ];
  if (row.occupants.length === 0) {
    return [[...roomCells, row.status === 'Blocked' ? row.blockedReason : '—', '—', '—']];
  }
  return row.occupants.map((o, i) => [
    ...(i === 0 ? roomCells : []),
    zairCell(o),
    [o.tourId || '—', o.family].filter(Boolean).join(' · '),
    stayCell(o),
  ]);
}

function drawPageHeader(doc: jsPDF, title: string, subtitle: string) {
  const w = doc.internal.pageSize.getWidth();
  doc.setFillColor(...BRAND);
  doc.rect(0, 0, w, 58, 'F');
  doc.setFillColor(...GOLD);
  doc.rect(0, 58, w, 3, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text(title, 30, 27);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(...GOLD);
  doc.text(subtitle, 30, 44);
  doc.setTextColor(226, 232, 240);
  doc.setFontSize(8);
  doc.text(`Printed ${new Date().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}`, w - 30, 27, { align: 'right' });
  doc.text('Faiz-e-Husaini · Najaf accommodation', w - 30, 44, { align: 'right' });
}

function drawBuilding(doc: jsPDF, section: BuildingAllocation, startY: number) {
  const w = doc.internal.pageSize.getWidth();
  doc.setFillColor(...BRAND);
  doc.roundedRect(24, startY, w - 48, 34, 3, 3, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(...GOLD);
  doc.text(`${section.building.toUpperCase()} — ROOM ALLOCATION`, 34, startY + 14);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(255, 255, 255);
  doc.text(statsLine(section.stats), 34, startY + 27);

  autoTable(doc, {
    startY: startY + 40,
    head: [['Room', 'Floor', 'Capacity', 'Pax', 'Free', 'Status', 'Zair (name · ITS · gender/age)', 'Tour ID · family', 'Stay (arrival to departure point & time)']],
    body: section.rows.length
      ? section.rows.flatMap(roomBody)
      : [['No rooms in this building', '', '', '', '', '', '', '', '']],
    theme: 'grid',
    headStyles: { fillColor: INK, textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 7.5 },
    bodyStyles: { fontSize: 7.5, cellPadding: 3, valign: 'top', textColor: INK },
    columnStyles: {
      0: { cellWidth: 40, fontStyle: 'bold' },
      1: { cellWidth: 50 },
      2: { cellWidth: 44, halign: 'center' },
      3: { cellWidth: 30, halign: 'center' },
      4: { cellWidth: 30, halign: 'center' },
      5: { cellWidth: 62 },
      7: { cellWidth: 95 },
      8: { cellWidth: 150 },
    },
    didParseCell: (data) => {
      if (data.section !== 'body' || data.column.index !== 5) return;
      const raw = data.cell.raw as Cell;
      const tone = STATUS_FILL[typeof raw === 'string' ? raw : raw?.content];
      if (tone) {
        data.cell.styles.fillColor = tone.fill;
        data.cell.styles.textColor = tone.text;
        data.cell.styles.fontStyle = 'bold';
      }
    },
    margin: { left: 24, right: 24, top: 30 },
  });
  return (doc as any).lastAutoTable.finalY as number;
}

function drawSummary(doc: jsPDF, report: RoomAllocationReport, startY: number) {
  const row = (name: string, s: BuildingStats) => [
    name, String(s.rooms), String(s.capacity), String(s.occupied), String(s.partOccupied), String(s.vacant),
    String(s.blocked), String(s.pax), String(s.vacantBeds), String(s.tours),
  ];
  autoTable(doc, {
    startY,
    head: [['Building', 'Rooms', 'Beds', 'Occupied', 'Part occupied', 'Vacant', 'Blocked', 'Pax in', 'Beds free', 'Tours']],
    body: report.buildings.map((b) => row(b.building, b.stats)),
    foot: [row('All buildings', report.totals)],
    theme: 'grid',
    headStyles: { fillColor: BRAND, textColor: GOLD, fontStyle: 'bold', fontSize: 9 },
    footStyles: { fillColor: [245, 245, 244], textColor: INK, fontStyle: 'bold', fontSize: 9 },
    bodyStyles: { fontSize: 9, textColor: INK },
    columnStyles: { 0: { fontStyle: 'bold' } },
    margin: { left: 24, right: 24 },
  });
  return (doc as any).lastAutoTable.finalY as number;
}

function buildPdf(report: RoomAllocationReport): jsPDF {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const consolidated = report.buildingFilter === 'ALL';
  const title = consolidated ? 'ROOM ALLOCATION — ALL BUILDINGS' : `ROOM ALLOCATION — ${report.buildingFilter.toUpperCase()}`;
  drawPageHeader(doc, title, scopeText(report));

  let y = 76;
  if (consolidated) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(...INK);
    doc.text('Summary by building', 24, y);
    y = drawSummary(doc, report, y + 8) + 24;
  }

  report.buildings.forEach((section, i) => {
    // Every building starts on a fresh page in the consolidated report, after the summary.
    if (consolidated || i > 0) {
      doc.addPage();
      drawPageHeader(doc, title, scopeText(report));
      y = 76;
    }
    y = drawBuilding(doc, section, y) + 20;
  });

  if (report.buildings.length === 0) {
    doc.setFontSize(10);
    doc.setTextColor(...INK);
    doc.text('No buildings or rooms to report.', 24, y);
  }

  const pages = doc.getNumberOfPages();
  const h = doc.internal.pageSize.getHeight();
  const w = doc.internal.pageSize.getWidth();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(120, 113, 108);
    doc.text(`Room allocation · ${reportDate(report.date)}`, 24, h - 12);
    doc.text(`Page ${p} of ${pages}`, w - 24, h - 12, { align: 'right' });
  }
  return doc;
}

/** Downloads the report as a landscape A4 PDF: one building, or a summary page and every building. */
export function downloadRoomAllocationPdf(report: RoomAllocationReport): PdfDownloadResult {
  return saveOrDownloadPdf(buildPdf(report), `${reportFileStem(report)}.pdf`);
}

/** Excel sheet names: at most 31 characters, none of : \ / ? * [ ], and unique in the workbook. */
function sheetName(name: string, used: Set<string>): string {
  const base = (name.replace(/[:\\/?*[\]]/g, ' ').trim() || 'Building').slice(0, 31);
  let candidate = base;
  for (let n = 2; used.has(candidate.toLowerCase()); n++) {
    const suffix = ` (${n})`;
    candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

/** One line per zair (and one per empty room), so the sheet can be sorted and filtered. */
function buildingSheetRows(section: BuildingAllocation) {
  const out: Record<string, string | number>[] = [];
  for (const row of section.rows) {
    const roomCols = {
      Building: row.building,
      Floor: row.floorLabel,
      Room: row.roomNumber,
      Capacity: row.capacity,
      Buffer: row.buffer,
      'Room status': row.status,
      'Pax in room': row.pax,
      'Beds free': row.status === 'Blocked' || row.status === 'Not in inventory' ? '' : row.vacant,
    };
    if (row.occupants.length === 0) {
      out.push({ ...roomCols, 'Zair name': '', ITS: '', Gender: '', Age: '', Family: '', 'Tour ID': '', Office: '', 'Group lead': '', Arrival: '', 'Departure (point & time)': '', Stay: '', Note: row.blockedReason });
      continue;
    }
    for (const o of row.occupants) {
      out.push({
        ...roomCols,
        'Zair name': o.name,
        ITS: o.itsId,
        Gender: o.gender,
        Age: o.age,
        Family: o.family,
        'Tour ID': o.tourId,
        Office: o.officeName,
        'Group lead': o.groupLeadName,
        Arrival: [o.arrivalDate, o.arrivalTime].filter(Boolean).join(' '),
        'Departure (point & time)': [o.departureDate, o.departureTime].filter(Boolean).join(' '),
        Stay: o.onDate ? 'In the room' : 'Later stay',
        Note: row.blockedReason,
      });
    }
  }
  return out;
}

const COLUMN_WIDTHS = [12, 11, 7, 9, 7, 15, 10, 9, 30, 11, 8, 6, 8, 12, 28, 26, 18, 18, 11, 14];

export function roomAllocationWorkbook(report: RoomAllocationReport): XLSX.WorkBook {
  const book = XLSX.utils.book_new();
  const used = new Set<string>();

  const summary = report.buildings.map((b) => ({
    Building: b.building, Rooms: b.stats.rooms, Beds: b.stats.capacity, Occupied: b.stats.occupied,
    'Part occupied': b.stats.partOccupied, Vacant: b.stats.vacant, Blocked: b.stats.blocked,
    'Pax in': b.stats.pax, 'Beds free': b.stats.vacantBeds, Tours: b.stats.tours,
  }));
  if (report.buildings.length > 1) {
    const t = report.totals;
    summary.push({
      Building: 'All buildings', Rooms: t.rooms, Beds: t.capacity, Occupied: t.occupied, 'Part occupied': t.partOccupied,
      Vacant: t.vacant, Blocked: t.blocked, 'Pax in': t.pax, 'Beds free': t.vacantBeds, Tours: t.tours,
    });
  }
  const summarySheet = XLSX.utils.json_to_sheet(summary);
  XLSX.utils.sheet_add_aoa(summarySheet, [[], [scopeText(report)]], { origin: -1 });
  summarySheet['!cols'] = [{ wch: 18 }, ...Array(9).fill({ wch: 12 })];
  XLSX.utils.book_append_sheet(book, summarySheet, sheetName('Summary', used));

  const all: Record<string, string | number>[] = [];
  for (const section of report.buildings) {
    const rows = buildingSheetRows(section);
    all.push(...rows);
    const sheet = XLSX.utils.json_to_sheet(rows);
    sheet['!cols'] = COLUMN_WIDTHS.map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(book, sheet, sheetName(section.building, used));
  }
  if (report.buildings.length > 1) {
    const sheet = XLSX.utils.json_to_sheet(all);
    sheet['!cols'] = COLUMN_WIDTHS.map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(book, sheet, sheetName('All buildings', used));
  }
  return book;
}

/** Downloads the report as an Excel workbook: a summary sheet, a sheet per building, and an all-buildings sheet. */
export function downloadRoomAllocationExcel(report: RoomAllocationReport): string {
  const fileName = `${reportFileStem(report)}.xlsx`;
  XLSX.writeFile(roomAllocationWorkbook(report), fileName);
  return fileName;
}
