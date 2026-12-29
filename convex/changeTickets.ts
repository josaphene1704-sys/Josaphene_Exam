// The on-call agent's screen (spec.md §3.3 steps 6-7, architecture.md §2.2, issue #41).
// Reads: the company's tickets and one traveler file. Buttons: take → reply to the traveler → resolved.
//
// - on_call, manager or admin only, and only within the caller's companies (tenant wrappers).
//   Another company's ticket reads as not found.
// - The bot opens tickets as `open`; only these mutations move them on (humanGate.test.ts).
// - A reply to the traveler is sent only when a person presses the button (ADR-11): simulated in
//   WHATSAPP_MODE=simulator, sent by nightAssistant.deliverReply in api mode. It is stored with
//   TRV refs instead of names (architecture.md §5.1); the names are put back for the screen and
//   for WhatsApp only.
// - Every action is written to audit_logs (no message text in it).
// - The booking itself is never changed here: the change is done by hand in Amadeus.
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { whatsappApiConfig, whatsappMode, type WhatsAppMode } from "./integrations/whatsapp";
import { pseudonymize, rehydrate, type TravelerName } from "./lib/pii";
import { ownedBy, tenantMutation, tenantQuery } from "./lib/tenant";
import { windowEndsAt } from "./lib/whatsapp";
import { companyTravelers } from "./proposals";

type Role = Doc<"staff">["role"];
type Ticket = Doc<"change_tickets">;
type Status = Ticket["status"];
type TenantCtx<C> = C & { companyId: Id<"companies">; staff: Doc<"staff"> };

/** Who may open the on-call screen and press its buttons. */
export const ON_CALL_ROLES: readonly Role[] = ["on_call", "manager", "admin"];
/** May take over a ticket another on-call agent already took. */
const TAKE_OVER_ROLES: readonly Role[] = ["manager", "admin"];

const ACTIVE: readonly Status[] = ["open", "in_progress"];
const ACTIVE_LIMIT = 50;
const RESOLVED_LIMIT = 10;
const MAX_MESSAGES = 200;
const PREVIEW_CHARS = 140;
export const MAX_REPLY_CHARS = 2000;

/** The company's policy rules that matter for each requested action (spec.md §3.3 step 5). */
const POLICY_KEYS: Record<Ticket["requestedAction"], string[]> = {
  change_date: ["maxFlightPrice", "maxFlightPriceBusiness", "defaultCabin", "preferredAirlines", "approvalRequiredAbove"],
  alternative_flight: [
    "maxFlightPrice",
    "maxFlightPriceBusiness",
    "defaultCabin",
    "businessAllowedAboveFlightHours",
    "flightRouting",
    "maxLayoverHours",
    "preferredAirlines",
    "approvalRequiredAbove",
  ],
  hotel_night: ["hotelMaxNightly", "hotelStars", "preferredHotelChains", "approvalRequiredAbove"],
  cancel: ["approvalRequiredAbove"],
  other: ["approvalRequiredAbove"],
};

function requireOnCall(staff: Doc<"staff">) {
  if (!ON_CALL_ROLES.includes(staff.role)) throw new ConvexError("FORBIDDEN_ROLE");
}

function preview(text: string, travelers: TravelerName[]): string {
  const flat = rehydrate(text, travelers).replace(/\s+/g, " ").trim();
  return flat.length > PREVIEW_CHARS ? `${flat.slice(0, PREVIEW_CHARS)}…` : flat;
}

// ---------- reads ----------

export type TicketItem = {
  _id: Id<"change_tickets">;
  status: Status;
  urgency: Ticket["urgency"];
  requestedAction: Ticket["requestedAction"];
  escalationReason: Ticket["escalationReason"] | null;
  createdAt: number;
  resolvedAt: number | null;
  travelerName: string | null;
  pnr: string | null;
  preview: string;
  /** Taken by someone; `mine` when by the caller. */
  taken: boolean;
  mine: boolean;
};

/** Order of the queue: urgent first, then the longest waiting; resolved ones last, newest first. */
function byPriority(a: TicketItem, b: TicketItem): number {
  const done = (t: TicketItem) => (t.status === "resolved" ? 1 : 0);
  if (done(a) !== done(b)) return done(a) - done(b);
  if (done(a) === 1) return (b.resolvedAt ?? 0) - (a.resolvedAt ?? 0);
  const urgent = (t: TicketItem) => (t.urgency === "urgent" ? 0 : 1);
  if (urgent(a) !== urgent(b)) return urgent(a) - urgent(b);
  return a.createdAt - b.createdAt;
}

/** The company's open and in-progress tickets, and the latest resolved ones. */
export const queue = tenantQuery({
  args: {},
  handler: async (ctx): Promise<TicketItem[]> => {
    requireOnCall(ctx.staff);
    const travelers = await companyTravelers(ctx, ctx.companyId);
    const items: TicketItem[] = [];
    for (const status of [...ACTIVE, "resolved"] as const) {
      const rows = await ctx.db
        .query("change_tickets")
        .withIndex("by_company_status_created", (q) => q.eq("companyId", ctx.companyId).eq("status", status))
        .order("desc")
        .take(status === "resolved" ? RESOLVED_LIMIT : ACTIVE_LIMIT);
      for (const t of rows) {
        const booking = t.bookingId ? ownedBy(await ctx.db.get("bookings", t.bookingId), ctx.companyId) : null;
        items.push({
          _id: t._id,
          status: t.status,
          urgency: t.urgency,
          requestedAction: t.requestedAction,
          escalationReason: t.escalationReason ?? null,
          createdAt: t.createdAt,
          resolvedAt: t.resolvedAt ?? null,
          travelerName: travelers.find((x) => x._id === t.travelerId)?.displayName ?? null,
          pnr: booking?.pnr ?? null,
          preview: preview(t.summary, travelers),
          taken: t.assignedTo !== undefined,
          mine: t.assignedTo !== undefined && t.assignedTo === ctx.staff.userId,
        });
      }
    }
    return items.sort(byPriority);
  },
});

export type TicketMessage = {
  _id: Id<"night_messages">;
  direction: "in" | "out";
  author: "traveler" | "bot" | "agent";
  text: string;
  at: number;
  delivery: Doc<"night_messages">["delivery"] | null;
};

export type TicketDetail = {
  ticket: {
    _id: Id<"change_tickets">;
    status: Status;
    urgency: Ticket["urgency"];
    requestedAction: Ticket["requestedAction"];
    escalationReason: Ticket["escalationReason"] | null;
    language: Ticket["language"] | null;
    summary: string;
    requestText: string | null;
    verifiedQuotes: string[];
    estimatedFee: Ticket["estimatedFee"] | null;
    createdAt: number;
    resolvedAt: number | null;
    taken: boolean;
    mine: boolean;
  };
  traveler: { name: string; travelerRef: string; phone: string | null } | null;
  booking: Pick<Doc<"bookings">, "pnr" | "status" | "segments" | "fareRulesText"> | null;
  /** The company's policy rules that matter for this request, quoted from the policy. */
  policy: { version: number; rules: { ruleKey: string; quote: string }[] } | null;
  messages: TicketMessage[];
  canTake: boolean;
  canReply: boolean;
  canResolve: boolean;
  whatsapp: {
    mode: WhatsAppMode;
    recipient: boolean;
    /** Meta's free-form reply window closes then (null: no message from the traveler). */
    windowEndsAt: number | null;
  };
};

/**
 * The conversation in the order it happened (when stored). Not by `at`: a message's `at` is the
 * traveler's time, and in the test console that time is simulated (nightConsole.ts, ADR-28).
 */
async function conversationMessages(ctx: QueryCtx, ticket: Ticket) {
  if (!ticket.conversationId) return [];
  const conversation = ownedBy(await ctx.db.get("night_conversations", ticket.conversationId), ticket.companyId);
  if (!conversation) return [];
  const messages = await ctx.db
    .query("night_messages")
    .withIndex("by_company_conversation_at", (q) =>
      q.eq("companyId", ticket.companyId).eq("conversationId", conversation._id),
    )
    .take(MAX_MESSAGES);
  return messages.sort((a, b) => a._creationTime - b._creationTime);
}

/** The full traveler file of one ticket, with real names. null for another company's ticket. */
export const detail = tenantQuery({
  args: { ticketId: v.id("change_tickets") },
  handler: async (ctx, { ticketId }): Promise<TicketDetail | null> => {
    requireOnCall(ctx.staff);
    const ticket = ownedBy(await ctx.db.get("change_tickets", ticketId), ctx.companyId);
    if (ticket === null) return null;
    const travelers = await companyTravelers(ctx, ctx.companyId);
    const named = (text: string) => rehydrate(text, travelers);
    const traveler = travelers.find((t) => t._id === ticket.travelerId) ?? null;
    const booking = ticket.bookingId ? ownedBy(await ctx.db.get("bookings", ticket.bookingId), ctx.companyId) : null;

    const policy = await ctx.db
      .query("policies")
      .withIndex("by_company_status", (q) => q.eq("companyId", ctx.companyId).eq("status", "approved"))
      .order("desc")
      .first();
    const keys = POLICY_KEYS[ticket.requestedAction];

    const messages = await conversationMessages(ctx, ticket);
    const lastIncoming = messages.filter((m) => m.direction === "in").at(-1)?.at ?? null;
    const mine = ticket.assignedTo !== undefined && ticket.assignedTo === ctx.staff.userId;
    const takeOver = TAKE_OVER_ROLES.includes(ctx.staff.role);

    return {
      ticket: {
        _id: ticket._id,
        status: ticket.status,
        urgency: ticket.urgency,
        requestedAction: ticket.requestedAction,
        escalationReason: ticket.escalationReason ?? null,
        language: ticket.language ?? null,
        summary: named(ticket.summary),
        requestText: ticket.requestText === undefined ? null : named(ticket.requestText),
        verifiedQuotes: ticket.verifiedQuotes,
        estimatedFee: ticket.estimatedFee ?? null,
        createdAt: ticket.createdAt,
        resolvedAt: ticket.resolvedAt ?? null,
        taken: ticket.assignedTo !== undefined,
        mine,
      },
      traveler: traveler
        ? { name: traveler.displayName, travelerRef: traveler.travelerRef, phone: traveler.phone ?? null }
        : null,
      booking: booking
        ? { pnr: booking.pnr, status: booking.status, segments: booking.segments, fareRulesText: booking.fareRulesText }
        : null,
      policy: policy
        ? {
            version: policy.version,
            rules: policy.citations
              .filter((c) => keys.includes(c.ruleKey))
              .sort((a, b) => keys.indexOf(a.ruleKey) - keys.indexOf(b.ruleKey)),
          }
        : null,
      messages: messages.map((m) => ({
        _id: m._id,
        direction: m.direction,
        author: m.direction === "in" ? "traveler" : (m.author ?? "bot"),
        text: named(m.text),
        at: m.at,
        delivery: m.delivery ?? null,
      })),
      canTake: ticket.status === "open" || (ticket.status === "in_progress" && !mine && takeOver),
      canReply: ticket.status === "in_progress" && mine && ticket.conversationId !== undefined,
      canResolve: ticket.status === "in_progress" && (mine || takeOver),
      whatsapp: {
        mode: whatsappMode(),
        recipient: Boolean(traveler?.phone),
        windowEndsAt: lastIncoming === null ? null : windowEndsAt(lastIncoming),
      },
    };
  },
});

// ---------- the three buttons ----------

async function loadTicket(ctx: TenantCtx<MutationCtx>, ticketId: Id<"change_tickets">) {
  requireOnCall(ctx.staff);
  const ticket = ownedBy(await ctx.db.get("change_tickets", ticketId), ctx.companyId);
  if (ticket === null) throw new ConvexError("NOT_FOUND");
  if (ticket.status === "resolved") throw new ConvexError("TICKET_RESOLVED");
  return ticket;
}

async function audit(ctx: TenantCtx<MutationCtx>, action: string, ticketId: Id<"change_tickets">, details: object) {
  await ctx.db.insert("audit_logs", {
    companyId: ctx.companyId,
    actorType: "user",
    actorId: ctx.staff.userId,
    action,
    entityTable: "change_tickets",
    entityId: ticketId,
    details: JSON.stringify(details),
    at: Date.now(),
  });
}

/** "Take": the ticket is the caller's. A manager or admin may take over someone else's. */
export const take = tenantMutation({
  args: { ticketId: v.id("change_tickets") },
  handler: async (ctx, { ticketId }) => {
    const ticket = await loadTicket(ctx, ticketId);
    const from = ticket.assignedTo;
    if (ticket.status === "in_progress") {
      if (from === ctx.staff.userId) throw new ConvexError("ALREADY_YOURS");
      if (!TAKE_OVER_ROLES.includes(ctx.staff.role)) throw new ConvexError("TAKEN_BY_OTHER");
    }
    await ctx.db.patch("change_tickets", ticketId, { status: "in_progress", assignedTo: ctx.staff.userId });
    await audit(ctx, "ticket.take", ticketId, from && from !== ctx.staff.userId ? { takenOverFrom: from } : {});
    return null;
  },
});

/** "Send reply to the traveler": only by the agent who took the ticket, within Meta's 24 hours. */
export const reply = tenantMutation({
  args: { ticketId: v.id("change_tickets"), text: v.string() },
  handler: async (ctx, { ticketId, text }): Promise<{ mode: WhatsAppMode }> => {
    const ticket = await loadTicket(ctx, ticketId);
    if (ticket.status !== "in_progress" || ticket.assignedTo !== ctx.staff.userId) throw new ConvexError("NOT_YOURS");
    const trimmed = text.trim();
    if (trimmed === "") throw new ConvexError("TEXT_EMPTY");
    if (trimmed.length > MAX_REPLY_CHARS) throw new ConvexError("TEXT_TOO_LONG");
    const conversation = ticket.conversationId
      ? ownedBy(await ctx.db.get("night_conversations", ticket.conversationId), ctx.companyId)
      : null;
    if (conversation === null) throw new ConvexError("NO_CONVERSATION");
    const travelers = await companyTravelers(ctx, ctx.companyId);
    const traveler = travelers.find((t) => t._id === ticket.travelerId);
    if (!traveler?.phone) throw new ConvexError("NO_RECIPIENT");
    const lastIncoming = (await conversationMessages(ctx, ticket)).filter((m) => m.direction === "in").at(-1);
    if (!lastIncoming || Date.now() > windowEndsAt(lastIncoming.at)) throw new ConvexError("WINDOW_CLOSED");
    const mode = whatsappMode();
    if (mode === "api" && whatsappApiConfig() === null) throw new ConvexError("WHATSAPP_NOT_CONFIGURED");

    const now = Date.now();
    const messageId = await ctx.db.insert("night_messages", {
      companyId: ctx.companyId,
      conversationId: conversation._id,
      direction: "out",
      author: "agent",
      sentBy: ctx.staff.userId,
      // names → TRV refs, the sender's first name too (architecture.md §5.1)
      text: pseudonymize(trimmed, travelers, traveler.travelerRef).text,
      at: now,
      delivery: { mode, status: mode === "api" ? "queued" : "simulated", at: now },
    });
    await audit(ctx, "ticket.reply", ticketId, { messageId, mode, chars: trimmed.length });
    if (mode === "api") await ctx.scheduler.runAfter(0, internal.nightAssistant.deliverReply, { messageId });
    return { mode };
  },
});

/** "Resolved": done in Amadeus and answered. Ends the night conversation (K6: createdAt → resolvedAt). */
export const resolve = tenantMutation({
  args: { ticketId: v.id("change_tickets") },
  handler: async (ctx, { ticketId }) => {
    const ticket = await loadTicket(ctx, ticketId);
    if (ticket.status !== "in_progress") throw new ConvexError("NOT_TAKEN");
    if (ticket.assignedTo !== ctx.staff.userId && !TAKE_OVER_ROLES.includes(ctx.staff.role)) {
      throw new ConvexError("NOT_YOURS");
    }
    const now = Date.now();
    await ctx.db.patch("change_tickets", ticketId, { status: "resolved", resolvedAt: now });
    if (ticket.conversationId) {
      const conversation = ownedBy(await ctx.db.get("night_conversations", ticket.conversationId), ctx.companyId);
      if (conversation?.ticketId === ticketId) {
        await ctx.db.patch("night_conversations", conversation._id, { state: "completed" });
      }
    }
    await audit(ctx, "ticket.resolve", ticketId, { minutesOpen: Math.round((now - ticket.createdAt) / 60_000) });
    return null;
  },
});
