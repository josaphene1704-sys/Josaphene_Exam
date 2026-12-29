// Human approval gates for travel proposals (spec.md §3.2 step 10, ADR-11).
// The agent's four buttons: approve / edit / reject / askClient, plus the copy-ready text
// of an approved proposal. These are the only functions that set a proposal or request to
// `approved`; none of them is internal, so no AI flow or scheduled job can reach them.
// Nothing here sends anything: the agent copies the text into Outlook or WhatsApp.
//
// - agent, manager or admin only (ADR-22), only from pending_review, only within the caller's company.
// - an option with a red violation needs a separate acknowledgedRed: true (risk R15).
// - every action is written to audit_logs; an edit keeps the text before and after (K4).
// - the agent sees and edits real names; an edit is stored with TRV refs again (lib/pii.ts), so
//   proposals never hold a traveler name (architecture.md §5.1).
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { buildSendDraft, type SendDraft } from "./lib/drafts";
import { pseudonymize } from "./lib/pii";
import { ownedBy, tenantMutation, tenantQuery } from "./lib/tenant";

export const REVIEW_ROLES: readonly Doc<"staff">["role"][] = ["agent", "manager", "admin"];

/** Longest text an agent may write into a draft, a reason or a question. */
export const MAX_EMAIL_CHARS = 20000;
export const MAX_NOTE_CHARS = 2000;

type ReviewCtx = MutationCtx & { companyId: Id<"companies">; staff: Doc<"staff"> };

/** The proposal and its request, if the caller may act on them now. Throws otherwise. */
async function loadForReview(ctx: ReviewCtx, proposalId: Id<"proposals">) {
  if (!REVIEW_ROLES.includes(ctx.staff.role)) throw new ConvexError("FORBIDDEN_ROLE");
  // Another company's proposal reads as not found (lib/tenant.ts ownedBy)
  const proposal = ownedBy(await ctx.db.get("proposals", proposalId), ctx.companyId);
  if (proposal === null) throw new ConvexError("NOT_FOUND");
  if (proposal.status !== "pending_review") throw new ConvexError("NOT_PENDING_REVIEW");
  const request = ownedBy(await ctx.db.get("travel_requests", proposal.requestId), ctx.companyId);
  if (request === null) throw new ConvexError("NOT_FOUND");
  if (request.status !== "pending_review") throw new ConvexError("NOT_PENDING_REVIEW");
  return { proposal, request };
}

function checkText(text: string, max: number): string {
  const trimmed = text.trim();
  if (trimmed === "") throw new ConvexError("TEXT_EMPTY");
  if (trimmed.length > max) throw new ConvexError("TEXT_TOO_LONG");
  return trimmed;
}

async function audit(ctx: ReviewCtx, action: string, proposalId: Id<"proposals">, details: object) {
  await ctx.db.insert("audit_logs", {
    companyId: ctx.companyId,
    actorType: "user",
    actorId: ctx.staff.userId,
    action,
    entityTable: "proposals",
    entityId: proposalId,
    details: JSON.stringify(details),
    at: Date.now(),
  });
}

/** Approve: proposal and request → approved. The text is then ready to copy (getSendDraft). */
export const approve = tenantMutation({
  args: { proposalId: v.id("proposals"), acknowledgedRed: v.optional(v.boolean()) },
  handler: async (ctx, { proposalId, acknowledgedRed }) => {
    const { proposal, request } = await loadForReview(ctx, proposalId);
    const redOptions = proposal.options.flatMap((o, i) => (o.compliance === "red" ? [i + 1] : []));
    if (redOptions.length > 0 && acknowledgedRed !== true) throw new ConvexError("RED_NOT_ACKNOWLEDGED");
    const now = Date.now();
    await ctx.db.patch("proposals", proposalId, { status: "approved", reviewedBy: ctx.staff.userId, reviewedAt: now });
    await ctx.db.patch("travel_requests", request._id, { status: "approved" });
    await audit(ctx, "proposal.approve", proposalId, {
      requestId: request._id,
      options: proposal.options.length,
      redOptions,
      redAcknowledged: redOptions.length > 0,
      agentEdited: proposal.agentEdited,
    });
    return null;
  },
});

/**
 * Edit the text only: the email draft and / or each option's rationale. Flights, hotels, prices
 * and compliance stay as the code computed them. The proposal stays in pending_review.
 */
export const edit = tenantMutation({
  args: {
    proposalId: v.id("proposals"),
    emailDraft: v.optional(v.string()),
    rationales: v.optional(v.array(v.string())),
  },
  handler: async (ctx, { proposalId, emailDraft, rationales }) => {
    const { proposal } = await loadForReview(ctx, proposalId);
    if (emailDraft === undefined && rationales === undefined) throw new ConvexError("NOTHING_TO_EDIT");
    if (rationales !== undefined && rationales.length !== proposal.options.length) {
      throw new ConvexError("RATIONALES_COUNT");
    }
    const before: { emailDraft?: string; rationales?: string[] } = {};
    const after: { emailDraft?: string; rationales?: string[] } = {};
    const patch: Partial<Pick<Doc<"proposals">, "emailDraft" | "options">> = {};
    // The agent writes real names; store them as TRV refs, like everything else.
    const travelers = await companyTravelers(ctx, ctx.companyId);
    const store = (text: string, max: number) => pseudonymize(checkText(text, max), travelers).text;
    if (emailDraft !== undefined) {
      const text = store(emailDraft, MAX_EMAIL_CHARS);
      if (text !== proposal.emailDraft) {
        before.emailDraft = proposal.emailDraft;
        after.emailDraft = text;
        patch.emailDraft = text;
      }
    }
    if (rationales !== undefined) {
      const texts = rationales.map((r) => store(r, MAX_NOTE_CHARS));
      if (texts.some((r, i) => r !== proposal.options[i].rationale)) {
        before.rationales = proposal.options.map((o) => o.rationale);
        after.rationales = texts;
        patch.options = proposal.options.map((o, i) => ({ ...o, rationale: texts[i] }));
      }
    }
    if (Object.keys(patch).length === 0) return { changed: false };
    await ctx.db.patch("proposals", proposalId, { ...patch, agentEdited: true });
    await audit(ctx, "proposal.edit", proposalId, { before, after });
    return { changed: true };
  },
});

/** Reject: proposal and request → rejected, with the agent's reason. */
export const reject = tenantMutation({
  args: { proposalId: v.id("proposals"), reason: v.string() },
  handler: async (ctx, { proposalId, reason }) => {
    const { request } = await loadForReview(ctx, proposalId);
    const text = pseudonymize(checkText(reason, MAX_NOTE_CHARS), await companyTravelers(ctx, ctx.companyId)).text;
    const now = Date.now();
    await ctx.db.patch("proposals", proposalId, { status: "rejected", reviewedBy: ctx.staff.userId, reviewedAt: now });
    await ctx.db.patch("travel_requests", request._id, { status: "rejected", errorReason: text });
    await audit(ctx, "proposal.reject", proposalId, { requestId: request._id, reason: text });
    return null;
  },
});

/**
 * Ask the client first: this proposal is set aside (rejected) and the request goes to
 * needs_clarification with the agent's question, which the agent sends.
 */
export const askClient = tenantMutation({
  args: { proposalId: v.id("proposals"), question: v.string() },
  handler: async (ctx, { proposalId, question }) => {
    const { request } = await loadForReview(ctx, proposalId);
    const text = pseudonymize(checkText(question, MAX_NOTE_CHARS), await companyTravelers(ctx, ctx.companyId)).text;
    const now = Date.now();
    await ctx.db.patch("proposals", proposalId, { status: "rejected", reviewedBy: ctx.staff.userId, reviewedAt: now });
    await ctx.db.patch("travel_requests", request._id, { status: "needs_clarification", clarificationDraft: text });
    await audit(ctx, "proposal.ask_client", proposalId, { requestId: request._id, question: text });
    return null;
  },
});

export async function companyTravelers(ctx: QueryCtx, companyId: Id<"companies">) {
  return await ctx.db
    .query("travelers")
    .withIndex("by_company_ref", (q) => q.eq("companyId", companyId))
    .take(5000);
}

/**
 * Copy-ready text of an approved proposal, with real names. null until it is approved.
 * channel defaults to the request's channel (a manual request → email).
 */
export const getSendDraft = tenantQuery({
  args: {
    proposalId: v.id("proposals"),
    channel: v.optional(v.union(v.literal("email"), v.literal("whatsapp"))),
  },
  handler: async (ctx, { proposalId, channel }): Promise<SendDraft | null> => {
    const proposal = ownedBy(await ctx.db.get("proposals", proposalId), ctx.companyId);
    if (proposal === null || proposal.status !== "approved") return null;
    const request = ownedBy(await ctx.db.get("travel_requests", proposal.requestId), ctx.companyId);
    if (request === null) return null;
    const target = channel ?? (request.channel === "whatsapp" ? "whatsapp" : "email");
    return buildSendDraft(target, proposal.emailDraft, request.extracted ?? {}, await companyTravelers(ctx, ctx.companyId));
  },
});
