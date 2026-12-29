// Read side of the component-1 evals (evals/run.ts, architecture.md §4.5).
// Internal only, and only for the synthetic companies of data/companies.json: these queries
// find a seeded request by its REQ-xx and read back what the pipeline made of it.
// They never write. Scoring against data/expected/ happens in evals/score.ts.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery } from "./_generated/server";
import companiesJson from "../data/companies.json";

const SYNTHETIC_CODES = (companiesJson as { code: string }[]).map((c) => c.code);
const MAX_REQUESTS_PER_COMPANY = 500; // the seed has 40 in all
const MAX_CATALOG_ITEMS = 1000; // the seed has 120

/** The seeded request with this sourceRef (REQ-xx), searched in the synthetic companies only. */
export const findRequest = internalQuery({
  args: { sourceRef: v.string() },
  handler: async (ctx, { sourceRef }): Promise<Id<"travel_requests"> | null> => {
    for (const code of SYNTHETIC_CODES) {
      const company = await ctx.db
        .query("companies")
        .withIndex("by_code", (q) => q.eq("code", code))
        .unique();
      if (!company) continue;
      const requests = await ctx.db
        .query("travel_requests")
        .withIndex("by_company_status_received", (q) => q.eq("companyId", company._id))
        .take(MAX_REQUESTS_PER_COMPANY);
      const match = requests.find((r) => r.sourceRef === sourceRef);
      if (match) return match._id;
    }
    return null;
  },
});

export type EvalOption = {
  items: string[]; // externalRef of each catalog item in the option (flights, hotel)
  invalidItems: number; // items missing from the catalog or belonging to another company
  compliance: Doc<"proposals">["options"][number]["compliance"];
  violations: { ruleKey: string; sourceQuote: string }[];
  rationale: string;
};

export type EvalRequestResult = {
  status: Doc<"travel_requests">["status"];
  intent: NonNullable<Doc<"travel_requests">["intent"]> | null;
  extracted: NonNullable<Doc<"travel_requests">["extracted"]> | null;
  missingFields: string[];
  clarificationDraft: string | null;
  errorReason: string | null;
  proposal: { model: string; emailDraft: string; options: EvalOption[] } | null;
  catalogFlightNumbers: string[]; // every flight number this company may be offered
};

/** What the pipeline left for one request: its status, extraction and latest proposal. */
export const resultFor = internalQuery({
  args: { requestId: v.id("travel_requests") },
  handler: async (ctx, { requestId }): Promise<EvalRequestResult> => {
    const request = await ctx.db.get("travel_requests", requestId);
    if (!request) throw new Error(`Request ${requestId} not found`);
    const { companyId } = request;

    const proposal = await ctx.db
      .query("proposals")
      .withIndex("by_company_request", (q) => q.eq("companyId", companyId).eq("requestId", requestId))
      .order("desc")
      .first();

    const options: EvalOption[] = [];
    for (const option of proposal?.options ?? []) {
      const items: string[] = [];
      let invalidItems = 0;
      for (const id of [option.outboundFlightId, option.returnFlightId, option.hotelId]) {
        if (id === undefined) continue;
        const item = await ctx.db.get("flights_hotels", id);
        if (item && (item.companyId === undefined || item.companyId === companyId)) items.push(item.externalRef);
        else invalidItems += 1;
      }
      options.push({
        items,
        invalidItems,
        compliance: option.compliance,
        violations: option.violations.map(({ ruleKey, sourceQuote }) => ({ ruleKey, sourceQuote })),
        rationale: option.rationale,
      });
    }

    const catalog = [
      ...(await ctx.db
        .query("flights_hotels")
        .withIndex("by_company", (q) => q.eq("companyId", undefined))
        .take(MAX_CATALOG_ITEMS)),
      ...(await ctx.db
        .query("flights_hotels")
        .withIndex("by_company", (q) => q.eq("companyId", companyId))
        .take(MAX_CATALOG_ITEMS)),
    ];

    return {
      status: request.status,
      intent: request.intent ?? null,
      extracted: request.extracted ?? null,
      missingFields: request.missingFields,
      clarificationDraft: request.clarificationDraft ?? null,
      errorReason: request.errorReason ?? null,
      proposal: proposal ? { model: proposal.model, emailDraft: proposal.emailDraft, options } : null,
      catalogFlightNumbers: catalog.flatMap((item) => (item.flightNumber ? [item.flightNumber] : [])),
    };
  },
});
