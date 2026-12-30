// Seed script: clears the business tables and loads the synthetic data from data/.
// Run: npx convex run seed:default
//
// - Synthetic-data deployments only: dev, preview, and the demo production (ADR-34).
//   It refuses to run if the DB holds any company that is not one of the synthetic
//   ones (see assertOnlySyntheticCompanies).
// - Every insert is validated against convex/schema.ts by Convex itself, so a bad
//   value in a JSON file fails the whole run and nothing is written.
// - The data files are the source of truth (practice.md, Never List #4): change the
//   data there, never by hand in the dashboard.
import type { Infer } from "convex/values";
import { internalMutation, type MutationCtx } from "./_generated/server";
import type { Id, TableNames } from "./_generated/dataModel";
import { channel, money, policyRules } from "./schema";
import { prepareRequestText } from "./lib/intake";

import companiesJson from "../data/companies.json";
import novaPolicy from "../data/policies/nova.json";
import galilPolicy from "../data/policies/galil.json";
import oranPolicy from "../data/policies/oran.json";
import bluePolicy from "../data/policies/blue.json";
import helixPolicy from "../data/policies/helix.json";
import companyContactsJson from "../data/company_contacts.json";
import travelersJson from "../data/travelers.json";
import requestsJson from "../data/requests.json";
import inventoryJson from "../data/inventory.json";
import tripLinesJson from "../data/reconciliation/trip_lines.json";
import invoicesJson from "../data/reconciliation/invoices.json";
import expenseLinesJson from "../data/reconciliation/expense_lines.json";
import bookingsJson from "../data/bookings.json";

// ---------- shapes of the JSON files ----------
type Money = Infer<typeof money>;

type SeedCompany = { code: string; name: string; sector: string };

type SeedContact = { companyCode: string; kind: "email_domain" | "phone"; value: string };

type SeedTraveler = {
  companyCode: string;
  travelerRef: string; // TRV-xxxx, also used by the reconciliation lines
  displayName: string;
  email?: string;
  phone?: string; // E.164, used to identify WhatsApp senders
  preferences?: string;
};

type SeedPolicy = {
  companyCode: string;
  version: number;
  sourceFileName: string;
  sourceText: string;
  rules: Infer<typeof policyRules>;
  citations: { ruleKey: string; quote: string }[];
};

type SeedRequest = {
  id: string;
  companyCode: string;
  channel: Infer<typeof channel>;
  from: string; // sender email (email) or phone (whatsapp): resolves the traveler
  receivedAt: string; // ISO with offset
  pnr?: string;
  tags: string[]; // for humans and evals only, not stored
  text: string;
};

type SeedInventoryItem = {
  kind: "flight" | "hotel";
  companyCode?: string; // negotiated rate
  externalRef: string;
  airline?: string;
  flightNumber?: string;
  origin?: string;
  destination?: string;
  departAt?: string;
  arriveAt?: string;
  durationHours?: number;
  stops?: number;
  connectionAirport?: string;
  layoverHours?: number;
  cabin?: "economy" | "premium_economy" | "business";
  fareName?: string;
  city?: string;
  hotelName?: string;
  chain?: string;
  stars?: number;
  area?: string;
  validFrom?: string;
  validTo?: string;
  price: Money;
  refundable: boolean;
  changeFee?: Money;
  cancellationPolicy: string;
};

type SeedBooking = {
  companyCode: string;
  travelerRef: string;
  pnr: string;
  status: "active" | "changed" | "cancelled";
  segments: { description: string; date: string }[];
  fareRulesText: string; // the night assistant quotes only from this (architecture.md §2.2)
};

type SeedLine = {
  companyCode: string;
  period: string;
  pnr?: string;
  ticketNumber?: string;
  travelerRef?: string;
  serviceDate: string;
  amount: Money;
  description: string;
};
type SeedTripLine = SeedLine & { pnr: string; travelerRef: string };
type SeedInvoice = SeedLine & { invoiceNumber: string };
type SeedExpenseLine = SeedLine & { sourceFileName: string; lineNo: number };

// JSON imports widen string literals to `string`; the schema check on insert
// is the real validation, so these casts only restore the literal types.
const companies = companiesJson as SeedCompany[];
const companyContacts = companyContactsJson as SeedContact[];
const travelers = travelersJson as SeedTraveler[];
const policies = [novaPolicy, galilPolicy, oranPolicy, bluePolicy, helixPolicy] as unknown as SeedPolicy[];
const requests = requestsJson as unknown as SeedRequest[];
const inventory = inventoryJson as unknown as SeedInventoryItem[];
const tripLines = tripLinesJson as SeedTripLine[];
const invoices = invoicesJson as SeedInvoice[];
const expenseLines = expenseLinesJson as SeedExpenseLine[];
const bookings = bookingsJson as SeedBooking[];

// Required sizes (spec.md §3.5). A mismatch means the data files were edited wrongly.
const EXPECTED_COUNTS = {
  companies: 5,
  companyContacts: 10,
  travelers: 53,
  policies: 5,
  requests: 40,
  inventory: 120,
  invoices: 60,
  bookings: 15,
} as const;

// Tables the seed owns. Children first, so no row is left pointing at a deleted parent.
// users, staff, ai_calls, usage_counters and audit_logs are kept.
const RESET_TABLES = [
  "discrepancies",
  "expense_lines",
  "expense_reports",
  "recon_runs",
  "invoices",
  "trip_lines",
  "night_messages",
  "night_conversations",
  "change_tickets",
  "bookings",
  "proposals",
  "travel_requests",
  "travelers",
  "policies",
  "company_contacts",
  "flights_hotels",
  "companies",
] as const satisfies readonly TableNames[];

const MAX_ROWS_PER_TABLE = 4000; // far above the seed size; a guard, not a limit we expect to hit

async function clearTable<T extends TableNames>(ctx: MutationCtx, table: T): Promise<number> {
  const docs = await ctx.db.query(table).take(MAX_ROWS_PER_TABLE + 1);
  if (docs.length > MAX_ROWS_PER_TABLE) {
    throw new Error(`Table ${table} has more than ${MAX_ROWS_PER_TABLE} rows. This is not a seed deployment.`);
  }
  for (const doc of docs) {
    await ctx.db.delete(table, doc._id);
  }
  return docs.length;
}

async function assertOnlySyntheticCompanies(ctx: MutationCtx) {
  const syntheticCodes = new Set(companies.map((c) => c.code));
  const existing = await ctx.db.query("companies").take(MAX_ROWS_PER_TABLE);
  const foreign = existing.filter((c) => !syntheticCodes.has(c.code));
  if (foreign.length > 0) {
    throw new Error(
      `Refusing to reset: found ${foreign.length} non-synthetic companies (e.g. ${foreign[0].code}). ` +
        "The seed runs only on dev / preview deployments with synthetic data.",
    );
  }
}

function assertCounts() {
  const actual = {
    companies: companies.length,
    companyContacts: companyContacts.length,
    travelers: travelers.length,
    policies: policies.length,
    requests: requests.length,
    inventory: inventory.length,
    invoices: invoices.length,
    bookings: bookings.length,
  };
  for (const key of Object.keys(EXPECTED_COUNTS) as (keyof typeof EXPECTED_COUNTS)[]) {
    if (actual[key] !== EXPECTED_COUNTS[key]) {
      throw new Error(`data/: expected ${EXPECTED_COUNTS[key]} ${key}, found ${actual[key]}`);
    }
  }
}

function parseIsoToMs(iso: string, where: string): number {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new Error(`Invalid date "${iso}" in ${where}`);
  return ms;
}

function scrubAndPseudonymize(text: string, companyCode: string, senderRef: string) {
  const companyTravelers = travelers.filter((t) => t.companyCode === companyCode);
  return prepareRequestText(text, companyTravelers, senderRef);
}

export default internalMutation({
  args: {},
  handler: async (ctx) => {
    assertCounts();
    await assertOnlySyntheticCompanies(ctx);

    // ---------- 1. clear ----------
    const deleted: Record<string, number> = {};
    // Uploaded client reports not normalized yet: their files go with them
    for (const report of await ctx.db.query("expense_reports").withIndex("by_company_period").take(MAX_ROWS_PER_TABLE)) {
      if (report.storageId) await ctx.storage.delete(report.storageId);
    }
    for (const table of RESET_TABLES) {
      deleted[table] = await clearTable(ctx, table);
    }

    // ---------- 2. companies ----------
    const companyIds = new Map<string, Id<"companies">>();
    for (const c of companies) {
      const id = await ctx.db.insert("companies", {
        name: c.name,
        code: c.code,
        sector: c.sector,
        isActive: true,
      });
      companyIds.set(c.code, id);
    }
    const companyId = (code: string, where: string): Id<"companies"> => {
      const id = companyIds.get(code);
      if (!id) throw new Error(`Unknown companyCode "${code}" in ${where}`);
      return id;
    };

    // ---------- 3. policies (approved, version 1) + active policy on the company ----------
    const now = Date.now();
    for (const p of policies) {
      const cid = companyId(p.companyCode, `policy ${p.sourceFileName}`);
      for (const c of p.citations) {
        if (!p.sourceText.includes(c.quote)) {
          throw new Error(`Policy ${p.companyCode}: citation for ${c.ruleKey} is not in sourceText`);
        }
      }
      const policyId = await ctx.db.insert("policies", {
        companyId: cid,
        version: p.version,
        status: "approved",
        sourceFileName: p.sourceFileName,
        sourceText: p.sourceText,
        rules: p.rules,
        citations: p.citations,
        extractedByModel: "synthetic-seed",
        approvedAt: now,
      });
      await ctx.db.patch("companies", cid, { activePolicyId: policyId });
    }

    // ---------- 4. company contacts (email domains, office phones) ----------
    for (const { companyCode, ...contact } of companyContacts) {
      await ctx.db.insert("company_contacts", {
        ...contact,
        companyId: companyId(companyCode, `contact ${contact.value}`),
      });
    }

    // ---------- 5. travelers (no passport or card data, spec.md §6.2) ----------
    // Senders are looked up by email or phone; each must be unique across all companies.
    const travelerBySender = new Map<
      string,
      { travelerId: Id<"travelers">; travelerRef: string; companyCode: string }
    >();
    const travelerByRef = new Map<string, Id<"travelers">>(); // "NOVA/TRV-NO10"
    for (const { companyCode, ...traveler } of travelers) {
      const travelerId = await ctx.db.insert("travelers", {
        ...traveler,
        companyId: companyId(companyCode, `traveler ${traveler.travelerRef}`),
      });
      travelerByRef.set(`${companyCode}/${traveler.travelerRef}`, travelerId);
      for (const sender of [traveler.email, traveler.phone]) {
        if (sender === undefined) continue;
        if (travelerBySender.has(sender)) throw new Error(`Duplicate traveler email/phone ${sender}`);
        travelerBySender.set(sender, { travelerId, travelerRef: traveler.travelerRef, companyCode });
      }
    }

    // ---------- 5b. bookings (night assistant, component 2) ----------
    // One PNR per company: the same code may exist in another company (isolation, spec.md §6.5).
    const pnrsByCompany = new Map<string, Set<string>>();
    for (const { companyCode, travelerRef, ...booking } of bookings) {
      const travelerId = travelerByRef.get(`${companyCode}/${travelerRef}`);
      if (!travelerId) throw new Error(`Booking ${booking.pnr}: ${travelerRef} is not a traveler of ${companyCode}`);
      const pnrs = pnrsByCompany.get(companyCode) ?? new Set<string>();
      if (pnrs.has(booking.pnr)) throw new Error(`Booking ${booking.pnr}: duplicate PNR in ${companyCode}`);
      pnrs.add(booking.pnr);
      pnrsByCompany.set(companyCode, pnrs);
      await ctx.db.insert("bookings", { ...booking, companyId: companyId(companyCode, `booking ${booking.pnr}`), travelerId });
    }

    // ---------- 6. travel requests (status: received, not processed yet) ----------
    // Same path as a live request (spec.md §6.4): PII removed, then traveler names
    // replaced with TRV refs (this company's travelers only). The raw text is not stored.
    for (const r of requests) {
      const sender = travelerBySender.get(r.from);
      if (!sender || sender.companyCode !== r.companyCode) {
        throw new Error(`Request ${r.id}: sender ${r.from} is not a traveler of ${r.companyCode}`);
      }
      if (r.pnr && !pnrsByCompany.get(r.companyCode)?.has(r.pnr)) {
        throw new Error(`Request ${r.id}: PNR ${r.pnr} is not a booking of ${r.companyCode}`);
      }
      await ctx.db.insert("travel_requests", {
        companyId: companyId(r.companyCode, `request ${r.id}`),
        travelerId: sender.travelerId,
        channel: r.channel,
        sourceRef: r.id,
        receivedAt: parseIsoToMs(r.receivedAt, `request ${r.id}`),
        ...scrubAndPseudonymize(r.text, r.companyCode, sender.travelerRef),
        ...(r.pnr ? { pnr: r.pnr } : {}),
        missingFields: [],
        status: "received",
      });
    }

    // ---------- 7. flights & hotels catalog ----------
    for (const { companyCode, ...item } of inventory) {
      await ctx.db.insert("flights_hotels", {
        ...item,
        ...(companyCode ? { companyId: companyId(companyCode, `inventory ${item.externalRef}`) } : {}),
      });
    }

    // ---------- 8. reconciliation inputs (the matcher computes discrepancies) ----------
    for (const { companyCode, ...line } of tripLines) {
      await ctx.db.insert("trip_lines", { ...line, companyId: companyId(companyCode, `trip ${line.pnr}`) });
    }
    for (const { companyCode, ...line } of invoices) {
      await ctx.db.insert("invoices", { ...line, companyId: companyId(companyCode, `invoice ${line.invoiceNumber}`) });
    }
    for (const { companyCode, ...line } of expenseLines) {
      await ctx.db.insert("expense_lines", {
        ...line,
        companyId: companyId(companyCode, `expense ${line.sourceFileName}#${line.lineNo}`),
      });
    }

    const inserted = {
      companies: companies.length,
      company_contacts: companyContacts.length,
      travelers: travelers.length,
      bookings: bookings.length,
      policies: policies.length,
      travel_requests: requests.length,
      flights_hotels: inventory.length,
      trip_lines: tripLines.length,
      invoices: invoices.length,
      expense_lines: expenseLines.length,
    };

    await ctx.db.insert("audit_logs", {
      actorType: "system",
      action: "seed.reset",
      entityTable: "*",
      entityId: "*",
      details: JSON.stringify({ inserted }),
      at: now,
    });

    return { deleted, inserted };
  },
});
