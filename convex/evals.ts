"use node";
// Component-1 evals (architecture.md §4.5, spec.md §9.2): runs ONE seeded request through the
// whole pipeline (steps 3-9) and returns what came out, with the cost and latency of that
// request only. evals/run.ts calls it once per request through `npx convex run`.
//
// - Every call to Claude here is real and billed. Nothing runs it automatically (not in CI).
// - Synthetic companies only (convex/evalData.ts). It never approves or sends (ADR-11).
// - --select-model replaces the selection model for this run only, through the client's
//   modelOverride; ai_calls logs the model actually used.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, type ActionCtx } from "./_generated/server";
import { getDefaultClient, tokenUsage, type ClaudeClient } from "./ai/claude";
import { costUsd } from "./ai/pricing";
import type { EvalRequestResult } from "./evalData";
import { runPipelineWith, type PipelineOutcome } from "./pipeline";

type Ctx = Pick<ActionCtx, "runQuery" | "runMutation">;

export type EvalRun = EvalRequestResult & {
  sourceRef: string;
  outcome: PipelineOutcome;
  latencyMs: number;
  calls: number;
  costUsd: number;
  models: string[];
};

/** Wraps a client to count the calls, models and cost of one request. */
export function meteredClient(base: ClaudeClient, selectModel?: string) {
  const meter = { calls: 0, costUsd: 0, models: new Set<string>() };
  const client: ClaudeClient = {
    ...(selectModel ? { modelOverride: { select: selectModel } } : {}),
    messages: {
      create: async (body) => {
        meter.calls += 1;
        meter.models.add(body.model);
        const response = await base.messages.create(body);
        meter.costUsd += costUsd(body.model, tokenUsage(response));
        return response;
      },
    },
  };
  return { client, meter };
}

export async function runOneWith(
  ctx: Ctx,
  { sourceRef, selectModel }: { sourceRef: string; selectModel?: string },
  base: ClaudeClient,
): Promise<EvalRun> {
  const requestId = await ctx.runQuery(internal.evalData.findRequest, { sourceRef });
  if (!requestId) {
    throw new Error(`No synthetic request ${sourceRef}. Load the data first: npx convex run seed:default`);
  }
  const { client, meter } = meteredClient(base, selectModel);
  const started = Date.now();
  const outcome = await runPipelineWith(ctx, requestId, client);
  const latencyMs = Date.now() - started;
  const result = await ctx.runQuery(internal.evalData.resultFor, { requestId });
  return {
    sourceRef,
    outcome,
    latencyMs,
    calls: meter.calls,
    costUsd: meter.costUsd,
    models: [...meter.models],
    ...result,
  };
}

export const runOne = internalAction({
  args: { sourceRef: v.string(), selectModel: v.optional(v.string()) },
  handler: async (ctx, args): Promise<EvalRun> => runOneWith(ctx, args, getDefaultClient()),
});
