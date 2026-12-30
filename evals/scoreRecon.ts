// Scoring of the component-3 evals against data/expected/reconciliation.json (spec.md §9.4,
// architecture.md §4.5). Pure: no database, no network, no model.
// evals/recon.ts feeds it what convex/reconEvals.ts returned for each company.
//
// - normalization: the raw client report (data/reconciliation/raw/) gives back every line of
//   data/reconciliation/expense_lines.json, the same on traveler, PNR, date and amount (100%);
//   descriptions are reported, not gated (the model may reword them)
// - recall: every intentional discrepancy is found, with the same type, ticket and invoices
// - false positives: discrepancies the run found that are not in the expected list (≤ 10%)
// - explanation: every discrepancy has a Hebrew explanation (Claude's, or the code's fixed one)
// - kept: the share of Claude's explanations that passed the code's number check
// - duration: a full run of one company, without the batch wait (≤ 15 minutes)

export type ExpectedRecon = {
  id: string;
  companyCode: string;
  type: string;
  ticketNumber?: string;
  pnr?: string;
  invoiceNumbers?: string[];
};

/** A line of data/reconciliation/expense_lines.json. */
export type ExpectedLine = {
  companyCode: string;
  lineNo: number;
  travelerRef?: string;
  pnr?: string;
  serviceDate: string;
  amount: { amount: number; currency: string };
  description: string;
};

type NormalizedReport = {
  fileName: string;
  status: string;
  error: string | null;
  rejectedRows: { row: number; reason: string }[];
  lines: {
    lineNo: number;
    travelerRef: string | null;
    pnr: string | null;
    serviceDate: string;
    amount: { amount: number; currency: string };
    description: string;
  }[];
};

/** The shape convex/reconEvals.ts returns (ReconEvalRun), or the error of that company's run. */
export type ReconRunOutcome =
  | {
      companyCode: string;
      status: string;
      durationMs: number;
      costUsd: number;
      batchCostUsd: number;
      reports?: NormalizedReport[];
      discrepancies: {
        type: string;
        ticketNumber: string | null;
        pnr: string | null;
        invoiceNumbers: string[];
        explanation: string;
        explanationSource: "ai" | "fixed" | null;
      }[];
    }
  | { companyCode: string; error: string };

type Ratio = { ok: number; of: number };

export type ReconScore = {
  companyCode: string;
  error: string | null;
  status: string | null;
  found: number;
  expected: number;
  matched: number;
  missing: string[]; // expected ids not found
  extra: string[]; // found, not expected: "type ticket"
  explained: number; // with a Hebrew explanation
  aiKept: number; // explanationSource ai
  linesExpected: number; // client lines in expense_lines.json
  linesExact: number; // normalized with the same traveler, PNR, date and amount
  descriptionsSame: number; // of the exact ones, with the same description
  durationMs: number | null;
  costUsd: number;
  batchCostUsd: number;
  problems: string[];
};

export const RECON_TARGETS = {
  recall: 1,
  falsePositiveRate: 0.1,
  aiKept: 0.8, // our own bar: most explanations should be Claude's, not the fallback
  maxDurationMs: 15 * 60_000,
};

const HEBREW = /[\u05D0-\u05EA]/;
const sameInvoices = (a: string[], b: string[]) => [...a].sort().join(",") === [...b].sort().join(",");

const sameLine = (a: NormalizedReport["lines"][number], e: ExpectedLine) =>
  a.travelerRef === (e.travelerRef ?? null) &&
  a.pnr === (e.pnr ?? null) &&
  a.serviceDate === e.serviceDate &&
  a.amount.amount === e.amount.amount &&
  a.amount.currency === e.amount.currency;

/** The normalized client lines against the expected ones, by line number. */
function scoreLines(run: { reports?: NormalizedReport[] }, expected: ExpectedLine[]) {
  const problems: string[] = [];
  const reports = run.reports ?? [];
  if (expected.length > 0 && reports.length === 0) problems.push("no client report was normalized");
  for (const r of reports) {
    if (r.status !== "normalized") problems.push(`report ${r.fileName}: ${r.status}${r.error ? ` (${r.error})` : ""}`);
    for (const x of r.rejectedRows) problems.push(`report ${r.fileName}: row ${x.row} not captured (${x.reason})`);
  }
  const got = reports.flatMap((r) => r.lines);
  let linesExact = 0;
  let descriptionsSame = 0;
  for (const e of expected) {
    const line = got.find((l) => l.lineNo === e.lineNo);
    if (!line) problems.push(`client line ${e.lineNo}: missing`);
    else if (!sameLine(line, e)) problems.push(`client line ${e.lineNo}: differs`);
    else {
      linesExact++;
      if (line.description === e.description) descriptionsSame++;
    }
  }
  for (const l of got) if (!expected.some((e) => e.lineNo === l.lineNo)) problems.push(`client line ${l.lineNo}: not expected`);
  return { linesExpected: expected.length, linesExact, descriptionsSame, problems };
}

export function scoreRecon(expected: ExpectedRecon[], run: ReconRunOutcome, expectedLines: ExpectedLine[] = []): ReconScore {
  const mine = expected.filter((e) => e.companyCode === run.companyCode);
  const myLines = expectedLines.filter((l) => l.companyCode === run.companyCode);
  const empty = {
    found: 0,
    matched: 0,
    extra: [],
    explained: 0,
    aiKept: 0,
    linesExpected: myLines.length,
    linesExact: 0,
    descriptionsSame: 0,
    durationMs: null,
    costUsd: 0,
    batchCostUsd: 0,
  };
  if ("error" in run) {
    return {
      companyCode: run.companyCode,
      error: run.error,
      status: null,
      expected: mine.length,
      missing: mine.map((e) => e.id),
      problems: [`error: ${run.error}`],
      ...empty,
    };
  }

  const unused = [...run.discrepancies];
  const missing: string[] = [];
  for (const e of mine) {
    const i = unused.findIndex(
      (d) =>
        d.type === e.type &&
        (e.ticketNumber ? d.ticketNumber === e.ticketNumber : d.pnr === e.pnr) &&
        sameInvoices(d.invoiceNumbers, e.invoiceNumbers ?? []),
    );
    if (i === -1) missing.push(e.id);
    else unused.splice(i, 1);
  }
  const extra = unused.map((d) => `${d.type} ${d.ticketNumber ?? d.pnr ?? ""}`.trim());
  const explained = run.discrepancies.filter((d) => d.explanation.trim() && HEBREW.test(d.explanation)).length;
  const aiKept = run.discrepancies.filter((d) => d.explanationSource === "ai").length;

  const lines = scoreLines(run, myLines);
  const problems: string[] = [...lines.problems];
  if (run.status !== "pending_review") problems.push(`status ${run.status}, not pending_review`);
  for (const id of missing) problems.push(`not found: ${id}`);
  for (const x of extra) problems.push(`not expected: ${x}`);
  if (explained < run.discrepancies.length) {
    problems.push(`${run.discrepancies.length - explained} discrepancies without a Hebrew explanation`);
  }
  if (run.durationMs > RECON_TARGETS.maxDurationMs) problems.push(`took ${(run.durationMs / 60_000).toFixed(1)} min`);

  return {
    companyCode: run.companyCode,
    error: null,
    status: run.status,
    found: run.discrepancies.length,
    expected: mine.length,
    matched: mine.length - missing.length,
    missing,
    extra,
    explained,
    aiKept,
    linesExpected: lines.linesExpected,
    linesExact: lines.linesExact,
    descriptionsSame: lines.descriptionsSame,
    durationMs: run.durationMs,
    costUsd: run.costUsd,
    batchCostUsd: run.batchCostUsd,
    problems,
  };
}

export type ReconSummary = {
  companies: number;
  errors: number;
  pendingReview: Ratio;
  normalizedLines: Ratio; // exact client lines / expected
  descriptions: Ratio; // same description / exact lines (reported, not gated)
  recall: Ratio;
  falsePositives: Ratio; // extra / found
  explained: Ratio;
  aiKept: Ratio;
  maxDurationMs: number | null;
  totalCostUsd: number;
  totalBatchCostUsd: number;
};

export function summarizeRecon(scores: ReconScore[]): ReconSummary {
  const sum = (f: (s: ReconScore) => number) => scores.reduce((a, s) => a + f(s), 0);
  const durations = scores.flatMap((s) => (s.durationMs === null ? [] : [s.durationMs]));
  return {
    companies: scores.length,
    errors: scores.filter((s) => s.error).length,
    pendingReview: { ok: scores.filter((s) => s.status === "pending_review").length, of: scores.length },
    normalizedLines: { ok: sum((s) => s.linesExact), of: sum((s) => s.linesExpected) },
    descriptions: { ok: sum((s) => s.descriptionsSame), of: sum((s) => s.linesExact) },
    recall: { ok: sum((s) => s.matched), of: sum((s) => s.expected) },
    falsePositives: { ok: sum((s) => s.extra.length), of: sum((s) => s.found) },
    explained: { ok: sum((s) => s.explained), of: sum((s) => s.found) },
    aiKept: { ok: sum((s) => s.aiKept), of: sum((s) => s.found) },
    maxDurationMs: durations.length ? Math.max(...durations) : null,
    totalCostUsd: sum((s) => s.costUsd),
    totalBatchCostUsd: sum((s) => s.batchCostUsd),
  };
}

export type Gate = { name: string; value: string; target: string; pass: boolean };

const rate = (r: Ratio) => (r.of === 0 ? 0 : r.ok / r.of);
const pct = (r: Ratio) => (r.of === 0 ? "n/a" : `${((100 * r.ok) / r.of).toFixed(0)}% (${r.ok}/${r.of})`);

export function reconGates(s: ReconSummary): Gate[] {
  return [
    { name: "Runs without error", value: `${s.companies - s.errors}/${s.companies}`, target: "all", pass: s.errors === 0 },
    { name: "Runs end in pending_review", value: pct(s.pendingReview), target: "100%", pass: rate(s.pendingReview) === 1 },
    {
      name: "Client report lines normalized exactly",
      value: pct(s.normalizedLines),
      target: "100%",
      pass: s.normalizedLines.of === 0 || rate(s.normalizedLines) === 1,
    },
    { name: "Intentional discrepancies found", value: pct(s.recall), target: "100%", pass: rate(s.recall) >= RECON_TARGETS.recall },
    {
      name: "False positives",
      value: pct(s.falsePositives),
      target: "≤ 10%",
      pass: rate(s.falsePositives) <= RECON_TARGETS.falsePositiveRate,
    },
    { name: "Hebrew explanation on each", value: pct(s.explained), target: "100%", pass: rate(s.explained) === 1 },
    { name: "Claude's explanations kept", value: pct(s.aiKept), target: "≥ 80%", pass: rate(s.aiKept) >= RECON_TARGETS.aiKept },
    {
      name: "Full run per company (no batch wait)",
      value: s.maxDurationMs === null ? "n/a" : `${(s.maxDurationMs / 1000).toFixed(0)}s`,
      target: "≤ 15 min",
      pass: s.maxDurationMs === null || s.maxDurationMs <= RECON_TARGETS.maxDurationMs,
    },
  ];
}

export function formatReconReport(scores: ReconScore[], summary: ReconSummary): string {
  const lines = [""];
  for (const s of scores) {
    const head = `${s.companyCode.padEnd(6)} ${s.problems.length === 0 ? "ok  " : "FAIL"}  found ${s.found}/${s.expected}, Claude's explanations kept ${s.aiKept}/${s.found}  $${s.costUsd.toFixed(4)}`;
    lines.push(head);
    for (const p of s.problems) lines.push(`         - ${p}`);
  }
  lines.push(
    "",
    `Cost of this run: $${summary.totalCostUsd.toFixed(4)} (direct calls). The same at the Batches API price: $${summary.totalBatchCostUsd.toFixed(4)}`,
    `Client line descriptions copied as written: ${pct(summary.descriptions)} (reported, not gated)`,
    "",
  );
  for (const g of reconGates(summary)) {
    lines.push(`${g.pass ? "PASS" : "FAIL"}  ${g.name.padEnd(38)} ${g.value.padEnd(16)} target ${g.target}`);
  }
  return lines.join("\n");
}
