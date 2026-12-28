// AI call log and monthly usage counters (architecture.md §6.2, §6.5).
import { beforeEach, describe, expect, test } from "vitest";
import { internal } from "./_generated/api";
import { monthOf } from "./aiCalls";
import { newTest, type TestConvex } from "./test.setup";

let t: TestConvex;
beforeEach(() => {
  t = newTest();
});

const call = (overrides: Partial<{ component: "classifier" | "proposals"; costUsd: number; at: number }> = {}) => ({
  component: "proposals" as const,
  model: "claude-sonnet-5-6",
  inputTokens: 3000,
  outputTokens: 800,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: 0.014,
  latencyMs: 1200,
  stopReason: "end_turn",
  validation: "passed" as const,
  promptVersion: "extract.v1",
  at: Date.UTC(2027, 0, 11, 9, 0),
  ...overrides,
});

const counters = () =>
  t.run((ctx) => ctx.db.query("usage_counters").withIndex("by_month_component").collect());

describe("monthOf", () => {
  test("uses the Asia/Jerusalem month, not UTC", () => {
    // 31 Dec 2026 23:30 UTC is already 1 Jan 2027 in Israel (UTC+2)
    expect(monthOf(Date.UTC(2026, 11, 31, 23, 30))).toBe("2027-01");
    expect(monthOf(Date.UTC(2026, 11, 31, 21, 30))).toBe("2026-12");
  });
});

describe("aiCalls.record", () => {
  test("writes one ai_calls row and starts the month's counter", async () => {
    await t.mutation(internal.aiCalls.record, call());
    const rows = await t.run((ctx) => ctx.db.query("ai_calls").withIndex("by_component_at").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ component: "proposals", model: "claude-sonnet-5-6", costUsd: 0.014 });
    expect(await counters()).toMatchObject([{ month: "2027-01", component: "proposals", calls: 1, costUsd: 0.014 }]);
  });

  test("adds up calls and cost per month and component", async () => {
    await t.mutation(internal.aiCalls.record, call({ costUsd: 0.01 }));
    await t.mutation(internal.aiCalls.record, call({ costUsd: 0.02 }));
    await t.mutation(internal.aiCalls.record, call({ component: "classifier", costUsd: 0.0002 }));
    await t.mutation(internal.aiCalls.record, call({ costUsd: 0.05, at: Date.UTC(2027, 1, 3) }));

    const byKey = Object.fromEntries((await counters()).map((c) => [`${c.month}/${c.component}`, c]));
    expect(Object.keys(byKey).sort()).toEqual(["2027-01/classifier", "2027-01/proposals", "2027-02/proposals"]);
    expect(byKey["2027-01/proposals"].calls).toBe(2);
    expect(byKey["2027-01/proposals"].costUsd).toBeCloseTo(0.03);
    expect(byKey["2027-01/classifier"].calls).toBe(1);
    expect(byKey["2027-02/proposals"].costUsd).toBeCloseTo(0.05);
  });

  test("counts failed calls too", async () => {
    await t.mutation(internal.aiCalls.record, call({ costUsd: 0 }));
    await t.mutation(internal.aiCalls.record, { ...call(), validation: "failed", stopReason: "refusal" });
    expect((await counters())[0].calls).toBe(2);
  });
});
