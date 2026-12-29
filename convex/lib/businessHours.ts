// Business hours of Matzpen's service center: the night assistant answers only outside them
// (spec.md §3.3, §9.3: "answers only outside the configured hours"; architecture.md §2.2).
//
// - Config: BUSINESS_HOURS, e.g. "SUN-THU 08:00-18:00" (the default when it is not set).
//   Several windows are separated by ";": "SUN-THU 08:00-18:00; FRI 08:00-12:00".
// - Days not in any window (Friday and Saturday by default) are after hours all day.
// - Holidays are after hours all day.
// - Always Israel time (Asia/Jerusalem), summer time included.
// Pure functions: no database, no network.
import { localDay, localMinutes, WEEKDAYS, type Weekday } from "./dates";

export const DEFAULT_BUSINESS_HOURS = "SUN-THU 08:00-18:00";

/**
 * Israeli holidays on which the service center is closed, yyyy-mm-dd (holiday days, not eves).
 * Updated once a year in a PR; to confirm against Matzpen's office calendar before production.
 */
export const HOLIDAYS: readonly string[] = [
  "2027-04-22", // Pesach, first day
  "2027-04-28", // Pesach, seventh day
  "2027-05-12", // Independence Day
  "2027-06-11", // Shavuot
  "2027-10-02", // Rosh Hashanah
  "2027-10-03", // Rosh Hashanah
  "2027-10-11", // Yom Kippur
  "2027-10-16", // Sukkot
  "2027-10-23", // Simchat Torah
];

export type BusinessWindow = { days: Weekday[]; open: number; close: number }; // minutes since midnight
export type BusinessHours = BusinessWindow[];

const DAY_CODES: Record<string, Weekday> = {
  SUN: "sunday",
  MON: "monday",
  TUE: "tuesday",
  WED: "wednesday",
  THU: "thursday",
  FRI: "friday",
  SAT: "saturday",
};

function parseTime(text: string, config: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
  if (!m) throw new Error(`BUSINESS_HOURS "${config}": "${text}" is not a time (HH:MM)`);
  return Number(m[1]) * 60 + Number(m[2]);
}

function parseDays(text: string, config: string): Weekday[] {
  const days: Weekday[] = [];
  for (const part of text.split(",")) {
    const [from, to] = part.split("-");
    const start = DAY_CODES[from ?? ""];
    const end = DAY_CODES[to ?? from ?? ""];
    if (!start || !end) throw new Error(`BUSINESS_HOURS "${config}": "${part}" is not a day or day range (SUN-THU)`);
    for (let i = WEEKDAYS.indexOf(start); ; i = (i + 1) % 7) {
      if (!days.includes(WEEKDAYS[i])) days.push(WEEKDAYS[i]);
      if (WEEKDAYS[i] === end) break;
    }
  }
  return days;
}

/** Parse BUSINESS_HOURS. Unset or empty → the default. A malformed value throws: a config error. */
export function parseBusinessHours(config: string | undefined): BusinessHours {
  const value = config?.trim() || DEFAULT_BUSINESS_HOURS;
  return value.split(";").map((window) => {
    const m = /^([A-Z,-]+)\s+(\S+)-(\S+)$/.exec(window.trim().toUpperCase());
    if (!m) throw new Error(`BUSINESS_HOURS "${value}": expected "DAYS HH:MM-HH:MM", e.g. "${DEFAULT_BUSINESS_HOURS}"`);
    const open = parseTime(m[2], value);
    const close = parseTime(m[3], value);
    if (close <= open) throw new Error(`BUSINESS_HOURS "${value}": closing time must be after opening time`);
    return { days: parseDays(m[1], value), open, close };
  });
}

/** true outside business hours: the night assistant answers. */
export function isAfterHours(
  at: number,
  hours: BusinessHours = parseBusinessHours(undefined),
  holidays: readonly string[] = HOLIDAYS,
): boolean {
  const { date, weekday } = localDay(at);
  if (holidays.includes(date)) return true;
  const minutes = localMinutes(at);
  return !hours.some((w) => w.days.includes(weekday) && minutes >= w.open && minutes < w.close);
}
