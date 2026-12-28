// requests.submit: sender identification, PII removed before the insert, pipeline queued.
// Fake timers keep the queued pipeline from running: no model call in these tests.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { pipelinePool } from "./lib/workpool";
import { newTest, signInAs, type TestConvex } from "./test.setup";

type Role = Doc<"staff">["role"];

let t: TestConvex;
let company: Record<string, Id<"companies">>;

async function staffUser(role: Role, companyCodes: string[]) {
  const userId = await t.run(async (ctx) => {
    const id = await ctx.db.insert("users", {});
    await ctx.db.insert("staff", { userId: id, role, companyIds: companyCodes.map((c) => company[c]), office: "tel_aviv" });
    return id;
  });
  return await signInAs(t, userId);
}

async function travelerByRef(code: string, ref: string) {
  return await t.run((ctx) =>
    ctx.db
      .query("travelers")
      .withIndex("by_company_ref", (q) => q.eq("companyId", company[code]).eq("travelerRef", ref))
      .unique(),
  );
}

async function requestsOf(code: string) {
  return await t.run((ctx) =>
    ctx.db
      .query("travel_requests")
      .withIndex("by_company_status_received", (q) => q.eq("companyId", company[code]))
      .collect(),
  );
}

// A test card number (passes the Luhn check), never a real one
const CARD = "4111 1111 1111 1111";

beforeEach(async () => {
  vi.useFakeTimers();
  t = newTest();
  await t.mutation(internal.seed.default, {});
  const rows = await t.run((ctx) => ctx.db.query("companies").withIndex("by_code").collect());
  company = Object.fromEntries(rows.map((c) => [c.code, c._id]));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("requests.submit", () => {
  test("stores the scrubbed, pseudonymized text only, with the sender, and queues the pipeline", async () => {
    const agent = await staffUser("agent", ["NOVA"]);
    const text = `היי, אני יואב לוי, צריך טיסה לברלין ב-12.1 וחזרה ב-15.1. כרטיס ${CARD} תוקף 12/28`;
    const { requestId, workId } = await agent.mutation(api.requests.submit, {
      companyId: company.NOVA,
      channel: "email",
      from: "Yoav.Levi@nova-cyber.co.il",
      text,
    });

    const yoav = await travelerByRef("NOVA", "TRV-NO10");
    const request = await t.run((ctx) => ctx.db.get("travel_requests", requestId));
    expect(request).toMatchObject({
      companyId: company.NOVA,
      travelerId: yoav?._id,
      channel: "email",
      status: "received",
      piiRemoved: ["card"],
      missingFields: [],
    });
    expect(request?.scrubbedText).toContain("TRV-NO10");
    expect(request?.scrubbedText).toContain("[CARD_REMOVED]");
    expect(request?.scrubbedText).not.toContain("יואב");
    expect(request?.scrubbedText).not.toContain("4111");
    // the raw text is nowhere in the database
    const stored = JSON.stringify(await requestsOf("NOVA"));
    expect(stored).not.toContain("4111");

    const audit = await t.run((ctx) =>
      ctx.db.query("audit_logs").withIndex("by_entity", (q) => q.eq("entityTable", "travel_requests").eq("entityId", requestId)).collect(),
    );
    expect(audit.map((a) => a.action)).toEqual(["request.submit"]);
    expect(audit[0].details).not.toContain("4111");

    const status = await t.run((ctx) => pipelinePool.status(ctx, workId));
    expect(status.state).toBe("pending");
  });

  test("identifies a WhatsApp sender by phone, in any common format", async () => {
    const agent = await staffUser("agent", ["NOVA"]);
    const shira = await travelerByRef("NOVA", "TRV-NO11");
    const { requestId } = await agent.mutation(api.requests.submit, {
      companyId: company.NOVA,
      channel: "whatsapp",
      from: "050-555-0111",
      text: "שירה כאן, צריכה מלון בלונדון",
    });
    const request = await t.run((ctx) => ctx.db.get("travel_requests", requestId));
    expect(request?.travelerId).toBe(shira?._id);
    expect(request?.scrubbedText).toBe("TRV-NO11 כאן, צריכה מלון בלונדון");
  });

  test("an unknown sender of the company's domain is stored without a traveler", async () => {
    const agent = await staffUser("agent", ["NOVA"]);
    const { requestId } = await agent.mutation(api.requests.submit, {
      companyId: company.NOVA,
      channel: "email",
      from: "new.employee@nova-cyber.co.il",
      text: "Need a flight to Paris next week",
    });
    const request = await t.run((ctx) => ctx.db.get("travel_requests", requestId));
    expect(request?.travelerId).toBeUndefined();
    expect(request?.status).toBe("received");
  });

  test("a sender of another company is refused, and nothing is stored", async () => {
    const agent = await staffUser("agent", ["NOVA"]);
    const count = async () => (await requestsOf("NOVA")).length;
    const before = await count();
    const base = { companyId: company.NOVA, text: "flight to Rome" };
    await expect(
      agent.mutation(api.requests.submit, { ...base, channel: "email", from: "moshe.dahan@galil-metals.co.il" }),
    ).rejects.toThrow(/SENDER_OTHER_COMPANY/);
    await expect(
      agent.mutation(api.requests.submit, { ...base, channel: "whatsapp", from: "+972525550211" }),
    ).rejects.toThrow(/SENDER_OTHER_COMPANY/);
    expect(await count()).toBe(before);
  });

  test("refuses bad input and the wrong role or company", async () => {
    const agent = await staffUser("agent", ["NOVA"]);
    const base = { companyId: company.NOVA, channel: "manual" as const };
    await expect(agent.mutation(api.requests.submit, { ...base, text: "   " })).rejects.toThrow(/TEXT_EMPTY/);
    await expect(agent.mutation(api.requests.submit, { ...base, text: "x".repeat(8001) })).rejects.toThrow(/TEXT_TOO_LONG/);
    await expect(agent.mutation(api.requests.submit, { ...base, text: "hi", from: "not a sender" })).rejects.toThrow(
      /SENDER_INVALID/,
    );

    const accountant = await staffUser("accountant", ["NOVA"]);
    await expect(accountant.mutation(api.requests.submit, { ...base, text: "hi" })).rejects.toThrow(/FORBIDDEN_ROLE/);
    const agentB = await staffUser("agent", ["GALIL"]);
    await expect(agentB.mutation(api.requests.submit, { ...base, text: "hi" })).rejects.toThrow(/FORBIDDEN/);
  });
});
