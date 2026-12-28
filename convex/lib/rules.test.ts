// Rule engine tests (ADR-05).
// Part 1: each rule on its own, against a small inline policy.
// Part 2: the engine against the hand-checked answers in data/expected/requests.json,
//         for all 5 synthetic policies and the real catalog.
import { describe, expect, test } from "vitest";
import {
  daysBetween,
  evaluateFlight,
  evaluateHotel,
  evaluateTrip,
  type FlightInput,
  type HotelInput,
  type Policy,
  type PolicyRules,
} from "./rules";
import { CurrencyMismatchError, formatMoney, sum, tripTotal } from "./money";

import inventoryJson from "../../data/inventory.json";
import requestsJson from "../../data/requests.json";
import expectedJson from "../../data/expected/requests.json";
import nova from "../../data/policies/nova.json";
import galil from "../../data/policies/galil.json";
import oran from "../../data/policies/oran.json";
import blue from "../../data/policies/blue.json";
import helix from "../../data/policies/helix.json";

const usd = (amount: number) => ({ amount, currency: "USD" });

// ---------- part 1: unit cases ----------

const RULE_KEYS = [
  "defaultCabin", "maxFlightPrice", "maxFlightPriceBusiness", "flightRouting", "maxLayoverHours",
  "hotelStars", "hotelMaxNightly", "minAdvanceBookingDays", "approvalRequiredAbove",
];
function policyWith(overrides: Partial<PolicyRules>): Policy {
  const rules: PolicyRules = {
    defaultCabin: "economy",
    businessAllowedAboveFlightHours: 6,
    maxFlightPrice: usd(1000),
    maxFlightPriceBusiness: usd(3000),
    hotelMaxNightly: [{ cityTier: "LON", max: usd(300) }, { cityTier: "default", max: usd(200) }],
    hotelStars: { min: 3, max: 4 },
    flightRouting: "prefer_direct",
    maxLayoverHours: 3,
    minAdvanceBookingDays: 7,
    preferredAirlines: ["LY"],
    preferredHotelChains: ["CityPoint"],
    approvalRequiredAbove: usd(3000),
    softTolerancePercent: 10,
    ...overrides,
  };
  return { rules, citations: RULE_KEYS.map((k) => ({ ruleKey: k, quote: `quote:${k}` })) };
}

const direct = (price: number, extra: Partial<FlightInput> = {}): FlightInput => ({
  cabin: "economy", durationHours: 5, stops: 0, departAt: "2027-01-20T08:00+02:00", price: usd(price), ...extra,
});
const connecting = (price: number, layover: number): FlightInput =>
  direct(price, { stops: 1, layoverHours: layover, durationHours: 8 });
const keys = (e: { violations: { ruleKey: string }[] }) => e.violations.map((v) => v.ruleKey).sort();

describe("cabin", () => {
  const p = policyWith({});
  test("economy is always fine", () => expect(evaluateFlight(direct(500), [], p).compliance).toBe("green"));
  test("business on a short flight is red", () => {
    const e = evaluateFlight(direct(900, { cabin: "business" }), [], p);
    expect(e.compliance).toBe("red");
    expect(keys(e)).toEqual(["defaultCabin"]);
    expect(e.violations[0].sourceQuote).toBe("quote:defaultCabin");
  });
  test("premium economy on a short flight is red", () =>
    expect(keys(evaluateFlight(direct(700, { cabin: "premium_economy" }), [], p))).toEqual(["defaultCabin"]));
  test("business strictly above the hours is allowed", () =>
    expect(evaluateFlight(direct(2000, { cabin: "business", durationHours: 6.5 }), [], p).compliance).toBe("green"));
  test("exactly at the hours is not above", () =>
    expect(keys(evaluateFlight(direct(2000, { cabin: "business", durationHours: 6 }), [], p))).toEqual(["defaultCabin"]));
  test("no business allowance at all", () => {
    const g = policyWith({ businessAllowedAboveFlightHours: undefined });
    expect(keys(evaluateFlight(direct(900, { cabin: "business", durationHours: 12 }), [], g))).toContain("defaultCabin");
  });
  test("a lower cabin than the default is never a violation", () => {
    const pe = policyWith({ defaultCabin: "premium_economy" });
    expect(evaluateFlight(direct(500), [], pe).compliance).toBe("green");
  });
});

describe("flight price", () => {
  const p = policyWith({});
  test("at the cap is green", () => expect(evaluateFlight(direct(1000), [], p).compliance).toBe("green"));
  test("within tolerance is yellow", () => {
    const e = evaluateFlight(direct(1100), [], p);
    expect(e.compliance).toBe("yellow");
    expect(keys(e)).toEqual(["maxFlightPrice"]);
  });
  test("above tolerance is red", () => expect(evaluateFlight(direct(1101), [], p).compliance).toBe("red"));
  test("business uses the business cap and quote", () => {
    const e = evaluateFlight(direct(3200, { cabin: "business", durationHours: 10 }), [], p);
    expect(e.compliance).toBe("yellow");
    expect(e.violations[0].ruleKey).toBe("maxFlightPrice");
    expect(e.violations[0].sourceQuote).toBe("quote:maxFlightPriceBusiness");
  });
  test("without a business cap, the general cap applies to business", () => {
    const o = policyWith({ maxFlightPriceBusiness: undefined, maxFlightPrice: usd(2500) });
    expect(evaluateFlight(direct(3056, { cabin: "business", durationHours: 12 }), [], o).compliance).toBe("red");
  });
  test("a different currency throws instead of comparing", () =>
    expect(() => evaluateFlight({ ...direct(100), price: { amount: 100, currency: "EUR" } }, [], p)).toThrow(
      CurrencyMismatchError,
    ));
});

describe("routing and layover", () => {
  test("direct_only: any stop is red", () => {
    const p = policyWith({ flightRouting: "direct_only", maxLayoverHours: undefined });
    expect(keys(evaluateFlight(connecting(200, 1), [], p))).toEqual(["flightRouting"]);
  });
  test("prefer_direct: a cheaper connection within the layover limit is green", () => {
    const p = policyWith({});
    const leg = [direct(400), connecting(300, 2.5)];
    expect(evaluateFlight(leg[1], leg, p).compliance).toBe("green");
  });
  test("prefer_direct: a connection that is not cheaper is red", () => {
    const p = policyWith({});
    const leg = [direct(400), connecting(400, 1)];
    expect(keys(evaluateFlight(leg[1], leg, p))).toEqual(["flightRouting"]);
  });
  test("prefer_direct: no direct flight on the leg, the connection is fine", () => {
    const p = policyWith({});
    expect(evaluateFlight(connecting(400, 1), [connecting(400, 1)], p).compliance).toBe("green");
  });
  test("layover above the limit is red, for any routing", () => {
    const p = policyWith({ flightRouting: "any", maxLayoverHours: 5 });
    expect(keys(evaluateFlight(connecting(200, 5.5), [], p))).toEqual(["maxLayoverHours"]);
    expect(evaluateFlight(connecting(200, 5), [], p).compliance).toBe("green");
  });
});

describe("hotel", () => {
  const p = policyWith({});
  const hotel = (price: number, stars = 4, city = "LON"): HotelInput => ({ city, stars, price: usd(price) });
  test("city tier cap", () => expect(evaluateHotel(hotel(300), p).compliance).toBe("green"));
  test("default cap for other cities", () => expect(evaluateHotel(hotel(230, 4, "BER"), p).compliance).toBe("red"));
  test("within tolerance is yellow", () => expect(evaluateHotel(hotel(330), p).compliance).toBe("yellow"));
  test("stars outside the range are red", () => {
    expect(keys(evaluateHotel(hotel(150, 5), p))).toEqual(["hotelStars"]);
    expect(keys(evaluateHotel(hotel(150, 2), p))).toEqual(["hotelStars"]);
  });
  test("both rules at once", () => expect(keys(evaluateHotel(hotel(600, 5), p))).toEqual(["hotelMaxNightly", "hotelStars"]));
});

describe("whole trip", () => {
  const p = policyWith({});
  const trip = (overrides: Partial<Parameters<typeof evaluateTrip>[0]> = {}) =>
    evaluateTrip(
      {
        outbound: direct(400),
        outboundLeg: [direct(400)],
        inbound: direct(400, { departAt: "2027-01-23T18:00+00:00" }),
        hotel: { city: "LON", stars: 4, price: usd(250) },
        travelers: 1,
        nights: 3,
        requestDate: "2027-01-01",
        ...overrides,
      },
      p,
    );
  test("total is computed in code", () => {
    const e = trip();
    expect(e.total).toEqual(usd(400 + 400 + 3 * 250));
    expect(e.compliance).toBe("green");
  });
  test("booked too late is red", () => expect(keys(trip({ requestDate: "2027-01-15" }))).toEqual(["minAdvanceBookingDays"]));
  test("exactly the minimum days is fine", () => expect(trip({ requestDate: "2027-01-13" }).compliance).toBe("green"));
  test("total above the approval threshold is red", () => {
    const e = trip({ travelers: 2 }); // 2 × 800 + 2 rooms × 3 × 250 = 3,100
    expect(e.total).toEqual(usd(3100));
    expect(keys(e)).toEqual(["approvalRequiredAbove"]);
  });
  test("rooms can differ from travelers", () => expect(trip({ travelers: 2, rooms: 1 }).total).toEqual(usd(2350)));
  test("worst colour wins", () => {
    const e = trip({ hotel: { city: "LON", stars: 4, price: usd(320) }, outbound: direct(400, { cabin: "business" }) });
    expect(e.compliance).toBe("red");
    expect(keys(e)).toEqual(["defaultCabin", "hotelMaxNightly"]);
  });
  test("every violation carries its policy quote", () => {
    const e = trip({ requestDate: "2027-01-19", travelers: 3, outbound: direct(1500) });
    for (const v of e.violations) expect(v.sourceQuote).toBe(`quote:${v.ruleKey}`);
  });
  test("a policy without a citation for a violated rule fails loudly", () => {
    const noQuotes: Policy = { ...p, citations: [] };
    expect(() => evaluateFlight(direct(5000), [], noQuotes)).toThrow(/no citation/);
  });
});

describe("money", () => {
  test("sum keeps cents exact", () => expect(sum([usd(0.1), usd(0.2)])).toEqual(usd(0.3)));
  test("sum refuses mixed currencies", () =>
    expect(() => sum([usd(1), { amount: 1, currency: "ILS" }])).toThrow(CurrencyMismatchError));
  test("tripTotal without a hotel", () => expect(tripTotal({ outbound: usd(100), travelers: 3, nights: 2 })).toEqual(usd(300)));
  test("formatMoney", () => expect(formatMoney(usd(12345.5))).toBe("12,345.5 USD"));
  test("daysBetween", () => expect(daysBetween("2026-12-13", "2027-01-11")).toBe(29));
});

// ---------- part 2: the hand-checked answers ----------

type Item = FlightInput & HotelInput & {
  kind: "flight" | "hotel"; externalRef: string; companyCode?: string; origin?: string; destination?: string;
};
type Expected = {
  id: string;
  extracted: Record<string, string | number | boolean> | null;
  supported: boolean;
  expectGreenOption?: boolean;
  alwaysViolated?: string[];
  itemChecks?: { ref: string; compliance: string; ruleKeys: string[] }[];
};

const inventory = inventoryJson as unknown as Item[];
const requests = requestsJson as { id: string; companyCode: string; receivedAt: string }[];
const expected = expectedJson.requests as unknown as Expected[];
const policies: Record<string, Policy> = Object.fromEntries(
  [nova, galil, oran, blue, helix].map((p) => [p.companyCode, p as unknown as Policy]),
);

// Requests with a full itinerary the prototype supports
const scored = expected.filter((e) => e.supported && e.extracted?.returnDate !== undefined && e.alwaysViolated);

describe.each(scored.map((e) => [e.id, e] as const))("%s against the expected answer", (_id, e) => {
  const req = requests.find((r) => r.id === e.id)!;
  const policy = policies[req.companyCode];
  const x = e.extracted as { destination: string; departDate: string; returnDate: string; travelerCount: number };
  // Public items plus this company's negotiated rates, never another company's
  const visible = inventory.filter((i) => i.companyCode === undefined || i.companyCode === req.companyCode);
  const onDate = (from: string, to: string, date: string) =>
    visible.filter((i) => i.kind === "flight" && i.origin === from && i.destination === to && i.departAt!.startsWith(date));
  const outLeg = onDate("TLV", x.destination, x.departDate);
  const inLeg = onDate(x.destination, "TLV", x.returnDate);
  const hotels = visible.filter((i) => i.kind === "hotel" && i.city === x.destination);
  const nights = daysBetween(x.departDate, x.returnDate);
  const requestDate = req.receivedAt.slice(0, 10); // synthetic receivedAt values carry the Israel offset

  test("the catalog has flights on these dates", () => {
    expect(outLeg.length).toBeGreaterThan(0);
    expect(inLeg.length).toBeGreaterThan(0);
  });

  test.each((e.itemChecks ?? []).map((c) => [c.ref, c] as const))("item %s", (_ref, c) => {
    const item = inventory.find((i) => i.externalRef === c.ref)!;
    expect(item).toBeDefined();
    const result =
      item.kind === "hotel"
        ? evaluateHotel(item, policy)
        : evaluateFlight(item, item.origin === "TLV" ? outLeg : inLeg, policy);
    expect(result.compliance).toBe(c.compliance);
    expect(keys(result)).toEqual([...c.ruleKeys].sort());
  });

  test("alwaysViolated and expectGreenOption over every combination", () => {
    let anyGreen = false;
    let always = null as Set<string> | null; // cast: TS would narrow it to null inside the loops
    for (const outbound of outLeg)
      for (const inbound of inLeg)
        for (const hotel of hotels) {
          const r = evaluateTrip(
            { outbound, outboundLeg: outLeg, inbound, inboundLeg: inLeg, hotel, travelers: x.travelerCount, nights, requestDate },
            policy,
          );
          if (r.compliance === "green") anyGreen = true;
          const ks = new Set(r.violations.map((v) => v.ruleKey));
          always = always === null ? ks : new Set([...always].filter((k) => ks.has(k)));
        }
    expect([...(always ?? [])].sort()).toEqual([...(e.alwaysViolated ?? [])].sort());
    expect(anyGreen).toBe(e.expectGreenOption);
  });
});

test("every scored request is covered (no silent skips)", () => {
  // 40 requests − 7 change / cancel / other − 7 clarification − 2 unsupported = 24
  expect(scored).toHaveLength(24);
});
