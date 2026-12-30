// ADR-11: no AI flow, scheduled job or internal function may set a proposal or a request to
// approved / sent. Only the agent's tenant mutations in convex/proposals.ts can.
// Two checks: a scan of every write in the source, and the runtime guards of the internal functions.
import { beforeEach, describe, expect, test } from "vitest";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { newTest, type TestConvex } from "./test.setup";

const sources = import.meta.glob(["./**/*.ts", "!./**/*.test.ts", "!./**/*.d.ts", "!./_generated/**"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** The full text of a call that starts at `start` (the index of its opening parenthesis). */
function callText(source: string, start: number): string {
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    if (source[i] === "(") depth++;
    if (source[i] === ")" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error("Unbalanced call");
}

type Write = { file: string; table: string | null; text: string };

function allWrites(): Write[] {
  const writes: Write[] = [];
  for (const [file, source] of Object.entries(sources)) {
    for (const m of source.matchAll(/ctx\.db\.(?:insert|patch|replace)\(/g)) {
      const text = callText(source, m.index + m[0].length - 1);
      const table = /^\(\s*"(\w+)"/.exec(text)?.[1] ?? null;
      writes.push({ file, table, text });
    }
  }
  return writes;
}

const GATED_TABLES = ["proposals", "travel_requests"];

describe("source scan (ADR-11)", () => {
  test("the scan sees the source files and their writes", () => {
    expect(Object.keys(sources)).toEqual(expect.arrayContaining(["./proposals.ts", "./requests.ts", "./proposalStore.ts"]));
    expect(allWrites().filter((w) => w.table === "proposals").length).toBeGreaterThan(0);
  });

  test("every write names its table, so none can reach a gated table unseen", () => {
    const dynamic = allWrites().filter((w) => w.table === null);
    expect(dynamic.map((w) => `${w.file}: ${w.text.slice(0, 60)}`)).toEqual([]);
  });

  test("outside proposals.ts, no write to a proposal or a request contains approved / sent", () => {
    const offending = allWrites().filter(
      (w) => w.file !== "./proposals.ts" && GATED_TABLES.includes(w.table ?? "") && /"(approved|sent)"/.test(w.text),
    );
    expect(offending.map((w) => `${w.file}: ${w.text.slice(0, 80)}`)).toEqual([]);
  });

  test("proposals.ts has no internal function and does not run in Node", () => {
    const source = sources["./proposals.ts"];
    expect(source).not.toMatch(/internal(Mutation|Action|Query)\b/);
    expect(source).not.toMatch(/"use node"/);
    // every exported function goes through the tenant wrappers (role and company checks)
    for (const m of source.matchAll(/export const (\w+) = (\w+)\(/g)) {
      expect([m[1], m[2]]).toEqual([m[1], expect.stringMatching(/^tenant(Mutation|Query)$/)]);
    }
  });

  test("sent is set only by the agent's WhatsApp button in proposals.ts (ADR-23)", () => {
    const writesSent = allWrites().filter((w) => GATED_TABLES.includes(w.table ?? "") && /"sent"/.test(w.text));
    expect(writesSent.length).toBeGreaterThan(0);
    expect([...new Set(writesSent.map((w) => w.file))]).toEqual(["./proposals.ts"]);
    // in proposals.ts, only inside sendWhatsApp (the last function in the file)
    const source = sources["./proposals.ts"];
    const start = source.indexOf("export const sendWhatsApp");
    expect(start).toBeGreaterThan(-1);
    for (const w of writesSent) expect(source.indexOf(w.text)).toBeGreaterThan(start);
  });
});

// Component 2: the night assistant only explains and opens tickets (spec.md §3.3, §9.3).
describe("source scan: the night assistant (component 2)", () => {
  test("nothing but the seed writes bookings: no code path changes or cancels a booking", () => {
    const writers = allWrites().filter((w) => w.table === "bookings").map((w) => w.file);
    expect([...new Set(writers)]).toEqual(["./seed.ts"]);
    for (const [file, source] of Object.entries(sources)) {
      if (file === "./seed.ts") continue;
      expect(source, file).not.toMatch(/ctx\.db\.delete\(\s*"bookings"/);
    }
  });

  test("the bot opens tickets only as open: in_progress / resolved are the on-call agent's", () => {
    const botFiles = ["./nightAssistant.ts", "./nightAgent.ts"];
    const ticketWrites = allWrites().filter((w) => botFiles.includes(w.file) && w.table === "change_tickets");
    expect(ticketWrites.length).toBeGreaterThan(0);
    for (const w of ticketWrites) expect(w.text, w.file).not.toMatch(/"(in_progress|resolved)"/);
  });

  test("in_progress / resolved are written only by the on-call agent's buttons in changeTickets.ts", () => {
    const writers = allWrites().filter((w) => w.table === "change_tickets" && /"(in_progress|resolved)"/.test(w.text));
    expect(writers.length).toBeGreaterThan(0);
    expect([...new Set(writers.map((w) => w.file))]).toEqual(["./changeTickets.ts"]);
    // and changeTickets.ts is tenant functions only (role + company checks), never internal or Node
    const source = sources["./changeTickets.ts"];
    expect(source).not.toMatch(/internal(Mutation|Action|Query)\b/);
    expect(source).not.toMatch(/"use node"/);
    for (const m of source.matchAll(/export const (\w+) = (\w+)\(/g)) {
      expect([m[1], m[2]]).toEqual([m[1], expect.stringMatching(/^tenant(Mutation|Query)$/)]);
    }
  });

  test("the console's night chat (nightConsole.ts) is tenant functions only and never writes a ticket", () => {
    const source = sources["./nightConsole.ts"];
    expect(source).toBeDefined();
    expect(source).not.toMatch(/internal(Mutation|Action|Query)\b/);
    expect(source).not.toMatch(/"use node"/);
    for (const m of source.matchAll(/export const (\w+) = (\w+)\(/g)) {
      expect([m[1], m[2]]).toEqual([m[1], expect.stringMatching(/^tenant(Mutation|Query)$/)]);
    }
    expect(allWrites().filter((w) => w.file === "./nightConsole.ts" && w.table === "change_tickets")).toEqual([]);
  });

  test("the Claude side (nightAgent.ts) writes nothing itself: only through the checked mutations", () => {
    expect(sources["./nightAgent.ts"]).toBeDefined();
    expect(sources["./nightAgent.ts"]).not.toMatch(/ctx\.db\./);
  });
});

// Component 3: a reconciliation run is approved only by the accountant (spec.md §3.4 step 7).
describe("source scan: the reconciliation (component 3)", () => {
  test("approved / sent on a run or a discrepancy are written only in reconciliation.ts: approved in approve, sent in markSent", () => {
    const writes = allWrites().filter((w) => ["recon_runs", "discrepancies"].includes(w.table ?? ""));
    expect(writes.filter((w) => w.file === "./reconRun.ts").length).toBeGreaterThan(0);
    const gated = writes.filter((w) => /"(approved|sent)"/.test(w.text));
    expect(gated.length).toBeGreaterThan(0);
    expect([...new Set(gated.map((w) => w.file))]).toEqual(["./reconciliation.ts"]);
    const source = sources["./reconciliation.ts"];
    // Each write sits inside its function: after its export, before the next one
    const body = (name: string) => {
      const start = source.indexOf(`export const ${name} =`);
      expect(start, name).toBeGreaterThan(-1);
      const next = source.indexOf("export const ", start + 1);
      return source.slice(start, next === -1 ? undefined : next);
    };
    const approved = gated.filter((w) => /"approved"/.test(w.text));
    const sent = gated.filter((w) => /"sent"/.test(w.text));
    expect(approved.length).toBeGreaterThan(0);
    expect(sent.length).toBeGreaterThan(0);
    for (const w of approved) expect(body("approve")).toContain(w.text);
    for (const w of sent) expect(body("markSent")).toContain(w.text);
  });

  test("reconciliation.ts is tenant functions only (role + company checks), never internal or Node", () => {
    const source = sources["./reconciliation.ts"];
    expect(source).not.toMatch(/internal(Mutation|Action|Query)\b/);
    expect(source).not.toMatch(/"use node"/);
    for (const m of source.matchAll(/export const (\w+) = (\w+)\(/g)) {
      expect([m[1], m[2]]).toEqual([m[1], expect.stringMatching(/^tenant(Mutation|Query)$/)]);
    }
  });

  test("superseded is written only when a run is started (reconRun.createRun), never by the Claude side", () => {
    const writers = allWrites().filter((w) => w.table === "recon_runs" && /"superseded"/.test(w.text));
    expect(writers.length).toBeGreaterThan(0);
    expect([...new Set(writers.map((w) => w.file))]).toEqual(["./reconRun.ts"]);
    const source = sources["./reconRun.ts"];
    const start = source.indexOf("export async function createRun");
    const end = start + source.slice(start).search(/\r?\n\}\r?\n/); // the function's closing brace (CRLF or LF)
    expect(end).toBeGreaterThan(start);
    for (const w of writers) {
      const at = source.indexOf(w.text);
      expect(at).toBeGreaterThan(start);
      expect(at).toBeLessThan(end);
    }
  });

  test("the run's internal side never writes a decision or decidedBy", () => {
    for (const file of ["./reconRun.ts", "./reconAgent.ts", "./reconNormalize.ts"]) {
      const writes = allWrites().filter((w) => w.file === file && w.table === "discrepancies");
      for (const w of writes) expect(w.text, file).not.toMatch(/decidedBy|"(confirmed|to_fix|not_relevant)"/);
    }
  });

  test("the Claude side (reconAgent.ts, reconNormalize.ts) writes nothing itself: only through the checked mutations", () => {
    for (const file of ["./reconAgent.ts", "./reconNormalize.ts"]) {
      expect(sources[file], file).toBeDefined();
      expect(sources[file], file).not.toMatch(/ctx\.db\./);
      expect(sources[file], file).not.toMatch(/storage\.(store|delete)\(/);
    }
  });
});

describe("runtime guards of the internal functions", () => {
  let t: TestConvex;
  let requestId: Id<"travel_requests">;

  beforeEach(async () => {
    t = newTest();
    await t.mutation(internal.seed.default, {});
    requestId = await t.run(async (ctx) => {
      const nova = await ctx.db.query("companies").withIndex("by_code", (q) => q.eq("code", "NOVA")).unique();
      if (!nova) throw new Error("no company");
      const r = await ctx.db
        .query("travel_requests")
        .withIndex("by_company_status_received", (q) => q.eq("companyId", nova._id))
        .first();
      if (!r) throw new Error("no request");
      await ctx.db.patch("travel_requests", r._id, { status: "drafting" });
      return r._id;
    });
  });

  test.each(["approved", "sent", "rejected"])("recordOutcome refuses status %s", async (status) => {
    await expect(
      t.mutation(internal.requests.recordOutcome, {
        requestId,
        // a status the validator does not list, as a buggy or injected caller would send it
        status: status as "drafting",
      }),
    ).rejects.toThrow(/Validator|validator|does not match/);
    const after = await t.run((ctx) => ctx.db.get("travel_requests", requestId));
    expect(after?.status).toBe("drafting");
  });
});
