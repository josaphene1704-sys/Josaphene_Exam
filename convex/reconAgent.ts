"use node";
// Flow 3, the Claude side (spec.md §3.4 step 5, architecture.md §2.3). Jobs scheduled by reconRun.ts:
// - explain: every discrepancy of the run in ONE request, sent through the Batches API (half
//   price, ADR-12); then poll every minute until the batch ended.
// - poll: once ended, every explanation is checked in code (lib/recon.ts): Hebrew, short, and
//   every number in it appears in that discrepancy's own lines. A missing or failed one, or a
//   batch that failed or never ended → the code's fixed Hebrew text. The run then goes to
//   pending_review with an explanation on every discrepancy.
// The model never sees a full name (lines carry TRV codes; descriptions are scrubbed of PII) and
// never decides anything: the discrepancies and every amount were computed before (lib/match.ts).
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import {
  AiOutputError,
  callStructured,
  collectBatch,
  submitBatch,
  type BatchClient,
  type BatchOutcome,
  type ClaudeClient,
  type SubmittedBatch,
} from "./ai/claude";
import { RECON_EXPLAIN_V1 } from "./ai/prompts/recon_explain_v1";
import { ReconExplainOutput } from "./ai/schemas";
import { checkExplanations, explainUserContent } from "./lib/recon";
import type { ExplainInput } from "./reconRun";

/** How often a submitted batch is checked. */
export const POLL_MS = 60_000;
/** A batch ends within 24 hours; after this the run gets the fixed explanations. */
export const MAX_WAIT_MS = 25 * 60 * 60 * 1000;

type Ctx = Pick<ActionCtx, "runQuery" | "runMutation" | "scheduler">;

function requestOptions(input: ExplainInput) {
  return {
    kind: "recon_explain" as const,
    companyId: input.companyId,
    promptVersion: RECON_EXPLAIN_V1.version,
    system: RECON_EXPLAIN_V1.system,
    userContent: explainUserContent(input.items),
    schema: ReconExplainOutput,
  };
}

/** The checked explanations on the run, which then goes to pending_review. `output` null = all fixed. */
async function record(
  ctx: Pick<ActionCtx, "runMutation">,
  runId: Id<"recon_runs">,
  input: ExplainInput,
  output: ReconExplainOutput | null,
) {
  const checked = checkExplanations(output, input.items);
  await ctx.runMutation(internal.reconRun.recordExplanations, {
    runId,
    explanations: input.items.map((item) => ({ discrepancyId: item.discrepancyId, ...checked.get(item.key)! })),
  });
}

/** Sends the batch. If it cannot be sent (no model configured, API error) → the fixed explanations at once. */
export async function explainWith(ctx: Ctx, runId: Id<"recon_runs">, client?: BatchClient) {
  const input = await ctx.runQuery(internal.reconRun.explainInput, { runId });
  if (!input) return;
  let submitted: SubmittedBatch;
  try {
    submitted = await submitBatch([{ ...requestOptions(input), customId: runId }], client);
  } catch (error) {
    console.error("reconciliation: the explanations batch was not sent", error instanceof Error ? error.message : error);
    await record(ctx, runId, input, null);
    return;
  }
  await ctx.runMutation(internal.reconRun.setBatch, {
    runId,
    batchId: submitted.batchId,
    submittedAt: submitted.submittedAt,
  });
  await ctx.scheduler.runAfter(POLL_MS, internal.reconAgent.poll, { runId, ...submitted });
}

/** One check of the batch: ended → record; still running → check again in a minute, up to MAX_WAIT_MS. */
export async function pollWith(
  ctx: Ctx,
  args: { runId: Id<"recon_runs"> } & SubmittedBatch,
  client?: BatchClient,
) {
  const input = await ctx.runQuery(internal.reconRun.explainInput, { runId: args.runId });
  if (!input) return; // the run is no longer waiting for explanations
  let outcome: BatchOutcome<ReconExplainOutput>;
  try {
    outcome = await collectBatch(
      ctx,
      {
        kind: "recon_explain",
        companyId: input.companyId,
        promptVersion: RECON_EXPLAIN_V1.version,
        schema: ReconExplainOutput,
        customIds: [args.runId],
        batchId: args.batchId,
        model: args.model,
        submittedAt: args.submittedAt,
      },
      client,
    );
  } catch (error) {
    // A network or API error while checking: the batch is still there, check again next time
    console.error("reconciliation: batch check failed", error instanceof Error ? error.message : error);
    outcome = { status: "processing" };
  }
  if (outcome.status === "processing") {
    if (Date.now() - args.submittedAt > MAX_WAIT_MS) {
      await record(ctx, args.runId, input, null);
      return;
    }
    await ctx.scheduler.runAfter(POLL_MS, internal.reconAgent.poll, args);
    return;
  }
  const result = outcome.results.get(args.runId);
  await record(ctx, args.runId, input, result?.ok ? result.data : null);
}

/** Evals only: the same request as one direct call (no batch wait), the same checks, the same record. */
export async function explainDirect(
  ctx: Pick<ActionCtx, "runQuery" | "runMutation">,
  runId: Id<"recon_runs">,
  client: ClaudeClient,
) {
  const input = await ctx.runQuery(internal.reconRun.explainInput, { runId });
  if (!input) return;
  let output: ReconExplainOutput | null = null;
  try {
    output = (await callStructured(ctx, requestOptions(input), client)).data;
  } catch (error) {
    if (!(error instanceof AiOutputError)) console.error("reconciliation: Claude call failed", error);
  }
  await record(ctx, runId, input, output);
}

export const explain = internalAction({
  args: { runId: v.id("recon_runs") },
  handler: async (ctx, { runId }) => {
    await explainWith(ctx, runId);
    return null;
  },
});

export const poll = internalAction({
  args: { runId: v.id("recon_runs"), batchId: v.string(), model: v.string(), submittedAt: v.number() },
  handler: async (ctx, args) => {
    await pollWith(ctx, args);
    return null;
  },
});
