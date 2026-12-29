// Claude wrapper (architecture.md §4.3). A fake client: no API key and no network,
// so this runs in CI. Logging goes through the real aiCalls.record mutation.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Message, MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/messages";
import * as z from "zod";
import type { ActionCtx } from "../_generated/server";
import { newTest, type TestConvex } from "../test.setup";
import { AiOutputError, callStructured, type ClaudeClient } from "./claude";

const MODEL_ENV = {
  MODEL_CLASSIFIER: "claude-haiku-5-5",
  MODEL_PROPOSALS_EXTRACT: "claude-sonnet-5-6",
  MODEL_PROPOSALS_SELECT: "claude-sonnet-5-6",
};

const IntentSchema = z.object({ intent: z.enum(["new_request", "change", "cancel", "other"]) });

const CLIENT_TEXT = "Flight to London on 11 January for TRV-0042";

let t: TestConvex;
let ctx: Pick<ActionCtx, "runMutation">;

beforeEach(() => {
  t = newTest();
  // Forward the wrapper's log call to the in-memory backend.
  const mutate = t.mutation as (ref: unknown, args: unknown) => Promise<unknown>;
  ctx = { runMutation: ((ref: unknown, args: unknown) => mutate(ref, args)) as ActionCtx["runMutation"] };
  for (const [name, value] of Object.entries(MODEL_ENV)) vi.stubEnv(name, value);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

type FakeReply = {
  stop_reason?: Message["stop_reason"];
  content?: Message["content"];
  text?: string;
  usage?: Partial<Message["usage"]>;
};

/** A fake client that records each request and answers with `reply`. */
function fakeClient(reply: FakeReply | Error) {
  const requests: MessageCreateParamsNonStreaming[] = [];
  const client: ClaudeClient = {
    messages: {
      create: async (body) => {
        requests.push(body);
        if (reply instanceof Error) throw reply;
        return {
          id: "msg_test",
          type: "message",
          role: "assistant",
          model: body.model,
          stop_reason: reply.stop_reason ?? "end_turn",
          stop_sequence: null,
          content: reply.content ?? [{ type: "text", text: reply.text ?? "", citations: null }],
          usage: {
            input_tokens: 1200,
            output_tokens: 40,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
            ...reply.usage,
          },
        } as unknown as Message;
      },
    },
  };
  return { client, requests };
}

const classify = (client: ClaudeClient, extra: { policyBlock?: string } = {}) =>
  callStructured(
    ctx,
    {
      kind: "classify",
      promptVersion: "classify.v1",
      system: "You classify travel messages.",
      userContent: `<client_message>${CLIENT_TEXT}</client_message>`,
      schema: IntentSchema,
      ...extra,
    },
    client,
  );

const aiCalls = () => t.run((c) => c.db.query("ai_calls").withIndex("by_component_at").collect());

describe("callStructured: request", () => {
  test("model from the environment, effort and max_tokens per call kind", async () => {
    const { client, requests } = fakeClient({ text: '{"intent":"new_request"}' });
    await classify(client);
    expect(requests[0].model).toBe("claude-haiku-5-5");
    expect(requests[0].max_tokens).toBe(256);
    expect(requests[0].output_config?.effort).toBe("low");
    expect(requests[0].output_config?.format?.type).toBe("json_schema");

    const { client: c2, requests: r2 } = fakeClient({ text: '{"intent":"change"}' });
    await callStructured(
      ctx,
      { kind: "select", promptVersion: "select.v1", system: "s", userContent: "u", schema: IntentSchema },
      c2,
    );
    expect(r2[0]).toMatchObject({ model: "claude-sonnet-5-6", max_tokens: 8000, output_config: { effort: "medium" } });
  });

  test("fixed block order: shared system, then the company's policy, both cached; user content last", async () => {
    const { client, requests } = fakeClient({ text: '{"intent":"new_request"}' });
    await classify(client, { policyBlock: "PolicyRules of one company" });
    expect(requests[0].system).toEqual([
      { type: "text", text: "You classify travel messages.", cache_control: { type: "ephemeral" } },
      { type: "text", text: "PolicyRules of one company", cache_control: { type: "ephemeral" } },
    ]);
    expect(requests[0].messages).toEqual([
      { role: "user", content: `<client_message>${CLIENT_TEXT}</client_message>` },
    ]);
  });

  test("modelOverride (evals --select-model): used, logged and priced for its call kind only", async () => {
    const { client, requests } = fakeClient({ text: '{"intent":"other"}' });
    client.modelOverride = { select: "claude-opus-5-5" };
    const select = await callStructured(
      ctx,
      { kind: "select", promptVersion: "select.v1", system: "s", userContent: "u", schema: IntentSchema },
      client,
    );
    await classify(client);
    expect(requests.map((r) => r.model)).toEqual(["claude-opus-5-5", "claude-haiku-5-5"]);
    expect(select.model).toBe("claude-opus-5-5");
    const logged = await aiCalls();
    expect(logged.map((c) => c.model).sort()).toEqual(["claude-haiku-5-5", "claude-opus-5-5"]);
    const opus = logged.find((c) => c.model === "claude-opus-5-5");
    expect(opus?.costUsd).toBeCloseTo((1200 * 4 + 40 * 20) / 1_000_000);
  });

  test("modelOverride without a price is refused before any request", async () => {
    const { client, requests } = fakeClient({ text: '{"intent":"other"}' });
    client.modelOverride = { classify: "claude-unknown-1" };
    await expect(classify(client)).rejects.toThrow(/claude-unknown-1.*model override.*no price/);
    expect(requests).toHaveLength(0);
    expect(await aiCalls()).toHaveLength(0);
  });

  test("no policy block: only the shared system block", async () => {
    const { client, requests } = fakeClient({ text: '{"intent":"other"}' });
    await classify(client);
    expect(requests[0].system).toHaveLength(1);
  });
});

describe("callStructured: output", () => {
  test("returns the parsed data, model, usage and cost", async () => {
    const { client } = fakeClient({ text: '{"intent":"cancel"}', usage: { cache_read_input_tokens: 500 } });
    const result = await classify(client);
    expect(result.data).toEqual({ intent: "cancel" });
    expect(result.model).toBe("claude-haiku-5-5");
    expect(result.usage).toEqual({ inputTokens: 1200, outputTokens: 40, cacheReadTokens: 500, cacheWriteTokens: 0 });
    // Haiku 5.5: 1200 × $0.10 + 40 × $0.50 + 500 × $0.01, per million
    expect(result.costUsd).toBeCloseTo((1200 * 0.1 + 40 * 0.5 + 500 * 0.01) / 1e6);
  });

  test("reads only text blocks (thinking blocks are skipped)", async () => {
    const { client } = fakeClient({
      content: [
        { type: "thinking", thinking: "", signature: "sig" },
        { type: "text", text: '{"intent":"change"}', citations: null },
      ] as Message["content"],
    });
    expect((await classify(client)).data).toEqual({ intent: "change" });
  });

  test.each([
    ["refusal", { stop_reason: "refusal" as const, text: "" }],
    ["cut off at max_tokens", { stop_reason: "max_tokens" as const, text: '{"int' }],
    ["schema enforcement failed", { stop_reason: "schema_enforcement_failed" as const, text: "" }],
    ["not JSON", { text: "new_request" }],
    ["JSON that does not match the schema", { text: '{"intent":"book_now"}' }],
  ])("%s → AiOutputError", async (_name, reply) => {
    const { client } = fakeClient(reply);
    await expect(classify(client)).rejects.toBeInstanceOf(AiOutputError);
  });
});

describe("callStructured: ai_calls log", () => {
  test("a successful call is logged with its cost, and no prompt or response content", async () => {
    const { client } = fakeClient({ text: '{"intent":"new_request"}' });
    await classify(client);
    const rows = await aiCalls();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      component: "classifier",
      model: "claude-haiku-5-5",
      inputTokens: 1200,
      outputTokens: 40,
      stopReason: "end_turn",
      validation: "passed",
      promptVersion: "classify.v1",
    });
    expect(rows[0].costUsd).toBeGreaterThan(0);
    const stored = JSON.stringify(rows[0]);
    expect(stored).not.toContain("TRV-0042");
    expect(stored).not.toContain("new_request");
    expect(stored).not.toContain("classify travel messages");
  });

  test("an unusable output is logged as failed, with the tokens it cost", async () => {
    const { client } = fakeClient({ stop_reason: "refusal", text: "" });
    await expect(classify(client)).rejects.toThrow(AiOutputError);
    expect(await aiCalls()).toMatchObject([
      { validation: "failed", stopReason: "refusal", inputTokens: 1200, outputTokens: 40 },
    ]);
  });

  test("an API error is logged and rethrown unchanged", async () => {
    const apiError = new Error("overloaded");
    const { client } = fakeClient(apiError);
    await expect(classify(client)).rejects.toBe(apiError);
    expect(await aiCalls()).toMatchObject([
      { validation: "failed", stopReason: "api_error", inputTokens: 0, outputTokens: 0, costUsd: 0 },
    ]);
  });
});

describe("callStructured: model configuration", () => {
  test("a missing model variable fails before any call or log", async () => {
    vi.stubEnv("MODEL_CLASSIFIER", undefined);
    const create = vi.fn();
    await expect(classify({ messages: { create } })).rejects.toThrow(/MODEL_CLASSIFIER is not set/);
    expect(create).not.toHaveBeenCalled();
    expect(await aiCalls()).toHaveLength(0);
  });

  test("a model with no price is refused (retired Claude 3.5 Sonnet)", async () => {
    vi.stubEnv("MODEL_CLASSIFIER", "claude-3-5-sonnet");
    const create = vi.fn();
    await expect(classify({ messages: { create } })).rejects.toThrow(/has no price/);
    expect(create).not.toHaveBeenCalled();
  });
});
