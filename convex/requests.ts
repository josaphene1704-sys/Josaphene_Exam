// Travel requests (component 1).
// Public reads go through tenantQuery. The processing pipeline (convex/proposals.ts) uses the
// internal functions at the bottom, which can never set approved / sent (ADR-11).
import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { ownedBy, tenantQuery } from "./lib/tenant";
import schema from "./schema";

/** One request of the caller's company, or null (also for another company's id). */
export const get = tenantQuery({
  args: { requestId: v.id("travel_requests") },
  handler: async (ctx, { requestId }) => {
    return ownedBy(await ctx.db.get("travel_requests", requestId), ctx.companyId);
  },
});

/** The company's newest requests in one status, for the agent queue. */
export const listByStatus = tenantQuery({
  args: {
    status: v.union(
      v.literal("received"),
      v.literal("needs_clarification"),
      v.literal("drafting"),
      v.literal("pending_review"),
      v.literal("approved"),
      v.literal("sent"),
      v.literal("rejected"),
      v.literal("needs_manual"),
    ),
  },
  handler: async (ctx, { status }) => {
    return await ctx.db
      .query("travel_requests")
      .withIndex("by_company_status_received", (q) =>
        q.eq("companyId", ctx.companyId).eq("status", status),
      )
      .order("desc")
      .take(50);
  },
});

// ---------- internal: processing pipeline ----------

/** What the pipeline needs to process one request. */
export const getForProcessing = internalQuery({
  args: { requestId: v.id("travel_requests") },
  handler: async (ctx, { requestId }) => {
    const request = await ctx.db.get("travel_requests", requestId);
    if (!request) return null;
    const { companyId, status, scrubbedText, receivedAt, extracted } = request;
    return { companyId, status, scrubbedText, receivedAt, extracted };
  },
});

/** The only statuses an AI pipeline may set, and the status each one may follow. */
const PIPELINE_TRANSITIONS = {
  drafting: ["received"],
  needs_clarification: ["received"],
  needs_manual: ["received", "drafting"],
  pending_review: ["drafting"],
} as const satisfies Record<string, readonly Doc<"travel_requests">["status"][]>;

const fields = schema.tables.travel_requests.validator.fields;

/** Record a pipeline step. Rejects any other status and any transition not listed above. */
export const recordOutcome = internalMutation({
  args: {
    requestId: v.id("travel_requests"),
    status: v.union(
      v.literal("drafting"),
      v.literal("needs_clarification"),
      v.literal("needs_manual"),
      v.literal("pending_review"),
    ),
    intent: fields.intent,
    extracted: fields.extracted,
    missingFields: v.optional(fields.missingFields),
    clarificationDraft: fields.clarificationDraft,
    errorReason: fields.errorReason,
  },
  handler: async (ctx, { requestId, status, ...update }) => {
    const request = await ctx.db.get("travel_requests", requestId);
    if (!request) throw new Error(`Request ${requestId} not found`);
    const allowedFrom: readonly string[] = PIPELINE_TRANSITIONS[status];
    if (!allowedFrom.includes(request.status)) {
      throw new Error(`Request ${requestId}: ${request.status} → ${status} is not allowed`);
    }
    const patch = Object.fromEntries(Object.entries(update).filter(([, value]) => value !== undefined));
    await ctx.db.patch("travel_requests", requestId, { ...patch, status });
  },
});
