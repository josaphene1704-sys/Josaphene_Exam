import { describe, expect, test } from "vitest";
import { buildSendDraft, emailSubject } from "./drafts";

const travelers = [{ travelerRef: "TRV-NO10", displayName: "יואב לוי" }];
const trip = { destination: "BER", departDate: "2027-01-12", returnDate: "2027-01-15" };

describe("emailSubject", () => {
  test("Hebrew and English, with destination and dates when known", () => {
    expect(emailSubject(trip, true)).toBe("הצעות לנסיעה: BER, 12.1–15.1");
    expect(emailSubject(trip, false)).toBe("Travel options: BER, 12.1–15.1");
    expect(emailSubject({ destination: "LON", departDate: "2027-03-02" }, false)).toBe("Travel options: LON, 2.3");
    expect(emailSubject({}, true)).toBe("הצעות לנסיעה");
  });
});

describe("buildSendDraft", () => {
  test("email: subject in the draft's language, names re-hydrated in code", () => {
    expect(buildSendDraft("email", "Hi TRV-NO10,\nHere are the options.", trip, travelers)).toEqual({
      channel: "email",
      subject: "Travel options: BER, 12.1–15.1",
      body: "Hi יואב לוי,\nHere are the options.",
    });
  });

  test("whatsapp: one text, no runs of empty lines or trailing spaces", () => {
    expect(buildSendDraft("whatsapp", "היי TRV-NO10,  \n\n\n\nאפשרות 1\n", trip, travelers)).toEqual({
      channel: "whatsapp",
      text: "היי יואב לוי,\n\nאפשרות 1",
    });
  });

  test("an unknown ref stays as it is (another company's traveler is never resolved)", () => {
    const draft = buildSendDraft("whatsapp", "TRV-GA11 and TRV-NO10", trip, travelers);
    expect(draft).toEqual({ channel: "whatsapp", text: "TRV-GA11 and יואב לוי" });
  });
});
