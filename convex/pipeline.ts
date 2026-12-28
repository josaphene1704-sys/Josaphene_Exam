"use node";
// Flow 1: travel proposal agent (spec.md §3.2, architecture.md §2.1).
// Steps 3-5 (processRequestWith): classify → extract → clarification question.
// Steps 6-9 (buildProposalWith): candidates → rule engine → selection by alias → validation → proposal.
//
// - processRequestWith only works on a request in status `received`, and its outcome is one of
//   drafting / needs_clarification / needs_manual, set through requests.recordOutcome.
// - buildProposalWith only works on a request in status `drafting`. Its outcome is a proposal in
//   pending_review (proposalStore.saveForReview) or needs_manual. The model never writes a price (ADR-19).
// - Change, cancel and other messages go to an agent: component 1 never touches an existing
//   booking (spec.md §4).
// - The client's (already scrubbed) text is wrapped in <client_message> and is data, not
//   instructions (architecture.md §4.2, REQ-06).
// - Dates are resolved in code from receivedAt (convex/lib/dates.ts), never by the model.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { AiOutputError, callStructured, type ClaudeClient } from "./ai/claude";
import { clientMessage } from "./ai/clientMessage";
import { CLARIFY_V1 } from "./ai/prompts/clarify_v1";
import { CLASSIFY_V1 } from "./ai/prompts/classify_v1";
import { EXTRACT_V1 } from "./ai/prompts/extract_v1";
import { SELECT_V1 } from "./ai/prompts/select_v1";
import { ClarificationOutput, ExtractionOutput, IntentOutput, SelectionOutput } from "./ai/schemas";
import { localDay, resolveTrip, type RequiredField, type ResolvedTrip } from "./lib/dates";
import { daysBetween } from "./lib/rules";
import {
  buildSelectionPrompt,
  isHebrew,
  noAvailabilityDraft,
  renderEmail,
  type TripForSelection,
} from "./lib/selection";
import { validateSelection, type ValidatedOption } from "./lib/validate";

export { clientMessage };

type Ctx = Pick<ActionCtx, "runQuery" | "runMutation">;

export type RequestInput = {
  companyId: Id<"companies">;
  scrubbedText: string;
  receivedAt: number;
};

type Intent = IntentOutput["intent"];

// Shown to the agent in the queue (Hebrew UI).
export const MANUAL_REASONS = {
  change: "בקשת שינוי בהזמנה קיימת: הטיפול ידני ב-Amadeus",
  cancel: "בקשת ביטול של הזמנה קיימת: הטיפול ידני ב-Amadeus",
  other: "לא בקשת נסיעה חדשה (שאלה או מידע): לטיפול הסוכן",
  classifyFailed: "לא ניתן היה לסווג את ההודעה: לטיפול הסוכן",
  extractFailed: "לא ניתן היה לחלץ את פרטי הבקשה: לטיפול הסוכן",
  clarifyFailed: "חסרים פרטים, ולא נוצרה טיוטת שאלה ללקוח: לטיפול הסוכן",
  noPolicy: "אין לחברה נוהל מאושר: אי אפשר לבנות הצעה עד שמנהלת מרכז השירות תאשר נוהל",
  selectFailed: "בחירת האפשרויות לא עברה את הבדיקות פעמיים: לבניית הצעה ידנית",
} as const;

const FIELD_NAMES: Record<RequiredField, string> = {
  destination: "destination city",
  departDate: "departure date",
  returnDate: "return date",
};

function receivedLine(receivedAt: number): string {
  const { date, weekday } = localDay(receivedAt);
  return `The message was received on ${date} (${weekday}), Israel time.`;
}

/** Step 3. null when the model gave no usable answer. */
export async function classifyIntent(ctx: Ctx, req: RequestInput, client?: ClaudeClient): Promise<Intent | null> {
  try {
    const result = await callStructured(
      ctx,
      {
        kind: "classify",
        companyId: req.companyId,
        promptVersion: CLASSIFY_V1.version,
        system: CLASSIFY_V1.system,
        userContent: clientMessage(req.scrubbedText),
        schema: IntentOutput,
      },
      client,
    );
    return result.data.intent;
  } catch (error) {
    if (error instanceof AiOutputError) return null;
    throw error;
  }
}

/** Step 4, with one retry on unusable output (architecture.md §2.1). null after two failures. */
export async function extractTrip(
  ctx: Ctx,
  req: RequestInput,
  client?: ClaudeClient,
): Promise<{ trip: ResolvedTrip; missingFields: RequiredField[] } | null> {
  const base = `${receivedLine(req.receivedAt)}\n\n${clientMessage(req.scrubbedText)}`;
  let feedback: string | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const result = await callStructured(
        ctx,
        {
          kind: "extract",
          companyId: req.companyId,
          promptVersion: EXTRACT_V1.version,
          system: EXTRACT_V1.system,
          userContent: feedback ? `${base}\n\nYour previous answer could not be used: ${feedback}. Answer again.` : base,
          schema: ExtractionOutput,
        },
        client,
      );
      return resolveTrip(result.data, req.receivedAt);
    } catch (error) {
      if (!(error instanceof AiOutputError)) throw error;
      feedback = error.detail;
    }
  }
  return null;
}

/** Step 5: a draft question about the missing fields. null when the model gave no usable answer. */
export async function draftClarification(
  ctx: Ctx,
  req: RequestInput,
  missingFields: RequiredField[],
  client?: ClaudeClient,
): Promise<string | null> {
  try {
    const result = await callStructured(
      ctx,
      {
        kind: "clarify",
        companyId: req.companyId,
        promptVersion: CLARIFY_V1.version,
        system: CLARIFY_V1.system,
        userContent: `Missing details: ${missingFields.map((f) => FIELD_NAMES[f]).join(", ")}.\n\n${clientMessage(req.scrubbedText)}`,
        schema: ClarificationOutput,
      },
      client,
    );
    return result.data.question.trim() || null;
  } catch (error) {
    if (error instanceof AiOutputError) return null;
    throw error;
  }
}

export type ProcessOutcome = "skipped" | "drafting" | "needs_clarification" | "needs_manual";

/** Steps 3-5 for one request. API errors are thrown and leave the request in `received`. */
export async function processRequestWith(
  ctx: Ctx,
  requestId: Id<"travel_requests">,
  client?: ClaudeClient,
): Promise<ProcessOutcome> {
  const req = await ctx.runQuery(internal.requests.getForProcessing, { requestId });
  if (!req || req.status !== "received") return "skipped";

  const record = (args: Omit<Parameters<typeof recordArgs>[0], "requestId">) =>
    ctx.runMutation(internal.requests.recordOutcome, recordArgs({ requestId, ...args }));

  const intent = await classifyIntent(ctx, req, client);
  if (intent === null) {
    await record({ status: "needs_manual", errorReason: MANUAL_REASONS.classifyFailed });
    return "needs_manual";
  }
  if (intent !== "new_request") {
    await record({ status: "needs_manual", intent, errorReason: MANUAL_REASONS[intent] });
    return "needs_manual";
  }

  const extraction = await extractTrip(ctx, req, client);
  if (extraction === null) {
    await record({ status: "needs_manual", intent, errorReason: MANUAL_REASONS.extractFailed });
    return "needs_manual";
  }
  const { trip, missingFields } = extraction;

  if (missingFields.length === 0) {
    await record({ status: "drafting", intent, extracted: trip, missingFields });
    return "drafting";
  }

  const question = await draftClarification(ctx, req, missingFields, client);
  if (question === null) {
    await record({ status: "needs_manual", intent, extracted: trip, missingFields, errorReason: MANUAL_REASONS.clarifyFailed });
    return "needs_manual";
  }
  await record({ status: "needs_clarification", intent, extracted: trip, missingFields, clarificationDraft: question });
  return "needs_clarification";
}

// Typed identity: keeps the arguments of requests.recordOutcome checked at compile time.
function recordArgs(args: {
  requestId: Id<"travel_requests">;
  status: "drafting" | "needs_clarification" | "needs_manual";
  intent?: Intent;
  extracted?: ResolvedTrip;
  missingFields?: RequiredField[];
  clarificationDraft?: string;
  errorReason?: string;
}) {
  return args;
}

export type BuildOutcome = "skipped" | "pending_review" | "needs_manual";

const NO_MODEL = "none (no availability)";

/** Steps 6-9 for one request in `drafting`. API errors are thrown and leave the request in `drafting`. */
export async function buildProposalWith(
  ctx: Ctx,
  requestId: Id<"travel_requests">,
  client?: ClaudeClient,
): Promise<BuildOutcome> {
  const req = await ctx.runQuery(internal.requests.getForProcessing, { requestId });
  const x = req?.extracted;
  if (!req || req.status !== "drafting" || !x?.destination || !x.departDate) return "skipped";

  const trip: TripForSelection = { ...x, destination: x.destination, departDate: x.departDate };
  const receivedDate = localDay(req.receivedAt).date;
  const lang = isHebrew(req.scrubbedText) ? "he" : "en";
  const nights = trip.returnDate ? daysBetween(trip.departDate, trip.returnDate) : 0;

  const search = await ctx.runQuery(internal.candidates.searchForRequest, {
    companyId: req.companyId,
    origin: trip.origin,
    destination: trip.destination,
    departDate: trip.departDate,
    returnDate: trip.returnDate,
    needsHotel: trip.needsHotel,
    travelers: trip.travelerCount,
    requestDate: receivedDate,
  });

  if (search.status === "no_policy") {
    await ctx.runMutation(internal.requests.recordOutcome, {
      requestId,
      status: "needs_manual",
      errorReason: MANUAL_REASONS.noPolicy,
    });
    return "needs_manual";
  }

  const save = (options: ValidatedOption[], emailDraft: string, model: string) =>
    ctx.runMutation(internal.proposalStore.saveForReview, {
      requestId,
      policyId: search.policyId,
      policyVersion: search.policyVersion,
      options: options.map(({ candidate: c, rationale }) => ({
        outboundFlightId: c.outbound._id,
        ...(c.inbound ? { returnFlightId: c.inbound._id } : {}),
        ...(c.hotel ? { hotelId: c.hotel._id } : {}),
        total: c.evaluation.total, // code, from DB prices
        compliance: c.evaluation.compliance, // rule engine
        violations: c.evaluation.violations.map(({ ruleKey, message, sourceQuote }) => ({ ruleKey, message, sourceQuote })),
        rationale,
      })),
      emailDraft,
      model,
    });

  if (search.status === "no_availability") {
    await save([], noAvailabilityDraft(trip, lang), NO_MODEL);
    return "pending_review";
  }

  const prompt = buildSelectionPrompt({
    companyId: req.companyId,
    policy: {
      companyId: search.policyCompanyId,
      version: search.policyVersion,
      rules: search.rules,
      citations: search.citations,
    },
    trip,
    receivedDate,
    scrubbedText: req.scrubbedText,
    candidates: search.candidates,
  });

  let errors: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const feedback = errors.length
      ? `\n\nYour previous answer could not be used:\n${errors.map((e) => `- ${e}`).join("\n")}\nAnswer again.`
      : "";
    try {
      const result = await callStructured(
        ctx,
        {
          kind: "select",
          companyId: req.companyId,
          promptVersion: SELECT_V1.version,
          system: SELECT_V1.system,
          policyBlock: prompt.policyBlock,
          userContent: prompt.userContent + feedback,
          schema: SelectionOutput,
        },
        client,
      );
      const checked = validateSelection(result.data, prompt.context, trip);
      if (checked.ok) {
        const email = renderEmail(checked.emailDraft, checked.options.map((o) => o.candidate), nights, lang);
        await save(checked.options, email, result.model);
        return "pending_review";
      }
      errors = checked.errors;
    } catch (error) {
      if (!(error instanceof AiOutputError)) throw error;
      errors = [error.message];
    }
  }

  await ctx.runMutation(internal.requests.recordOutcome, {
    requestId,
    status: "needs_manual",
    errorReason: `${MANUAL_REASONS.selectFailed}. ${errors.join(" ")}`,
  });
  return "needs_manual";
}

export type PipelineOutcome = Exclude<ProcessOutcome, "drafting"> | BuildOutcome;

/** The whole flow for one request: steps 3-5, then 6-9 when the request is complete. */
export async function runPipelineWith(
  ctx: Ctx,
  requestId: Id<"travel_requests">,
  client?: ClaudeClient,
): Promise<PipelineOutcome> {
  const first = await processRequestWith(ctx, requestId, client);
  if (first !== "drafting" && first !== "skipped") return first;
  // "skipped" also covers a request already in drafting (e.g. a retry after an API error)
  return buildProposalWith(ctx, requestId, client);
}

export const processRequest = internalAction({
  args: { requestId: v.id("travel_requests") },
  handler: async (ctx, { requestId }): Promise<PipelineOutcome> => runPipelineWith(ctx, requestId),
});
