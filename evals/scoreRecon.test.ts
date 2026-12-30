// Scoring of the component-3 evals (evals/scoreRecon.ts). Made-up run results: no model, no cost.
import { describe, expect, test } from "vitest";
import {
  formatReconReport,
  reconGates,
  scoreRecon,
  summarizeRecon,
  type ExpectedLine,
  type ExpectedRecon,
  type ReconRunOutcome,
} from "./scoreRecon.ts";

const EXPECTED: ExpectedRecon[] = [
  { id: "D01", companyCode: "NOVA", type: "missing_in_client_report", ticketNumber: "220-1", pnr: "AAA111", invoiceNumbers: ["PR-1"] },
  { id: "D02", companyCode: "NOVA", type: "duplicate_charge", ticketNumber: "114-2", pnr: "BBB222", invoiceNumbers: ["PR-3", "PR-2"] },
  { id: "D06", companyCode: "GALIL", type: "trip_without_charge", ticketNumber: "220-9", pnr: "CCC333" },
];

const found = (type: string, ticketNumber: string, invoiceNumbers: string[], source: "ai" | "fixed" = "ai") => ({
  type,
  ticketNumber,
  pnr: null,
  invoiceNumbers,
  explanation: "הסבר קצר",
  explanationSource: source,
});

const NOVA_OK: ReconRunOutcome = {
  companyCode: "NOVA",
  status: "pending_review",
  durationMs: 40_000,
  costUsd: 0.1,
  batchCostUsd: 0.05,
  discrepancies: [found("missing_in_client_report", "220-1", ["PR-1"]), found("duplicate_charge", "114-2", ["PR-2", "PR-3"], "fixed")],
};

describe("scoreRecon", () => {
  test("all found, nothing extra, every explanation Hebrew", () => {
    const s = scoreRecon(EXPECTED, NOVA_OK);
    expect(s).toMatchObject({ found: 2, expected: 2, matched: 2, missing: [], extra: [], explained: 2, aiKept: 1, problems: [] });
  });

  test("a wrong type, a missing invoice or another ticket is a miss and an extra", () => {
    const run = { ...NOVA_OK, discrepancies: [found("amount_diff", "220-1", ["PR-1"]), found("duplicate_charge", "114-2", ["PR-2"])] };
    const s = scoreRecon(EXPECTED, run);
    expect(s.missing).toEqual(["D01", "D02"]);
    expect(s.extra).toEqual(["amount_diff 220-1", "duplicate_charge 114-2"]);
  });

  test("an English or empty explanation is not counted as explained", () => {
    const run = {
      ...NOVA_OK,
      discrepancies: [{ ...NOVA_OK.discrepancies[0], explanation: "Invoice without trip" }, { ...NOVA_OK.discrepancies[1], explanation: "" }],
    };
    expect(scoreRecon(EXPECTED, run).explained).toBe(0);
  });

  test("an error, or a run not in pending_review, is a problem", () => {
    expect(scoreRecon(EXPECTED, { companyCode: "GALIL", error: "boom" })).toMatchObject({ missing: ["D06"], error: "boom" });
    expect(scoreRecon(EXPECTED, { ...NOVA_OK, status: "explaining" }).problems).toContain("status explaining, not pending_review");
  });
});

describe("gates", () => {
  test("all pass on a clean run; recall and kept explanations gate", () => {
    const galil: ReconRunOutcome = {
      companyCode: "GALIL",
      status: "pending_review",
      durationMs: 30_000,
      costUsd: 0.1,
      batchCostUsd: 0.05,
      discrepancies: [found("trip_without_charge", "220-9", [])],
    };
    const summary = summarizeRecon([scoreRecon(EXPECTED, NOVA_OK), scoreRecon(EXPECTED, galil)]);
    expect(summary.recall).toEqual({ ok: 3, of: 3 });
    expect(summary.totalBatchCostUsd).toBeCloseTo(0.1);
    const gates = reconGates(summary);
    // 2 of 3 kept = 67%: under the 80% bar
    expect(gates.filter((g) => !g.pass).map((g) => g.name)).toEqual(["Claude's explanations kept"]);
    expect(formatReconReport([scoreRecon(EXPECTED, NOVA_OK)], summary)).toContain("Batches API price: $0.1000");
  });

  test("more than 10% extra fails the false-positive gate", () => {
    const run = { ...NOVA_OK, discrepancies: [...NOVA_OK.discrepancies, found("amount_diff", "999-1", ["PR-9"])] };
    const gates = reconGates(summarizeRecon([scoreRecon(EXPECTED, run)]));
    expect(gates.find((g) => g.name === "False positives")?.pass).toBe(false);
  });
});

describe("normalized client lines", () => {
  const LINES: ExpectedLine[] = [
    { companyCode: "NOVA", lineNo: 1, travelerRef: "TRV-NO10", pnr: "AAA111", serviceDate: "2026-11-06", amount: { amount: 100, currency: "ILS" }, description: "טיסה" },
    { companyCode: "NOVA", lineNo: 2, travelerRef: "TRV-NO11", serviceDate: "2026-11-07", amount: { amount: 200, currency: "ILS" }, description: "מלון" },
  ];
  const asNormalized = (l: ExpectedLine) => ({
    lineNo: l.lineNo,
    travelerRef: l.travelerRef ?? null,
    pnr: l.pnr ?? null,
    serviceDate: l.serviceDate,
    amount: l.amount,
    description: l.description,
  });
  const report = (lines: ReturnType<typeof asNormalized>[], extra: object = {}) => ({
    fileName: "nova.xlsx",
    status: "normalized",
    error: null,
    rejectedRows: [],
    lines,
    ...extra,
  });

  test("every line back with the same key fields → 100%, a reworded description is only reported", () => {
    const run = { ...NOVA_OK, reports: [report([asNormalized(LINES[0]), { ...asNormalized(LINES[1]), description: "Hotel" }])] };
    const s = scoreRecon(EXPECTED, run, LINES);
    expect(s).toMatchObject({ linesExpected: 2, linesExact: 2, descriptionsSame: 1, problems: [] });
    const summary = summarizeRecon([s]);
    expect(summary.normalizedLines).toEqual({ ok: 2, of: 2 });
    expect(reconGates(summary).find((g) => g.name.startsWith("Client report"))?.pass).toBe(true);
    expect(formatReconReport([s], summary)).toContain("descriptions copied as written: 50% (1/2)");
  });

  test("a wrong amount, a missing line, a rejected row or no report at all fail the gate", () => {
    const wrong = { ...NOVA_OK, reports: [report([{ ...asNormalized(LINES[0]), amount: { amount: 101, currency: "ILS" } }], { rejectedRows: [{ row: 3, reason: "amount_not_in_row" }] })] };
    const s = scoreRecon(EXPECTED, wrong, LINES);
    expect(s.linesExact).toBe(0);
    expect(s.problems).toEqual(
      expect.arrayContaining(["client line 1: differs", "client line 2: missing", "report nova.xlsx: row 3 not captured (amount_not_in_row)"]),
    );
    expect(reconGates(summarizeRecon([s])).find((g) => g.name.startsWith("Client report"))?.pass).toBe(false);
    expect(scoreRecon(EXPECTED, NOVA_OK, LINES).problems).toContain("no client report was normalized");
  });
});
