// Flow 3: the monthly reconciliation run, database side (spec.md §3.4, architecture.md §2.3).
// Every step here is code; the Claude side (explanations, Batches API) is in reconAgent.ts.
//
//   queued → matching (lib/match.ts, one company, one month) → explaining (one Batch request with
//   every discrepancy, reconAgent.ts) → pending_review (an explanation on every discrepancy).
//
// Nothing here sets a run to approved / sent: only the accountant's tenant mutation in
// reconciliation.ts does (ADR-11, humanGate.test.ts). The trip lines, invoices and client lines
// are read from the tables the seed loads (simulator); the client report normalization comes
// in #49, before matching.
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { reconcile } from "./lib/match";
import { previousPeriod, type ExplainItem } from "./lib/recon";

/** Rows read per source for one company and month: far above a real month (spec: ~25 lines a report). */
export const MAX_LINES = 2000;

const ACTIVE: Doc<"recon_runs">["status"][] = ["queued", "normalizing", "matching", "explaining"];
const DONE: Doc<"recon_runs">["status"][] = ["approved", "sent"];

/**
 * A new run for one company and month, status queued, and its matching scheduled.
 * Refused while another run of that month is in progress, or once one was approved.
 * `startedBy` unset = the monthly cron. `schedule: false` (evals only): the caller runs the steps.
 */
export async function createRun(
  ctx: MutationCtx,
  companyId: Id<"companies">,
  period: string,
  { startedBy, schedule = true }: { startedBy?: Id<"users">; schedule?: boolean } = {},
): Promise<Id<"recon_runs">> {
  const runs = await ctx.db
    .query("recon_runs")
    .withIndex("by_company_period", (q) => q.eq("companyId", companyId).eq("period", period))
    .take(100);
  if (runs.some((r) => ACTIVE.includes(r.status))) throw new ConvexError("RUN_IN_PROGRESS");
  if (runs.some((r) => DONE.includes(r.status))) throw new ConvexError("RUN_ALREADY_APPROVED");

  const now = Date.now();
  const runId = await ctx.db.insert("recon_runs", {
    companyId,
    period,
    status: "queued",
    startedAt: now,
    ...(startedBy ? { startedBy } : {}),
  });
  await ctx.db.insert("audit_logs", {
    companyId,
    actorType: startedBy ? "user" : "system",
    ...(startedBy ? { actorId: startedBy } : {}),
    action: "recon.start",
    entityTable: "recon_runs",
    entityId: runId,
    details: JSON.stringify({ period }),
    at: now,
  });
  if (schedule) await ctx.scheduler.runAfter(0, internal.reconRun.runMatching, { runId });
  return runId;
}

/** At most MAX_LINES rows: more means a wrong import, not a month to reconcile silently in part. */
function bounded<T>(table: string, rows: T[]): T[] {
  if (rows.length > MAX_LINES) throw new Error(`${table}: more than ${MAX_LINES} lines for one company and month`);
  return rows;
}

/**
 * Matching: the matcher on this company's lines of the month, the discrepancies saved with an
 * empty explanation, then the explanations job. No discrepancy → straight to pending_review.
 * `inline` (evals only): the explanations job is not scheduled; the caller runs it.
 */
export const runMatching = internalMutation({
  args: { runId: v.id("recon_runs"), inline: v.optional(v.boolean()) },
  handler: async (ctx, { runId, inline }) => {
    const run = await ctx.db.get("recon_runs", runId);
    if (run?.status !== "queued") return { discrepancies: 0 };
    await ctx.db.patch("recon_runs", runId, { status: "matching" });
    const { companyId, period } = run;

    const trips = bounded(
      "trip_lines",
      await ctx.db
        .query("trip_lines")
        .withIndex("by_company_period", (q) => q.eq("companyId", companyId).eq("period", period))
        .take(MAX_LINES + 1),
    );
    const invoices = bounded(
      "invoices",
      await ctx.db
        .query("invoices")
        .withIndex("by_company_period", (q) => q.eq("companyId", companyId).eq("period", period))
        .take(MAX_LINES + 1),
    );
    const expenses = bounded(
      "expense_lines",
      await ctx.db
        .query("expense_lines")
        .withIndex("by_company_period", (q) => q.eq("companyId", companyId).eq("period", period))
        .take(MAX_LINES + 1),
    );
    const result = reconcile({
      trips: trips.map((r) => ({ ...r, id: r._id })),
      invoices: invoices.map((r) => ({ ...r, id: r._id })),
      expenses: expenses.map((r) => ({ ...r, id: r._id })),
    });

    for (const d of result.discrepancies) {
      await ctx.db.insert("discrepancies", {
        companyId,
        runId,
        type: d.type,
        ...(d.tripLineId ? { tripLineId: d.tripLineId as Id<"trip_lines"> } : {}),
        invoiceIds: d.invoiceIds as Id<"invoices">[],
        ...(d.expenseLineId ? { expenseLineId: d.expenseLineId as Id<"expense_lines"> } : {}),
        ...(d.against ? { against: d.against } : {}),
        ...(d.amountDiff ? { amountDiff: d.amountDiff } : {}),
        ...(d.currencyMismatch ? { currencyMismatch: true } : {}),
        explanation: "",
        decision: "pending",
      });
    }
    const explain = result.discrepancies.length > 0;
    await ctx.db.patch("recon_runs", runId, {
      status: explain ? "explaining" : "pending_review",
      stats: { ...result.stats, withinTolerance: result.withinTolerance.length },
      suggestedMatches: result.suggestedMatches.map((s) => ({
        invoiceId: s.invoiceId as Id<"invoices">,
        expenseLineId: s.expenseLineId as Id<"expense_lines">,
        dayDiff: s.dayDiff,
        amountDiff: s.amountDiff,
      })),
      unmatchedExpenseLineIds: result.unmatchedExpenseLineIds as Id<"expense_lines">[],
      ...(explain ? {} : { finishedAt: Date.now() }),
    });
    if (explain && !inline) await ctx.scheduler.runAfter(0, internal.reconAgent.explain, { runId });
    return { discrepancies: result.discrepancies.length };
  },
});

export type ExplainInput = {
  companyId: Id<"companies">;
  items: (ExplainItem & { discrepancyId: Id<"discrepancies"> })[];
};

/** What the explanations request needs: every discrepancy of the run with its lines. null unless explaining. */
export const explainInput = internalQuery({
  args: { runId: v.id("recon_runs") },
  handler: async (ctx, { runId }): Promise<ExplainInput | null> => {
    const run = await ctx.db.get("recon_runs", runId);
    if (run?.status !== "explaining") return null;
    const { companyId } = run;
    const own = <T extends { companyId: Id<"companies"> }>(doc: T | null) =>
      doc && doc.companyId === companyId ? doc : null;

    const rows = await ctx.db
      .query("discrepancies")
      .withIndex("by_company_run", (q) => q.eq("companyId", companyId).eq("runId", runId))
      .take(MAX_LINES);
    const items: ExplainInput["items"] = [];
    for (const [i, d] of rows.entries()) {
      const trip = d.tripLineId ? own(await ctx.db.get("trip_lines", d.tripLineId)) : null;
      const invoices = [];
      for (const id of d.invoiceIds) {
        const inv = own(await ctx.db.get("invoices", id));
        if (inv) invoices.push(inv);
      }
      const expense = d.expenseLineId ? own(await ctx.db.get("expense_lines", d.expenseLineId)) : null;
      const line = (r: { serviceDate: string; amount: Doc<"invoices">["amount"]; description: string }) => ({
        date: r.serviceDate,
        amount: r.amount,
        description: r.description,
      });
      items.push({
        discrepancyId: d._id,
        key: `D${i + 1}`,
        type: d.type,
        ticketNumber: trip?.ticketNumber ?? invoices[0]?.ticketNumber,
        pnr: trip?.pnr ?? invoices[0]?.pnr ?? expense?.pnr,
        travelerRef: trip?.travelerRef ?? invoices[0]?.travelerRef ?? expense?.travelerRef,
        ...(trip ? { trip: line(trip) } : {}),
        invoices: invoices.map((inv) => ({ ...line(inv), invoiceNumber: inv.invoiceNumber })),
        ...(expense
          ? { expense: { ...line(expense), sourceFileName: expense.sourceFileName, lineNo: expense.lineNo } }
          : {}),
        ...(d.against ? { against: d.against } : {}),
        ...(d.amountDiff ? { amountDiff: d.amountDiff } : {}),
        ...(d.currencyMismatch ? { currencyMismatch: true } : {}),
      });
    }
    return { companyId, items };
  },
});

/** The batch of the explanations, once submitted. */
export const setBatch = internalMutation({
  args: { runId: v.id("recon_runs"), batchId: v.string(), submittedAt: v.number() },
  handler: async (ctx, { runId, batchId, submittedAt }) => {
    const run = await ctx.db.get("recon_runs", runId);
    if (run?.status !== "explaining") return null;
    await ctx.db.patch("recon_runs", runId, { batchId, batchSubmittedAt: submittedAt });
    return null;
  },
});

/**
 * The checked explanations (lib/recon.ts) on the run's discrepancies, then pending_review.
 * Every discrepancy of the run must get one: an incomplete list changes nothing.
 */
export const recordExplanations = internalMutation({
  args: {
    runId: v.id("recon_runs"),
    explanations: v.array(
      v.object({
        discrepancyId: v.id("discrepancies"),
        explanation: v.string(),
        source: v.union(v.literal("ai"), v.literal("fixed")),
      }),
    ),
  },
  handler: async (ctx, { runId, explanations }) => {
    const run = await ctx.db.get("recon_runs", runId);
    if (run?.status !== "explaining") return { recorded: false };
    const rows = await ctx.db
      .query("discrepancies")
      .withIndex("by_company_run", (q) => q.eq("companyId", run.companyId).eq("runId", runId))
      .take(MAX_LINES);
    const byId = new Map(explanations.map((e) => [e.discrepancyId, e]));
    if (rows.some((d) => !byId.get(d._id)?.explanation.trim())) {
      throw new Error("recordExplanations: every discrepancy of the run needs an explanation");
    }
    for (const d of rows) {
      const e = byId.get(d._id)!;
      await ctx.db.patch("discrepancies", d._id, { explanation: e.explanation.trim(), explanationSource: e.source });
    }
    const now = Date.now();
    await ctx.db.patch("recon_runs", runId, { status: "pending_review", finishedAt: now });
    await ctx.db.insert("audit_logs", {
      companyId: run.companyId,
      actorType: "system",
      action: "recon.pending_review",
      entityTable: "recon_runs",
      entityId: runId,
      details: JSON.stringify({
        discrepancies: rows.length,
        fixedExplanations: explanations.filter((e) => e.source === "fixed").length,
      }),
      at: now,
    });
    return { recorded: true };
  },
});

/** The monthly cron (crons.ts, the 3rd): a run of the month that ended, for every company. */
export const monthly = internalMutation({
  args: {},
  handler: async (ctx) => {
    const period = previousPeriod(Date.now());
    const companies = await ctx.db.query("companies").withIndex("by_code").take(1000);
    let started = 0;
    for (const company of companies) {
      try {
        await createRun(ctx, company._id, period);
        started++;
      } catch (error) {
        // Already running or approved for that month (a person started it): nothing to do
        if (!(error instanceof ConvexError)) throw error;
      }
    }
    return { period, started };
  },
});
