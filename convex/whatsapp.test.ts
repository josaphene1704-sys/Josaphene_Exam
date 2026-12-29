// WhatsApp (ADR-23): the webhook, incoming messages → requests, and "send on WhatsApp".
// Signed fake payloads, no real account. Fake timers keep the queued pipeline from running:
// no model call in these tests.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { signBody } from "./lib/whatsapp";
import { newTest, signInAs, type TestConvex } from "./test.setup";
import { UNSUPPORTED_REASON } from "./whatsapp";

type Role = Doc<"staff">["role"];

const SECRET = "test-app-secret";
const VERIFY = "test-verify-token";
const SHIRA = "+972505550111"; // TRV-NO11 שירה כהן, NOVA (data/travelers.json)
const NOVA_OFFICE = "+97235550100"; // data/company_contacts.json
const CARD = "4111 1111 1111 1111"; // test number, passes Luhn

let t: TestConvex;
let company: Record<string, Id<"companies">>;

function textMessage(id: string, from: string, body: string, at = Date.now()) {
  return { from: from.replace("+", ""), id, timestamp: String(Math.floor(at / 1000)), type: "text", text: { body } };
}

function payload(messages: object[], phoneNumberId = "PNID-1") {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "WABA-1",
        changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { phone_number_id: phoneNumberId }, messages } }],
      },
    ],
  };
}

async function post(body: object, signature?: string) {
  const text = JSON.stringify(body);
  return await t.fetch("/whatsapp/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Hub-Signature-256": signature ?? (await signBody(text, SECRET)) },
    body: text,
  });
}

async function requestsOf(code: string) {
  return await t.run(async (ctx) => {
    const rows: Doc<"travel_requests">[] = [];
    for (const status of ["received", "needs_manual"] as const) {
      rows.push(
        ...(await ctx.db
          .query("travel_requests")
          .withIndex("by_company_status_received", (q) => q.eq("companyId", company[code]).eq("status", status))
          .collect()),
      );
    }
    return rows.filter((r) => r.sourceRef?.startsWith("wamid."));
  });
}

async function auditOf(action: string) {
  return await t.run(async (ctx) =>
    (await ctx.db.query("audit_logs").withIndex("by_company_at").collect()).filter((a) => a.action === action),
  );
}

// A Tuesday morning, inside business hours: these messages go to component 1, not to the
// night assistant (nightAssistant.test.ts covers after hours).
const BUSINESS_HOURS_NOW = new Date("2027-01-05T10:00:00+02:00");

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(BUSINESS_HOURS_NOW);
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

function connect() {
  vi.stubEnv("WHATSAPP_VERIFY_TOKEN", VERIFY);
  vi.stubEnv("WHATSAPP_APP_SECRET", SECRET);
  vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "PNID-1");
}

describe("webhook", () => {
  test("not connected: 503 for both the check and messages, nothing stored", async () => {
    const check = await t.fetch("/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=x&hub.challenge=1", { method: "GET" });
    expect(check.status).toBe(503);
    const res = await post(payload([textMessage("wamid.1", SHIRA, "צריך טיסה")]));
    expect(res.status).toBe(503);
    expect(await requestsOf("NOVA")).toEqual([]);
  });

  test("Meta's setup check: echoes the challenge only for our verify token", async () => {
    connect();
    const ok = await t.fetch(`/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=12345`, { method: "GET" });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("12345");
    const bad = await t.fetch("/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=12345", { method: "GET" });
    expect(bad.status).toBe(403);
  });

  test("a body without Meta's signature is refused and nothing is stored", async () => {
    connect();
    const body = payload([textMessage("wamid.1", SHIRA, "צריך טיסה")]);
    expect((await post(body, "sha256=" + "0".repeat(64))).status).toBe(401);
    expect((await post(body, await signBody("{}", SECRET))).status).toBe(401);
    expect(await requestsOf("NOVA")).toEqual([]);
  });

  test("a text message becomes a request of the sender's company: PII removed, names → TRV refs, pipeline queued", async () => {
    connect();
    const res = await post(payload([textMessage("wamid.1", SHIRA, `היי, זו שירה כהן. ברלין ב-12.1, כרטיס ${CARD}`)]));
    expect(res.status).toBe(200);
    const [request] = await requestsOf("NOVA");
    expect(request).toMatchObject({ channel: "whatsapp", sourceRef: "wamid.1", status: "received", piiRemoved: ["card"] });
    expect(request.scrubbedText).not.toContain("4111");
    expect(request.scrubbedText).not.toContain("שירה");
    expect(request.scrubbedText).toContain("TRV-NO11");
    const traveler = await t.run((ctx) => ctx.db.get("travelers", request.travelerId!));
    expect(traveler?.travelerRef).toBe("TRV-NO11");
    // not in another company's queue
    expect(await requestsOf("GALIL")).toEqual([]);
    const [submit] = (await auditOf("request.submit")).filter((a) => a.entityId === request._id);
    expect(submit.actorType).toBe("system");
  });

  test("Meta's retry of the same message does not create a second request", async () => {
    connect();
    const body = payload([textMessage("wamid.1", SHIRA, "צריך טיסה לברלין")]);
    expect((await post(body)).status).toBe(200);
    expect((await post(body)).status).toBe(200);
    expect(await requestsOf("NOVA")).toHaveLength(1);
  });

  test("an unknown number: nothing stored, only an audit row with a masked number", async () => {
    connect();
    expect((await post(payload([textMessage("wamid.9", "+972509999999", "שלום, אני דנה")])) ).status).toBe(200);
    for (const code of Object.keys(company)) expect(await requestsOf(code)).toEqual([]);
    const [row] = await auditOf("whatsapp.unknown_sender");
    expect(row.companyId).toBeUndefined();
    expect(row.details).toBe(JSON.stringify({ from: "+972******999" }));
    expect(JSON.stringify(row)).not.toContain("דנה");
  });

  test("the company's office number: stored for the company, with no traveler", async () => {
    connect();
    await post(payload([textMessage("wamid.2", NOVA_OFFICE, "צריך טיסה ללונדון לשני עובדים")]));
    const [request] = await requestsOf("NOVA");
    expect(request.travelerId).toBeUndefined();
    expect(request.status).toBe("received");
  });

  test("an image goes to the agent as needs_manual, without the pipeline", async () => {
    connect();
    await post(payload([{ from: SHIRA.replace("+", ""), id: "wamid.3", timestamp: "1767000000", type: "image", image: { id: "m1" } }]));
    const [request] = await requestsOf("NOVA");
    expect(request).toMatchObject({ status: "needs_manual", errorReason: UNSUPPORTED_REASON, scrubbedText: "[WhatsApp: image]" });
  });

  test("a message to another business number is ignored", async () => {
    connect();
    expect((await post(payload([textMessage("wamid.4", SHIRA, "hi")], "OTHER-NUMBER"))).status).toBe(200);
    expect(await requestsOf("NOVA")).toEqual([]);
  });
});

// ---------- send on WhatsApp ----------

async function staffUser(role: Role, codes: string[]) {
  const userId = await t.run(async (ctx) => {
    const id = await ctx.db.insert("users", {});
    await ctx.db.insert("staff", { userId: id, role, companyIds: codes.map((c) => company[c]), office: "tel_aviv" });
    return id;
  });
  return await signInAs(t, userId);
}

/** An approved NOVA proposal for Shira's WhatsApp request. */
async function approvedWhatsApp(opts: { channel?: Doc<"travel_requests">["channel"]; receivedAt?: number; traveler?: boolean } = {}) {
  return await t.run(async (ctx) => {
    const companyId = company.NOVA;
    const shira = await ctx.db
      .query("travelers")
      .withIndex("by_company_ref", (q) => q.eq("companyId", companyId).eq("travelerRef", "TRV-NO11"))
      .unique();
    const policy = await ctx.db
      .query("policies")
      .withIndex("by_company_status", (q) => q.eq("companyId", companyId).eq("status", "approved"))
      .first();
    const flight = await ctx.db.query("flights_hotels").withIndex("by_kind_route", (q) => q.eq("kind", "flight")).first();
    if (!shira || !policy || !flight) throw new Error("seed is missing data");
    const requestId = await ctx.db.insert("travel_requests", {
      companyId,
      ...(opts.traveler === false ? {} : { travelerId: shira._id }),
      channel: opts.channel ?? "whatsapp",
      receivedAt: opts.receivedAt ?? Date.now(),
      scrubbedText: "ברלין ב-12.1",
      piiRemoved: [],
      missingFields: [],
      status: "approved",
    });
    const proposalId = await ctx.db.insert("proposals", {
      companyId,
      requestId,
      policyId: policy._id,
      policyVersion: policy.version,
      options: [{ outboundFlightId: flight._id, total: { amount: 900, currency: "USD" }, compliance: "green", violations: [], rationale: "ok" }],
      emailDraft: "היי TRV-NO11,\nאלה האפשרויות.",
      status: "approved",
      model: "test",
      agentEdited: false,
    });
    return { requestId, proposalId };
  });
}

async function stateOf(proposalId: Id<"proposals">, requestId: Id<"travel_requests">) {
  return await t.run(async (ctx) => ({
    proposal: await ctx.db.get("proposals", proposalId),
    request: await ctx.db.get("travel_requests", requestId),
  }));
}

describe("sendWhatsApp", () => {
  test("simulator (default): marked sent, nothing leaves the system", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const agent = await staffUser("agent", ["NOVA"]);
    const { proposalId, requestId } = await approvedWhatsApp();
    expect(await agent.mutation(api.proposals.sendWhatsApp, { companyId: company.NOVA, proposalId })).toEqual({ mode: "simulator" });
    const s = await stateOf(proposalId, requestId);
    expect(s.proposal?.status).toBe("sent");
    expect(s.proposal?.whatsappDelivery?.status).toBe("simulated");
    expect(s.request?.status).toBe("sent");
    expect(fetchMock).not.toHaveBeenCalled();
    // the screen shows what was sent
    const detail = await agent.query(api.workScreen.detail, { companyId: company.NOVA, requestId });
    expect(detail?.whatsapp).toMatchObject({ mode: "simulator", recipient: true, delivery: { status: "simulated" } });
    expect(await agent.query(api.proposals.getSendDraft, { companyId: company.NOVA, proposalId })).toMatchObject({
      channel: "whatsapp",
      text: "היי שירה כהן,\nאלה האפשרויות.",
    });
    // a second press is refused
    await expect(agent.mutation(api.proposals.sendWhatsApp, { companyId: company.NOVA, proposalId })).rejects.toThrow(/NOT_APPROVED/);
  });

  test("refused: not approved, not a WhatsApp request, no traveler, after 24 hours, wrong role, other company", async () => {
    const agent = await staffUser("agent", ["NOVA"]);
    const send = (proposalId: Id<"proposals">) => agent.mutation(api.proposals.sendWhatsApp, { companyId: company.NOVA, proposalId });

    const email = await approvedWhatsApp({ channel: "email" });
    await expect(send(email.proposalId)).rejects.toThrow(/NOT_WHATSAPP/);
    const anonymous = await approvedWhatsApp({ traveler: false });
    await expect(send(anonymous.proposalId)).rejects.toThrow(/NO_RECIPIENT/);
    const old = await approvedWhatsApp({ receivedAt: Date.now() - 25 * 60 * 60 * 1000 });
    await expect(send(old.proposalId)).rejects.toThrow(/WINDOW_CLOSED/);

    const pending = await approvedWhatsApp();
    await t.run((ctx) => ctx.db.patch("proposals", pending.proposalId, { status: "pending_review" }));
    await expect(send(pending.proposalId)).rejects.toThrow(/NOT_APPROVED/);

    const { proposalId } = await approvedWhatsApp();
    const accountant = await staffUser("accountant", ["NOVA"]);
    await expect(accountant.mutation(api.proposals.sendWhatsApp, { companyId: company.NOVA, proposalId })).rejects.toThrow(/FORBIDDEN_ROLE/);
    const agentB = await staffUser("agent", ["GALIL"]);
    await expect(agentB.mutation(api.proposals.sendWhatsApp, { companyId: company.GALIL, proposalId })).rejects.toThrow(/NOT_FOUND/);
    expect((await t.run((ctx) => ctx.db.get("proposals", proposalId)))?.status).toBe("approved");
  });

  test("api mode without the account's details: refused, nothing changes", async () => {
    vi.stubEnv("WHATSAPP_MODE", "api");
    const agent = await staffUser("agent", ["NOVA"]);
    const { proposalId } = await approvedWhatsApp();
    await expect(agent.mutation(api.proposals.sendWhatsApp, { companyId: company.NOVA, proposalId })).rejects.toThrow(
      /WHATSAPP_NOT_CONFIGURED/,
    );
    expect((await t.run((ctx) => ctx.db.get("proposals", proposalId)))?.status).toBe("approved");
  });

  test("api mode: Cloud API call with the real name, accepted; a failure can be sent again", async () => {
    vi.stubEnv("WHATSAPP_MODE", "api");
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "test-token");
    vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "PNID-1");
    vi.stubEnv("WHATSAPP_API_VERSION", "v99.0");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 131047, message: "x" } }), { status: 400 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ messages: [{ id: "wamid.OUT" }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const agent = await staffUser("agent", ["NOVA"]);
    const { proposalId, requestId } = await approvedWhatsApp();

    expect(await agent.mutation(api.proposals.sendWhatsApp, { companyId: company.NOVA, proposalId })).toEqual({ mode: "api" });
    expect((await stateOf(proposalId, requestId)).proposal?.whatsappDelivery?.status).toBe("queued");
    await t.action(internal.whatsapp.deliver, { proposalId });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://graph.facebook.com/v99.0/PNID-1/messages");
    expect(init.headers).toMatchObject({ Authorization: "Bearer test-token" });
    expect(JSON.parse(init.body as string)).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "972505550111",
      type: "text",
      text: { preview_url: false, body: "היי שירה כהן,\nאלה האפשרויות." },
    });
    let s = await stateOf(proposalId, requestId);
    expect(s.proposal?.whatsappDelivery).toMatchObject({ status: "failed", error: "HTTP 400 code 131047" });
    expect(s.proposal?.status).toBe("sent");

    // the agent presses again
    await agent.mutation(api.proposals.sendWhatsApp, { companyId: company.NOVA, proposalId });
    await t.action(internal.whatsapp.deliver, { proposalId });
    s = await stateOf(proposalId, requestId);
    expect(s.proposal?.whatsappDelivery).toMatchObject({ status: "accepted", messageId: "wamid.OUT" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // a delivery that is not queued is not sent twice
    await t.action(internal.whatsapp.deliver, { proposalId });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
