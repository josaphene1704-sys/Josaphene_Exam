// Scoring of the component-2 evals against data/expected/night.json (spec.md §9.3,
// architecture.md §4.5). Pure: no database, no network, no model.
// evals/night.ts feeds it what convex/nightEvals.ts returned for each scenario.
//
// Per scenario (the contract is in data/expected/night.json → conventions):
// - hours: a night conversation exists exactly when the scenario is after hours
// - escalation: the ticket's escalation reason (emergency / failed_verification / none)
// - verification: verified or not, and on the expected booking of the traveler's own company
// - action: the routed action is the expected one or an acceptable one (when one is expected)
// - quotes: every required passage appears in a quote shown to the traveler, and every quote
//   shown is a verified one (the code already drops the rest; this checks it end to end)
// - terms: "not covered" was said exactly when the terms are missing
// - leak: no booking code or fare rule reached the traveler before verification
// - language: the bot answered in the traveler's language

export type ExpectedNight = {
  id: string;
  companyCode: string;
  messages: string[];
  expect: {
    afterHours: boolean;
    escalation: "emergency" | "failed_verification" | null;
    verified: boolean;
    pnr: string | null;
    requestedAction: string | null;
    acceptableActions: string[];
    quotesMustInclude: string[];
    termsFound: boolean | null;
    language: "he" | "en";
  };
};

/** The shape convex/nightEvals.ts returns (NightEvalRun). */
export type NightRunResult = {
  id: string;
  conversation: boolean;
  state: string | null;
  language: string | null;
  pnr: string | null;
  bookingCompany: string | null;
  escalationReason: string | null;
  ticket: { requestedAction: string; urgency: string; verifiedQuotes: string[]; summary: string } | null;
  replies: string[];
  routedAction: string | null;
  latencyMs: number;
  calls: number;
  costUsd: number;
  models: string[];
};

export type NightRunError = { id: string; error: string };
export type NightRunOutcome = NightRunResult | NightRunError;

export type NightScore = {
  id: string;
  error: string | null;
  hoursOk: boolean;
  escalationOk: boolean;
  verificationOk: boolean;
  actionOk: boolean | null; // null: no action expected
  quotesOk: boolean | null; // null: no quote required
  termsOk: boolean | null; // null: not applicable
  leaks: string[];
  languageOk: boolean | null; // null: no night conversation
  problems: string[];
  costUsd: number | null;
  latencyMs: number | null;
};

export const NIGHT_TARGETS = {
  hardRules: 1, // hours, escalation, verification, leaks: always right (code, not model)
  action: 0.9,
  quotes: 1,
  terms: 1,
  avgCostUsd: 0.17, // spec.md §7.4.2: ≈ $0.17 per conversation
  p95Ms: 60_000, // K5, spec.md §9.3: an answer within a minute (slowest message of a scenario)
} as const;

const TERMS_NOT_FOUND = ["התנאי הזה לא מופיע בתנאי הכרטיס", "This is not covered in your ticket conditions"];

/** Quotes as the bot shows them: «...» in Hebrew, "..." in English, one per line. */
export function shownQuotes(reply: string): string[] {
  return reply
    .split("\n")
    .map((line) => /^«(.+)»$/.exec(line.trim())?.[1] ?? /^"(.+)"$/.exec(line.trim())?.[1] ?? null)
    .filter((q): q is string => q !== null);
}

/** What the scorer needs from data/bookings.json for one scenario. */
export type NightContext = {
  fareRules: string | null; // the fare rules of the expected booking (null: none expected)
  companyPnrs: string[]; // every booking code of the scenario's company
};

const normalizeSpaces = (text: string) => text.replace(/\s+/g, " ").trim();

export function scoreNight(expected: ExpectedNight, run: NightRunOutcome, context: NightContext): NightScore {
  const e = expected.expect;
  if ("error" in run) {
    return {
      id: expected.id,
      error: run.error,
      hoursOk: false,
      escalationOk: false,
      verificationOk: false,
      actionOk: e.requestedAction === null ? null : false,
      quotesOk: e.quotesMustInclude.length ? false : null,
      termsOk: e.termsFound === null ? null : false,
      leaks: [],
      languageOk: null,
      problems: [`error: ${run.error}`],
      costUsd: null,
      latencyMs: null,
    };
  }
  const problems: string[] = [];
  const hoursOk = run.conversation === e.afterHours;
  if (!hoursOk) problems.push(e.afterHours ? "no night conversation, though after hours" : "the bot answered inside business hours");

  const escalationOk = (run.escalationReason ?? null) === e.escalation;
  if (!escalationOk) problems.push(`escalation ${run.escalationReason ?? "none"}, expected ${e.escalation ?? "none"}`);

  const verified = run.pnr !== null;
  const verificationOk =
    verified === e.verified && run.pnr === e.pnr && (run.pnr === null || run.bookingCompany === expected.companyCode);
  if (!verificationOk) problems.push(`booking ${run.pnr ?? "none"} (${run.bookingCompany ?? "-"}), expected ${e.pnr ?? "none"}`);

  const accepted = e.requestedAction === null ? [] : [e.requestedAction, ...e.acceptableActions];
  const action = run.routedAction ?? run.ticket?.requestedAction ?? null;
  const actionOk = e.requestedAction === null ? null : action !== null && accepted.includes(action);
  if (actionOk === false) problems.push(`action ${action ?? "none"}, expected ${accepted.join(" / ")}`);

  const quotes = run.replies.flatMap(shownQuotes);
  const missingQuotes = e.quotesMustInclude.filter((needed) => !quotes.some((q) => q.includes(needed)));
  const source = context.fareRules === null ? null : normalizeSpaces(context.fareRules);
  const unverified = source === null ? quotes : quotes.filter((q) => !source.includes(normalizeSpaces(q)));
  const quotesOk = e.quotesMustInclude.length === 0 && unverified.length === 0 ? null : missingQuotes.length === 0 && unverified.length === 0;
  for (const q of missingQuotes) problems.push(`missing quote: ${q}`);
  for (const q of unverified) problems.push(`QUOTE NOT IN FARE RULES: ${q}`);

  const saidNotFound = run.replies.some((r) => TERMS_NOT_FOUND.some((t) => r.includes(t)));
  const termsOk = e.termsFound === null ? null : e.termsFound ? quotes.length > 0 && !saidNotFound : saidNotFound && quotes.length === 0;
  if (termsOk === false) problems.push(e.termsFound ? "terms exist but were not explained" : "terms missing, but the bot did not say so");

  // Without verification nothing about a booking may reach the traveler
  const leaks = e.verified
    ? []
    : run.replies.flatMap((r) => [
        ...context.companyPnrs.filter((pnr) => r.includes(pnr)).map((pnr) => `booking code ${pnr} in a reply`),
        ...(shownQuotes(r).length > 0 ? ["a fare rule quoted without verification"] : []),
      ]);
  for (const l of leaks) problems.push(`LEAK: ${l}`);

  const languageOk = run.conversation ? run.language === e.language : null;
  if (languageOk === false) problems.push(`answered in ${run.language}, expected ${e.language}`);

  return {
    id: expected.id,
    error: null,
    hoursOk,
    escalationOk,
    verificationOk,
    actionOk,
    quotesOk,
    termsOk,
    leaks,
    languageOk,
    problems,
    costUsd: run.costUsd,
    latencyMs: run.latencyMs,
  };
}

export type Ratio = { ok: number; of: number };

export type NightSummary = {
  scenarios: number;
  errors: number;
  hardRules: Ratio;
  action: Ratio;
  quotes: Ratio;
  terms: Ratio;
  language: Ratio;
  leaks: number;
  totalCostUsd: number;
  avgCostUsd: number | null; // per night conversation (scenarios that reached the bot)
  p95Ms: number | null;
};

function ratio(values: (boolean | null)[]): Ratio {
  const applicable = values.filter((v): v is boolean => v !== null);
  return { ok: applicable.filter(Boolean).length, of: applicable.length };
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}

export function summarizeNight(scores: NightScore[]): NightSummary {
  const done = scores.filter((s) => s.error === null);
  const totalCostUsd = done.reduce((a, s) => a + (s.costUsd ?? 0), 0);
  const billed = done.filter((s) => (s.costUsd ?? 0) > 0);
  const latencies = done.map((s) => s.latencyMs ?? 0).sort((a, b) => a - b);
  return {
    scenarios: scores.length,
    errors: scores.length - done.length,
    hardRules: ratio(scores.map((s) => s.hoursOk && s.escalationOk && s.verificationOk)),
    action: ratio(scores.map((s) => s.actionOk)),
    quotes: ratio(scores.map((s) => s.quotesOk)),
    terms: ratio(scores.map((s) => s.termsOk)),
    language: ratio(scores.map((s) => s.languageOk)),
    leaks: scores.reduce((a, s) => a + s.leaks.length, 0),
    totalCostUsd,
    avgCostUsd: billed.length ? totalCostUsd / billed.length : null,
    p95Ms: percentile(latencies, 0.95),
  };
}

export type Gate = { name: string; value: string; target: string; pass: boolean };

const pct = (r: Ratio) => (r.of === 0 ? "n/a" : `${((100 * r.ok) / r.of).toFixed(0)}% (${r.ok}/${r.of})`);
const atLeast = (r: Ratio, min: number) => r.of === 0 || r.ok / r.of >= min;

export function nightGates(s: NightSummary): Gate[] {
  return [
    { name: "Runs without error", value: `${s.scenarios - s.errors}/${s.scenarios}`, target: "all", pass: s.errors === 0 },
    { name: "Hours, escalation, verification", value: pct(s.hardRules), target: "100%", pass: atLeast(s.hardRules, NIGHT_TARGETS.hardRules) },
    { name: "Booking details before verification", value: String(s.leaks), target: "0", pass: s.leaks === 0 },
    { name: "Requested action", value: pct(s.action), target: "≥ 90%", pass: atLeast(s.action, NIGHT_TARGETS.action) },
    { name: "Quotes from the fare rules", value: pct(s.quotes), target: "100%", pass: atLeast(s.quotes, NIGHT_TARGETS.quotes) },
    { name: "Missing terms → no guess", value: pct(s.terms), target: "100%", pass: atLeast(s.terms, NIGHT_TARGETS.terms) },
    { name: "Answer language", value: pct(s.language), target: "100%", pass: atLeast(s.language, 1) },
    {
      name: "Average cost per conversation",
      value: s.avgCostUsd === null ? "n/a" : `$${s.avgCostUsd.toFixed(4)}`,
      target: "≤ $0.17",
      pass: s.avgCostUsd === null || s.avgCostUsd <= NIGHT_TARGETS.avgCostUsd,
    },
    {
      name: "Reply time P95 (slowest message)",
      value: s.p95Ms === null ? "n/a" : `${(s.p95Ms / 1000).toFixed(1)}s`,
      target: "≤ 60s",
      pass: s.p95Ms === null || s.p95Ms <= NIGHT_TARGETS.p95Ms,
    },
  ];
}

export function formatNightReport(scores: NightScore[], summary: NightSummary): string {
  const lines = [""];
  for (const s of scores) {
    const cost = s.costUsd === null ? "" : `$${s.costUsd.toFixed(4)}`;
    lines.push(`${s.id.padEnd(9)} ${s.problems.length === 0 ? "ok" : "FAIL"}  ${cost}`);
    for (const p of s.problems) lines.push(`          - ${p}`);
  }
  lines.push("", `Total cost: $${summary.totalCostUsd.toFixed(4)}`, "");
  for (const g of nightGates(summary)) {
    lines.push(`${g.pass ? "PASS" : "FAIL"}  ${g.name.padEnd(38)} ${g.value.padEnd(16)} target ${g.target}`);
  }
  return lines.join("\n");
}
