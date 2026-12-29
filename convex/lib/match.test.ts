// The reconciliation matcher (spec.md §3.4, §9.4; ADR-29) on the synthetic month in
// data/reconciliation/, scored against data/expected/reconciliation.json, plus edge cases.
import { describe, expect, test } from "vitest";
import expectedJson from "../../data/expected/reconciliation.json";
import expenseLinesJson from "../../data/reconciliation/expense_lines.json";
import invoicesJson from "../../data/reconciliation/invoices.json";
import tripLinesJson from "../../data/reconciliation/trip_lines.json";
import {
  compareAmounts,
  dayDiff,
  DEFAULT_THRESHOLDS,
  reconcile,
  type ExpenseLineIn,
  type InvoiceIn,
  type MatchResult,
  type TripLineIn,
} from "./match";

// In these pure tests a company is its code. Ids: trip = "trip:<ticket>", invoice = its number,
// client line = "<file>#<lineNo>" (the same reference data/expected uses).
type Coded = { companyCode: string };
const expenseId = (e: { sourceFileName: string; lineNo: number }) => `${e.sourceFileName}#${e.lineNo}`;

const TRIPS: TripLineIn[] = (tripLinesJson as (Omit<TripLineIn, "id" | "companyId"> & Coded)[]).map(
  ({ companyCode, ...t }) => ({ ...t, id: `trip:${t.ticketNumber ?? t.pnr}`, companyId: companyCode }),
);
const INVOICES: InvoiceIn[] = (invoicesJson as (Omit<InvoiceIn, "id" | "companyId"> & Coded)[]).map(
  ({ companyCode, ...i }) => ({ ...i, id: i.invoiceNumber, companyId: companyCode }),
);
const EXPENSES: ExpenseLineIn[] = (
  expenseLinesJson as (Omit<ExpenseLineIn, "id" | "companyId"> & Coded & { sourceFileName: string; lineNo: number })[]
).map(({ companyCode, ...e }) => ({ ...e, id: expenseId(e), companyId: companyCode }));

const COMPANIES = [...new Set(TRIPS.map((t) => t.companyId))];
const byCompany = (code: string) => ({
  trips: TRIPS.filter((t) => t.companyId === code),
  invoices: INVOICES.filter((i) => i.companyId === code),
  expenses: EXPENSES.filter((e) => e.companyId === code),
});
const RESULTS: Record<string, MatchResult> = Object.fromEntries(COMPANIES.map((c) => [c, reconcile(byCompany(c))]));
const all = <K extends keyof MatchResult>(key: K) =>
  COMPANIES.flatMap((c) => (RESULTS[c][key] as unknown[]).map((x) => ({ companyCode: c, ...(x as object) })));

describe("the synthetic month (data/expected/reconciliation.json)", () => {
  test("thresholds are the ones the expected answers were written with", () => {
    const t = expectedJson.thresholds;
    expect(DEFAULT_THRESHOLDS).toEqual({
      amountDiffPercent: t.amountDiffPercent,
      amountDiffMin: t.amountDiffMinIls,
      fuzzyDateDays: t.fuzzyDateDays,
      fuzzyAmountPercent: t.fuzzyAmountPercent,
    });
    expect([TRIPS.length, INVOICES.length, EXPENSES.length]).toEqual([
      expectedJson.counts.tripLines,
      expectedJson.counts.invoices,
      expectedJson.counts.expenseLines,
    ]);
  });

  test.each(expectedJson.discrepancies.map((d) => [d.id, d] as const))("%s is found with the right type", (_id, d) => {
    const found = RESULTS[d.companyCode].discrepancies.filter((x) => x.ticketNumber === d.ticketNumber);
    expect(found).toHaveLength(1); // one discrepancy per ticket
    const [x] = found;
    expect(x.type).toBe(d.type);
    expect(x.pnr).toBe(d.pnr);
    if ("invoiceNumbers" in d && d.invoiceNumbers) expect([...x.invoiceIds].sort()).toEqual([...d.invoiceNumbers].sort());
    else expect(x.invoiceIds).toEqual([]);
    if ("expenseLine" in d && d.expenseLine) expect(x.expenseLineId).toBe(expenseId(d.expenseLine));
    if ("amountDiff" in d) expect(x.amountDiff).toEqual(d.amountDiff);
  });

  test("100% recall and no extra discrepancies (spec §9.4: K10, false positives)", () => {
    const found = all("discrepancies") as unknown as { companyCode: string; ticketNumber?: string; type: string }[];
    const key = (x: { companyCode: string; ticketNumber?: string; type: string }) =>
      `${x.companyCode} ${x.ticketNumber} ${x.type}`;
    expect(found.map(key).sort()).toEqual(expectedJson.discrepancies.map(key).sort());

    const byType: Record<string, number> = {};
    for (const x of found) byType[x.type] = (byType[x.type] ?? 0) + 1;
    expect(byType).toEqual(expectedJson.counts.byType);
  });

  test("the suggested (fuzzy) matches are the expected ones, and are not discrepancies", () => {
    const found = all("suggestedMatches") as unknown as {
      companyCode: string;
      ticketNumber?: string;
      invoiceId: string;
      expenseLineId: string;
    }[];
    expect(
      found.map((s) => ({ c: s.companyCode, t: s.ticketNumber, i: s.invoiceId, e: s.expenseLineId })).sort((a, b) =>
        a.i.localeCompare(b.i),
      ),
    ).toEqual(
      expectedJson.suggestedMatches
        .map((s) => ({ c: s.companyCode, t: s.ticketNumber, i: s.invoiceNumber, e: expenseId(s.expenseLine) }))
        .sort((a, b) => a.i.localeCompare(b.i)),
    );
  });

  test("a small difference under the threshold is noted, not a discrepancy", () => {
    const found = all("withinTolerance") as unknown as { companyCode: string; ticketNumber?: string; invoiceId: string }[];
    expect(found.map((w) => [w.companyCode, w.ticketNumber, w.invoiceId])).toEqual(
      expectedJson.withinTolerance.map((w) => [w.companyCode, w.ticketNumber, w.invoiceNumber]),
    );
  });

  test("every client line is accounted for, and the stats add up", () => {
    for (const c of COMPANIES) {
      const r = RESULTS[c];
      expect(r.unmatchedExpenseLineIds).toEqual([]);
      const used = new Set([
        ...r.discrepancies.flatMap((d) => (d.expenseLineId ? [d.expenseLineId] : [])),
        ...r.suggestedMatches.map((s) => s.expenseLineId),
      ]);
      // client lines in a discrepancy or a suggestion, plus the clean exact matches = all lines
      expect(used.size + r.stats.exactMatched).toBe(byCompany(c).expenses.length);
      expect(r.stats.totalLines).toBe(r.stats.exactMatched + r.stats.fuzzyMatched + r.stats.discrepancies);
      expect(r.stats.discrepancies).toBe(r.discrepancies.length);
    }
  });
});

// ---------- edge cases ----------
const ILS = (amount: number) => ({ amount, currency: "ILS" });
const trip = (p: Partial<TripLineIn> = {}): TripLineIn => ({
  id: "trip1",
  companyId: "A",
  pnr: "ABC123",
  ticketNumber: "220-1000000001",
  travelerRef: "TRV-A01",
  serviceDate: "2026-11-10",
  amount: ILS(1000),
  ...p,
});
const invoice = (p: Partial<InvoiceIn> = {}): InvoiceIn => ({
  id: "inv1",
  companyId: "A",
  invoiceNumber: "PR-1",
  pnr: "ABC123",
  ticketNumber: "220-1000000001",
  travelerRef: "TRV-A01",
  serviceDate: "2026-11-10",
  amount: ILS(1000),
  ...p,
});
const expense = (p: Partial<ExpenseLineIn> = {}): ExpenseLineIn => ({
  id: "exp1",
  companyId: "A",
  pnr: "ABC123",
  travelerRef: "TRV-A01",
  serviceDate: "2026-11-10",
  amount: ILS(1000),
  ...p,
});

describe("thresholds", () => {
  test("amount: discrepancy only above max(5, 1% of the invoice)", () => {
    expect(compareAmounts(ILS(400), ILS(395), DEFAULT_THRESHOLDS)).toBe("within"); // 5 = the minimum
    expect(compareAmounts(ILS(400), ILS(394.99), DEFAULT_THRESHOLDS)).toBe("over");
    expect(compareAmounts(ILS(2000), ILS(1980), DEFAULT_THRESHOLDS)).toBe("within"); // exactly 1%
    expect(compareAmounts(ILS(2000), ILS(1979), DEFAULT_THRESHOLDS)).toBe("over");
    expect(compareAmounts(ILS(2000), ILS(2000), DEFAULT_THRESHOLDS)).toBe("equal");
    expect(compareAmounts(ILS(0.3), ILS(0.1 + 0.2), DEFAULT_THRESHOLDS)).toBe("equal"); // float noise
    expect(compareAmounts(ILS(100), { amount: 100, currency: "USD" }, DEFAULT_THRESHOLDS)).toBe("currency_mismatch");
  });

  test("dayDiff counts calendar days, across months", () => {
    expect(dayDiff("2026-11-30", "2026-12-02")).toBe(2);
    expect(dayDiff("2026-11-10", "2026-11-10")).toBe(0);
  });

  test("fuzzy: 2 days and 3% are in, 3 days or more than 3% are out", () => {
    const run = (e: Partial<ExpenseLineIn>) =>
      reconcile({ trips: [trip()], invoices: [invoice()], expenses: [expense({ pnr: undefined, ...e })] });
    expect(run({ serviceDate: "2026-11-12", amount: ILS(970) }).suggestedMatches).toHaveLength(1);
    const late = run({ serviceDate: "2026-11-13" });
    expect(late.suggestedMatches).toHaveLength(0);
    expect(late.discrepancies.map((d) => d.type)).toEqual(["missing_in_client_report"]);
    expect(late.unmatchedExpenseLineIds).toEqual(["exp1"]);
    expect(run({ amount: ILS(969) }).suggestedMatches).toHaveLength(0);
    expect(run({ travelerRef: "TRV-A02" }).suggestedMatches).toHaveLength(0); // another traveler
  });

  test("fuzzy: two equally good candidates are left to a person", () => {
    const r = reconcile({
      trips: [trip(), trip({ id: "trip2", pnr: "XYZ789", ticketNumber: "220-1000000002" })],
      invoices: [invoice(), invoice({ id: "inv2", pnr: "XYZ789", ticketNumber: "220-1000000002" })],
      expenses: [expense({ pnr: undefined })],
    });
    expect(r.suggestedMatches).toEqual([]);
    expect(r.unmatchedExpenseLineIds).toEqual(["exp1"]);
  });
});

describe("one discrepancy per ticket, by precedence", () => {
  test("three invoices for one ticket = one duplicate_charge listing all three", () => {
    const r = reconcile({
      trips: [trip()],
      invoices: [invoice(), invoice({ id: "inv2" }), invoice({ id: "inv3", amount: ILS(1500) })],
      expenses: [expense()],
    });
    expect(r.discrepancies).toHaveLength(1);
    expect(r.discrepancies[0]).toMatchObject({ type: "duplicate_charge", invoiceIds: ["inv1", "inv2", "inv3"] });
  });

  test("invoice vs trip is checked before the client line", () => {
    const r = reconcile({ trips: [trip()], invoices: [invoice({ amount: ILS(1180) })], expenses: [expense()] });
    expect(r.discrepancies).toEqual([
      expect.objectContaining({ type: "amount_diff", amountDiff: ILS(180), expenseLineId: "exp1" }),
    ]);
  });

  test("different currencies are never compared silently", () => {
    const r = reconcile({
      trips: [trip()],
      invoices: [invoice({ amount: { amount: 1000, currency: "USD" } })],
      expenses: [expense()],
    });
    expect(r.discrepancies).toEqual([expect.objectContaining({ type: "amount_diff", currencyMismatch: true })]);
    expect(r.discrepancies[0].amountDiff).toBeUndefined();
  });

  test("an invoice with no ticket number still finds its trip by PNR + traveler", () => {
    const r = reconcile({ trips: [trip()], invoices: [invoice({ ticketNumber: undefined })], expenses: [expense()] });
    expect(r.discrepancies).toEqual([]);
    expect(r.stats.exactMatched).toBe(1);
  });

  test("a client line for a trip that was never invoiced stays with that trip", () => {
    const r = reconcile({ trips: [trip()], invoices: [], expenses: [expense()] });
    expect(r.discrepancies).toEqual([
      expect.objectContaining({ type: "trip_without_charge", tripLineId: "trip1", expenseLineId: "exp1" }),
    ]);
    expect(r.unmatchedExpenseLineIds).toEqual([]);
  });

  test("a charge with no trip is not also reported as missing from the client report", () => {
    const r = reconcile({ trips: [], invoices: [invoice()], expenses: [] });
    expect(r.discrepancies.map((d) => d.type)).toEqual(["charge_without_trip"]);
  });
});

test("rows of two companies in one call are refused (tenant isolation)", () => {
  expect(() => reconcile({ trips: [trip()], invoices: [invoice({ companyId: "B" })], expenses: [] })).toThrow(
    /2 companies/,
  );
});
