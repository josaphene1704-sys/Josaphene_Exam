// Candidate search for a proposal (spec.md §3.2 steps 6-7).
// Internal only: called by the proposal action with the request's companyId,
// never from the browser (architecture.md §1.1, rule 1).
import { v } from "convex/values";
import { internalQuery, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { amadeusFor, type FlightOffer, type HotelOffer } from "./integrations/amadeus";
import { buildCandidates, type Candidate } from "./lib/candidates";
import { daysBetween } from "./lib/rules";

/** The company's active policy, only if it is approved and really belongs to the company. */
export async function approvedPolicyOf(
  ctx: QueryCtx,
  companyId: Id<"companies">,
): Promise<Doc<"policies"> | null> {
  const company = await ctx.db.get("companies", companyId);
  if (!company?.activePolicyId) return null;
  const policy = await ctx.db.get("policies", company.activePolicyId);
  if (!policy || policy.companyId !== companyId || policy.status !== "approved") return null;
  return policy;
}

/** The approved policy a search was checked against (also for the model's policy block). */
export type SearchPolicy = {
  policyId: Id<"policies">;
  policyVersion: number;
  policyCompanyId: Id<"companies">;
  rules: Doc<"policies">["rules"];
  citations: Doc<"policies">["citations"];
};

export type SearchResult =
  | { status: "no_policy" }
  | ({ status: "no_availability" } & SearchPolicy)
  | ({ status: "ok"; candidates: Candidate<FlightOffer, HotelOffer>[] } & SearchPolicy);

const isoDate = v.string(); // yyyy-mm-dd

export const searchForRequest = internalQuery({
  args: {
    companyId: v.id("companies"),
    origin: v.string(),
    destination: v.string(),
    departDate: isoDate,
    returnDate: v.optional(isoDate),
    needsHotel: v.boolean(),
    travelers: v.number(),
    rooms: v.optional(v.number()),
    requestDate: isoDate, // receivedAt as yyyy-mm-dd in Asia/Jerusalem
  },
  handler: async (ctx, a): Promise<SearchResult> => {
    // No approved policy → no proposal at all (architecture.md §2.1, "בדיקת נוהל")
    const policy = await approvedPolicyOf(ctx, a.companyId);
    if (!policy) return { status: "no_policy" };

    const amadeus = amadeusFor(ctx, a.companyId);
    const outbound = await amadeus.searchFlights({ origin: a.origin, destination: a.destination, date: a.departDate });
    const inbound = a.returnDate
      ? await amadeus.searchFlights({ origin: a.destination, destination: a.origin, date: a.returnDate })
      : undefined;
    const hotels =
      a.needsHotel && a.returnDate
        ? await amadeus.searchHotels({ city: a.destination, checkIn: a.departDate, checkOut: a.returnDate })
        : undefined;

    const candidates = buildCandidates({
      outbound,
      inbound,
      hotels,
      travelers: a.travelers,
      nights: a.returnDate ? daysBetween(a.departDate, a.returnDate) : 0,
      rooms: a.rooms,
      requestDate: a.requestDate,
      policy,
    });
    const checkedAgainst: SearchPolicy = {
      policyId: policy._id,
      policyVersion: policy.version,
      policyCompanyId: policy.companyId,
      rules: policy.rules,
      citations: policy.citations,
    };
    if (candidates.length === 0) return { status: "no_availability", ...checkedAgainst };
    return { status: "ok", candidates, ...checkedAgainst };
  },
});
