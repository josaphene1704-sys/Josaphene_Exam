// Date resolution in code (spec.md risk R2): expressions from the model → yyyy-mm-dd.
import { describe, expect, test } from "vitest";
import { localDay, resolveDate, resolveTrip, type DateExpr, type Extraction } from "./dates";

const expr = (partial: Partial<DateExpr> & Pick<DateExpr, "kind">): DateExpr => ({
  day: null,
  month: null,
  year: null,
  days: null,
  weekday: null,
  nights: null,
  ...partial,
});
const abs = (day: number, month: number, year: number | null = null) => expr({ kind: "absolute", day, month, year });
const unclear = expr({ kind: "unclear" });
const none = expr({ kind: "not_mentioned" });

// REQ-01 was received 2026-12-13 09:12 Israel time (a Sunday)
const REQ01_AT = Date.parse("2026-12-13T09:12:00+02:00");

describe("localDay", () => {
  test("uses Israel time: 23:30 UTC is already the next day", () => {
    expect(localDay(Date.parse("2026-12-19T23:30:00Z"))).toEqual({ date: "2026-12-20", weekday: "sunday" });
    expect(localDay(Date.parse("2026-12-19T21:30:00Z"))).toEqual({ date: "2026-12-19", weekday: "saturday" });
  });
});

describe("resolveDate", () => {
  test("day and month without a year: the next time that day comes", () => {
    expect(resolveDate(abs(11, 1), "2026-12-13")).toBe("2027-01-11"); // "11.1" in December
    expect(resolveDate(abs(20, 12), "2026-12-13")).toBe("2026-12-20");
    expect(resolveDate(abs(13, 12), "2026-12-13")).toBe("2026-12-13"); // the same day counts
  });

  test("a written year is used as is", () => {
    expect(resolveDate(abs(18, 1, 2027), "2026-12-13")).toBe("2027-01-18");
  });

  test("a day that does not exist is not a date", () => {
    expect(resolveDate(abs(31, 2), "2026-12-13")).toBeNull();
    expect(resolveDate(abs(1, 13), "2026-12-13")).toBeNull();
    expect(resolveDate(expr({ kind: "absolute", month: 1 }), "2026-12-13")).toBeNull();
  });

  test("29 February only in a leap year", () => {
    expect(resolveDate(abs(29, 2), "2027-03-01")).toBe("2028-02-29");
  });

  test("relative days from the received day", () => {
    expect(resolveDate(expr({ kind: "relative_days", days: 1 }), "2026-12-19")).toBe("2026-12-20");
    expect(resolveDate(expr({ kind: "relative_days", days: 15 }), "2026-12-20")).toBe("2027-01-04");
    expect(resolveDate(expr({ kind: "relative_days", days: -1 }), "2026-12-20")).toBeNull();
  });

  test("a weekday is the next one strictly after the received day", () => {
    // 2026-12-13 is a Sunday
    expect(resolveDate(expr({ kind: "weekday", weekday: "tuesday" }), "2026-12-13")).toBe("2026-12-15");
    expect(resolveDate(expr({ kind: "weekday", weekday: "sunday" }), "2026-12-13")).toBe("2026-12-20");
  });

  test("a return weekday counts from the departure, not from the received day", () => {
    // REQ-02: received Mon 14 Dec, "Tuesday 12/1 ... back on Thursday" → Thursday 14 Jan
    expect(resolveDate(expr({ kind: "weekday", weekday: "thursday" }), "2026-12-14", "2027-01-12")).toBe("2027-01-14");
    expect(resolveDate(expr({ kind: "weekday", weekday: "thursday" }), "2026-12-14", null)).toBeNull();
  });

  test("nights after the departure", () => {
    expect(resolveDate(expr({ kind: "nights_after_depart", nights: 3 }), "2026-12-13", "2027-01-11")).toBe("2027-01-14");
    expect(resolveDate(expr({ kind: "nights_after_depart", nights: 3 }), "2026-12-13", null)).toBeNull();
  });

  test("unclear and not mentioned are never guessed", () => {
    expect(resolveDate(unclear, "2026-12-13")).toBeNull();
    expect(resolveDate(none, "2026-12-13")).toBeNull();
  });
});

const extraction = (partial: Partial<Extraction> = {}): Extraction => ({
  origin: null,
  destination: "LON",
  departDate: abs(11, 1),
  departTimePreference: "morning",
  returnDate: abs(14, 1),
  travelerCount: 1,
  needsHotel: true,
  hotelPreference: "City",
  referencesPastTrip: false,
  notes: null,
  ...partial,
});

describe("resolveTrip", () => {
  test("REQ-01: complete request, origin defaults to TLV", () => {
    const { trip, missingFields } = resolveTrip(extraction(), REQ01_AT);
    expect(missingFields).toEqual([]);
    expect(trip).toEqual({
      origin: "TLV",
      destination: "LON",
      departDate: "2027-01-11",
      returnDate: "2027-01-14",
      departTimePreference: "morning",
      travelerCount: 1,
      needsHotel: true,
      hotelPreference: "City",
      referencesPastTrip: false,
    });
  });

  test("REQ-10: no return date → returnDate missing, the rest kept", () => {
    const { trip, missingFields } = resolveTrip(
      extraction({ destination: "MUC", departDate: abs(26, 1), returnDate: none }),
      Date.parse("2026-12-14T12:00:00+02:00"),
    );
    expect(missingFields).toEqual(["returnDate"]);
    expect(trip).toMatchObject({ destination: "MUC", departDate: "2027-01-26" });
    expect(trip.returnDate).toBeUndefined();
  });

  test("REQ-12: no city and no dates → all three missing", () => {
    const { missingFields } = resolveTrip(
      extraction({ destination: null, departDate: unclear, returnDate: unclear }),
      REQ01_AT,
    );
    expect(missingFields).toEqual(["destination", "departDate", "returnDate"]);
  });

  test("a destination that is not an IATA city code counts as missing", () => {
    expect(resolveTrip(extraction({ destination: "Germany" }), REQ01_AT).missingFields).toEqual(["destination"]);
    expect(resolveTrip(extraction({ destination: " lon " }), REQ01_AT).trip.destination).toBe("LON");
  });

  test("a return before the departure is not trusted", () => {
    const { missingFields } = resolveTrip(extraction({ departDate: abs(14, 1, 2027), returnDate: abs(11, 1, 2027) }), REQ01_AT);
    expect(missingFields).toEqual(["returnDate"]);
  });

  test("a trip over the new year: return date rolls to January", () => {
    const { trip } = resolveTrip(
      extraction({ departDate: abs(30, 12), returnDate: abs(2, 1) }),
      Date.parse("2026-12-20T10:00:00+02:00"),
    );
    expect([trip.departDate, trip.returnDate]).toEqual(["2026-12-30", "2027-01-02"]);
  });

  test("REQ-02: 'Tuesday 12/1, back on Thursday' → 12 and 14 January", () => {
    const { trip, missingFields } = resolveTrip(
      extraction({ destination: "BER", departDate: abs(12, 1), returnDate: expr({ kind: "weekday", weekday: "thursday" }) }),
      Date.parse("2026-12-14T22:47:00+02:00"),
    );
    expect(missingFields).toEqual([]);
    expect([trip.departDate, trip.returnDate]).toEqual(["2027-01-12", "2027-01-14"]);
  });

  test("N nights gives the return date", () => {
    const { trip, missingFields } = resolveTrip(
      extraction({ returnDate: expr({ kind: "nights_after_depart", nights: 3 }) }),
      REQ01_AT,
    );
    expect(missingFields).toEqual([]);
    expect(trip.returnDate).toBe("2027-01-14");
  });

  test("REQ-21: 'tomorrow or the day after, one night' → departure unclear, return unknown", () => {
    const { missingFields } = resolveTrip(
      extraction({ departDate: unclear, returnDate: expr({ kind: "nights_after_depart", nights: 1 }) }),
      Date.parse("2026-12-19T21:30:00+02:00"),
    );
    expect(missingFields).toEqual(["departDate", "returnDate"]);
  });

  test("traveler count defaults to 1; empty texts are dropped", () => {
    const { trip } = resolveTrip(
      extraction({ travelerCount: null, notes: "  ", hotelPreference: null, origin: "tlv" }),
      REQ01_AT,
    );
    expect(trip.travelerCount).toBe(1);
    expect(trip.origin).toBe("TLV");
    expect(trip.notes).toBeUndefined();
    expect(trip.hotelPreference).toBeUndefined();
  });
});
