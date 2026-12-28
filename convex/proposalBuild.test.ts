// Flow 1, steps 6-9 (spec.md §3.2): candidates → selection by alias → validation → proposal.
// Real seed data (policies, catalog), and a fake Claude client: no API key and no network.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Message, MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/messages";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import type { ClaudeClient } from "./ai/claude";
import { buildProposalWith, MANUAL_REASONS } from "./proposals";
import { newTest, type TestConvex } from "./test.setup";

type Pick3 = { outbound: string; return: string | null; hotel: string | null; rationale: string };
type SelectReply = { options: Pick3[]; emailDraft: string } | { stop: Message["stop_reason"] };

/** The candidate lines of the prompt, as alias triples: "C1: F1 + F4 + H2 | ..." */
function candidateAliases(userContent: string): [string, string | null, string | null][] {
  return [...userContent.matchAll(/^C\d+: ([^|]+)\|/gm)].map((m) => {
    const aliases = m[1].trim().split(" + ");
    const hotel = aliases.find((a) => a.startsWith("H")) ?? null;
    const flights = aliases.filter((a) => a.startsWith("F"));
    return [flights[0], flights[1] ?? null, hotel];
  });
}

/** Picks the first N candidates of the prompt, the way a well-behaved model would. */
function firstCandidates(userContent: string, rationale = "Fits the request."): SelectReply {
  const n = Number(/Pick exactly (\d+)/.exec(userContent)?.[1] ?? 3);
  const options = candidateAliases(userContent)
    .slice(0, n)
    .map(([outbound, ret, hotel]) => ({ outbound, return: ret, hotel, rationale }));
  return {
    options,
    emailDraft: `היי,\nאלה האפשרויות:\n${options.map((_, i) => `{{OPTION_${i + 1}}}`).join("\n")}\nאיזו להזמין?`,
  };
}

/** Each select call is answered by the next reply function. */
function fakeClient(...replies: ((userContent: string) => SelectReply)[]) {
  const calls: MessageCreateParamsNonStreaming[] = [];
  const client: ClaudeClient = {
    messages: {
      create: async (body) => {
        calls.push(body);
        const next = replies.shift();
        if (!next) throw new Error("No fake reply queued");
        const reply = next(String(body.messages[0].content));
        const stop = "stop" in reply ? reply.stop : "end_turn";
        return {
          id: "msg_test",
          type: "message",
          role: "assistant",
          model: body.model,
          stop_reason: stop,
          stop_sequence: null,
          content: [{ type: "text", text: "stop" in reply ? "" : JSON.stringify(reply), citations: null }],
          usage: { input_tokens: 8000, output_tokens: 1500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        } as unknown as Message;
      },
    },
  };
  return { client, calls };
}

let t: TestConvex;
let ctx: Pick<ActionCtx, "runQuery" | "runMutation">;
let company: Record<string, Id<"companies">>;

beforeEach(async () => {
  t = newTest();
  const query = t.query as (ref: unknown, args: unknown) => Promise<unknown>;
  const mutate = t.mutation as (ref: unknown, args: unknown) => Promise<unknown>;
  ctx = {
    runQuery: ((ref: unknown, args: unknown) => query(ref, args)) as ActionCtx["runQuery"],
    runMutation: ((ref: unknown, args: unknown) => mutate(ref, args)) as ActionCtx["runMutation"],
  };
  vi.stubEnv("MODEL_PROPOSALS_SELECT", "claude-sonnet-5-6");
  await t.mutation(internal.seed.default, {});
  const rows = await t.run((c) => c.db.query("companies").withIndex("by_code").collect());
  company = Object.fromEntries(rows.map((c) => [c.code, c._id]));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

type Extracted = NonNullable<Doc<"travel_requests">["extracted"]>;

/** A seeded request, moved to drafting with the given extraction (as step 4 would leave it). */
async function drafting(ref: string, extracted: Partial<Extracted>) {
  return t.run(async (c) => {
    const all = await c.db.query("travel_requests").withIndex("by_company_status_received").collect();
    const request = all.find((r) => r.sourceRef === ref);
    if (!request) throw new Error(`No seeded ${ref}`);
    await c.db.patch("travel_requests", request._id, {
      status: "drafting",
      intent: "new_request",
      extracted: { origin: "TLV", travelerCount: 1, needsHotel: true, referencesPastTrip: false, ...extracted },
    });
    return request._id;
  });
}

const REQ01 = { destination: "LON", departDate: "2027-01-11", returnDate: "2027-01-14" };

const proposalsOf = (requestId: Id<"travel_requests">) =>
  t.run((c) =>
    c.db
      .query("proposals")
      .withIndex("by_company_request", (q) => q.eq("companyId", company.NOVA).eq("requestId", requestId))
      .collect(),
  );
const requestOf = (id: Id<"travel_requests">) => t.run((c) => c.db.get("travel_requests", id));

describe("buildProposal: valid selection", () => {
  test("REQ-01 → proposal in pending_review, with code-computed totals and colours", async () => {
    const id = await drafting("REQ-01", REQ01);
    const fake = fakeClient((u) => firstCandidates(u));

    expect(await buildProposalWith(ctx, id, fake.client)).toBe("pending_review");
    expect((await requestOf(id))?.status).toBe("pending_review");

    const [proposal] = await proposalsOf(id);
    expect(proposal).toMatchObject({ status: "pending_review", agentEdited: false, model: "claude-sonnet-5-6" });
    expect(proposal.options).toHaveLength(3);
    const policy = await t.run((c) => c.db.get("policies", proposal.policyId));
    expect(policy?.companyId).toBe(company.NOVA);
    expect(proposal.policyVersion).toBe(policy?.version);

    // Totals in the proposal are exactly the catalog prices: 2 flights + 3 nights
    for (const option of proposal.options) {
      const [out, back, hotel] = await t.run((c) =>
        Promise.all([
          c.db.get("flights_hotels", option.outboundFlightId),
          c.db.get("flights_hotels", option.returnFlightId!),
          c.db.get("flights_hotels", option.hotelId!),
        ]),
      );
      expect(option.total.amount).toBeCloseTo(out!.price.amount + back!.price.amount + 3 * hotel!.price.amount);
      expect(["green", "yellow", "red"]).toContain(option.compliance);
    }
  });

  test("the email draft gets every option from the database, no placeholder left", async () => {
    const id = await drafting("REQ-01", REQ01);
    await buildProposalWith(ctx, id, fakeClient((u) => firstCandidates(u)).client);
    const [proposal] = await proposalsOf(id);
    expect(proposal.emailDraft).not.toContain("{{");
    expect(proposal.emailDraft).toContain("אפשרות 1:");
    expect(proposal.emailDraft).toContain("אפשרות 3:");
    expect(proposal.emailDraft).toMatch(/סה״כ: [\d,.]+ USD/);
  });

  test("the request's own policy goes in the policy block, the client text in the user content", async () => {
    const id = await drafting("REQ-01", REQ01);
    const fake = fakeClient((u) => firstCandidates(u));
    await buildProposalWith(ctx, id, fake.client);
    const system = fake.calls[0].system as { text: string }[];
    expect(system).toHaveLength(2);
    expect(system[1].text).toContain("Travel policy of the client company");
    expect(String(fake.calls[0].messages[0].content)).toContain("<client_message>");
  });
});

describe("buildProposal: the model gets it wrong", () => {
  const hallucinated = (u: string): SelectReply => {
    const good = firstCandidates(u);
    return "options" in good ? { ...good, options: [{ ...good.options[0], outbound: "F99" }, ...good.options.slice(1)] } : good;
  };
  const wrongPrice = (u: string): SelectReply => {
    const good = firstCandidates(u);
    return "options" in good ? { ...good, options: [{ ...good.options[0], rationale: "Only $450, the cheapest." }, ...good.options.slice(1)] } : good;
  };

  test("a hallucinated alias → one retry with the error list → proposal", async () => {
    const id = await drafting("REQ-01", REQ01);
    const fake = fakeClient(hallucinated, (u) => firstCandidates(u));
    expect(await buildProposalWith(ctx, id, fake.client)).toBe("pending_review");
    expect(fake.calls).toHaveLength(2);
    expect(String(fake.calls[1].messages[0].content)).toContain('Option 1: outbound flight "F99" does not exist in this list.');
  });

  test("a wrong price twice → needs_manual, no proposal", async () => {
    const id = await drafting("REQ-01", REQ01);
    const fake = fakeClient(wrongPrice, wrongPrice);
    expect(await buildProposalWith(ctx, id, fake.client)).toBe("needs_manual");
    expect(await proposalsOf(id)).toHaveLength(0);
    const request = await requestOf(id);
    expect(request?.status).toBe("needs_manual");
    expect(request?.errorReason).toContain(MANUAL_REASONS.selectFailed);
    expect(request?.errorReason).toContain("must not state prices");
  });

  test("an unusable model output counts as a failed attempt", async () => {
    const id = await drafting("REQ-01", REQ01);
    const fake = fakeClient(() => ({ stop: "refusal" }), (u) => firstCandidates(u));
    expect(await buildProposalWith(ctx, id, fake.client)).toBe("pending_review");
  });
});

describe("buildProposal: no policy, no availability, fewer than 3", () => {
  test("no approved policy → needs_manual, no model call", async () => {
    const id = await drafting("REQ-01", REQ01);
    await t.run((c) => c.db.patch("companies", company.NOVA, { activePolicyId: undefined }));
    const create = vi.fn();
    expect(await buildProposalWith(ctx, id, { messages: { create } })).toBe("needs_manual");
    expect(create).not.toHaveBeenCalled();
    expect((await requestOf(id))?.errorReason).toBe(MANUAL_REASONS.noPolicy);
  });

  test("0 candidates → a 'no availability' draft written in code, no model call", async () => {
    // Nothing in the catalog flies TLV→LON in March
    const id = await drafting("REQ-01", { destination: "LON", departDate: "2027-03-01", returnDate: "2027-03-04" });
    const create = vi.fn();
    expect(await buildProposalWith(ctx, id, { messages: { create } })).toBe("pending_review");
    expect(create).not.toHaveBeenCalled();
    const [proposal] = await proposalsOf(id);
    expect(proposal.options).toEqual([]);
    expect(proposal.emailDraft).toContain("אין זמינות מתאימה");
    expect(proposal.model).toBe("none (no availability)");
  });

  test("fewer than 3 candidates → the model is asked for all of them", async () => {
    // One way, no hotel: only the outbound flights of the day are candidates
    const id = await drafting("REQ-01", { destination: "LON", departDate: "2027-01-11", needsHotel: false });
    const fake = fakeClient((u) => firstCandidates(u));
    await buildProposalWith(ctx, id, fake.client);
    const asked = Number(/Pick exactly (\d+)/.exec(String(fake.calls[0].messages[0].content))?.[1]);
    expect(asked).toBeLessThan(3);
    const [proposal] = await proposalsOf(id);
    expect(proposal.options).toHaveLength(asked);
  });
});

describe("buildProposal: only from drafting", () => {
  test("a request that is not in drafting is skipped", async () => {
    const id = await drafting("REQ-01", REQ01);
    await t.run((c) => c.db.patch("travel_requests", id, { status: "needs_manual" }));
    const create = vi.fn();
    expect(await buildProposalWith(ctx, id, { messages: { create } })).toBe("skipped");
    expect(create).not.toHaveBeenCalled();
  });

  test("proposalStore.saveForReview refuses another company's policy", async () => {
    const id = await drafting("REQ-01", REQ01);
    const galilPolicy = await t.run(async (c) => (await c.db.get("companies", company.GALIL))!.activePolicyId!);
    await expect(
      t.mutation(internal.proposalStore.saveForReview, {
        requestId: id,
        policyId: galilPolicy,
        policyVersion: 1,
        options: [],
        emailDraft: "x",
        model: "m",
      }),
    ).rejects.toThrow(/not this company's/);
  });
});
