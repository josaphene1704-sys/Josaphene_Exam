"use node";
// Flow 2, the Claude side (spec.md §3.3, architecture.md §2.2). Jobs queued by nightAssistant.ts:
// - route_first: the first, unverified message. Routing only (Haiku): a new trip goes to
//   component 1, anything else → the bot asks for the booking code. No booking is sent.
// - turn: a verified conversation. Routing (Haiku), then ONE call (Opus 5.5, ADR-25) for the
//   explanation to the traveler and the summary for the on-call agent.
// Checked in code before anything is stored or sent (lib/night.ts):
// - a quote is kept only if it is in the fare rules text word for word
// - the explanation is used only if the terms were found, a quote survived, and every number in
//   it appears in the fare rules, the booking or the traveler's messages
// - the estimated fee is kept only if its amount is in a kept quote
// - an info-only question answered from the fare rules closes without a ticket (K7); anything
//   else opens a ticket. If Claude fails, a ticket is opened without a summary (R10).
// The client's (scrubbed) text is wrapped in <client_message>: data, not instructions.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { AiOutputError, callStructured, type ClaudeClient } from "./ai/claude";
import { clientMessage } from "./ai/clientMessage";
import { NIGHT_EXPLAIN_V1 } from "./ai/prompts/night_explain_v1";
import { NIGHT_ROUTE_V1 } from "./ai/prompts/night_route_v1";
import { NightExplainOutput, NightRouteOutput } from "./ai/schemas";
import { localDay, localMinutes } from "./lib/dates";
import { BOT_TEXTS, explanationReply, numbersNotIn, verifyQuotes } from "./lib/night";
import { FIXED_SUMMARIES, type NightJob, type TurnInput } from "./nightAssistant";

type Ctx = Pick<ActionCtx, "runQuery" | "runMutation">;

/** When the last message came in, in Israel time (the model judges urgency from it). */
function receivedLine(at: number): string {
  const { date, weekday } = localDay(at);
  const minutes = localMinutes(at);
  const hhmm = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  return `The last message was received on ${date} (${weekday}) at ${hhmm}, Israel time.`;
}

/**
 * null when Claude gave no usable answer, or failed after the SDK's own retries: the bot then
 * opens a ticket without a summary instead of leaving the traveler without a reply (spec R10).
 */
function noAnswer(error: unknown): null {
  if (!(error instanceof AiOutputError)) console.error("night assistant: Claude call failed", error);
  return null;
}

/** Routing. null when the model gave no usable answer. */
export async function routeMessages(
  ctx: Ctx,
  input: TurnInput,
  client?: ClaudeClient,
): Promise<NightRouteOutput | null> {
  try {
    const result = await callStructured(
      ctx,
      {
        kind: "night_route",
        companyId: input.companyId,
        promptVersion: NIGHT_ROUTE_V1.version,
        system: NIGHT_ROUTE_V1.system,
        userContent: clientMessage(input.messages.join("\n")),
        schema: NightRouteOutput,
      },
      client,
    );
    return result.data;
  } catch (error) {
    return noAnswer(error);
  }
}

type Booking = NonNullable<TurnInput["booking"]>;

function bookingBlock(booking: Booking): string {
  const segments = booking.segments.map((s) => `- ${s.date}: ${s.description}`).join("\n");
  return `<booking>\nStatus: ${booking.status}\nSegments:\n${segments}\n</booking>\n\n<fare_rules>\n${booking.fareRulesText}\n</fare_rules>`;
}

/** Terms explanation + on-call summary. null when the model gave no usable answer. */
export async function explainTerms(
  ctx: Ctx,
  input: TurnInput & { booking: Booking },
  action: NightRouteOutput["action"],
  client?: ClaudeClient,
): Promise<NightExplainOutput | null> {
  try {
    const result = await callStructured(
      ctx,
      {
        kind: "night_explain",
        companyId: input.companyId,
        promptVersion: NIGHT_EXPLAIN_V1.version,
        system: NIGHT_EXPLAIN_V1.system,
        userContent: [
          bookingBlock(input.booking),
          `Requested action: ${action}.`,
          `Answer in: ${input.language === "he" ? "Hebrew" : "English"}.`,
          receivedLine(input.lastMessageAt),
          clientMessage(input.messages.join("\n")),
        ].join("\n\n"),
        schema: NightExplainOutput,
      },
      client,
    );
    return result.data;
  } catch (error) {
    return noAnswer(error);
  }
}


export type CheckedTurn = {
  explanation: string | null;
  infoAnswered: boolean;
  verifiedQuotes: string[];
  estimatedFee?: { amount: number; currency: string };
};

/** The code checks on the model's explanation (pure, exported for tests). */
export function checkExplanation(
  explain: NightExplainOutput | null,
  booking: Booking,
  messages: string[],
  language: TurnInput["language"],
): CheckedTurn {
  if (!explain) return { explanation: null, infoAnswered: false, verifiedQuotes: [] };
  const kept = explain.termsFound ? verifyQuotes(explain.quotes, booking.fareRulesText).kept : [];
  const sources = [booking.fareRulesText, ...booking.segments.map((s) => `${s.date} ${s.description}`), ...messages];
  const answerOk =
    explain.termsFound &&
    kept.length > 0 &&
    explain.answer.trim().length > 0 &&
    numbersNotIn(explain.answer, sources).length === 0;
  const fee =
    explain.estimatedFee && kept.some((q) => q.includes(String(explain.estimatedFee!.amount)))
      ? explain.estimatedFee
      : undefined;
  return {
    explanation: answerOk ? explanationReply(explain.answer, kept, language) : null,
    infoAnswered: answerOk,
    verifiedQuotes: kept,
    ...(fee ? { estimatedFee: fee } : {}),
  };
}

/** One job. Returns the next job (inline mode only: evals). */
export async function runJobWith(
  ctx: Ctx,
  job: NightJob,
  options: { client?: ClaudeClient; inlineAi?: boolean } = {},
): Promise<NightJob | null> {
  const { client, inlineAi = false } = options;
  const conversationId: Id<"night_conversations"> = job.conversationId;
  const input = await ctx.runQuery(internal.nightAssistant.turnInput, { conversationId });

  if (job.job === "route_first") {
    const route = input ? await routeMessages(ctx, input, client) : null;
    return await ctx.runMutation(internal.nightAssistant.afterRouteFirst, {
      conversationId,
      newTrip: route?.action === "new_trip",
      inlineAi,
    });
  }

  // turn: needs a verified conversation with its booking
  if (!input || !input.booking || input.state !== "verified") {
    return await ctx.runMutation(internal.nightAssistant.recordTurn, {
      conversationId,
      inlineAi,
      newTrip: false,
      explanation: null,
      ticket: input?.state === "verified" ? aiFailedTicket() : null,
    });
  }
  const route = await routeMessages(ctx, input, client);
  if (route?.action === "new_trip") {
    return await ctx.runMutation(internal.nightAssistant.recordTurn, {
      conversationId,
      inlineAi,
      newTrip: true,
      explanation: null,
      ticket: null,
    });
  }
  const action = route?.action ?? "other";
  const explain = await explainTerms(ctx, { ...input, booking: input.booking }, action, client);
  const checked = checkExplanation(explain, input.booking, input.messages, input.language);

  const closesWithoutTicket = route?.infoOnly === true && checked.infoAnswered;
  // Terms not in the fare rules: say so, no guess. An answer that failed the checks: nothing of it is shown.
  const explanation =
    checked.explanation ?? (explain && !explain.termsFound ? BOT_TEXTS.terms_not_found[input.language] : null);
  return await ctx.runMutation(internal.nightAssistant.recordTurn, {
    conversationId,
    inlineAi,
    newTrip: false,
    explanation,
    ticket: closesWithoutTicket
      ? null
      : explain
        ? {
            requestedAction: action,
            summary: explain.ticketSummary.trim() || FIXED_SUMMARIES.ai_failed,
            urgency: explain.urgency,
            verifiedQuotes: checked.verifiedQuotes,
            ...(checked.estimatedFee ? { estimatedFee: checked.estimatedFee } : {}),
          }
        : { ...aiFailedTicket(), requestedAction: action },
  });
}

function aiFailedTicket() {
  return {
    requestedAction: "other" as const,
    summary: FIXED_SUMMARIES.ai_failed,
    urgency: "normal" as const,
    verifiedQuotes: [],
  };
}

export const runJob = internalAction({
  args: {
    conversationId: v.id("night_conversations"),
    job: v.union(v.literal("route_first"), v.literal("turn")),
  },
  handler: async (ctx, job) => {
    await runJobWith(ctx, job);
    return null;
  },
});
