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
