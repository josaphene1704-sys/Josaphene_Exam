// Saving a proposal for review (spec.md §3.2 step 9 → 10).
// Internal only: the AI pipeline calls it. A proposal is always saved as pending_review,
// and the request moves drafting → pending_review in the same transaction.
// There is no internal function that sets approved / sent (ADR-11): only an agent can.
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import schema from "./schema";

const proposal = schema.tables.proposals.validator.fields;

export const saveForReview = internalMutation({
  args: {
    requestId: v.id("travel_requests"),
    policyId: proposal.policyId,
    policyVersion: proposal.policyVersion,
    options: proposal.options,
    emailDraft: proposal.emailDraft,
    model: proposal.model,
  },
  handler: async (ctx, { requestId, ...draft }) => {
    const request = await ctx.db.get("travel_requests", requestId);
    if (!request) throw new Error(`Request ${requestId} not found`);
    if (request.status !== "drafting") {
      throw new Error(`Request ${requestId}: a proposal can only be saved from drafting (is ${request.status})`);
    }
    const policy = await ctx.db.get("policies", draft.policyId);
    if (!policy || policy.companyId !== request.companyId || policy.version !== draft.policyVersion) {
      throw new Error(`Request ${requestId}: policy ${draft.policyId} v${draft.policyVersion} is not this company's`);
    }
    for (const option of draft.options) {
      for (const id of [option.outboundFlightId, option.returnFlightId, option.hotelId]) {
        if (id === undefined) continue;
        const item = await ctx.db.get("flights_hotels", id);
        if (!item || (item.companyId !== undefined && item.companyId !== request.companyId)) {
          throw new Error(`Request ${requestId}: catalog item ${id} is not available to this company`);
        }
      }
    }
    const proposalId = await ctx.db.insert("proposals", {
      companyId: request.companyId,
      requestId,
      ...draft,
      status: "pending_review",
      agentEdited: false,
    });
    await ctx.db.patch("travel_requests", requestId, { status: "pending_review" });
    return proposalId;
  },
});
