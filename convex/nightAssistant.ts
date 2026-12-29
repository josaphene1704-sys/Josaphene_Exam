// Flow 2: the night assistant (spec.md §3.3, §9.3; architecture.md §2.2). The database side:
// every rule here is code (lib/night.ts, ADR-24); the Claude calls run in nightAgent.ts.
//
// An incoming WhatsApp text from a known traveler comes here (whatsapp.receive) when it arrives
// after hours, or while that traveler already has an open night conversation:
//   1. Meta's retry of the same message → ignored. More than 20 messages an hour → not stored.
//   2. PII removed, names → TRV refs, before anything is stored (spec.md §6.4).
//   3. Emergency word → urgent ticket for the on-call agent at once, no model call.
//   4. Not verified yet → verification in code (PNR of this traveler, or the office phone code).
//      The first message is routed by the model first: a new trip goes to component 1.
//      Two failed attempts → ticket for the on-call agent.
//   5. Verified → a "turn" job (nightAgent.ts): routing + terms explanation with quotes.
//      Info-only question answered from the fare rules → done, no ticket (K7). Anything else →
//      a change ticket for the on-call agent.
//
// The bot never writes `bookings`, and never moves a ticket past `open`: only the on-call agent
// does (ADR-11, humanGate.test.ts). Its replies are information only, with the disclaimer.
// Replies are stored as night_messages; in WHATSAPP_MODE=api they are also sent (deliverReply).
import { HOUR, RateLimiter } from "@convex-dev/rate-limiter";
import { v, type Infer } from "convex/values";
import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { env, internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { sendText, whatsappApiConfig, whatsappMode } from "./integrations/whatsapp";
import { HOLIDAYS, isAfterHours, parseBusinessHours, type BusinessHours } from "./lib/businessHours";
import { MAX_REQUEST_CHARS, prepareRequestText } from "./lib/intake";
import {
  BOT_TEXTS,
  detectLanguage,
  isEmergency,
  verificationStep,
  withDisclaimer,
  type BotTextKey,
  type EscalationReason,
  type Language,
} from "./lib/night";
import { rehydrate } from "./lib/pii";
import { maskPhone } from "./lib/whatsapp";
import { nightPool } from "./lib/workpool";
import { companyTravelers } from "./proposals";
import { intakeRequest } from "./requests";
import { requestedAction as requestedActionValidator } from "./schema";

/** A conversation idle longer than this is over: the next message starts a new one. */
export const CONVERSATION_IDLE_MS = 12 * 60 * 60 * 1000;

/** The traveler's messages passed to the model and to the ticket, at most this long. */
export const MAX_CONVERSATION_CHARS = 8000;

/** Messages a conversation keeps (far above a real night conversation). */
const MAX_MESSAGES = 200;

// 20 messages an hour per traveler (architecture.md §6.3). Keyed by the traveler's id, so no
// phone number is stored in the limiter.
export const rateLimiter = new RateLimiter(components.rateLimiter, {
  nightMessages: { kind: "fixed window", rate: 20, period: HOUR },
});

/** Shown to the on-call agent when the ticket has no model summary (Hebrew UI). */
export const FIXED_SUMMARIES = {
  emergency: "הסלמה מיידית: מילת חירום בהודעת הנוסע. לא נעשתה קריאה למודל.",
  failed_verification: "הסלמה: שני ניסיונות אימות נכשלו. אין לחשוף פרטי הזמנה לפני אימות בשיחה.",
  no_booking: "הנוסע אומת, אבל לא נמצאה הזמנה פעילה.",
  ai_failed: "לא נוצר סיכום אוטומטי (תקלה בקריאה למודל). יש לקרוא את הודעות הנוסע.",
} as const;

export type NightJob = { conversationId: Id<"night_conversations">; job: "route_first" | "turn" };

/** BUSINESS_HOURS, or the default if it is malformed (logged): a bad value must not drop messages. */
export function businessHours(): BusinessHours {
  try {
    return parseBusinessHours(env.BUSINESS_HOURS);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    return parseBusinessHours(undefined);
  }
}

// ---------- routing from whatsapp.receive ----------

/** The traveler's conversation that is still going on at `at`, if any. */
export async function activeConversation(
  ctx: QueryCtx,
  companyId: Id<"companies">,
  travelerId: Id<"travelers">,
  at: number,
): Promise<Doc<"night_conversations"> | null> {
  const last = await ctx.db
    .query("night_conversations")
    .withIndex("by_company_traveler_last", (q) => q.eq("companyId", companyId).eq("travelerId", travelerId))
    .order("desc")
    .first();
  if (!last || last.state === "completed" || at - last.lastMessageAt > CONVERSATION_IDLE_MS) return null;
  return last;
}

/** Does this message go to the night assistant? After hours, or a conversation still going on. */
export async function goesToNight(
  ctx: QueryCtx,
  companyId: Id<"companies">,
  travelerId: Id<"travelers">,
  at: number,
): Promise<boolean> {
  if (isAfterHours(at, businessHours(), HOLIDAYS)) return true;
  return (await activeConversation(ctx, companyId, travelerId, at)) !== null;
}

export type NightOutcome = "night" | "duplicate" | "rate_limited";

/**
 * One incoming text message of a known traveler. `inlineAi` (evals only): the Claude jobs are
 * returned instead of queued, and the caller runs them.
 */
export async function receiveNight(
  ctx: MutationCtx,
  input: {
    company: Doc<"companies">;
    traveler: Doc<"travelers">;
    messageId: string;
    text: string;
    receivedAt: number;
    inlineAi: boolean;
  },
): Promise<{ outcome: NightOutcome; jobs: NightJob[] }> {
  const { company, traveler } = input;
  const companyId = company._id;

  const duplicate = await ctx.db
    .query("night_messages")
    .withIndex("by_company_source", (q) => q.eq("companyId", companyId).eq("sourceRef", input.messageId))
    .first();
  if (duplicate) return { outcome: "duplicate", jobs: [] };

  const limit = await rateLimiter.limit(ctx, "nightMessages", { key: traveler._id });
  if (!limit.ok) {
    await audit(ctx, companyId, "night.rate_limited", "travelers", traveler._id, {
      from: maskPhone(traveler.phone ?? ""),
    });
    return { outcome: "rate_limited", jobs: [] };
  }

  const raw = input.text.slice(0, MAX_REQUEST_CHARS);
  const { scrubbedText, piiRemoved } = prepareRequestText(
    raw,
    await companyTravelers(ctx, companyId),
    traveler.travelerRef,
  );

  let conversation = await activeConversation(ctx, companyId, traveler._id, input.receivedAt);
  if (conversation === null) {
    const id = await ctx.db.insert("night_conversations", {
      companyId,
      travelerId: traveler._id,
      language: detectLanguage(raw),
      state: "awaiting_verification",
      askedForCode: false,
      failedAttempts: 0,
      aiBusy: false,
      pendingTurn: false,
      startedAt: input.receivedAt,
      lastMessageAt: input.receivedAt,
    });
    conversation = (await ctx.db.get("night_conversations", id))!;
    await audit(ctx, companyId, "night.conversation_start", "night_conversations", id, {
      travelerIdentified: true,
    });
  }
  await ctx.db.insert("night_messages", {
    companyId,
    conversationId: conversation._id,
    direction: "in",
    text: scrubbedText,
    ...(piiRemoved.length ? { piiRemoved } : {}),
    sourceRef: input.messageId,
    at: input.receivedAt,
  });
  await ctx.db.patch("night_conversations", conversation._id, {
    lastMessageAt: Math.max(conversation.lastMessageAt, input.receivedAt),
  });
  conversation = (await ctx.db.get("night_conversations", conversation._id))!;

  const jobs = await nextStep(ctx, conversation, scrubbedText, input.receivedAt, input.inlineAi);
  return { outcome: "night", jobs };
}

/** What the bot does with one new message, by the conversation's state. */
async function nextStep(
  ctx: MutationCtx,
  conversation: Doc<"night_conversations">,
  text: string,
  receivedAt: number,
  inlineAi: boolean,
): Promise<NightJob[]> {
  const lang = conversation.language;

  if (conversation.state === "ticket_open") {
    if (isEmergency(text) && conversation.ticketId) {
      const ticket = await ctx.db.get("change_tickets", conversation.ticketId);
      if (ticket && ticket.urgency !== "urgent") {
        await ctx.db.patch("change_tickets", ticket._id, {
          urgency: "urgent",
          ...(ticket.escalationReason ? {} : { escalationReason: "emergency" as const }),
        });
      }
      await reply(ctx, conversation, BOT_TEXTS.escalated_emergency[lang]);
    } else {
      await reply(ctx, conversation, BOT_TEXTS.message_added[lang]);
    }
    return [];
  }

  if (conversation.state === "verified") {
    if (isEmergency(text)) {
      await escalate(ctx, conversation, "emergency");
      return [];
    }
    return await queueJob(ctx, conversation, "turn", inlineAi);
  }

  // awaiting_verification: the traveler's bookings and the company's office phones, this company only
  const bookings = await ctx.db
    .query("bookings")
    .withIndex("by_company_traveler", (q) =>
      q.eq("companyId", conversation.companyId).eq("travelerId", conversation.travelerId),
    )
    .take(100);
  const officePhones = (
    await ctx.db
      .query("company_contacts")
      .withIndex("by_company", (q) => q.eq("companyId", conversation.companyId))
      .take(100)
  )
    .filter((c) => c.kind === "phone")
    .map((c) => c.value);

  const step = verificationStep(
    { askedForCode: conversation.askedForCode, failedAttempts: conversation.failedAttempts },
    text,
    {
      traveler: { companyId: conversation.companyId, travelerId: conversation.travelerId },
      bookings,
      officePhones,
      now: receivedAt,
    },
  );

  switch (step.kind) {
    case "escalate": {
      await ctx.db.patch("night_conversations", conversation._id, { failedAttempts: step.failedAttempts });
      await escalate(ctx, { ...conversation, failedAttempts: step.failedAttempts }, step.reason);
      return [];
    }
    case "ask_code": {
      if (step.retry) {
        await ctx.db.patch("night_conversations", conversation._id, { failedAttempts: step.failedAttempts });
        await reply(ctx, conversation, BOT_TEXTS.ask_code_retry[lang]);
        return [];
      }
      // The first message: the model routes it first (a new trip needs no verification)
      if (conversation.aiBusy) return [];
      return await queueJob(ctx, conversation, "route_first", inlineAi);
    }
    case "verified": {
      await ctx.db.patch("night_conversations", conversation._id, {
        state: "verified",
        ...(step.booking ? { bookingId: step.booking._id } : {}),
      });
      await audit(ctx, conversation.companyId, "night.verified", "night_conversations", conversation._id, {
        method: step.method,
        booking: step.booking !== null,
      });
      const verified = (await ctx.db.get("night_conversations", conversation._id))!;
      if (step.booking === null) {
        await openTicket(ctx, verified, {
          requestedAction: "other",
          summary: FIXED_SUMMARIES.no_booking,
          urgency: "normal",
          verifiedQuotes: [],
        });
        await reply(ctx, verified, BOT_TEXTS.no_active_booking[lang]);
        return [];
      }
      return await queueJob(ctx, verified, "turn", inlineAi);
    }
  }
}

/** Queue a Claude job, or mark one pending if a job of this conversation is already running. */
async function queueJob(
  ctx: MutationCtx,
  conversation: Doc<"night_conversations">,
  job: NightJob["job"],
  inlineAi: boolean,
): Promise<NightJob[]> {
  if (conversation.aiBusy) {
    await ctx.db.patch("night_conversations", conversation._id, { pendingTurn: true });
    return [];
  }
  await ctx.db.patch("night_conversations", conversation._id, { aiBusy: true, pendingTurn: false });
  if (inlineAi) return [{ conversationId: conversation._id, job }];
  await nightPool.enqueueAction(ctx, internal.nightAgent.runJob, { conversationId: conversation._id, job });
  return [];
}

/** After a job: run another turn if messages came in meanwhile and the conversation is verified. */
async function finishJob(
  ctx: MutationCtx,
  conversationId: Id<"night_conversations">,
  inlineAi: boolean,
): Promise<NightJob | null> {
  const conversation = await ctx.db.get("night_conversations", conversationId);
  if (!conversation) return null;
  const again = conversation.pendingTurn && conversation.state === "verified";
  await ctx.db.patch("night_conversations", conversationId, { aiBusy: false, pendingTurn: false });
  if (!again) return null;
  const jobs = await queueJob(ctx, { ...conversation, aiBusy: false }, "turn", inlineAi);
  return jobs[0] ?? null;
}

// ---------- tickets, replies, audit ----------

async function escalate(ctx: MutationCtx, conversation: Doc<"night_conversations">, reason: EscalationReason) {
  await openTicket(ctx, conversation, {
    requestedAction: "other",
    escalationReason: reason,
    summary: FIXED_SUMMARIES[reason],
    urgency: "urgent",
    verifiedQuotes: [],
  });
  const key: BotTextKey = reason === "emergency" ? "escalated_emergency" : "escalated_failed_verification";
  await reply(ctx, conversation, BOT_TEXTS[key][conversation.language]);
}

type TicketFields = {
  requestedAction: Infer<typeof requestedActionValidator>;
  escalationReason?: EscalationReason;
  summary: string;
  urgency: "normal" | "urgent";
  verifiedQuotes: string[];
  estimatedFee?: { amount: number; currency: string };
};

/** The traveler's messages of this conversation, oldest first (scrubbed). */
async function incomingTexts(ctx: QueryCtx, conversation: Doc<"night_conversations">) {
  const messages = await ctx.db
    .query("night_messages")
    .withIndex("by_company_conversation_at", (q) =>
      q.eq("companyId", conversation.companyId).eq("conversationId", conversation._id),
    )
    .take(MAX_MESSAGES);
  return messages.filter((m) => m.direction === "in");
}

function joinTexts(texts: string[]): string {
  return texts.join("\n").slice(-MAX_CONVERSATION_CHARS);
}

/** A change ticket for the on-call agent (status open: only the on-call agent moves it on). */
async function openTicket(ctx: MutationCtx, conversation: Doc<"night_conversations">, fields: TicketFields) {
  const incoming = await incomingTexts(ctx, conversation);
  const ticketId = await ctx.db.insert("change_tickets", {
    companyId: conversation.companyId,
    ...(conversation.bookingId ? { bookingId: conversation.bookingId } : {}),
    travelerId: conversation.travelerId,
    conversationId: conversation._id,
    requestedAction: fields.requestedAction,
    ...(fields.escalationReason ? { escalationReason: fields.escalationReason } : {}),
    language: conversation.language,
    requestText: joinTexts(incoming.map((m) => m.text)),
    summary: fields.summary,
    urgency: fields.urgency,
    verifiedQuotes: fields.verifiedQuotes,
    ...(fields.estimatedFee ? { estimatedFee: fields.estimatedFee } : {}),
    status: "open",
    createdAt: Date.now(),
  });
  await ctx.db.patch("night_conversations", conversation._id, { state: "ticket_open", ticketId });
  await audit(ctx, conversation.companyId, "night.ticket_open", "change_tickets", ticketId, {
    conversationId: conversation._id,
    urgency: fields.urgency,
    requestedAction: fields.requestedAction,
    ...(fields.escalationReason ? { escalationReason: fields.escalationReason } : {}),
  });
  return ticketId;
}

/** A bot reply (with the disclaimer): stored, and sent in api mode. Information only. */
async function reply(ctx: MutationCtx, conversation: Doc<"night_conversations">, text: string) {
  const mode = whatsappMode();
  const at = Math.max(Date.now(), conversation.lastMessageAt);
  const messageId = await ctx.db.insert("night_messages", {
    companyId: conversation.companyId,
    conversationId: conversation._id,
    direction: "out",
    author: "bot",
    text: withDisclaimer(text, conversation.language),
    at,
    delivery: { mode, status: mode === "simulator" ? "simulated" : "queued", at },
  });
  if (mode === "api") await ctx.scheduler.runAfter(0, internal.nightAssistant.deliverReply, { messageId });
}

async function audit(
  ctx: MutationCtx,
  companyId: Id<"companies">,
  action: string,
  entityTable: string,
  entityId: string,
  details: Record<string, unknown>,
) {
  await ctx.db.insert("audit_logs", {
    companyId,
    actorType: "system",
    action,
    entityTable,
    entityId,
    details: JSON.stringify(details),
    at: Date.now(),
  });
}

// ---------- the agent's side (nightAgent.ts) ----------

export type TurnInput = {
  companyId: Id<"companies">;
  travelerRef: string;
  language: Language;
  state: Doc<"night_conversations">["state"];
  messages: string[]; // the traveler's, scrubbed, oldest first
  lastMessageAt: number;
  // Only after verification: the model never sees a booking before it (spec.md §9.3)
  booking: { pnr: string; status: string; segments: { description: string; date: string }[]; fareRulesText: string } | null;
};

/** What a job needs. null when the conversation is gone or over. */
export const turnInput = internalQuery({
  args: { conversationId: v.id("night_conversations") },
  handler: async (ctx, { conversationId }): Promise<TurnInput | null> => {
    const conversation = await ctx.db.get("night_conversations", conversationId);
    if (!conversation || conversation.state === "completed") return null;
    const traveler = await ctx.db.get("travelers", conversation.travelerId);
    if (!traveler || traveler.companyId !== conversation.companyId) return null;
    const booking =
      conversation.state !== "awaiting_verification" && conversation.bookingId
        ? await ctx.db.get("bookings", conversation.bookingId)
        : null;
    const ownBooking =
      booking && booking.companyId === conversation.companyId && booking.travelerId === conversation.travelerId
        ? booking
        : null;
    const incoming = await incomingTexts(ctx, conversation);
    return {
      companyId: conversation.companyId,
      travelerRef: traveler.travelerRef,
      language: conversation.language,
      state: conversation.state,
      messages: incoming.map((m) => m.text),
      lastMessageAt: conversation.lastMessageAt,
      booking: ownBooking
        ? {
            pnr: ownBooking.pnr,
            status: ownBooking.status,
            segments: ownBooking.segments,
            fareRulesText: ownBooking.fareRulesText,
          }
        : null,
    };
  },
});

/** Hand a new trip over to component 1 (the agents' queue) and end the conversation. */
async function handOffNewTrip(ctx: MutationCtx, conversation: Doc<"night_conversations">) {
  const traveler = await ctx.db.get("travelers", conversation.travelerId);
  const incoming = await incomingTexts(ctx, conversation);
  const piiRemoved = [...new Set(incoming.flatMap((m) => m.piiRemoved ?? []))];
  const { requestId } = await intakeRequest(ctx, {
    companyId: conversation.companyId,
    companyTravelers: await companyTravelers(ctx, conversation.companyId),
    traveler: traveler ?? undefined,
    channel: "whatsapp",
    text: joinTexts(incoming.map((m) => m.text)),
    sourceRef: incoming[0]?.sourceRef,
    receivedAt: incoming[0]?.at ?? conversation.startedAt,
    actor: { type: "system" },
    alreadyScrubbed: { piiRemoved },
  });
  await ctx.db.patch("night_conversations", conversation._id, { state: "completed" });
  await audit(ctx, conversation.companyId, "night.handoff_new_trip", "night_conversations", conversation._id, {
    requestId,
  });
  await reply(ctx, conversation, BOT_TEXTS.new_trip_handed_off[conversation.language]);
}

/** The routing of the first, unverified message: a new trip → component 1, else ask for the code. */
export const afterRouteFirst = internalMutation({
  args: {
    conversationId: v.id("night_conversations"),
    newTrip: v.boolean(),
    inlineAi: v.optional(v.boolean()),
  },
  handler: async (ctx, { conversationId, newTrip, inlineAi }): Promise<NightJob | null> => {
    const conversation = await ctx.db.get("night_conversations", conversationId);
    if (!conversation) return null;
    // Verified or escalated meanwhile (a later message): nothing to ask any more
    if (conversation.state === "awaiting_verification" && !conversation.askedForCode) {
      if (newTrip) {
        await handOffNewTrip(ctx, conversation);
      } else {
        await ctx.db.patch("night_conversations", conversationId, { askedForCode: true });
        await reply(ctx, conversation, BOT_TEXTS.ask_code[conversation.language]);
      }
    }
    return await finishJob(ctx, conversationId, inlineAi ?? false);
  },
});

/** The result of a verified turn, all checked in code in nightAgent.ts. */
export const recordTurn = internalMutation({
  args: {
    conversationId: v.id("night_conversations"),
    inlineAi: v.optional(v.boolean()),
    newTrip: v.boolean(),
    explanation: v.union(v.string(), v.null()), // the reply's body, or null (no usable explanation)
    ticket: v.union(
      v.null(),
      v.object({
        requestedAction: requestedActionValidator,
        summary: v.string(),
        urgency: v.union(v.literal("normal"), v.literal("urgent")),
        verifiedQuotes: v.array(v.string()),
        estimatedFee: v.optional(v.object({ amount: v.number(), currency: v.string() })),
      }),
    ),
  },
  handler: async (ctx, args): Promise<NightJob | null> => {
    const conversation = await ctx.db.get("night_conversations", args.conversationId);
    if (!conversation || conversation.state === "completed") {
      return await finishJob(ctx, args.conversationId, args.inlineAi ?? false);
    }
    if (args.newTrip) {
      await handOffNewTrip(ctx, conversation);
      return await finishJob(ctx, args.conversationId, args.inlineAi ?? false);
    }
    const lang = conversation.language;
    const parts: string[] = [];
    if (args.explanation) parts.push(args.explanation);
    if (conversation.state === "ticket_open") {
      // An emergency opened a ticket while the model was answering: no second ticket
      parts.push(BOT_TEXTS.message_added[lang]);
    } else if (args.ticket) {
      await openTicket(ctx, conversation, args.ticket);
      parts.push(BOT_TEXTS.ticket_received[lang]);
    }
    if (parts.length > 0) await reply(ctx, conversation, parts.join("\n\n"));
    return await finishJob(ctx, args.conversationId, args.inlineAi ?? false);
  },
});

// ---------- outgoing, api mode only ----------

/** The text (real names put back) and number of a queued reply, the bot's or the on-call agent's, or null. */
export const replyPayload = internalQuery({
  args: { messageId: v.id("night_messages") },
  handler: async (ctx, { messageId }): Promise<{ to: string; text: string } | null> => {
    const message = await ctx.db.get("night_messages", messageId);
    if (message?.direction !== "out" || message.delivery?.status !== "queued") return null;
    const conversation = await ctx.db.get("night_conversations", message.conversationId);
    const traveler = conversation ? await ctx.db.get("travelers", conversation.travelerId) : null;
    if (!traveler?.phone || traveler.companyId !== message.companyId) return null;
    return { to: traveler.phone, text: rehydrate(message.text, await companyTravelers(ctx, message.companyId)) };
  },
});

export const deliverReply = internalAction({
  args: { messageId: v.id("night_messages") },
  handler: async (ctx, { messageId }) => {
    const payload = await ctx.runQuery(internal.nightAssistant.replyPayload, { messageId });
    if (payload === null) return null;
    const config = whatsappApiConfig();
    const result = config
      ? await sendText(config, payload.to, payload.text)
      : ({ ok: false, error: "not configured" } as const);
    await ctx.runMutation(internal.nightAssistant.recordReplyDelivery, {
      messageId,
      ...(result.ok ? { waMessageId: result.messageId } : { error: result.error }),
    });
    return null;
  },
});

/** Meta's answer to a bot reply. Touches only the message's delivery. */
export const recordReplyDelivery = internalMutation({
  args: { messageId: v.id("night_messages"), waMessageId: v.optional(v.string()), error: v.optional(v.string()) },
  handler: async (ctx, { messageId, waMessageId, error }) => {
    const message = await ctx.db.get("night_messages", messageId);
    if (!message?.delivery) return null;
    await ctx.db.patch("night_messages", messageId, {
      delivery: {
        mode: message.delivery.mode,
        status: waMessageId ? "accepted" : "failed",
        at: Date.now(),
        ...(waMessageId ? { messageId: waMessageId } : { error: (error ?? "unknown error").slice(0, 200) }),
      },
    });
    return null;
  },
});
