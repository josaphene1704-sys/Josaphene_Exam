// Multi-tenant isolation test (architecture.md §3.3, layer 8).
// REQUIRED: a failure here blocks every merge (practice.md §5.1).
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
    await ctx.db.insert("staff", {
      userId: id,
      role,
      companyIds: companyCodes.map((c) => company[c]),
      office: "tel_aviv",
    });
    return id;
  });
  return await signInAs(t, userId);
}

async function firstRequestOf(code: string): Promise<Id<"travel_requests">> {
  return await t.run(async (ctx) => {
    const r = await ctx.db
      .query("travel_requests")
      .withIndex("by_company_status_received", (q) =>
        q.eq("companyId", company[code]).eq("status", "received"),
      )
      .first();
    if (!r) throw new Error(`no request for ${code}`);
    return r._id;
  });
}

beforeEach(async () => {
  t = newTest();
  await t.mutation(internal.seed.default, {});
  const rows = await t.run((ctx) => ctx.db.query("companies").withIndex("by_code").collect());
  company = Object.fromEntries(rows.map((c) => [c.code, c._id]));
});

describe("tenant isolation: agent of company A", () => {
  test("reads its own company's request", async () => {
    const agentA = await staffUser("agent", ["NOVA"]);
    const reqA = await firstRequestOf("NOVA");
    const doc = await agentA.query(api.requests.get, { companyId: company.NOVA, requestId: reqA });
    expect(doc?.companyId).toBe(company.NOVA);
  });

  test("cannot ask for company B", async () => {
    const agentA = await staffUser("agent", ["NOVA"]);
    const reqB = await firstRequestOf("GALIL");
    await expect(
      agentA.query(api.requests.get, { companyId: company.GALIL, requestId: reqB }),
    ).rejects.toThrow(/FORBIDDEN/);
    await expect(
      agentA.query(api.requests.listByStatus, { companyId: company.GALIL, status: "received" }),
    ).rejects.toThrow(/FORBIDDEN/);
    await expect(agentA.query(api.policies.getActive, { companyId: company.GALIL })).rejects.toThrow(
      /FORBIDDEN/,
    );
  });

  test("cannot read B's request through its own company id", async () => {
    const agentA = await staffUser("agent", ["NOVA"]);
    const reqB = await firstRequestOf("GALIL");
    const doc = await agentA.query(api.requests.get, { companyId: company.NOVA, requestId: reqB });
    expect(doc).toBeNull();
  });

  test("its request list holds only company A", async () => {
    const agentA = await staffUser("agent", ["NOVA"]);
    const list = await agentA.query(api.requests.listByStatus, {
      companyId: company.NOVA,
      status: "received",
    });
    expect(list).toHaveLength(8);
    expect(list.every((r) => r.companyId === company.NOVA)).toBe(true);
  });

  test("gets only company A's policy, with no rule or quote of another company", async () => {
    const agentA = await staffUser("agent", ["NOVA"]);
    const policy = await agentA.query(api.policies.getActive, { companyId: company.NOVA });
    expect(policy?.companyId).toBe(company.NOVA);
    const others = await t.run((ctx) => ctx.db.query("policies").withIndex("by_company_status").collect());
    for (const other of others.filter((p) => p.companyId !== company.NOVA)) {
      expect(policy?.sourceText).not.toContain(other.sourceText);
      for (const c of other.citations) expect(policy?.sourceText).not.toContain(c.quote);
    }
  });
});

describe("tenant isolation: every company", () => {
  test("each agent sees exactly its company's 8 requests, 40 in total", async () => {
    let total = 0;
    for (const code of Object.keys(company)) {
      const agent = await staffUser("agent", [code]);
      const list = await agent.query(api.requests.listByStatus, {
        companyId: company[code],
        status: "received",
      });
      expect(list.every((r) => r.companyId === company[code])).toBe(true);
      total += list.length;
      for (const other of Object.keys(company).filter((c) => c !== code)) {
        await expect(
          agent.query(api.requests.listByStatus, { companyId: company[other], status: "received" }),
        ).rejects.toThrow(/FORBIDDEN/);
      }
    }
    expect(total).toBe(40);
  });
});

describe("tenant isolation: who may call at all", () => {
  test("admin may read any company", async () => {
    const admin = await staffUser("admin", []);
    const reqB = await firstRequestOf("GALIL");
    const doc = await admin.query(api.requests.get, { companyId: company.GALIL, requestId: reqB });
    expect(doc?.companyId).toBe(company.GALIL);
  });

  test("an agent assigned to two companies reads both, and only those", async () => {
    const agent = await staffUser("agent", ["NOVA", "ORAN"]);
    await expect(agent.query(api.policies.getActive, { companyId: company.NOVA })).resolves.not.toBeNull();
    await expect(agent.query(api.policies.getActive, { companyId: company.ORAN })).resolves.not.toBeNull();
    await expect(agent.query(api.policies.getActive, { companyId: company.HELIX })).rejects.toThrow(
      /FORBIDDEN/,
    );
  });

  test("a signed-out caller is rejected", async () => {
    await expect(t.query(api.policies.getActive, { companyId: company.NOVA })).rejects.toThrow(
      /UNAUTHENTICATED/,
    );
  });

  test("a signed-in user with no staff record is rejected", async () => {
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const stranger = await signInAs(t, userId);
    await expect(stranger.query(api.policies.getActive, { companyId: company.NOVA })).rejects.toThrow(
      /FORBIDDEN/,
    );
  });

  test("a forged identity with no real session is rejected", async () => {
    const forged = t.withIdentity({ subject: "not-a-session" });
    await expect(forged.query(api.policies.getActive, { companyId: company.NOVA })).rejects.toThrow(
      /UNAUTHENTICATED/,
    );
  });
});
