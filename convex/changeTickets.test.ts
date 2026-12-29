// The on-call agent's screen (convex/changeTickets.ts, issue #41): who may see and act,
// company isolation, the order take → reply → resolved, the audit trail and the reply's delivery.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { newTest, signInAs, type TestConvex } from "./test.setup";

type Role = Doc<"staff">["role"];

const NOW = Date.parse("2026-12-26T23:30:00+02:00"); // Saturday night
const HOUR = 60 * 60 * 1000;

let t: TestConvex;
let company: Record<string, Id<"companies">>;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  t = newTest();
  await t.mutation(internal.seed.default, {});
  const rows = await t.run((ctx) => ctx.db.query("companies").withIndex("by_code").collect());
  company = Object.fromEntries(rows.map((c) => [c.code, c._id]));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function staffUser(role: Role, companyCodes: string[]) {
  const userId = await t.run(async (ctx) => {
    const id = await ctx.db.insert("users", {});
    await ctx.db.insert("staff", { userId: id, role, companyIds: companyCodes.map((c) => company[c]), office: "tel_aviv" });
    return id;
  });
  return { userId, as: await signInAs(t, userId) };
}

/**
 * A night conversation with a ticket, as the bot leaves it: the traveler's message (names as TRV
 * refs), the bot's reply, and an open ticket. NOVA: עידו מזרחי (TRV-NO20), booking RT4BN8.
 */
async function nightTicket(
  opts: {
    code?: string;
    travelerRef?: string;
    pnr?: string | null;
    urgency?: "normal" | "urgent";
    requestedAction?: Doc<"change_tickets">["requestedAction"];
    at?: number;
  } = {},
) {
  const code = opts.code ?? "NOVA";
  const at = opts.at ?? NOW - 5 * 60_000;
  return await t.run(async (ctx) => {
    const companyId = company[code];
    const traveler = await ctx.db
      .query("travelers")
      .withIndex("by_company_ref", (q) => q.eq("companyId", companyId).eq("travelerRef", opts.travelerRef ?? "TRV-NO20"))
      .unique();
    if (!traveler) throw new Error("no traveler");
    const pnr = opts.pnr === undefined ? "RT4BN8" : opts.pnr;
    const booking = pnr
      ? await ctx.db
          .query("bookings")
          .withIndex("by_company_pnr", (q) => q.eq("companyId", companyId).eq("pnr", pnr))
          .unique()
      : null;
    const conversationId = await ctx.db.insert("night_conversations", {
      companyId,
      travelerId: traveler._id,
      language: "he",
      state: "ticket_open",
      askedForCode: true,
      failedAttempts: 0,
      ...(booking ? { bookingId: booking._id } : {}),
      aiBusy: false,
      pendingTurn: false,
      startedAt: at,
      lastMessageAt: at,
    });
    await ctx.db.insert("night_messages", {
      companyId,
      conversationId,
      direction: "in",
      text: `כאן ${traveler.travelerRef}, צריך לבטל את הטיסה לברלין`,
      at,
    });
    await ctx.db.insert("night_messages", {
      companyId,
      conversationId,
      direction: "out",
      author: "bot",
      text: "הפנייה התקבלה.",
      at: at + 1000,
      delivery: { mode: "simulator", status: "simulated", at: at + 1000 },
    });
    const ticketId = await ctx.db.insert("change_tickets", {
      companyId,
      ...(booking ? { bookingId: booking._id } : {}),
      travelerId: traveler._id,
      conversationId,
      requestedAction: opts.requestedAction ?? "cancel",
      language: "he",
      requestText: `כאן ${traveler.travelerRef}, צריך לבטל את הטיסה לברלין`,
      summary: `${traveler.travelerRef} מבקש לבטל (RT4BN8).`,
      urgency: opts.urgency ?? "normal",
      verifiedQuotes: ["Refund of the ticket price minus a cancellation fee of EUR 70."],
      status: "open",
      createdAt: at + 1000,
    });
    await ctx.db.patch("night_conversations", conversationId, { ticketId });
    return { ticketId, conversationId, travelerId: traveler._id };
  });
}

const auditOf = (ticketId: Id<"change_tickets">) =>
  t.run((ctx) =>
    ctx.db
      .query("audit_logs")
      .withIndex("by_entity", (q) => q.eq("entityTable", "change_tickets").eq("entityId", ticketId))
      .collect(),
  );

const ticketOf = (ticketId: Id<"change_tickets">) => t.run((ctx) => ctx.db.get("change_tickets", ticketId));

describe("who may see the tickets", () => {
  test("the on-call agent sees the traveler file: real names, booking, quotes, policy, conversation", async () => {
    const { ticketId } = await nightTicket();
    const onCall = await staffUser("on_call", ["NOVA"]);

    const queue = await onCall.as.query(api.changeTickets.queue, { companyId: company.NOVA });
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ _id: ticketId, status: "open", travelerName: "עידו מזרחי", pnr: "RT4BN8", taken: false });
    expect(queue[0].preview).toBe("עידו מזרחי מבקש לבטל (RT4BN8).");

    const detail = await onCall.as.query(api.changeTickets.detail, { companyId: company.NOVA, ticketId });
    expect(detail?.traveler).toEqual({ name: "עידו מזרחי", travelerRef: "TRV-NO20", phone: "+972505550120" });
    expect(detail?.booking?.pnr).toBe("RT4BN8");
    expect(detail?.booking?.fareRulesText).toContain("cancellation fee of EUR 70");
    expect(detail?.ticket.verifiedQuotes).toEqual(["Refund of the ticket price minus a cancellation fee of EUR 70."]);
    // cancel → the approval threshold, quoted from NOVA's own policy
    expect(detail?.policy?.rules.map((r) => r.ruleKey)).toEqual(["approvalRequiredAbove"]);
    expect(detail?.policy?.rules[0].quote).toContain("3,500");
    expect(detail?.messages.map((m) => [m.author, m.text])).toEqual([
      ["traveler", "כאן עידו מזרחי, צריך לבטל את הטיסה לברלין"],
      ["bot", "הפנייה התקבלה."],
    ]);
    expect(detail).toMatchObject({ canTake: true, canReply: false, canResolve: false });
    expect(detail?.whatsapp).toEqual({ mode: "simulator", recipient: true, windowEndsAt: NOW - 5 * 60_000 + 24 * HOUR });
  });

  test("a hotel night shows the hotel rules of the policy", async () => {
    const { ticketId } = await nightTicket({ requestedAction: "hotel_night" });
    const onCall = await staffUser("on_call", ["NOVA"]);
    const detail = await onCall.as.query(api.changeTickets.detail, { companyId: company.NOVA, ticketId });
    expect(detail?.policy?.rules.map((r) => r.ruleKey)).toEqual(
      expect.arrayContaining(["hotelMaxNightly", "hotelStars", "approvalRequiredAbove"]),
    );
  });

  test("only the caller's companies: another company's ticket is not found, another company id is refused", async () => {
    const galil = await nightTicket({ code: "GALIL", travelerRef: "TRV-GA30", pnr: "GL5T9P" });
    await nightTicket();
    const onCall = await staffUser("on_call", ["NOVA"]);

    const queue = await onCall.as.query(api.changeTickets.queue, { companyId: company.NOVA });
    expect(queue.map((q) => q._id)).not.toContain(galil.ticketId);
    await expect(onCall.as.query(api.changeTickets.queue, { companyId: company.GALIL })).rejects.toThrow(/FORBIDDEN/);
    expect(await onCall.as.query(api.changeTickets.detail, { companyId: company.NOVA, ticketId: galil.ticketId })).toBeNull();
    await expect(
      onCall.as.mutation(api.changeTickets.take, { companyId: company.NOVA, ticketId: galil.ticketId }),
    ).rejects.toThrow(/NOT_FOUND/);
    expect((await ticketOf(galil.ticketId))?.status).toBe("open");
  });

  test.each(["agent", "accountant"] as const)("role %s is refused, even in its own company", async (role) => {
    const { ticketId } = await nightTicket();
    const user = await staffUser(role, ["NOVA"]);
    await expect(user.as.query(api.changeTickets.queue, { companyId: company.NOVA })).rejects.toThrow(/FORBIDDEN_ROLE/);
    await expect(user.as.query(api.changeTickets.detail, { companyId: company.NOVA, ticketId })).rejects.toThrow(/FORBIDDEN_ROLE/);
    await expect(user.as.mutation(api.changeTickets.take, { companyId: company.NOVA, ticketId })).rejects.toThrow(/FORBIDDEN_ROLE/);
    expect((await ticketOf(ticketId))?.status).toBe("open");
  });

  test("the queue: urgent first, then the longest waiting; resolved last", async () => {
    const older = await nightTicket({ at: NOW - 30 * 60_000 });
    const urgent = await nightTicket({ urgency: "urgent", pnr: null, at: NOW - 60_000 });
    const newer = await nightTicket({ at: NOW - 10 * 60_000 });
    await t.run((ctx) => ctx.db.patch("change_tickets", newer.ticketId, { status: "resolved", resolvedAt: NOW }));
    const manager = await staffUser("manager", ["NOVA"]);
    const queue = await manager.as.query(api.changeTickets.queue, { companyId: company.NOVA });
    expect(queue.map((q) => q._id)).toEqual([urgent.ticketId, older.ticketId, newer.ticketId]);
    expect(queue[0].pnr).toBeNull();
  });
});

describe("take → reply → resolved", () => {
  test("the whole path, with an audit row for each step and the reply stored without the name", async () => {
    const { ticketId, conversationId } = await nightTicket();
    const onCall = await staffUser("on_call", ["NOVA"]);
    const args = { companyId: company.NOVA, ticketId };

    // reply before taking is refused
    await expect(onCall.as.mutation(api.changeTickets.reply, { ...args, text: "שלום" })).rejects.toThrow(/NOT_YOURS/);

    await onCall.as.mutation(api.changeTickets.take, args);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "in_progress", assignedTo: onCall.userId });
    await expect(onCall.as.mutation(api.changeTickets.take, args)).rejects.toThrow(/ALREADY_YOURS/);

    const text = "עידו, ביטלתי את הטיסה. ההחזר בניכוי 70 אירו יגיע תוך 14 יום.";
    expect(await onCall.as.mutation(api.changeTickets.reply, { ...args, text })).toEqual({ mode: "simulator" });
    const out = await t.run(async (ctx) =>
      (
        await ctx.db
          .query("night_messages")
          .withIndex("by_company_conversation_at", (q) => q.eq("companyId", company.NOVA).eq("conversationId", conversationId))
          .collect()
      ).at(-1),
    );
    expect(out).toMatchObject({ direction: "out", author: "agent", sentBy: onCall.userId, delivery: { status: "simulated" } });
    expect(out?.text).toBe("TRV-NO20, ביטלתי את הטיסה. ההחזר בניכוי 70 אירו יגיע תוך 14 יום.");
    // the screen shows it with the name
    const detail = await onCall.as.query(api.changeTickets.detail, args);
    expect(detail?.messages.at(-1)).toMatchObject({ author: "agent", text: "עידו מזרחי, ביטלתי את הטיסה. ההחזר בניכוי 70 אירו יגיע תוך 14 יום." });
    expect(detail).toMatchObject({ canTake: false, canReply: true, canResolve: true });

    vi.setSystemTime(NOW + 20 * 60_000);
    await onCall.as.mutation(api.changeTickets.resolve, args);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "resolved", resolvedAt: NOW + 20 * 60_000 });
    expect((await t.run((ctx) => ctx.db.get("night_conversations", conversationId)))?.state).toBe("completed");
    await expect(onCall.as.mutation(api.changeTickets.take, args)).rejects.toThrow(/TICKET_RESOLVED/);
    await expect(onCall.as.mutation(api.changeTickets.reply, { ...args, text: "עוד משהו" })).rejects.toThrow(/TICKET_RESOLVED/);

    const audit = await auditOf(ticketId);
    expect(audit.map((a) => a.action)).toEqual(["ticket.take", "ticket.reply", "ticket.resolve"]);
    expect(audit.every((a) => a.actorType === "user" && a.actorId === onCall.userId)).toBe(true);
    // no message text in the audit log
    expect(audit.map((a) => a.details).join()).not.toContain("ביטלתי");
    expect(JSON.parse(audit[2].details ?? "{}")).toEqual({ minutesOpen: 25 }) // created 4:59 before NOW, resolved 20 after;
  });

  test("a ticket another on-call agent took: refused for on_call, a manager may take it over", async () => {
    const { ticketId } = await nightTicket();
    const first = await staffUser("on_call", ["NOVA"]);
    const second = await staffUser("on_call", ["NOVA"]);
    const manager = await staffUser("manager", ["NOVA"]);
    const args = { companyId: company.NOVA, ticketId };

    await first.as.mutation(api.changeTickets.take, args);
    await expect(second.as.mutation(api.changeTickets.take, args)).rejects.toThrow(/TAKEN_BY_OTHER/);
    await expect(second.as.mutation(api.changeTickets.resolve, args)).rejects.toThrow(/NOT_YOURS/);
    await expect(second.as.mutation(api.changeTickets.reply, { ...args, text: "שלום" })).rejects.toThrow(/NOT_YOURS/);
    expect((await second.as.query(api.changeTickets.queue, { companyId: company.NOVA }))[0]).toMatchObject({ taken: true, mine: false });

    await manager.as.mutation(api.changeTickets.take, args);
    expect((await ticketOf(ticketId))?.assignedTo).toBe(manager.userId);
    const audit = await auditOf(ticketId);
    expect(JSON.parse(audit.at(-1)?.details ?? "{}")).toEqual({ takenOverFrom: first.userId });
  });

  test("resolve before take is refused", async () => {
    const { ticketId } = await nightTicket();
    const onCall = await staffUser("on_call", ["NOVA"]);
    await expect(onCall.as.mutation(api.changeTickets.resolve, { companyId: company.NOVA, ticketId })).rejects.toThrow(/NOT_TAKEN/);
  });

  test("reply refused: empty text, too long, or 24 hours after the traveler's last message", async () => {
    const { ticketId } = await nightTicket();
    const onCall = await staffUser("on_call", ["NOVA"]);
    const args = { companyId: company.NOVA, ticketId };
    await onCall.as.mutation(api.changeTickets.take, args);
    await expect(onCall.as.mutation(api.changeTickets.reply, { ...args, text: "   " })).rejects.toThrow(/TEXT_EMPTY/);
    await expect(onCall.as.mutation(api.changeTickets.reply, { ...args, text: "א".repeat(2001) })).rejects.toThrow(/TEXT_TOO_LONG/);
    vi.setSystemTime(NOW + 25 * HOUR);
    await expect(onCall.as.mutation(api.changeTickets.reply, { ...args, text: "שלום" })).rejects.toThrow(/WINDOW_CLOSED/);
  });

  test("api mode: queued, then sent through the Cloud API with the real name", async () => {
    vi.stubEnv("WHATSAPP_MODE", "api");
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "test-token");
    vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "PNID-1");
    vi.stubEnv("WHATSAPP_API_VERSION", "v99.0");
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ messages: [{ id: "wamid.OUT" }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { ticketId, conversationId } = await nightTicket();
    const onCall = await staffUser("on_call", ["NOVA"]);
    const args = { companyId: company.NOVA, ticketId };
    await onCall.as.mutation(api.changeTickets.take, args);
    expect(await onCall.as.mutation(api.changeTickets.reply, { ...args, text: "עידו מזרחי, הטיסה בוטלה." })).toEqual({ mode: "api" });

    const messageId = await t.run(async (ctx) =>
      (
        await ctx.db
          .query("night_messages")
          .withIndex("by_company_conversation_at", (q) => q.eq("companyId", company.NOVA).eq("conversationId", conversationId))
          .collect()
      ).at(-1)!._id,
    );
    await t.action(internal.nightAssistant.deliverReply, { messageId });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string).text.body).toBe("עידו מזרחי, הטיסה בוטלה.");
    const message = await t.run((ctx) => ctx.db.get("night_messages", messageId));
    expect(message?.text).toBe("TRV-NO20, הטיסה בוטלה.");
    expect(message?.delivery).toMatchObject({ status: "accepted", messageId: "wamid.OUT" });
  });

  test("api mode without the account's details: refused, nothing stored", async () => {
    vi.stubEnv("WHATSAPP_MODE", "api");
    const { ticketId } = await nightTicket();
    const onCall = await staffUser("on_call", ["NOVA"]);
    const args = { companyId: company.NOVA, ticketId };
    await onCall.as.mutation(api.changeTickets.take, args);
    await expect(onCall.as.mutation(api.changeTickets.reply, { ...args, text: "שלום" })).rejects.toThrow(/WHATSAPP_NOT_CONFIGURED/);
    expect((await auditOf(ticketId)).map((a) => a.action)).toEqual(["ticket.take"]);
  });
});
