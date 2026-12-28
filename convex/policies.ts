// Company travel policies. Read side only for now.
import { tenantQuery } from "./lib/tenant";

/** The approved policy currently in use by the caller's company, or null. */
export const getActive = tenantQuery({
  args: {},
  handler: async (ctx) => {
    return await ctx.db
      .query("policies")
      .withIndex("by_company_status", (q) =>
        q.eq("companyId", ctx.companyId).eq("status", "approved"),
      )
      .order("desc")
      .first();
  },
});
