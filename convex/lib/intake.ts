// Incoming request text and sender, before anything is stored (spec.md §6.4, architecture.md §5.1).
// Pure functions: no database, no network. Used by requests.submit and by the seed,
// so a seeded request and a live one go through exactly the same path.
import { pseudonymize, scrubPii, type PiiKind, type TravelerName } from "./pii";

/** Longest message accepted (about 2,000 tokens, the classifier's input cap in architecture.md §6.4). */
export const MAX_REQUEST_CHARS = 8000;

/**
 * PII removed first, then traveler names → TRV refs (this company's travelers only).
 * The result is the only form of the text that is ever stored.
 */
export function prepareRequestText(
  text: string,
  companyTravelers: TravelerName[],
  senderRef?: string,
): { scrubbedText: string; piiRemoved: PiiKind[] } {
  const scrubbed = scrubPii(text);
  return {
    scrubbedText: pseudonymize(scrubbed.text, companyTravelers, senderRef).text,
    piiRemoved: scrubbed.removed,
  };
}

export type Sender = { kind: "email"; email: string; domain: string } | { kind: "phone"; phone: string };

/**
 * An email address or a phone number, normalized the way travelers and contacts are stored:
 * lower-case email, phone in +972 form. null when it is neither.
 */
export function parseSender(from: string): Sender | null {
  const value = from.trim();
  if (value.includes("@")) {
    const email = value.toLowerCase();
    const match = /^[^\s@]+@([^\s@]+\.[^\s@]+)$/.exec(email);
    return match ? { kind: "email", email, domain: match[1] } : null;
  }
  let digits = value.replace(/[\s\-().]/g, "");
  if (digits.startsWith("00")) digits = `+${digits.slice(2)}`;
  if (/^0\d{8,9}$/.test(digits)) digits = `+972${digits.slice(1)}`;
  if (/^972\d{8,9}$/.test(digits)) digits = `+${digits}`;
  return /^\+\d{8,15}$/.test(digits) ? { kind: "phone", phone: digits } : null;
}
