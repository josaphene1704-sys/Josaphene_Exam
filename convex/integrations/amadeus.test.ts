// Amadeus simulator (architecture.md §1.4): what it returns for one company.
import { beforeEach, describe, expect, test } from "vitest";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { newTest, type TestConvex } from "../test.setup";
import {
  AmadeusApiNotConfigured,
  amadeusFor,
  SimulatorAmadeus,
} from "./amadeus";

let t: TestConvex;
let company: Record<string, Id<"companies">>;

beforeEach(async () => {
  t = newTest();
  await t.mutation(internal.seed.default, {});
  const rows = await t.run((ctx) =>
    ctx.db.query("companies").withIndex("by_code").collect(),
  );
  company = Object.fromEntries(rows.map((c) => [c.code, c._id]));
});

const refs = (items: { externalRef: string }[]) =>
  items.map((i) => i.externalRef).sort();

describe("SimulatorAmadeus.searchFlights", () => {
  test("returns the flights of the route on that local date only", async () => {
    const flights = await t.run((ctx) =>
      new SimulatorAmadeus(ctx, company.NOVA).searchFlights({
        origin: "TLV",
        destination: "LON",
        date: "2027-01-11",
      }),
    );
    expect(refs(flights)).toEqual(["FL-LON-01", "FL-LON-02"]);
  });

  test("uses the local departure date, not UTC", async () => {
    // FL-LON-05 leaves London 14 Jan 18:40 local (+00:00); FL-NYC-05 leaves New York 15 Jan 18:40 (-05:00),
    // which is already 16 Jan in UTC
    const nyc = await t.run((ctx) =>
      new SimulatorAmadeus(ctx, company.BLUE).searchFlights({
        origin: "NYC",
        destination: "TLV",
        date: "2027-01-15",
      }),
    );
    expect(refs(nyc)).toEqual(["FL-NYC-05", "FL-NYC-06"]);
  });

  test("no flights on a date outside the catalog", async () => {
    const flights = await t.run((ctx) =>
      new SimulatorAmadeus(ctx, company.ORAN).searchFlights({
        origin: "TLV",
        destination: "LON",
        date: "2026-12-20",
      }),
    );
    expect(flights).toEqual([]);
  });
});

describe("SimulatorAmadeus.searchHotels", () => {
  test("public hotels plus this company's negotiated rate", async () => {
    const nova = await t.run((ctx) =>
      new SimulatorAmadeus(ctx, company.NOVA).searchHotels({
        city: "LON",
        checkIn: "2027-01-11",
        checkOut: "2027-01-14",
      }),
    );
    expect(refs(nova)).toEqual([
      "HT-CORP-NOVA-01",
      "HT-LON-01",
      "HT-LON-02",
      "HT-LON-03",
      "HT-LON-04",
      "HT-LON-05",
    ]);
  });

  test("never another company's negotiated rate", async () => {
    const galil = await t.run((ctx) =>
      new SimulatorAmadeus(ctx, company.GALIL).searchHotels({
        city: "LON",
        checkIn: "2027-01-11",
        checkOut: "2027-01-14",
      }),
    );
    expect(refs(galil)).not.toContain("HT-CORP-NOVA-01");
    expect(galil.every((h) => h.companyId === undefined)).toBe(true);
  });

  test("the rate must be valid for every night of the stay", async () => {
    const search = (checkIn: string, checkOut: string) =>
      t.run((ctx) =>
        new SimulatorAmadeus(ctx, company.NOVA).searchHotels({
          city: "BER",
          checkIn,
          checkOut,
        }),
      );
    expect(await search("2027-02-26", "2027-03-01")).toHaveLength(5); // last night 28 Feb = validTo
    expect(await search("2027-02-27", "2027-03-02")).toHaveLength(0); // night of 1 Mar not covered
    expect(await search("2026-12-30", "2027-01-02")).toHaveLength(0); // starts before validFrom
    expect(await search("2027-01-14", "2027-01-14")).toHaveLength(0); // zero nights
  });
});

describe("amadeusFor", () => {
  test("simulator mode gives the simulator", async () => {
    await t.run(async (ctx) => {
      expect(amadeusFor(ctx, company.NOVA, "simulator")).toBeInstanceOf(
        SimulatorAmadeus,
      );
    });
  });

  test("defaults to the simulator when AMADEUS_MODE is not set", async () => {
    await t.run(async (ctx) => {
      expect(amadeusFor(ctx, company.NOVA)).toBeInstanceOf(SimulatorAmadeus);
    });
  });

  test("api mode is not available in the prototype", async () => {
    await t.run(async (ctx) => {
      expect(() => amadeusFor(ctx, company.NOVA, "api")).toThrow(
        AmadeusApiNotConfigured,
      );
    });
  });
});
