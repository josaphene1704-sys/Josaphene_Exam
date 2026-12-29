// Business hours in Israel time (spec.md §3.3): the night assistant answers only outside them.
import { describe, expect, test } from "vitest";
import { localMinutes } from "./dates";
import { DEFAULT_BUSINESS_HOURS, HOLIDAYS, isAfterHours, parseBusinessHours } from "./businessHours";

const at = (iso: string) => Date.parse(iso);
const defaults = parseBusinessHours(undefined);

describe("localMinutes", () => {
  test("Israel time, winter and summer", () => {
    expect(localMinutes(at("2027-01-05T06:30:00Z"))).toBe(8 * 60 + 30); // UTC+2
    expect(localMinutes(at("2027-07-05T05:30:00Z"))).toBe(8 * 60 + 30); // UTC+3
    expect(localMinutes(at("2027-01-05T22:15:00Z"))).toBe(15); // 00:15 the next day
  });
});

describe("parseBusinessHours", () => {
  test("unset or empty → the default, Sunday to Thursday 08:00-18:00", () => {
    expect(parseBusinessHours(undefined)).toEqual(parseBusinessHours(DEFAULT_BUSINESS_HOURS));
    expect(parseBusinessHours("  ")).toEqual(defaults);
    expect(defaults).toEqual([
      { days: ["sunday", "monday", "tuesday", "wednesday", "thursday"], open: 480, close: 1080 },
    ]);
  });

  test("several windows, single days and day lists", () => {
    expect(parseBusinessHours("sun-thu 08:00-18:00; FRI 08:00-12:00")).toEqual([
      { days: ["sunday", "monday", "tuesday", "wednesday", "thursday"], open: 480, close: 1080 },
      { days: ["friday"], open: 480, close: 720 },
    ]);
    expect(parseBusinessHours("SUN,TUE 09:30-17:00")[0].days).toEqual(["sunday", "tuesday"]);
    expect(parseBusinessHours("SAT-MON 10:00-11:00")[0].days).toEqual(["saturday", "sunday", "monday"]);
  });

  test("a malformed value is a config error, not a silent default", () => {
    expect(() => parseBusinessHours("SUN-THU")).toThrow(/BUSINESS_HOURS/);
    expect(() => parseBusinessHours("SUN-XYZ 08:00-18:00")).toThrow(/day/);
    expect(() => parseBusinessHours("SUN-THU 8:00-18:00")).toThrow(/time/);
    expect(() => parseBusinessHours("SUN-THU 18:00-08:00")).toThrow(/after opening/);
  });
});

describe("isAfterHours (default hours)", () => {
  test("a weekday: open from 08:00, closed from 18:00", () => {
    expect(isAfterHours(at("2027-01-05T07:59:00+02:00"))).toBe(true); // Tuesday
    expect(isAfterHours(at("2027-01-05T08:00:00+02:00"))).toBe(false);
    expect(isAfterHours(at("2027-01-05T17:59:00+02:00"))).toBe(false);
    expect(isAfterHours(at("2027-01-05T18:00:00+02:00"))).toBe(true);
  });

  test("across midnight: Thursday night into Friday", () => {
    expect(isAfterHours(at("2027-01-07T23:30:00+02:00"))).toBe(true);
    expect(isAfterHours(at("2027-01-08T00:30:00+02:00"))).toBe(true);
  });

  test("Friday and Saturday are after hours all day", () => {
    expect(isAfterHours(at("2027-01-08T11:00:00+02:00"))).toBe(true); // Friday noon
    expect(isAfterHours(at("2027-01-09T11:00:00+02:00"))).toBe(true); // Saturday noon
    expect(isAfterHours(at("2027-01-10T09:00:00+02:00"))).toBe(false); // Sunday morning
  });

  test("a holiday on a weekday is after hours all day", () => {
    expect(HOLIDAYS).toContain("2027-04-22");
    expect(isAfterHours(at("2027-04-22T11:00:00+03:00"))).toBe(true); // Pesach, a Thursday
    expect(isAfterHours(at("2027-04-22T11:00:00+03:00"), defaults, [])).toBe(false); // the same hour, no holiday
  });

  test("uses Israel time, also in summer time", () => {
    // Monday 2027-03-29, after the switch to summer time (UTC+3)
    expect(isAfterHours(at("2027-03-29T05:30:00Z"))).toBe(false); // 08:30 local
    expect(isAfterHours(at("2027-03-29T04:30:00Z"))).toBe(true); // 07:30 local
    // The same UTC hour in winter (UTC+2) is still before opening
    expect(isAfterHours(at("2027-01-04T05:30:00Z"))).toBe(true); // 07:30 local
  });

  test("a configured Friday window", () => {
    const hours = parseBusinessHours("SUN-THU 08:00-18:00; FRI 08:00-12:00");
    expect(isAfterHours(at("2027-01-08T10:00:00+02:00"), hours)).toBe(false);
    expect(isAfterHours(at("2027-01-08T12:00:00+02:00"), hours)).toBe(true);
  });
});
