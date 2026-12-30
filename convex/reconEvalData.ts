// Component-3 evals, database side (architecture.md §4.5, spec.md §9.4): attach a raw client
// report, start a run of one synthetic company without scheduling anything, and read back what it
// produced.
// Called only by convex/reconEvals.ts (internal functions: never from the app).
import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { createRun, insertReport, MAX_LINES, reportsOf, type AddReportResult } from "./reconRun";

async function companyByCode(ctx: QueryCtx, companyCode: string): Promise<Id<"companies">> {
  const company = await ctx.db
    .query("companies")
    .withIndex("by_code", (q) => q.eq("code", companyCode))
    .unique();
  if (!company) throw new ConvexError(`No company ${companyCode}. Load the data first: npx convex run seed:default`);
  return company._id;
}

/** A one-time upload URL: evals/recon.ts uploads each raw report file the way the app does. */
export const uploadUrl = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ url: string }> => ({ url: await ctx.storage.generateUploadUrl() }),
});

/** A raw client report already uploaded to File Storage, attached like an upload. */
export const addReport = internalMutation({
  args: { companyCode: v.string(), period: v.string(), fileName: v.string(), storageId: v.id("_storage") },
  handler: async (ctx: MutationCtx, { companyCode, ...args }): Promise<AddReportResult> =>
    insertReport(ctx, { companyId: await companyByCode(ctx, companyCode), ...args }),
});

/** A run of one company and month, queued, with no job scheduled: the eval runs each step itself. */
export const startRun = internalMutation({
  args: { companyCode: v.string(), period: v.string() },
  handler: async (ctx, { companyCode, period }): Promise<Id<"recon_runs">> => {
    return await createRun(ctx, await companyByCode(ctx, companyCode), period, { schedule: false });
  },
});

export type ReconEvalReport = {
  fileName: string;
  status: string;
  error: string | null;
  rowCount: number | null;
  rejectedRows: { row: number; reason: string }[];
  lines: {
    lineNo: number;
    travelerRef: string | null;
    pnr: string | null;
    serviceDate: string;
    amount: { amount: number; currency: string };
    description: string;
  }[];
};

/** The client reports this run normalized, with the lines each one produced. */
export const normalized = internalQuery({
  args: { runId: v.id("recon_runs") },
  handler: async (ctx, { runId }): Promise<ReconEvalReport[]> => {
    const run = await ctx.db.get("recon_runs", runId);
    if (!run) throw new ConvexError("No such run");
    const reports = (await reportsOf(ctx, run.companyId, run.period)).filter((r) => r.runId === runId);
    const lines = await ctx.db
      .query("expense_lines")
      .withIndex("by_company_period", (q) => q.eq("companyId", run.companyId).eq("period", run.period))
      .take(MAX_LINES);
    return reports.map((r) => ({
      fileName: r.fileName,
      status: r.status,
      error: r.error ?? null,
      rowCount: r.rowCount ?? null,
      rejectedRows: r.rejectedRows ?? [],
      lines: lines
        .filter((l) => l.reportId === r._id)
        .sort((a, b) => a.lineNo - b.lineNo)
        .map((l) => ({
          lineNo: l.lineNo,
          travelerRef: l.travelerRef ?? null,
          pnr: l.pnr ?? null,
          serviceDate: l.serviceDate,
          amount: l.amount,
          description: l.description,
        })),
    }));
  },
});

export type ReconEvalDiscrepancy = {
  type: string;
  ticketNumber: string | null;
  pnr: string | null;
  invoiceNumbers: string[];
  expenseLine: { sourceFileName: string; lineNo: number } | null;
  amountDiff: { amount: number; currency: string } | null;
  explanation: string;
  explanationSource: "ai" | "fixed" | null;
};

export type ReconEvalResult = {
  status: string;
  stats: { totalLines: number; exactMatched: number; fuzzyMatched: number; discrepancies: number } | null;
  suggestedMatches: number;
  unmatchedExpenseLines: number;
  discrepancies: ReconEvalDiscrepancy[];
};

/** What the run produced, with identifiers instead of document ids. */
export const result = internalQuery({
  args: { runId: v.id("recon_runs") },
  handler: async (ctx, { runId }): Promise<ReconEvalResult> => {
    const run = await ctx.db.get("recon_runs", runId);
    if (!run) throw new ConvexError("No such run");
    const rows = await ctx.db
      .query("discrepancies")
      .withIndex("by_company_run", (q) => q.eq("companyId", run.companyId).eq("runId", runId))
      .take(MAX_LINES);
    const discrepancies: ReconEvalDiscrepancy[] = [];
    for (const d of rows) {
      const trip = d.tripLineId ? await ctx.db.get("trip_lines", d.tripLineId) : null;
      const invoices = [];
      for (const id of d.invoiceIds) {
        const inv = await ctx.db.get("invoices", id);
        if (inv) invoices.push(inv);
      }
      const expense = d.expenseLineId ? await ctx.db.get("expense_lines", d.expenseLineId) : null;
      discrepancies.push({
        type: d.type,
        ticketNumber: trip?.ticketNumber ?? invoices[0]?.ticketNumber ?? null,
        pnr: trip?.pnr ?? invoices[0]?.pnr ?? null,
        invoiceNumbers: invoices.map((i) => i.invoiceNumber).sort(),
        expenseLine: expense ? { sourceFileName: expense.sourceFileName, lineNo: expense.lineNo } : null,
        amountDiff: d.amountDiff ?? null,
        explanation: d.explanation,
        explanationSource: d.explanationSource ?? null,
      });
    }
    return {
      status: run.status,
      stats: run.stats
        ? {
            totalLines: run.stats.totalLines,
            exactMatched: run.stats.exactMatched,
            fuzzyMatched: run.stats.fuzzyMatched,
            discrepancies: run.stats.discrepancies,
          }
        : null,
      suggestedMatches: run.suggestedMatches?.length ?? 0,
      unmatchedExpenseLines: run.unmatchedExpenseLineIds?.length ?? 0,
      discrepancies,
    };
  },
});
