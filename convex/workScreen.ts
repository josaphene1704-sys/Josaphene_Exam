// Reads for the agent's work screen (spec.md §3.2 steps 9-10, issue #23).
// The queue and one request with its latest proposal. Both are tenantQuery: another company's
// request reads as not found. Names are put back here (TRV ref → display name) for the agent's
// eyes only; nothing here is sent to a model, and the stored text keeps the TRV refs.
// The buttons themselves are in proposals.ts (approve / edit / reject / askClient).
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { whatsappMode, type WhatsAppMode } from "./integrations/whatsapp";
import { rehydrate, type TravelerName } from "./lib/pii";
import { windowEndsAt } from "./lib/whatsapp";
import { ownedBy, tenantQuery } from "./lib/tenant";
import { companyTravelers, REVIEW_ROLES } from "./proposals";

type Status = Doc<"travel_requests">["status"];

/** Still the agent's work, newest first in each. */
const ACTIVE: readonly Status[] = ["pending_review", "needs_clarification", "needs_manual", "received", "drafting"];
/** Done: only the most recent, for reference and to copy an approved text. */
const DONE: readonly Status[] = ["approved", "sent", "rejected"];
const ACTIVE_LIMIT = 50;
const DONE_LIMIT = 15;
const PREVIEW_CHARS = 140;

export type QueueItem = {
  _id: Id<"travel_requests">;
  status: Status;
  channel: Doc<"travel_requests">["channel"];
  receivedAt: number;
  sourceRef: string | null;
  travelerName: string | null;
  preview: string;
  piiRemoved: boolean;
};

function travelerName(request: Doc<"travel_requests">, travelers: Doc<"travelers">[]): string | null {
  if (request.travelerId === undefined) return null;
  return travelers.find((t) => t._id === request.travelerId)?.displayName ?? null;
}

function preview(text: string, travelers: TravelerName[]): string {
  const flat = rehydrate(text, travelers).replace(/\s+/g, " ").trim();
  return flat.length > PREVIEW_CHARS ? `${flat.slice(0, PREVIEW_CHARS)}…` : flat;
}

/** The company's requests by status: active ones first, then the latest done ones. */
export const queue = tenantQuery({
  args: {},
  handler: async (ctx): Promise<QueueItem[]> => {
    const travelers = await companyTravelers(ctx, ctx.companyId);
    const items: QueueItem[] = [];
    for (const status of [...ACTIVE, ...DONE]) {
      const rows = await ctx.db
        .query("travel_requests")
        .withIndex("by_company_status_received", (q) => q.eq("companyId", ctx.companyId).eq("status", status))
        .order("desc")
        .take(ACTIVE.includes(status) ? ACTIVE_LIMIT : DONE_LIMIT);
      for (const r of rows) {
        items.push({
          _id: r._id,
          status: r.status,
          channel: r.channel,
          receivedAt: r.receivedAt,
          sourceRef: r.sourceRef ?? null,
          travelerName: travelerName(r, travelers),
          preview: preview(r.scrubbedText, travelers),
          piiRemoved: r.piiRemoved.length > 0,
        });
      }
    }
    return items;
  },
});

/** What the agent needs to know about a flight or hotel. */
export type CatalogItem = {
  kind: "flight" | "hotel";
  externalRef: string;
  airline: string | null;
  flightNumber: string | null;
  origin: string | null;
  destination: string | null;
  departAt: string | null;
  arriveAt: string | null;
  stops: number | null;
  connectionAirport: string | null;
  layoverHours: number | null;
  cabin: Doc<"flights_hotels">["cabin"] | null;
  fareName: string | null;
  hotelName: string | null;
  chain: string | null;
  stars: number | null;
  area: string | null;
  city: string | null;
  price: Doc<"flights_hotels">["price"];
  refundable: boolean;
  cancellationPolicy: string;
};

function catalogItem(doc: Doc<"flights_hotels">): CatalogItem {
  return {
    kind: doc.kind,
    externalRef: doc.externalRef,
    airline: doc.airline ?? null,
    flightNumber: doc.flightNumber ?? null,
    origin: doc.origin ?? null,
    destination: doc.destination ?? null,
    departAt: doc.departAt ?? null,
    arriveAt: doc.arriveAt ?? null,
    stops: doc.stops ?? null,
    connectionAirport: doc.connectionAirport ?? null,
    layoverHours: doc.layoverHours ?? null,
    cabin: doc.cabin ?? null,
    fareName: doc.fareName ?? null,
    hotelName: doc.hotelName ?? null,
    chain: doc.chain ?? null,
    stars: doc.stars ?? null,
    area: doc.area ?? null,
    city: doc.city ?? null,
    price: doc.price,
    refundable: doc.refundable,
    cancellationPolicy: doc.cancellationPolicy,
  };
}

export type ProposalOption = {
  total: Doc<"proposals">["options"][number]["total"];
  compliance: Doc<"proposals">["options"][number]["compliance"];
  violations: Doc<"proposals">["options"][number]["violations"];
  rationale: string;
  outbound: CatalogItem | null;
  return: CatalogItem | null;
  hotel: CatalogItem | null;
};

export type RequestDetail = {
  request: {
    _id: Id<"travel_requests">;
    status: Status;
    channel: Doc<"travel_requests">["channel"];
    receivedAt: number;
    sourceRef: string | null;
    pnr: string | null;
    intent: Doc<"travel_requests">["intent"] | null;
    text: string;
    travelerName: string | null;
    piiRemoved: Doc<"travel_requests">["piiRemoved"];
    extracted: Doc<"travel_requests">["extracted"] | null;
    missingFields: string[];
    clarificationDraft: string | null;
    errorReason: string | null;
  };
  proposal: {
    _id: Id<"proposals">;
    status: Doc<"proposals">["status"];
    model: string;
    policyVersion: number;
    agentEdited: boolean;
    emailDraft: string;
    options: ProposalOption[];
  } | null;
  /** The caller may press approve / edit / reject / ask the client now. */
  canReview: boolean;
  /** For a request that came by WhatsApp: what "send on WhatsApp" needs (ADR-23). null otherwise. */
  whatsapp: {
    mode: WhatsAppMode;
    /** The traveler is identified and has a number to send to. */
    recipient: boolean;
    /** Meta's free-form reply window closes then (compared on the client: no Date.now() in a query). */
    windowEndsAt: number;
    delivery: Doc<"proposals">["whatsappDelivery"] | null;
  } | null;
};

/** One request, with real names, and its latest proposal. null for another company's id. */
export const detail = tenantQuery({
  args: { requestId: v.id("travel_requests") },
  handler: async (ctx, { requestId }): Promise<RequestDetail | null> => {
    const request = ownedBy(await ctx.db.get("travel_requests", requestId), ctx.companyId);
    if (request === null) return null;
    const travelers = await companyTravelers(ctx, ctx.companyId);
    const named = (text: string | undefined) => (text === undefined ? null : rehydrate(text, travelers));

    const proposal = await ctx.db
      .query("proposals")
      .withIndex("by_company_request", (q) => q.eq("companyId", ctx.companyId).eq("requestId", requestId))
      .order("desc")
      .first();

    // A flight or hotel is shown only if it is in the shared catalog or is this company's own rate
    const item = async (id: Id<"flights_hotels"> | undefined): Promise<CatalogItem | null> => {
      if (id === undefined) return null;
      const doc = await ctx.db.get("flights_hotels", id);
      if (doc === null || (doc.companyId !== undefined && doc.companyId !== ctx.companyId)) return null;
      return catalogItem(doc);
    };

    const extracted = request.extracted
      ? {
          ...request.extracted,
          ...(request.extracted.notes !== undefined ? { notes: rehydrate(request.extracted.notes, travelers) } : {}),
          ...(request.extracted.hotelPreference !== undefined
            ? { hotelPreference: rehydrate(request.extracted.hotelPreference, travelers) }
            : {}),
        }
      : null;

    return {
      request: {
        _id: request._id,
        status: request.status,
        channel: request.channel,
        receivedAt: request.receivedAt,
        sourceRef: request.sourceRef ?? null,
        pnr: request.pnr ?? null,
        intent: request.intent ?? null,
        text: rehydrate(request.scrubbedText, travelers),
        travelerName: travelerName(request, travelers),
        piiRemoved: request.piiRemoved,
        extracted,
        missingFields: request.missingFields,
        clarificationDraft: named(request.clarificationDraft),
        errorReason: named(request.errorReason),
      },
      proposal: proposal
        ? {
            _id: proposal._id,
            status: proposal.status,
            model: proposal.model,
            policyVersion: proposal.policyVersion,
            agentEdited: proposal.agentEdited,
            emailDraft: rehydrate(proposal.emailDraft, travelers),
            options: await Promise.all(
              proposal.options.map(async (o) => ({
                total: o.total,
                compliance: o.compliance,
                violations: o.violations,
                rationale: rehydrate(o.rationale, travelers),
                outbound: await item(o.outboundFlightId),
                return: await item(o.returnFlightId),
                hotel: await item(o.hotelId),
              })),
            ),
          }
        : null,
      canReview:
        REVIEW_ROLES.includes(ctx.staff.role) &&
        proposal?.status === "pending_review" &&
        request.status === "pending_review",
      whatsapp:
        request.channel === "whatsapp"
          ? {
              mode: whatsappMode(),
              recipient: travelers.some((t) => t._id === request.travelerId && t.phone !== undefined),
              windowEndsAt: windowEndsAt(request.receivedAt),
              delivery: proposal?.whatsappDelivery ?? null,
            }
          : null,
    };
  },
});
