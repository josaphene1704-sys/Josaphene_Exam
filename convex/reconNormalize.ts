"use node";
// Flow 3, step 1: the client expense reports of the month → expense lines (spec.md §3.4 step 1,
// architecture.md §2.3, ADR-31). Scheduled by reconRun.runMatching when reports were uploaded.
// - normalize: every report (CSV, Excel or a text PDF) is read from File Storage and parsed in
//   code (lib/spreadsheet.ts, lib/pdfText.ts),
//   scrubbed and pseudonymized (lib/normalize.ts), then sent as ONE batch, one request per 100
//   rows (half price, ADR-12). Then it polls every minute until the batch ended.
// - poll: once ended, the files are read again (the same rows) and every line is checked in code
//   against its own row. A report with any request that failed is not captured at all: no partial
//   report reaches the matching. Then reconRun.recordNormalized: lines saved, files deleted, run
//   queued again for matching.
// The model never sees a card / passport / ID number or a full name, and never decides anything.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import {
  callStructured,
  collectBatch,
  submitBatch,
  type BatchClient,
  type BatchOutcome,
  type ClaudeClient,
  type SubmittedBatch,
} from "./ai/claude";
import { RECON_NORMALIZE_V1 } from "./ai/prompts/recon_normalize_v1";
import { ReconNormalizeOutput } from "./ai/schemas";
import { checkReport, normalizeUserContent, prepareReport, type PreparedReport } from "./lib/normalize";
import { readReport, SheetError } from "./lib/spreadsheet";
import { MAX_WAIT_MS, POLL_MS } from "./reconAgent";
import type { NormalizeInput } from "./reconRun";

type Ctx = Pick<ActionCtx, "runQuery" | "runMutation" | "scheduler" | "storage">;
type ReportRef = NormalizeInput["reports"][number];

type Prepared =
  | { ref: ReportRef; ok: true; rowCount: number; report: PreparedReport }
  | { ref: ReportRef; ok: false; error: string };

type Outcome = {
  reportId: Id<"expense_reports">;
  status: "normalized" | "failed";
  error?: string;
  rowCount?: number;
  lines: ReturnType<typeof checkReport>["lines"];
  rejectedRows: ReturnType<typeof checkReport>["rejectedRows"];
};

const customId = (reportId: string, chunk: number) => `${reportId}_${chunk}`;

/** Every report of the run read and prepared again: the same file gives the same rows and chunks. */
async function prepareAll(ctx: Pick<ActionCtx, "storage">, input: NormalizeInput): Promise<Prepared[]> {
  const out: Prepared[] = [];
  for (const ref of input.reports) {
    const blob = await ctx.storage.get(ref.storageId);
    if (!blob) {
      out.push({ ref, ok: false, error: "FILE_MISSING" });
      continue;
    }
    try {
      const rows = await readReport(new Uint8Array(await blob.arrayBuffer()), ref.fileName);
      const report = prepareReport(rows, input.travelers);
      if (report.chunks.length === 0) out.push({ ref, ok: false, error: "NO_ROWS" });
      else out.push({ ref, ok: true, rowCount: rows.length, report });
    } catch (error) {
      if (!(error instanceof SheetError)) throw error;
      out.push({ ref, ok: false, error: error.code });
    }
  }
  return out;
}

function requestsOf(input: NormalizeInput, p: Extract<Prepared, { ok: true }>) {
  return p.report.chunks.map((chunk, i) => ({
    kind: "recon_normalize" as const,
    companyId: input.companyId,
    promptVersion: RECON_NORMALIZE_V1.version,
    system: RECON_NORMALIZE_V1.system,
    userContent: normalizeUserContent(p.ref.fileName, input.period, p.report, chunk),
    schema: ReconNormalizeOutput,
    customId: customId(p.ref.reportId, i),
  }));
}

const failed = (reportId: Id<"expense_reports">, error: string): Outcome => ({
  reportId,
  status: "failed",
  error,
  lines: [],
  rejectedRows: [],
});

/**
 * The outcome of each report. `outputs(p)`: the model's answer for each chunk of a prepared
 * report, null for a chunk with no usable answer → the report failed (AI_FAILED).
 */
function outcomesOf(
  input: NormalizeInput,
  prepared: Prepared[],
  outputs: (p: Extract<Prepared, { ok: true }>) => (ReconNormalizeOutput | null)[],
): Outcome[] {
  return prepared.map((p) => {
    if (!p.ok) return failed(p.ref.reportId, p.error);
    const answers = outputs(p);
    if (answers.some((a) => a === null)) return failed(p.ref.reportId, "AI_FAILED");
    const checked = checkReport(p.report, answers as ReconNormalizeOutput[], input.period);
    return { reportId: p.ref.reportId, status: "normalized", rowCount: p.rowCount, ...checked };
  });
}

async function record(
  ctx: Pick<ActionCtx, "runMutation">,
  runId: Id<"recon_runs">,
  reports: Outcome[],
  inline = false,
) {
  await ctx.runMutation(internal.reconRun.recordNormalized, { runId, reports, inline });
}

/** Reads and sends the reports. If the batch cannot be sent: every report failed, the run goes on to matching. */
export async function normalizeWith(ctx: Ctx, runId: Id<"recon_runs">, client?: BatchClient) {
  const input = await ctx.runQuery(internal.reconRun.normalizeInput, { runId });
  if (!input) return;
  const prepared = await prepareAll(ctx, input);
  const requests = prepared.flatMap((p) => (p.ok ? requestsOf(input, p) : []));
  if (requests.length === 0) {
    await record(ctx, runId, outcomesOf(input, prepared, () => []));
    return;
  }
  let submitted: SubmittedBatch;
  try {
    submitted = await submitBatch(requests, client);
  } catch (error) {
    console.error("reconciliation: the normalization batch was not sent", error instanceof Error ? error.message : error);
    await record(ctx, runId, outcomesOf(input, prepared, (p) => p.report.chunks.map(() => null)));
    return;
  }
  await ctx.scheduler.runAfter(POLL_MS, internal.reconNormalize.poll, { runId, ...submitted });
}

/** One check of the batch: ended → check and record; still running → again in a minute, up to MAX_WAIT_MS. */
export async function pollWith(ctx: Ctx, args: { runId: Id<"recon_runs"> } & SubmittedBatch, client?: BatchClient) {
  const input = await ctx.runQuery(internal.reconRun.normalizeInput, { runId: args.runId });
  if (!input) return; // the run is no longer normalizing
  const prepared = await prepareAll(ctx, input);
  const ids = prepared.flatMap((p) => (p.ok ? p.report.chunks.map((_, i) => customId(p.ref.reportId, i)) : []));
  let outcome: BatchOutcome<ReconNormalizeOutput>;
  try {
    outcome = await collectBatch(
      ctx,
      {
        kind: "recon_normalize",
        companyId: input.companyId,
        promptVersion: RECON_NORMALIZE_V1.version,
        schema: ReconNormalizeOutput,
        customIds: ids,
        batchId: args.batchId,
        model: args.model,
        submittedAt: args.submittedAt,
      },
      client,
    );
  } catch (error) {
    console.error("reconciliation: batch check failed", error instanceof Error ? error.message : error);
    outcome = { status: "processing" };
  }
  if (outcome.status === "processing") {
    if (Date.now() - args.submittedAt > MAX_WAIT_MS) {
      await record(ctx, args.runId, outcomesOf(input, prepared, (p) => p.report.chunks.map(() => null)));
      return;
    }
    await ctx.scheduler.runAfter(POLL_MS, internal.reconNormalize.poll, args);
    return;
  }
  const { results } = outcome;
  await record(
    ctx,
    args.runId,
    outcomesOf(input, prepared, (p) =>
      p.report.chunks.map((_, i) => {
        const r = results.get(customId(p.ref.reportId, i));
        return r?.ok ? r.data : null;
      }),
    ),
  );
}

/** Evals only: the same requests as direct calls (no batch wait), the same checks, recorded inline. */
export async function normalizeDirect(
  ctx: Pick<ActionCtx, "runQuery" | "runMutation" | "storage">,
  runId: Id<"recon_runs">,
  client: ClaudeClient,
) {
  const input = await ctx.runQuery(internal.reconRun.normalizeInput, { runId });
  if (!input) return;
  const prepared = await prepareAll(ctx, input);
  const answers = new Map<string, ReconNormalizeOutput | null>();
  for (const p of prepared) {
    if (!p.ok) continue;
    for (const { customId: id, ...request } of requestsOf(input, p)) {
      try {
        answers.set(id, (await callStructured(ctx, request, client)).data);
      } catch (error) {
        console.error("reconciliation: normalization call failed", error instanceof Error ? error.message : error);
        answers.set(id, null);
      }
    }
  }
  await record(
    ctx,
    runId,
    outcomesOf(input, prepared, (p) => p.report.chunks.map((_, i) => answers.get(customId(p.ref.reportId, i)) ?? null)),
    true,
  );
}

export const normalize = internalAction({
  args: { runId: v.id("recon_runs") },
  handler: async (ctx, { runId }) => {
    await normalizeWith(ctx, runId);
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
