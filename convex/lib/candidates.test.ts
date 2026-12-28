// Candidate builder: combinations, scoring order, cap, negotiated rates.
import { describe, expect, test } from "vitest";
import {
  buildCandidates,
  MAX_CANDIDATES,
  preferNegotiatedRates,
} from "./candidates";
import type { Policy } from "./rules";
import nova from "../../data/policies/nova.json";

const policy = nova as unknown as Policy; // economy, flights ≤ 1,100, London hotels ≤ 320, 3-4 stars
const usd = (amount: number) => ({ amount, currency: "USD" });
const flight = (ref: string, price: number, extra = {}) => ({
  externalRef: ref,
  cabin: "economy" as const,
  durationHours: 5,
  stops: 0,
  departAt: "2027-01-20T08:00+02:00",
  price: usd(price),
  ...extra,
});
const hotel = (
  ref: string,
  price: number,
  extra: { stars?: number; companyId?: string; hotelName?: string } = {},
) => ({
  externalRef: ref,
  city: "LON",
  stars: 4,
  hotelName: ref,
  price: usd(price),
  ...extra,
});
const base = { travelers: 1, nights: 3, requestDate: "2027-01-01", policy };

describe("buildCandidates", () => {
  test("every combination, green first, then cheaper", () => {
    const c = buildCandidates({
      ...base,
      outbound: [flight("F1", 400), flight("F2", 300)],
      inbound: [flight("R1", 400)],
      hotels: [hotel("H1", 250), hotel("H2", 600, { stars: 5 })],
    });
    expect(c).toHaveLength(4);
    expect(
      c.map((x) => `${x.outbound.externalRef}+${x.hotel?.externalRef}`),
    ).toEqual(["F2+H1", "F1+H1", "F2+H2", "F1+H2"]);
    expect(c.map((x) => x.evaluation.compliance)).toEqual([
      "green",
      "green",
      "red",
      "red",
    ]);
    expect(c[0].evaluation.total).toEqual(usd(300 + 400 + 3 * 250));
  });

  test("yellow sits between green and red", () => {
    const c = buildCandidates({
      ...base,
      outbound: [flight("F1", 400)],
      inbound: [flight("R1", 400)],
      hotels: [hotel("RED", 400), hotel("YELLOW", 340), hotel("GREEN", 310)],
    });
    expect(c.map((x) => x.evaluation.compliance)).toEqual([
      "green",
      "yellow",
      "red",
    ]);
  });

  test("keeps at most 30", () => {
    const outbound = Array.from({ length: 4 }, (_, i) =>
      flight(`F${i}`, 300 + i),
    );
    const inbound = Array.from({ length: 4 }, (_, i) =>
      flight(`R${i}`, 300 + i),
    );
    const hotels = Array.from({ length: 5 }, (_, i) => hotel(`H${i}`, 200 + i));
    const c = buildCandidates({ ...base, outbound, inbound, hotels });
    expect(c).toHaveLength(MAX_CANDIDATES);
    expect(c[0].evaluation.total.amount).toBeLessThanOrEqual(
      c[29].evaluation.total.amount,
    );
  });

  test("no return flight found → no candidates", () =>
    expect(
      buildCandidates({
        ...base,
        outbound: [flight("F1", 400)],
        inbound: [],
        hotels: [hotel("H1", 250)],
      }),
    ).toEqual([]));

  test("hotel needed but none found → no candidates", () =>
    expect(
      buildCandidates({
        ...base,
        outbound: [flight("F1", 400)],
        inbound: [flight("R1", 400)],
        hotels: [],
      }),
    ).toEqual([]));

  test("no hotel needed: flights only", () => {
    const c = buildCandidates({
      ...base,
      nights: 0,
      outbound: [flight("F1", 400)],
      inbound: [flight("R1", 400)],
    });
    expect(c).toHaveLength(1);
    expect(c[0].hotel).toBeUndefined();
    expect(c[0].evaluation.total).toEqual(usd(800));
  });

  test("a connection is judged against the direct flights of the same leg", () => {
    const c = buildCandidates({
      ...base,
      outbound: [
        flight("DIRECT", 435),
        flight("CONN", 450, { stops: 1, layoverHours: 2 }),
      ],
      inbound: [flight("R1", 400)],
    });
    const conn = c.find((x) => x.outbound.externalRef === "CONN")!;
    expect(conn.evaluation.violations.map((v) => v.ruleKey)).toEqual([
      "flightRouting",
    ]);
  });
});

describe("preferNegotiatedRates", () => {
  test("drops the public rate of a hotel the company has a negotiated rate for", () => {
    const hotels = [
      hotel("PUBLIC", 296, { hotelName: "Meridian Stays London City" }),
      hotel("CORP", 285, {
        hotelName: "Meridian Stays London City",
        companyId: "nova",
      }),
      hotel("OTHER", 274, { hotelName: "Shoreditch Loft Hotel" }),
    ];
    expect(preferNegotiatedRates(hotels).map((h) => h.externalRef)).toEqual([
      "CORP",
      "OTHER",
    ]);
  });
});
