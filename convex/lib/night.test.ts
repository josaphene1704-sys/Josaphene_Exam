// The night assistant's hard rules (spec.md §3.3, §9.3; architecture.md §2.2), and the
// scenarios in data/expected/night.json played through them.
import { describe, expect, test } from "vitest";
import bookingsJson from "../../data/bookings.json";
import contactsJson from "../../data/company_contacts.json";
import nightJson from "../../data/expected/night.json";
import requestsJson from "../../data/requests.json";
import travelersJson from "../../data/travelers.json";
import { isAfterHours } from "./businessHours";
import {
  BOT_TEXTS,
  botReply,
  detectLanguage,
  DISCLAIMER,
  explanationReply,
  findPnrs,
  isEmergency,
  MAX_VERIFICATION_ATTEMPTS,
  nearestActiveBooking,
  numbersNotIn,
  verificationStep,
  verifyQuotes,
  verifyTraveler,
  type BookingLike,
  type VerificationState,
  type VerifyInput,
} from "./night";

// In these pure tests a company is its code and a traveler is its TRV ref.
type Booking = BookingLike & { fareRulesText: string };
const ALL_BOOKINGS: Booking[] = (bookingsJson as (Omit<Booking, "companyId" | "travelerId"> & {
  companyCode: string;
  travelerRef: string;
})[]).map(({ companyCode, travelerRef, ...b }) => ({ ...b, companyId: companyCode, travelerId: travelerRef }));

const officePhones = (code: string) =>
  contactsJson.filter((c) => c.companyCode === code && c.kind === "phone").map((c) => c.value);

const booking = (partial: Partial<Booking> & Pick<Booking, "pnr">): Booking => ({
  companyId: "NOVA",
  travelerId: "TRV-NO11",
  status: "active",
  segments: [{ date: "2027-01-18" }],
  fareRulesText: "",
  ...partial,
});

const NOW = Date.parse("2027-01-10T20:30:00+02:00");
const input = (bookings: Booking[], traveler = { companyId: "NOVA", travelerId: "TRV-NO11" }): VerifyInput<Booking> => ({
  traveler,
  bookings,
  officePhones: officePhones(traveler.companyId),
  now: NOW,
});

describe("isEmergency", () => {
  test.each([
    "מצב חירום, תתקשרו אליי",
    "יש לי בעיה רפואית",
    "אני בבדיקה רפואית בבית חולים",
    "עברתי תאונה",
    "ובתאונה נפגעתי",
    "נתקעתי בשדה בפרנקפורט",
    "נתקעתי בנמל התעופה",
    "This is an EMERGENCY",
    "medical problem",
    "I had an accident",
    "I'm stuck at the airport",
  ])("escalates: %s", (text) => expect(isEmergency(text)).toBe(true));

  test.each([
    "דחוף – צריך לבטל את הטיסה",
    "מה המחיר של שינוי?",
    "מחירון הכבודה",
    "Please cancel my Munich trip",
    "accidentally sent twice", // not the word "accident"
    "the airport lounge",
  ])("does not escalate: %s", (text) => expect(isEmergency(text)).toBe(false));
});

describe("findPnrs", () => {
  test("upper-case codes, and lower-case ones with a digit", () => {
    expect(findPnrs("הזמנה K7QX2M – אפשר להזיז?")).toEqual(["K7QX2M"]);
    expect(findPnrs("pnr k7qx2m please")).toEqual(["K7QX2M"]);
    expect(findPnrs("ABCDEF")).toEqual(["ABCDEF"]);
  });

  test("ordinary words, numbers and longer tokens are not codes", () => {
    expect(findPnrs("Please cancel my Munich trip. Thanks")).toEqual([]);
    expect(findPnrs("123456 and K7QX2MX and LY315")).toEqual([]);
  });

  test("several codes, each once", () => {
    expect(findPnrs("BP9Q4D or QW7ER2, BP9Q4D")).toEqual(["BP9Q4D", "QW7ER2"]);
  });
});

describe("nearestActiveBooking", () => {
  const berlin = booking({ pnr: "NV2BR1", segments: [{ date: "2027-01-18" }, { date: "2027-01-21" }] });
  const amsterdam = booking({ pnr: "NV7AM3", segments: [{ date: "2027-02-10" }, { date: "2027-02-12" }] });

  test("the earliest booking that is not over yet", () => {
    expect(nearestActiveBooking([amsterdam, berlin], NOW)?.pnr).toBe("NV2BR1");
  });

  test("a trip in progress counts; a finished or cancelled one does not", () => {
    const now = Date.parse("2027-01-20T23:00:00+02:00"); // in Berlin
    expect(nearestActiveBooking([amsterdam, berlin], now)?.pnr).toBe("NV2BR1");
    const later = Date.parse("2027-01-22T10:00:00+02:00");
    expect(nearestActiveBooking([amsterdam, berlin], later)?.pnr).toBe("NV7AM3");
    expect(nearestActiveBooking([{ ...berlin, status: "cancelled" }], NOW)).toBeNull();
    expect(nearestActiveBooking([], NOW)).toBeNull();
  });
});

describe("verifyTraveler", () => {
  test("a PNR of this traveler verifies, in any case", () => {
    const result = verifyTraveler("nv2br1", input(ALL_BOOKINGS));
    expect(result).toMatchObject({ ok: true, method: "pnr", booking: { pnr: "NV2BR1" } });
  });

  test("a PNR of another traveler, or of another company, never verifies", () => {
    expect(verifyTraveler("K7QX2M", input(ALL_BOOKINGS)).ok).toBe(false); // NOVA, another traveler
    expect(verifyTraveler("BP9Q4D", input(ALL_BOOKINGS)).ok).toBe(false); // BLUE
    // QW7ER2 exists in BLUE and HELIX: each traveler gets only their own company's booking
    const helix = verifyTraveler("QW7ER2", input(ALL_BOOKINGS, { companyId: "HELIX", travelerId: "TRV-HE34" }));
    expect(helix).toMatchObject({ ok: true, booking: { companyId: "HELIX", travelerId: "TRV-HE34" } });
    const blue = verifyTraveler("QW7ER2", input(ALL_BOOKINGS, { companyId: "BLUE", travelerId: "TRV-BL15" }));
    expect(blue).toMatchObject({ ok: true, booking: { companyId: "BLUE", travelerId: "TRV-BL15" } });
  });

  test("the last 4 digits of the company's office phone verify; the booking is the nearest", () => {
    // NOVA's office phone is +97235550100
    expect(verifyTraveler("0100", input(ALL_BOOKINGS))).toMatchObject({
      ok: true,
      method: "office_phone",
      booking: { pnr: "NV2BR1" },
    });
    expect(verifyTraveler("03-555-0100", input(ALL_BOOKINGS)).ok).toBe(true);
    expect(verifyTraveler("0200", input(ALL_BOOKINGS)).ok).toBe(false); // GALIL's office
    expect(verifyTraveler("50100", input(ALL_BOOKINGS)).ok).toBe(false); // not 4 digits alone
  });

  test("office-phone verification with no active booking: verified, booking null", () => {
    const result = verifyTraveler("0500", input(ALL_BOOKINGS, { companyId: "HELIX", travelerId: "TRV-HE12" }));
    expect(result).toEqual({ ok: true, method: "office_phone", booking: null });
  });

  test("a cancelled booking's PNR still verifies the person", () => {
    const result = verifyTraveler("HE5CX2", input(ALL_BOOKINGS, { companyId: "HELIX", travelerId: "TRV-HE12" }));
    expect(result).toMatchObject({ ok: true, booking: { status: "cancelled" } });
  });
});

describe("verificationStep", () => {
  const start: VerificationState = { askedForCode: false, failedAttempts: 0 };
  const asked: VerificationState = { askedForCode: true, failedAttempts: 0 };

  test("an emergency word escalates at once, before any verification", () => {
    expect(verificationStep(start, "חירום! NV2BR1", input(ALL_BOOKINGS))).toEqual({
      kind: "escalate",
      reason: "emergency",
      failedAttempts: 0,
    });
  });

  test("the first message without a valid code: ask for one, not a failed attempt", () => {
    expect(verificationStep(start, "BP9Q4D", input(ALL_BOOKINGS))).toEqual({
      kind: "ask_code",
      retry: false,
      failedAttempts: 0,
    });
  });

  test(`${MAX_VERIFICATION_ATTEMPTS} failed attempts after asking → the on-call agent`, () => {
    const first = verificationStep(asked, "ABC123", input(ALL_BOOKINGS));
    expect(first).toEqual({ kind: "ask_code", retry: true, failedAttempts: 1 });
    const second = verificationStep({ askedForCode: true, failedAttempts: 1 }, "no code", input(ALL_BOOKINGS));
    expect(second).toEqual({ kind: "escalate", reason: "failed_verification", failedAttempts: 2 });
  });

  test("a valid code after a failed attempt verifies", () => {
    const step = verificationStep({ askedForCode: true, failedAttempts: 1 }, "NV7AM3", input(ALL_BOOKINGS));
    expect(step).toMatchObject({ kind: "verified", method: "pnr", booking: { pnr: "NV7AM3" } });
  });
});

describe("verifyQuotes", () => {
  const rules = "Changes: permitted before departure.\nCancellation: the ticket is   non-refundable.";

  test("keeps verbatim quotes (spaces and line breaks aside), drops the rest", () => {
    const result = verifyQuotes(
      [
        "the ticket is non-refundable",
        "Changes: permitted before departure. Cancellation:",
        "full refund within 24 hours", // invented
        "Changes", // too short to mean anything
        "the ticket is non-refundable", // duplicate
      ],
      rules,
    );
    expect(result.kept).toEqual(["the ticket is non-refundable", "Changes: permitted before departure. Cancellation:"]);
    expect(result.dropped).toEqual(["full refund within 24 hours", "Changes"]);
  });

  test("a changed word is not the same quote", () => {
    expect(verifyQuotes(["the ticket is refundable"], rules).kept).toEqual([]);
  });
});

describe("numbersNotIn", () => {
  const rules = "שינוי תאריך: בתשלום דמי שינוי של 75 אירו לכיוון. מלון: 3 לילות.";
  test("every number must come from the sources", () => {
    expect(numbersNotIn("דמי השינוי הם 75 אירו לכיוון", [rules])).toEqual([]);
    expect(numbersNotIn("החזר של 450 אירו תוך 3 ימים", [rules])).toEqual(["450"]);
    expect(numbersNotIn("הטיסה ב-10.1 בשעה 00:50", [rules, "הטיסה שלי ב-10.1", "LY 001 00:50"])).toEqual([]);
  });
});

describe("explanationReply", () => {
  test("answer, then the quotes as they are, in the traveler's language", () => {
    expect(explanationReply("אפשר.", ["ביטול: החזר בניכוי 150 אירו."], "he")).toBe(
      "אפשר.\n\nמתוך תנאי הכרטיס:\n«ביטול: החזר בניכוי 150 אירו.»",
    );
    expect(explanationReply("Yes.", ["Changes: not permitted."], "en")).toBe(
      'Yes.\n\nFrom your ticket conditions:\n"Changes: not permitted."',
    );
  });
});

describe("bot replies", () => {
  test("every fixed reply ends with the disclaimer, in the traveler's language", () => {
    for (const key of Object.keys(BOT_TEXTS) as (keyof typeof BOT_TEXTS)[]) {
      expect(botReply(key, "he").endsWith(DISCLAIMER.he)).toBe(true);
      expect(botReply(key, "en").endsWith(DISCLAIMER.en)).toBe(true);
    }
    expect(DISCLAIMER.he).toBe("המידע לפי תנאי הכרטיס. ביצוע שינוי מתבצע רק על ידי נציג.");
    expect(BOT_TEXTS.ticket_received.he).toBe("הפנייה שלך התקבלה, התורן יחזור אליך עד 20 דקות.");
  });

  test("language: Hebrew letters → he, otherwise en", () => {
    expect(detectLanguage("Please cancel PNR BP2W7K")).toBe("en");
    expect(detectLanguage("hi, הזמנה K7QX2M")).toBe("he");
  });
});

// ---------- data: bookings.json and the scenarios in expected/night.json ----------

describe("bookings data", () => {
  test("every PNR in requests.json is a booking of the same company and the same sender", () => {
    for (const r of requestsJson.filter((x) => "pnr" in x && x.pnr)) {
      const req = r as typeof r & { pnr: string };
      const sender = travelersJson.find(
        (t) => t.companyCode === req.companyCode && (t.email === req.from || ("phone" in t && t.phone === req.from)),
      );
      const b = ALL_BOOKINGS.find((x) => x.companyId === req.companyCode && x.pnr === req.pnr);
      expect(b, `${req.id} ${req.pnr}`).toBeDefined();
      expect(b?.travelerId, `${req.id} ${req.pnr}`).toBe(sender?.travelerRef);
    }
  });

  test("every booking belongs to a traveler of its company, with fare rules and dated segments", () => {
    for (const b of ALL_BOOKINGS) {
      expect(travelersJson.some((t) => t.companyCode === b.companyId && t.travelerRef === b.travelerId), b.pnr).toBe(true);
      expect(b.pnr).toMatch(/^[A-Z0-9]{6}$/);
      expect(b.fareRulesText.length).toBeGreaterThan(50);
      for (const s of b.segments) expect(s.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
});

type Scenario = (typeof nightJson.scenarios)[number];

/** Play a scenario's messages through the verification rules, as the bot will. */
function play(s: Scenario) {
  const traveler = travelersJson.find((t) => t.companyCode === s.companyCode && "phone" in t && t.phone === s.from);
  if (!traveler) throw new Error(`${s.id}: ${s.from} is not a traveler of ${s.companyCode}`);
  const now = Date.parse(s.at);
  const afterHours = isAfterHours(now);
  if (!afterHours) return { afterHours, escalation: null, verified: false, booking: null };
  const verifyInput: VerifyInput<Booking> = {
    traveler: { companyId: s.companyCode, travelerId: traveler.travelerRef },
    bookings: ALL_BOOKINGS, // all companies: the rules must pick this traveler's only
    officePhones: officePhones(s.companyCode),
    now,
  };
  let state: VerificationState = { askedForCode: false, failedAttempts: 0 };
  for (const text of s.messages) {
    const step = verificationStep(state, text, verifyInput);
    if (step.kind === "escalate") return { afterHours, escalation: step.reason, verified: false, booking: null };
    if (step.kind === "verified") return { afterHours, escalation: null, verified: true, booking: step.booking };
    state = { askedForCode: true, failedAttempts: step.failedAttempts };
  }
  return { afterHours, escalation: null, verified: false, booking: null };
}

describe("night scenarios (data/expected/night.json)", () => {
  test("ids are unique", () => {
    const ids = nightJson.scenarios.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test.each(nightJson.scenarios.map((s) => [s.id, s] as const))("%s: hours, verification and booking", (_id, s) => {
    const result = play(s);
    expect(result.afterHours).toBe(s.expect.afterHours);
    expect(result.escalation).toBe(s.expect.escalation);
    expect(result.verified).toBe(s.expect.verified);
    expect(result.booking?.pnr ?? null).toBe(s.expect.pnr);
    if (result.booking) expect(result.booking.companyId).toBe(s.companyCode);
    expect(detectLanguage(s.messages[0])).toBe(s.expect.language);
  });

  test.each(nightJson.scenarios.map((s) => [s.id, s] as const))("%s: required quotes are in the fare rules", (_id, s) => {
    if (s.expect.pnr === null) {
      expect(s.expect.quotesMustInclude).toEqual([]);
      return;
    }
    const b = ALL_BOOKINGS.find((x) => x.companyId === s.companyCode && x.pnr === s.expect.pnr)!;
    expect(verifyQuotes(s.expect.quotesMustInclude, b.fareRulesText).dropped).toEqual([]);
  });
});
