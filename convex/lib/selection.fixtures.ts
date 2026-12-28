// Test fixtures for selection and validation (no database). Not a Convex function module.
import type { Id } from "../_generated/dataModel";
import type { RuleViolation } from "./rules";
import type { Item, PolicyForPrompt, ProposalCandidate, TripForSelection } from "./selection";

export const NOVA = "company_nova" as Id<"companies">;
export const OTHER = "company_galil" as Id<"companies">;

export const POLICY: PolicyForPrompt = {
  companyId: NOVA,
  version: 3,
  rules: {
    defaultCabin: "economy",
    hotelMaxNightly: [{ cityTier: "default", max: { amount: 250, currency: "USD" } }],
    hotelStars: { min: 4, max: 5 },
    flightRouting: "prefer_direct",
    preferredAirlines: ["LY"],
    preferredHotelChains: [],
    softTolerancePercent: 5,
  },
  citations: [{ ruleKey: "defaultCabin", quote: "מחלקת תיירים בלבד" }],
};

export const TRIP: TripForSelection = {
  origin: "TLV",
  destination: "LON",
  departDate: "2027-01-11",
  returnDate: "2027-01-14",
  travelerCount: 1,
  needsHotel: true,
};

const usd = (amount: number) => ({ amount, currency: "USD" });

export function flight(
  ref: string,
  origin: string,
  destination: string,
  departAt: string,
  arriveAt: string,
  price: number,
  stops = 0,
): Item {
  return {
    _id: ref as Id<"flights_hotels">,
    _creationTime: 0,
    kind: "flight",
    externalRef: ref,
    airline: "LY",
    flightNumber: `LY ${ref}`,
    origin,
    destination,
    departAt,
    arriveAt,
    durationHours: 5.5,
    stops,
    ...(stops ? { connectionAirport: "ATH", layoverHours: 2.5 } : {}),
    cabin: "economy",
    fareName: "Economy Classic",
    price: usd(price),
    refundable: false,
    cancellationPolicy: "",
  };
}

export function hotel(ref: string, nightly: number, companyId?: Id<"companies">): Item {
  return {
    _id: ref as Id<"flights_hotels">,
    _creationTime: 0,
    kind: "hotel",
    ...(companyId ? { companyId } : {}),
    externalRef: ref,
    city: "LON",
    hotelName: `Hotel ${ref}`,
    chain: "Meridian",
    stars: 4,
    area: "City",
    price: usd(nightly),
    refundable: true,
    cancellationPolicy: "",
  };
}

export function candidate(
  outbound: Item,
  inbound: Item | undefined,
  hotelItem: Item | undefined,
  compliance: "green" | "yellow" | "red",
  total: number,
  violations: Omit<RuleViolation, "severity" | "sourceQuote">[] = [],
): ProposalCandidate {
  return {
    outbound,
    ...(inbound ? { inbound } : {}),
    ...(hotelItem ? { hotel: hotelItem } : {}),
    evaluation: {
      compliance,
      total: usd(total),
      violations: violations.map((v) => ({ ...v, severity: compliance === "green" ? "yellow" : compliance, sourceQuote: "" })),
    },
  };
}
