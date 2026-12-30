"use node";
// Claude client wrapper (architecture.md §4.3). Every call to Claude goes through callStructured(),
// or, for the monthly reconciliation, through submitBatch() + collectBatch() (Batches API, ADR-12).
//
// - Prompt order is fixed (architecture.md §4.2, §3.3 layer 5): the shared system block first,
//   then ONE company's policy block, both cached; the variable user content last, not cached.
// - Model IDs come from environment variables, never from code (architecture.md §4.1).
//   effort and max_tokens per call kind follow architecture.md §4.1 and §6.4.
// - Output is Structured Outputs, checked again with the same Zod schema.
// - Every call is logged in ai_calls with its cost, failed calls too. Metadata only.
// - The SDK already retries network errors and 429s: no retry loop here. Retrying a bad
//   output (with error feedback) is the caller's decision (architecture.md §4.4).
// - No refusal fallback model (ADR-17): a refusal is a failed attempt and goes to a human.
import Anthropic from "@anthropic-ai/sdk";
import type { Message, MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/messages";
import type {
  BatchCreateParams,
  MessageBatch,
  MessageBatchIndividualResponse,
} from "@anthropic-ai/sdk/resources/messages/batches";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type * as z from "zod";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { env, type ActionCtx } from "../_generated/server";
import { costUsd, hasPrice, type TokenUsage } from "./pricing";

export const CALL_KINDS = {
  classify: { modelEnv: "MODEL_CLASSIFIER", component: "classifier", effort: "low", maxTokens: 256 },
  extract: { modelEnv: "MODEL_PROPOSALS_EXTRACT", component: "proposals", effort: "low", maxTokens: 4000 },
  clarify: { modelEnv: "MODEL_PROPOSALS_EXTRACT", component: "proposals", effort: "low", maxTokens: 2000 },
  select: { modelEnv: "MODEL_PROPOSALS_SELECT", component: "proposals", effort: "medium", maxTokens: 8000 },
  // Component 2 (night assistant): routing on Haiku, terms + on-call summary in ONE Opus call (ADR-25)
  night_route: { modelEnv: "MODEL_CLASSIFIER", component: "night_assistant", effort: "low", maxTokens: 256 },
  night_explain: { modelEnv: "MODEL_NIGHT_ASSISTANT", component: "night_assistant", effort: "medium", maxTokens: 4000 },
  // Component 3, through the Batches API (ADR-12): the client reports, one request per 100 rows
  // (ADR-31), then all discrepancies of one run in ONE request
  recon_normalize: { modelEnv: "MODEL_RECONCILIATION", component: "reconciliation", effort: "low", maxTokens: 16000 },
  recon_explain: { modelEnv: "MODEL_RECONCILIATION", component: "reconciliation", effort: "low", maxTokens: 16000 },
} as const;

export type CallKind = keyof typeof CALL_KINDS;

/**
 * The model for a call kind: the override if one is given, else its environment variable.
 * Fails before any spend when the model has no price.
 */
export function modelFor(kind: CallKind, override?: string): string {
  const name = CALL_KINDS[kind].modelEnv;
  const model = override ?? env[name];
  const source = override ? "the model override" : name;
  if (!model) throw new Error(`Environment variable ${name} is not set (npx convex env set ${name} ...)`);
  if (!hasPrice(model)) throw new Error(`Model "${model}" from ${source} has no price in convex/ai/pricing.ts`);
  return model;
}

/** The part of the Anthropic client the wrapper uses. Tests pass a fake with no key and no network. */
export type ClaudeClient = {
  messages: { create(body: MessageCreateParamsNonStreaming): PromiseLike<Message> };
  /**
   * Evals only (evals/run.ts --select-model): a model per call kind instead of the environment
   * variable. The call is logged and priced with the model actually used.
   */
  modelOverride?: Partial<Record<CallKind, string>>;
};

/** The part of the Anthropic client the Batches path uses. Tests pass a fake. */
export type BatchClient = {
  messages: {
    batches: {
      create(body: BatchCreateParams): PromiseLike<MessageBatch>;
      retrieve(id: string): PromiseLike<MessageBatch>;
      results(id: string): PromiseLike<AsyncIterable<MessageBatchIndividualResponse>>;
    };
  };
};

let defaultClient: Anthropic | undefined;
function anthropic(): Anthropic {
  defaultClient ??= new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  return defaultClient;
}

/** The real Anthropic client, with the key from the Convex environment. */
export function getDefaultClient(): ClaudeClient {
  return anthropic();
}

/** The real client's Batches API. */
export function getBatchClient(): BatchClient {
  return anthropic();
}

/** The model returned no usable output: refusal, cut off, or not matching the schema. */
export class AiOutputError extends Error {
  constructor(
    readonly stopReason: string,
    readonly detail: string,
  ) {
    super(`AI output unusable (${stopReason}): ${detail}`);
    this.name = "AiOutputError";
  }
}

export type CallOptions<S extends z.ZodType> = {
  kind: CallKind;
  companyId?: Id<"companies">;
  promptVersion: string;
  system: string;
  policyBlock?: string; // PolicyRules + citations of the request's company only
  userContent: string; // already scrubbed of PII (convex/lib/pii.ts)
  schema: S;
};

export type CallResult<T> = { data: T; model: string; usage: TokenUsage; costUsd: number };

const NO_USAGE: TokenUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

export async function callStructured<S extends z.ZodType>(
  ctx: Pick<ActionCtx, "runMutation">,
  opts: CallOptions<S>,
  client: ClaudeClient = getDefaultClient(),
): Promise<CallResult<z.infer<S>>> {
  const kind = CALL_KINDS[opts.kind];
  const model = modelFor(opts.kind, client.modelOverride?.[opts.kind]);
  const started = Date.now();

  const log = (usage: TokenUsage, stopReason: string, passed: boolean) =>
    ctx.runMutation(internal.aiCalls.record, {
      companyId: opts.companyId,
      component: kind.component,
      model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cacheReadTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
      costUsd: costUsd(model, usage),
      latencyMs: Date.now() - started,
      stopReason,
      validation: passed ? "passed" : "failed",
      promptVersion: opts.promptVersion,
      at: started,
    });

  let response: Message;
  try {
    response = await client.messages.create(requestParams(opts, model));
  } catch (error) {
    await log(NO_USAGE, "api_error", false);
    throw error;
  }

  const usage = tokenUsage(response);
  const stopReason = response.stop_reason ?? "unknown";
  const parsed = parseOutput(response, opts.schema);
  await log(usage, stopReason, parsed.ok);
  if (!parsed.ok) throw new AiOutputError(stopReason, parsed.detail);
  return { data: parsed.data, model, usage, costUsd: costUsd(model, usage) };
}

/** The request body of a call: the same for a direct call and for a Batch request. */
function requestParams<S extends z.ZodType>(opts: CallOptions<S>, model: string): MessageCreateParamsNonStreaming {
  const kind = CALL_KINDS[opts.kind];
  const system: Anthropic.TextBlockParam[] = [
    { type: "text", text: opts.system, cache_control: { type: "ephemeral" } },
  ];
  if (opts.policyBlock) {
    system.push({ type: "text", text: opts.policyBlock, cache_control: { type: "ephemeral" } });
  }
  return {
    model,
    max_tokens: kind.maxTokens,
    system,
    output_config: { effort: kind.effort, format: zodOutputFormat(opts.schema) },
    messages: [{ role: "user", content: opts.userContent }],
  };
}

// ---------- Message Batches API (ADR-12: half price, not urgent) ----------
// Submit one batch of requests of the same kind, poll until it ended, then collect. Each result
// is checked with the same Zod schema and logged in ai_calls at the batch price.

export type SubmittedBatch = { batchId: string; model: string; submittedAt: number };

/**
 * Sends requests of ONE call kind as one batch. `customId`: [a-zA-Z0-9_-], at most 64 characters,
 * unique in the batch. Fails before any spend when the model is unset.
 */
export async function submitBatch<S extends z.ZodType>(
  requests: (CallOptions<S> & { customId: string })[],
  client?: BatchClient,
): Promise<SubmittedBatch> {
  if (requests.length === 0) throw new Error("submitBatch: no requests");
  const kind = requests[0].kind;
  if (requests.some((r) => r.kind !== kind)) throw new Error("submitBatch: one call kind per batch");
  const model = modelFor(kind);
  const submittedAt = Date.now();
  const batch = await (client ?? getBatchClient()).messages.batches.create({
    requests: requests.map((r) => ({ custom_id: r.customId, params: requestParams(r, model) })),
  });
  return { batchId: batch.id, model, submittedAt };
}

export type BatchResult<T> = { ok: true; data: T; costUsd: number } | { ok: false; detail: string };

export type BatchOutcome<T> = { status: "processing" } | { status: "ended"; results: Map<string, BatchResult<T>> };

/**
 * The results of a submitted batch by custom id, or "processing". Logs one call per request in
 * ai_calls once it ended (latency = from submit to now). An errored, expired, canceled or missing
 * request is a failed call.
 */
export async function collectBatch<S extends z.ZodType>(
  ctx: Pick<ActionCtx, "runMutation">,
  opts: {
    kind: CallKind;
    companyId?: Id<"companies">;
    promptVersion: string;
    schema: S;
    customIds: string[];
  } & SubmittedBatch,
  client?: BatchClient,
): Promise<BatchOutcome<z.infer<S>>> {
  const api = client ?? getBatchClient();
  const batch = await api.messages.batches.retrieve(opts.batchId);
  if (batch.processing_status !== "ended") return { status: "processing" };

  const byId = new Map<string, MessageBatchIndividualResponse>();
  for await (const item of await api.messages.batches.results(opts.batchId)) byId.set(item.custom_id, item);

  const log = (usage: TokenUsage, stopReason: string, passed: boolean) =>
    ctx.runMutation(internal.aiCalls.record, {
      companyId: opts.companyId,
      component: CALL_KINDS[opts.kind].component,
      model: opts.model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cacheReadTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
      costUsd: costUsd(opts.model, usage, { batch: true }),
      latencyMs: Date.now() - opts.submittedAt,
      stopReason,
      validation: passed ? "passed" : "failed",
      promptVersion: opts.promptVersion,
      at: opts.submittedAt,
    });

  const results = new Map<string, BatchResult<z.infer<S>>>();
  for (const customId of opts.customIds) {
    const found = byId.get(customId);
    if (found?.result.type !== "succeeded") {
      const kind = found ? `batch_${found.result.type}` : "batch_missing";
      await log(NO_USAGE, kind, false);
      results.set(customId, { ok: false, detail: kind });
      continue;
    }
    const response = found.result.message;
    const usage = tokenUsage(response);
    const parsed = parseOutput(response, opts.schema);
    await log(usage, response.stop_reason ?? "unknown", parsed.ok);
    results.set(
      customId,
      parsed.ok
        ? { ok: true, data: parsed.data, costUsd: costUsd(opts.model, usage, { batch: true }) }
        : { ok: false, detail: parsed.detail },
    );
  }
  return { status: "ended", results };
}

/** The token counts of a response, in the shape the price table uses. */
export function tokenUsage(response: Message): TokenUsage {
  return {
    inputTokens: response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
    cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
  };
}

type Parsed<T> = { ok: true; data: T } | { ok: false; detail: string };

/** refusal / max_tokens / schema_enforcement_failed / bad JSON / schema mismatch → not usable. */
function parseOutput<S extends z.ZodType>(response: Message, schema: S): Parsed<z.infer<S>> {
  if (response.stop_reason !== "end_turn") {
    return { ok: false, detail: `stop_reason is ${response.stop_reason}` };
  }
  // Thinking blocks are skipped: only the text blocks carry the JSON answer.
  const text = response.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, detail: "output is not valid JSON" };
  }
  const result = schema.safeParse(json);
  if (!result.success) {
    const fields = result.error.issues.map((i) => i.path.join(".") || "(root)");
    return { ok: false, detail: `output does not match the schema at: ${fields.join(", ")}` };
  }
  return { ok: true, data: result.data };
}
