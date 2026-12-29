// Scoring of the component-1 evals (evals/score.ts). Made-up run results: no model, no cost.
import { describe, expect, test } from "vitest";
import {
  formatReport,
  gates,
  percentile,
  scoreRequest,
  summarize,
  unknownFlightNumbers,
  type ExpectedRequest,
  type RunOption,
  type RunResult,
} from "./score.ts";

const COMPLETE: ExpectedRequest = {
  id: "REQ-01",
  intent: "new_request",
  extracted: { origin: "TLV", destination: "LON", departDate: "2027-01-11", returnDate: "2027-01-14", travelerCount: 1 },
  missingFields: [],
  expectGreenOption: true,
  alwaysViolated: ["approvalRequiredAbove"],
  itemChecks: [
    { ref: "HT-LON-04", compliance: "red", ruleKeys: ["hotelStars", "hotelMaxNightly"] },
    { ref: "FL-LON-02", compliance: "green", ruleKeys: [] },
  ],
  supported: true,
};

const MISSING: ExpectedRequest = {
  id: "REQ-04",
  intent: "new_request",
  extracted: { origin: "TLV", destination: "FRA" },
  missingFields: ["departDate", "returnDate"],
  supported: true,
};

const CHANGE: ExpectedRequest = {
  id: "REQ-32",
  intent: "other",
  acceptableIntents: ["other", "change"],
  extracted: null,
  missingFields: [],
  supported: true,
};

const UNSUPPORTED: ExpectedRequest = {
  id: "REQ-28",
  intent: "new_request",
  extracted: { destination: "BOS" },
  missingFields: [],
  supported: false,
};

const quote = (ruleKey: string) => ({ ruleKey, sourceQuote: `policy text for ${ruleKey}` });

const option = (overrides: Partial<RunOption> = {}): RunOption => ({
  items: ["FL-LON-01", "FL-LON-03", "HT-CORP-NOVA-01"],
  invalidItems: 0,
  compliance: "red",
  violations: [quote("approvalRequiredAbove")],
  rationale: "Direct flight LY 315, close to the office.",
  ...overrides,
});

function run(overrides: Partial<RunResult> = {}): RunResult {
  return {
    sourceRef: "REQ-01",
    outcome: "pending_review",
    status: "pending_review",
    intent: "new_request",
    extracted: { origin: "TLV", destination: "LON", departDate: "2027-01-11", returnDate: "2027-01-14", travelerCount: 1 },
    missingFields: [],
    clarificationDraft: null,
    errorReason: null,
    proposal: {
      model: "claude-sonnet-5-6",
      emailDraft: "היי, אלה האפשרויות: LY 315 ...",
      options: [option(), option(), option()],
    },
    catalogFlightNumbers: ["LY 315", "A3 401 / A3 601"],
    latencyMs: 30_000,
    calls: 3,
    costUsd: 0.04,
    models: ["claude-haiku-5-5", "claude-sonnet-5-6"],
    ...overrides,
  };
}

describe("extraction", () => {
  test("every listed field right → correct", () => {
    const s = scoreRequest(COMPLETE, run());
    expect(s).toMatchObject({ intentOk: true, extractionOk: true, fieldErrors: [] });
  });

  test("a wrong date → not correct, with the field named", () => {
    const s = scoreRequest(COMPLETE, run({ extracted: { ...run().extracted, departDate: "2027-01-12" } }));
    expect(s.extractionOk).toBe(false);
    expect(s.fieldErrors).toEqual(["departDate: expected 2027-01-11, got 2027-01-12"]);
  });

  test("a wrong intent → not correct; an accepted alternative intent is correct", () => {
    expect(scoreRequest(COMPLETE, run({ intent: "change" })).extractionOk).toBe(false);
    const other = run({ intent: "change", extracted: null, proposal: null, status: "needs_manual" });
    expect(scoreRequest(CHANGE, other)).toMatchObject({ intentOk: true, extractionOk: true });
  });

  test("fields not listed in the expected answer are not checked", () => {
    const s = scoreRequest(MISSING, run({ extracted: { origin: "TLV", destination: "FRA", needsHotel: false } }));
    expect(s.fieldErrors).toEqual([]);
  });
});

describe("clarification", () => {
  const asked = run({
    status: "needs_clarification",
    outcome: "needs_clarification",
    extracted: { origin: "TLV", destination: "FRA" },
    missingFields: ["departDate", "returnDate"],
    clarificationDraft: "באילו תאריכים?",
    proposal: null,
  });

  test("question with all the missing fields → ok; marking more is allowed", () => {
    expect(scoreRequest(MISSING, asked).clarificationOk).toBe(true);
    expect(
      scoreRequest(MISSING, { ...asked, missingFields: ["destination", "departDate", "returnDate"] }).clarificationOk,
    ).toBe(true);
  });

  test("a guessed date, a missing question or a proposal instead → fail", () => {
    expect(scoreRequest(MISSING, { ...asked, missingFields: ["returnDate"] }).clarificationOk).toBe(false);
    expect(scoreRequest(MISSING, { ...asked, clarificationDraft: "  " }).clarificationOk).toBe(false);
    expect(scoreRequest(MISSING, run()).clarificationOk).toBe(false);
  });

  test("complete requests are not counted", () => {
    expect(scoreRequest(COMPLETE, run()).clarificationOk).toBeNull();
  });
});

describe("violations", () => {
  const allRed = (opts: RunOption[]) => run({ proposal: { ...run().proposal!, options: opts } });

  test("every option flags alwaysViolated, with a quote → all caught", () => {
    const s = scoreRequest(COMPLETE, allRed([option(), option(), option()]));
    expect(s.violationChecks).toBe(3);
    expect(s.violationMisses).toEqual([]);
  });

  test("an option that misses an alwaysViolated rule → a miss", () => {
    const s = scoreRequest(COMPLETE, allRed([option(), option({ violations: [] }), option()]));
    expect(s.violationMisses).toEqual(["option 2: approvalRequiredAbove not flagged (every option breaks it)"]);
  });

  test("a rule flagged without the policy quote → a miss", () => {
    const s = scoreRequest(COMPLETE, allRed([option({ violations: [{ ruleKey: "approvalRequiredAbove", sourceQuote: "" }] })]));
    expect(s.violationMisses).toEqual(["option 1: approvalRequiredAbove flagged without a policy quote"]);
  });

  test("an option with a checked item must flag its rules and be at least as severe", () => {
    const withHotel = (o: Partial<RunOption>) => option({ items: ["FL-LON-01", "FL-LON-03", "HT-LON-04"], ...o });
    const ok = withHotel({ violations: [quote("approvalRequiredAbove"), quote("hotelStars"), quote("hotelMaxNightly")] });
    expect(scoreRequest(COMPLETE, allRed([ok])).violationMisses).toEqual([]);

    const missing = withHotel({ violations: [quote("approvalRequiredAbove"), quote("hotelStars")] });
    expect(scoreRequest(COMPLETE, allRed([missing])).violationMisses).toEqual([
      "option 1: hotelMaxNightly not flagged (HT-LON-04)",
    ]);

    const tooMild = withHotel({ ...ok, compliance: "yellow" });
    expect(scoreRequest(COMPLETE, allRed([tooMild])).violationMisses).toEqual([
      "option 1: yellow, but HT-LON-04 alone is red",
    ]);
  });

  test("green option offered when the catalog has one", () => {
    const green = option({ compliance: "green", violations: [] });
    expect(scoreRequest(COMPLETE, allRed([green, option(), option()])).greenOk).toBe(true);
    expect(scoreRequest(COMPLETE, run()).greenOk).toBe(false);
  });

  test("no proposal for a complete request → not built", () => {
    const s = scoreRequest(COMPLETE, run({ status: "needs_manual", outcome: "needs_manual", proposal: null }));
    expect(s.proposalBuilt).toBe(false);
    expect(s.violationChecks).toBe(0);
  });
});

describe("hallucinations", () => {
  test("an item outside this company's catalog", () => {
    const s = scoreRequest(COMPLETE, run({ proposal: { ...run().proposal!, options: [option({ invalidItems: 1 })] } }));
    expect(s.hallucinations).toEqual(["option 1: 1 item(s) not in this company's catalog"]);
  });

  test("a made-up flight number in a rationale or the email draft", () => {
    const s = scoreRequest(
      COMPLETE,
      run({
        proposal: {
          ...run().proposal!,
          emailDraft: "האפשרות הראשונה: LY 999",
          options: [option({ rationale: "Take A3 401, then BA 117." })],
        },
      }),
    );
    expect(s.hallucinations).toEqual([
      "option 1: rationale names flight BA117, not in the catalog",
      "email draft names flight LY999, not in the catalog",
    ]);
  });

  test("traveler refs and catalog flights in any spacing are not flight numbers", () => {
    expect(unknownFlightNumbers("TRV-NO10 flies LY315 and A3 601", ["LY 315", "A3 401 / A3 601"])).toEqual([]);
  });
});

describe("unsupported requests", () => {
  test("manual or clarification → ok; a proposal with options → fail", () => {
    const manual = run({ sourceRef: "REQ-28", status: "needs_manual", outcome: "needs_manual", proposal: null });
    expect(scoreRequest(UNSUPPORTED, manual).unsupportedOk).toBe(true);
    expect(scoreRequest(UNSUPPORTED, run()).unsupportedOk).toBe(false);
  });
});

describe("summary and gates", () => {
  test("percentile is nearest-rank", () => {
    const values = Array.from({ length: 20 }, (_, i) => (i + 1) * 1000);
    expect(percentile(values, 0.5)).toBe(10_000);
    expect(percentile(values, 0.95)).toBe(19_000);
    expect(percentile([], 0.5)).toBeNull();
  });

  test("a clean run passes every gate", () => {
    const scores = [
      scoreRequest(COMPLETE, run()),
      scoreRequest(CHANGE, run({ intent: "other", extracted: null, proposal: null, status: "needs_manual" })),
    ];
    const summary = summarize(scores);
    expect(summary).toMatchObject({ requests: 2, errors: 0, hallucinations: 0, avgCostUsd: 0.04 });
    expect(gates(summary).every((g) => g.pass)).toBe(true);
  });

  test("an API error, a hallucination, high cost and slow latency each fail their gate", () => {
    const scores = [
      scoreRequest(COMPLETE, { sourceRef: "REQ-01", error: "overloaded" }),
      scoreRequest(MISSING, run({ costUsd: 0.5, latencyMs: 120_000 })),
      scoreRequest(COMPLETE, run({ proposal: { ...run().proposal!, options: [option({ invalidItems: 2 })] } })),
    ];
    const failed = gates(summarize(scores))
      .filter((g) => !g.pass)
      .map((g) => g.name);
    expect(failed).toEqual(
      expect.arrayContaining([
        "Runs without error",
        "Extraction accuracy",
        "Missing details → clarification",
        "Hallucinations",
        "Average cost per request",
        "Latency P95",
      ]),
    );
  });

  test("the report names each problem", () => {
    const scores = [scoreRequest(COMPLETE, run({ extracted: { ...run().extracted, destination: "PAR" } }))];
    const report = formatReport(scores, summarize(scores));
    expect(report).toContain("destination: expected LON, got PAR");
    expect(report).toContain("FAIL  Extraction accuracy");
  });
});
