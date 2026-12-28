import { describe, expect, test } from "vitest";
import { parseSender, prepareRequestText } from "./intake";

describe("parseSender", () => {
  test.each([
    ["Dana@Nova-Cyber.co.il", { kind: "email", email: "dana@nova-cyber.co.il", domain: "nova-cyber.co.il" }],
    ["050-555-0111", { kind: "phone", phone: "+972505550111" }],
    ["+972 50 555 0111", { kind: "phone", phone: "+972505550111" }],
    ["00972505550111", { kind: "phone", phone: "+972505550111" }],
    ["972505550111", { kind: "phone", phone: "+972505550111" }],
    ["03-555-0100", { kind: "phone", phone: "+97235550100" }],
  ])("%s", (from, expected) => {
    expect(parseSender(from)).toEqual(expected);
  });

  test.each(["not a sender", "a@b", "12345", "@nova-cyber.co.il"])("%s → null", (from) => {
    expect(parseSender(from)).toBeNull();
  });
});

describe("prepareRequestText", () => {
  const travelers = [
    { travelerRef: "TRV-NO10", displayName: "יואב לוי" },
    { travelerRef: "TRV-NO11", displayName: "שירה כהן" },
  ];

  test("PII first, then names → refs; the sender also by first name", () => {
    const out = prepareRequestText("יואב כאן, גם שירה כהן טסה. דרכון 12345678", travelers, "TRV-NO10");
    expect(out.scrubbedText).toBe("TRV-NO10 כאן, גם TRV-NO11 טסה. דרכון [PASSPORT_REMOVED]");
    expect(out.piiRemoved).toEqual(["passport"]);
  });
});
