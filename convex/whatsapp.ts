// WhatsApp Business Cloud API: the webhook and the delivery of an approved proposal (ADR-23).
// Not connected in the prototype: until the secrets are set the webhook answers 503, and
// "send" is simulated (integrations/whatsapp.ts).
//
// Incoming (spec.md §3.2 steps 1-2): Meta → POST /whatsapp/webhook (convex/http.ts)
// - the body must carry Meta's signature (X-Hub-Signature-256, app secret), or it is refused.
// - the company and traveler are found by phone. An unknown or ambiguous number is not stored:
//   only an audit row with a masked number.
// - a text message goes through the same intake as the test console (requests.intakeRequest):
//   PII removed, names → TRV refs, then the pipeline. Other types (image, audio…) → needs_manual.
// - Meta retries a webhook it did not get a 200 for: one request per message id.
//
// After hours (or while a night conversation is going on), a known traveler's text goes to the
// night assistant instead (component 2, convex/nightAssistant.ts). Everything else as above.
//
// Outgoing: only from the agent's button (proposals.sendWhatsApp, ADR-11). In api mode it
// schedules deliver below, which records Meta's answer on the proposal. Nothing here sets a
// proposal or a request to approved / sent.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { httpAction, internalAction, internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { sendText, whatsappApiConfig, whatsappWebhookConfig } from "./integrations/whatsapp";
import { buildSendDraft } from "./lib/drafts";
import { MAX_REQUEST_CHARS, parseSender } from "./lib/intake";
import { maskPhone, MAX_WEBHOOK_BYTES, parseWebhook, verifySignature } from "./lib/whatsapp";
import { goesToNight, receiveNight, type NightJob } from "./nightAssistant";
import { companyTravelers } from "./proposals";
import { intakeRequest } from "./requests";

/** Shown to the agent for a message the pipeline cannot read (Hebrew UI). */
export const UNSUPPORTED_REASON = "הודעת WhatsApp שאינה טקסט (תמונה, הקלטה, מסמך או מיקום): לטיפול הסוכן";

// ---------- webhook ----------

/** Meta's one-time check when the webhook URL is saved: echo the challenge if our token matches. */
export const verifyWebhook = httpAction(async (_ctx, request) => {
  const config = whatsappWebhookConfig();
  if (config === null) return new Response("WhatsApp is not connected", { status: 503 });
  const params = new URL(request.url).searchParams;
  if (params.get("hub.mode") === "subscribe" && params.get("hub.verify_token") === config.verifyToken) {
    return new Response(params.get("hub.challenge") ?? "", { status: 200, headers: { "Content-Type": "text/plain" } });
  }
  return new Response("Forbidden", { status: 403 });
});

/** Incoming messages. 200 once stored (or skipped), so Meta does not retry. */
export const receiveWebhook = httpAction(async (ctx, request) => {
  const config = whatsappWebhookConfig();
  if (config === null) return new Response("WhatsApp is not connected", { status: 503 });
  if (Number(request.headers.get("content-length") ?? 0) > MAX_WEBHOOK_BYTES) {
    return new Response("Too large", { status: 413 });
  }
  const body = await request.text();
  if (body.length > MAX_WEBHOOK_BYTES) return new Response("Too large", { status: 413 });
  if (!(await verifySignature(body, request.headers.get("x-hub-signature-256"), config.appSecret))) {
    return new Response("Bad signature", { status: 401 });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return new Response("Bad JSON", { status: 400 });
  }
  const messages = parseWebhook(payload, config.phoneNumberId);
  if (messages.length > 0) await ctx.runMutation(internal.whatsapp.receive, { messages });
  return new Response("OK", { status: 200 });
});

// ---------- incoming → travel_requests ----------

const incoming = v.object({
  messageId: v.string(),
  from: v.string(),
  receivedAt: v.number(),
  type: v.string(),
  text: v.union(v.string(), v.null()),
});

export type Outcome = "stored" | "unsupported" | "duplicate" | "unknown_sender" | "ambiguous_sender" | "night" | "rate_limited";

/**
 * Store the messages of one webhook call, in one transaction.
 * `inlineAi` (evals only): the night assistant's Claude jobs are returned, not queued.
 */
export const receive = internalMutation({
  args: { messages: v.array(incoming), inlineAi: v.optional(v.boolean()) },
  handler: async (ctx, { messages, inlineAi }): Promise<{ outcomes: Outcome[]; jobs: NightJob[] }> => {
    const outcomes: Outcome[] = [];
    const jobs: NightJob[] = [];
    for (const m of messages) {
      const result = await receiveOne(ctx, m, inlineAi ?? false);
      outcomes.push(result.outcome);
      jobs.push(...result.jobs);
    }
    return { outcomes, jobs };
  },
});

export type ReceiveResult = { outcome: Outcome; jobs: NightJob[]; requestId?: Id<"travel_requests"> };

/**
 * One incoming message. Also the path of the test console's night chat (convex/nightConsole.ts),
 * so a simulated message is handled exactly like Meta's.
 */
export async function receiveOne(
  ctx: MutationCtx,
  m: { messageId: string; from: string; receivedAt: number; type: string; text: string | null },
  inlineAi: boolean,
): Promise<ReceiveResult> {
  const outcome = (o: Outcome) => ({ outcome: o, jobs: [] });
  const sender = parseSender(m.from);
  const phone = sender?.kind === "phone" ? sender.phone : null;

  // The company: by the traveler's phone, else by the company's office number
  const byPhone = phone
    ? await ctx.db
        .query("travelers")
        .withIndex("by_phone", (q) => q.eq("phone", phone))
        .take(10)
    : [];
  const companies = new Set(byPhone.map((t) => t.companyId));
  if (companies.size > 1) return outcome(await skipSender(ctx, m, "whatsapp.ambiguous_sender", "ambiguous_sender"));
  let traveler: Doc<"travelers"> | undefined = byPhone[0];
  let companyId: Id<"companies"> | undefined = traveler?.companyId;
  if (companyId === undefined && phone) {
    const office = await ctx.db
      .query("company_contacts")
      .withIndex("by_value", (q) => q.eq("kind", "phone").eq("value", phone))
      .first();
    companyId = office?.companyId;
  }
  const company = companyId ? await ctx.db.get("companies", companyId) : null;
  if (company === null || !company.isActive) return outcome(await skipSender(ctx, m, "whatsapp.unknown_sender", "unknown_sender"));

  // A known traveler's text, after hours or in a night conversation → the night assistant
  const text = m.text?.trim() ?? "";
  if (traveler && text !== "" && (await goesToNight(ctx, company._id, traveler._id, m.receivedAt))) {
    return await receiveNight(ctx, { company, traveler, messageId: m.messageId, text, receivedAt: m.receivedAt, inlineAi });
  }

  // Meta's retry of a message we already stored
  const existing = await ctx.db
    .query("travel_requests")
    .withIndex("by_company_source", (q) => q.eq("companyId", company._id).eq("sourceRef", m.messageId))
    .first();
  if (existing) return outcome("duplicate");

  if (text === "") {
    const type = /^[a-z_]{1,20}$/.test(m.type) ? m.type : "other";
    const requestId = await ctx.db.insert("travel_requests", {
      companyId: company._id,
      ...(traveler ? { travelerId: traveler._id } : {}),
      channel: "whatsapp",
      sourceRef: m.messageId,
      receivedAt: m.receivedAt,
      scrubbedText: `[WhatsApp: ${type}]`,
      piiRemoved: [],
      missingFields: [],
      status: "needs_manual",
      errorReason: UNSUPPORTED_REASON,
    });
    await ctx.db.insert("audit_logs", {
      companyId: company._id,
      actorType: "system",
      action: "request.submit",
      entityTable: "travel_requests",
      entityId: requestId,
      details: JSON.stringify({ channel: "whatsapp", type, travelerIdentified: traveler !== undefined }),
      at: Date.now(),
    });
    return outcome("unsupported");
  }

  const { requestId } = await intakeRequest(ctx, {
    companyId: company._id,
    companyTravelers: await companyTravelers(ctx, company._id),
    traveler,
    channel: "whatsapp",
    // Longer than a request can be: the start is kept, the agent sees the rest on the phone
    text: text.slice(0, MAX_REQUEST_CHARS),
    sourceRef: m.messageId,
    receivedAt: m.receivedAt,
    actor: { type: "system" },
  });
  return { outcome: "stored", jobs: [], requestId };
}

/** Not stored: no company to put it under. Only the fact, with a masked number, no text. */
async function skipSender(
  ctx: MutationCtx,
  m: { messageId: string; from: string },
  action: string,
  outcome: Outcome,
): Promise<Outcome> {
  await ctx.db.insert("audit_logs", {
    actorType: "system",
    action,
    entityTable: "whatsapp_messages",
    entityId: m.messageId,
    details: JSON.stringify({ from: maskPhone(m.from) }),
    at: Date.now(),
  });
  return outcome;
}

// ---------- outgoing: api mode only ----------

/** The text and the number for a proposal queued for delivery, or null if it is not queued. */
export const deliveryPayload = internalQuery({
  args: { proposalId: v.id("proposals") },
  handler: async (ctx, { proposalId }): Promise<{ to: string; text: string } | null> => {
    const proposal = await ctx.db.get("proposals", proposalId);
    if (proposal?.whatsappDelivery?.status !== "queued") return null;
    const request = await ctx.db.get("travel_requests", proposal.requestId);
    const traveler = request?.travelerId ? await ctx.db.get("travelers", request.travelerId) : null;
    if (!request || !traveler?.phone || traveler.companyId !== proposal.companyId) return null;
    const draft = buildSendDraft("whatsapp", proposal.emailDraft, request.extracted ?? {}, await companyTravelers(ctx, proposal.companyId));
    return draft.channel === "whatsapp" ? { to: traveler.phone, text: draft.text } : null;
  },
});

/** Send through the Cloud API and record Meta's answer (accepted / failed) on the proposal. */
export const deliver = internalAction({
  args: { proposalId: v.id("proposals") },
  handler: async (ctx, { proposalId }) => {
    const payload = await ctx.runQuery(internal.whatsapp.deliveryPayload, { proposalId });
    if (payload === null) return null;
    const config = whatsappApiConfig();
    const result = config ? await sendText(config, payload.to, payload.text) : ({ ok: false, error: "not configured" } as const);
    await ctx.runMutation(internal.whatsapp.recordDelivery, {
      proposalId,
      ...(result.ok ? { messageId: result.messageId } : { error: result.error }),
    });
    return null;
  },
});

/** Meta's answer to a delivery. Touches only whatsappDelivery, never the status (ADR-11). */
export const recordDelivery = internalMutation({
  args: { proposalId: v.id("proposals"), messageId: v.optional(v.string()), error: v.optional(v.string()) },
  handler: async (ctx, { proposalId, messageId, error }) => {
    const proposal = await ctx.db.get("proposals", proposalId);
    if (!proposal?.whatsappDelivery) return null;
    const errorText = (error ?? "unknown error").slice(0, 200);
    const delivery = {
      mode: proposal.whatsappDelivery.mode,
      status: messageId ? ("accepted" as const) : ("failed" as const),
      at: Date.now(),
      ...(messageId ? { messageId } : { error: errorText }),
    };
    await ctx.db.patch("proposals", proposalId, { whatsappDelivery: delivery });
    await ctx.db.insert("audit_logs", {
      companyId: proposal.companyId,
      actorType: "system",
      action: messageId ? "proposal.whatsapp_accepted" : "proposal.whatsapp_failed",
      entityTable: "proposals",
      entityId: proposalId,
      details: JSON.stringify(messageId ? { messageId } : { error: errorText }),
      at: Date.now(),
    });
    return null;
  },
});
