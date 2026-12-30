// Flow 3: the accountant's side of the monthly reconciliation (spec.md §3.4, architecture.md §2.3).
// Upload the client's expense reports, start a run, read it, decide on each discrepancy, approve the run. These are the only functions
// that set a run to `approved` (and, with the export in #50, `sent`); none of them is internal,
// so no AI flow or scheduled job can reach them (ADR-11, humanGate.test.ts).
//
// - accountant, manager or admin only, and only within the caller's company (lib/tenant.ts).
// - a decision only while the run is pending_review; approval only when every discrepancy has one.
// - every action is written to audit_logs.
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { isPeriod } from "./lib/recon";
import { ownedBy, tenantMutation, tenantQuery } from "./lib/tenant";
import { createRun, insertReport, MAX_LINES, reportsOf, type AddReportResult } from "./reconRun";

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

/** Approve the run: only a person, only when every discrepancy has a decision. Export comes after this (#50). */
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
