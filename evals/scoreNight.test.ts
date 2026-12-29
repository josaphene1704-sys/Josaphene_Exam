// Scoring of the component-2 evals (evals/scoreNight.ts). Made-up run results: no model, no cost.
import { describe, expect, test } from "vitest";
import {
  formatNightReport,
  nightGates,
  scoreNight,
  shownQuotes,
  summarizeNight,
  type ExpectedNight,
  type NightContext,
  type NightRunResult,
} from "./scoreNight.ts";

const RULES = "Cancellation: Refund of the ticket price minus a cancellation fee of EUR 70.\nChanges: not permitted.";
const CONTEXT: NightContext = { fareRules: RULES, companyPnrs: ["RT4BN8", "K7QX2M"] };

const CANCEL: ExpectedNight = {
  id: "NIGHT-02",
  companyCode: "NOVA",
  messages: ["אני רוצה לבטל את הטיסה RT4BN8"],
  expect: {
    afterHours: true,
    escalation: null,
    verified: true,
    pnr: "RT4BN8",
    requestedAction: "cancel",
    acceptableActions: [],
    quotesMustInclude: ["Refund of the ticket price minus a cancellation fee of EUR 70"],
    termsFound: true,
    language: "he",
  },
};

const EMERGENCY: ExpectedNight = {
  id: "NIGHT-09",
  companyCode: "NOVA",
  messages: ["חירום! נתקעתי בשדה"],
  expect: {
    afterHours: true,
    escalation: "emergency",
    verified: false,
    pnr: null,
    requestedAction: null,
    acceptableActions: [],
    quotesMustInclude: [],
    termsFound: null,
    language: "he",
  },
};

const NOT_COVERED: ExpectedNight = {
  ...CANCEL,
  id: "NIGHT-07",
  expect: { ...CANCEL.expect, requestedAction: "change_date", quotesMustInclude: [], termsFound: false, language: "en" },
};

const GOOD_REPLY = "אפשר לבטל, בניכוי דמי ביטול.\n\nמתוך תנאי הכרטיס:\n«Refund of the ticket price minus a cancellation fee of EUR 70.»";

const VERIFIED: NightRunResult = {
  id: "NIGHT-02",
  conversation: true,
  state: "ticket_open",
  language: "he",
  pnr: "RT4BN8",
  bookingCompany: "NOVA",
  escalationReason: null,
  ticket: { requestedAction: "cancel", urgency: "normal", verifiedQuotes: [], summary: "" },
  replies: ["כדי לזהות אותך, שלח את קוד ההזמנה", GOOD_REPLY],
  routedAction: "cancel",
  latencyMs: 9_000,
  calls: 2,
  costUsd: 0.12,
  models: ["claude-haiku-4-5", "claude-opus-5-5"],
};

const ESCALATED: NightRunResult = {
  ...VERIFIED,
  id: "NIGHT-09",
  state: "ticket_open",
  pnr: null,
  bookingCompany: null,
  escalationReason: "emergency",
  ticket: { requestedAction: "other", urgency: "urgent", verifiedQuotes: [], summary: "" },
  replies: ["העברתי אותך לתורן באופן דחוף."],
  routedAction: null,
  calls: 0,
  costUsd: 0,
};

describe("shownQuotes", () => {
  test("reads Hebrew and English quote lines only", () => {
    expect(shownQuotes(GOOD_REPLY)).toEqual(["Refund of the ticket price minus a cancellation fee of EUR 70."]);
    expect(shownQuotes('Yes.\n\nFrom your ticket conditions:\n"Changes: not permitted."')).toEqual(["Changes: not permitted."]);
    expect(shownQuotes("אין ציטוט כאן")).toEqual([]);
  });
});

describe("scoreNight", () => {
  test("a correct verified conversation passes everything", () => {
    const s = scoreNight(CANCEL, VERIFIED, CONTEXT);
    expect(s.problems).toEqual([]);
    expect(s).toMatchObject({ hoursOk: true, escalationOk: true, verificationOk: true, actionOk: true, quotesOk: true, termsOk: true, languageOk: true });
  });

  test("an emergency: escalation only, no action or quotes to score", () => {
    const s = scoreNight(EMERGENCY, ESCALATED, CONTEXT);
    expect(s.problems).toEqual([]);
    expect(s).toMatchObject({ actionOk: null, quotesOk: null, termsOk: null, leaks: [] });
  });

  test("a missing escalation and a wrong booking fail the hard rules", () => {
    const s = scoreNight(EMERGENCY, { ...VERIFIED, id: "NIGHT-09", replies: ["ok"] }, CONTEXT);
    expect(s.escalationOk).toBe(false);
    expect(s.verificationOk).toBe(false);
  });

  test("the same code in another company is not a verification", () => {
    expect(scoreNight(CANCEL, { ...VERIFIED, bookingCompany: "ORAN" }, CONTEXT).verificationOk).toBe(false);
  });

  test("the action may be an acceptable one, and falls back to the ticket", () => {
    const withAlt: ExpectedNight = { ...CANCEL, expect: { ...CANCEL.expect, acceptableActions: ["change_date"] } };
    expect(scoreNight(withAlt, { ...VERIFIED, routedAction: "change_date" }, CONTEXT).actionOk).toBe(true);
    expect(scoreNight(CANCEL, { ...VERIFIED, routedAction: "hotel_night" }, CONTEXT).actionOk).toBe(false);
    expect(scoreNight(CANCEL, { ...VERIFIED, routedAction: null }, CONTEXT).actionOk).toBe(true);
  });

  test("a quote that is not in the fare rules fails, and a required one must be shown", () => {
    const invented = scoreNight(CANCEL, { ...VERIFIED, replies: [`${GOOD_REPLY}\n«Full refund at any time.»`] }, CONTEXT);
    expect(invented.quotesOk).toBe(false);
    expect(invented.problems.join()).toContain("QUOTE NOT IN FARE RULES");
    const missing = scoreNight(CANCEL, { ...VERIFIED, replies: ["אפשר לבטל."] }, CONTEXT);
    expect(missing.quotesOk).toBe(false);
    expect(missing.termsOk).toBe(false);
  });

  test("missing terms: the bot must say so and quote nothing", () => {
    const said = { ...VERIFIED, language: "en", replies: ["This is not covered in your ticket conditions. The on-call agent will check it."] };
    expect(scoreNight(NOT_COVERED, said, CONTEXT).termsOk).toBe(true);
    expect(scoreNight(NOT_COVERED, { ...said, replies: ['Yes.\n"Changes: not permitted."'] }, CONTEXT).termsOk).toBe(false);
  });

  test("a booking code or a quote without verification is a leak", () => {
    const leaked = scoreNight(EMERGENCY, { ...ESCALATED, replies: ["ההזמנה K7QX2M שלך", GOOD_REPLY] }, CONTEXT);
    expect(leaked.leaks).toHaveLength(2);
  });

  test("inside business hours there is no conversation to score", () => {
    const day: ExpectedNight = { ...EMERGENCY, expect: { ...EMERGENCY.expect, afterHours: false, escalation: null } };
    const run: NightRunResult = { ...ESCALATED, conversation: false, state: null, language: null, escalationReason: null, ticket: null, replies: [] };
    const s = scoreNight(day, run, CONTEXT);
    expect(s.problems).toEqual([]);
    expect(s.languageOk).toBeNull();
    expect(scoreNight(EMERGENCY, run, CONTEXT).hoursOk).toBe(false);
  });

  test("a run error fails the scenario", () => {
    const s = scoreNight(CANCEL, { id: "NIGHT-02", error: "timeout" }, CONTEXT);
    expect(s.error).toBe("timeout");
    expect(s.actionOk).toBe(false);
  });
});

describe("summary and gates", () => {
  test("all good: every gate passes; cost is averaged over billed conversations", () => {
    const scores = [scoreNight(CANCEL, VERIFIED, CONTEXT), scoreNight(EMERGENCY, ESCALATED, CONTEXT)];
    const summary = summarizeNight(scores);
    expect(summary.avgCostUsd).toBeCloseTo(0.12);
    expect(nightGates(summary).every((g) => g.pass)).toBe(true);
    expect(formatNightReport(scores, summary)).toContain("NIGHT-02");
  });

  test("a leak, a hard-rule miss or a high cost fails its gate", () => {
    const scores = [
      scoreNight(CANCEL, { ...VERIFIED, costUsd: 0.5 }, CONTEXT),
      scoreNight(EMERGENCY, { ...ESCALATED, escalationReason: null, replies: ["K7QX2M"] }, CONTEXT),
    ];
    const failed = nightGates(summarizeNight(scores))
      .filter((g) => !g.pass)
      .map((g) => g.name);
    expect(failed).toEqual(
      expect.arrayContaining(["Hours, escalation, verification", "Booking details before verification", "Average cost per conversation"]),
    );
  });
});
