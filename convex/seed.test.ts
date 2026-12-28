// The seed loads exactly the synthetic data (spec.md §3.5) and can be re-run.
import { describe, expect, test } from "vitest";
import { internal } from "./_generated/api";
import { newTest } from "./test.setup";
import requestsJson from "../data/requests.json";
import expectedRequestsJson from "../data/expected/requests.json";

const EXPECTED = {
  companies: 5,
  company_contacts: 10,
  travelers: 53,
  policies: 5,
  travel_requests: 40,
  flights_hotels: 120,
  trip_lines: 57,
  invoices: 60,
  expense_lines: 51,
} as const;

describe("seed", () => {
  test("loads the exact counts, and the same counts on a second run", async () => {
    const t = newTest();
    const first = await t.mutation(internal.seed.default, {});
    expect(first.inserted).toEqual(EXPECTED);

    const second = await t.mutation(internal.seed.default, {});
    expect(second.inserted).toEqual(EXPECTED);
    for (const [table, n] of Object.entries(EXPECTED)) {
      expect(second.deleted[table]).toBe(n);
    }
  });

  test("every company has its approved policy as the active one", async () => {
    const t = newTest();
    await t.mutation(internal.seed.default, {});
    await t.run(async (ctx) => {
      const companies = await ctx.db.query("companies").withIndex("by_code").collect();
      for (const c of companies) {
        expect(c.activePolicyId).toBeDefined();
        const policy = await ctx.db.get("policies", c.activePolicyId!);
        expect(policy?.companyId).toBe(c._id);
        expect(policy?.status).toBe("approved");
      }
    });
  });

  test("every request is linked to a traveler of its own company", async () => {
    const t = newTest();
    await t.mutation(internal.seed.default, {});
    await t.run(async (ctx) => {
      const companies = await ctx.db.query("companies").withIndex("by_code").collect();
      for (const c of companies) {
        const requests = await ctx.db
          .query("travel_requests")
          .withIndex("by_company_status_received", (q) => q.eq("companyId", c._id))
          .collect();
        expect(requests).toHaveLength(8);
        for (const r of requests) {
          const traveler = await ctx.db.get("travelers", r.travelerId!);
          expect(traveler?.companyId).toBe(c._id);
        }
      }
    });
  });

  test("every traveler ref in the reconciliation lines is a traveler of that company", async () => {
    const t = newTest();
    await t.mutation(internal.seed.default, {});
    await t.run(async (ctx) => {
      const companies = await ctx.db.query("companies").withIndex("by_code").collect();
      for (const c of companies) {
        const refs = new Set(
          (
            await ctx.db
              .query("travelers")
              .withIndex("by_company_ref", (q) => q.eq("companyId", c._id))
              .collect()
          ).map((tr) => tr.travelerRef),
        );
        const lines = await ctx.db
          .query("trip_lines")
          .withIndex("by_company_period", (q) => q.eq("companyId", c._id))
          .collect();
        for (const line of lines) expect(refs).toContain(line.travelerRef);
      }
    });
  });

  test("the expected answers cover each of the 40 requests exactly once", () => {
    const requestIds = requestsJson.map((r) => r.id).sort();
    const expectedIds = expectedRequestsJson.requests.map((r) => r.id).sort();
    expect(expectedIds).toEqual(requestIds);
  });

  test("does not pre-fill reconciliation results", async () => {
    const t = newTest();
    await t.mutation(internal.seed.default, {});
    const discrepancies = await t.run((ctx) => ctx.db.query("discrepancies").withIndex("by_company_run").take(1));
    expect(discrepancies).toHaveLength(0);
  });

  test("refuses to wipe a deployment that holds a non-synthetic company", async () => {
    const t = newTest();
    await t.run((ctx) =>
      ctx.db.insert("companies", { name: "Real Co", code: "REAL", sector: "other", isActive: true }),
    );
    await expect(t.mutation(internal.seed.default, {})).rejects.toThrow(/Refusing to reset/);
  });
});
