// Client expense report normalization, the code side (spec.md §3.4 step 1, architecture.md §2.3).
// Pure functions: no database, no network.
//
// 1. prepareReport(): before the model. Every cell is scrubbed of PII (lib/pii.ts) and the
//    company's travelers become TRV codes. An unknown name in the name column becomes PERSON_n:
//    the mapping lives only in memory during the run and is never stored. The rows are cut into
//    chunks of 100, one Batch request each, with the header rows repeated as context.
// 2. checkReport(): after the model. A line is kept only if its date, amount, PNR and TRV code
//    all appear in the row it names, and its currency matches the row (or the header). Otherwise
//    the row is "not captured": the accountant sees its row number and the reason, never its content.
//    A row that looks like an expense (a date and an amount) but got no line is reported too.
import { scrubPii, pseudonymize, type TravelerName } from "./pii";
import { numbersIn } from "./recon";
import type { SheetRow } from "./reportFiles";

export const CHUNK_ROWS = 100;
export const MAX_CONTEXT_ROWS = 5;
export const MAX_DESCRIPTION_CHARS = 200;

// ---------- before the model ----------

// Column titles of an expense report, by meaning. A header row has titles of 2+ meanings.
const HEADER_WORDS = [
  /תאריך|date/i,
  /סכום|מחיר|עלות|amount|total|sum|price|cost/i,
  /pnr|הזמנה|אסמכתא|booking|reference|\bref\b/i,
  /שם|עובד|נוסע|name|employee|travell?er|passenger/i,
  /תיאור|פירוט|שירות|description|details|item|service/i,
  /מטבע|currency/i,
];
// The column of the traveler's name: unknown names there become PERSON_n
const NAME_HEADER = /עובד|נוסע|employee|travell?er|passenger|^(?:full\s*)?name$|^שם(?:\s*מלא)?$/i;
const TRV = /^TRV-[A-Z]{2}\d{2,4}$/;
// A total row's label in the name column is not a name
const TOTAL_LABEL = /סה"כ|סה״כ|סך הכל|total|sum/i;

/** The header row: the first of the top 20 rows with column titles of 2+ meanings. -1 = none. */
export function findHeader(rows: SheetRow[]): number {
  for (const [i, r] of rows.slice(0, 20).entries()) {
    const meanings = HEADER_WORDS.filter((re) => r.cells.some((c) => c.length <= 40 && re.test(c))).length;
    if (meanings >= 2) return i;
  }
  return -1;
}

export type PreparedReport = {
  context: SheetRow[]; // the title and header rows, sent with every chunk
  header: SheetRow | null;
  dataRows: SheetRow[];
  chunks: SheetRow[][];
  piiRemoved: number; // cells with a card, passport or ID number removed
  unknownNames: number; // distinct PERSON_n
};

/** Scrub, pseudonymize, find the header, cut into chunks. `travelers`: the report's own company only. */
export function prepareReport(rows: SheetRow[], travelers: TravelerName[]): PreparedReport {
  const h = findHeader(rows);
  const nameCols = new Set(h >= 0 ? rows[h].cells.flatMap((c, i) => (NAME_HEADER.test(c) ? [i] : [])) : []);
  const persons = new Map<string, string>();
  let piiRemoved = 0;

  const clean = (r: SheetRow, isData: boolean): SheetRow => ({
    row: r.row,
    cells: r.cells.map((cell, i) => {
      const scrubbed = scrubPii(cell);
      if (scrubbed.removed.length > 0) piiRemoved++;
      let out = pseudonymize(scrubbed.text, travelers).text;
      if (isData && nameCols.has(i) && out && !TRV.test(out) && !TOTAL_LABEL.test(out)) {
        const key = out.toLowerCase();
        let person = persons.get(key);
        if (!person) {
          person = `PERSON_${persons.size + 1}`;
          persons.set(key, person);
        }
        out = person;
      }
      return out;
    }),
  });

  const context = (h >= 0 ? rows.slice(Math.max(0, h + 1 - MAX_CONTEXT_ROWS), h + 1) : []).map((r) => clean(r, false));
  const dataRows = rows.slice(h + 1).map((r) => clean(r, true));
  const chunks: SheetRow[][] = [];
  for (let i = 0; i < dataRows.length; i += CHUNK_ROWS) chunks.push(dataRows.slice(i, i + CHUNK_ROWS));
  return {
    context,
    header: h >= 0 ? context[context.length - 1] : null,
    dataRows,
    chunks,
    piiRemoved,
    unknownNames: persons.size,
  };
}

// A cell is data, not markup: no tags inside the prompt's own tags
const cellForPrompt = (c: string) => c.replace(/</g, "‹").replace(/>/g, "›");
const rowLine = (r: SheetRow) => `<row n="${r.row}">${r.cells.map(cellForPrompt).join(" | ")}</row>`;

/** The user content of one request: the report's context rows, then one chunk of rows. */
export function normalizeUserContent(fileName: string, period: string, report: PreparedReport, chunk: SheetRow[]): string {
  const name = cellForPrompt(safeFileName(fileName));
  return [
    `<report file="${name}" period="${period}">`,
    "<context>",
    ...report.context.map(rowLine),
    "</context>",
    "<rows>",
    ...chunk.map(rowLine),
    "</rows>",
    "</report>",
  ].join("\n");
}

const safeFileName = (fileName: string) => scrubPii(fileName).text.replace(/"/g, "'");

// ---------- after the model ----------

export type ModelLine = {
  row: number;
  serviceDate: string;
  amount: number;
  currency: string;
  pnr: string | null;
  travelerRef: string | null;
  description: string;
};

export type RejectReason =
  | "row_not_found"
  | "duplicate_row"
  | "date_not_in_row"
  | "amount_not_in_row"
  | "currency_not_in_row"
  | "pnr_not_in_row"
  | "traveler_not_in_row"
  | "not_returned";

export type NormalizedLine = {
  lineNo: number;
  travelerRef?: string;
  pnr?: string;
  serviceDate: string;
  amount: { amount: number; currency: string };
  description: string;
};

export type CheckedReport = { lines: NormalizedLine[]; rejectedRows: { row: number; reason: RejectReason }[] };

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
  ינואר: 1, פברואר: 2, מרץ: 3, מרס: 3, אפריל: 4, מאי: 5, יוני: 6, יולי: 7, אוגוסט: 8, ספטמבר: 9, אוקטובר: 10, נובמבר: 11, דצמבר: 12,
};

function monthOf(word: string): number | undefined {
  const w = word.toLowerCase();
  return MONTHS[w] ?? MONTHS[w.slice(0, 3)];
}

function isoDate(y: number, m: number, d: number): string | null {
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

const fullYear = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));

/**
 * The dates written in a row, as yyyy-mm-dd. "06/11/2026" is day first (Israel), unless only the
 * month-first reading falls in the report's month. The model's date must be one of these.
 */
export function datesIn(text: string, period: string): Set<string> {
  return scanDates(text, period).dates;
}

/** The dates of a text, and the text without them. */
function scanDates(text: string, period: string): { dates: Set<string>; rest: string } {
  const out = new Set<string>();
  const add = (d: string | null) => d && out.add(d);
  let rest = text.replace(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g, (_m, y: string, mo: string, d: string) => {
    add(isoDate(Number(y), Number(mo), Number(d)));
    return " ";
  });
  rest = rest.replace(/(?<!\d)(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})(?!\d)/g, (_m, a: string, b: string, y: string) => {
    const dayFirst = isoDate(fullYear(y), Number(b), Number(a));
    const monthFirst = isoDate(fullYear(y), Number(a), Number(b));
    const inPeriod = (d: string | null) => d !== null && d.startsWith(period);
    add(inPeriod(monthFirst) && !inPeriod(dayFirst) ? monthFirst : dayFirst);
    return " ";
  });
  const word = "([A-Za-z\\u05D0-\\u05EA]{3,9})";
  rest = rest.replace(new RegExp(`(?<!\\d)(\\d{1,2})[\\s-]+${word}[\\s,-]+(\\d{4})(?!\\d)`, "g"), (m, d: string, w: string, y: string) => {
    const mo = monthOf(w);
    if (!mo) return m;
    add(isoDate(Number(y), mo, Number(d)));
    return " ";
  });
  rest = rest.replace(new RegExp(`${word}\\s+(\\d{1,2}),?\\s+(\\d{4})(?!\\d)`, "g"), (m, w: string, d: string, y: string) => {
    const mo = monthOf(w);
    if (!mo) return m;
    add(isoDate(Number(y), mo, Number(d)));
    return " ";
  });
  return { dates: out, rest };
}

const CURRENCY_MARKERS: [RegExp, string][] = [
  [/₪|ש"ח|ש״ח|שקל|\bNIS\b|\bILS\b/i, "ILS"],
  [/\$|\bUSD\b|דולר/i, "USD"],
  [/€|\bEUR\b|יורו|אירו/i, "EUR"],
  [/£|\bGBP\b|ליש"ט|פאונד/i, "GBP"],
];

/** The currencies a text names. */
export function currenciesIn(text: string): Set<string> {
  return new Set(CURRENCY_MARKERS.flatMap(([re, code]) => (re.test(text) ? [code] : [])));
}

const valueKey = (n: number) => Math.round(Math.abs(n) * 100);

/** Has a date and an amount: an expense row the model should have returned. */
function looksLikeExpense(r: SheetRow, period: string): boolean {
  const { dates, rest } = scanDates(r.cells.join(" | "), period);
  return dates.size > 0 && numbersIn(rest).some((n) => n > 0);
}

function checkLine(line: ModelLine, r: SheetRow, report: PreparedReport, period: string): RejectReason | Omit<NormalizedLine, "lineNo"> {
  const text = r.cells.join(" | ");
  const { dates, rest } = scanDates(text, period);
  if (!dates.has(line.serviceDate)) return "date_not_in_row";
  // The amount among the row's numbers other than its dates (so a day or a year is never an amount)
  if (!Number.isFinite(line.amount) || !numbersIn(rest).some((n) => valueKey(n) === valueKey(line.amount))) {
    return "amount_not_in_row";
  }
  const rowCurrencies = currenciesIn(text);
  const headerCurrencies = currenciesIn(report.context.map((c) => c.cells.join(" ")).join(" "));
  const allowed = rowCurrencies.size > 0 ? rowCurrencies : headerCurrencies.size > 0 ? headerCurrencies : new Set(["ILS"]);
  const currency = line.currency.trim().toUpperCase();
  if (!allowed.has(currency)) return "currency_not_in_row";

  const pnr = line.pnr?.trim().toUpperCase() || null;
  if (pnr && (!/^[A-Z0-9]{5,8}$/.test(pnr) || !new RegExp(`(?<![A-Z0-9])${pnr}(?![A-Z0-9])`, "i").test(text))) {
    return "pnr_not_in_row";
  }
  let travelerRef = line.travelerRef?.trim() || null;
  if (travelerRef && /^PERSON_\d+$/.test(travelerRef)) travelerRef = null; // not a traveler of the company
  if (travelerRef && (!TRV.test(travelerRef) || !r.cells.some((c) => c.includes(travelerRef!)))) {
    return "traveler_not_in_row";
  }
  return {
    ...(travelerRef ? { travelerRef } : {}),
    ...(pnr ? { pnr } : {}),
    serviceDate: line.serviceDate,
    amount: { amount: line.amount, currency },
    description: line.description.replace(/\s+/g, " ").trim().slice(0, MAX_DESCRIPTION_CHARS),
  };
}

/**
 * The model's lines for one report (every chunk answered) → the kept lines and the rejected rows.
 * lineNo: the line's place among the rows the model returned, in file order (1, 2, 3...).
 */
export function checkReport(report: PreparedReport, outputs: { lines: ModelLine[] }[], period: string): CheckedReport {
  const rejectedRows: CheckedReport["rejectedRows"] = [];
  const answered = new Map<number, ModelLine>();
  for (const [k, output] of outputs.entries()) {
    const own = new Set((report.chunks[k] ?? []).map((r) => r.row));
    for (const line of output.lines) {
      if (!own.has(line.row)) rejectedRows.push({ row: line.row, reason: "row_not_found" });
      else if (answered.has(line.row)) rejectedRows.push({ row: line.row, reason: "duplicate_row" });
      else answered.set(line.row, line);
    }
  }
  const lines: NormalizedLine[] = [];
  let lineNo = 0;
  for (const r of report.dataRows) {
    const line = answered.get(r.row);
    if (!line) {
      if (looksLikeExpense(r, period)) rejectedRows.push({ row: r.row, reason: "not_returned" });
      continue;
    }
    lineNo++;
    const checked = checkLine(line, r, report, period);
    if (typeof checked === "string") rejectedRows.push({ row: r.row, reason: checked });
    else lines.push({ lineNo, ...checked });
  }
  rejectedRows.sort((a, b) => a.row - b.row);
  return { lines, rejectedRows };
}
