"use node";
// Component-2 evals (architecture.md §4.5, spec.md §9.3): plays ONE scenario of
// data/expected/night.json through the real path (whatsapp.receive → night assistant → Claude),
// and returns what came out, with the cost and latency of that scenario only.
// evals/night.ts calls it once per scenario through `npx convex run`.
//
// - Every call to Claude here is real and billed. Nothing runs it automatically (not in CI).
// - Synthetic companies only (convex/nightEvalData.ts). The bot never changes a booking.
// - The Claude jobs run inline here (not in the queue), with a metered client.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, type ActionCtx } from "./_generated/server";
import { getDefaultClient, type ClaudeClient } from "./ai/claude";
import { NIGHT_ROUTE_V1 } from "./ai/prompts/night_route_v1";
import { meteredClient } from "./evals";
import type { NightEvalResult } from "./nightEvalData";
import type { NightJob } from "./nightAssistant";
import { runJobWith } from "./nightAgent";

type Ctx = Pick<ActionCtx, "runQuery" | "runMutation">;

export type NightScenarioInput = { id: string; companyCode: string; from: string; at: string; messages: string[] };

export type NightEvalRun = NightEvalResult & {
  id: string;
  routedAction: string | null; // the model's routing of the last turn
  latencyMs: number; // the slowest message: from receive until the bot's reply is stored (K5)
  calls: number;
  costUsd: number;
  models: string[];
};

/** Records the routing answers, to score the action also when no ticket was opened. */
function routeRecorder(base: ClaudeClient) {
  const routes: string[] = [];
  const client: ClaudeClient = {
    ...base,
    messages: {
      create: async (body) => {
        const response = await base.messages.create(body);
        const system = Array.isArray(body.system) ? body.system[0]?.text : "";
        if (system === NIGHT_ROUTE_V1.system) {
          const text = response.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
          try {
            const parsed = JSON.parse(text) as { action?: unknown };
            if (typeof parsed.action === "string") routes.push(parsed.action);
          } catch {
            // an unusable answer is scored as no routing
          }
        }
        return response;
      },
    },
  };
  return { client, routes };
}

export async function runScenarioWith(ctx: Ctx, s: NightScenarioInput, base: ClaudeClient): Promise<NightEvalRun> {
  await ctx.runMutation(internal.nightEvalData.reset, { companyCode: s.companyCode, phone: s.from });
  const { client: metered, meter } = meteredClient(base);
  const { client, routes } = routeRecorder(metered);
  const start = Date.parse(s.at);
  const runId = Date.now().toString(36);
  let latencyMs = 0;
  for (const [i, text] of s.messages.entries()) {
    const started = Date.now();
    const { jobs } = await ctx.runMutation(internal.whatsapp.receive, {
      messages: [{ messageId: `eval.${s.id}.${runId}.${i}`, from: s.from, receivedAt: start + i * 60_000, type: "text", text }],
      inlineAi: true,
    });
    let queue: NightJob[] = jobs;
    while (queue.length > 0) {
      const next = await runJobWith(ctx, queue[0], { client, inlineAi: true });
      queue = [...queue.slice(1), ...(next ? [next] : [])];
    }
    latencyMs = Math.max(latencyMs, Date.now() - started);
  }
  const result = await ctx.runQuery(internal.nightEvalData.result, { companyCode: s.companyCode, phone: s.from });
  return {
    id: s.id,
    routedAction: routes.at(-1) ?? null,
    latencyMs,
    calls: meter.calls,
    costUsd: meter.costUsd,
    models: [...meter.models],
    ...result,
  };
}

export const runScenario = internalAction({
  args: { id: v.string(), companyCode: v.string(), from: v.string(), at: v.string(), messages: v.array(v.string()) },
  handler: async (ctx, args): Promise<NightEvalRun> => runScenarioWith(ctx, args, getDefaultClient()),
});
