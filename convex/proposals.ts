"use node";
// Flow 1: travel proposal agent (spec.md §3.2, architecture.md §2.1). Steps 3-5 for now:
// classify → extract → clarification question. Proposal building (steps 6-9) comes in #19.
//
// - processRequest only works on a request in status `received`, and its outcome is one of
//   drafting / needs_clarification / needs_manual, set through requests.recordOutcome.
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
import { CLARIFY_V1 } from "./ai/prompts/clarify_v1";
import { CLASSIFY_V1 } from "./ai/prompts/classify_v1";
import { EXTRACT_V1 } from "./ai/prompts/extract_v1";
import { ClarificationOutput, ExtractionOutput, IntentOutput } from "./ai/schemas";
import { localDay, resolveTrip, type RequiredField, type ResolvedTrip } from "./lib/dates";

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
} as const;

const FIELD_NAMES: Record<RequiredField, string> = {
  destination: "destination city",
  departDate: "departure date",
  returnDate: "return date",
};

/** The client's text as data. Wrapper tags inside the text are removed, so it cannot close the wrapper. */
export function clientMessage(text: string): string {
  const inner = text.replace(/<\s*\/?\s*client_message\s*>/gi, "");
  return `<client_message>\n${inner}\n</client_message>`;
}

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

export const processRequest = internalAction({
  args: { requestId: v.id("travel_requests") },
  handler: async (ctx, { requestId }): Promise<ProcessOutcome> => processRequestWith(ctx, requestId),
});
