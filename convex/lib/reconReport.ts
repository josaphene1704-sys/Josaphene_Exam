// The accountant's review and the report to the client (spec.md §3.4 step 6, §9.4, issue #50).
// Pure code: no DB, no model. reconciliation.ts loads the lines; this file shapes them.
// - ReviewItem: one discrepancy with its source lines (Amadeus, Priority, the client's report),
//   names put back for the accountant's eyes.
// - clientReport: what goes to the client after approval. Every total is computed here from the
//   stored lines, per currency (never mixed), so the report matches the source files.
//   Discrepancies marked not_relevant are left out of the rows and only counted.
import type { DiscrepancyType } from "./match";
import type { Money } from "./money";

export type Decision = "pending" | "confirmed" | "to_fix" | "not_relevant";

/** One line of a source, as the accountant and the client read it. */
export type SourceLine = {
  source: "trip" | "invoice" | "expense";
  /** Invoice number, or the client file and its row ("report.xlsx · 4"); null for a trip line. */
  ref: string | null;
  ticketNumber: string | null;
  pnr: string | null;
  travelerName: string | null;
  date: string;
  amount: Money;
  description: string;
};

export type ReviewItem<Id extends string = string> = {
  _id: Id;
  type: DiscrepancyType;
  decision: Decision;
  explanation: string;
  explanationSource: "ai" | "fixed" | null;
  against: "trip" | "expense" | null;
  amountDiff: Money | null;
  currencyMismatch: boolean;
  trip: SourceLine | null;
  invoices: SourceLine[];
  expense: SourceLine | null;
};

export type RunStats = {
  totalLines: number;
  exactMatched: number;
  fuzzyMatched: number;
  discrepancies: number;
  withinTolerance: number;
};

export type ClientReportRow = {
  no: number;
  type: DiscrepancyType;
  decision: "confirmed" | "to_fix";
  ticketNumber: string | null;
  pnr: string | null;
  travelerName: string | null;
  date: string | null;
  invoiceAmounts: Money[];
  tripAmount: Money | null;
  clientAmount: Money | null;
  amountDiff: Money | null;
  explanation: string;
};

export type ClientReport = {
  companyName: string;
  period: string;
  approvedAt: number;
  stats: RunStats;
  decisions: { confirmed: number; to_fix: number; not_relevant: number };
  byType: { type: DiscrepancyType; count: number }[];
  /** Per currency, over the rows of the report. */
  totals: { invoices: Money[]; amountDiff: Money[] };
  rows: ClientReportRow[];
  /** Lines of the client's report with no matching charge. */
  unmatchedClientLines: SourceLine[];
};

export const TYPE_ORDER: DiscrepancyType[] = [
  "charge_without_trip",
  "trip_without_charge",
  "duplicate_charge",
  "amount_diff",
  "missing_in_client_report",
];

/** Sum per currency, in cents so 0.1 + 0.2 stays exact, sorted by currency. */
export function totalsByCurrency(amounts: readonly Money[]): Money[] {
  const cents = new Map<string, number>();
  for (const m of amounts) cents.set(m.currency, (cents.get(m.currency) ?? 0) + Math.round(m.amount * 100));
  return [...cents.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, c]) => ({ amount: c / 100, currency }));
}

const first = <T>(...values: (T | null | undefined)[]): T | null => values.find((v) => v != null) ?? null;

export function clientReport(input: {
  companyName: string;
  period: string;
  approvedAt: number;
  stats: RunStats;
  items: ReviewItem[];
  unmatchedClientLines: SourceLine[];
}): ClientReport {
  const included = input.items
    .filter((i): i is ReviewItem & { decision: "confirmed" | "to_fix" } => i.decision === "confirmed" || i.decision === "to_fix")
    .sort((a, b) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type));
  const count = (d: Decision) => input.items.filter((i) => i.decision === d).length;

  const rows = included.map((i, n): ClientReportRow => {
    const lines = [i.trip, ...i.invoices, i.expense];
    return {
      no: n + 1,
      type: i.type,
      decision: i.decision,
      ticketNumber: first(...lines.map((l) => l?.ticketNumber)),
      pnr: first(...lines.map((l) => l?.pnr)),
      travelerName: first(...lines.map((l) => l?.travelerName)),
      date: first(i.trip?.date, i.invoices[0]?.date, i.expense?.date),
      invoiceAmounts: i.invoices.map((l) => l.amount),
      tripAmount: i.trip?.amount ?? null,
      clientAmount: i.expense?.amount ?? null,
      amountDiff: i.currencyMismatch ? null : i.amountDiff,
      explanation: i.explanation,
    };
  });

  return {
    companyName: input.companyName,
    period: input.period,
    approvedAt: input.approvedAt,
    stats: input.stats,
    decisions: { confirmed: count("confirmed"), to_fix: count("to_fix"), not_relevant: count("not_relevant") },
    byType: TYPE_ORDER.map((type) => ({ type, count: rows.filter((r) => r.type === type).length })).filter((t) => t.count > 0),
    totals: {
      invoices: totalsByCurrency(rows.flatMap((r) => r.invoiceAmounts)),
      amountDiff: totalsByCurrency(rows.flatMap((r) => (r.amountDiff ? [r.amountDiff] : []))),
    },
    rows,
    unmatchedClientLines: input.unmatchedClientLines,
  };
}
