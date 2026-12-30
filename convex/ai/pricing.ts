// Model prices and per-call cost (architecture.md §6.5, spec.md §7.4).
// One place for prices: changing a model means adding its row here first,
// otherwise the Claude wrapper refuses to call it (convex/ai/claude.ts).

/** USD per million tokens. */
export type ModelPrice = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
};

export type TokenUsage = {
  inputTokens: number; // uncached input only
  outputTokens: number; // includes thinking tokens
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

// 5-minute cache writes cost 1.25x the input price.
const CACHE_WRITE_MULTIPLIER = 1.25;

function price(input: number, output: number, cacheRead: number): ModelPrice {
  return { input, output, cacheRead, cacheWrite: input * CACHE_WRITE_MULTIPLIER };
}

// Anthropic price list, December 2026 (spec.md §7.4).
// Haiku 5.5: cache read at 0.1x input. Its higher price above 100K input tokens
// is not modelled: every call here is capped far below that (architecture.md §6.4).
export const MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {
  "claude-haiku-5-5": price(0.1, 0.5, 0.01),
  "claude-sonnet-5-6": price(2, 10, 0.1),
  "claude-opus-5-5": price(4, 20, 0.2),
};

export function hasPrice(model: string): boolean {
  return Object.hasOwn(MODEL_PRICES, model);
}

/** Message Batches API: every token at half price (ADR-12). */
export const BATCH_DISCOUNT = 0.5;

/** Cost of one call in USD, from the token usage the API reported. `batch`: sent through the Batches API. */
export function costUsd(model: string, usage: TokenUsage, options: { batch?: boolean } = {}): number {
  if (!hasPrice(model)) throw new Error(`No price for model "${model}" in convex/ai/pricing.ts`);
  const p = MODEL_PRICES[model];
  const full =
    (usage.inputTokens * p.input +
      usage.outputTokens * p.output +
      usage.cacheReadTokens * p.cacheRead +
      usage.cacheWriteTokens * p.cacheWrite) /
    1_000_000;
  return options.batch ? full * BATCH_DISCOUNT : full;
}
