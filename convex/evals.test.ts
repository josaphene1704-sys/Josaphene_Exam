// Component-1 evals plumbing (convex/evals.ts, convex/evalData.ts): one seeded request through the
// whole pipeline with a fake Claude client (no API key, no network, no cost), then scored with
// evals/score.ts against data/expected/requests.json.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Message, MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/messages";
import { internal } from "./_generated/api";
import type { ActionCtx } from "./_generated/server";
import type { ClaudeClient } from "./ai/claude";
import { CLASSIFY_V1 } from "./ai/prompts/classify_v1";
import { EXTRACT_V1 } from "./ai/prompts/extract_v1";
import { SELECT_V1 } from "./ai/prompts/select_v1";
import { runOneWith } from "./evals";
import { newTest, type TestConvex } from "./test.setup";
import { scoreRequest, type ExpectedRequest } from "../evals/score";
import expectedJson from "../data/expected/requests.json";

const expected = (expectedJson as unknown as { requests: ExpectedRequest[] }).requests;
const expectedFor = (id: string) => expected.find((e) => e.id === id)!;

const MODEL_ENV = {
  MODEL_CLASSIFIER: "claude-haiku-5-5",
  MODEL_PROPOSALS_EXTRACT: "claude-sonnet-5-6",
  MODEL_PROPOSALS_SELECT: "claude-sonnet-5-6",
};

const USAGE = { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

const date = (day: number, month: number) => ({
  kind: "absolute",
  day,
  month,
  year: null,
  days: null,
  weekday: null,
  nights: null,
});

/** REQ-01: London, 11.1-14.1, one traveler, hotel in the City. */
const REQ01_EXTRACTION = {
  origin: null,
  destination: "LON",
  departDate: date(11, 1),
  departTimePreference: "morning",
  returnDate: date(14, 1),
  travelerCount: 1,
  needsHotel: true,
  hotelPreference: "City",
  referencesPastTrip: false,
  notes: null,
};

/** Picks the first N candidates of the selection prompt, as a well-behaved model would. */
function firstCandidates(userContent: string) {
  const n = Number(/Pick exactly (\d+)/.exec(userContent)?.[1] ?? 3);
  const options = [...userContent.matchAll(/^C\d+: ([^|]+)\|/gm)].slice(0, n).map((m) => {
    const aliases = m[1].trim().split(" + ");
    const flights = aliases.filter((a) => a.startsWith("F"));
    return {
      outbound: flights[0],
      return: flights[1] ?? null,
      hotel: aliases.find((a) => a.startsWith("H")) ?? null,
      rationale: "Fits the request.",
    };
  });
  return {
    options,
    emailDraft: `היי,\nאלה האפשרויות:\n${options.map((_, i) => `{{OPTION_${i + 1}}}`).join("\n")}\nאיזו להזמין?`,
  };
}

/** Answers each step by its system prompt. Records every request. */
function fakeClient(intent: string) {
  const requests: MessageCreateParamsNonStreaming[] = [];
  const client: ClaudeClient = {
    messages: {
      create: async (body) => {
        requests.push(body);
        const system = Array.isArray(body.system) ? body.system[0].text : "";
        const answer =
          system === CLASSIFY_V1.system
            ? { intent }
            : system === EXTRACT_V1.system
              ? REQ01_EXTRACTION
              : system === SELECT_V1.system
                ? firstCandidates(String(body.messages[0].content))
                : null;
        if (answer === null) throw new Error("Unexpected prompt");
        return {
          id: "msg_test",
          type: "message",
          role: "assistant",
          model: body.model,
          stop_reason: "end_turn",
          stop_sequence: null,
          content: [{ type: "text", text: JSON.stringify(answer), citations: null }],
          usage: USAGE,
        } as unknown as Message;
      },
    },
  };
  return { client, requests };
}

let t: TestConvex;
let ctx: Pick<ActionCtx, "runQuery" | "runMutation">;

beforeEach(async () => {
  t = newTest();
  const query = t.query as (ref: unknown, args: unknown) => Promise<unknown>;
  const mutate = t.mutation as (ref: unknown, args: unknown) => Promise<unknown>;
  ctx = {
    runQuery: ((ref: unknown, args: unknown) => query(ref, args)) as ActionCtx["runQuery"],
    runMutation: ((ref: unknown, args: unknown) => mutate(ref, args)) as ActionCtx["runMutation"],
  };
  for (const [name, value] of Object.entries(MODEL_ENV)) vi.stubEnv(name, value);
  await t.mutation(internal.seed.default, {});
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("evals.runOne", () => {
  test("REQ-01 end to end: result, own cost and calls, and a clean score", async () => {
    const fake = fakeClient("new_request");
    const run = await runOneWith(ctx, { sourceRef: "REQ-01" }, fake.client);

    expect(run).toMatchObject({
      sourceRef: "REQ-01",
      outcome: "pending_review",
      status: "pending_review",
      intent: "new_request",
      missingFields: [],
      calls: 3,
    });
    expect(run.extracted).toMatchObject({ destination: "LON", departDate: "2027-01-11", returnDate: "2027-01-14" });
    expect(run.models.sort()).toEqual(["claude-haiku-5-5", "claude-sonnet-5-6"]);
    // haiku (classify) + 2 × sonnet (extract, select), 1000 in / 100 out each
    expect(run.costUsd).toBeCloseTo((1000 * 0.1 + 100 * 0.5 + 2 * (1000 * 2 + 100 * 10)) / 1_000_000);
    expect(run.latencyMs).toBeGreaterThanOrEqual(0);

    expect(run.proposal?.model).toBe("claude-sonnet-5-6");
    expect(run.proposal?.options).toHaveLength(3);
    for (const option of run.proposal!.options) {
      expect(option.invalidItems).toBe(0);
      expect(option.items).toHaveLength(3); // outbound, return, hotel
      for (const ref of option.items) expect(ref).toMatch(/^(FL|HT)-/);
    }
    expect(run.catalogFlightNumbers.length).toBeGreaterThan(0);

    const score = scoreRequest(expectedFor("REQ-01"), run);
    expect(score).toMatchObject({ error: null, extractionOk: true, fieldErrors: [], hallucinations: [] });
    expect(score.violationMisses).toEqual([]);
  });

  test("--select-model: the selection step runs on the override, the other steps do not", async () => {
    const fake = fakeClient("new_request");
    const run = await runOneWith(ctx, { sourceRef: "REQ-01", selectModel: "claude-opus-5-5" }, fake.client);

    const system = (r: MessageCreateParamsNonStreaming) => (Array.isArray(r.system) ? r.system[0].text : "");
    const byStep = Object.fromEntries(fake.requests.map((r) => [system(r), r.model]));
    expect(byStep[SELECT_V1.system]).toBe("claude-opus-5-5");
    expect(byStep[EXTRACT_V1.system]).toBe("claude-sonnet-5-6");
    expect(byStep[CLASSIFY_V1.system]).toBe("claude-haiku-5-5");
    expect(run.proposal?.model).toBe("claude-opus-5-5");
    expect(run.models).toContain("claude-opus-5-5");
  });

  test("a change request stops after classification and goes to an agent", async () => {
    const fake = fakeClient("change");
    const run = await runOneWith(ctx, { sourceRef: "REQ-05" }, fake.client);
    expect(run).toMatchObject({ outcome: "needs_manual", status: "needs_manual", intent: "change", calls: 1 });
    expect(run.proposal).toBeNull();
    expect(scoreRequest(expectedFor("REQ-05"), run).extractionOk).toBe(true);
  });

  test("an unknown request is refused before any call", async () => {
    const fake = fakeClient("new_request");
    await expect(runOneWith(ctx, { sourceRef: "REQ-99" }, fake.client)).rejects.toThrow(/No synthetic request REQ-99/);
    expect(fake.requests).toHaveLength(0);
  });

  test("a request of a non-synthetic company is not found", async () => {
    await t.run(async (c) => {
      const companyId = await c.db.insert("companies", { name: "Real Co", code: "REAL", sector: "x", isActive: true });
      await c.db.insert("travel_requests", {
        companyId,
        channel: "email",
        sourceRef: "REAL-1",
        receivedAt: Date.now(),
        scrubbedText: "x",
        piiRemoved: [],
        missingFields: [],
        status: "received",
      });
    });
    expect(await t.query(internal.evalData.findRequest, { sourceRef: "REAL-1" })).toBeNull();
    expect(await t.query(internal.evalData.findRequest, { sourceRef: "REQ-01" })).not.toBeNull();
  });
});
