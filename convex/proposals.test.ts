// The agent's approval gates (spec.md §3.2 step 10, ADR-11, risk R15, metric K4).
import { beforeEach, describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { newTest, signInAs, type TestConvex } from "./test.setup";

type Role = Doc<"staff">["role"];
type Compliance = Doc<"proposals">["options"][number]["compliance"];

let t: TestConvex;
let company: Record<string, Id<"companies">>;

async function staffUser(role: Role, companyCodes: string[]) {
  const userId = await t.run(async (ctx) => {
    const id = await ctx.db.insert("users", {});
    await ctx.db.insert("staff", { userId: id, role, companyIds: companyCodes.map((c) => company[c]), office: "tel_aviv" });
    return id;
  });
  return { userId, as: await signInAs(t, userId) };
}

const DRAFT = "היי TRV-NO10,\n\n\n\nאלה האפשרויות לברלין:\n1. טיסה ישירה\n2. טיסה עם עצירה\nאיזו להזמין?";

/** A NOVA request in pending_review with a proposal of two options, as the pipeline leaves it. */
async function pendingProposal(compliance: Compliance[] = ["green", "yellow"]) {
  return await t.run(async (ctx) => {
    const companyId = company.NOVA;
    const request = await ctx.db
      .query("travel_requests")
      .withIndex("by_company_status_received", (q) => q.eq("companyId", companyId).eq("status", "received"))
      .first();
    const policy = await ctx.db
      .query("policies")
      .withIndex("by_company_status", (q) => q.eq("companyId", companyId).eq("status", "approved"))
      .first();
    const flight = await ctx.db
      .query("flights_hotels")
      .withIndex("by_kind_route", (q) => q.eq("kind", "flight"))
      .first();
    if (!request || !policy || !flight) throw new Error("seed is missing data");
    await ctx.db.patch("travel_requests", request._id, {
      status: "pending_review",
      channel: "email",
      extracted: {
        origin: "TLV",
        destination: "BER",
        departDate: "2027-01-12",
        returnDate: "2027-01-15",
        travelerCount: 1,
        needsHotel: false,
        referencesPastTrip: false,
      },
    });
    const proposalId = await ctx.db.insert("proposals", {
      companyId,
      requestId: request._id,
      policyId: policy._id,
      policyVersion: policy.version,
      options: compliance.map((c, i) => ({
        outboundFlightId: flight._id,
        total: { amount: 1000 + i, currency: "USD" },
        compliance: c,
        violations: c === "red" ? [{ ruleKey: "maxFlightPrice", message: "over the cap", sourceQuote: "q" }] : [],
        rationale: `Option ${i + 1}`,
      })),
      emailDraft: DRAFT,
      status: "pending_review",
      model: "test",
      agentEdited: false,
    });
    return { proposalId, requestId: request._id };
  });
}

async function state(proposalId: Id<"proposals">, requestId: Id<"travel_requests">) {
  return await t.run(async (ctx) => ({
    proposal: await ctx.db.get("proposals", proposalId),
    request: await ctx.db.get("travel_requests", requestId),
    audit: await ctx.db
      .query("audit_logs")
      .withIndex("by_entity", (q) => q.eq("entityTable", "proposals").eq("entityId", proposalId))
      .collect(),
  }));
}

beforeEach(async () => {
  t = newTest();
  await t.mutation(internal.seed.default, {});
  const rows = await t.run((ctx) => ctx.db.query("companies").withIndex("by_code").collect());
  company = Object.fromEntries(rows.map((c) => [c.code, c._id]));
});

describe("approve", () => {
  test("an agent of the company approves: proposal and request → approved, with an audit row", async () => {
    const { userId, as } = await staffUser("agent", ["NOVA"]);
    const { proposalId, requestId } = await pendingProposal();
    await as.mutation(api.proposals.approve, { companyId: company.NOVA, proposalId });
    const s = await state(proposalId, requestId);
    expect(s.proposal?.status).toBe("approved");
    expect(s.proposal?.reviewedBy).toBe(userId);
    expect(s.request?.status).toBe("approved");
    expect(s.audit.map((a) => [a.action, a.actorType, a.actorId])).toEqual([["proposal.approve", "user", userId]]);
  });

  test("an agent of company B cannot approve a proposal of company A", async () => {
    const { as: agentB } = await staffUser("agent", ["GALIL"]);
    const { proposalId, requestId } = await pendingProposal();
    await expect(agentB.mutation(api.proposals.approve, { companyId: company.NOVA, proposalId })).rejects.toThrow(/FORBIDDEN/);
    // through its own company id, A's proposal does not exist
    await expect(agentB.mutation(api.proposals.approve, { companyId: company.GALIL, proposalId })).rejects.toThrow(/NOT_FOUND/);
    const s = await state(proposalId, requestId);
    expect(s.proposal?.status).toBe("pending_review");
    expect(s.request?.status).toBe("pending_review");
    expect(s.audit).toEqual([]);
  });

  test.each<Role>(["accountant", "on_call"])("role %s may not approve", async (role) => {
    const { as } = await staffUser(role, ["NOVA"]);
    const { proposalId } = await pendingProposal();
    await expect(as.mutation(api.proposals.approve, { companyId: company.NOVA, proposalId })).rejects.toThrow(/FORBIDDEN_ROLE/);
  });

  test.each<Role>(["manager", "admin"])("role %s may approve (ADR-22)", async (role) => {
    const { as } = await staffUser(role, ["NOVA"]);
    const { proposalId, requestId } = await pendingProposal();
    await as.mutation(api.proposals.approve, { companyId: company.NOVA, proposalId });
    expect((await state(proposalId, requestId)).proposal?.status).toBe("approved");
  });

  test("a red option needs acknowledgedRed: true (R15)", async () => {
    const { as } = await staffUser("agent", ["NOVA"]);
    const { proposalId, requestId } = await pendingProposal(["green", "red"]);
    await expect(as.mutation(api.proposals.approve, { companyId: company.NOVA, proposalId })).rejects.toThrow(/RED_NOT_ACKNOWLEDGED/);
    await expect(
      as.mutation(api.proposals.approve, { companyId: company.NOVA, proposalId, acknowledgedRed: false }),
    ).rejects.toThrow(/RED_NOT_ACKNOWLEDGED/);
    expect((await state(proposalId, requestId)).proposal?.status).toBe("pending_review");

    await as.mutation(api.proposals.approve, { companyId: company.NOVA, proposalId, acknowledgedRed: true });
    const s = await state(proposalId, requestId);
    expect(s.proposal?.status).toBe("approved");
    expect(JSON.parse(s.audit[0].details ?? "{}")).toMatchObject({ redOptions: [2], redAcknowledged: true });
  });

  test("only from pending_review: a second approve fails", async () => {
    const { as } = await staffUser("agent", ["NOVA"]);
    const { proposalId } = await pendingProposal();
    await as.mutation(api.proposals.approve, { companyId: company.NOVA, proposalId });
    await expect(as.mutation(api.proposals.approve, { companyId: company.NOVA, proposalId })).rejects.toThrow(/NOT_PENDING_REVIEW/);
  });
});

describe("edit", () => {
  test("changes text only, marks agentEdited and keeps before / after in the audit (K4)", async () => {
    const { as } = await staffUser("agent", ["NOVA"]);
    const { proposalId, requestId } = await pendingProposal();
    const before = (await state(proposalId, requestId)).proposal;
    const result = await as.mutation(api.proposals.edit, {
      companyId: company.NOVA,
      proposalId,
      emailDraft: "היי TRV-NO10, הנה האפשרויות.",
      rationales: ["Option 1", "הכי זול"],
    });
    expect(result).toEqual({ changed: true });
    const s = await state(proposalId, requestId);
    expect(s.proposal?.status).toBe("pending_review");
    expect(s.proposal?.agentEdited).toBe(true);
    expect(s.proposal?.emailDraft).toBe("היי TRV-NO10, הנה האפשרויות.");
    expect(s.proposal?.options.map((o) => o.rationale)).toEqual(["Option 1", "הכי זול"]);
    // flights, prices and compliance untouched
    expect(s.proposal?.options.map(({ rationale: _r, ...o }) => o)).toEqual(before?.options.map(({ rationale: _r, ...o }) => o));
    const details = JSON.parse(s.audit[0].details ?? "{}");
    expect(s.audit[0].action).toBe("proposal.edit");
    expect(details.before).toEqual({ emailDraft: DRAFT, rationales: ["Option 1", "Option 2"] });
    expect(details.after).toEqual({ emailDraft: "היי TRV-NO10, הנה האפשרויות.", rationales: ["Option 1", "הכי זול"] });
  });

  test("a traveler name the agent typed is stored as the TRV ref, and comes back the same", async () => {
    const { as } = await staffUser("agent", ["NOVA"]);
    const { proposalId, requestId } = await pendingProposal();
    await as.mutation(api.proposals.edit, {
      companyId: company.NOVA,
      proposalId,
      emailDraft: "היי יואב לוי, הנה האפשרויות.",
      rationales: ["מתאים עבור יואב לוי", "Option 2"],
    });
    const s = await state(proposalId, requestId);
    expect(s.proposal?.emailDraft).toBe("היי TRV-NO10, הנה האפשרויות.");
    expect(s.proposal?.options[0].rationale).toBe("מתאים עבור TRV-NO10");
    expect(s.audit[0].details).not.toContain("יואב");
    // the screen shows it with the name again
    const detail = await as.query(api.workScreen.detail, { companyId: company.NOVA, requestId });
    expect(detail?.proposal?.emailDraft).toBe("היי יואב לוי, הנה האפשרויות.");
  });

  test("no change → nothing written", async () => {
    const { as } = await staffUser("agent", ["NOVA"]);
    const { proposalId, requestId } = await pendingProposal();
    const result = await as.mutation(api.proposals.edit, { companyId: company.NOVA, proposalId, emailDraft: DRAFT });
    expect(result).toEqual({ changed: false });
    const s = await state(proposalId, requestId);
    expect(s.proposal?.agentEdited).toBe(false);
    expect(s.audit).toEqual([]);
  });

  test("refuses a wrong number of rationales, empty text and nothing to edit", async () => {
    const { as } = await staffUser("agent", ["NOVA"]);
    const { proposalId } = await pendingProposal();
    const args = { companyId: company.NOVA, proposalId };
    await expect(as.mutation(api.proposals.edit, { ...args, rationales: ["one"] })).rejects.toThrow(/RATIONALES_COUNT/);
    await expect(as.mutation(api.proposals.edit, { ...args, emailDraft: "  " })).rejects.toThrow(/TEXT_EMPTY/);
    await expect(as.mutation(api.proposals.edit, args)).rejects.toThrow(/NOTHING_TO_EDIT/);
  });
});

describe("reject and askClient", () => {
  test("reject: proposal and request → rejected, with the reason", async () => {
    const { as } = await staffUser("agent", ["NOVA"]);
    const { proposalId, requestId } = await pendingProposal();
    await as.mutation(api.proposals.reject, { companyId: company.NOVA, proposalId, reason: "הלקוח הזמין בעצמו" });
    const s = await state(proposalId, requestId);
    expect(s.proposal?.status).toBe("rejected");
    expect(s.request?.status).toBe("rejected");
    expect(s.request?.errorReason).toBe("הלקוח הזמין בעצמו");
    expect(s.audit.map((a) => a.action)).toEqual(["proposal.reject"]);
  });

  test("askClient: proposal set aside, request → needs_clarification with the agent's question", async () => {
    const { as } = await staffUser("agent", ["NOVA"]);
    const { proposalId, requestId } = await pendingProposal();
    await as.mutation(api.proposals.askClient, { companyId: company.NOVA, proposalId, question: "צריך גם מלון?" });
    await expect(
      as.mutation(api.proposals.askClient, { companyId: company.NOVA, proposalId, question: "again" }),
    ).rejects.toThrow(/NOT_PENDING_REVIEW/);
    const s = await state(proposalId, requestId);
    expect(s.proposal?.status).toBe("rejected");
    expect(s.request?.status).toBe("needs_clarification");
    expect(s.request?.clarificationDraft).toBe("צריך גם מלון?");
    expect(s.audit.map((a) => a.action)).toEqual(["proposal.ask_client"]);
  });
});

describe("getSendDraft", () => {
  test("null until approved; then the text with the real name, ready to copy", async () => {
    const { as } = await staffUser("agent", ["NOVA"]);
    const { proposalId } = await pendingProposal();
    const args = { companyId: company.NOVA, proposalId };
    expect(await as.query(api.proposals.getSendDraft, args)).toBeNull();

    await as.mutation(api.proposals.approve, args);
    const email = await as.query(api.proposals.getSendDraft, args);
    expect(email).toEqual({
      channel: "email",
      subject: "הצעות לנסיעה: BER, 12.1–15.1",
      body: "היי יואב לוי,\n\nאלה האפשרויות לברלין:\n1. טיסה ישירה\n2. טיסה עם עצירה\nאיזו להזמין?",
    });
    const whatsapp = await as.query(api.proposals.getSendDraft, { ...args, channel: "whatsapp" });
    expect(whatsapp).toEqual({ channel: "whatsapp", text: email?.channel === "email" ? email.body : "" });
  });

  test("another company's agent cannot read it", async () => {
    const { as: agentA } = await staffUser("agent", ["NOVA"]);
    const { as: agentB } = await staffUser("agent", ["GALIL"]);
    const { proposalId } = await pendingProposal();
    await agentA.mutation(api.proposals.approve, { companyId: company.NOVA, proposalId });
    await expect(agentB.query(api.proposals.getSendDraft, { companyId: company.NOVA, proposalId })).rejects.toThrow(/FORBIDDEN/);
    expect(await agentB.query(api.proposals.getSendDraft, { companyId: company.GALIL, proposalId })).toBeNull();
  });
});
