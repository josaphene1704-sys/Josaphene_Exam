// WhatsApp helpers without a database: Meta's signature, the webhook payload, masking, the window.
import { describe, expect, test } from "vitest";
import { maskPhone, parseWebhook, REPLY_WINDOW_MS, signBody, verifySignature, windowEndsAt } from "./whatsapp";

const SECRET = "test-app-secret";

/** A webhook body in Meta's shape, with one message per entry in `messages`. */
function metaPayload(messages: unknown[], phoneNumberId = "PNID-1") {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "WABA-1",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "97235550000", phone_number_id: phoneNumberId },
              contacts: [{ profile: { name: "Someone" }, wa_id: "972505550111" }],
              messages,
            },
          },
        ],
      },
    ],
  };
}

describe("signature", () => {
  test("accepts Meta's signature of the exact body, refuses anything else", async () => {
    const body = JSON.stringify({ hello: "world" });
    const signature = await signBody(body, SECRET);
    expect(signature).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(await verifySignature(body, signature, SECRET)).toBe(true);
    expect(await verifySignature(body, signature.toUpperCase().replace("SHA256", "sha256"), SECRET)).toBe(true);
    expect(await verifySignature(body + " ", signature, SECRET)).toBe(false);
    expect(await verifySignature(body, signature, "another-secret")).toBe(false);
    expect(await verifySignature(body, null, SECRET)).toBe(false);
    expect(await verifySignature(body, "sha1=abc", SECRET)).toBe(false);
  });
});

describe("parseWebhook", () => {
  test("text and other message types, with the sender in +972 form and Meta's time", () => {
    const payload = metaPayload([
      { from: "972505550111", id: "wamid.A", timestamp: "1767000000", type: "text", text: { body: "צריך טיסה לברלין" } },
      { from: "972505550111", id: "wamid.B", timestamp: "1767000060", type: "image", image: { id: "media-1" } },
    ]);
    expect(parseWebhook(payload)).toEqual([
      { messageId: "wamid.A", from: "+972505550111", receivedAt: 1767000000000, type: "text", text: "צריך טיסה לברלין" },
      { messageId: "wamid.B", from: "+972505550111", receivedAt: 1767000060000, type: "image", text: null },
    ]);
  });

  test("delivery statuses, other objects and broken entries are skipped", () => {
    const statuses = metaPayload([]);
    (statuses.entry[0].changes[0].value as Record<string, unknown>).statuses = [{ id: "wamid.X", status: "delivered" }];
    expect(parseWebhook(statuses)).toEqual([]);
    expect(parseWebhook({ object: "page", entry: [] })).toEqual([]);
    expect(parseWebhook(null)).toEqual([]);
    expect(parseWebhook(metaPayload([{ id: "wamid.C", type: "text" }, "junk"]))).toEqual([]);
  });

  test("only the configured business number is read", () => {
    const payload = metaPayload([{ from: "972505550111", id: "wamid.D", timestamp: "1767000000", type: "text", text: { body: "hi" } }], "OTHER");
    expect(parseWebhook(payload, "PNID-1")).toEqual([]);
    expect(parseWebhook(payload)).toHaveLength(1);
  });
});

describe("maskPhone and the reply window", () => {
  test("keeps the country code and the last 3 digits", () => {
    expect(maskPhone("+972505550111")).toBe("+972******111");
    expect(maskPhone("+1234")).toBe("*****");
  });

  test("the window closes 24 hours after the message", () => {
    expect(windowEndsAt(1000)).toBe(1000 + REPLY_WINDOW_MS);
    expect(REPLY_WINDOW_MS).toBe(86_400_000);
  });
});
