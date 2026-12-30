// The explanation request and the code checks on Claude's explanations (lib/recon.ts).
import { describe, expect, test } from "vitest";
import {
  checkExplanations,
  explainUserContent,
  fixedExplanation,
  isPeriod,
  itemBlock,
  numbersIn,
  numbersNotInSource,
  previousPeriod,
  type ExplainItem,
} from "./recon";

const ILS = (amount: number) => ({ amount, currency: "ILS" });

const AMOUNT_DIFF: ExplainItem = {
  key: "D1",
  type: "amount_diff",
  ticketNumber: "114-2629828240",
  pnr: "MN2K54",
  travelerRef: "TRV-HE09",
  trip: { date: "2026-11-12", amount: ILS(2500), description: "כרטיס טיסה TLV-CDG-TLV, AF" },
  invoices: [{ invoiceNumber: "PR-2611-0052", date: "2026-11-12", amount: ILS(2600), description: "כרטיס טיסה" }],
  expense: {
    sourceFileName: "helix-expense-report-2026-11.xlsx",
    lineNo: 9,
    date: "2026-11-12",
    amount: ILS(2600),
    description: "טיסה לפריז",
  },
  against: "trip",
  amountDiff: ILS(100),
};

const ALL_TYPES: ExplainItem[] = [
  AMOUNT_DIFF,
  { ...AMOUNT_DIFF, key: "D2", against: "expense", amountDiff: ILS(-1250.5), expense: { ...AMOUNT_DIFF.expense!, amount: ILS(3850.5) } },
  { ...AMOUNT_DIFF, key: "D3", amountDiff: undefined, currencyMismatch: true, trip: { ...AMOUNT_DIFF.trip!, amount: { amount: 700, currency: "USD" } } },
  { key: "D4", type: "charge_without_trip", pnr: "ZZ9Q1A", invoices: AMOUNT_DIFF.invoices },
  { key: "D5", type: "trip_without_charge", ticketNumber: "HTL-951659", trip: AMOUNT_DIFF.trip, invoices: [] },
  {
    key: "D6",
    type: "duplicate_charge",
    ticketNumber: "220-2614200060",
    trip: AMOUNT_DIFF.trip,
    invoices: [AMOUNT_DIFF.invoices[0], { ...AMOUNT_DIFF.invoices[0], invoiceNumber: "PR-2611-0058" }],
  },
  { key: "D7", type: "missing_in_client_report", pnr: "ELHC67", trip: AMOUNT_DIFF.trip, invoices: AMOUNT_DIFF.invoices },
];

describe("numbersIn / numbersNotInSource", () => {
  test("amounts with thousands separators and decimals are one number", () => {
    expect(numbersIn("הפרש של 1,250.50 ILS")).toEqual([1250.5]);
  });

  test("identifiers and dates split into their parts", () => {
    expect(numbersIn("PR-2611-0007 בתאריך 2026-11-06")).toEqual([2611, 7, 2026, 11, 6]);
    expect(numbersIn("בתאריך 6.11.2026 או 06/11/2026")).toEqual([6, 11, 2026, 6, 11, 2026]);
  });

  test("a number is allowed when its value is in the source, whatever its sign or format", () => {
    const source = "difference: -1,250.5 ILS, date 2026-11-06";
    expect(numbersNotInSource("הפרש של 1250.50 ש״ח ב-6.11.2026", source)).toEqual([]);
    expect(numbersNotInSource("הפרש של 1,250 ILS", source)).toEqual([1250]);
    expect(numbersNotInSource("סה״כ 2,500 ILS", source)).toEqual([2500]);
  });
});

describe("the request", () => {
  test("each block carries its lines, the computed difference and the percent", () => {
    const block = itemBlock(AMOUNT_DIFF);
    expect(block).toContain('<discrepancy key="D1">');
    expect(block).toContain("invoice PR-2611-0052: 2026-11-12, 2,600 ILS");
    expect(block).toContain("trip line (Amadeus): 2026-11-12, 2,500 ILS");
    expect(block).toContain("client report line (helix-expense-report-2026-11.xlsx, line 9)");
    expect(block).toContain("difference (invoice minus the trip line): 100 ILS (3.8% of the invoice)");
  });

  test("descriptions are scrubbed of PII before they reach the model", () => {
    const card = { ...AMOUNT_DIFF, expense: { ...AMOUNT_DIFF.expense!, description: "שולם בכרטיס 4111 1111 1111 1111" } };
    expect(itemBlock(card)).not.toContain("4111 1111 1111 1111");
  });

  test("the user content holds every discrepancy once", () => {
    const content = explainUserContent(ALL_TYPES);
    for (const item of ALL_TYPES) expect(content.split(`key="${item.key}"`)).toHaveLength(2);
  });
});

describe("checkExplanations", () => {
  test("a Hebrew explanation whose numbers are all in its own block is kept", () => {
    const text = "החשבונית PR-2611-0052 גבוהה ב-100 ILS משורת הנסיעה (2,500 ILS). כדאי לבדוק מול הספק.";
    expect(checkExplanations({ items: [{ key: "D1", explanation: text }] }, [AMOUNT_DIFF]).get("D1")).toEqual({
      explanation: text,
      source: "ai",
    });
  });

  test("a number that is not in the block (a model's own calculation) → the fixed text", () => {
    const text = "החשבונית גבוהה ב-4% משורת הנסיעה.";
    const r = checkExplanations({ items: [{ key: "D1", explanation: text }] }, [AMOUNT_DIFF]).get("D1");
    expect(r).toEqual({ explanation: fixedExplanation(AMOUNT_DIFF), source: "fixed" });
  });

  test("a number from ANOTHER discrepancy of the same run is not allowed", () => {
    const other = { ...AMOUNT_DIFF, key: "D2", amountDiff: ILS(777) };
    const r = checkExplanations({ items: [{ key: "D1", explanation: "הפרש של 777 ILS." }] }, [AMOUNT_DIFF, other]);
    expect(r.get("D1")?.source).toBe("fixed");
  });

  test.each([
    ["missing key", []],
    ["the key twice", [{ key: "D1", explanation: "הפרש." }, { key: "D1", explanation: "הפרש." }]],
    ["empty", [{ key: "D1", explanation: "  " }]],
    ["not Hebrew", [{ key: "D1", explanation: "The invoice is higher than the trip." }]],
    ["too long", [{ key: "D1", explanation: "הפרש ".repeat(200) }]],
  ])("%s → the fixed text", (_name, items) => {
    expect(checkExplanations({ items }, [AMOUNT_DIFF]).get("D1")?.source).toBe("fixed");
  });

  test("no usable answer at all → every discrepancy gets the fixed text", () => {
    const r = checkExplanations(null, ALL_TYPES);
    expect([...r.values()].every((e) => e.source === "fixed" && e.explanation.length > 0)).toBe(true);
    expect(r.size).toBe(ALL_TYPES.length);
  });
});

describe("fixedExplanation", () => {
  test.each(ALL_TYPES.map((i) => [i.key, i.type, i] as const))(
    "%s (%s): Hebrew, and every number in it is in the block",
    (_key, _type, item) => {
      const text = fixedExplanation(item);
      expect(text).toMatch(/[\u05D0-\u05EA]/);
      expect(numbersNotInSource(text, itemBlock(item))).toEqual([]);
    },
  );

  test("amount_diff states the difference as a positive amount and names the compared side", () => {
    expect(fixedExplanation(AMOUNT_DIFF)).toContain("הפרש של 100 ILS");
    expect(fixedExplanation(AMOUNT_DIFF)).toContain("שורת הנסיעה ב-Amadeus");
    expect(fixedExplanation(ALL_TYPES[1])).toContain("הפרש של 1,250.5 ILS");
    expect(fixedExplanation(ALL_TYPES[1])).toContain("בדוח ההוצאות של הלקוח");
    expect(fixedExplanation(ALL_TYPES[2])).toContain("במטבעות שונים");
  });
});

describe("periods", () => {
  test("isPeriod", () => {
    expect(isPeriod("2026-11")).toBe(true);
    for (const bad of ["2026-13", "2026-1", "26-11", "2026-11-01", ""]) expect(isPeriod(bad)).toBe(false);
  });

  test("previousPeriod is the month that ended, in Israel time", () => {
    expect(previousPeriod(Date.parse("2026-12-03T04:30:00Z"))).toBe("2026-11");
    expect(previousPeriod(Date.parse("2027-01-03T04:30:00Z"))).toBe("2026-12");
    // 23:30 UTC on Nov 30 is already Dec 1 in Israel
    expect(previousPeriod(Date.parse("2026-11-30T23:30:00Z"))).toBe("2026-11");
  });
});
