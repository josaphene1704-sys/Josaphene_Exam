// AI call log (architecture.md §3.1, §6.5): one ai_calls row per Claude call,
// failed calls included, plus the monthly cost per component in usage_counters.
// Metadata only: no prompt or response content is ever passed here.
import { internalMutation } from "./_generated/server";
import schema from "./schema";

/** "yyyy-mm" of a timestamp, in Asia/Jerusalem (the business month). */
export function monthOf(at: number): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jerusalem",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date(at));
  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  return `${year}-${month}`;
}

export const record = internalMutation({
  args: schema.tables.ai_calls.validator.fields,
  handler: async (ctx, call) => {
    await ctx.db.insert("ai_calls", call);

    const month = monthOf(call.at);
    const counter = await ctx.db
      .query("usage_counters")
      .withIndex("by_month_component", (q) => q.eq("month", month).eq("component", call.component))
      .unique();
    if (counter) {
      await ctx.db.patch("usage_counters", counter._id, {
        costUsd: counter.costUsd + call.costUsd,
        calls: counter.calls + 1,
      });
    } else {
      await ctx.db.insert("usage_counters", {
        month,
        component: call.component,
        costUsd: call.costUsd,
        calls: 1,
      });
    }
  },
});
