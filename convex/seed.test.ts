// The seed loads exactly the synthetic data (spec.md §3.5) and can be re-run.
import { describe, expect, test } from "vitest";
import { internal } from "./_generated/api";
import { newTest } from "./test.setup";

const EXPECTED = {
  companies: 5,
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
