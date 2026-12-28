// Policy rule engine (spec.md §3.2 step 7, ADR-05). Deterministic: same input, same result.
//
// The model never decides compliance. It only reads the result of this file.
// The exact contract (which rule, which colour) is written in
// data/expected/requests.json → conventions.ruleContract, and tested in rules.test.ts.
//
// Colours: green = within policy, yellow = small overrun allowed with the agent's note,
// red = needs approval of a manager at the client company.
// Messages are in Hebrew: the agent reads them next to the quote from the policy.
import type { Infer } from "convex/values";
import type { cabin as cabinValidator, compliance as complianceValidator, policyRules } from "../schema";
import { formatMoney, percentOver, tripTotal, type Money } from "./money";

export type PolicyRules = Infer<typeof policyRules>;
export type Cabin = Infer<typeof cabinValidator>;
export type Compliance = Infer<typeof complianceValidator>;
export type Citation = { ruleKey: string; quote: string };

/** The parts of an approved policy the engine needs. */
export type Policy = { rules: PolicyRules; citations: readonly Citation[] };

export type RuleViolation = {
  ruleKey: string;
  severity: "yellow" | "red";
  message: string;
  sourceQuote: string; // exact quote from the policy text
};

export type Evaluation = { compliance: Compliance; violations: RuleViolation[] };

/** Catalog fields the engine reads (a flights_hotels document fits). */
export type FlightInput = {
  externalRef?: string;
  cabin?: Cabin;
  durationHours?: number;
  stops?: number;
  layoverHours?: number;
  departAt?: string; // ISO with the origin's UTC offset
  price: Money;
};

export type HotelInput = {
  externalRef?: string;
  city?: string;
  stars?: number;
  price: Money; // per night and room
};

const CABIN_RANK: Record<Cabin, number> = { economy: 0, premium_economy: 1, business: 2 };
const CABIN_HE: Record<Cabin, string> = {
  economy: "תיירים",
  premium_economy: "פרימיום אקונומי",
  business: "עסקים",
};
const ORDER: Compliance[] = ["green", "yellow", "red"];

export function worst(a: Compliance, b: Compliance): Compliance {
  return ORDER.indexOf(a) >= ORDER.indexOf(b) ? a : b;
}

function summarize(violations: RuleViolation[]): Evaluation {
  return {
    compliance: violations.reduce<Compliance>((c, v) => worst(c, v.severity), "green"),
    violations,
  };
}

/** The policy's quote for a rule. A rule without a citation is a policy bug: fail loudly. */
function quote(policy: Policy, ...ruleKeys: string[]): string {
  for (const key of ruleKeys) {
    const c = policy.citations.find((x) => x.ruleKey === key);
    if (c) return c.quote;
  }
  throw new Error(`Policy has no citation for rule ${ruleKeys.join(" / ")}`);
}

/** Price over a cap: yellow up to softTolerancePercent, red above. null when within the cap. */
function overCap(price: Money, cap: Money, tolerance: number): { severity: "yellow" | "red"; pct: number } | null {
  const pct = percentOver(price, cap);
  if (pct === 0) return null;
  // Small epsilon: 10.0000001% caused by float division still counts as 10%
  return { severity: pct <= tolerance + 1e-9 ? "yellow" : "red", pct };
}

function pctText(pct: number): string {
  return `${Math.round(pct * 10) / 10}%`;
}

function hours(h: number): string {
  return `${Math.round(h * 10) / 10}`;
}

// ---------- flights ----------

/**
 * One flight against the policy.
 * `sameLeg`: every candidate flight on the same route and date (including this one),
 * needed for "a connection is allowed only if it is cheaper than a direct flight".
 */
export function evaluateFlight(flight: FlightInput, sameLeg: readonly FlightInput[], policy: Policy): Evaluation {
  const r = policy.rules;
  const v: RuleViolation[] = [];
  const cabin = flight.cabin ?? "economy";
  const duration = flight.durationHours ?? 0;
  const stops = flight.stops ?? 0;

  // Cabin: above the default only when the business allowance applies
  const longEnough =
    r.businessAllowedAboveFlightHours !== undefined && duration > r.businessAllowedAboveFlightHours;
  if (CABIN_RANK[cabin] > CABIN_RANK[r.defaultCabin] && !longEnough) {
    const why =
      r.businessAllowedAboveFlightHours !== undefined
        ? ` הנוהל מתיר מחלקה גבוהה יותר רק בטיסה של יותר מ-${r.businessAllowedAboveFlightHours} שעות.`
        : "";
    v.push({
      ruleKey: "defaultCabin",
      severity: "red",
      message: `מחלקת ${CABIN_HE[cabin]} בטיסה של ${hours(duration)} שעות. מחלקת ברירת המחדל: ${CABIN_HE[r.defaultCabin]}.${why}`,
      sourceQuote: quote(policy, "defaultCabin"),
    });
  }

  // Price cap per one-way flight
  const useBusinessCap = cabin === "business" && r.maxFlightPriceBusiness !== undefined;
  const cap = useBusinessCap ? r.maxFlightPriceBusiness : r.maxFlightPrice;
  if (cap) {
    const over = overCap(flight.price, cap, r.softTolerancePercent);
    if (over) {
      v.push({
        ruleKey: "maxFlightPrice",
        severity: over.severity,
        message: `מחיר הטיסה ${formatMoney(flight.price)} גבוה ב-${pctText(over.pct)} מהתקרה (${formatMoney(cap)}).`,
        sourceQuote: useBusinessCap
          ? quote(policy, "maxFlightPriceBusiness", "maxFlightPrice")
          : quote(policy, "maxFlightPrice"),
      });
    }
  }

  // Routing and layover
  if (stops > 0) {
    if (r.flightRouting === "direct_only") {
      v.push({
        ruleKey: "flightRouting",
        severity: "red",
        message: `טיסה עם ${stops === 1 ? "עצירת ביניים" : `${stops} עצירות`}. הנוהל מתיר טיסות ישירות בלבד.`,
        sourceQuote: quote(policy, "flightRouting"),
      });
    } else if (r.flightRouting === "prefer_direct") {
      const directs = sameLeg.filter((f) => (f.stops ?? 0) === 0).map((f) => f.price);
      const cheapestDirect = directs.reduce<Money | null>(
        (min, p) => (min === null || p.amount < min.amount ? p : min),
        null,
      );
      if (cheapestDirect !== null && percentOver(cheapestDirect, flight.price) === 0) {
        // Not cheaper than the cheapest direct flight (equal also counts as not cheaper)
        v.push({
          ruleKey: "flightRouting",
          severity: "red",
          message: `טיסת המשך במחיר ${formatMoney(flight.price)}, לא זולה מהטיסה הישירה הזולה (${formatMoney(cheapestDirect)}).`,
          sourceQuote: quote(policy, "flightRouting"),
        });
      }
    }
    if (r.maxLayoverHours !== undefined && (flight.layoverHours ?? 0) > r.maxLayoverHours) {
      v.push({
        ruleKey: "maxLayoverHours",
        severity: "red",
        message: `המתנה של ${hours(flight.layoverHours ?? 0)} שעות בעצירת הביניים. המקסימום בנוהל: ${r.maxLayoverHours} שעות.`,
        sourceQuote: quote(policy, "maxLayoverHours"),
      });
    }
  }

  return summarize(v);
}

// ---------- hotels ----------

export function hotelCapFor(city: string | undefined, rules: PolicyRules): Money | undefined {
  const tier =
    rules.hotelMaxNightly.find((t) => t.cityTier === city) ??
    rules.hotelMaxNightly.find((t) => t.cityTier === "default");
  return tier?.max;
}

export function evaluateHotel(hotel: HotelInput, policy: Policy): Evaluation {
  const r = policy.rules;
  const v: RuleViolation[] = [];

  if (hotel.stars !== undefined && (hotel.stars < r.hotelStars.min || hotel.stars > r.hotelStars.max)) {
    v.push({
      ruleKey: "hotelStars",
      severity: "red",
      message: `מלון ${hotel.stars} כוכבים. הנוהל מתיר ${r.hotelStars.min} עד ${r.hotelStars.max} כוכבים.`,
      sourceQuote: quote(policy, "hotelStars"),
    });
  }

  const cap = hotelCapFor(hotel.city, r);
  if (cap) {
    const over = overCap(hotel.price, cap, r.softTolerancePercent);
    if (over) {
      v.push({
        ruleKey: "hotelMaxNightly",
        severity: over.severity,
        message: `מחיר ללילה ${formatMoney(hotel.price)} גבוה ב-${pctText(over.pct)} מהתקרה (${formatMoney(cap)}).`,
        sourceQuote: quote(policy, "hotelMaxNightly"),
      });
    }
  }

  return summarize(v);
}

// ---------- whole trip ----------

export type TripInput = {
  outbound: FlightInput;
  outboundLeg: readonly FlightInput[]; // all candidates on the outbound route and date
  inbound?: FlightInput;
  inboundLeg?: readonly FlightInput[];
  hotel?: HotelInput;
  travelers: number;
  nights: number;
  rooms?: number; // defaults to one room per traveler
  /** Date the request was received, yyyy-mm-dd in Asia/Jerusalem (resolved by the caller). */
  requestDate: string;
};

export type TripEvaluation = Evaluation & { total: Money };

/** Whole calendar days from `from` to `to` (both yyyy-mm-dd). */
export function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) throw new Error(`Invalid date: ${from} / ${to}`);
  return Math.round((b - a) / 86_400_000);
}

/** Local departure date of a flight: the date part of its ISO time (which carries the origin's offset). */
export function localDate(iso: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(iso);
  if (!m) throw new Error(`Invalid ISO date-time: ${iso}`);
  return m[1];
}

/** A full option (flights + hotel) against the policy, with the trip total computed in code. */
export function evaluateTrip(trip: TripInput, policy: Policy): TripEvaluation {
  const r = policy.rules;
  const v: RuleViolation[] = [
    ...evaluateFlight(trip.outbound, trip.outboundLeg, policy).violations,
    ...(trip.inbound ? evaluateFlight(trip.inbound, trip.inboundLeg ?? [trip.inbound], policy).violations : []),
    ...(trip.hotel ? evaluateHotel(trip.hotel, policy).violations : []),
  ];

  if (r.minAdvanceBookingDays !== undefined && trip.outbound.departAt) {
    const days = daysBetween(trip.requestDate, localDate(trip.outbound.departAt));
    if (days < r.minAdvanceBookingDays) {
      v.push({
        ruleKey: "minAdvanceBookingDays",
        severity: "red",
        message: `הבקשה התקבלה ${days} ימים לפני היציאה. הנוהל דורש לפחות ${r.minAdvanceBookingDays} ימים.`,
        sourceQuote: quote(policy, "minAdvanceBookingDays"),
      });
    }
  }

  const total = tripTotal({
    outbound: trip.outbound.price,
    inbound: trip.inbound?.price,
    hotelNightly: trip.hotel?.price,
    travelers: trip.travelers,
    nights: trip.hotel ? trip.nights : 0,
    rooms: trip.rooms,
  });
  if (r.approvalRequiredAbove && percentOver(total, r.approvalRequiredAbove) > 0) {
    v.push({
      ruleKey: "approvalRequiredAbove",
      severity: "red",
      message: `עלות כוללת ${formatMoney(total)}, מעל ${formatMoney(r.approvalRequiredAbove)}. נדרש אישור לפי הנוהל.`,
      sourceQuote: quote(policy, "approvalRequiredAbove"),
    });
  }

  return { ...summarize(v), total };
}
