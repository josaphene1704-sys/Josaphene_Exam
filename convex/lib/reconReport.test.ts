import { describe, expect, test } from "vitest";
import { clientReport, totalsByCurrency, type ReviewItem, type SourceLine } from "./reconReport";

const ils = (amount: number) => ({ amount, currency: "ILS" });
const usd = (amount: number) => ({ amount, currency: "USD" });

const line = (source: SourceLine["source"], amount: SourceLine["amount"], extra: Partial<SourceLine> = {}): SourceLine => ({
  source,
  ref: source === "invoice" ? "PR-1" : source === "expense" ? "report.xlsx · 3" : null,
  ticketNumber: null,
  pnr: "ABC123",
  travelerName: "דנה לוי",
  date: "2026-11-06",
  amount,
  description: "טיסה",
  ...extra,
});

const item = (over: Partial<ReviewItem>): ReviewItem => ({
  _id: "d1",
  type: "amount_diff",
  decision: "confirmed",
  explanation: "הפרש",
  explanationSource: "ai",
  against: null,
  amountDiff: null,
  currencyMismatch: false,
  trip: null,
  invoices: [],
  expense: null,
  ...over,
});

const STATS = { totalLines: 10, exactMatched: 6, fuzzyMatched: 1, discrepancies: 3, withinTolerance: 0 };
const build = (items: ReviewItem[], unmatchedClientLines: SourceLine[] = []) =>
  clientReport({ companyName: "נובה", period: "2026-11", approvedAt: 1, stats: STATS, items, unmatchedClientLines });

describe("totalsByCurrency", () => {
  test("sums in cents, one total per currency, sorted by currency", () => {
    expect(totalsByCurrency([ils(0.1), usd(10), ils(0.2), usd(-2.5)])).toEqual([ils(0.3), usd(7.5)]);
  });
  test("nothing → no total", () => {
    expect(totalsByCurrency([])).toEqual([]);
  });
});

describe("clientReport", () => {
  test("only confirmed and to_fix rows; not_relevant is only counted", () => {
    const report = build([
      item({ _id: "a", decision: "confirmed" }),
      item({ _id: "b", decision: "not_relevant" }),
      item({ _id: "c", decision: "to_fix" }),
    ]);
    expect(report.rows).toHaveLength(2);
    expect(report.rows.map((r) => r.decision)).toEqual(["confirmed", "to_fix"]);
    expect(report.decisions).toEqual({ confirmed: 1, to_fix: 1, not_relevant: 1 });
  });

  test("rows in the fixed type order, numbered from 1, with the count per type", () => {
    const report = build([
      item({ type: "missing_in_client_report" }),
      item({ type: "charge_without_trip" }),
      item({ type: "amount_diff" }),
      item({ type: "charge_without_trip" }),
    ]);
    expect(report.rows.map((r) => [r.no, r.type])).toEqual([
      [1, "charge_without_trip"],
      [2, "charge_without_trip"],
      [3, "amount_diff"],
      [4, "missing_in_client_report"],
    ]);
    expect(report.byType).toEqual([
      { type: "charge_without_trip", count: 2 },
      { type: "amount_diff", count: 1 },
      { type: "missing_in_client_report", count: 1 },
    ]);
  });

  test("the amounts of a row are its stored lines; totals are summed per currency", () => {
    const report = build([
      item({
        type: "amount_diff",
        trip: line("trip", ils(1000), { ticketNumber: "220-1" }),
        invoices: [line("invoice", ils(1180))],
        expense: line("expense", ils(1000)),
        amountDiff: ils(180),
      }),
      item({ type: "duplicate_charge", invoices: [line("invoice", usd(250)), line("invoice", usd(250))] }),
    ]);
    // duplicate_charge comes before amount_diff (TYPE_ORDER)
    const [dup, diff] = report.rows;
    expect(diff).toMatchObject({
      ticketNumber: "220-1",
      pnr: "ABC123",
      travelerName: "דנה לוי",
      date: "2026-11-06",
      invoiceAmounts: [ils(1180)],
      tripAmount: ils(1000),
      clientAmount: ils(1000),
      amountDiff: ils(180),
    });
    expect(dup.invoiceAmounts).toEqual([usd(250), usd(250)]);
    expect(report.totals).toEqual({ invoices: [ils(1180), usd(500)], amountDiff: [ils(180)] });
  });

  test("a difference between currencies is not shown as a number", () => {
    const report = build([item({ currencyMismatch: true, amountDiff: ils(5), invoices: [line("invoice", usd(100))] })]);
    expect(report.rows[0].amountDiff).toBeNull();
    expect(report.totals.amountDiff).toEqual([]);
  });

  test("the client lines with no charge go with the report", () => {
    const unmatched = [line("expense", ils(420))];
    expect(build([], unmatched).unmatchedClientLines).toEqual(unmatched);
  });
});
