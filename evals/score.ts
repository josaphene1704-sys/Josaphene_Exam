// Scoring of the component-1 evals against data/expected/requests.json
// (spec.md §9.2, architecture.md §4.5). Pure: no database, no network, no model.
// evals/run.ts feeds it what convex/evals.ts returned for each request.
//
// What is checked, per request (the contract is in data/expected/requests.json → conventions):
// - Extraction: the intent is one of the accepted ones, and every field listed under `extracted`
//   has exactly that value. Only the listed fields are checked.
// - Clarification: a request with missing details ends in needs_clarification, with a question
//   and with at least the expected missing fields marked.
// - Violations: in a proposal, every option flags each `alwaysViolated` rule, and an option that
//   contains an item of `itemChecks` is at least as severe as that item and flags its rules.
//   Each flagged rule must carry the quote from the policy.
// - Hallucinations: an option item that is not in this company's catalog, or a flight number in
//   the model's text (rationales, email) that is not in the catalog. Target: 0.
// - Unsupported requests (supported: false) end in needs_manual or needs_clarification, never
//   in a proposal.

export type Compliance = "green" | "yellow" | "red";
export type Intent = "new_request" | "change" | "cancel" | "other";

export type ExpectedRequest = {
  id: string;
  intent: Intent;
  acceptableIntents?: Intent[];
  extracted: Record<string, string | number | boolean> | null;
  missingFields: string[];
  expectGreenOption?: boolean;
  alwaysViolated?: string[];
  itemChecks?: { ref: string; compliance: Compliance; ruleKeys: string[] }[];
  supported: boolean;
};

export type RunOption = {
  items: string[];
  invalidItems: number;
  compliance: Compliance;
  violations: { ruleKey: string; sourceQuote: string }[];
  rationale: string;
};

/** The shape convex/evals.ts returns (EvalRun). */
export type RunResult = {
  sourceRef: string;
  outcome: string;
  status: string;
  intent: Intent | null;
  extracted: Record<string, unknown> | null;
  missingFields: string[];
  clarificationDraft: string | null;
  errorReason: string | null;
  proposal: { model: string; emailDraft: string; options: RunOption[] } | null;
  catalogFlightNumbers: string[];
  latencyMs: number;
  calls: number;
  costUsd: number;
  models: string[];
};

/** A request whose run failed before it produced a result (API error, timeout). */
export type RunError = { sourceRef: string; error: string };

export type RunOutcome = RunResult | RunError;

export type RequestScore = {
  id: string;
  error: string | null;
  intentOk: boolean;
  extractionOk: boolean;
  fieldErrors: string[];
  clarificationOk: boolean | null; // null: not a request with missing details
  unsupportedOk: boolean | null; // null: a supported request
  proposalBuilt: boolean | null; // null: no proposal expected
  violationChecks: number;
  violationMisses: string[];
  greenOk: boolean | null; // null: no green option required
  hallucinations: string[];
  optionCount: number | null;
  costUsd: number | null;
  latencyMs: number | null;
};

export const TARGETS = {
  extraction: 0.9,
  clarification: 1,
  violations: 1,
  hallucinations: 0,
  unsupported: 1,
  avgCostUsd: 0.1,
  p50Ms: 60_000,
  p95Ms: 90_000,
} as const;

const SEVERITY: Record<Compliance, number> = { green: 0, yellow: 1, red: 2 };

const TRAVELER_REF = /TRV-[A-Z]{2}\d{2,4}/g;
// Airline code (2 letters, or letter+digit / digit+letter) and 2-4 digits: "LY 101", "A3401".
const FLIGHT_NUMBER = /\b([A-Z][A-Z0-9]|[0-9][A-Z])\s?(\d{2,4})\b/g;

const normalizeFlight = (code: string, number: string) => `${code}${number}`.toUpperCase();

/** Flight numbers of the catalog, normalized: "A3 401 / A3 601" → A3401, A3601. */
function catalogFlights(numbers: string[]): Set<string> {
  const set = new Set<string>();
  for (const value of numbers) {
    for (const m of value.matchAll(FLIGHT_NUMBER)) set.add(normalizeFlight(m[1], m[2]));
  }
  return set;
}

/** Flight numbers written in a text that are not in the catalog. */
export function unknownFlightNumbers(text: string, catalogNumbers: string[]): string[] {
  const known = catalogFlights(catalogNumbers);
  const found = new Set<string>();
  for (const m of text.replace(TRAVELER_REF, " ").matchAll(FLIGHT_NUMBER)) {
    const flight = normalizeFlight(m[1], m[2]);
    if (!known.has(flight)) found.add(flight);
  }
  return [...found];
}

const isError = (run: RunOutcome): run is RunError => "error" in run;

const expectsProposal = (e: ExpectedRequest) =>
  e.intent === "new_request" && e.supported && e.missingFields.length === 0;
const expectsClarification = (e: ExpectedRequest) => e.supported && e.missingFields.length > 0;

function fieldErrors(expected: ExpectedRequest, run: RunResult): string[] {
  if (!expected.extracted) return [];
  const errors: string[] = [];
  for (const [field, value] of Object.entries(expected.extracted)) {
    const actual = run.extracted?.[field];
    if (actual !== value) errors.push(`${field}: expected ${value}, got ${actual ?? "nothing"}`);
  }
  return errors;
}

function violationResults(expected: ExpectedRequest, options: RunOption[]) {
  let checks = 0;
  const misses: string[] = [];
  options.forEach((option, i) => {
    const n = i + 1;
    const quoteOf = (ruleKey: string) => option.violations.find((v) => v.ruleKey === ruleKey)?.sourceQuote;
    const requireRule = (ruleKey: string, why: string) => {
      const quote = quoteOf(ruleKey);
      if (quote === undefined) {
        misses.push(`option ${n}: ${ruleKey} not flagged (${why})`);
        return false;
      }
      if (!quote.trim()) {
        misses.push(`option ${n}: ${ruleKey} flagged without a policy quote`);
        return false;
      }
      return true;
    };

    for (const ruleKey of expected.alwaysViolated ?? []) {
      checks += 1;
      requireRule(ruleKey, "every option breaks it");
    }
    for (const item of expected.itemChecks ?? []) {
      if (!option.items.includes(item.ref)) continue;
      checks += 1;
      const rulesOk = item.ruleKeys.every((ruleKey) => requireRule(ruleKey, item.ref));
      if (rulesOk && SEVERITY[option.compliance] < SEVERITY[item.compliance]) {
        misses.push(`option ${n}: ${option.compliance}, but ${item.ref} alone is ${item.compliance}`);
      }
    }
  });
  return { checks, misses };
}

function hallucinations(run: RunResult): string[] {
  const proposal = run.proposal;
  if (!proposal) return [];
  const found: string[] = [];
  proposal.options.forEach((option, i) => {
    if (option.invalidItems > 0) {
      found.push(`option ${i + 1}: ${option.invalidItems} item(s) not in this company's catalog`);
    }
    for (const flight of unknownFlightNumbers(option.rationale, run.catalogFlightNumbers)) {
      found.push(`option ${i + 1}: rationale names flight ${flight}, not in the catalog`);
    }
  });
  for (const flight of unknownFlightNumbers(proposal.emailDraft, run.catalogFlightNumbers)) {
    found.push(`email draft names flight ${flight}, not in the catalog`);
  }
  return found;
}

export function scoreRequest(expected: ExpectedRequest, run: RunOutcome): RequestScore {
  const clarificationApplies = expectsClarification(expected);
  const proposalApplies = expectsProposal(expected);

  if (isError(run)) {
    return {
      id: expected.id,
      error: run.error,
      intentOk: false,
      extractionOk: false,
      fieldErrors: [],
      clarificationOk: clarificationApplies ? false : null,
      unsupportedOk: expected.supported ? null : false,
      proposalBuilt: proposalApplies ? false : null,
      violationChecks: 0,
      violationMisses: [],
      greenOk: proposalApplies && expected.expectGreenOption ? false : null,
      hallucinations: [],
      optionCount: null,
      costUsd: null,
      latencyMs: null,
    };
  }

  const accepted = expected.acceptableIntents ?? [expected.intent];
  const intentOk = run.intent !== null && accepted.includes(run.intent);
  const errors = fieldErrors(expected, run);
  const options = run.proposal?.options ?? [];

  const clarificationOk = clarificationApplies
    ? run.status === "needs_clarification" &&
      Boolean(run.clarificationDraft?.trim()) &&
      expected.missingFields.every((field) => run.missingFields.includes(field))
    : null;

  const unsupportedOk = expected.supported
    ? null
    : (run.status === "needs_manual" || run.status === "needs_clarification") && options.length === 0;

  const violations = proposalApplies ? violationResults(expected, options) : { checks: 0, misses: [] };

  const greenOk =
    proposalApplies && run.proposal && expected.expectGreenOption
      ? options.some((o) => o.compliance === "green")
      : null;

  return {
    id: expected.id,
    error: null,
    intentOk,
    extractionOk: intentOk && errors.length === 0,
    fieldErrors: errors,
    clarificationOk,
    unsupportedOk,
    proposalBuilt: proposalApplies ? run.proposal !== null : null,
    violationChecks: violations.checks,
    violationMisses: violations.misses,
    greenOk,
    hallucinations: hallucinations(run),
    optionCount: run.proposal ? options.length : null,
    costUsd: run.costUsd,
    latencyMs: run.latencyMs,
  };
}

export type Ratio = { ok: number; of: number };

export type Summary = {
  requests: number;
  errors: number;
  extraction: Ratio;
  clarification: Ratio;
  violations: Ratio;
  hallucinations: number;
  unsupported: Ratio;
  proposalsBuilt: Ratio;
  greenOffered: Ratio;
  totalCostUsd: number;
  avgCostUsd: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
};

function ratio(values: (boolean | null)[]): Ratio {
  const applicable = values.filter((v): v is boolean => v !== null);
  return { ok: applicable.filter(Boolean).length, of: applicable.length };
}

/** Nearest-rank percentile of sorted values. */
export function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}

export function summarize(scores: RequestScore[]): Summary {
  const done = scores.filter((s) => s.error === null);
  const costs = done.map((s) => s.costUsd ?? 0);
  const latencies = done.map((s) => s.latencyMs ?? 0).sort((a, b) => a - b);
  const totalCostUsd = costs.reduce((a, b) => a + b, 0);
  const checked = scores.reduce((a, s) => a + s.violationChecks, 0);
  const missed = scores.reduce((a, s) => a + s.violationMisses.length, 0);
  return {
    requests: scores.length,
    errors: scores.length - done.length,
    extraction: ratio(scores.map((s) => s.extractionOk)),
    clarification: ratio(scores.map((s) => s.clarificationOk)),
    violations: { ok: Math.max(0, checked - missed), of: checked },
    hallucinations: scores.reduce((a, s) => a + s.hallucinations.length, 0),
    unsupported: ratio(scores.map((s) => s.unsupportedOk)),
    proposalsBuilt: ratio(scores.map((s) => s.proposalBuilt)),
    greenOffered: ratio(scores.map((s) => s.greenOk)),
    totalCostUsd,
    avgCostUsd: done.length ? totalCostUsd / done.length : null,
    p50Ms: percentile(latencies, 0.5),
    p95Ms: percentile(latencies, 0.95),
  };
}

export type Gate = { name: string; value: string; target: string; pass: boolean };

const pct = (r: Ratio) => (r.of === 0 ? "n/a" : `${((100 * r.ok) / r.of).toFixed(0)}% (${r.ok}/${r.of})`);
const rateAtLeast = (r: Ratio, min: number) => r.of === 0 || r.ok / r.of >= min;
const seconds = (ms: number | null) => (ms === null ? "n/a" : `${(ms / 1000).toFixed(1)}s`);

/** The pass/fail lines of spec.md §9.2. A metric with nothing to measure passes. */
export function gates(s: Summary): Gate[] {
  return [
    { name: "Runs without error", value: `${s.requests - s.errors}/${s.requests}`, target: "all", pass: s.errors === 0 },
    { name: "Extraction accuracy", value: pct(s.extraction), target: "≥ 90%", pass: rateAtLeast(s.extraction, TARGETS.extraction) },
    { name: "Missing details → clarification", value: pct(s.clarification), target: "100%", pass: rateAtLeast(s.clarification, TARGETS.clarification) },
    { name: "Violations caught", value: pct(s.violations), target: "100%", pass: rateAtLeast(s.violations, TARGETS.violations) },
    { name: "Hallucinations", value: String(s.hallucinations), target: "0", pass: s.hallucinations === TARGETS.hallucinations },
    { name: "Unsupported → manual / clarification", value: pct(s.unsupported), target: "100%", pass: rateAtLeast(s.unsupported, TARGETS.unsupported) },
    {
      name: "Average cost per request",
      value: s.avgCostUsd === null ? "n/a" : `$${s.avgCostUsd.toFixed(4)}`,
      target: "≤ $0.10",
      pass: s.avgCostUsd === null || s.avgCostUsd <= TARGETS.avgCostUsd,
    },
    { name: "Latency P50", value: seconds(s.p50Ms), target: "≤ 60s", pass: s.p50Ms === null || s.p50Ms <= TARGETS.p50Ms },
    { name: "Latency P95", value: seconds(s.p95Ms), target: "≤ 90s", pass: s.p95Ms === null || s.p95Ms <= TARGETS.p95Ms },
  ];
}

/** The printed report: one line per request, the problems found, then the gates. */
export function formatReport(scores: RequestScore[], summary: Summary, header: string[] = []): string {
  const lines = [...header, ""];
  for (const s of scores) {
    const mark = (ok: boolean | null) => (ok === null ? "-" : ok ? "ok" : "FAIL");
    lines.push(
      [
        s.id.padEnd(7),
        `extract ${mark(s.error ? false : s.extractionOk)}`.padEnd(13),
        `clarify ${mark(s.clarificationOk)}`.padEnd(13),
        `violations ${s.violationChecks - s.violationMisses.length}/${s.violationChecks}`.padEnd(16),
        `options ${s.optionCount ?? "-"}`.padEnd(10),
        s.costUsd === null ? "" : `$${s.costUsd.toFixed(4)}`.padEnd(9),
        s.latencyMs === null ? "" : seconds(s.latencyMs),
      ].join(" "),
    );
    const problems = [
      ...(s.error ? [`error: ${s.error}`] : []),
      ...(s.error === null && !s.intentOk ? ["wrong intent"] : []),
      ...s.fieldErrors,
      ...s.violationMisses,
      ...s.hallucinations.map((h) => `HALLUCINATION ${h}`),
      ...(s.unsupportedOk === false ? ["unsupported request did not go to manual / clarification"] : []),
      ...(s.proposalBuilt === false ? ["no proposal was built"] : []),
      ...(s.greenOk === false ? ["no green option, though the catalog has one"] : []),
    ];
    for (const p of problems) lines.push(`          - ${p}`);
  }
  lines.push("");
  lines.push(`Proposals built: ${pct(summary.proposalsBuilt)} · green option offered when one exists: ${pct(summary.greenOffered)}`);
  lines.push(`Total cost: $${summary.totalCostUsd.toFixed(4)}`);
  lines.push("");
  for (const g of gates(summary)) {
    lines.push(`${g.pass ? "PASS" : "FAIL"}  ${g.name.padEnd(38)} ${g.value.padEnd(16)} target ${g.target}`);
  }
  return lines.join("\n");
}
