// Travel requests (component 1). Read side only for now.
import { v } from "convex/values";
import { ownedBy, tenantQuery } from "./lib/tenant";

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
