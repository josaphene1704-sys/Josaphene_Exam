// Ready-to-send text for an approved proposal (spec.md §3.2 step 10, ADR-11).
// Built in code from the approved draft: TRV refs become real names here, after the model
// is done, so the model never sees a name. Nothing is sent: the agent copies the text into
// Outlook or WhatsApp. Pure functions: no database, no network.
import { rehydrate, type TravelerName } from "./pii";
import { isHebrew } from "./selection";

export type SendChannel = "email" | "whatsapp";

export type SendDraft =
  | { channel: "email"; subject: string; body: string }
  | { channel: "whatsapp"; text: string };

export type DraftTrip = { destination?: string; departDate?: string; returnDate?: string };

/** yyyy-mm-dd → d.m (Israeli style, as in the option lines). */
function shortDate(iso: string): string {
  const [, m, d] = iso.split("-");
  return `${Number(d)}.${Number(m)}`;
}

/** Email subject in the draft's language: destination and dates when known. */
export function emailSubject(trip: DraftTrip, hebrew: boolean): string {
  const dates = [trip.departDate, trip.returnDate].filter((d): d is string => !!d).map(shortDate).join("–");
  const where = trip.destination ?? "";
  const detail = [where, dates].filter(Boolean).join(", ");
  if (hebrew) return detail ? `הצעות לנסיעה: ${detail}` : "הצעות לנסיעה";
  return detail ? `Travel options: ${detail}` : "Travel options";
}

/** No more than one empty line in a row, no trailing spaces: WhatsApp shows every line break. */
function tidy(text: string): string {
  return text
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The approved draft as Outlook (subject + body) or WhatsApp text, with real names. */
export function buildSendDraft(
  channel: SendChannel,
  emailDraft: string,
  trip: DraftTrip,
  companyTravelers: TravelerName[],
): SendDraft {
  const text = tidy(rehydrate(emailDraft, companyTravelers));
  if (channel === "whatsapp") return { channel, text };
  // Language of the draft itself: a Hebrew name put back into an English email does not make it Hebrew
  return { channel, subject: emailSubject(trip, isHebrew(emailDraft)), body: text };
}
