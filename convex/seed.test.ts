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
  bookings: 15,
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

  test("every booking belongs to a traveler of its own company, and every request PNR is a booking", async () => {
    const t = newTest();
    await t.mutation(internal.seed.default, {});
    await t.run(async (ctx) => {
      const companies = await ctx.db.query("companies").withIndex("by_code").collect();
      for (const c of companies) {
        const bookings = await ctx.db
          .query("bookings")
          .withIndex("by_company_pnr", (q) => q.eq("companyId", c._id))
          .collect();
        expect(bookings.length).toBeGreaterThan(0);
        for (const b of bookings) {
          const traveler = await ctx.db.get("travelers", b.travelerId);
          expect(traveler?.companyId).toBe(c._id);
        }
        const requests = await ctx.db
          .query("travel_requests")
          .withIndex("by_company_status_received", (q) => q.eq("companyId", c._id))
          .collect();
        for (const r of requests.filter((x) => x.pnr)) {
          expect(bookings.map((b) => b.pnr)).toContain(r.pnr);
        }
      }
    });
  });

  test("the expected answers cover each of the 40 requests exactly once", () => {
    const requestIds = requestsJson.map((r) => r.id).sort();
    const expectedIds = expectedRequestsJson.requests.map((r) => r.id).sort();
    expect(expectedIds).toEqual(requestIds);
  });

  test("request texts are stored scrubbed and pseudonymized", async () => {
    const t = newTest();
    await t.mutation(internal.seed.default, {});
    const byRef = await t.run(async (ctx) => {
      const out: Record<string, { text: string; piiRemoved: string[] }> = {};
      const companies = await ctx.db.query("companies").withIndex("by_code").collect();
      for (const c of companies) {
        const requests = await ctx.db
          .query("travel_requests")
          .withIndex("by_company_status_received", (q) => q.eq("companyId", c._id))
          .collect();
        for (const r of requests) out[r.sourceRef!] = { text: r.scrubbedText, piiRemoved: r.piiRemoved };
      }
      return out;
    });
    // The synthetic texts hold no card, passport or ID numbers: nothing may be removed
    for (const r of Object.values(byRef)) expect(r.piiRemoved).toEqual([]);
    // Senders' signatures become TRV refs; the rest of the text is unchanged
    expect(byRef["REQ-01"].text).toContain("תודה, TRV-NO10");
    expect(byRef["REQ-01"].text).not.toContain("יואב");
    expect(byRef["REQ-06"].text).toContain("Thanks, TRV-NO17");
    expect(byRef["REQ-14"].text).toContain("תודה, TRV-GA27");
    expect(byRef["REQ-33"].text).toContain("ד״ר TRV-HE10");
    // "עמית" (colleague) in REQ-40 is a word, not the HELIX traveler עמית שגיא
    expect(byRef["REQ-40"].text).toContain("אני ועוד עמית לברלין");
    // Every name that appears in a request text is gone
    for (const name of ["יואב", "מיכל", "Daniel", "אבי", "רונן", "שי,", "ענבל", "Tom", "ליאת", "נועה"]) {
      for (const r of Object.values(byRef)) expect(r.text).not.toContain(name);
    }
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
