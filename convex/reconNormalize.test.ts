// Flow 3, step 1 end to end (spec.md §3.4, issue #49): a raw client report uploaded → the run
// normalizes it (one Batch request per 100 rows) → the lines replace the month's lines of that
// report → matching. Claude is a fake Batches client here: no key, no network, no cost.
import type { Message } from "@anthropic-ai/sdk/resources/messages";
import type { BatchCreateParams, MessageBatchIndividualResponse } from "@anthropic-ai/sdk/resources/messages/batches";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import helixPdf from "../data/reconciliation/raw/helix-expense-report-2026-11.pdf?inline";
import expenseLines from "../data/reconciliation/expense_lines.json";
import travelersJson from "../data/travelers.json";
import { buildRawReports, type ExpenseLineJson } from "../evals/rawReports";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import type { BatchClient } from "./ai/claude";
import type { ReconNormalizeOutput } from "./ai/schemas";
import { MAX_WAIT_MS, POLL_MS } from "./reconAgent";
import { normalizeWith, pollWith } from "./reconNormalize";
import { newTest, signInAs, type TestConvex } from "./test.setup";

const PERIOD = "2026-11";
const MODEL = "claude-opus-5-5";
const USAGE = { input_tokens: 2000, output_tokens: 700, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const RAW = buildRawReports(expenseLines as ExpenseLineJson[], travelersJson);
const rawOf = (code: string) => RAW.find((f) => f.companyCode === code)!;
// The committed HELIX report: a real Excel "Save as PDF" (evals/reportToPdf.ps1)
const HELIX_PDF = {
  companyCode: "HELIX",
  fileName: "helix-expense-report-2026-11.pdf",
  bytes: Uint8Array.from(atob(helixPdf.split(",")[1]), (c) => c.charCodeAt(0)),
};

type Answer = (content: string) => ReconNormalizeOutput["lines"] | { error: string };
type Scheduled = { delay: number; args: Record<string, unknown> };

/** The rows of a request, and the company's expected lines in order: a perfect answer. */
function perfect(content: string): ReconNormalizeOutput["lines"] {
  const code = /<report file="([a-z]+)-/.exec(content)![1].toUpperCase();
  const expected = (expenseLines as ExpenseLineJson[]).filter((l) => l.companyCode === code).sort((a, b) => a.lineNo - b.lineNo);
  const rows = [...content.split("<rows>")[1].matchAll(/<row n="(\d+)">/g)].map((m) => Number(m[1]));
  return expected.map((l, i) => ({
    row: rows[i],
    serviceDate: l.serviceDate,
    amount: l.amount.amount,
    currency: l.amount.currency,
    pnr: l.pnr ?? null,
    travelerRef: l.travelerRef ?? null,
    description: l.description,
  }));
}

/** A fake Batches API: holds the requests, "processing" until `endAfter` checks, then answers each. */
function fakeBatch(answer: Answer, endAfter = 0) {
  const requests: BatchCreateParams["requests"] = [];
  let checks = 0;
  const client: BatchClient = {
    messages: {
      batches: {
        create: async (body) => {
          requests.push(...body.requests);
          return { id: "msgbatch_norm", processing_status: "in_progress" } as never;
        },
        retrieve: async () => {
          checks++;
          return { id: "msgbatch_norm", processing_status: checks > endAfter ? "ended" : "in_progress" } as never;
        },
        results: async () => {
          const items: MessageBatchIndividualResponse[] = requests.map((req) => {
            const out = answer(String(req.params.messages[0].content));
            if ("error" in out) {
              return { custom_id: req.custom_id, result: { type: "errored", error: { type: "error", error: { type: "api_error", message: out.error } } } } as never;
            }
            return {
              custom_id: req.custom_id,
              result: {
                type: "succeeded",
                message: {
                  id: "msg_norm",
                  type: "message",
                  role: "assistant",
                  model: req.params.model,
                  stop_reason: "end_turn",
                  stop_sequence: null,
                  content: [{ type: "text", text: JSON.stringify({ lines: out }), citations: null }],
                  usage: USAGE,
                } as unknown as Message,
              },
            } as never;
          });
          return (async function* () {
            yield* items;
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
let ctx: Pick<ActionCtx, "runQuery" | "runMutation" | "scheduler" | "storage">;

beforeEach(async () => {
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
    storage: {
      // t.run returns Convex values only: the bytes, made a Blob again here
      get: async (id: Id<"_storage">) => {
        const bytes = await t.run(async (c) => (await c.storage.get(id))?.arrayBuffer() ?? null);
        return bytes ? new Blob([bytes]) : null;
      },
    } as unknown as ActionCtx["storage"],
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function accountantOf(code: string) {
  const userId = await t.run(async (c) => {
    const id = await c.db.insert("users", {});
    await c.db.insert("staff", { userId: id, role: "accountant", companyIds: [company[code]], office: "tel_aviv" });
    return id;
  });
  return await signInAs(t, userId);
}

const store = (bytes: Uint8Array) => t.run((c) => c.storage.store(new Blob([bytes as BlobPart])));
const fileExists = (id: Id<"_storage">) => t.run(async (c) => (await c.db.system.get("_storage", id)) !== null);

async function upload(code: string, as: Awaited<ReturnType<typeof accountantOf>>, file = rawOf(code)) {
  const storageId = await store(file.bytes);
  const result = await as.mutation(api.reconciliation.addReport, {
    companyId: company[code],
    period: PERIOD,
    storageId,
    fileName: file.fileName,
  });
  return { storageId, result };
}

/** Upload → start → the run\x27s first step (inline: nothing scheduled by it). */
async function uploadAndStart(code: string) {
  const as = await accountantOf(code);
  const { storageId, result } = await upload(code, as);
  expect(result.ok).toBe(true);
  const runId = await as.mutation(api.reconciliation.start, { companyId: company[code], period: PERIOD });
  const first = await t.mutation(internal.reconRun.runMatching, { runId, inline: true });
  return { as, runId, storageId, first, reportId: (result as { reportId: Id<"expense_reports"> }).reportId };
}

const runOf = (runId: Id<"recon_runs">) => t.run((c) => c.db.get("recon_runs", runId));
const reportOf = (id: Id<"expense_reports">) => t.run((c) => c.db.get("expense_reports", id));
const linesOf = (code: string) =>
  t.run((c) =>
    c.db
      .query("expense_lines")
      .withIndex("by_company_period", (q) => q.eq("companyId", company[code]).eq("period", PERIOD))
      .collect(),
  );

const keyFields = (l: Pick<Doc<"expense_lines">, "lineNo" | "travelerRef" | "pnr" | "serviceDate" | "amount" | "description">) => ({
  lineNo: l.lineNo,
  travelerRef: l.travelerRef,
  pnr: l.pnr,
  serviceDate: l.serviceDate,
  amount: l.amount,
  description: l.description,
});

describe("a run with an uploaded client report", () => {
  test.each(RAW.map((f) => f.companyCode))("%s: normalized to exactly the expected lines, then matched", async (code) => {
    const { runId, storageId, first, reportId } = await uploadAndStart(code);
    expect(first).toEqual({ discrepancies: 0, normalizing: 1 });
    expect((await runOf(runId))?.status).toBe("normalizing");

    const fake = fakeBatch(perfect, 1);
    await normalizeWith(ctx, runId, fake.client);
    expect(fake.requests).toHaveLength(1); // 10-11 rows: one request
    expect(fake.requests[0].custom_id).toBe(`${reportId}_0`);
    expect(fake.requests[0].params.model).toBe(MODEL);
    expect(scheduled).toEqual([{ delay: POLL_MS, args: expect.objectContaining({ runId, batchId: "msgbatch_norm" }) }]);

    await pollWith(ctx, scheduled[0].args as never, fake.client); // still processing
    expect(scheduled).toHaveLength(2);
    await pollWith(ctx, scheduled[1].args as never, fake.client); // ended
    expect((await runOf(runId))?.status).toBe("queued");
    expect(scheduled).toHaveLength(2); // matching is scheduled by the mutation itself, not the shim

    const report = await reportOf(reportId);
    const expected = (expenseLines as ExpenseLineJson[]).filter((l) => l.companyCode === code);
    expect(report).toMatchObject({ status: "normalized", lineCount: expected.length, rejectedRows: [], runId });
    expect(report?.storageId).toBeUndefined();
    expect(await fileExists(storageId)).toBe(false);

    // the seeded lines of that report were replaced, not added to
    const lines = await linesOf(code);
    expect(lines).toHaveLength(expected.length);
    expect(lines.every((l) => l.reportId === reportId && l.sourceFileName === rawOf(code).fileName)).toBe(true);
    expect(lines.map(keyFields).sort((a, b) => a.lineNo - b.lineNo)).toEqual(
      expected.sort((a, b) => a.lineNo - b.lineNo).map((l) => keyFields(l as never)),
    );

    // then matching, on the new lines: the same discrepancies as with the seeded lines
    await t.mutation(internal.reconRun.runMatching, { runId, inline: true });
    const run = await runOf(runId);
    expect(["explaining", "pending_review"]).toContain(run?.status);
    expect(run?.unmatchedExpenseLineIds).toEqual([]);
  });

  test("a PDF report (Hebrew, right to left): normalized to exactly the expected lines", async () => {
    const as = await accountantOf("HELIX");
    const { result, storageId } = await upload("HELIX", as, HELIX_PDF);
    expect(result.ok).toBe(true);
    const runId = await as.mutation(api.reconciliation.start, { companyId: company.HELIX, period: PERIOD });
    await t.mutation(internal.reconRun.runMatching, { runId, inline: true });
    const fake = fakeBatch(perfect);
    await normalizeWith(ctx, runId, fake.client);
    const content = String(fake.requests[0].params.messages[0].content);
    for (const tr of travelersJson.filter((x) => x.companyCode === "HELIX")) expect(content).not.toContain(tr.displayName);
    expect(content).not.toMatch(/4580 ?1234/);

    await pollWith(ctx, scheduled[0].args as never, fake.client);
    const reportId = (result as { reportId: Id<"expense_reports"> }).reportId;
    expect(await reportOf(reportId)).toMatchObject({ status: "normalized", lineCount: 10, rejectedRows: [] });
    expect(await fileExists(storageId)).toBe(false);
    const expected = (expenseLines as ExpenseLineJson[]).filter((l) => l.companyCode === "HELIX");
    expect((await linesOf("HELIX")).map(keyFields).sort((a, b) => a.lineNo - b.lineNo)).toEqual(
      expected.sort((a, b) => a.lineNo - b.lineNo).map((l) => keyFields(l as never)),
    );
  });

  test("what the model receives: TRV codes, no name, no card number; one call logged per request", async () => {
    const { runId } = await uploadAndStart("HELIX");
    const fake = fakeBatch(perfect);
    await normalizeWith(ctx, runId, fake.client);
    const content = String(fake.requests[0].params.messages[0].content);
    for (const tr of travelersJson.filter((x) => x.companyCode === "HELIX")) expect(content).not.toContain(tr.displayName);
    expect(content).toMatch(/TRV-HE\d+/);
    expect(content).not.toMatch(/4580 ?1234/);
    expect(content).toContain("[CARD_REMOVED]");

    await pollWith(ctx, scheduled[0].args as never, fake.client);
    const calls = await t.run((c) =>
      c.db.query("ai_calls").withIndex("by_component_at", (q) => q.eq("component", "reconciliation")).collect(),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ promptVersion: "recon_normalize.v1", validation: "passed", model: MODEL });
  });

  test("a value not in its row → that row is not captured, the others are", async () => {
    const { runId, reportId } = await uploadAndStart("NOVA");
    const fake = fakeBatch((content) => {
      const lines = perfect(content);
      lines[2] = { ...lines[2], amount: lines[2].amount + 100 }; // an invented amount
      return lines;
    });
    await normalizeWith(ctx, runId, fake.client);
    await pollWith(ctx, scheduled[0].args as never, fake.client);
    const report = await reportOf(reportId);
    expect(report?.status).toBe("normalized");
    expect(report?.lineCount).toBe(9);
    expect(report?.rejectedRows).toEqual([{ row: 4, reason: "amount_not_in_row" }]); // header is row 1
    expect((await linesOf("NOVA")).map((l) => l.lineNo).sort((a, b) => a - b)).toEqual([1, 2, 4, 5, 6, 7, 8, 9, 10]);
  });
});

describe("when the normalization fails", () => {
  test("the request errored → the report is failed, the month keeps its lines, the run goes on", async () => {
    const before = await linesOf("GALIL");
    const { runId, reportId, storageId } = await uploadAndStart("GALIL");
    const fake = fakeBatch(() => ({ error: "overloaded" }));
    await normalizeWith(ctx, runId, fake.client);
    await pollWith(ctx, scheduled[0].args as never, fake.client);
    expect(await reportOf(reportId)).toMatchObject({ status: "failed", error: "AI_FAILED" });
    expect(await fileExists(storageId)).toBe(false);
    expect((await linesOf("GALIL")).map((l) => l._id).sort()).toEqual(before.map((l) => l._id).sort());
    expect((await runOf(runId))?.status).toBe("queued");
  });

  test("the batch never ends → failed after the wait limit", async () => {
    const { runId, reportId } = await uploadAndStart("ORAN");
    const fake = fakeBatch(perfect, Number.POSITIVE_INFINITY);
    await normalizeWith(ctx, runId, fake.client);
    vi.setSystemTime(Date.now() + MAX_WAIT_MS + 1);
    await pollWith(ctx, scheduled[0].args as never, fake.client);
    expect(await reportOf(reportId)).toMatchObject({ status: "failed", error: "AI_FAILED" });
    expect((await runOf(runId))?.status).toBe("queued");
  });

  test("not a real Excel file → failed with the reader's code, no request sent", async () => {
    const as = await accountantOf("BLUE");
    const { result } = await upload("BLUE", as, { companyCode: "BLUE", fileName: "blue.xlsx", bytes: new TextEncoder().encode("a,b\n1,2") });
    const runId = await as.mutation(api.reconciliation.start, { companyId: company.BLUE, period: PERIOD });
    await t.mutation(internal.reconRun.runMatching, { runId, inline: true });
    const fake = fakeBatch(perfect);
    await normalizeWith(ctx, runId, fake.client);
    expect(fake.requests).toHaveLength(0);
    expect(await reportOf((result as { reportId: Id<"expense_reports"> }).reportId)).toMatchObject({
      status: "failed",
      error: "UNREADABLE_FILE",
    });
  });

  test("a scanned PDF (no text) → failed SCANNED_PDF, nothing sent to the model", async () => {
    const as = await accountantOf("BLUE");
    const scan = new TextEncoder().encode(
      "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
        "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
    );
    const { result } = await upload("BLUE", as, { companyCode: "BLUE", fileName: "blue-scan.pdf", bytes: scan });
    const runId = await as.mutation(api.reconciliation.start, { companyId: company.BLUE, period: PERIOD });
    await t.mutation(internal.reconRun.runMatching, { runId, inline: true });
    const fake = fakeBatch(perfect);
    await normalizeWith(ctx, runId, fake.client);
    expect(fake.requests).toHaveLength(0);
    expect(await reportOf((result as { reportId: Id<"expense_reports"> }).reportId)).toMatchObject({
      status: "failed",
      error: "SCANNED_PDF",
    });
  });

  test("no model configured → no batch, the report failed, the run goes on (scheduled path)", async () => {
    vi.unstubAllEnvs();
    const as = await accountantOf("HELIX");
    const { result } = await upload("HELIX", as);
    const runId = await as.mutation(api.reconciliation.start, { companyId: company.HELIX, period: PERIOD });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await reportOf((result as { reportId: Id<"expense_reports"> }).reportId)).toMatchObject({ status: "failed" });
    expect((await runOf(runId))?.status).toBe("pending_review");
  });
});

describe("uploading a report", () => {
  test("CSV, Excel and PDF only: anything else is refused and its file deleted", async () => {
    const as = await accountantOf("NOVA");
    const { storageId, result } = await upload("NOVA", as, { companyCode: "NOVA", fileName: "report.docx", bytes: new Uint8Array([1]) });
    expect(result).toEqual({ ok: false, error: "UNSUPPORTED_FILE" });
    expect(await fileExists(storageId)).toBe(false);
  });

  test("over 10MB is refused and deleted", async () => {
    const as = await accountantOf("NOVA");
    const big = { companyCode: "NOVA", fileName: "big.csv", bytes: new Uint8Array(10 * 1024 * 1024 + 1) };
    const { storageId, result } = await upload("NOVA", as, big);
    expect(result).toEqual({ ok: false, error: "FILE_TOO_LARGE" });
    expect(await fileExists(storageId)).toBe(false);
  });

  test("the same report again (any format) replaces the waiting one", async () => {
    const as = await accountantOf("NOVA");
    const first = await upload("NOVA", as);
    const again = await upload("NOVA", as, { ...rawOf("NOVA"), fileName: "NOVA-expense-report-2026-11.csv", bytes: new TextEncoder().encode("a,b") });
    expect(again.result.ok).toBe(true);
    expect(await fileExists(first.storageId)).toBe(false);
    const list = await as.query(api.reconciliation.reports, { companyId: company.NOVA, period: PERIOD });
    expect(list.map((r) => r.fileName)).toEqual(["NOVA-expense-report-2026-11.csv"]);
    expect(list[0]).toMatchObject({ status: "uploaded", rejectedRows: [], error: null });
  });

  test("refused while a run of the month is in progress", async () => {
    const as = await accountantOf("NOVA");
    await as.mutation(api.reconciliation.start, { companyId: company.NOVA, period: PERIOD });
    expect((await upload("NOVA", as)).result).toEqual({ ok: false, error: "RUN_IN_PROGRESS" });
  });

  test("a file already attached to a report cannot be attached again", async () => {
    const as = await accountantOf("NOVA");
    const { storageId } = await upload("NOVA", as);
    await expect(
      as.mutation(api.reconciliation.addReport, { companyId: company.NOVA, period: PERIOD, storageId, fileName: "x.csv" }),
    ).rejects.toThrow(/NOT_FOUND/);
  });

  test("an accountant, a manager or an admin only", async () => {
    const userId = await t.run(async (c) => {
      const id = await c.db.insert("users", {});
      await c.db.insert("staff", { userId: id, role: "agent", companyIds: [company.NOVA], office: "tel_aviv" });
      return id;
    });
    const agent = await signInAs(t, userId);
    await expect(agent.mutation(api.reconciliation.generateUploadUrl, { companyId: company.NOVA })).rejects.toThrow(/FORBIDDEN_ROLE/);
    const storageId = await store(rawOf("NOVA").bytes);
    await expect(
      agent.mutation(api.reconciliation.addReport, { companyId: company.NOVA, period: PERIOD, storageId, fileName: "r.csv" }),
    ).rejects.toThrow(/FORBIDDEN_ROLE/);
  });
});
