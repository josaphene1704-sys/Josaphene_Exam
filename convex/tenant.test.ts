// Multi-tenant isolation test (architecture.md §3.3, layer 8).
// REQUIRED: a failure here blocks every merge (practice.md §5.1).
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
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

describe("tenant isolation: catalog and negotiated rates", () => {
  const search = (
    code: string,
    destination: string,
    departDate: string,
    returnDate: string,
  ) =>
    t.query(internal.candidates.searchForRequest, {
      companyId: company[code],
      origin: "TLV",
      destination,
      departDate,
      returnDate,
      needsHotel: true,
      travelers: 1,
      requestDate: "2026-12-15",
    });
  const items = (r: Awaited<ReturnType<typeof search>>) =>
    r.status === "ok"
      ? r.candidates.flatMap((c) =>
          [c.outbound, c.inbound, c.hotel].filter((x) => x !== undefined),
        )
      : [];

  test("a NOVA search gets NOVA's negotiated London rate; a GALIL search never does", async () => {
    const nova = items(await search("NOVA", "LON", "2027-01-11", "2027-01-14"));
    const galil = items(
      await search("GALIL", "LON", "2027-01-11", "2027-01-14"),
    );
    expect(nova.map((i) => i.externalRef)).toContain("HT-CORP-NOVA-01");
    expect(galil.map((i) => i.externalRef)).not.toContain("HT-CORP-NOVA-01");
  });

  test("no company ever receives another company's catalog item, on any searched route", async () => {
    const routes: [string, string, string][] = [
      ["LON", "2027-01-11", "2027-01-14"],
      ["PAR", "2027-01-17", "2027-01-20"],
      ["BOS", "2027-01-31", "2027-02-05"],
    ];
    for (const code of Object.keys(company)) {
      for (const [dest, out, back] of routes) {
        const result = await search(code, dest, out, back);
        expect(result.status).toBe("ok");
        for (const item of items(result)) {
          expect(
            item.companyId === undefined || item.companyId === company[code],
          ).toBe(true);
        }
      }
    }
  });

  test("each company's candidates are scored with its own policy", async () => {
    const result = await search("ORAN", "PAR", "2027-01-17", "2027-01-20");
    const oranPolicy = await t.run((ctx) =>
      ctx.db.get("companies", company.ORAN),
    );
    expect(result.status === "ok" && result.policyId).toBe(
      oranPolicy?.activePolicyId,
    );
  });
});

describe("tenant isolation: reconciliation (component 3)", () => {
  // The jobs start() schedules stay queued: each test runs the steps itself
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A run of `code` in pending_review, with the code's fixed explanations. */
  async function pendingRun(code: string) {
    const admin = await staffUser("admin", []);
    const runId = await admin.mutation(api.reconciliation.start, { companyId: company[code], period: "2026-11" });
    await t.mutation(internal.reconRun.runMatching, { runId, inline: true });
    const input = await t.query(internal.reconRun.explainInput, { runId });
    await t.mutation(internal.reconRun.recordExplanations, {
      runId,
      explanations: (input?.items ?? []).map((i) => ({ discrepancyId: i.discrepancyId, explanation: "הסבר", source: "fixed" as const })),
    });
    const rows = await t.run((ctx) =>
      ctx.db.query("discrepancies").withIndex("by_company_run", (q) => q.eq("companyId", company[code]).eq("runId", runId)).collect(),
    );
    return { runId, rows };
  }

  test("an accountant of company A cannot start, read, decide or approve for company B", async () => {
    const accountantA = await staffUser("accountant", ["NOVA"]);
    const b = await pendingRun("GALIL");
    const GALIL = company.GALIL;
    await expect(accountantA.mutation(api.reconciliation.start, { companyId: GALIL, period: "2026-10" })).rejects.toThrow(/FORBIDDEN/);
    await expect(accountantA.query(api.reconciliation.latestRun, { companyId: GALIL, period: "2026-11" })).rejects.toThrow(/FORBIDDEN/);
    await expect(
      accountantA.mutation(api.reconciliation.decide, { companyId: GALIL, discrepancyId: b.rows[0]._id, decision: "confirmed" }),
    ).rejects.toThrow(/FORBIDDEN/);
    await expect(accountantA.mutation(api.reconciliation.approve, { companyId: GALIL, runId: b.runId })).rejects.toThrow(/FORBIDDEN/);
  });

  test("the review screen: company A cannot list, read, export or mark company B's run", async () => {
    const accountantA = await staffUser("accountant", ["NOVA"]);
    const b = await pendingRun("GALIL");
    const { GALIL, NOVA } = company;
    await expect(accountantA.query(api.reconciliation.runs, { companyId: GALIL })).rejects.toThrow(/FORBIDDEN/);
    await expect(accountantA.query(api.reconciliation.runDetail, { companyId: GALIL, runId: b.runId })).rejects.toThrow(/FORBIDDEN/);
    await expect(accountantA.mutation(api.reconciliation.exportReport, { companyId: GALIL, runId: b.runId, format: "excel" })).rejects.toThrow(/FORBIDDEN/);
    await expect(accountantA.mutation(api.reconciliation.markSent, { companyId: GALIL, runId: b.runId })).rejects.toThrow(/FORBIDDEN/);
    // through A's own company id, B's run is not found
    await expect(accountantA.query(api.reconciliation.runDetail, { companyId: NOVA, runId: b.runId })).rejects.toThrow(/NOT_FOUND/);
    await expect(accountantA.mutation(api.reconciliation.exportReport, { companyId: NOVA, runId: b.runId, format: "pdf" })).rejects.toThrow(/NOT_FOUND/);
    await expect(accountantA.mutation(api.reconciliation.markSent, { companyId: NOVA, runId: b.runId })).rejects.toThrow(/NOT_FOUND/);
    expect(await accountantA.query(api.reconciliation.runs, { companyId: NOVA })).toEqual([]);
  });

  test("company B's run and discrepancies read as not found through company A's id", async () => {
    const accountantA = await staffUser("accountant", ["NOVA"]);
    const b = await pendingRun("GALIL");
    const NOVA = company.NOVA;
    await expect(
      accountantA.mutation(api.reconciliation.decide, { companyId: NOVA, discrepancyId: b.rows[0]._id, decision: "confirmed" }),
    ).rejects.toThrow(/NOT_FOUND/);
    await expect(accountantA.mutation(api.reconciliation.approve, { companyId: NOVA, runId: b.runId })).rejects.toThrow(/NOT_FOUND/);
    const after = await t.run((ctx) => ctx.db.get("discrepancies", b.rows[0]._id));
    expect(after?.decision).toBe("pending");
  });

  test("client reports: company A cannot upload for, list, or take over a file of company B", async () => {
    const accountantA = await staffUser("accountant", ["NOVA"]);
    const accountantB = await staffUser("accountant", ["GALIL"]);
    const GALIL = company.GALIL;
    const NOVA = company.NOVA;
    const storeFile = () => t.run((ctx) => ctx.storage.store(new Blob(["Date,Amount\n1/11/2026,10"])));

    const fileB = await storeFile();
    const added = await accountantB.mutation(api.reconciliation.addReport, { companyId: GALIL, period: "2026-11", storageId: fileB, fileName: "galil.csv" });
    expect(added.ok).toBe(true);

    await expect(accountantA.mutation(api.reconciliation.generateUploadUrl, { companyId: GALIL })).rejects.toThrow(/FORBIDDEN/);
    await expect(accountantA.query(api.reconciliation.reports, { companyId: GALIL, period: "2026-11" })).rejects.toThrow(/FORBIDDEN/);
    await expect(
      accountantA.mutation(api.reconciliation.addReport, { companyId: GALIL, period: "2026-11", storageId: await storeFile(), fileName: "a.csv" }),
    ).rejects.toThrow(/FORBIDDEN/);
    // B's file, already attached to B's report, cannot become A's report
    await expect(
      accountantA.mutation(api.reconciliation.addReport, { companyId: NOVA, period: "2026-11", storageId: fileB, fileName: "a.csv" }),
    ).rejects.toThrow(/NOT_FOUND/);
    expect(await accountantA.query(api.reconciliation.reports, { companyId: NOVA, period: "2026-11" })).toEqual([]);
    const listB = await accountantB.query(api.reconciliation.reports, { companyId: GALIL, period: "2026-11" });
    expect(listB.map((r) => r.fileName)).toEqual(["galil.csv"]);
  });

  test("each company's run holds only its own lines", async () => {
    const accountant = await staffUser("accountant", Object.keys(company));
    for (const code of Object.keys(company)) {
      await pendingRun(code);
      const view = await accountant.query(api.reconciliation.latestRun, { companyId: company[code], period: "2026-11" });
      expect(view?.run.companyId).toBe(company[code]);
      expect(view?.discrepancies.every((d) => d.companyId === company[code])).toBe(true);
      const owners = await t.run(async (ctx) => {
        const docs = [];
        for (const d of view!.discrepancies) {
          if (d.tripLineId) docs.push(await ctx.db.get("trip_lines", d.tripLineId));
          if (d.expenseLineId) docs.push(await ctx.db.get("expense_lines", d.expenseLineId));
          for (const id of d.invoiceIds) docs.push(await ctx.db.get("invoices", id));
        }
        return docs.map((doc) => doc?.companyId);
      });
      expect(owners.length).toBeGreaterThan(0);
      expect(owners.every((o) => o === company[code])).toBe(true);
    }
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
