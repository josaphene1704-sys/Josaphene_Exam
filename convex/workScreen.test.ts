// The work screen's reads (issue #23): company isolation, real names for the agent only,
// and the catalog items of a proposal.
import { beforeEach, describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { newTest, signInAs, type TestConvex } from "./test.setup";

type Role = Doc<"staff">["role"];

let t: TestConvex;
let company: Record<string, Id<"companies">>;

async function staffUser(role: Role, companyCodes: string[]) {
  const userId = await t.run(async (ctx) => {
    const id = await ctx.db.insert("users", {});
    await ctx.db.insert("staff", { userId: id, role, companyIds: companyCodes.map((c) => company[c]), office: "haifa" });
    return id;
  });
  return await signInAs(t, userId);
}

/** A NOVA request from Yoav (TRV-NO10) with a proposal of one option, in pending_review. */
async function novaProposal(opts: { otherCompanyHotel?: boolean } = {}) {
  return await t.run(async (ctx) => {
    const companyId = company.NOVA;
    const traveler = await ctx.db
      .query("travelers")
      .withIndex("by_company_ref", (q) => q.eq("companyId", companyId).eq("travelerRef", "TRV-NO10"))
      .unique();
    const policy = await ctx.db
      .query("policies")
      .withIndex("by_company_status", (q) => q.eq("companyId", companyId).eq("status", "approved"))
      .first();
    const flight = await ctx.db
      .query("flights_hotels")
      .withIndex("by_kind_route", (q) => q.eq("kind", "flight"))
      .first();
    if (!traveler || !policy || !flight) throw new Error("seed is missing data");
    const hotelId = opts.otherCompanyHotel
      ? await ctx.db.insert("flights_hotels", {
          kind: "hotel",
          companyId: company.GALIL,
          externalRef: "HT-GALIL-ONLY",
          city: "LON",
          hotelName: "Galil negotiated rate",
          price: { amount: 100, currency: "USD" },
          refundable: true,
          cancellationPolicy: "free",
        })
      : undefined;
    const requestId = await ctx.db.insert("travel_requests", {
      companyId,
      travelerId: traveler._id,
      channel: "email",
      sourceRef: "console-REQ-01",
      receivedAt: Date.now(),
      scrubbedText: "היי, צריך טיסה ללונדון. כרטיס [CARD_REMOVED]. תודה, TRV-NO10",
      piiRemoved: ["card"],
      intent: "new_request",
      extracted: {
        origin: "TLV",
        destination: "LON",
        departDate: "2027-01-11",
        returnDate: "2027-01-14",
        travelerCount: 1,
        needsHotel: true,
        referencesPastTrip: false,
        notes: "TRV-NO10 prefers mornings",
      },
      missingFields: [],
      status: "pending_review",
    });
    const proposalId = await ctx.db.insert("proposals", {
      companyId,
      requestId,
      policyId: policy._id,
      policyVersion: policy.version,
      options: [
        {
          outboundFlightId: flight._id,
          ...(hotelId ? { hotelId } : {}),
          total: { amount: 1200, currency: "USD" },
          compliance: "red",
          violations: [{ ruleKey: "maxFlightPrice", message: "over the cap", sourceQuote: "עד 800$" }],
          rationale: "הכי מתאים ל TRV-NO10",
        },
      ],
      emailDraft: "היי TRV-NO10,\nאלה האפשרויות.",
      status: "pending_review",
      model: "test",
      agentEdited: false,
    });
    return { requestId, proposalId, flight };
  });
}

beforeEach(async () => {
  t = newTest();
  await t.mutation(internal.seed.default, {});
  const rows = await t.run((ctx) => ctx.db.query("companies").withIndex("by_code").collect());
  company = Object.fromEntries(rows.map((c) => [c.code, c._id]));
});

describe("queue", () => {
  test("lists the company's requests with the traveler's name and a preview", async () => {
    const agent = await staffUser("agent", ["NOVA"]);
    const { requestId } = await novaProposal();
    const items = await agent.query(api.workScreen.queue, { companyId: company.NOVA });
    const item = items.find((i) => i._id === requestId);
    expect(item).toMatchObject({
      status: "pending_review",
      channel: "email",
      sourceRef: "console-REQ-01",
      travelerName: "יואב לוי",
      piiRemoved: true,
    });
    expect(item?.preview).toContain("יואב לוי");
    expect(item?.preview).not.toContain("TRV-");
    // active work comes before the done requests
    expect(items[0].status).toBe("pending_review");
  });

  test("another company's agent cannot read the queue, and sees only their own company's", async () => {
    const agentB = await staffUser("agent", ["GALIL"]);
    const { requestId } = await novaProposal();
    await expect(agentB.query(api.workScreen.queue, { companyId: company.NOVA })).rejects.toThrow(/FORBIDDEN/);
    const own = await agentB.query(api.workScreen.queue, { companyId: company.GALIL });
    expect(own.some((i) => i._id === requestId)).toBe(false);
  });
});

describe("detail", () => {
  test("the request and its proposal with real names, catalog items and the red violation's quote", async () => {
    const agent = await staffUser("agent", ["NOVA"]);
    const { requestId, proposalId, flight } = await novaProposal();
    const d = await agent.query(api.workScreen.detail, { companyId: company.NOVA, requestId });
    expect(d?.request.text).toBe("היי, צריך טיסה ללונדון. כרטיס [CARD_REMOVED]. תודה, יואב לוי");
    expect(d?.request.travelerName).toBe("יואב לוי");
    expect(d?.request.piiRemoved).toEqual(["card"]);
    expect(d?.request.extracted?.notes).toBe("יואב לוי prefers mornings");
    expect(d?.proposal?._id).toBe(proposalId);
    expect(d?.proposal?.emailDraft).toBe("היי יואב לוי,\nאלה האפשרויות.");
    expect(d?.proposal?.options[0]).toMatchObject({
      compliance: "red",
      rationale: "הכי מתאים ל יואב לוי",
      violations: [{ ruleKey: "maxFlightPrice", message: "over the cap", sourceQuote: "עד 800$" }],
      outbound: { kind: "flight", externalRef: flight.externalRef },
      return: null,
      hotel: null,
    });
    expect(d?.canReview).toBe(true);
  });

  test("another company's agent gets FORBIDDEN, or null through their own company", async () => {
    const agentB = await staffUser("agent", ["GALIL"]);
    const { requestId } = await novaProposal();
    await expect(agentB.query(api.workScreen.detail, { companyId: company.NOVA, requestId })).rejects.toThrow(/FORBIDDEN/);
    expect(await agentB.query(api.workScreen.detail, { companyId: company.GALIL, requestId })).toBeNull();
  });

  test("another company's negotiated rate is never shown", async () => {
    const agent = await staffUser("agent", ["NOVA"]);
    const { requestId } = await novaProposal({ otherCompanyHotel: true });
    const d = await agent.query(api.workScreen.detail, { companyId: company.NOVA, requestId });
    expect(d?.proposal?.options[0].hotel).toBeNull();
  });

  test.each<[Role, boolean]>([
    ["agent", true],
    ["manager", true],
    ["admin", true],
    ["on_call", false],
    ["accountant", false],
  ])("canReview for %s is %s", async (role, expected) => {
    const as = await staffUser(role, ["NOVA"]);
    const { requestId } = await novaProposal();
    const d = await as.query(api.workScreen.detail, { companyId: company.NOVA, requestId });
    expect(d?.canReview).toBe(expected);
  });

  test("after approval: canReview is false", async () => {
    const agent = await staffUser("agent", ["NOVA"]);
    const { requestId, proposalId } = await novaProposal();
    await agent.mutation(api.proposals.approve, { companyId: company.NOVA, proposalId, acknowledgedRed: true });
    const d = await agent.query(api.workScreen.detail, { companyId: company.NOVA, requestId });
    expect(d?.request.status).toBe("approved");
    expect(d?.proposal?.status).toBe("approved");
    expect(d?.canReview).toBe(false);
  });
});
