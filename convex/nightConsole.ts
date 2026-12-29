// The test console's night chat (issue #42, ADR-28): staff write as a traveler, at a simulated
// time, and watch the night assistant answer, with no Meta account.
//
// - send goes through the same path as a WhatsApp message from Meta (whatsapp.receiveOne):
//   inside business hours → component 1's intake, after hours → the night assistant. The bot's
//   Claude jobs run in the real queue, so a conversation that reaches the explanation is billed.
// - The simulated time is the message's receivedAt: it decides business hours and is what the
//   conversation stores. Messages are shown in the order they were stored, not by that time.
// - Tenant functions only (company + role checks), the same roles as the request console.
// - The traveler must be one of the company's own; a traveler of another company reads as not found.
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { MAX_REQUEST_CHARS } from "./lib/intake";
import { rehydrate } from "./lib/pii";
import { ownedBy, tenantMutation, tenantQuery } from "./lib/tenant";
import { companyTravelers } from "./proposals";
import { receiveOne, type Outcome } from "./whatsapp";

type Role = Doc<"staff">["role"];
type TenantCtx<C> = C & { companyId: Id<"companies">; staff: Doc<"staff"> };

/** As the request console (requests.submit): everyone but the accountant. */
const CONSOLE_ROLES: readonly Role[] = ["agent", "on_call", "manager", "admin"];
/** A simulated time further than this from now is a typo, not a test. */
const MAX_SIMULATED_SHIFT_MS = 2 * 365 * 24 * 60 * 60 * 1000;
const MAX_MESSAGES = 200;

function requireConsole(staff: Doc<"staff">) {
  if (!CONSOLE_ROLES.includes(staff.role)) throw new ConvexError("FORBIDDEN_ROLE");
}

async function ownTraveler(ctx: TenantCtx<QueryCtx>, travelerId: Id<"travelers">) {
  const traveler = ownedBy(await ctx.db.get("travelers", travelerId), ctx.companyId);
  if (traveler === null) throw new ConvexError("NOT_FOUND");
  return traveler;
}

async function latestConversation(ctx: QueryCtx, companyId: Id<"companies">, travelerId: Id<"travelers">) {
  return await ctx.db
    .query("night_conversations")
    .withIndex("by_company_traveler_last", (q) => q.eq("companyId", companyId).eq("travelerId", travelerId))
    .order("desc")
    .first();
}

async function audit(ctx: TenantCtx<MutationCtx>, action: string, entityTable: string, entityId: string, details: object) {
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

// ---------- reads ----------

export type ConsoleTraveler = { _id: Id<"travelers">; name: string; travelerRef: string; phone: string };

/** The company's travelers who can write on WhatsApp (have a phone). */
export const travelers = tenantQuery({
  args: {},
  handler: async (ctx): Promise<ConsoleTraveler[]> => {
    requireConsole(ctx.staff);
    return (await companyTravelers(ctx, ctx.companyId))
      .filter((t): t is Doc<"travelers"> & { phone: string } => typeof t.phone === "string" && t.phone !== "")
      .map((t) => ({ _id: t._id, name: t.displayName, travelerRef: t.travelerRef, phone: t.phone }));
  },
});

export type ConsoleConversation = {
  _id: Id<"night_conversations">;
  state: Doc<"night_conversations">["state"];
  language: Doc<"night_conversations">["language"];
  /** A Claude job of this conversation is queued or running ("the bot is typing"). */
  aiBusy: boolean;
  pnr: string | null;
  ticket: Pick<Doc<"change_tickets">, "_id" | "status" | "urgency" | "requestedAction"> & {
    escalationReason: Doc<"change_tickets">["escalationReason"] | null;
  } | null;
  messages: {
    _id: Id<"night_messages">;
    direction: "in" | "out";
    author: "traveler" | "bot" | "agent";
    text: string;
    at: number;
  }[];
};

/** The traveler's latest night conversation, live, with real names. null when there is none. */
export const conversation = tenantQuery({
  args: { travelerId: v.id("travelers") },
  handler: async (ctx, { travelerId }): Promise<ConsoleConversation | null> => {
    requireConsole(ctx.staff);
    const traveler = await ownTraveler(ctx, travelerId);
    const conv = await latestConversation(ctx, ctx.companyId, traveler._id);
    if (conv === null) return null;
    const names = await companyTravelers(ctx, ctx.companyId);
    const messages = await ctx.db
      .query("night_messages")
      .withIndex("by_company_conversation_at", (q) => q.eq("companyId", ctx.companyId).eq("conversationId", conv._id))
      .take(MAX_MESSAGES);
    const booking = conv.bookingId ? ownedBy(await ctx.db.get("bookings", conv.bookingId), ctx.companyId) : null;
    const ticket = conv.ticketId ? ownedBy(await ctx.db.get("change_tickets", conv.ticketId), ctx.companyId) : null;
    return {
      _id: conv._id,
      state: conv.state,
      language: conv.language,
      aiBusy: conv.aiBusy,
      pnr: booking?.pnr ?? null,
      ticket: ticket
        ? {
            _id: ticket._id,
            status: ticket.status,
            urgency: ticket.urgency,
            requestedAction: ticket.requestedAction,
            escalationReason: ticket.escalationReason ?? null,
          }
        : null,
      messages: messages
        .sort((a, b) => a._creationTime - b._creationTime)
        .map((m) => ({
          _id: m._id,
          direction: m.direction,
          author: m.direction === "in" ? ("traveler" as const) : (m.author ?? "bot"),
          text: rehydrate(m.text, names),
          at: m.at,
        })),
    };
  },
});

// ---------- writes ----------

/** A WhatsApp text from the traveler, at the simulated time `at`, through the real receive path. */
export const send = tenantMutation({
  args: { travelerId: v.id("travelers"), text: v.string(), at: v.number() },
  handler: async (ctx, { travelerId, text, at }): Promise<{ outcome: Outcome; requestId: Id<"travel_requests"> | null }> => {
    requireConsole(ctx.staff);
    const traveler = await ownTraveler(ctx, travelerId);
    if (!traveler.phone) throw new ConvexError("NO_RECIPIENT");
    const trimmed = text.trim();
    if (trimmed === "") throw new ConvexError("TEXT_EMPTY");
    if (trimmed.length > MAX_REQUEST_CHARS) throw new ConvexError("TEXT_TOO_LONG");
    if (!Number.isFinite(at) || Math.abs(at - Date.now()) > MAX_SIMULATED_SHIFT_MS) throw new ConvexError("TIME_INVALID");

    // One id per press, so the duplicate check of Meta's retries never drops a console message
    const messageId = `console.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 10)}`;
    const result = await receiveOne(ctx, { messageId, from: traveler.phone, receivedAt: at, type: "text", text: trimmed }, false);
    await audit(ctx, "console.night_message", "travelers", traveler._id, { outcome: result.outcome, simulatedAt: at });
    return { outcome: result.outcome, requestId: result.requestId ?? null };
  },
});

/** "New conversation": ends the traveler's conversation, so the next message starts a new one. */
export const newConversation = tenantMutation({
  args: { travelerId: v.id("travelers") },
  handler: async (ctx, { travelerId }) => {
    requireConsole(ctx.staff);
    const traveler = await ownTraveler(ctx, travelerId);
    const conv = await latestConversation(ctx, ctx.companyId, traveler._id);
    if (conv === null || conv.state === "completed") return null;
    // An open ticket stays with the on-call agent: only the conversation ends
    await ctx.db.patch("night_conversations", conv._id, { state: "completed" });
    await audit(ctx, "console.night_new_conversation", "night_conversations", conv._id, { previousState: conv.state });
    return null;
  },
});
