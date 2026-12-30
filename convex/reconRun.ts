// Flow 3: the monthly reconciliation run, database side (spec.md §3.4, architecture.md §2.3).
// Every step here is code; the Claude side (explanations, Batches API) is in reconAgent.ts.
//
//   queued → [normalizing: the client reports uploaded for the month, reconNormalize.ts, ADR-31
//   → queued again] → matching (lib/match.ts, one company, one month) → explaining (one Batch
//   request with every discrepancy, reconAgent.ts) → pending_review (an explanation on every
//   discrepancy).
//
// Nothing here sets a run to approved / sent: only the accountant's tenant mutation in
// reconciliation.ts does (ADR-11, humanGate.test.ts). The trip lines and invoices are read from
// the tables the seed loads (simulator of Amadeus and Priority); the client lines come from the
// uploaded reports, or from the seed when none was uploaded.
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { reconcile } from "./lib/match";
import type { TravelerName } from "./lib/pii";
import { previousPeriod, type ExplainItem } from "./lib/recon";
import { fileKind, MAX_FILE_BYTES, reportBaseName } from "./lib/reportFiles";
import { money } from "./schema";

/** Rows read per source for one company and month: far above a real month (spec: ~25 lines a report). */
export const MAX_LINES = 2000;

/** Client reports per company and month (spec: one or a few). */
export const MAX_REPORTS = 50;
/** Travelers of one company read for pseudonymization. */
const MAX_TRAVELERS = 5000;

export const ACTIVE: Doc<"recon_runs">["status"][] = ["queued", "normalizing", "matching", "explaining"];
export const DONE: Doc<"recon_runs">["status"][] = ["approved", "sent"];

/** The runs of one company and month. */
export async function runsOf(ctx: QueryCtx, companyId: Id<"companies">, period: string) {
  return await ctx.db
    .query("recon_runs")
    .withIndex("by_company_period", (q) => q.eq("companyId", companyId).eq("period", period))
    .take(100);
}

/** The client reports of one company and month. */
export async function reportsOf(ctx: QueryCtx, companyId: Id<"companies">, period: string) {
  return await ctx.db
    .query("expense_reports")
    .withIndex("by_company_period", (q) => q.eq("companyId", companyId).eq("period", period))
    .take(MAX_REPORTS + 1);
}

/**
 * A new run for one company and month, status queued, and its matching scheduled.
 * Refused while another run of that month is in progress, or once one was approved.
 * A run of the month waiting for review (pending_review) is replaced when a person starts the
 * month again (status superseded: no decision, approval or report on it any more, ADR-33), so a
 * month never holds two runs to approve. The monthly cron never replaces a person's review work:
 * it is refused (RUN_PENDING_REVIEW) and skips that company.
 * `startedBy` unset = the monthly cron. `schedule: false` (evals only): the caller runs the steps.
 */
export async function createRun(
  ctx: MutationCtx,
  companyId: Id<"companies">,
  period: string,
  { startedBy, schedule = true }: { startedBy?: Id<"users">; schedule?: boolean } = {},
): Promise<Id<"recon_runs">> {
  const runs = await runsOf(ctx, companyId, period);
  if (runs.some((r) => ACTIVE.includes(r.status))) throw new ConvexError("RUN_IN_PROGRESS");
  if (runs.some((r) => DONE.includes(r.status))) throw new ConvexError("RUN_ALREADY_APPROVED");
  const waiting = runs.filter((r) => r.status === "pending_review");
  if (waiting.length > 0 && !startedBy) throw new ConvexError("RUN_PENDING_REVIEW");

  const now = Date.now();
  const runId = await ctx.db.insert("recon_runs", {
    companyId,
    period,
    status: "queued",
    startedAt: now,
    ...(startedBy ? { startedBy } : {}),
  });
  for (const old of waiting) {
    await ctx.db.patch("recon_runs", old._id, { status: "superseded", supersededBy: runId, supersededAt: now });
    await ctx.db.insert("audit_logs", {
      companyId,
      actorType: "user",
      actorId: startedBy,
      action: "recon.superseded",
      entityTable: "recon_runs",
      entityId: old._id,
      details: JSON.stringify({ period, by: runId }),
      at: now,
    });
  }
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
 * The next step of a queued run. Client reports uploaded for the month → normalizing first (the
 * normalization job puts the run back to queued when done). Else matching: the matcher on this
 * company's lines of the month, the discrepancies saved with an empty explanation, then the
 * explanations job. No discrepancy → straight to pending_review.
 * `inline` (evals only): the next job is not scheduled; the caller runs it.
 */
export const runMatching = internalMutation({
  args: { runId: v.id("recon_runs"), inline: v.optional(v.boolean()) },
  handler: async (ctx, { runId, inline }): Promise<{ discrepancies: number; normalizing?: number }> => {
    const run = await ctx.db.get("recon_runs", runId);
    if (run?.status !== "queued") return { discrepancies: 0 };
    const { companyId, period } = run;

    const uploaded = (await reportsOf(ctx, companyId, period)).filter((r) => r.status === "uploaded");
    if (uploaded.length > 0) {
      await ctx.db.patch("recon_runs", runId, { status: "normalizing" });
      for (const r of uploaded) await ctx.db.patch("expense_reports", r._id, { status: "normalizing", runId });
      if (!inline) await ctx.scheduler.runAfter(0, internal.reconNormalize.normalize, { runId });
      return { discrepancies: 0, normalizing: uploaded.length };
    }

    await ctx.db.patch("recon_runs", runId, { status: "matching" });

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

// ---------- client reports (ADR-31) ----------

export type AddReportResult =
  | { ok: true; reportId: Id<"expense_reports"> }
  | { ok: false; error: "UNSUPPORTED_FILE" | "FILE_TOO_LARGE" | "TOO_MANY_REPORTS" | "RUN_IN_PROGRESS" | "RUN_ALREADY_APPROVED" };

/**
 * A client report uploaded to File Storage, waiting for the next run of its month. A report
 * with the same name (any format) still waiting is replaced. Refused while a run of the month is
 * in progress or once one was approved. A refused file is deleted at once, so the refusal is a
 * result, not a thrown error (a throw would undo the delete). A file already attached to a
 * report, or no file at all, reads as NOT_FOUND (thrown).
 */
export async function insertReport(
  ctx: MutationCtx,
  args: {
    companyId: Id<"companies">;
    period: string;
    fileName: string;
    storageId: Id<"_storage">;
    uploadedBy?: Id<"users">;
  },
): Promise<AddReportResult> {
  const { companyId, period, storageId } = args;
  const fileName = args.fileName.trim();
  const file = await ctx.db.system.get("_storage", storageId);
  const attached = await ctx.db
    .query("expense_reports")
    .withIndex("by_storage", (q) => q.eq("storageId", storageId))
    .first();
  if (!file || attached) throw new ConvexError("NOT_FOUND");

  const refuse = async (error: Extract<AddReportResult, { ok: false }>["error"]): Promise<AddReportResult> => {
    await ctx.storage.delete(storageId);
    return { ok: false, error };
  };
  if (!fileKind(fileName) || fileName.length > 200) return await refuse("UNSUPPORTED_FILE");
  if (file.size > MAX_FILE_BYTES) return await refuse("FILE_TOO_LARGE");
  const runs = await runsOf(ctx, companyId, period);
  if (runs.some((r) => ACTIVE.includes(r.status))) return await refuse("RUN_IN_PROGRESS");
  if (runs.some((r) => DONE.includes(r.status))) return await refuse("RUN_ALREADY_APPROVED");

  const reports = await reportsOf(ctx, companyId, period);
  const base = reportBaseName(fileName);
  const replaced = reports.filter((r) => r.status === "uploaded" && reportBaseName(r.fileName) === base);
  if (reports.length - replaced.length >= MAX_REPORTS) return await refuse("TOO_MANY_REPORTS");
  for (const old of replaced) {
    if (old.storageId) await ctx.storage.delete(old.storageId);
    await ctx.db.delete("expense_reports", old._id);
  }

  const now = Date.now();
  const reportId = await ctx.db.insert("expense_reports", {
    companyId,
    period,
    fileName,
    storageId,
    status: "uploaded",
    uploadedAt: now,
    ...(args.uploadedBy ? { uploadedBy: args.uploadedBy } : {}),
  });
  await ctx.db.insert("audit_logs", {
    companyId,
    actorType: args.uploadedBy ? "user" : "system",
    ...(args.uploadedBy ? { actorId: args.uploadedBy } : {}),
    action: "recon.report_uploaded",
    entityTable: "expense_reports",
    entityId: reportId,
    details: JSON.stringify({ period, size: file.size }),
    at: now,
  });
  return { ok: true, reportId };
}

export type NormalizeInput = {
  companyId: Id<"companies">;
  period: string;
  travelers: TravelerName[];
  reports: { reportId: Id<"expense_reports">; fileName: string; storageId: Id<"_storage"> }[];
};

/** What the normalization job needs: the run's reports and the company's travelers. null unless normalizing. */
export const normalizeInput = internalQuery({
  args: { runId: v.id("recon_runs") },
  handler: async (ctx, { runId }): Promise<NormalizeInput | null> => {
    const run = await ctx.db.get("recon_runs", runId);
    if (run?.status !== "normalizing") return null;
    const { companyId, period } = run;
    const reports = (await reportsOf(ctx, companyId, period)).flatMap((r) =>
      r.status === "normalizing" && r.runId === runId && r.storageId
        ? [{ reportId: r._id, fileName: r.fileName, storageId: r.storageId }]
        : [],
    );
    const travelers = await ctx.db
      .query("travelers")
      .withIndex("by_company_ref", (q) => q.eq("companyId", companyId))
      .take(MAX_TRAVELERS);
    return {
      companyId,
      period,
      travelers: travelers.map((t) => ({ travelerRef: t.travelerRef, displayName: t.displayName })),
      reports,
    };
  },
});

const normalizedLine = v.object({
  lineNo: v.number(),
  travelerRef: v.optional(v.string()),
  pnr: v.optional(v.string()),
  serviceDate: v.string(),
  amount: money,
  description: v.string(),
});

/**
 * The outcome of the normalization. A normalized report replaces the client lines of the month
 * that came from a report of the same name; a failed one adds no line. Every file of the run is
 * deleted. Then the run is queued again and matching is scheduled (not when `inline`, evals).
 */
export const recordNormalized = internalMutation({
  args: {
    runId: v.id("recon_runs"),
    inline: v.optional(v.boolean()),
    reports: v.array(
      v.object({
        reportId: v.id("expense_reports"),
        status: v.union(v.literal("normalized"), v.literal("failed")),
        error: v.optional(v.string()),
        rowCount: v.optional(v.number()),
        lines: v.array(normalizedLine),
        rejectedRows: v.array(v.object({ row: v.number(), reason: v.string() })),
      }),
    ),
  },
  handler: async (ctx, { runId, inline, reports: outcomes }) => {
    const run = await ctx.db.get("recon_runs", runId);
    if (run?.status !== "normalizing") return { recorded: false };
    const { companyId, period } = run;
    const byId = new Map(outcomes.map((o) => [o.reportId, o]));
    const totals = { normalized: 0, failed: 0, lines: 0, rejectedRows: 0 };

    for (const report of await reportsOf(ctx, companyId, period)) {
      if (report.status !== "normalizing" || report.runId !== runId) continue;
      const outcome = byId.get(report._id) ?? { status: "failed" as const, error: "NOT_PROCESSED", lines: [], rejectedRows: [] };
      if (report.storageId) await ctx.storage.delete(report.storageId);

      if (outcome.status === "failed") {
        totals.failed++;
        await ctx.db.patch("expense_reports", report._id, {
          status: "failed",
          error: outcome.error ?? "FAILED",
          storageId: undefined,
        });
        continue;
      }
      const base = reportBaseName(report.fileName);
      const existing = await ctx.db
        .query("expense_lines")
        .withIndex("by_company_period", (q) => q.eq("companyId", companyId).eq("period", period))
        .take(MAX_LINES + 1);
      for (const line of existing) {
        if (reportBaseName(line.sourceFileName) === base) await ctx.db.delete("expense_lines", line._id);
      }
      for (const line of outcome.lines) {
        await ctx.db.insert("expense_lines", {
          companyId,
          period,
          reportId: report._id,
          sourceFileName: report.fileName,
          ...line,
        });
      }
      totals.normalized++;
      totals.lines += outcome.lines.length;
      totals.rejectedRows += outcome.rejectedRows.length;
      await ctx.db.patch("expense_reports", report._id, {
        status: "normalized",
        storageId: undefined,
        rowCount: outcome.rowCount,
        lineCount: outcome.lines.length,
        rejectedRows: outcome.rejectedRows,
      });
    }

    await ctx.db.patch("recon_runs", runId, { status: "queued" });
    await ctx.db.insert("audit_logs", {
      companyId,
      actorType: "system",
      action: "recon.normalized",
      entityTable: "recon_runs",
      entityId: runId,
      details: JSON.stringify(totals),
      at: Date.now(),
    });
    if (!inline) await ctx.scheduler.runAfter(0, internal.reconRun.runMatching, { runId });
    return { recorded: true, ...totals };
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
        // Already running, waiting for review or approved for that month: nothing to do
        if (!(error instanceof ConvexError)) throw error;
      }
    }
    return { period, started };
  },
});
