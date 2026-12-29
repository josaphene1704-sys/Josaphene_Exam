// Date resolution for extracted requests (spec.md risk R2, architecture.md §2.1).
//
// The model never writes a calendar date. It returns a date *expression* ("11.1",
// "tomorrow", "next Tuesday", "3 nights", "unclear"), and this file turns it into
// yyyy-mm-dd from the day the message was received, in Israel time.
// Pure functions: no database, no network.

export const TIME_ZONE = "Asia/Jerusalem";
export const DEFAULT_ORIGIN = "TLV";

export const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export type DateExprKind =
  | "absolute" // day + month, year only if written ("11.1", "Jan 18", "18/01/2027")
  | "relative_days" // days after the received date ("today" 0, "tomorrow" 1, "the day after tomorrow" 2)
  | "weekday" // departure: the next such weekday after the received date; return: after the departure
  | "nights_after_depart" // return only: "3 nights" with no written return date
  | "unclear" // a range, two options, "week of the 12th", "mid-January", "TBD"
  | "not_mentioned";

/** One date as the model read it. Fields that do not apply to `kind` are null. */
export type DateExpr = {
  kind: DateExprKind;
  day: number | null;
  month: number | null;
  year: number | null;
  days: number | null;
  weekday: Weekday | null;
  nights: number | null;
};

/** The calendar day (yyyy-mm-dd) and weekday of a timestamp, in Israel time. */
export function localDay(at: number): { date: string; weekday: Weekday } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "long",
  }).formatToParts(new Date(at));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    weekday: get("weekday").toLowerCase() as Weekday,
  };
}

/** Minutes since local midnight (0..1439) of a timestamp, in Israel time. */
export function localMinutes(at: number): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(at));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return get("hour") * 60 + get("minute");
}

function toUtc(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

function iso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  const d = toUtc(date);
  d.setUTCDate(d.getUTCDate() + days);
  return iso(d);
}

/** yyyy-mm-dd for a real calendar day, or null (31.2, month 13...). */
function calendarDate(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return iso(d);
}

/**
 * Resolve one expression against the received day.
 * `departDate` is the already-resolved departure, given only when resolving the return:
 * "N nights" and a return weekday ("back on Thursday") count from it.
 * Returns null when the expression does not give one clear day.
 */
export function resolveDate(expr: DateExpr, receivedDate: string, departDate?: string | null): string | null {
  switch (expr.kind) {
    case "absolute": {
      if (expr.day === null || expr.month === null) return null;
      if (expr.year !== null) return calendarDate(expr.year, expr.month, expr.day);
      // No year written: the next time this day comes, on or after the received day.
      const year = Number(receivedDate.slice(0, 4));
      const sameYear = calendarDate(year, expr.month, expr.day);
      if (sameYear !== null && sameYear >= receivedDate) return sameYear;
      return calendarDate(year + 1, expr.month, expr.day);
    }
    case "relative_days":
      if (expr.days === null || !Number.isInteger(expr.days) || expr.days < 0) return null;
      return addDays(receivedDate, expr.days);
    case "weekday": {
      if (expr.weekday === null) return null;
      if (departDate === null) return null; // a return weekday with no known departure
      const anchor = departDate ?? receivedDate;
      const from = toUtc(anchor).getUTCDay();
      const target = WEEKDAYS.indexOf(expr.weekday);
      if (target < 0) return null;
      const ahead = ((target - from + 7) % 7) || 7; // strictly after the anchor day
      return addDays(anchor, ahead);
    }
    case "nights_after_depart":
      if (!departDate || expr.nights === null || !Number.isInteger(expr.nights) || expr.nights < 1) return null;
      return addDays(departDate, expr.nights);
    case "unclear":
    case "not_mentioned":
      return null;
  }
}

/** What the model extracted, before any date is resolved. */
export type Extraction = {
  origin: string | null;
  destination: string | null;
  departDate: DateExpr;
  departTimePreference: string | null;
  returnDate: DateExpr;
  travelerCount: number | null;
  needsHotel: boolean;
  hotelPreference: string | null;
  referencesPastTrip: boolean;
  notes: string | null;
};

export type RequiredField = "destination" | "departDate" | "returnDate";

/** Matches the extracted part of travel_requests (convex/schema.ts). */
export type ResolvedTrip = {
  origin: string;
  destination?: string;
  departDate?: string;
  departTimePreference?: string;
  returnDate?: string;
  travelerCount: number;
  needsHotel: boolean;
  hotelPreference?: string;
  referencesPastTrip: boolean;
  notes?: string;
};

const IATA_CITY = /^[A-Z]{3}$/;

function cityCode(value: string | null): string | null {
  const code = value?.trim().toUpperCase() ?? "";
  return IATA_CITY.test(code) ? code : null;
}

function text(value: string | null): string | undefined {
  const t = value?.trim();
  return t ? t : undefined;
}

/**
 * Resolve the extraction into a trip and the required fields still missing
 * (destination, departure date, return date). Origin defaults to TLV, travelers to 1.
 */
export function resolveTrip(
  extraction: Extraction,
  receivedAt: number,
): { trip: ResolvedTrip; missingFields: RequiredField[] } {
  const received = localDay(receivedAt).date;
  const destination = cityCode(extraction.destination);
  const departDate = resolveDate(extraction.departDate, received);
  let returnDate = resolveDate(extraction.returnDate, received, departDate);
  if (returnDate !== null && departDate !== null && returnDate < departDate) returnDate = null;

  const missingFields: RequiredField[] = [];
  if (destination === null) missingFields.push("destination");
  if (departDate === null) missingFields.push("departDate");
  if (returnDate === null) missingFields.push("returnDate");

  const travelerCount =
    extraction.travelerCount !== null && Number.isInteger(extraction.travelerCount) && extraction.travelerCount >= 1
      ? extraction.travelerCount
      : 1;

  const trip: ResolvedTrip = {
    origin: cityCode(extraction.origin) ?? DEFAULT_ORIGIN,
    travelerCount,
    needsHotel: extraction.needsHotel,
    referencesPastTrip: extraction.referencesPastTrip,
  };
  if (destination !== null) trip.destination = destination;
  if (departDate !== null) trip.departDate = departDate;
  if (returnDate !== null) trip.returnDate = returnDate;
  const departTime = text(extraction.departTimePreference);
  if (departTime) trip.departTimePreference = departTime;
  const hotel = text(extraction.hotelPreference);
  if (hotel) trip.hotelPreference = hotel;
  const notes = text(extraction.notes);
  if (notes) trip.notes = notes;
  return { trip, missingFields };
}
