// Selection prompt and code-rendered email (architecture.md §3.3 layer 4, ADR-13, ADR-19).
import { describe, expect, test } from "vitest";
import type { Id } from "../_generated/dataModel";
import {
  buildSelectionPrompt,
  comboKey,
  CrossTenantPromptError,
  isHebrew,
  noAvailabilityDraft,
  renderEmail,
  type ProposalCandidate,
  type TripForSelection,
} from "./selection";
import { candidate, flight, hotel, NOVA, OTHER, POLICY, TRIP } from "./selection.fixtures";

const build = (candidates: ProposalCandidate[], companyId: Id<"companies"> = NOVA) =>
  buildSelectionPrompt({
    companyId,
    policy: POLICY,
    trip: TRIP,
    receivedDate: "2026-12-13",
    scrubbedText: "צריך טיסה ללונדון ב-11.1, חזרה ב-14.1. TRV-0001",
    candidates,
  });

const out1 = flight("FL-LON-01", "TLV", "LON", "2027-01-11T06:30+02:00", "2027-01-11T10:00+00:00", 435);
const out2 = flight("FL-LON-02", "TLV", "LON", "2027-01-11T09:00+02:00", "2027-01-11T14:00+00:00", 390, 1);
const back1 = flight("FL-LON-11", "LON", "TLV", "2027-01-14T18:00+00:00", "2027-01-15T01:00+02:00", 410);
const h1 = hotel("HT-LON-01", 174);
const corp = hotel("HT-CORP-NOVA-01", 285, NOVA);

describe("buildSelectionPrompt", () => {
  test("gives flights F-aliases and hotels H-aliases, once per item", () => {
    const { context, userContent } = build([
      candidate(out1, back1, h1, "green", 1600),
      candidate(out2, back1, h1, "yellow", 1500),
    ]);
    expect([...context.items.keys()]).toEqual(["F1", "F2", "H1", "F3"]);
    expect([...context.outbound]).toEqual(["F1", "F3"]);
    expect([...context.inbound]).toEqual(["F2"]);
    expect([...context.hotels]).toEqual(["H1"]);
    expect(context.candidates.has(comboKey("F1", "F2", "H1"))).toBe(true);
    expect(userContent).toContain("C1: F1 + F2 + H1 | green | total 1,600 USD | no violations");
    expect(userContent).toContain("Pick exactly 2 different option(s)");
  });

  test("the client's text is wrapped as data, at the end", () => {
    const { userContent } = build([candidate(out1, back1, h1, "green", 1600)]);
    expect(userContent.trimEnd().endsWith("</client_message>")).toBe(true);
  });

  test("asks for 3 options when there are more candidates", () => {
    const many = [h1, corp, hotel("HT-LON-02", 200), hotel("HT-LON-03", 210)].map((h, i) =>
      candidate(out1, back1, h, "green", 1500 + i),
    );
    expect(build(many).context.expectedCount).toBe(3);
  });

  test("the policy block holds the company's rules and source quotes", () => {
    const { policyBlock } = build([candidate(out1, back1, h1, "green", 1600)]);
    expect(policyBlock).toContain("version 3");
    expect(policyBlock).toContain('"defaultCabin":"economy"');
    expect(policyBlock).toContain('- defaultCabin: "מחלקת תיירים בלבד"');
  });

  test("this company's negotiated rate is allowed", () => {
    expect(() => build([candidate(out1, back1, corp, "green", 1700)])).not.toThrow();
  });

  test("another company's negotiated rate stops the prompt (layer 4)", () => {
    const foreign = hotel("HT-CORP-GALIL-01", 150, OTHER);
    expect(() => build([candidate(out1, back1, foreign, "green", 1400)])).toThrow(CrossTenantPromptError);
  });

  test("another company's policy stops the prompt", () => {
    expect(() => build([candidate(out1, back1, h1, "green", 1600)], OTHER)).toThrow(CrossTenantPromptError);
  });
});

describe("renderEmail", () => {
  const c = candidate(out1, back1, h1, "red", 1600, [{ ruleKey: "hotelStars", message: "מלון 3 כוכבים, הנוהל דורש 4–5." }]);

  test("fills each placeholder with database values only", () => {
    const email = renderEmail("היי,\nאלה האפשרויות:\n{{OPTION_1}}\nאיזו להזמין?", [c], 3, "he");
    expect(email).not.toContain("{{");
    expect(email).toContain("אפשרות 1: 🔴 חורגת מהנוהל, נדרש אישור מנהל");
    expect(email).toContain("✈️ הלוך: LY FL-LON-01, TLV→LON, 11.1 06:30 → 10:00 (ישירה, תיירים)");
    expect(email).toContain("🏨 מלון: Hotel HT-LON-01 (4★, City), 3 לילות");
    expect(email).toContain("סה״כ: 1,600 USD");
    expect(email).toContain("• מלון 3 כוכבים, הנוהל דורש 4–5.");
  });

  test("English drafts get English labels", () => {
    const email = renderEmail("Hi,\n{{OPTION_1}}", [c], 3, "en");
    expect(email).toContain("Option 1: 🔴 Outside policy, manager approval required");
    expect(email).toContain("(direct, economy)");
    expect(email).toContain("Total: 1,600 USD");
  });

  test("a connection shows the connection airport", () => {
    const email = renderEmail("{{OPTION_1}}", [candidate(out2, back1, h1, "green", 1500)], 3, "he");
    expect(email).toContain("(עצירה ב-ATH, תיירים)");
  });
});

describe("noAvailabilityDraft and language", () => {
  const trip: TripForSelection = { ...TRIP, destination: "BOS", departDate: "2027-01-17", returnDate: "2027-01-29" };

  test("is written in code, in the client's language, with no price", () => {
    expect(noAvailabilityDraft(trip, "he")).toContain("ל-BOS בתאריכים 17.1–29.1");
    expect(noAvailabilityDraft(trip, "en")).toContain("to BOS for 17.1–29.1");
  });

  test("isHebrew", () => {
    expect(isHebrew("צריך טיסה")).toBe(true);
    expect(isHebrew("Need a flight")).toBe(false);
  });
});
