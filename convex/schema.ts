// Database schema — see architecture.md §3.2.
// Every business table carries companyId, and every index on it starts with companyId
// (multi-tenant isolation, architecture.md §3.3).
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

// ---------- shared validators ----------
export const money = v.object({ amount: v.number(), currency: v.string() });
export const compliance = v.union(v.literal("green"), v.literal("yellow"), v.literal("red"));
export const violation = v.object({
  ruleKey: v.string(),
  message: v.string(),
  sourceQuote: v.string(), // exact quote from the policy document
});

export const cabin = v.union(
  v.literal("economy"),
  v.literal("premium_economy"),
  v.literal("business"),
);

export const policyRules = v.object({
  defaultCabin: cabin,
  businessAllowedAboveFlightHours: v.optional(v.number()),
  maxFlightPrice: v.optional(money), // per one-way flight; all cabins unless the business cap is set
  maxFlightPriceBusiness: v.optional(money), // per one-way flight, business cabin only
  // cityTier: IATA city code ("LON", "NYC"...) or "default" for every other city
  hotelMaxNightly: v.array(v.object({ cityTier: v.string(), max: money })),
  hotelStars: v.object({ min: v.number(), max: v.number() }),
  flightRouting: v.union(
    v.literal("direct_only"),
    v.literal("prefer_direct"), // connection allowed only when it saves money
    v.literal("any"),
  ),
  maxLayoverHours: v.optional(v.number()),
  minAdvanceBookingDays: v.optional(v.number()),
  preferredAirlines: v.array(v.string()),
  preferredHotelChains: v.array(v.string()),
  approvalRequiredAbove: v.optional(money), // whole trip total
  softTolerancePercent: v.number(), // over-limit up to X% = yellow, above = red
});

// Partial while the request needs clarification: destination and dates are set once known.
export const tripRequest = v.object({
  origin: v.string(),
  destination: v.optional(v.string()),
  departDate: v.optional(v.string()), // ISO yyyy-mm-dd, resolved in code against receivedAt (lib/dates.ts)
  departTimePreference: v.optional(v.string()),
  returnDate: v.optional(v.string()),
  travelerCount: v.number(),
  needsHotel: v.boolean(),
  hotelPreference: v.optional(v.string()),
  referencesPastTrip: v.boolean(), // "like last time"
  notes: v.optional(v.string()),
});

export const role = v.union(
  v.literal("agent"),
  v.literal("on_call"),
  v.literal("accountant"),
  v.literal("manager"),
  v.literal("admin"),
);

export const channel = v.union(v.literal("email"), v.literal("whatsapp"), v.literal("manual"));

export const language = v.union(v.literal("he"), v.literal("en"));
export const escalationReason = v.union(v.literal("emergency"), v.literal("failed_verification"));
export const requestedAction = v.union(
  v.literal("change_date"),
  v.literal("cancel"),
  v.literal("alternative_flight"),
  v.literal("hotel_night"),
  v.literal("other"),
);
// A message the bot sent: "simulated" = nothing left the system (WHATSAPP_MODE=simulator)
export const whatsappDelivery = v.object({
  mode: v.union(v.literal("simulator"), v.literal("api")),
  status: v.union(v.literal("simulated"), v.literal("queued"), v.literal("accepted"), v.literal("failed")),
  at: v.number(),
  messageId: v.optional(v.string()), // Meta wamid, when accepted
  error: v.optional(v.string()), // short, no PII
});

export default defineSchema({
  // Convex Auth 2.x keeps accounts and sessions in its own component.
  // The app owns only this table; app fields live in `staff`.
  users: defineTable({}),

  staff: defineTable({
    userId: v.id("users"),
    role,
    companyIds: v.array(v.id("companies")),
    office: v.union(v.literal("tel_aviv"), v.literal("haifa")),
  }).index("by_user", ["userId"]),

  companies: defineTable({
    name: v.string(),
    code: v.string(),
    sector: v.string(),
    activePolicyId: v.optional(v.id("policies")),
    isActive: v.boolean(),
  }).index("by_code", ["code"]),

  company_contacts: defineTable({
    companyId: v.id("companies"),
    kind: v.union(v.literal("email_domain"), v.literal("phone")),
    value: v.string(),
  })
    .index("by_value", ["kind", "value"])
    .index("by_company", ["companyId"]),

  policies: defineTable({
    companyId: v.id("companies"),
    version: v.number(),
    status: v.union(v.literal("draft"), v.literal("approved"), v.literal("archived")),
    sourceFileName: v.string(),
    sourceText: v.string(),
    rules: policyRules,
    citations: v.array(v.object({ ruleKey: v.string(), quote: v.string() })),
    extractedByModel: v.string(),
    approvedBy: v.optional(v.id("users")),
    approvedAt: v.optional(v.number()),
  })
    .index("by_company_status", ["companyId", "status"])
    .index("by_company_version", ["companyId", "version"]),

  travelers: defineTable({
    companyId: v.id("companies"),
    travelerRef: v.string(), // TRV-0042 — the only identity sent to the model
    displayName: v.string(),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    preferences: v.optional(v.string()),
  })
    .index("by_company_ref", ["companyId", "travelerRef"]) // also serves "all travelers of a company"
    .index("by_phone", ["phone"]), // WhatsApp identification → yields companyId

  travel_requests: defineTable({
    companyId: v.id("companies"),
    travelerId: v.optional(v.id("travelers")),
    channel,
    sourceRef: v.optional(v.string()), // message id from Graph / WhatsApp; REQ-xx in synthetic data
    receivedAt: v.number(),
    scrubbedText: v.string(),
    piiRemoved: v.array(
      v.union(v.literal("card"), v.literal("passport"), v.literal("national_id")),
    ),
    pnr: v.optional(v.string()), // existing booking the message refers to (change / cancel)
    intent: v.optional(
      v.union(
        v.literal("new_request"),
        v.literal("change"),
        v.literal("cancel"),
        v.literal("other"),
      ),
    ),
    extracted: v.optional(tripRequest),
    missingFields: v.array(v.string()),
    clarificationDraft: v.optional(v.string()), // question for the client; an agent sends it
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
    assignedAgentId: v.optional(v.id("users")),
    errorReason: v.optional(v.string()),
  })
    .index("by_company_status_received", ["companyId", "status", "receivedAt"])
    .index("by_company_source", ["companyId", "sourceRef"]), // WhatsApp retries: one request per message id

  proposals: defineTable({
    companyId: v.id("companies"),
    requestId: v.id("travel_requests"),
    policyId: v.id("policies"),
    policyVersion: v.number(),
    options: v.array(
      v.object({
        outboundFlightId: v.id("flights_hotels"),
        returnFlightId: v.optional(v.id("flights_hotels")),
        hotelId: v.optional(v.id("flights_hotels")),
        total: money, // computed in code from DB prices
        compliance, // computed by rule engine, never by the model
        violations: v.array(violation),
        rationale: v.string(), // written by the model
      }),
    ),
    emailDraft: v.string(),
    status: v.union(
      v.literal("draft"),
      v.literal("pending_review"),
      v.literal("approved"),
      v.literal("sent"),
      v.literal("rejected"),
      v.literal("needs_manual"),
    ),
    model: v.string(),
    agentEdited: v.boolean(),
    reviewedBy: v.optional(v.id("users")),
    reviewedAt: v.optional(v.number()),
    // "Send on WhatsApp" (ADR-23). status "simulated" = nothing left the system (WHATSAPP_MODE=simulator)
    whatsappDelivery: v.optional(whatsappDelivery),
  })
    .index("by_company_request", ["companyId", "requestId"])
    .index("by_company_status", ["companyId", "status"]),

  flights_hotels: defineTable({
    kind: v.union(v.literal("flight"), v.literal("hotel")),
    companyId: v.optional(v.id("companies")), // set = negotiated rate for this company only
    externalRef: v.string(),
    // flight
    airline: v.optional(v.string()),
    flightNumber: v.optional(v.string()),
    origin: v.optional(v.string()),
    destination: v.optional(v.string()),
    departAt: v.optional(v.string()), // ISO with UTC offset
    arriveAt: v.optional(v.string()),
    durationHours: v.optional(v.number()),
    stops: v.optional(v.number()), // 0 = direct
    connectionAirport: v.optional(v.string()),
    layoverHours: v.optional(v.number()),
    cabin: v.optional(cabin),
    fareName: v.optional(v.string()),
    // hotel
    city: v.optional(v.string()),
    hotelName: v.optional(v.string()),
    chain: v.optional(v.string()),
    stars: v.optional(v.number()),
    area: v.optional(v.string()),
    validFrom: v.optional(v.string()), // rate validity, yyyy-mm-dd
    validTo: v.optional(v.string()),
    // shared
    price: money, // per flight / per night
    refundable: v.boolean(),
    changeFee: v.optional(money),
    cancellationPolicy: v.string(),
  })
    .index("by_kind_route", ["kind", "origin", "destination"])
    .index("by_kind_city", ["kind", "city"])
    .index("by_company", ["companyId"]),

  bookings: defineTable({
    companyId: v.id("companies"),
    travelerId: v.id("travelers"),
    pnr: v.string(),
    segments: v.array(v.object({ description: v.string(), date: v.string() })),
    fareRulesText: v.string(),
    status: v.union(v.literal("active"), v.literal("changed"), v.literal("cancelled")),
  })
    .index("by_company_pnr", ["companyId", "pnr"])
    .index("by_company_traveler", ["companyId", "travelerId"]),

  // Night assistant (component 2, architecture.md §2.2). One conversation per traveler at a time.
  night_conversations: defineTable({
    companyId: v.id("companies"),
    travelerId: v.id("travelers"),
    language,
    state: v.union(
      v.literal("awaiting_verification"),
      v.literal("verified"), // booking details may be shown; no ticket yet
      v.literal("ticket_open"), // the on-call agent has it
      v.literal("completed"), // ticket resolved, handed to component 1, or idle too long
    ),
    askedForCode: v.boolean(),
    failedAttempts: v.number(),
    bookingId: v.optional(v.id("bookings")), // set only after verification
    ticketId: v.optional(v.id("change_tickets")),
    aiBusy: v.boolean(), // a Claude job of this conversation is queued or running
    pendingTurn: v.boolean(), // a message came in while aiBusy: run another turn after it
    startedAt: v.number(),
    lastMessageAt: v.number(),
  }).index("by_company_traveler_last", ["companyId", "travelerId", "lastMessageAt"]),

  night_messages: defineTable({
    companyId: v.id("companies"),
    conversationId: v.id("night_conversations"),
    direction: v.union(v.literal("in"), v.literal("out")),
    text: v.string(), // in: scrubbed + TRV refs (spec.md §6.4); out: the reply, names as TRV refs
    // out only: who wrote the reply. The on-call agent's replies carry sentBy (convex/changeTickets.ts)
    author: v.optional(v.union(v.literal("bot"), v.literal("agent"))),
    sentBy: v.optional(v.id("users")),
    piiRemoved: v.optional(v.array(v.union(v.literal("card"), v.literal("passport"), v.literal("national_id")))),
    sourceRef: v.optional(v.string()), // Meta wamid of an incoming message: one row per message
    at: v.number(),
    delivery: v.optional(whatsappDelivery), // out only
  })
    .index("by_company_conversation_at", ["companyId", "conversationId", "at"])
    .index("by_company_source", ["companyId", "sourceRef"]),

  change_tickets: defineTable({
    companyId: v.id("companies"),
    bookingId: v.optional(v.id("bookings")), // none when escalated before verification
    travelerId: v.id("travelers"),
    conversationId: v.optional(v.id("night_conversations")),
    requestedAction,
    escalationReason: v.optional(escalationReason), // set = straight to on-call, no model call
    language: v.optional(language),
    requestText: v.optional(v.string()), // the traveler's messages, scrubbed (spec.md §6.4)
    summary: v.string(),
    urgency: v.union(v.literal("normal"), v.literal("urgent")),
    verifiedQuotes: v.array(v.string()), // substrings of fareRulesText only
    estimatedFee: v.optional(money),
    status: v.union(v.literal("open"), v.literal("in_progress"), v.literal("resolved")),
    assignedTo: v.optional(v.id("users")),
    createdAt: v.number(),
    resolvedAt: v.optional(v.number()),
  }).index("by_company_status_created", ["companyId", "status", "createdAt"]),

  trip_lines: defineTable({
    companyId: v.id("companies"),
    period: v.string(), // "2026-11"
    pnr: v.string(),
    ticketNumber: v.optional(v.string()),
    travelerRef: v.string(),
    serviceDate: v.string(),
    amount: money,
    description: v.string(),
  }).index("by_company_period", ["companyId", "period"]),

  invoices: defineTable({
    companyId: v.id("companies"),
    period: v.string(),
    invoiceNumber: v.string(),
    pnr: v.optional(v.string()),
    ticketNumber: v.optional(v.string()),
    travelerRef: v.optional(v.string()),
    serviceDate: v.string(),
    amount: money,
    description: v.string(),
  }).index("by_company_period", ["companyId", "period"]),

  // A client expense report uploaded for a month (ADR-31). The file is deleted once normalized:
  // only its lines, its counts and the row numbers that were not captured are kept.
  expense_reports: defineTable({
    companyId: v.id("companies"),
    period: v.string(),
    fileName: v.string(),
    storageId: v.optional(v.id("_storage")), // unset once the file is deleted
    status: v.union(
      v.literal("uploaded"), // waiting for the next run of the month
      v.literal("normalizing"),
      v.literal("normalized"),
      v.literal("failed"),
    ),
    uploadedBy: v.optional(v.id("users")), // unset = an eval upload
    uploadedAt: v.number(),
    runId: v.optional(v.id("recon_runs")), // the run that normalized it
    rowCount: v.optional(v.number()), // rows with content in the file
    lineCount: v.optional(v.number()), // expense lines kept
    rejectedRows: v.optional(v.array(v.object({ row: v.number(), reason: v.string() }))), // "not captured"
    error: v.optional(v.string()), // failed: an error code, never file content
  })
    .index("by_company_period", ["companyId", "period"])
    .index("by_storage", ["storageId"]), // one report per uploaded file

  expense_lines: defineTable({
    companyId: v.id("companies"),
    period: v.string(),
    reportId: v.optional(v.id("expense_reports")), // unset = loaded by the seed (simulator)
    sourceFileName: v.string(),
    lineNo: v.number(),
    travelerRef: v.optional(v.string()),
    pnr: v.optional(v.string()),
    serviceDate: v.string(),
    amount: money,
    description: v.string(),
  }).index("by_company_period", ["companyId", "period"]),

  recon_runs: defineTable({
    companyId: v.id("companies"),
    period: v.string(),
    status: v.union(
      v.literal("queued"),
      v.literal("normalizing"),
      v.literal("matching"),
      v.literal("explaining"),
      v.literal("pending_review"),
      v.literal("approved"),
      v.literal("sent"),
      v.literal("superseded"), // a person started the month again before approving this run (#54)
    ),
    stats: v.optional(
      v.object({
        totalLines: v.number(),
        exactMatched: v.number(),
        fuzzyMatched: v.number(),
        discrepancies: v.number(),
        withinTolerance: v.optional(v.number()), // small differences under the threshold, not discrepancies
      }),
    ),
    // Fuzzy matches (lib/match.ts): not discrepancies, the accountant confirms them (#50)
    suggestedMatches: v.optional(
      v.array(
        v.object({
          invoiceId: v.id("invoices"),
          expenseLineId: v.id("expense_lines"),
          dayDiff: v.number(),
          amountDiff: money, // invoice minus the client line
        }),
      ),
    ),
    // Client lines with no invoice and no trip: shown to the accountant, never dropped
    unmatchedExpenseLineIds: v.optional(v.array(v.id("expense_lines"))),
    batchId: v.optional(v.string()), // the Claude Batch of the explanations
    batchSubmittedAt: v.optional(v.number()),
    startedBy: v.optional(v.id("users")), // unset = the monthly cron
    startedAt: v.optional(v.number()),
    finishedAt: v.optional(v.number()), // reached pending_review
    approvedBy: v.optional(v.id("users")),
    approvedAt: v.optional(v.number()),
    sentBy: v.optional(v.id("users")), // the accountant marked the exported report as sent to the client
    sentAt: v.optional(v.number()),
    supersededBy: v.optional(v.id("recon_runs")), // the run that replaced this one
    supersededAt: v.optional(v.number()),
  }).index("by_company_period", ["companyId", "period"]),

  discrepancies: defineTable({
    companyId: v.id("companies"),
    runId: v.id("recon_runs"),
    type: v.union(
      v.literal("charge_without_trip"),
      v.literal("trip_without_charge"),
      v.literal("amount_diff"),
      v.literal("duplicate_charge"),
      v.literal("missing_in_client_report"),
    ),
    tripLineId: v.optional(v.id("trip_lines")),
    invoiceIds: v.array(v.id("invoices")), // all invoices of the ticket: 2+ for duplicate_charge
    expenseLineId: v.optional(v.id("expense_lines")),
    against: v.optional(v.union(v.literal("trip"), v.literal("expense"))), // amount_diff: the side compared
    amountDiff: v.optional(money), // amount_diff: invoice minus the other side, computed in code
    currencyMismatch: v.optional(v.boolean()), // amount_diff between two currencies: not compared
    explanation: v.string(), // "" until explained
    // ai = Claude's text passed the code checks; fixed = the code's own text (lib/recon.ts)
    explanationSource: v.optional(v.union(v.literal("ai"), v.literal("fixed"))),
    decision: v.union(
      v.literal("pending"),
      v.literal("confirmed"),
      v.literal("to_fix"),
      v.literal("not_relevant"),
    ),
    decidedBy: v.optional(v.id("users")),
  }).index("by_company_run", ["companyId", "runId"]),

  ai_calls: defineTable({
    companyId: v.optional(v.id("companies")),
    component: v.union(
      v.literal("classifier"),
      v.literal("proposals"),
      v.literal("policy_digitization"),
      v.literal("night_assistant"),
      v.literal("reconciliation"),
    ),
    model: v.string(),
    inputTokens: v.number(),
    outputTokens: v.number(),
    cacheReadTokens: v.number(),
    cacheWriteTokens: v.number(),
    costUsd: v.number(),
    latencyMs: v.number(),
    stopReason: v.string(),
    validation: v.union(
      v.literal("passed"),
      v.literal("retried"),
      v.literal("failed"),
      v.literal("n/a"),
    ),
    promptVersion: v.string(),
    at: v.number(),
    // NOTE: no prompt or response content is stored here
  })
    .index("by_component_at", ["component", "at"])
    .index("by_company_at", ["companyId", "at"]),

  usage_counters: defineTable({
    month: v.string(), // "2027-01"
    component: v.string(),
    costUsd: v.number(),
    calls: v.number(),
  }).index("by_month_component", ["month", "component"]),

  audit_logs: defineTable({
    companyId: v.optional(v.id("companies")),
    actorType: v.union(v.literal("user"), v.literal("system"), v.literal("ai")),
    actorId: v.optional(v.string()),
    action: v.string(), // e.g. "proposal.approve", "policy.approve", "seed.reset"
    entityTable: v.string(),
    entityId: v.string(),
    details: v.optional(v.string()), // short JSON summary, no PII
    at: v.number(),
  })
    .index("by_company_at", ["companyId", "at"])
    .index("by_entity", ["entityTable", "entityId"]),
});
