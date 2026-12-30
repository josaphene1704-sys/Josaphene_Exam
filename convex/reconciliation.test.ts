// Flow 3 end to end on the synthetic data (spec.md §3.4, §9.4): start → matching → one Batch
// request with every discrepancy → checked explanations → pending_review → the accountant's
// decisions → approval. Claude is a fake Batches client here: no key, no network, no cost.
import type { Message } from "@anthropic-ai/sdk/resources/messages";
import type { BatchCreateParams, MessageBatchIndividualResponse } from "@anthropic-ai/sdk/resources/messages/batches";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import expected from "../data/expected/reconciliation.json";
import expenseJson from "../data/reconciliation/expense_lines.json";
import invoiceJson from "../data/reconciliation/invoices.json";
import tripJson from "../data/reconciliation/trip_lines.json";
import travelerJson from "../data/travelers.json";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import type { BatchClient } from "./ai/claude";
import { costUsd } from "./ai/pricing";
import { totalsByCurrency, type SourceLine } from "./lib/reconReport";
import { MAX_WAIT_MS, POLL_MS, explainWith, pollWith } from "./reconAgent";
import { newTest, signInAs, type TestConvex } from "./test.setup";

const PERIOD = "2026-11";
const MODEL = "claude-opus-5-5";
const USAGE = { input_tokens: 3000, output_tokens: 900, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

type Answer = (keys: string[]) => { key: string; explanation: string }[];
type Scheduled = { delay: number; args: Record<string, unknown> };

/** A fake Batches API: holds the request, "processing" until `endAfter` checks, then answers. */
function fakeBatch(answer: Answer | { error: string }, endAfter = 1) {
  const requests: BatchCreateParams["requests"] = [];
  let checks = 0;
  const client: BatchClient = {
    messages: {
      batches: {
        create: async (body) => {
          requests.push(...body.requests);
          return { id: "msgbatch_test", processing_status: "in_progress" } as never;
        },
        retrieve: async () => {
          checks++;
          return { id: "msgbatch_test", processing_status: checks > endAfter ? "ended" : "in_progress" } as never;
        },
        results: async () => {
          const req = requests[0];
          const content = String(req.params.messages[0].content);
          const keys = [...content.matchAll(/key="(D\d+)"/g)].map((m) => m[1]);
          const item: MessageBatchIndividualResponse =
            "error" in answer
              ? ({ custom_id: req.custom_id, result: { type: "errored", error: { type: "error", error: { type: "api_error", message: answer.error } } } } as never)
              : ({
                  custom_id: req.custom_id,
                  result: {
                    type: "succeeded",
                    message: {
                      id: "msg_test",
                      type: "message",
                      role: "assistant",
                      model: req.params.model,
                      stop_reason: "end_turn",
                      stop_sequence: null,
                      content: [{ type: "text", text: JSON.stringify({ items: answer(keys) }), citations: null }],
                      usage: USAGE,
                    } as unknown as Message,
                  },
                } as never);
          return (async function* () {
            yield item;
          })();
        },
      },
    },
  };
  return { client, requests };
}

let t: TestConvex;
let company: Record<string, Id<"companies">>;
let scheduled: Scheduled[];
let ctx: Pick<ActionCtx, "runQuery" | "runMutation" | "scheduler">;

beforeEach(async () => {
  // Fake timers: the jobs that start() schedules never run by themselves; each test drives them.
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-12-03T05:00:00Z"));
  vi.stubEnv("MODEL_RECONCILIATION", MODEL);
  t = newTest();
  await t.mutation(internal.seed.default, {});
  const rows = await t.run((c) => c.db.query("companies").withIndex("by_code").collect());
  company = Object.fromEntries(rows.map((c) => [c.code, c._id]));
  scheduled = [];
  const query = t.query as (ref: unknown, args: unknown) => Promise<unknown>;
  const mutate = t.mutation as (ref: unknown, args: unknown) => Promise<unknown>;
  ctx = {
    runQuery: ((ref: unknown, args: unknown) => query(ref, args)) as ActionCtx["runQuery"],
    runMutation: ((ref: unknown, args: unknown) => mutate(ref, args)) as ActionCtx["runMutation"],
    scheduler: {
      runAfter: async (delay: number, _fn: unknown, args: Record<string, unknown>) => {
        scheduled.push({ delay, args });
        return "scheduled" as never;
      },
    } as unknown as ActionCtx["scheduler"],
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function staffUser(role: Doc<"staff">["role"], codes: string[]) {
  const userId = await t.run(async (c) => {
    const id = await c.db.insert("users", {});
    await c.db.insert("staff", { userId: id, role, companyIds: codes.map((code) => company[code]), office: "tel_aviv" });
    return id;
  });
  return { userId, as: await signInAs(t, userId) };
}

/** start (as the accountant) → matching. The scheduled jobs are not run: the test drives the Claude side. */
async function startAndMatch(code: string) {
  const { as } = await staffUser("accountant", [code]);
  const runId = await as.mutation(api.reconciliation.start, { companyId: company[code], period: PERIOD });
  await t.mutation(internal.reconRun.runMatching, { runId, inline: true });
  return { runId, accountant: as };
}

const runOf = (runId: Id<"recon_runs">) => t.run((c) => c.db.get("recon_runs", runId));
const discrepanciesOf = (runId: Id<"recon_runs">) =>
  t.run((c) => c.db.query("discrepancies").withIndex("by_company_run").collect()).then((all) => all.filter((d) => d.runId === runId));

/** The run's discrepancies by type, invoice numbers and amount (the client lines are checked in lib/match.test.ts). */
async function storedShape(runId: Id<"recon_runs">) {
  const rows = await discrepanciesOf(runId);
  return await t.run(async (c) =>
    Promise.all(
      rows.map(async (d) => {
        const invoices = await Promise.all(d.invoiceIds.map((id) => c.db.get("invoices", id)));
        return {
          type: d.type,
          invoiceNumbers: invoices.map((i) => i!.invoiceNumber).sort(),
          amountDiff: d.amountDiff,
        };
      }),
    ),
  );
}

describe("a full run of one company", () => {
  test("ends in pending_review with an explanation on every discrepancy (one Batch request)", async () => {
    const { runId } = await startAndMatch("NOVA");
    expect((await runOf(runId))?.status).toBe("explaining");

    // Claude: a good explanation for D1, an invented number for D2, nothing for the rest
    const fake = fakeBatch((keys) => [
      { key: keys[0], explanation: "חשבונית שאין לה נסיעה תואמת. כדאי לבדוק מול הספק." },
      { key: keys[1], explanation: "הפרש של 999,999 ILS." },
    ]);
    await explainWith(ctx, runId, fake.client);
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0].custom_id).toBe(runId);
    expect(fake.requests[0].params.model).toBe(MODEL);
    expect(scheduled).toEqual([{ delay: POLL_MS, args: expect.objectContaining({ runId, batchId: "msgbatch_test" }) }]);
    expect((await runOf(runId))?.batchId).toBe("msgbatch_test");

    // first check: still processing → checked again in a minute
    await pollWith(ctx, scheduled[0].args as never, fake.client);
    expect((await runOf(runId))?.status).toBe("explaining");
    expect(scheduled).toHaveLength(2);

    // second check: ended
    await pollWith(ctx, scheduled[1].args as never, fake.client);
    const run = await runOf(runId);
    expect(run?.status).toBe("pending_review");
    expect(run?.finishedAt).toBeGreaterThan(0);

    const rows = await discrepanciesOf(runId);
    const novaExpected = expected.discrepancies.filter((d) => d.companyCode === "NOVA");
    expect(rows).toHaveLength(novaExpected.length);
    expect(rows.every((d) => d.explanation.trim().length > 0 && d.decision === "pending")).toBe(true);
    expect(rows.map((d) => d.explanationSource)).toEqual(["ai", ...rows.slice(1).map(() => "fixed")]);
    expect(rows[1].explanation).not.toContain("999");

    // logged once, at the batch price, with no prompt or answer stored
    const calls = await t.run((c) => c.db.query("ai_calls").withIndex("by_component_at", (q) => q.eq("component", "reconciliation")).collect());
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ component: "reconciliation", model: MODEL, validation: "passed", promptVersion: "recon_explain.v1" });
    const full = costUsd(MODEL, { inputTokens: 3000, outputTokens: 900, cacheReadTokens: 0, cacheWriteTokens: 0 });
    expect(calls[0].costUsd).toBeCloseTo(full / 2, 10);
  });

  test("the request holds every discrepancy of the run, with TRV codes and no full name", async () => {
    const { runId } = await startAndMatch("GALIL");
    const fake = fakeBatch(() => []);
    await explainWith(ctx, runId, fake.client);
    const content = String(fake.requests[0].params.messages[0].content);
    const rows = await discrepanciesOf(runId);
    expect([...content.matchAll(/<discrepancy key=/g)]).toHaveLength(rows.length);
    expect(content).toMatch(/TRV-GA\d+/);
    const names = await t.run((c) => c.db.query("travelers").withIndex("by_company_ref", (q) => q.eq("companyId", company.GALIL)).collect());
    for (const traveler of names) expect(content).not.toContain(traveler.displayName);
  });

  test("all five companies: the run stores exactly the 16 expected discrepancies", async () => {
    for (const code of Object.keys(company)) {
      const { runId } = await startAndMatch(code);
      const stored = await storedShape(runId);
      const want = expected.discrepancies
        .filter((d) => d.companyCode === code)
        .map((d) => ({
          type: d.type,
          invoiceNumbers: [...(d.invoiceNumbers ?? [])].sort(),
          amountDiff: d.amountDiff ?? undefined,
        }));
      const order = (x: { type: string; invoiceNumbers: string[] }) => `${x.type}|${x.invoiceNumbers.join(",")}`;
      expect(stored.sort((a, b) => order(a).localeCompare(order(b)))).toEqual(
        want.sort((a, b) => order(a).localeCompare(order(b))),
      );
    }
  });

  test("the run keeps the suggested matches and its stats", async () => {
    const { runId } = await startAndMatch("GALIL");
    const run = await runOf(runId);
    expect(run?.suggestedMatches).toHaveLength(1);
    expect(run?.stats?.discrepancies).toBe(expected.discrepancies.filter((d) => d.companyCode === "GALIL").length);
    expect(run?.unmatchedExpenseLineIds).toEqual([]);
  });
});

describe("when Claude gives no usable answer", () => {
  test("the batch request errored → every discrepancy gets the fixed text, and the run goes on", async () => {
    const { runId } = await startAndMatch("ORAN");
    const fake = fakeBatch({ error: "overloaded" }, 0);
    await explainWith(ctx, runId, fake.client);
    await pollWith(ctx, scheduled[0].args as never, fake.client);
    expect((await runOf(runId))?.status).toBe("pending_review");
    const rows = await discrepanciesOf(runId);
    expect(rows.every((d) => d.explanationSource === "fixed" && d.explanation.length > 0)).toBe(true);
    const calls = await t.run((c) => c.db.query("ai_calls").withIndex("by_component_at", (q) => q.eq("component", "reconciliation")).collect());
    expect(calls[0]).toMatchObject({ validation: "failed", stopReason: "batch_errored", costUsd: 0 });
  });

  test("the batch never ends → the fixed text after the wait limit", async () => {
    const { runId } = await startAndMatch("BLUE");
    const fake = fakeBatch(() => [], Number.POSITIVE_INFINITY);
    await explainWith(ctx, runId, fake.client);
    vi.setSystemTime(Date.now() + MAX_WAIT_MS + 1);
    await pollWith(ctx, scheduled[0].args as never, fake.client);
    expect((await runOf(runId))?.status).toBe("pending_review");
    expect((await discrepanciesOf(runId)).every((d) => d.explanationSource === "fixed")).toBe(true);
  });

  test("no model configured → no batch is sent, the fixed text at once (the scheduled path)", async () => {
    vi.unstubAllEnvs();
    const { as } = await staffUser("accountant", ["HELIX"]);
    const runId = await as.mutation(api.reconciliation.start, { companyId: company.HELIX, period: PERIOD });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const run = await runOf(runId);
    expect(run?.status).toBe("pending_review");
    expect(run?.batchId).toBeUndefined();
    expect((await discrepanciesOf(runId)).every((d) => d.explanationSource === "fixed")).toBe(true);
  });
});

describe("start", () => {
  test("only an accountant, a manager or an admin", async () => {
    const { as } = await staffUser("agent", ["NOVA"]);
    await expect(as.mutation(api.reconciliation.start, { companyId: company.NOVA, period: PERIOD })).rejects.toThrow(
      /FORBIDDEN_ROLE/,
    );
    const { as: manager } = await staffUser("manager", ["NOVA"]);
    await expect(manager.mutation(api.reconciliation.start, { companyId: company.NOVA, period: PERIOD })).resolves.toBeDefined();
  });

  test("a month as yyyy-mm only", async () => {
    const { as } = await staffUser("accountant", ["NOVA"]);
    await expect(as.mutation(api.reconciliation.start, { companyId: company.NOVA, period: "11/2026" })).rejects.toThrow(
      /INVALID_PERIOD/,
    );
  });

  test("not twice while a run of that month is in progress", async () => {
    const { as } = await staffUser("accountant", ["NOVA"]);
    await as.mutation(api.reconciliation.start, { companyId: company.NOVA, period: PERIOD });
    await expect(as.mutation(api.reconciliation.start, { companyId: company.NOVA, period: PERIOD })).rejects.toThrow(
      /RUN_IN_PROGRESS/,
    );
  });
});

describe("review and approval (human only)", () => {
  async function pendingRun(code: string) {
    const { runId, accountant } = await startAndMatch(code);
    const fake = fakeBatch({ error: "x" }, 0);
    await explainWith(ctx, runId, fake.client);
    await pollWith(ctx, scheduled.at(-1)!.args as never, fake.client);
    expect((await runOf(runId))?.status).toBe("pending_review");
    return { runId, accountant, rows: await discrepanciesOf(runId) };
  }

  test("approval waits for a decision on every discrepancy, then the run is approved", async () => {
    const { runId, accountant, rows } = await pendingRun("NOVA");
    const companyId = company.NOVA;
    await expect(accountant.mutation(api.reconciliation.approve, { companyId, runId })).rejects.toThrow(
      /UNDECIDED_DISCREPANCIES/,
    );
    for (const d of rows) {
      await accountant.mutation(api.reconciliation.decide, { companyId, discrepancyId: d._id, decision: "to_fix" });
    }
    await accountant.mutation(api.reconciliation.approve, { companyId, runId });
    const run = await runOf(runId);
    expect(run?.status).toBe("approved");
    expect(run?.approvedBy).toBeDefined();
    const after = await discrepanciesOf(runId);
    expect(after.every((d) => d.decision === "to_fix" && d.decidedBy === run?.approvedBy)).toBe(true);

    // after approval: no more decisions, and no new run of that month
    await expect(
      accountant.mutation(api.reconciliation.decide, { companyId, discrepancyId: rows[0]._id, decision: "confirmed" }),
    ).rejects.toThrow(/NOT_PENDING_REVIEW/);
    await expect(accountant.mutation(api.reconciliation.start, { companyId, period: PERIOD })).rejects.toThrow(
      /RUN_ALREADY_APPROVED/,
    );
    const actions = await t.run((c) => c.db.query("audit_logs").withIndex("by_company_at", (q) => q.eq("companyId", company.NOVA)).collect());
    expect(actions.filter((a) => a.action === "recon.decide")).toHaveLength(rows.length);
    expect(actions.filter((a) => a.action === "recon.approve")).toHaveLength(1);
  });

  test("no decision before the explanations are in", async () => {
    const { runId, accountant } = await startAndMatch("NOVA");
    const [first] = await discrepanciesOf(runId);
    await expect(
      accountant.mutation(api.reconciliation.decide, { companyId: company.NOVA, discrepancyId: first._id, decision: "confirmed" }),
    ).rejects.toThrow(/NOT_PENDING_REVIEW/);
  });

  test("the accountant sees the run and its discrepancies", async () => {
    const { accountant, rows } = await pendingRun("BLUE");
    const view = await accountant.query(api.reconciliation.latestRun, { companyId: company.BLUE, period: PERIOD });
    expect(view?.run.status).toBe("pending_review");
    expect(view?.discrepancies.map((d) => d._id)).toEqual(rows.map((d) => d._id));
  });
});

describe("the monthly cron", () => {
  test("on the 3rd: a run of the month that ended for every company, skipping one already running", async () => {
    const { as } = await staffUser("accountant", ["NOVA"]);
    await as.mutation(api.reconciliation.start, { companyId: company.NOVA, period: PERIOD });
    const result = await t.mutation(internal.reconRun.monthly, {});
    expect(result).toEqual({ period: PERIOD, started: Object.keys(company).length - 1 });
    const runs = await t.run((c) => c.db.query("recon_runs").withIndex("by_company_period").collect());
    expect(runs).toHaveLength(Object.keys(company).length);
    expect(runs.filter((r) => r.startedBy === undefined)).toHaveLength(Object.keys(company).length - 1);
    expect(runs.every((r) => r.period === PERIOD && r.status === "queued")).toBe(true);
  });
});

describe("the review screen and the report to the client (#50)", () => {
  /** A run of `code` in pending_review (fixed explanations), as the accountant sees it. */
  async function reviewRun(code: string) {
    const { runId, accountant } = await startAndMatch(code);
    const fake = fakeBatch({ error: "x" }, 0);
    await explainWith(ctx, runId, fake.client);
    await pollWith(ctx, scheduled.at(-1)!.args as never, fake.client);
    const companyId = company[code];
    const detail = await accountant.query(api.reconciliation.runDetail, { companyId, runId });
    return { runId, accountant, companyId, detail };
  }

  /** The source line as the seed file has it: same amount, date, reference and the traveler's real name. */
  function expectFromSource(code: string, l: SourceLine) {
    const name = (ref?: string) => travelerJson.find((t) => t.companyCode === code && t.travelerRef === ref)?.displayName ?? ref ?? null;
    const src =
      l.source === "invoice"
        ? invoiceJson.find((r) => r.companyCode === code && r.invoiceNumber === l.ref)
        : l.source === "expense"
          ? expenseJson.find((r) => r.companyCode === code && `${r.sourceFileName} · ${r.lineNo}` === l.ref)
          : tripJson.find((r) => r.companyCode === code && r.pnr === l.pnr && r.serviceDate === l.date);
    expect(src, `${code} ${l.source} ${l.ref}`).toBeDefined();
    expect(l.amount).toEqual(src!.amount);
    expect(l.date).toBe(src!.serviceDate);
    expect(l.travelerName).toBe(name(src!.travelerRef));
  }

  test("every discrepancy comes with its source lines, as in the source files, with real names", async () => {
    for (const code of Object.keys(company)) {
      const { detail } = await reviewRun(code);
      const want = expected.discrepancies.filter((d) => d.companyCode === code);
      expect(detail.items).toHaveLength(want.length);
      expect(detail.pending).toBe(want.length);
      for (const item of detail.items) {
        const lines = [item.trip, ...item.invoices, item.expense].filter((l): l is SourceLine => l !== null);
        expect(lines.length).toBeGreaterThan(0);
        for (const l of lines) expectFromSource(code, l);
        expect(item.explanation.length).toBeGreaterThan(0);
        expect(item.explanation).not.toMatch(/TRV-[A-Z]{2}\d+/);
      }
      for (const l of detail.unmatched) expectFromSource(code, l);
    }
  });

  test("the suggested match shows the invoice next to the client line", async () => {
    const { detail } = await reviewRun("GALIL");
    const want = expected.suggestedMatches.filter((s) => s.companyCode === "GALIL");
    expect(detail.suggested).toHaveLength(want.length);
    expect(detail.suggested[0].invoice?.ref).toBe(want[0].invoiceNumber);
    expect(detail.suggested[0].expense?.ref).toBe(`${want[0].expenseLine.sourceFileName} · ${want[0].expenseLine.lineNo}`);
  });

  test("runs: the company's runs, newest month first", async () => {
    const { as } = await staffUser("accountant", ["NOVA"]);
    await as.mutation(api.reconciliation.start, { companyId: company.NOVA, period: "2026-10" });
    await as.mutation(api.reconciliation.start, { companyId: company.NOVA, period: "2026-11" });
    const list = await as.query(api.reconciliation.runs, { companyId: company.NOVA });
    expect(list.map((r) => [r.period, r.status])).toEqual([
      ["2026-11", "queued"],
      ["2026-10", "queued"],
    ]);
  });

  test("the report is refused before approval, then built from the stored lines without not_relevant", async () => {
    const { runId, accountant, companyId, detail } = await reviewRun("NOVA");
    await expect(accountant.mutation(api.reconciliation.exportReport, { companyId, runId, format: "excel" })).rejects.toThrow(
      /NOT_APPROVED/,
    );
    const [skipped, ...kept] = detail.items;
    await accountant.mutation(api.reconciliation.decide, { companyId, discrepancyId: skipped._id, decision: "not_relevant" });
    for (const [i, d] of kept.entries()) {
      await accountant.mutation(api.reconciliation.decide, { companyId, discrepancyId: d._id, decision: i % 2 ? "to_fix" : "confirmed" });
    }
    await accountant.mutation(api.reconciliation.approve, { companyId, runId });

    const report = await accountant.mutation(api.reconciliation.exportReport, { companyId, runId, format: "excel" });
    expect(report.period).toBe(PERIOD);
    expect(report.rows).toHaveLength(kept.length);
    expect(report.decisions.not_relevant).toBe(1);
    expect(report.decisions.confirmed + report.decisions.to_fix).toBe(kept.length);
    // the totals are the invoices of the kept discrepancies, as in invoices.json (spec §9.4)
    const keptInvoices = kept.flatMap((d) => d.invoices.map((l) => invoiceJson.find((r) => r.invoiceNumber === l.ref)!.amount));
    expect(report.totals.invoices).toEqual(totalsByCurrency(keptInvoices));
    const types = (rows: { type: string }[]) => rows.map((r) => r.type).sort();
    expect(types(report.rows)).toEqual(types(kept));

    const actions = await t.run((c) => c.db.query("audit_logs").withIndex("by_company_at", (q) => q.eq("companyId", companyId)).collect());
    const exports = actions.filter((a) => a.action === "recon.export");
    expect(exports).toHaveLength(1);
    expect(JSON.parse(exports[0].details ?? "{}")).toEqual({ format: "excel", rows: kept.length });
  });

  test("no report while the run is still in progress", async () => {
    const { runId, accountant } = await startAndMatch("ORAN");
    expect((await runOf(runId))?.status).toBe("explaining");
    await expect(
      accountant.mutation(api.reconciliation.exportReport, { companyId: company.ORAN, runId, format: "pdf" }),
    ).rejects.toThrow(/NOT_APPROVED/);
  });

  test("marked as sent only after approval, once; the report can still be exported", async () => {
    const { runId, accountant, companyId, detail } = await reviewRun("BLUE");
    await expect(accountant.mutation(api.reconciliation.markSent, { companyId, runId })).rejects.toThrow(/NOT_APPROVED/);
    for (const d of detail.items) {
      await accountant.mutation(api.reconciliation.decide, { companyId, discrepancyId: d._id, decision: "confirmed" });
    }
    await accountant.mutation(api.reconciliation.approve, { companyId, runId });
    await accountant.mutation(api.reconciliation.markSent, { companyId, runId });
    const run = await runOf(runId);
    expect(run?.status).toBe("sent");
    expect(run?.sentAt).toBeGreaterThan(0);
    expect(run?.sentBy).toBe(run?.approvedBy);
    await expect(accountant.mutation(api.reconciliation.markSent, { companyId, runId })).rejects.toThrow(/ALREADY_SENT/);
    const report = await accountant.mutation(api.reconciliation.exportReport, { companyId, runId, format: "pdf" });
    expect(report.rows).toHaveLength(detail.items.length);
    const actions = await t.run((c) => c.db.query("audit_logs").withIndex("by_company_at", (q) => q.eq("companyId", companyId)).collect());
    expect(actions.filter((a) => a.action === "recon.sent")).toHaveLength(1);
  });

  test("only an accountant, a manager or an admin sees, exports or marks a run", async () => {
    const { runId, companyId } = await reviewRun("HELIX");
    for (const role of ["agent", "on_call"] as const) {
      const { as } = await staffUser(role, ["HELIX"]);
      await expect(as.query(api.reconciliation.runs, { companyId })).rejects.toThrow(/FORBIDDEN_ROLE/);
      await expect(as.query(api.reconciliation.runDetail, { companyId, runId })).rejects.toThrow(/FORBIDDEN_ROLE/);
      await expect(as.mutation(api.reconciliation.exportReport, { companyId, runId, format: "excel" })).rejects.toThrow(/FORBIDDEN_ROLE/);
      await expect(as.mutation(api.reconciliation.markSent, { companyId, runId })).rejects.toThrow(/FORBIDDEN_ROLE/);
    }
  });
});

describe("starting a month again (#54, ADR-33)", () => {
  /** start → matching → fixed explanations → pending_review, as `accountant`. */
  async function toReview(code: string, accountant?: Awaited<ReturnType<typeof staffUser>>["as"]) {
    const as = accountant ?? (await staffUser("accountant", [code])).as;
    const runId = await as.mutation(api.reconciliation.start, { companyId: company[code], period: PERIOD });
    await t.mutation(internal.reconRun.runMatching, { runId, inline: true });
    const fake = fakeBatch({ error: "x" }, 0);
    await explainWith(ctx, runId, fake.client);
    await pollWith(ctx, scheduled.at(-1)!.args as never, fake.client);
    expect((await runOf(runId))?.status).toBe("pending_review");
    return { runId, as };
  }

  test("a person's new run replaces the run waiting for review: nothing can be decided, approved or exported on it", async () => {
    const companyId = company.NOVA;
    const { runId: oldId, as } = await toReview("NOVA");
    const [first] = await discrepanciesOf(oldId);
    await as.mutation(api.reconciliation.decide, { companyId, discrepancyId: first._id, decision: "confirmed" });

    const newId = await as.mutation(api.reconciliation.start, { companyId, period: PERIOD });
    const old = await runOf(oldId);
    expect(old).toMatchObject({ status: "superseded", supersededBy: newId });
    expect(old?.supersededAt).toBeGreaterThan(0);
    expect((await runOf(newId))?.status).toBe("queued");

    await expect(as.mutation(api.reconciliation.decide, { companyId, discrepancyId: first._id, decision: "to_fix" })).rejects.toThrow(
      /NOT_PENDING_REVIEW/,
    );
    await expect(as.mutation(api.reconciliation.approve, { companyId, runId: oldId })).rejects.toThrow(/NOT_PENDING_REVIEW/);
    await expect(as.mutation(api.reconciliation.exportReport, { companyId, runId: oldId, format: "excel" })).rejects.toThrow(
      /NOT_APPROVED/,
    );
    await expect(as.mutation(api.reconciliation.markSent, { companyId, runId: oldId })).rejects.toThrow(/NOT_APPROVED/);

    // the screen opens the new run: the latest of the month comes first
    const list = await as.query(api.reconciliation.runs, { companyId });
    expect(list.map((r) => [r._id, r.status])).toEqual([
      [newId, "queued"],
      [oldId, "superseded"],
    ]);
    const actions = await t.run((c) => c.db.query("audit_logs").withIndex("by_company_at", (q) => q.eq("companyId", companyId)).collect());
    const replaced = actions.filter((a) => a.action === "recon.superseded");
    expect(replaced).toHaveLength(1);
    expect(replaced[0]).toMatchObject({ entityId: oldId, actorType: "user" });
  });

  test("a month ends with one approved run at most", async () => {
    const companyId = company.GALIL;
    const { runId: oldId, as } = await toReview("GALIL");
    const { runId: newId } = await toReview("GALIL", as);
    for (const d of await discrepanciesOf(newId)) {
      await as.mutation(api.reconciliation.decide, { companyId, discrepancyId: d._id, decision: "confirmed" });
    }
    await as.mutation(api.reconciliation.approve, { companyId, runId: newId });
    await expect(as.mutation(api.reconciliation.approve, { companyId, runId: oldId })).rejects.toThrow(/NOT_PENDING_REVIEW/);
    await expect(as.mutation(api.reconciliation.start, { companyId, period: PERIOD })).rejects.toThrow(/RUN_ALREADY_APPROVED/);
    const runs = await t.run((c) =>
      c.db.query("recon_runs").withIndex("by_company_period", (q) => q.eq("companyId", companyId).eq("period", PERIOD)).collect(),
    );
    expect(runs.map((r) => r.status).sort()).toEqual(["approved", "superseded"]);
  });

  test("the monthly cron never replaces a run waiting for review: it skips that company", async () => {
    const { runId } = await toReview("NOVA");
    const result = await t.mutation(internal.reconRun.monthly, {});
    expect(result).toEqual({ period: PERIOD, started: Object.keys(company).length - 1 });
    expect((await runOf(runId))?.status).toBe("pending_review");
    const novaRuns = await t.run((c) =>
      c.db.query("recon_runs").withIndex("by_company_period", (q) => q.eq("companyId", company.NOVA).eq("period", PERIOD)).collect(),
    );
    expect(novaRuns).toHaveLength(1);
  });
});
