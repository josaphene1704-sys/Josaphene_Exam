"use node";
// Component-3 evals (architecture.md §4.5, spec.md §9.4): runs the reconciliation of ONE
// synthetic company through the real path (its raw client report uploaded → createRun →
// normalization → checks → runMatching → explanations → checks → recordExplanations) and returns
// what came out, with its cost and duration.
// evals/recon.ts calls it once per company through `npx convex run`.
//
// - The normalization and the explanations go as direct calls, not through the Batches API: the
//   same prompts, the same requests, the same code checks, but no wait of up to 24 hours. The run itself uses the
//   Batches API at half the price; the report gives both costs.
// - Every call to Claude here is real and billed. Nothing runs it automatically (not in CI).
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { getDefaultClient, type ClaudeClient } from "./ai/claude";
import { BATCH_DISCOUNT } from "./ai/pricing";
import { meteredClient } from "./evals";
import { explainDirect } from "./reconAgent";
import type { ReconEvalReport, ReconEvalResult } from "./reconEvalData";
import { normalizeDirect } from "./reconNormalize";

type Ctx = Pick<ActionCtx, "runQuery" | "runMutation" | "storage">; // storage: read by the normalization

/** A raw client report, already uploaded by evals/recon.ts (reconEvalData.uploadUrl). */
export type RawReport = { fileName: string; storageId: Id<"_storage"> };

export type ReconEvalRun = ReconEvalResult & {
  companyCode: string;
  reports: ReconEvalReport[]; // the raw client reports, normalized
  durationMs: number; // the whole run, from start to pending_review (direct calls, no batch wait)
  calls: number;
  costUsd: number; // as called here (standard price)
  batchCostUsd: number; // the same tokens at the Batches API price, as in production
  models: string[];
};

export async function runCompanyWith(
  ctx: Ctx,
  { companyCode, period, reports = [] }: { companyCode: string; period: string; reports?: RawReport[] },
  base: ClaudeClient,
): Promise<ReconEvalRun> {
  const started = Date.now();
  for (const raw of reports) {
    const added = await ctx.runMutation(internal.reconEvalData.addReport, {
      companyCode,
      period,
      fileName: raw.fileName,
      storageId: raw.storageId,
    });
    if (!added.ok) throw new Error(`${raw.fileName}: ${added.error}`);
  }
  const runId = await ctx.runMutation(internal.reconEvalData.startRun, { companyCode, period });
  const { client, meter } = meteredClient(base);
  const first = await ctx.runMutation(internal.reconRun.runMatching, { runId, inline: true });
  if (first.normalizing) {
    await normalizeDirect(ctx, runId, client);
    await ctx.runMutation(internal.reconRun.runMatching, { runId, inline: true });
  }
  await explainDirect(ctx, runId, client);
  const durationMs = Date.now() - started;
  const result = await ctx.runQuery(internal.reconEvalData.result, { runId });
  const normalized = await ctx.runQuery(internal.reconEvalData.normalized, { runId });
  return {
    companyCode,
    reports: normalized,
    durationMs,
    calls: meter.calls,
    costUsd: meter.costUsd,
    batchCostUsd: meter.costUsd * BATCH_DISCOUNT,
    models: [...meter.models],
    ...result,
  };
}

export const runCompany = internalAction({
  args: {
    companyCode: v.string(),
    period: v.string(),
    reports: v.optional(v.array(v.object({ fileName: v.string(), storageId: v.id("_storage") }))),
  },
  handler: async (ctx, args): Promise<ReconEvalRun> => runCompanyWith(ctx, args, getDefaultClient()),
});
