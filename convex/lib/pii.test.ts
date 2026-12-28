// PII scrubber and pseudonymization (spec.md §6.4, architecture.md §5.2).
// All numbers below are synthetic test values (public test cards, made-up IDs).
import { describe, expect, test } from "vitest";
import {
  CARD_PLACEHOLDER as CARD,
  ID_PLACEHOLDER as ID,
  PASSPORT_PLACEHOLDER as PASSPORT,
  israeliIdValid,
  luhnValid,
  pseudonymize,
  rehydrate,
  scrubPii,
} from "./pii";

describe("luhnValid / israeliIdValid", () => {
  test.each(["4111111111111111", "5555555555554444", "378282246310005", "4580458045804580"])(
    "valid card %s",
    (n) => expect(luhnValid(n)).toBe(true),
  );
  test("invalid card", () => expect(luhnValid("4111111111111112")).toBe(false));

  test.each(["123456782", "039337423", "000000018"])("valid ID %s", (n) => expect(israeliIdValid(n)).toBe(true));
  test.each(["123456789", "12345678", "1234567820"])("invalid ID %s", (n) => expect(israeliIdValid(n)).toBe(false));
});

describe("scrubPii: cards", () => {
  test.each([
    ["contiguous", "הכרטיס שלי 4111111111111111 לחיוב"],
    ["spaces", "card 4111 1111 1111 1111 please"],
    ["dashes", "Visa: 5555-5555-5555-4444."],
    ["Amex 4-6-5", "Amex 3782 822463 10005"],
    ["mixed separators", "4580 4580-4580 4580"],
  ])("removes a card (%s)", (_label, text) => {
    const r = scrubPii(text);
    expect(r.text).toContain(CARD);
    expect(r.text).not.toMatch(/\d{4}[ -]?\d{4}[ -]?\d{4}/);
    expect(r.removed).toEqual(["card"]);
  });

  test("keeps a 16-digit number that fails Luhn", () => {
    const r = scrubPii("מספר אסמכתא 4111111111111112");
    expect(r.text).toBe("מספר אסמכתא 4111111111111112");
    expect(r.removed).toEqual([]);
  });

  test("keeps an airline ticket number even when it passes Luhn", () => {
    expect(luhnValid("2202696447267")).toBe(true);
    const r = scrubPii("מספר כרטיס טיסה 220-2696447267");
    expect(r.text).toBe("מספר כרטיס טיסה 220-2696447267");
    expect(r.removed).toEqual([]);
  });

  test("removes labelled CVV and expiry when a card is present", () => {
    const r = scrubPii("כרטיס 4111 1111 1111 1111\nתוקף: 08/29\nCVV: 123");
    expect(r.text).not.toContain("08/29");
    expect(r.text).not.toContain("123");
    expect(r.removed).toEqual(["card"]);
  });

  test("removes unlabelled expiry and CVV right after the card", () => {
    const r = scrubPii("4111111111111111 12/28 737");
    expect(r.text).toBe(`${CARD} ${CARD} ${CARD}`);
  });

  test("keeps dates and CVV-like numbers when there is no card", () => {
    const text = "טיסה 12/1 בשעה 0630, חזרה 14/1. CVV? לא קשור. LY 101";
    expect(scrubPii(text)).toEqual({ text, removed: [] });
  });

  test("keeps a date on the line after the card", () => {
    const r = scrubPii("4111111111111111\nטיסה ב-12/1");
    expect(r.text).toBe(`${CARD}\nטיסה ב-12/1`);
  });
});

describe("scrubPii: passports", () => {
  test.each([
    ["Hebrew, 8 digits", "מספר דרכון 23456789 בתוקף", "מספר דרכון [PASSPORT_REMOVED] בתוקף"],
    ["Hebrew prefix", "הדרכון שלי: 23456789", "הדרכון שלי: [PASSPORT_REMOVED]"],
    ["English with No", "Passport No: X1234567", "Passport No: [PASSPORT_REMOVED]"],
    ["English with number", "my passport number is AB1234567.", "my passport number is [PASSPORT_REMOVED]."],
    ["pass no", "pass no. 34567890", "pass no. [PASSPORT_REMOVED]"],
  ])("removes a passport number (%s)", (_label, text, expected) => {
    const r = scrubPii(text);
    expect(r.text).toBe(expected);
    expect(r.removed).toEqual(["passport"]);
  });

  test("removes MRZ lines", () => {
    // TD3 passport MRZ: two lines of 44 characters
    const line1 = "P<ISRLEVI<<YOAV".padEnd(44, "<");
    const line2 = "23456789<4ISR8501013M3001015".padEnd(42, "<") + "04";
    const text = `סריקה:\n${line1}\n${line2}\nתודה`;
    const r = scrubPii(text);
    expect(r.text).toBe(`סריקה:\n${PASSPORT}\n${PASSPORT}\nתודה`);
    expect(r.removed).toEqual(["passport"]);
  });

  test("keeps the word passport without a number", () => {
    const text = "Does my passport need to be valid for 6 months? Flight LY 2517 on 12/1/2027.";
    expect(scrubPii(text)).toEqual({ text, removed: [] });
  });

  test("keeps a number far from the keyword", () => {
    const text = "צריך לבדוק את תוקף הדרכון לפני הטיסה לניו יורק, ההזמנה שלי היא בקוד 12345678";
    expect(scrubPii(text).removed).toEqual([]);
  });
});

describe("scrubPii: Israeli ID", () => {
  test.each([
    ["labelled", "ת״ז 123456782", `ת״ז ${ID}`],
    ["unlabelled", "מספר 039337423 לרישום", `מספר ${ID} לרישום`],
  ])("removes a valid ID (%s)", (_label, text, expected) => {
    const r = scrubPii(text);
    expect(r.text).toBe(expected);
    expect(r.removed).toEqual(["national_id"]);
  });

  test("keeps 9 digits with a wrong check digit", () => {
    expect(scrubPii("אסמכתא 123456789").removed).toEqual([]);
  });

  test("keeps a labelled landline that happens to pass the check digit", () => {
    expect(israeliIdValid("035550102")).toBe(true);
    const text = "טל: 035550102";
    expect(scrubPii(text)).toEqual({ text, removed: [] });
  });
});

describe("scrubPii: things that must stay", () => {
  test.each([
    ["mobile", "תתקשרו אליי 050-555-0111"],
    ["mobile contiguous", "נייד 0505550111"],
    ["international", "WhatsApp +972505550111"],
    ["office", "03-5550100"],
    ["flight numbers", "LY 101, A3 401 / A3 601, LH 690"],
    ["PNR", "הזמנה K7QX2M, PNR BP2W7K"],
    ["dates and times", "יציאה 11.1 ב-06:30, חזרה 14/1/2027 בערב"],
    ["prices", "עד 1,100 דולר, 3500 USD, ₪ 12,500"],
    ["invoice", "חשבונית PR-2026-11-0042"],
    ["airline ticket", "כרטיס 220-2696447260"],
  ])("%s", (_label, text) => {
    expect(scrubPii(text)).toEqual({ text, removed: [] });
  });

  test("reports each kind once, in a fixed order", () => {
    const r = scrubPii("ת״ז 123456782, דרכון 23456789, כרטיס 4111111111111111 ועוד 5555555555554444");
    expect(r.removed).toEqual(["card", "passport", "national_id"]);
    expect(r.text).not.toMatch(/\d{8,}/);
  });
});

describe("pseudonymize / rehydrate", () => {
  const nova = [
    { travelerRef: "TRV-NO10", displayName: "יואב לוי" },
    { travelerRef: "TRV-NO13", displayName: "מיכל אברהם" },
    { travelerRef: "TRV-NO17", displayName: "Daniel Rosen" },
  ];
  const galil = [
    { travelerRef: "TRV-GA27", displayName: "שי גבאי" },
    { travelerRef: "TRV-GA26", displayName: "אלי עמר" },
  ];

  test("replaces the sender's first name (signature)", () => {
    const r = pseudonymize("צריך טיסה ללונדון.\nתודה, יואב", nova, "TRV-NO10");
    expect(r.text).toBe("צריך טיסה ללונדון.\nתודה, TRV-NO10");
    expect(r.replacedRefs).toEqual(["TRV-NO10"]);
  });

  test("replaces full names of any traveler of the company", () => {
    const r = pseudonymize("אני ומיכל אברהם נוסעים", nova, "TRV-NO10");
    expect(r.text).toBe("אני ו-TRV-NO13 נוסעים");
  });

  test("keeps a Hebrew prefix letter", () => {
    expect(pseudonymize("תעבירו ליואב", nova, "TRV-NO10").text).toBe("תעבירו ל-TRV-NO10");
  });

  test("does not replace other travelers' first names (they may be common words)", () => {
    const text = "מיכל אמרה שזה בסדר";
    expect(pseudonymize(text, nova, "TRV-NO10").text).toBe(text);
  });

  test("English names, whole word only", () => {
    const r = pseudonymize("Thanks, Daniel. Danielle will join.", nova, "TRV-NO17");
    expect(r.text).toBe("Thanks, TRV-NO17. Danielle will join.");
  });

  test("short names never match inside words", () => {
    const r = pseudonymize("שימוש בשירות, משי ושיש. תודה, שי", galil, "TRV-GA27");
    expect(r.text).toBe("שימוש בשירות, משי ושיש. תודה, TRV-GA27");
  });

  test("a first name that is also a word is replaced only for the sender", () => {
    const text = "תשלחו אלי את ההצעה";
    expect(pseudonymize(text, galil, "TRV-GA27").text).toBe(text);
  });

  test("no sender: full names only", () => {
    expect(pseudonymize("תודה, יואב", nova).text).toBe("תודה, יואב");
    expect(pseudonymize("תודה, יואב לוי", nova).text).toBe("תודה, TRV-NO10");
  });

  test("another company's travelers are never used", () => {
    const text = "תודה, שי גבאי";
    expect(pseudonymize(text, nova, "TRV-NO10").text).toBe(text);
  });

  test("rehydrate puts display names back; unknown refs stay", () => {
    expect(rehydrate("שלום TRV-NO10, ההצעה ל-TRV-NO13 וגם TRV-GA27", nova)).toBe(
      "שלום יואב לוי, ההצעה ל-מיכל אברהם וגם TRV-GA27",
    );
  });

  test("round trip keeps the rest of the text", () => {
    const original = "היי, צריך טיסה ב-11.1. תודה, יואב";
    const { text } = pseudonymize(original, nova, "TRV-NO10");
    expect(rehydrate(text, nova)).toBe("היי, צריך טיסה ב-11.1. תודה, יואב לוי");
  });
});
