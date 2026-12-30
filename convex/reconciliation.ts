// Flow 3: the accountant's side of the monthly reconciliation (spec.md §3.4, architecture.md §2.3).
// Upload the client's expense reports, start a run, review it (discrepancies with their source
// lines), decide on each discrepancy, approve the run, export the report (Excel / PDF, built in the
// browser from exportReport), mark it as sent. These are the only functions that set a run to
// `approved` or `sent`; none of them is internal, so no AI flow or scheduled job can reach them
// (ADR-11, humanGate.test.ts). Nothing is sent to the client from code (spec §4).
//
// - accountant, manager or admin only, and only within the caller's company (lib/tenant.ts).
// - a decision only while the run is pending_review; approval only when every discrepancy has one.
// - the report only after approval (ADR-32).
// - every action is written to audit_logs.
// - names are put back (TRV ref → display name) for the accountant and the client only; the
//   stored lines and texts keep the TRV refs.
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { rehydrate, type TravelerName } from "./lib/pii";
import { isPeriod } from "./lib/recon";
import { clientReport, type ClientReport, type ReviewItem, type RunStats, type SourceLine } from "./lib/reconReport";
import { ownedBy, tenantMutation, tenantQuery } from "./lib/tenant";
import { companyTravelers } from "./proposals";
import { createRun, DONE, insertReport, MAX_LINES, reportsOf, type AddReportResult } from "./reconRun";

export const RECON_ROLES: readonly Doc<"staff">["role"][] = ["accountant", "manager", "admin"];

type TenantCtx<C> = C & { companyId: Id<"companies">; staff: Doc<"staff"> };

function requireReconRole(staff: Doc<"staff">) {
  if (!RECON_ROLES.includes(staff.role)) throw new ConvexError("FORBIDDEN_ROLE");
}

function checkPeriod(period: string) {
  if (!isPeriod(period)) throw new ConvexError("INVALID_PERIOD");
}

async function audit(
  ctx: TenantCtx<MutationCtx>,
  action: string,
  entityTable: string,
  entityId: string,
  details: object,
) {
  await ctx.db.insert("audit_logs", {
    companyId: ctx.companyId,
    actorType: "user",
    actorId: ctx.staff.userId,
    action,
    entityTable,
    entityId,
    details: JSON.stringify(details),
    at: Date.now(),
  });
}

/** A one-time URL to upload one client report file (File Storage). Then addReport. */
export const generateUploadUrl = tenantMutation({
  args: {},
  handler: async (ctx): Promise<string> => {
    requireReconRole(ctx.staff);
    return await ctx.storage.generateUploadUrl();
  },
});

/**
 * The uploaded file as the client's expense report of a month (CSV, Excel or PDF, up to 10MB), read at
 * the next run of that month. A refused file is deleted: the result says why (reconRun.insertReport).
 */
export const addReport = tenantMutation({
  args: { period: v.string(), storageId: v.id("_storage"), fileName: v.string() },
  handler: async (ctx, { period, storageId, fileName }): Promise<AddReportResult> => {
    requireReconRole(ctx.staff);
    checkPeriod(period);
    return await insertReport(ctx, { companyId: ctx.companyId, period, fileName, storageId, uploadedBy: ctx.staff.userId });
  },
});

/** The client reports of a month: status, counts and the row numbers not captured. Never the file. */
export const reports = tenantQuery({
  args: { period: v.string() },
  handler: async (ctx, { period }) => {
    requireReconRole(ctx.staff);
    checkPeriod(period);
    return (await reportsOf(ctx, ctx.companyId, period)).map((r) => ({
      _id: r._id,
      fileName: r.fileName,
      status: r.status,
      uploadedAt: r.uploadedAt,
      rowCount: r.rowCount ?? null,
      lineCount: r.lineCount ?? null,
      rejectedRows: r.rejectedRows ?? [],
      error: r.error ?? null,
    }));
  },
});

/** Start the reconciliation of one month ("yyyy-mm") for the caller's company. */
export const start = tenantMutation({
  args: { period: v.string() },
  handler: async (ctx, { period }) => {
    requireReconRole(ctx.staff);
    checkPeriod(period);
    return await createRun(ctx, ctx.companyId, period, { startedBy: ctx.staff.userId });
  },
});

async function discrepanciesOf(ctx: TenantCtx<QueryCtx>, runId: Id<"recon_runs">) {
  return await ctx.db
    .query("discrepancies")
    .withIndex("by_company_run", (q) => q.eq("companyId", ctx.companyId).eq("runId", runId))
    .take(MAX_LINES);
}

/** Runs listed on the review screen: the latest months. */
const RUNS_LIMIT = 50;

/** The company's runs, newest month first: status and counts only. */
export const runs = tenantQuery({
  args: {},
  handler: async (ctx) => {
    requireReconRole(ctx.staff);
    const rows = await ctx.db
      .query("recon_runs")
      .withIndex("by_company_period", (q) => q.eq("companyId", ctx.companyId))
      .order("desc")
      .take(RUNS_LIMIT);
    return rows.map((r) => ({
      _id: r._id,
      period: r.period,
      status: r.status,
      discrepancies: r.stats?.discrepancies ?? null,
      startedAt: r.startedAt ?? r._creationTime,
    }));
  },
});

const EMPTY_STATS: RunStats = { totalLines: 0, exactMatched: 0, fuzzyMatched: 0, discrepancies: 0, withinTolerance: 0 };

type Line = Doc<"trip_lines"> | Doc<"invoices"> | Doc<"expense_lines">;

/** A stored line as the accountant reads it: the real name, and TRV refs in the text put back. */
function sourceLine(line: Line, travelers: TravelerName[]): SourceLine {
  const name = line.travelerRef ? travelers.find((t) => t.travelerRef === line.travelerRef)?.displayName : undefined;
  const ref =
    "invoiceNumber" in line ? line.invoiceNumber : "sourceFileName" in line ? `${line.sourceFileName} · ${line.lineNo}` : null;
  return {
    source: "invoiceNumber" in line ? "invoice" : "sourceFileName" in line ? "expense" : "trip",
    ref,
    ticketNumber: "ticketNumber" in line ? (line.ticketNumber ?? null) : null,
    pnr: line.pnr ?? null,
    travelerName: name ?? line.travelerRef ?? null,
    date: line.serviceDate,
    amount: line.amount,
    description: rehydrate(line.description, travelers),
  };
}

/**
 * A run with everything the review needs: each discrepancy with its source lines, the suggested
 * matches, and the client lines with no match. Lines of another company are never read (ownedBy).
 */
async function loadReview(ctx: TenantCtx<QueryCtx>, run: Doc<"recon_runs">) {
  const travelers = (await companyTravelers(ctx, ctx.companyId)).map((t) => ({
    travelerRef: t.travelerRef,
    displayName: t.displayName,
  }));
  const line = async <T extends "trip_lines" | "invoices" | "expense_lines">(table: T, id: Id<T> | undefined) => {
    if (!id) return null;
    const doc = ownedBy((await ctx.db.get(table, id)) as Line | null, ctx.companyId);
    return doc ? sourceLine(doc, travelers) : null;
  };

  const items: ReviewItem<Id<"discrepancies">>[] = [];
  for (const d of await discrepanciesOf(ctx, run._id)) {
    const invoices: SourceLine[] = [];
    for (const id of d.invoiceIds) {
      const l = await line("invoices", id);
      if (l) invoices.push(l);
    }
    items.push({
      _id: d._id,
      type: d.type,
      decision: d.decision,
      explanation: rehydrate(d.explanation, travelers),
      explanationSource: d.explanationSource ?? null,
      against: d.against ?? null,
      amountDiff: d.amountDiff ?? null,
      currencyMismatch: d.currencyMismatch ?? false,
      trip: await line("trip_lines", d.tripLineId),
      invoices,
      expense: await line("expense_lines", d.expenseLineId),
    });
  }

  const suggested = [];
  for (const s of run.suggestedMatches ?? []) {
    suggested.push({
      invoice: await line("invoices", s.invoiceId),
      expense: await line("expense_lines", s.expenseLineId),
      dayDiff: s.dayDiff,
      amountDiff: s.amountDiff,
    });
  }
  const unmatched: SourceLine[] = [];
  for (const id of run.unmatchedExpenseLineIds ?? []) {
    const l = await line("expense_lines", id);
    if (l) unmatched.push(l);
  }
  return { items, suggested, unmatched };
}

/** One run for the review screen: status, stats, discrepancies with their lines, suggested and unmatched lines. */
export const runDetail = tenantQuery({
  args: { runId: v.id("recon_runs") },
  handler: async (ctx, { runId }) => {
    requireReconRole(ctx.staff);
    const run = ownedBy(await ctx.db.get("recon_runs", runId), ctx.companyId);
    if (run === null) throw new ConvexError("NOT_FOUND");
    const review = await loadReview(ctx, run);
    return {
      run: {
        _id: run._id,
        period: run.period,
        status: run.status,
        stats: run.stats ? { ...EMPTY_STATS, ...run.stats } : null,
        startedAt: run.startedAt ?? run._creationTime,
        finishedAt: run.finishedAt ?? null,
        approvedAt: run.approvedAt ?? null,
        sentAt: run.sentAt ?? null,
      },
      ...review,
      pending: review.items.filter((i) => i.decision === "pending").length,
    };
  },
});

/** The latest run of a month with its discrepancies, or null. */
export const latestRun = tenantQuery({
  args: { period: v.string() },
  handler: async (ctx, { period }) => {
    requireReconRole(ctx.staff);
    checkPeriod(period);
    const run = await ctx.db
      .query("recon_runs")
      .withIndex("by_company_period", (q) => q.eq("companyId", ctx.companyId).eq("period", period))
      .order("desc")
      .first();
    if (!run) return null;
    return { run, discrepancies: await discrepanciesOf(ctx, run._id) };
  },
});

/** The accountant's decision on one discrepancy, while the run is pending_review. */
export const decide = tenantMutation({
  args: {
    discrepancyId: v.id("discrepancies"),
    decision: v.union(v.literal("confirmed"), v.literal("to_fix"), v.literal("not_relevant")),
  },
  handler: async (ctx, { discrepancyId, decision }) => {
    requireReconRole(ctx.staff);
    // Another company's discrepancy reads as not found (lib/tenant.ts ownedBy)
    const discrepancy = ownedBy(await ctx.db.get("discrepancies", discrepancyId), ctx.companyId);
    if (discrepancy === null) throw new ConvexError("NOT_FOUND");
    const run = ownedBy(await ctx.db.get("recon_runs", discrepancy.runId), ctx.companyId);
    if (run === null) throw new ConvexError("NOT_FOUND");
    if (run.status !== "pending_review") throw new ConvexError("NOT_PENDING_REVIEW");
    await ctx.db.patch("discrepancies", discrepancyId, { decision, decidedBy: ctx.staff.userId });
    await audit(ctx, "recon.decide", "discrepancies", discrepancyId, { from: discrepancy.decision, to: decision });
    return null;
  },
});

/** Approve the run: only a person, only when every discrepancy has a decision. The report comes after this. */
export const approve = tenantMutation({
  args: { runId: v.id("recon_runs") },
  handler: async (ctx, { runId }) => {
    requireReconRole(ctx.staff);
    const run = ownedBy(await ctx.db.get("recon_runs", runId), ctx.companyId);
    if (run === null) throw new ConvexError("NOT_FOUND");
    if (run.status !== "pending_review") throw new ConvexError("NOT_PENDING_REVIEW");
    const rows = await discrepanciesOf(ctx, runId);
    const pending = rows.filter((d) => d.decision === "pending").length;
    if (pending > 0) throw new ConvexError("UNDECIDED_DISCREPANCIES");
    await ctx.db.patch("recon_runs", runId, { status: "approved", approvedBy: ctx.staff.userId, approvedAt: Date.now() });
    await audit(ctx, "recon.approve", "recon_runs", runId, { period: run.period, discrepancies: rows.length });
    return null;
  },
});

/**
 * The report to the client, only once the run is approved (spec §3.4 step 6, ADR-32): the data
 * the browser turns into the Excel file and the printed PDF. A mutation, so each export is written
 * to audit_logs. Every total is computed in code (lib/reconReport.ts).
 */
export const exportReport = tenantMutation({
  args: { runId: v.id("recon_runs"), format: v.union(v.literal("excel"), v.literal("pdf")) },
  handler: async (ctx, { runId, format }): Promise<ClientReport> => {
    requireReconRole(ctx.staff);
    const run = ownedBy(await ctx.db.get("recon_runs", runId), ctx.companyId);
    if (run === null) throw new ConvexError("NOT_FOUND");
    if (!DONE.includes(run.status) || run.approvedAt === undefined) throw new ConvexError("NOT_APPROVED");
    const company = await ctx.db.get("companies", ctx.companyId);
    const { items, unmatched } = await loadReview(ctx, run);
    const report = clientReport({
      companyName: company?.name ?? "",
      period: run.period,
      approvedAt: run.approvedAt,
      stats: { ...EMPTY_STATS, ...run.stats },
      items,
      unmatchedClientLines: unmatched,
    });
    await audit(ctx, "recon.export", "recon_runs", runId, { format, rows: report.rows.length });
    return report;
  },
});

/** The accountant sent the exported report to the client (by hand, outside the system): approved → sent. */
export const markSent = tenantMutation({
  args: { runId: v.id("recon_runs") },
  handler: async (ctx, { runId }) => {
    requireReconRole(ctx.staff);
    const run = ownedBy(await ctx.db.get("recon_runs", runId), ctx.companyId);
    if (run === null) throw new ConvexError("NOT_FOUND");
    if (run.status !== "approved") throw new ConvexError(run.status === "sent" ? "ALREADY_SENT" : "NOT_APPROVED");
    await ctx.db.patch("recon_runs", runId, { status: "sent", sentBy: ctx.staff.userId, sentAt: Date.now() });
    await audit(ctx, "recon.sent", "recon_runs", runId, { period: run.period });
    return null;
  },
});
