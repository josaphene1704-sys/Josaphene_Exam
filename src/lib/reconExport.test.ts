import { describe, expect, test } from "vitest";
import type { ClientReport } from "@/convex/lib/reconReport";
import { excelSheets, formatAmount, formatDay, formatPeriod, reportFileName } from "./reconExport";

const ils = (amount: number) => ({ amount, currency: "ILS" });
const usd = (amount: number) => ({ amount, currency: "USD" });

const REPORT: ClientReport = {
  companyName: "נובה טכנולוגיות",
  period: "2026-11",
  approvedAt: Date.parse("2026-12-04T10:00:00Z"),
  stats: { totalLines: 12, exactMatched: 8, fuzzyMatched: 1, discrepancies: 3, withinTolerance: 0 },
  decisions: { confirmed: 1, to_fix: 1, not_relevant: 1 },
  byType: [
    { type: "duplicate_charge", count: 1 },
    { type: "amount_diff", count: 1 },
  ],
  totals: { invoices: [ils(1180), usd(500)], amountDiff: [ils(180)] },
  rows: [
    {
      no: 1,
      type: "duplicate_charge",
      decision: "to_fix",
      ticketNumber: null,
      pnr: "QW12ER",
      travelerName: "Laura Chen",
      date: "2026-11-09",
      invoiceAmounts: [usd(250), usd(250)],
      tripAmount: usd(250),
      clientAmount: null,
      amountDiff: null,
      explanation: "שתי חשבוניות לאותו שירות.",
    },
    {
      no: 2,
      type: "amount_diff",
      decision: "confirmed",
      ticketNumber: "220-1",
      pnr: "ABC123",
      travelerName: "דנה לוי",
      date: "2026-11-06",
      invoiceAmounts: [ils(1180)],
      tripAmount: ils(1000),
      clientAmount: { amount: 300, currency: "USD" },
      amountDiff: ils(180),
      explanation: "הפרש של 180 ILS.",
    },
  ],
  unmatchedClientLines: [
    {
      source: "expense",
      ref: "nova.xlsx · 7",
      ticketNumber: null,
      pnr: null,
      travelerName: "דנה לוי",
      date: "2026-11-20",
      amount: ils(420),
      description: "מונית",
    },
  ],
};

describe("formatting", () => {
  test("days, months and amounts", () => {
    expect(formatDay("2026-11-06")).toBe("6.11.2026");
    expect(formatPeriod("2026-11")).toBe("11/2026");
    expect(formatAmount(ils(12345.5))).toBe("12,345.50 ILS");
    expect(formatAmount(ils(-180))).toBe("-180 ILS");
    expect(reportFileName("NOVA", "2026-11", "xlsx")).toBe("recon-NOVA-2026-11.xlsx");
  });
});

describe("excelSheets", () => {
  const [summary, discrepancies, unmatched] = excelSheets(REPORT);

  test("three sheets: summary, discrepancies, client lines with no charge", () => {
    expect([summary.name, discrepancies.name, unmatched.name]).toEqual(["סיכום", "חריגים", "שורות לקוח ללא חיוב"]);
    for (const sheet of [summary, discrepancies, unmatched]) expect(sheet.widths).toHaveLength(Math.max(...sheet.rows.map((r) => r.length)));
  });

  test("the summary holds the counts and the totals per currency", () => {
    const value = (label: string) => summary.rows.find((r) => r[0] === label)?.[1];
    expect(value("חברה")).toBe("נובה טכנולוגיות");
    expect(value("חודש")).toBe("11/2026");
    expect(value("חריגים שנמצאו")).toBe(3);
    expect(value("לא רלוונטיים (לא נכללו בדוח)")).toBe(1);
    expect(value("חיוב כפול")).toBe(1);
    expect(value("סך החשבוניות בחריגים")).toBe("1,180 ILS · 500 USD");
    expect(value("סך ההפרשים")).toBe("180 ILS");
    expect(value("שורות בדוח הלקוח בלי חיוב תואם")).toBe(1);
  });

  test("one row per discrepancy: amounts in the row's currency are numbers, others stay text", () => {
    const [header, dup, diff] = discrepancies.rows;
    expect(header[0]).toBe("מס׳");
    expect(dup).toEqual([1, "חיוב כפול", "לתיקון", "Laura Chen", "QW12ER", "", "9.11.2026", 500, 250, "", "", "USD", "שתי חשבוניות לאותו שירות."]);
    expect(diff.slice(7, 12)).toEqual([1180, 1000, "300 USD", 180, "ILS"]);
  });

  test("the client lines with no charge", () => {
    expect(unmatched.rows[1]).toEqual(["nova.xlsx · 7", "דנה לוי", "", "20.11.2026", 420, "ILS", "מונית"]);
  });
});
