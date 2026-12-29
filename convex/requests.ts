// Travel requests (component 1).
// Public reads and intake (submit) go through tenantQuery / tenantMutation. The processing
// pipeline (convex/pipeline.ts) uses the internal functions at the bottom, which can never
// set approved / sent (ADR-11).
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import type { WorkId } from "@convex-dev/workpool";
import { MAX_REQUEST_CHARS, parseSender, prepareRequestText } from "./lib/intake";
import { ownedBy, tenantMutation, tenantQuery } from "./lib/tenant";
import { pipelinePool } from "./lib/workpool";
import schema, { channel } from "./schema";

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

/** Roles that may enter a request (everyone but the accountant). */
const SUBMIT_ROLES: readonly Doc<"staff">["role"][] = ["agent", "on_call", "manager", "admin"];

/**
 * A new request, typed in or forwarded by staff (the test console). The WhatsApp webhook
 * (convex/whatsapp.ts) stores through the same intakeRequest() below. spec.md §3.2 steps 1-2:
 * - the sender is looked up among this company's travelers (email, or phone in +972 form).
 *   A sender that belongs to another company is refused; an unknown sender is stored without a traveler.
 * - PII is removed and traveler names become TRV refs before the insert. The raw text is never stored.
 * - The pipeline (classify → … → proposal) runs in the background through the workpool.
 */
export const submit = tenantMutation({
  args: {
    channel,
    from: v.optional(v.string()),
    text: v.string(),
    sourceRef: v.optional(v.string()),
    pnr: v.optional(v.string()),
  },
  // Explicit return type: the handler references internal.pipeline, whose types include this module
  handler: async (ctx, args): Promise<{ requestId: Id<"travel_requests">; workId: WorkId }> => {
    if (!SUBMIT_ROLES.includes(ctx.staff.role)) throw new ConvexError("FORBIDDEN_ROLE");
    const text = args.text.trim();
    if (text === "") throw new ConvexError("TEXT_EMPTY");
    if (text.length > MAX_REQUEST_CHARS) throw new ConvexError("TEXT_TOO_LONG");

    const companyTravelers = await ctx.db
      .query("travelers")
      .withIndex("by_company_ref", (q) => q.eq("companyId", ctx.companyId))
      .take(5000);

    let traveler: Doc<"travelers"> | undefined;
    const from = args.from?.trim() ? parseSender(args.from) : null;
    if (args.from?.trim() && from === null) throw new ConvexError("SENDER_INVALID");
    if (from?.kind === "email") {
      const owner = await ctx.db
        .query("company_contacts")
        .withIndex("by_value", (q) => q.eq("kind", "email_domain").eq("value", from.domain))
        .first();
      if (owner && owner.companyId !== ctx.companyId) throw new ConvexError("SENDER_OTHER_COMPANY");
      traveler = companyTravelers.find((t) => t.email?.toLowerCase() === from.email);
    } else if (from?.kind === "phone") {
      const byPhone = await ctx.db
        .query("travelers")
        .withIndex("by_phone", (q) => q.eq("phone", from.phone))
        .take(10);
      traveler = byPhone.find((t) => t.companyId === ctx.companyId);
      const office = await ctx.db
        .query("company_contacts")
        .withIndex("by_value", (q) => q.eq("kind", "phone").eq("value", from.phone))
        .first();
      const otherCompany = byPhone.some((t) => t.companyId !== ctx.companyId) || (office && office.companyId !== ctx.companyId);
      if (!traveler && otherCompany) throw new ConvexError("SENDER_OTHER_COMPANY");
    }

    return await intakeRequest(ctx, {
      companyId: ctx.companyId,
      companyTravelers,
      traveler,
      channel: args.channel,
      text,
      sourceRef: args.sourceRef,
      pnr: args.pnr,
      actor: { type: "user", id: ctx.staff.userId },
    });
  },
});

/**
 * Store a new request and queue the pipeline: PII removed and names → TRV refs before the
 * insert, an audit row, then the pipeline. Shared by submit (staff) and the WhatsApp webhook.
 * The caller has already found the company and the traveler, and checked the text.
 */
export async function intakeRequest(
  ctx: MutationCtx,
  input: {
    companyId: Id<"companies">;
    companyTravelers: Doc<"travelers">[];
    traveler: Doc<"travelers"> | undefined;
    channel: Doc<"travel_requests">["channel"];
    text: string;
    sourceRef?: string;
    pnr?: string;
    receivedAt?: number;
    actor: { type: "user"; id: Id<"users"> } | { type: "system" };
    // The text was already scrubbed (the night assistant hands a new trip over): these kinds were removed
    alreadyScrubbed?: { piiRemoved: Doc<"travel_requests">["piiRemoved"] };
  },
): Promise<{ requestId: Id<"travel_requests">; workId: WorkId }> {
  const { companyId, traveler, channel } = input;
  const { scrubbedText, piiRemoved } = input.alreadyScrubbed
    ? { scrubbedText: input.text, piiRemoved: input.alreadyScrubbed.piiRemoved }
    : prepareRequestText(input.text, input.companyTravelers, traveler?.travelerRef);
  const requestId = await ctx.db.insert("travel_requests", {
    companyId,
    ...(traveler ? { travelerId: traveler._id } : {}),
    channel,
    ...(input.sourceRef ? { sourceRef: input.sourceRef } : {}),
    receivedAt: input.receivedAt ?? Date.now(),
    scrubbedText,
    piiRemoved,
    ...(input.pnr?.trim() ? { pnr: input.pnr.trim().toUpperCase() } : {}),
    missingFields: [],
    status: "received",
  });
  await ctx.db.insert("audit_logs", {
    companyId,
    actorType: input.actor.type,
    ...(input.actor.type === "user" ? { actorId: input.actor.id } : {}),
    action: "request.submit",
    entityTable: "travel_requests",
    entityId: requestId,
    details: JSON.stringify({ channel, travelerIdentified: traveler !== undefined, piiRemoved }),
    at: Date.now(),
  });
  const workId: WorkId = await pipelinePool.enqueueAction(ctx, internal.pipeline.processRequest, { requestId });
  return { requestId, workId };
}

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
