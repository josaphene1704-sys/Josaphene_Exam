// Data side of the component-2 evals (evals/night.ts, architecture.md §4.5).
// Internal only, and only for the synthetic companies of data/companies.json:
// - reset: removes ONE traveler's night conversations, messages and tickets, so a scenario
//   starts clean (the same traveler appears in several scenarios, on different days), and
//   resets that traveler's 20-messages-an-hour limit, so a second run within the hour is not blocked
// - result: what the night assistant made of the scenario, for evals/scoreNight.ts
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import companiesJson from "../data/companies.json";
import { rateLimiter } from "./nightAssistant";

const SYNTHETIC_CODES = (companiesJson as { code: string }[]).map((c) => c.code);
const MAX_ROWS = 500;

async function syntheticTraveler(ctx: QueryCtx, companyCode: string, phone: string) {
  if (!SYNTHETIC_CODES.includes(companyCode)) throw new Error(`${companyCode} is not a synthetic company`);
  const company = await ctx.db
    .query("companies")
    .withIndex("by_code", (q) => q.eq("code", companyCode))
    .unique();
  if (!company) throw new Error(`No company ${companyCode}. Load the data first: npx convex run seed:default`);
  const traveler = (await ctx.db.query("travelers").withIndex("by_phone", (q) => q.eq("phone", phone)).take(10)).find(
    (t) => t.companyId === company._id,
  );
  if (!traveler) throw new Error(`${phone} is not a traveler of ${companyCode}`);
  return { companyId: company._id, travelerId: traveler._id };
}

async function conversationsOf(ctx: QueryCtx, companyId: Id<"companies">, travelerId: Id<"travelers">) {
  return await ctx.db
    .query("night_conversations")
    .withIndex("by_company_traveler_last", (q) => q.eq("companyId", companyId).eq("travelerId", travelerId))
    .take(MAX_ROWS);
}

export const reset = internalMutation({
  args: { companyCode: v.string(), phone: v.string() },
  handler: async (ctx, { companyCode, phone }) => {
    const { companyId, travelerId } = await syntheticTraveler(ctx, companyCode, phone);
    let deleted = 0;
    for (const conv of await conversationsOf(ctx, companyId, travelerId)) {
      const messages = await ctx.db
        .query("night_messages")
        .withIndex("by_company_conversation_at", (q) => q.eq("companyId", companyId).eq("conversationId", conv._id))
        .take(MAX_ROWS);
      for (const m of messages) await ctx.db.delete("night_messages", m._id);
      if (conv.ticketId) await ctx.db.delete("change_tickets", conv.ticketId);
      await ctx.db.delete("night_conversations", conv._id);
      deleted += 1;
    }
    await rateLimiter.reset(ctx, "nightMessages", { key: travelerId });
    return { deleted };
  },
});

export type NightEvalResult = {
  conversation: boolean; // false: the message went to component 1 (inside business hours)
  state: string | null;
  language: string | null;
  pnr: string | null; // the booking after verification
  bookingCompany: string | null;
  escalationReason: string | null;
  ticket: { requestedAction: string; urgency: string; verifiedQuotes: string[]; summary: string } | null;
  replies: string[];
};

export const result = internalQuery({
  args: { companyCode: v.string(), phone: v.string() },
  handler: async (ctx, { companyCode, phone }): Promise<NightEvalResult> => {
    const { companyId, travelerId } = await syntheticTraveler(ctx, companyCode, phone);
    const conv = (await conversationsOf(ctx, companyId, travelerId)).at(-1);
    if (!conv) {
      return { conversation: false, state: null, language: null, pnr: null, bookingCompany: null, escalationReason: null, ticket: null, replies: [] };
    }
    const booking = conv.bookingId ? await ctx.db.get("bookings", conv.bookingId) : null;
    const bookingCompany = booking ? await ctx.db.get("companies", booking.companyId) : null;
    const ticket = conv.ticketId ? await ctx.db.get("change_tickets", conv.ticketId) : null;
    const messages = await ctx.db
      .query("night_messages")
      .withIndex("by_company_conversation_at", (q) => q.eq("companyId", companyId).eq("conversationId", conv._id))
      .take(MAX_ROWS);
    return {
      conversation: true,
      state: conv.state,
      language: conv.language,
      pnr: booking?.pnr ?? null,
      bookingCompany: bookingCompany?.code ?? null,
      escalationReason: ticket?.escalationReason ?? null,
      ticket: ticket
        ? {
            requestedAction: ticket.requestedAction,
            urgency: ticket.urgency,
            verifiedQuotes: ticket.verifiedQuotes,
            summary: ticket.summary,
          }
        : null,
      replies: messages.filter((m) => m.direction === "out").map((m) => m.text),
    };
  },
});
