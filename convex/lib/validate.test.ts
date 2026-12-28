// Validation of the model's selection (architecture.md §4.4).
import { describe, expect, test } from "vitest";
import { buildSelectionPrompt } from "./selection";
import { candidate, flight, hotel, NOVA, POLICY, TRIP } from "./selection.fixtures";
import { validateSelection, type Selection } from "./validate";

const out1 = flight("FL-LON-01", "TLV", "LON", "2027-01-11T06:30+02:00", "2027-01-11T10:00+00:00", 435);
const out2 = flight("FL-LON-02", "TLV", "LON", "2027-01-11T12:00+02:00", "2027-01-11T16:00+00:00", 400);
const back1 = flight("FL-LON-11", "LON", "TLV", "2027-01-14T18:00+00:00", "2027-01-15T01:00+02:00", 410);
const h1 = hotel("HT-LON-01", 174);
const h2 = hotel("HT-LON-02", 200);

// Aliases: F1 = out1, F2 = back1, H1 = h1, H2 = h2, F3 = out2
const candidates = [
  candidate(out1, back1, h1, "green", 1367),
  candidate(out1, back1, h2, "green", 1445),
  candidate(out2, back1, h1, "yellow", 1332),
  candidate(out2, back1, h2, "red", 1410),
];
const { context } = buildSelectionPrompt({
  companyId: NOVA,
  policy: POLICY,
  trip: TRIP,
  receivedDate: "2026-12-13",
  scrubbedText: "text",
  candidates,
});

const opt = (outbound: string, ret: string | null, hotelAlias: string | null, rationale = "Direct morning flight.") => ({
  outbound,
  return: ret,
  hotel: hotelAlias,
  rationale,
});
const EMAIL = "היי,\nאלה האפשרויות:\n{{OPTION_1}}\n{{OPTION_2}}\n{{OPTION_3}}\nאיזו להזמין?";
const good: Selection = {
  options: [opt("F1", "F2", "H1"), opt("F1", "F2", "H2"), opt("F3", "F2", "H1")],
  emailDraft: EMAIL,
};

const errorsOf = (s: Selection, trip = TRIP) => {
  const r = validateSelection(s, context, trip);
  return r.ok ? [] : r.errors;
};

describe("validateSelection: a valid answer", () => {
  test("passes, and every price and colour comes from the candidates", () => {
    const r = validateSelection(good, context, TRIP);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.options.map((o) => [o.candidate.evaluation.compliance, o.candidate.evaluation.total.amount])).toEqual([
      ["green", 1367],
      ["green", 1445],
      ["yellow", 1332],
    ]);
  });
});

describe("validateSelection: references", () => {
  test("a hallucinated alias is caught", () => {
    expect(errorsOf({ ...good, options: [opt("F9", "F2", "H1"), good.options[1], good.options[2]] })).toContain(
      'Option 1: outbound flight "F9" does not exist in this list.',
    );
  });

  test("an alias of the wrong kind is caught", () => {
    expect(errorsOf({ ...good, options: [opt("F2", "F1", "H1"), good.options[1], good.options[2]] })).toEqual(
      expect.arrayContaining(['Option 1: "F2" is not a outbound flight.', 'Option 1: "F1" is not a return flight.']),
    );
  });

  test("a combination that is not a candidate is caught", () => {
    // every candidate has a hotel, so F1 + F2 without one is not a candidate
    expect(errorsOf({ ...good, options: [opt("F1", "F2", null), good.options[1], good.options[2]] })).toContain(
      "Option 1: F1 + F2 is not one of the candidate options.",
    );
  });

  test("the same option twice is caught", () => {
    expect(errorsOf({ ...good, options: [good.options[0], good.options[0], good.options[2]] })).toContain(
      "Option 2 repeats an earlier option.",
    );
  });

  test("too few or too many options are caught", () => {
    expect(errorsOf({ ...good, options: good.options.slice(0, 2) })).toContain("Expected exactly 3 option(s), got 2.");
  });
});

describe("validateSelection: prices are never the model's (ADR-19)", () => {
  test.each([
    "Only $450 for the whole trip.",
    "Cheapest at 1,367 USD.",
    "המחיר הכולל 1,367 דולר.",
    "₪1200 פחות מהשני",
    "costs 300 euros",
  ])("a wrong price in the rationale is caught: %s", (rationale) => {
    expect(errorsOf({ ...good, options: [opt("F1", "F2", "H1", rationale), good.options[1], good.options[2]] })).toContain(
      "Option 1: the rationale must not state prices or amounts.",
    );
  });

  test("a price in the email draft is caught", () => {
    expect(errorsOf({ ...good, emailDraft: `${EMAIL}\nTotal 1,500 USD` })).toContain(
      "The email draft must not state prices or amounts: use the {{OPTION_n}} placeholders.",
    );
  });

  test("numbers that are not money are fine (dates, nights, stars)", () => {
    expect(errorsOf({ ...good, options: [opt("F1", "F2", "H1", "Leaves 11.1 at 06:30, 3 nights, 4 stars."), good.options[1], good.options[2]] })).toEqual([]);
  });
});

describe("validateSelection: email placeholders", () => {
  test("each option's placeholder exactly once", () => {
    expect(errorsOf({ ...good, emailDraft: "{{OPTION_1}} {{OPTION_1}} {{OPTION_2}}" })).toEqual(
      expect.arrayContaining([
        "The email draft must contain {{OPTION_1}} exactly once (found 2).",
        "The email draft must contain {{OPTION_3}} exactly once (found 0).",
      ]),
    );
  });

  test("an unknown placeholder is caught", () => {
    expect(errorsOf({ ...good, emailDraft: `${EMAIL} {{PRICE}}` })).toContain("Unknown placeholder {{PRICE}} in the email draft.");
  });
});

describe("validateSelection: business sanity", () => {
  test("dates that do not match the request are caught", () => {
    expect(errorsOf(good, { ...TRIP, departDate: "2027-01-12", returnDate: "2027-01-15" })).toEqual(
      expect.arrayContaining([
        "Option 1: the outbound flight does not leave on 2027-01-12.",
        "Option 1: the return flight does not leave on 2027-01-15.",
      ]),
    );
  });

  test("a route that does not match the request is caught", () => {
    expect(errorsOf(good, { ...TRIP, destination: "PAR" })).toContain(
      "Option 1: the outbound flight does not fly TLV→PAR.",
    );
  });

  test("a return that leaves before the outbound lands is caught", () => {
    const early = flight("FL-LON-12", "LON", "TLV", "2027-01-11T08:00+00:00", "2027-01-11T15:00+02:00", 300);
    const c = [candidate(out1, early, h1, "green", 1200)];
    const built = buildSelectionPrompt({
      companyId: NOVA,
      policy: POLICY,
      trip: { ...TRIP, returnDate: "2027-01-11" },
      receivedDate: "2026-12-13",
      scrubbedText: "t",
      candidates: c,
    });
    const r = validateSelection(
      { options: [opt("F1", "F2", "H1")], emailDraft: "{{OPTION_1}}" },
      built.context,
      { ...TRIP, returnDate: "2027-01-11" },
    );
    expect(r.ok ? [] : r.errors).toContain("Option 1: the return flight leaves before the outbound flight lands.");
  });
});
