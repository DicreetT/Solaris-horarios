export type ReportTable = { title: string; columns: string[]; rows: string[][] };
export type ReportPart = {
  process: string;
  title: string;
  responsible: string;
  status: string;
  author: string;
  reviewers: string[];
  generatedAt: string;
  tables: ReportTable[];
};
export type OperationalReport = {
  year: number;
  month: number;
  process: string;
  generatedAt: string;
  parts: ReportPart[];
};
type RecordVersion = { reportOutdated?: boolean; year: number; month: number; process: string; updatedAt: string };
export const finalProcess = 'cierre_comun';
export const reportPeriod = (year: number, month: number) => year + '-' + String(month).padStart(2, '0');

export function mergeReports(...sources: (OperationalReport[] | undefined)[]) {
  const latest = new Map<string, OperationalReport>();
  for (const list of sources) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item?.parts?.length) continue;
      const key = reportPeriod(item.year, item.month) + '/' + item.process;
      const previous = latest.get(key);
      if (!previous || item.generatedAt > previous.generatedAt) latest.set(key, item);
    }
  }
  return [...latest.values()].sort((a, b) => b.generatedAt.localeCompare(a.generatedAt));
}

export function reportIsCurrent(report: OperationalReport, records: RecordVersion[]) {
  return report.parts.every(part => records.some(r =>
    !r.reportOutdated && r.year === report.year && r.month === report.month && r.process === part.process && r.updatedAt === part.generatedAt
  ));
}

export function reportTitle(report: OperationalReport) {
  return report.process === finalProcess ? 'Informe final de Control operativo' : report.parts[0].title;
}

// Freeze the reviewed values, including automated data, rather than re-reading live stock at download.
export async function downloadOperationalReport(report: OperationalReport) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const pdf = new jsPDF({ orientation: 'landscape', format: 'a4', unit: 'mm' });
  const period = reportPeriod(report.year, report.month);
  const title = reportTitle(report);
  const date = (value: string) => new Date(value).toLocaleString('es-ES', { timeZone: 'Europe/Madrid' });
  const clean = (text: string) => String(text ?? '').replace(/→/g, 'a').replace(/−/g, '-').replace(/[  ]/g, ' ');
  const header = (page: number) => {
    pdf.setPage(page);
    pdf.setFontSize(9).setTextColor(54, 80, 104);
    pdf.text('LUNARIS   /   ' + period + '   /   ' + clean(title), 12, 9);
    pdf.text('Generado el ' + date(report.generatedAt) + ' · Madrid', 285, 9, { align: 'right' });
    pdf.setDrawColor(206, 221, 229).line(12, 12, 285, 12);
    pdf.text('Control operativo   /   ' + period, 12, 204);
    pdf.text(page + ' / ' + pdf.getNumberOfPages(), 285, 204, { align: 'right' });
  };
  report.parts.forEach((part, i) => {
    if (i) pdf.addPage();
    pdf.setTextColor(13, 93, 87).setFontSize(16).text(clean(part.title), 12, 22);
    const meta = clean([part.status, 'Responsables · ' + part.responsible, 'Generado por ' + part.author, date(part.generatedAt)].join('    /    '));
    pdf.setFontSize(9).setTextColor(51, 65, 85);
    const lines: string[] = pdf.splitTextToSize(meta + (part.reviewers?.length ? '    /    Revisado por ' + part.reviewers.join(', ') : ''), 270);
    pdf.text(lines, 12, 29);
    let y = 31 + lines.length * 4;
    for (const table of part.tables) {
      const indexes = table.columns.map((_, n) => n);
      const groups = [indexes.slice(0, 10)];
      for (let n = 10; n < indexes.length; n += 8) groups.push([0, 1, ...indexes.slice(n, n + 8)]);
      for (const [group, cols] of groups.entries()) {
        if (y > 172) { pdf.addPage(); y = 17; }
        const label = clean(table.title) + (groups.length > 1 ? ' · ' + (group + 1) + '/' + groups.length : '');
        autoTable(pdf, {
          startY: y, margin: { top: 16, bottom: 12, left: 12, right: 12 },
          head: [[{ content: label, colSpan: cols.length, styles: { fillColor: [20, 52, 72], fontSize: 10 } }],
            cols.map(k => clean(table.columns[k]))],
          body: table.rows.map(row => cols.map(k => clean(row[k]) || '—')),
          headStyles: { fillColor: [16, 110, 102] },
          styles: { fontSize: 8, cellPadding: 1.4, overflow: 'linebreak' },
          columnStyles: cols.length === 2 ? { 0: { cellWidth: 70 }, 1: { cellWidth: 203 } } : {},
          rowPageBreak: 'avoid',
        });
        y = (pdf as typeof pdf & {lastAutoTable: {finalY: number}}).lastAutoTable.finalY + 4;
      }
    }
  });
  for (let i = 1; i <= pdf.getNumberOfPages(); i++) header(i);
  pdf.save('Lunaris-' + period + '-' + report.process + '.pdf');
}

export type CustomReport = { tables: ReportTable[]; unavailable: boolean };

export function reportFields(title: string, rows: (string | number | undefined)[][]): ReportTable {
  return { title, columns: ['Concepto', 'Detalle'], rows: rows.map(row => row.map(value => String(value ?? ''))) };
}
