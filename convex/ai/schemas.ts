// Structured Outputs schemas (architecture.md §4.2, practice.md §4).
// Every model output the code reads is defined here, and checked again with the same schema.
// Changing a schema requires evals (practice.md §5.2).
//
// Optional values are nullable (not optional), so every field is always present in the output.
import * as z from "zod";
import { WEEKDAYS } from "../lib/dates";

export const IntentOutput = z.object({
  intent: z.enum(["new_request", "change", "cancel", "other"]),
});
export type IntentOutput = z.infer<typeof IntentOutput>;

/** A date as written in the message. The code resolves it (convex/lib/dates.ts). */
const DateExpr = z.object({
  kind: z.enum(["absolute", "relative_days", "weekday", "nights_after_depart", "unclear", "not_mentioned"]),
  day: z.number().int().nullable(),
  month: z.number().int().nullable(),
  year: z.number().int().nullable(),
  days: z.number().int().nullable(),
  weekday: z.enum(WEEKDAYS).nullable(),
  nights: z.number().int().nullable(),
});

export const ExtractionOutput = z.object({
  origin: z.string().nullable(),
  destination: z.string().nullable(),
  departDate: DateExpr,
  departTimePreference: z.string().nullable(),
  returnDate: DateExpr,
  travelerCount: z.number().int().nullable(),
  needsHotel: z.boolean(),
  hotelPreference: z.string().nullable(),
  referencesPastTrip: z.boolean(),
  notes: z.string().nullable(),
});
export type ExtractionOutput = z.infer<typeof ExtractionOutput>;

/** Selection: aliases only (F1, H2...), never prices (ADR-19). */
export const SelectionOutput = z.object({
  options: z.array(
    z.object({
      outbound: z.string(),
      return: z.string().nullable(),
      hotel: z.string().nullable(),
      rationale: z.string(),
    }),
  ),
  emailDraft: z.string(),
});
export type SelectionOutput = z.infer<typeof SelectionOutput>;

export const ClarificationOutput = z.object({
  question: z.string(),
});
export type ClarificationOutput = z.infer<typeof ClarificationOutput>;

// ---------- component 2: night assistant ----------

/** What the traveler wants. new_trip = a new booking: goes to component 1, not to the on-call agent. */
export const NightRouteOutput = z.object({
  action: z.enum(["change_date", "cancel", "alternative_flight", "hotel_night", "other", "new_trip"]),
  infoOnly: z.boolean(), // only a question about the terms; nothing to be done
});
export type NightRouteOutput = z.infer<typeof NightRouteOutput>;

/**
 * Terms explanation for the traveler + summary for the on-call agent (one call, ADR-25).
 * Quotes are checked word for word against the fare rules in code (lib/night.ts verifyQuotes).
 */
export const NightExplainOutput = z.object({
  termsFound: z.boolean(),
  answer: z.string(),
  quotes: z.array(z.string()),
  ticketSummary: z.string(),
  urgency: z.enum(["normal", "urgent"]),
  estimatedFee: z.object({ amount: z.number(), currency: z.string() }).nullable(),
});
export type NightExplainOutput = z.infer<typeof NightExplainOutput>;

// ---------- component 3: reconciliation ----------

/**
 * A Hebrew explanation per discrepancy of one run, by the key the request gave it.
 * Checked in code (lib/recon.ts checkExplanations): a missing key, or a number that is not in
 * that discrepancy's lines → the code's fixed text instead.
 */
export const ReconExplainOutput = z.object({
  items: z.array(z.object({ key: z.string(), explanation: z.string() })),
});
export type ReconExplainOutput = z.infer<typeof ReconExplainOutput>;

/**
 * Component 3: the rows of a client expense report as expense lines, one line per expense row.
 * `row` is the row number as given. Checked in code (lib/normalize.ts checkReport): the date,
 * amount, PNR and TRV code must all appear in that row, else the row is not captured.
 */
export const ReconNormalizeOutput = z.object({
  lines: z.array(
    z.object({
      row: z.number().int(),
      serviceDate: z.string(), // yyyy-mm-dd
      amount: z.number(),
      currency: z.string(), // ISO 4217
      pnr: z.string().nullable(),
      travelerRef: z.string().nullable(),
      description: z.string(),
    }),
  ),
});
export type ReconNormalizeOutput = z.infer<typeof ReconNormalizeOutput>;
