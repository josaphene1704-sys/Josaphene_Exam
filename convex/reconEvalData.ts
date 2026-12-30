// Component-3 evals, database side (architecture.md §4.5, spec.md §9.4): start a run of one
// synthetic company without scheduling anything, and read back what it produced.
// Called only by convex/reconEvals.ts (internal functions: never from the app).
import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery } from "./_generated/server";
import { createRun, MAX_LINES } from "./reconRun";

/** A run of one company and month, queued, with no job scheduled: the eval runs each step itself. */
export const startRun = internalMutation({
  args: { companyCode: v.string(), period: v.string() },
  handler: async (ctx, { companyCode, period }): Promise<Id<"recon_runs">> => {
    const company = await ctx.db
      .query("companies")
      .withIndex("by_code", (q) => q.eq("code", companyCode))
      .unique();
    if (!company) throw new ConvexError(`No company ${companyCode}. Load the data first: npx convex run seed:default`);
    return await createRun(ctx, company._id, period, { schedule: false });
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
