// User rows for Convex Auth (ADR-14). The row holds nothing: the username is in the
// authUsername component, and roles / companies are in `staff`.
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";

/** Called by Convex Auth the first time it sees an account. One entry per sign-in method. */
export const createUser = internalMutation({
  args: {
    method: v.object({ name: v.literal("usernamePassword"), profile: v.object({}) }),
  },
  returns: v.id("users"),
  handler: async (ctx) => {
    return await ctx.db.insert("users", {});
  },
});
