// The synthetic raw client expense reports (issue #49, ADR-31): data/reconciliation/expense_lines.json
// written back as the files clients send, one per company, each in its own layout. They are what
// the normalization must turn back into exactly those lines (npm run evals:recon).
//
//   NOVA   Excel, Hebrew headers, Excel dates, ₪ number format, a total row
//   GALIL  CSV (UTF-8 BOM), Hebrew headers, dd/mm/yyyy, "₪3,288" amounts
//   ORAN   Excel, a title row and a blank row, English headers, "08-Nov-2026" text dates
//   BLUE   CSV with semicolons, a currency column, dd.mm.yyyy
//   HELIX  Excel, a corporate card number column (must never reach the model), committed as the
//          PDF that Excel makes of it (evals/reportToPdf.ps1): right-to-left Hebrew in a PDF
//
// Travelers appear by their full name, as a client writes them. Pure: no file access here, so the
// tests can build them too. evals/writeRawReports.ts saves them to data/reconciliation/raw/.
import * as XLSX from "xlsx";

export type ExpenseLineJson = {
  companyCode: string;
  period: string;
  sourceFileName: string;
  lineNo: number;
  travelerRef?: string;
  pnr?: string;
  serviceDate: string;
  amount: { amount: number; currency: string };
  description: string;
};
export type TravelerJson = { companyCode: string; travelerRef: string; displayName: string };
export type RawReportFile = { companyCode: string; fileName: string; bytes: Uint8Array };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function parts(iso: string) {
  const [y, m, d] = iso.split("-");
  return { y, m, d, date: new Date(Date.UTC(Number(y), Number(m) - 1, Number(d))) };
}

const thousands = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

/** A Luhn-valid test card number for line i (never a real card). */
export function testCard(i: number): string {
  const base = `45801234${String(10000000 + i).slice(1)}`; // 15 digits
  for (let c = 0; c <= 9; c++) {
    const digits = base + c;
    let sum = 0;
    for (let k = 0; k < 16; k++) {
      let d = Number(digits[15 - k]);
      if (k % 2 === 1) {
        d *= 2;
        if (d > 9) d -= 9;
      }
      sum += d;
    }
    if (sum % 10 === 0) return digits.replace(/(\d{4})(?=\d)/g, "$1 ");
  }
  throw new Error("unreachable");
}

function workbook(rows: unknown[][], format: (ws: XLSX.WorkSheet) => void): Uint8Array {
  const ws = XLSX.utils.aoa_to_sheet(rows, { cellDates: true, UTC: true } as XLSX.AOA2SheetOpts);
  format(ws);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Expenses");
  return new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx", compression: true }) as ArrayBuffer);
}

function csv(rows: string[][], sep: string): Uint8Array {
  const cell = (c: string) => (c.includes(sep) || c.includes('"') || c.includes("\n") ? `"${c.replace(/"/g, '""')}"` : c);
  return new TextEncoder().encode("\uFEFF" + rows.map((r) => r.map(cell).join(sep)).join("\r\n") + "\r\n");
}

/** Every cell of column `col` from row `from` (0-based) on gets number format `z`. */
function formatColumn(ws: XLSX.WorkSheet, col: number, from: number, to: number, z: string) {
  for (let r = from; r <= to; r++) {
    const cell = ws[XLSX.utils.encode_cell({ r, c: col })] as XLSX.CellObject | undefined;
    if (cell) cell.z = z;
  }
}

/** The raw report of each company, from its expense lines. */
export function buildRawReports(lines: ExpenseLineJson[], travelers: TravelerJson[]): RawReportFile[] {
  const name = (l: ExpenseLineJson) => {
    const t = travelers.find((x) => x.companyCode === l.companyCode && x.travelerRef === l.travelerRef);
    if (!t) throw new Error(`No traveler ${l.travelerRef} in ${l.companyCode}`);
    return t.displayName;
  };
  const of = (code: string) => lines.filter((l) => l.companyCode === code).sort((a, b) => a.lineNo - b.lineNo);
  const fileName = (code: string, ext: string) => `${code.toLowerCase()}-expense-report-2026-11.${ext}`;
  const files: RawReportFile[] = [];

  // NOVA: Excel, Hebrew headers, real dates, ₪ format, a total row
  const nova = of("NOVA");
  files.push({
    companyCode: "NOVA",
    fileName: fileName("NOVA", "xlsx"),
    bytes: workbook(
      [
        ["שם העובד", "תאריך", "מספר הזמנה", "תיאור", "סכום"],
        ...nova.map((l) => [name(l), parts(l.serviceDate).date, l.pnr ?? "", l.description, l.amount.amount]),
        ['סה"כ', "", "", "", nova.reduce((s, l) => s + l.amount.amount, 0)],
      ],
      (ws) => {
        formatColumn(ws, 1, 1, nova.length, "dd/mm/yyyy");
        formatColumn(ws, 4, 1, nova.length + 1, '"₪"#,##0.00');
      },
    ),
  });

  // GALIL: CSV, Hebrew headers, dd/mm/yyyy, "₪3,288"
  files.push({
    companyCode: "GALIL",
    fileName: fileName("GALIL", "csv"),
    bytes: csv(
      [
        ["עובד", "תאריך שירות", "PNR", "פירוט", "סכום"],
        ...of("GALIL").map((l) => {
          const { y, m, d } = parts(l.serviceDate);
          return [name(l), `${d}/${m}/${y}`, l.pnr ?? "", l.description, `₪${thousands(l.amount.amount)}`];
        }),
      ],
      ",",
    ),
  });

  // ORAN: Excel, a title, a blank row, English headers, text dates "08-Nov-2026"
  const oran = of("ORAN");
  files.push({
    companyCode: "ORAN",
    fileName: fileName("ORAN", "xlsx"),
    bytes: workbook(
      [
        ["Oran Systems - travel expenses, November 2026"],
        [],
        ["Employee", "Date", "Booking ref", "Description", "Amount ILS"],
        ...oran.map((l) => {
          const { y, m, d } = parts(l.serviceDate);
          return [name(l), `${d}-${MONTHS[Number(m) - 1]}-${y}`, l.pnr ?? "", l.description, l.amount.amount];
        }),
      ],
      (ws) => formatColumn(ws, 4, 3, oran.length + 2, "#,##0"),
    ),
  });

  // BLUE: CSV with semicolons, dd.mm.yyyy, a currency column
  files.push({
    companyCode: "BLUE",
    fileName: fileName("BLUE", "csv"),
    bytes: csv(
      [
        ["Date", "Traveler", "Reference", "Details", "Amount", "Currency"],
        ...of("BLUE").map((l) => {
          const { y, m, d } = parts(l.serviceDate);
          return [`${d}.${m}.${y}`, name(l), l.pnr ?? "", l.description, l.amount.amount.toFixed(2), l.amount.currency];
        }),
      ],
      ";",
    ),
  });

  // HELIX: Excel with the corporate card number of every charge
  const helix = of("HELIX");
  files.push({
    companyCode: "HELIX",
    fileName: fileName("HELIX", "xlsx"),
    bytes: workbook(
      [
        ["שם הנוסע", "כרטיס אשראי", "תאריך", "PNR", "תיאור", 'סכום בש"ח'],
        ...helix.map((l, i) => [name(l), testCard(i), parts(l.serviceDate).date, l.pnr ?? "", l.description, l.amount.amount]),
      ],
      (ws) => formatColumn(ws, 2, 1, helix.length, "d/m/yyyy"),
    ),
  });
  return files;
}
