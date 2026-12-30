// Reconciliation run helpers (spec.md §3.4 step 5, architecture.md §2.3). Pure code: no DB, no model.
// - The request text for the explanations: one <discrepancy> block per discrepancy, with the
//   lines and the amounts the matcher computed (lib/match.ts). Descriptions are scrubbed of PII.
// - The check on Claude's explanations: an explanation is kept only if it is Hebrew, short,
//   and every number in it appears in THAT discrepancy's own block. Anything else → the fixed
//   Hebrew text written here, from the same computed lines.
import type { DiscrepancyType } from "./match";
import { formatMoney, type Money } from "./money";
import { scrubPii } from "./pii";
import { localDay } from "./dates";

export type ExplainLine = { date: string; amount: Money; description: string };

/** One discrepancy, as the request shows it. `key` is local to the request ("D1", "D2", ...). */
export type ExplainItem = {
  key: string;
  type: DiscrepancyType;
  ticketNumber?: string;
  pnr?: string;
  travelerRef?: string;
  trip?: ExplainLine;
  invoices: (ExplainLine & { invoiceNumber: string })[];
  expense?: ExplainLine & { sourceFileName: string; lineNo: number };
  against?: "trip" | "expense"; // amount_diff: the side the invoice was compared with
  amountDiff?: Money; // invoice minus the other side
  currencyMismatch?: boolean;
};

export type CheckedExplanation = { explanation: string; source: "ai" | "fixed" };

/** Longest explanation kept (1-2 sentences are asked for). */
export const MAX_EXPLANATION_CHARS = 600;
const MAX_DESCRIPTION_CHARS = 200;

/** The amount-diff threshold the matcher used (lib/match.ts DEFAULT_THRESHOLDS), as the request states it. */
const THRESHOLD_LINE = "threshold: more than 1% of the invoice amount, and at least 5 in the line's currency";

const clean = (s: string) => scrubPii(s).text.replace(/\s+/g, " ").trim().slice(0, MAX_DESCRIPTION_CHARS);
const line = (l: ExplainLine) => `${l.date}, ${formatMoney(l.amount)}, "${clean(l.description)}"`;

/** |diff| / |invoice| in percent, one decimal. */
function diffPercent(diff: Money, invoice: Money): string {
  if (invoice.amount === 0) return "";
  return String(Math.round((Math.abs(diff.amount) / Math.abs(invoice.amount)) * 1000) / 10);
}

/** The block of one discrepancy in the request. Its numbers are the only ones its explanation may use. */
export function itemBlock(item: ExplainItem): string {
  const rows = [`type: ${item.type}`];
  if (item.ticketNumber) rows.push(`ticket number: ${item.ticketNumber}`);
  if (item.pnr) rows.push(`PNR: ${item.pnr}`);
  if (item.travelerRef) rows.push(`traveler: ${item.travelerRef}`);
  rows.push(item.trip ? `trip line (Amadeus): ${line(item.trip)}` : "trip line (Amadeus): none");
  rows.push(`invoices (Priority): ${item.invoices.length}`);
  for (const inv of item.invoices) rows.push(`invoice ${inv.invoiceNumber}: ${line(inv)}`);
  rows.push(
    item.expense
      ? `client report line (${item.expense.sourceFileName}, line ${item.expense.lineNo}): ${line(item.expense)}`
      : "client report line: none",
  );
  if (item.type === "amount_diff") {
    const side = item.against === "trip" ? "the trip line" : "the client report line";
    rows.push(`compared: the invoice with ${side}`);
    if (item.currencyMismatch) {
      rows.push("difference: not computed, the two amounts are in different currencies");
    } else if (item.amountDiff && item.invoices[0]) {
      const pct = diffPercent(item.amountDiff, item.invoices[0].amount);
      rows.push(
        `difference (invoice minus ${side}): ${formatMoney(item.amountDiff)}${pct ? ` (${pct}% of the invoice)` : ""}`,
      );
      rows.push(THRESHOLD_LINE);
    }
  }
  return `<discrepancy key="${item.key}">\n${rows.join("\n")}\n</discrepancy>`;
}

/** The user content of the request: every discrepancy of one run. */
export function explainUserContent(items: ExplainItem[]): string {
  return [`Discrepancies: ${items.length}.`, ...items.map(itemBlock)].join("\n\n");
}

// ---------- the number check ----------

/**
 * Every number in a text, as a value: "1,250.50" → 1250.5, "PR-2611-0007" → 2611 and 7,
 * a date "6.11.2026" or "6/11/2026" → 6, 11 and 2026. A sign is ignored.
 */
export function numbersIn(text: string): number[] {
  const out: number[] = [];
  const rest = text.replace(/\d{1,2}[./]\d{1,2}[./]\d{2,4}/g, (date) => {
    for (const part of date.split(/[./]/)) out.push(Number(part));
    return " ";
  });
  for (const [m] of rest.matchAll(/\d+(?:,\d{3})*(?:\.\d+)?/g)) out.push(Number(m.replace(/,/g, "")));
  return out;
}

const valueKey = (n: number) => Math.round(Math.abs(n) * 100);

/** The numbers of `text` that are not in `source` (by value, ignoring sign and thousands separators). */
export function numbersNotInSource(text: string, source: string): number[] {
  const allowed = new Set(numbersIn(source).map(valueKey));
  return [...new Set(numbersIn(text).filter((n) => !allowed.has(valueKey(n))))];
}

const HEBREW = /[\u05D0-\u05EA]/;

/**
 * Claude's explanation of each item if it passes the checks, else the fixed text.
 * `output` null = no usable answer at all (API error, refusal, schema mismatch): all fixed.
 */
export function checkExplanations(
  output: { items: { key: string; explanation: string }[] } | null,
  items: ExplainItem[],
): Map<string, CheckedExplanation> {
  const result = new Map<string, CheckedExplanation>();
  for (const item of items) {
    const answers = output?.items.filter((a) => a.key === item.key) ?? [];
    const text = answers.length === 1 ? answers[0].explanation.trim() : "";
    const ok =
      text.length > 0 &&
      text.length <= MAX_EXPLANATION_CHARS &&
      HEBREW.test(text) &&
      numbersNotInSource(text, itemBlock(item)).length === 0;
    result.set(item.key, ok ? { explanation: text, source: "ai" } : { explanation: fixedExplanation(item), source: "fixed" });
  }
  return result;
}

// ---------- the fixed explanations (Hebrew, numbers only from the computed lines) ----------

function reference(item: ExplainItem): string {
  if (item.ticketNumber) return `כרטיס ${item.ticketNumber}`;
  if (item.pnr) return `PNR ${item.pnr}`;
  return "";
}

const withRef = (item: ExplainItem) => (reference(item) ? ` (${reference(item)})` : "");
const invoiceList = (item: ExplainItem) =>
  item.invoices.map((i) => `${i.invoiceNumber} (${formatMoney(i.amount)})`).join(", ");

/** The explanation written in code, used when Claude's is missing or fails a check. */
export function fixedExplanation(item: ExplainItem): string {
  const inv = item.invoices[0];
  switch (item.type) {
    case "charge_without_trip":
      return `חשבונית ${invoiceList(item)} ב-Priority, בלי שורת נסיעה תואמת ב-Amadeus${withRef(item)}. כדאי לבדוק אם החיוב שייך לנסיעה אחרת או שיש לבטל אותו.`;
    case "trip_without_charge":
      return `נסיעה ב-Amadeus${withRef(item)}${item.trip ? ` מתאריך ${item.trip.date} על סך ${formatMoney(item.trip.amount)}` : ""}, בלי חשבונית ב-Priority. כדאי לבדוק אם חסרה חשבונית ללקוח.`;
    case "duplicate_charge":
      return `${item.invoices.length} חשבוניות לאותו שירות${withRef(item)}: ${invoiceList(item)}. כדאי לבדוק אם אחת מהן כפולה ויש לבטל אותה.`;
    case "amount_diff": {
      const vsTrip = item.against === "trip";
      const other = vsTrip ? item.trip : item.expense;
      const otherName = vsTrip ? "שורת הנסיעה ב-Amadeus" : "השורה בדוח ההוצאות של הלקוח";
      const check = vsTrip ? "כדאי לבדוק את הסכום מול הספק." : "כדאי לבדוק את הסכום מול הלקוח.";
      const invPart = inv ? `החשבונית ${inv.invoiceNumber} (${formatMoney(inv.amount)})` : "החשבונית";
      const otherPart = other ? `${otherName} (${formatMoney(other.amount)})` : otherName;
      if (item.currencyMismatch || !item.amountDiff) {
        return `${invPart} ו${otherPart} במטבעות שונים, ולכן לא הושוו${withRef(item)}. יש לבדוק ידנית.`;
      }
      const diff = formatMoney({ ...item.amountDiff, amount: Math.abs(item.amountDiff.amount) });
      return `הפרש של ${diff} בין ${invPart} לבין ${otherPart}${withRef(item)}. ${check}`;
    }
    case "missing_in_client_report":
      return `חיוב תקין${inv ? ` (חשבונית ${inv.invoiceNumber}, ${formatMoney(inv.amount)})` : ""}${withRef(item)} לא מופיע בדוח ההוצאות של הלקוח. כדאי לבקש מהלקוח להוסיף את השורה.`;
  }
}

// ---------- periods ----------

/** "yyyy-mm", a real month. */
export function isPeriod(period: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(period);
}

/** The month before `at`, in Israel time: the cron on the 3rd reconciles the month that ended. */
export function previousPeriod(at: number): string {
  const [year, month] = localDay(at).date.split("-").map(Number);
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, "0")}`;
}
