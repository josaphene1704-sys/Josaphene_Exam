// The client's reconciliation report as an Excel file (issue #50, ADR-32). The data comes from
// reconciliation.exportReport, which refuses before approval; the file is built here, in the
// browser, and never stored. The sheets are plain rows (tested in reconExport.test.ts); SheetJS
// only writes them, right to left. The PDF is the same report printed (ReconScreen ReportPrint).
import type { ClientReport } from "@/convex/lib/reconReport";
import type { Money } from "@/convex/lib/money";
import { DECISION_LABELS, DISCREPANCY_TYPE_LABELS } from "./labels";

export type Sheet = { name: string; rows: (string | number)[][]; widths: number[] };

/** yyyy-mm-dd → d.m.yyyy */
export function formatDay(iso: string): string {
  const [y, m, d] = iso.split("-");
  return d ? `${Number(d)}.${Number(m)}.${y}` : iso;
}

/** "2026-11" → "11/2026" */
export function formatPeriod(period: string): string {
  const [y, m] = period.split("-");
  return `${m}/${y}`;
}

export function formatAmount(m: Money): string {
  const fixed = Math.abs(m.amount).toFixed(2).replace(/\.00$/, "");
  const [int, frac] = fixed.split(".");
  return `${m.amount < 0 ? "-" : ""}${int.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac ? "." + frac : ""} ${m.currency}`;
}

const approvedDay = new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", day: "numeric", month: "numeric", year: "numeric" });
export const formatApproved = (at: number) => approvedDay.format(new Date(at));

/** An amount in the row's currency is a number; one in another currency stays text with its currency. */
function cell(m: Money | null, currency: string): string | number {
  if (!m) return "";
  return m.currency === currency ? m.amount : formatAmount(m);
}

/** One number when the amounts share the row's currency, else each with its currency. */
function invoicesCell(amounts: Money[], currency: string): string | number {
  if (amounts.length === 0) return "";
  if (amounts.every((a) => a.currency === currency)) return Math.round(amounts.reduce((s, a) => s + a.amount * 100, 0)) / 100;
  return amounts.map(formatAmount).join(" + ");
}

const totalsText = (amounts: Money[]) => (amounts.length ? amounts.map(formatAmount).join(" · ") : "0");

export function excelSheets(report: ClientReport): Sheet[] {
  const summary: Sheet = {
    name: "סיכום",
    widths: [34, 40],
    rows: [
      ["דוח התאמות חודשי", ""],
      ["חברה", report.companyName],
      ["חודש", formatPeriod(report.period)],
      ["תאריך אישור", formatApproved(report.approvedAt)],
      ["", ""],
      ["שורות שנבדקו", report.stats.totalLines],
      ["הותאמו אוטומטית", report.stats.exactMatched],
      ["התאמות מוצעות", report.stats.fuzzyMatched],
      ["חריגים שנמצאו", report.stats.discrepancies],
      ["מאושרים", report.decisions.confirmed],
      ["לתיקון", report.decisions.to_fix],
      ["לא רלוונטיים (לא נכללו בדוח)", report.decisions.not_relevant],
      ["", ""],
      ...report.byType.map((t): (string | number)[] => [DISCREPANCY_TYPE_LABELS[t.type], t.count]),
      ["סך החשבוניות בחריגים", totalsText(report.totals.invoices)],
      ["סך ההפרשים", totalsText(report.totals.amountDiff)],
      ["שורות בדוח הלקוח בלי חיוב תואם", report.unmatchedClientLines.length],
    ],
  };

  const discrepancies: Sheet = {
    name: "חריגים",
    widths: [6, 22, 10, 18, 10, 16, 12, 14, 14, 14, 12, 8, 70],
    rows: [
      ["מס׳", "סוג", "החלטה", "נוסע", "PNR", "מספר כרטיס", "תאריך", "חשבוניות (Priority)", "נסיעה (Amadeus)", "דוח הלקוח", "הפרש", "מטבע", "הסבר"],
      ...report.rows.map((r) => {
        const currency = r.invoiceAmounts[0]?.currency ?? r.tripAmount?.currency ?? r.clientAmount?.currency ?? "";
        return [
          r.no,
          DISCREPANCY_TYPE_LABELS[r.type],
          DECISION_LABELS[r.decision],
          r.travelerName ?? "",
          r.pnr ?? "",
          r.ticketNumber ?? "",
          r.date ? formatDay(r.date) : "",
          invoicesCell(r.invoiceAmounts, currency),
          cell(r.tripAmount, currency),
          cell(r.clientAmount, currency),
          cell(r.amountDiff, currency),
          currency,
          r.explanation,
        ];
      }),
    ],
  };

  const unmatched: Sheet = {
    name: "שורות לקוח ללא חיוב",
    widths: [34, 18, 10, 12, 12, 8, 50],
    rows: [
      ["קובץ ושורה", "נוסע", "PNR", "תאריך", "סכום", "מטבע", "תיאור"],
      ...report.unmatchedClientLines.map((l) => [
        l.ref ?? "",
        l.travelerName ?? "",
        l.pnr ?? "",
        formatDay(l.date),
        l.amount.amount,
        l.amount.currency,
        l.description,
      ]),
    ],
  };

  return [summary, discrepancies, unmatched];
}

export function reportFileName(companyCode: string, period: string, ext: "xlsx" | "pdf"): string {
  return `recon-${companyCode}-${period}.${ext}`;
}

/** Builds the workbook (right to left) and starts the download. Browser only. */
export async function downloadExcel(report: ClientReport, companyCode: string): Promise<void> {
  const XLSX = await import("xlsx");
  const wb = XLSX.utils.book_new();
  for (const sheet of excelSheets(report)) {
    const ws = XLSX.utils.aoa_to_sheet(sheet.rows);
    ws["!cols"] = sheet.widths.map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(wb, ws, sheet.name);
  }
  wb.Workbook = { Views: [{ RTL: true }] };
  XLSX.writeFile(wb, reportFileName(companyCode, report.period, "xlsx"));
}
