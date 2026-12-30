// The raw client reports can be normalized back to exactly expense_lines.json: read in code, every
// value the model must return is in its own row and passes the code checks, and nothing private
// is in what the model would receive. No model here: a perfect answer is built from the data.
import { describe, expect, test } from "vitest";
import expenseLines from "../../data/reconciliation/expense_lines.json";
import travelersJson from "../../data/travelers.json";
import { buildRawReports, type ExpenseLineJson } from "../../evals/rawReports";
import { checkReport, normalizeUserContent, prepareReport, type ModelLine } from "./normalize";
import helixPdf from "../../data/reconciliation/raw/helix-expense-report-2026-11.pdf?inline";
import { readReport } from "./spreadsheet";

const lines = expenseLines as ExpenseLineJson[];
// The committed HELIX report is the PDF Excel made from its sheet (evals/reportToPdf.ps1)
const bytesOfDataUrl = (dataUrl: string) => Uint8Array.from(atob(dataUrl.split(",")[1]), (c) => c.charCodeAt(0));
const files = [
  ...buildRawReports(lines, travelersJson),
  { companyCode: "HELIX", fileName: "helix-expense-report-2026-11.pdf", bytes: bytesOfDataUrl(helixPdf) },
];
const PERIOD = "2026-11";

describe.each(files.map((f) => [f.fileName, f] as const))("%s", async (_name, file) => {
  const travelers = travelersJson.filter((t) => t.companyCode === file.companyCode);
  const expected = lines.filter((l) => l.companyCode === file.companyCode).sort((a, b) => a.lineNo - b.lineNo);
  const rows = await readReport(file.bytes, file.fileName);
  const prepared = prepareReport(rows, travelers);
  const content = prepared.chunks.map((c) => normalizeUserContent(file.fileName, PERIOD, prepared, c)).join("\n");

  test("no full name and no card number in what the model receives", () => {
    for (const t of travelers) expect(content).not.toContain(t.displayName);
    expect(content).not.toMatch(/4580 ?1234/);
    expect(prepared.unknownNames).toBe(0);
  });

  test("a perfect answer passes every check and gives back exactly the expense lines", () => {
    const answer: ModelLine[] = expected.map((l, i) => ({
      row: prepared.dataRows[i].row,
      serviceDate: l.serviceDate,
      amount: l.amount.amount,
      currency: l.amount.currency,
      pnr: l.pnr ?? null,
      travelerRef: l.travelerRef ?? null,
      description: l.description,
    }));
    const result = checkReport(prepared, [{ lines: answer }], PERIOD);
    expect(result.rejectedRows).toEqual([]);
    expect(result.lines).toEqual(
      expected.map((l) => ({
        lineNo: l.lineNo,
        ...(l.travelerRef ? { travelerRef: l.travelerRef } : {}),
        ...(l.pnr ? { pnr: l.pnr } : {}),
        serviceDate: l.serviceDate,
        amount: l.amount,
        description: l.description,
      })),
    );
  });
});

test("five companies in five layouts: Excel, CSV and PDF", () => {
  expect(files.map((f) => f.fileName)).toEqual([
    "nova-expense-report-2026-11.xlsx",
    "galil-expense-report-2026-11.csv",
    "oran-expense-report-2026-11.xlsx",
    "blue-expense-report-2026-11.csv",
    "helix-expense-report-2026-11.xlsx", // built here, committed as the PDF below
    "helix-expense-report-2026-11.pdf",
  ]);
});
