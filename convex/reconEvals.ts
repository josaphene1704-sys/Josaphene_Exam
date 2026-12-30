"use node";
// Component-3 evals (architecture.md §4.5, spec.md §9.4): runs the reconciliation of ONE
// synthetic company through the real path (createRun → runMatching → explanations → checks →
// recordExplanations) and returns what came out, with its cost and duration.
// evals/recon.ts calls it once per company through `npx convex run`.
//
// - The explanations go as ONE direct call, not through the Batches API: the same prompt, the
//   same request, the same code checks, but no wait of up to 24 hours. The run itself uses the
//   Batches API at half the price; the report gives both costs.
// - Every call to Claude here is real and billed. Nothing runs it automatically (not in CI).
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, type ActionCtx } from "./_generated/server";
import { getDefaultClient, type ClaudeClient } from "./ai/claude";
import { BATCH_DISCOUNT } from "./ai/pricing";
import { meteredClient } from "./evals";
import { explainDirect } from "./reconAgent";
import type { ReconEvalResult } from "./reconEvalData";

type Ctx = Pick<ActionCtx, "runQuery" | "runMutation">;

export type ReconEvalRun = ReconEvalResult & {
  companyCode: string;
  durationMs: number; // the whole run, from start to pending_review (direct call, no batch wait)
  calls: number;
  costUsd: number; // as called here (standard price)
  batchCostUsd: number; // the same tokens at the Batches API price, as in production
  models: string[];
};

export async function runCompanyWith(
  ctx: Ctx,
  { companyCode, period }: { companyCode: string; period: string },
  base: ClaudeClient,
): Promise<ReconEvalRun> {
  const started = Date.now();
  const runId = await ctx.runMutation(internal.reconEvalData.startRun, { companyCode, period });
  await ctx.runMutation(internal.reconRun.runMatching, { runId, inline: true });
  const { client, meter } = meteredClient(base);
  await explainDirect(ctx, runId, client);
  const durationMs = Date.now() - started;
  const result = await ctx.runQuery(internal.reconEvalData.result, { runId });
  return {
    companyCode,
    durationMs,
    calls: meter.calls,
    costUsd: meter.costUsd,
    batchCostUsd: meter.costUsd * BATCH_DISCOUNT,
    models: [...meter.models],
    ...result,
  };
}

export const runCompany = internalAction({
  args: { companyCode: v.string(), period: v.string() },
  handler: async (ctx, args): Promise<ReconEvalRun> => runCompanyWith(ctx, args, getDefaultClient()),
});
