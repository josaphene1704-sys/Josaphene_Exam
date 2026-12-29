// The test console's night chat (convex/nightConsole.ts, issue #42): a message at a simulated
// time goes through the real WhatsApp receive path; the ticket reaches the on-call screen.
// No test here lets a Claude job run: emergencies and the "message added" reply need no model.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { newTest, signInAs, type TestConvex } from "./test.setup";
import nightJson from "../data/expected/night.json";

type Role = Doc<"staff">["role"];

const NOW = Date.parse("2026-12-29T15:00:00+02:00"); // Tuesday afternoon: inside business hours
const LAST_NIGHT = Date.parse("2026-12-28T23:00:00+02:00");
const IDO = "+972505550120"; // NOVA TRV-NO20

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
  vi.useRealTimers();
});

async function staffUser(role: Role, companyCodes: string[]) {
  const userId = await t.run(async (ctx) => {
    const id = await ctx.db.insert("users", {});
    await ctx.db.insert("staff", { userId: id, role, companyIds: companyCodes.map((c) => company[c]), office: "tel_aviv" });
    return id;
  });
  return await signInAs(t, userId);
}

const travelerByPhone = (code: string, phone: string) =>
  t.run(async (ctx) =>
    (await ctx.db.query("travelers").withIndex("by_phone", (q) => q.eq("phone", phone)).collect()).find(
      (x) => x.companyId === company[code],
    ),
  );

describe("night chat in the test console", () => {
  test("an emergency at a simulated night time: the bot escalates, the ticket is on the on-call screen", async () => {
    const agent = await staffUser("agent", ["NOVA"]);
    const ido = (await travelerByPhone("NOVA", IDO))!;
    const args = { companyId: company.NOVA, travelerId: ido._id };

    expect(await agent.mutation(api.nightConsole.send, { ...args, text: "חירום! נתקעתי בשדה בברלין", at: LAST_NIGHT })).toEqual({
      outcome: "night",
      requestId: null,
    });
    const conv = await agent.query(api.nightConsole.conversation, args);
    expect(conv).toMatchObject({ state: "ticket_open", aiBusy: false, pnr: null, ticket: { urgency: "urgent", escalationReason: "emergency", status: "open" } });
    expect(conv?.messages.map((m) => m.author)).toEqual(["traveler", "bot"]);
    expect(conv?.messages[0]).toMatchObject({ text: "חירום! נתקעתי בשדה בברלין", at: LAST_NIGHT });

    const onCall = await staffUser("on_call", ["NOVA"]);
    const queue = await onCall.query(api.changeTickets.queue, { companyId: company.NOVA });
    expect(queue.map((q) => q._id)).toEqual([conv?.ticket?._id]);

    const audit = await t.run((ctx) =>
      ctx.db.query("audit_logs").withIndex("by_entity", (q) => q.eq("entityTable", "travelers").eq("entityId", ido._id)).collect(),
    );
    expect(audit.map((a) => a.action)).toEqual(["console.night_message"]);
  });

  test("messages are shown in the order they happened, even when the simulated time is in the past", async () => {
    const agent = await staffUser("agent", ["NOVA"]);
    const ido = (await travelerByPhone("NOVA", IDO))!;
    const args = { companyId: company.NOVA, travelerId: ido._id };
    await agent.mutation(api.nightConsole.send, { ...args, text: "חירום, אני בבית חולים", at: LAST_NIGHT });
    // the bot's reply is stored at the real time (NOW), later than the next simulated message
    await agent.mutation(api.nightConsole.send, { ...args, text: "עדכון: אני בסדר", at: LAST_NIGHT + 60_000 });
    const conv = await agent.query(api.nightConsole.conversation, args);
    expect(conv?.messages.map((m) => m.author)).toEqual(["traveler", "bot", "traveler", "bot"]);
    expect(conv?.messages[2].text).toBe("עדכון: אני בסדר");

    // the on-call screen shows the same order
    const onCall = await staffUser("on_call", ["NOVA"]);
    const detail = await onCall.query(api.changeTickets.detail, { companyId: company.NOVA, ticketId: conv!.ticket!._id });
    expect(detail?.messages.map((m) => m.author)).toEqual(["traveler", "bot", "traveler", "bot"]);
  });

  test("a first ordinary message waits for the bot (a queued Claude job), nothing is shown before verification", async () => {
    const agent = await staffUser("agent", ["NOVA"]);
    const ido = (await travelerByPhone("NOVA", IDO))!;
    const args = { companyId: company.NOVA, travelerId: ido._id };
    await agent.mutation(api.nightConsole.send, { ...args, text: "צריך לבטל את הטיסה לברלין", at: LAST_NIGHT });
    const conv = await agent.query(api.nightConsole.conversation, args);
    expect(conv).toMatchObject({ state: "awaiting_verification", aiBusy: true, pnr: null, ticket: null });
    expect(conv?.messages.map((m) => m.author)).toEqual(["traveler"]);
  });

  test("inside business hours the message goes to component 1, with no night conversation", async () => {
    const agent = await staffUser("agent", ["NOVA"]);
    const ido = (await travelerByPhone("NOVA", IDO))!;
    const args = { companyId: company.NOVA, travelerId: ido._id };
    const result = await agent.mutation(api.nightConsole.send, { ...args, text: "צריך טיסה ללונדון בשבוע הבא", at: NOW });
    expect(result.outcome).toBe("stored");
    expect(result.requestId).not.toBeNull();
    expect(await agent.query(api.nightConsole.conversation, args)).toBeNull();
    const request = await t.run((ctx) => ctx.db.get("travel_requests", result.requestId!));
    expect(request).toMatchObject({ channel: "whatsapp", travelerId: ido._id, receivedAt: NOW });
  });

  test("'new conversation' ends the conversation; the open ticket stays with the on-call agent", async () => {
    const agent = await staffUser("agent", ["NOVA"]);
    const ido = (await travelerByPhone("NOVA", IDO))!;
    const args = { companyId: company.NOVA, travelerId: ido._id };
    await agent.mutation(api.nightConsole.send, { ...args, text: "חירום", at: LAST_NIGHT });
    const first = await agent.query(api.nightConsole.conversation, args);
    await agent.mutation(api.nightConsole.newConversation, args);
    expect((await agent.query(api.nightConsole.conversation, args))?.state).toBe("completed");

    await agent.mutation(api.nightConsole.send, { ...args, text: "חירום שוב", at: LAST_NIGHT + 60_000 });
    const second = await agent.query(api.nightConsole.conversation, args);
    expect(second?._id).not.toBe(first?._id);
    expect(second?.messages.map((m) => m.text)[0]).toBe("חירום שוב");
    const firstTicket = await t.run((ctx) => ctx.db.get("change_tickets", first!.ticket!._id));
    expect(firstTicket?.status).toBe("open");
  });

  test("refused: the accountant, another company's traveler or company, empty text, an absurd time", async () => {
    const ido = (await travelerByPhone("NOVA", IDO))!;
    const natan = (await travelerByPhone("GALIL", "+972525550230"))!;
    const accountant = await staffUser("accountant", ["NOVA"]);
    await expect(accountant.query(api.nightConsole.travelers, { companyId: company.NOVA })).rejects.toThrow(/FORBIDDEN_ROLE/);
    await expect(
      accountant.mutation(api.nightConsole.send, { companyId: company.NOVA, travelerId: ido._id, text: "חירום", at: LAST_NIGHT }),
    ).rejects.toThrow(/FORBIDDEN_ROLE/);

    const agent = await staffUser("agent", ["NOVA"]);
    await expect(
      agent.mutation(api.nightConsole.send, { companyId: company.NOVA, travelerId: natan._id, text: "חירום", at: LAST_NIGHT }),
    ).rejects.toThrow(/NOT_FOUND/);
    await expect(agent.query(api.nightConsole.conversation, { companyId: company.NOVA, travelerId: natan._id })).rejects.toThrow(/NOT_FOUND/);
    await expect(agent.query(api.nightConsole.travelers, { companyId: company.GALIL })).rejects.toThrow(/FORBIDDEN/);
    const send = (text: string, at: number) => agent.mutation(api.nightConsole.send, { companyId: company.NOVA, travelerId: ido._id, text, at });
    await expect(send("   ", LAST_NIGHT)).rejects.toThrow(/TEXT_EMPTY/);
    await expect(send("חירום", Date.parse("2035-01-01T00:00:00Z"))).rejects.toThrow(/TIME_INVALID/);
    const stored = await t.run((ctx) => ctx.db.query("night_conversations").withIndex("by_company_traveler_last").collect());
    expect(stored).toEqual([]);
  });

  test("the traveler list: the company's own travelers with a phone only", async () => {
    const agent = await staffUser("agent", ["NOVA"]);
    const list = await agent.query(api.nightConsole.travelers, { companyId: company.NOVA });
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((x) => x.travelerRef.startsWith("TRV-NO") && x.phone.startsWith("+972"))).toBe(true);
    expect(list.map((x) => x.phone)).toContain(IDO);
  });

  test("every scenario of night.json can be played: its traveler is in the console's list of its company", async () => {
    const admin = await staffUser("admin", []);
    const scenarios = (nightJson as { scenarios: { id: string; companyCode: string; from: string }[] }).scenarios;
    expect(scenarios).toHaveLength(16);
    for (const s of scenarios) {
      const list = await admin.query(api.nightConsole.travelers, { companyId: company[s.companyCode] });
      expect(list.map((x) => x.phone), s.id).toContain(s.from);
    }
  });
});
