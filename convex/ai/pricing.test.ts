// Model prices and per-call cost (architecture.md §6.5).
import { describe, expect, test } from "vitest";
import { costUsd, hasPrice, MODEL_PRICES } from "./pricing";

const usage = (inputTokens: number, outputTokens: number, cacheReadTokens = 0, cacheWriteTokens = 0) => ({
  inputTokens,
  outputTokens,
  cacheReadTokens,
  cacheWriteTokens,
});

describe("costUsd", () => {
  test("input and output at the model's price per million tokens", () => {
    // Sonnet 5.6: $2 in / $10 out
    expect(costUsd("claude-sonnet-5-6", usage(1_000_000, 0))).toBeCloseTo(2);
    expect(costUsd("claude-sonnet-5-6", usage(0, 1_000_000))).toBeCloseTo(10);
    expect(costUsd("claude-sonnet-5-6", usage(3000, 800))).toBeCloseTo(0.006 + 0.008);
  });

  test("cache reads at the cache price, cache writes at 1.25x input", () => {
    // Opus 5.5: $4 in, cache read $0.20, cache write $5
    expect(costUsd("claude-opus-5-5", usage(0, 0, 1_000_000, 0))).toBeCloseTo(0.2);
    expect(costUsd("claude-opus-5-5", usage(0, 0, 0, 1_000_000))).toBeCloseTo(5);
  });

  test("Haiku 5.5 is the cheapest model", () => {
    expect(costUsd("claude-haiku-5-5", usage(2000, 50))).toBeCloseTo(0.0002 + 0.000025);
  });

  test("an unknown model is an error, not a free call", () => {
    expect(() => costUsd("claude-3-5-sonnet", usage(1, 1))).toThrow(/No price/);
  });

  test("zero usage costs nothing", () => {
    expect(costUsd("claude-opus-5-5", usage(0, 0))).toBe(0);
  });

  test("a Batches API call costs half (ADR-12)", () => {
    const full = costUsd("claude-opus-5-5", usage(1_000_000, 1_000_000));
    expect(full).toBe(24);
    expect(costUsd("claude-opus-5-5", usage(1_000_000, 1_000_000), { batch: true })).toBe(12);
  });
});

describe("MODEL_PRICES", () => {
  test("covers every model of architecture.md §4.1", () => {
    for (const model of ["claude-haiku-5-5", "claude-sonnet-5-6", "claude-opus-5-5"]) {
      expect(hasPrice(model)).toBe(true);
    }
  });

  test("does not treat Object prototype keys as models", () => {
    expect(hasPrice("toString")).toBe(false);
    expect(Object.keys(MODEL_PRICES)).toHaveLength(3);
  });
});
