// The night assistant's hard rules, in code and not in the prompt (spec.md §3.3, §9.3;
// architecture.md §2.2, ADR-24). The model never decides any of these:
// - emergency words → straight to the on-call agent, no conversation, no model call
// - verification before any booking detail: a PNR of this traveler in this company, or the last
//   4 digits of the company's office phone; two failed attempts → the on-call agent
// - which booking: the PNR the traveler gave, else the nearest active one
// - quotes: a quote the model gives is kept only if it is in the fare rules text word for word
// - the bot's fixed replies, in the traveler's language, always with the disclaimer
// Pure functions: no database, no network, no model.
import { localDay } from "./dates";

export type Language = "he" | "en";

/** Hebrew letters → Hebrew; anything else → English (spec.md §4: Hebrew or English only). */
export function detectLanguage(text: string): Language {
  return /[\u0590-\u05FF]/.test(text) ? "he" : "en";
}

// ---------- emergency ----------

// Hebrew: whole word, with up to two prefix letters ("ובתאונה", "לחירום"). English: whole word.
const HEBREW_PREFIX = "[ובהלמשכ]{0,2}";
const HEBREW_EMERGENCY = [
  "חירום",
  "רפואי(?:ת|ים|ות)?",
  "תאונ(?:ה|ת|ות)",
  "נתקעתי\\s+ב(?:ה)?(?:שדה|נמל\\s+התעופה)",
];
const ENGLISH_EMERGENCY = ["emergency", "medical", "accidents?", "stuck\\s+at\\s+the\\s+airport", "stranded\\s+at\\s+the\\s+airport"];

const EMERGENCY = new RegExp(
  [
    `(?<![\\p{L}\\p{N}])${HEBREW_PREFIX}(?:${HEBREW_EMERGENCY.join("|")})(?![\\p{L}\\p{N}])`,
    `(?<![\\p{L}\\p{N}])(?:${ENGLISH_EMERGENCY.join("|")})(?![\\p{L}\\p{N}])`,
  ].join("|"),
  "iu",
);

/**
 * An emergency word anywhere in the message. Deliberately broad ("זה לא חירום" also matches):
 * a false alarm costs the on-call agent one look, a missed emergency costs far more.
 */
export function isEmergency(text: string): boolean {
  return EMERGENCY.test(text);
}

// ---------- verification ----------

export const MAX_VERIFICATION_ATTEMPTS = 2;

/** The part of a booking the rules need (convex/schema.ts → bookings). */
export type BookingLike = {
  companyId: string;
  travelerId: string;
  pnr: string;
  status: "active" | "changed" | "cancelled";
  segments: { date: string }[];
};

const TOKEN6 = /(?<![A-Za-z0-9])[A-Za-z0-9]{6}(?![A-Za-z0-9])/g;

/**
 * Booking codes in a message: 6 letters/digits, upper case with at least one letter (K7QX2M,
 * ABCDEF), or typed in lower case with both a letter and a digit (k7qx2m). Ordinary words
 * ("Please", "cancel") are not codes.
 */
export function findPnrs(text: string): string[] {
  const out: string[] = [];
  for (const [token] of text.matchAll(TOKEN6)) {
    const hasLetter = /[A-Za-z]/.test(token);
    const hasDigit = /\d/.test(token);
    const upper = token === token.toUpperCase();
    if (!hasLetter || (!upper && !hasDigit)) continue;
    const pnr = token.toUpperCase();
    if (!out.includes(pnr)) out.push(pnr);
  }
  return out;
}

/** 4-digit groups standing alone ("0100", "03-555-0100"). */
function fourDigitGroups(text: string): string[] {
  return [...text.matchAll(/(?<!\d)\d{4}(?!\d)/g)].map(([m]) => m);
}

function segmentRange(b: BookingLike): { first: string; last: string } | null {
  if (b.segments.length === 0) return null;
  const dates = b.segments.map((s) => s.date).sort();
  return { first: dates[0], last: dates[dates.length - 1] };
}

/** The traveler's next active booking: not over yet (last segment today or later), earliest first. */
export function nearestActiveBooking<B extends BookingLike>(bookings: B[], now: number): B | null {
  const today = localDay(now).date;
  const upcoming = bookings
    .map((b) => ({ b, range: segmentRange(b) }))
    .filter((x) => x.b.status === "active" && x.range !== null && x.range.last >= today)
    .sort((x, y) => x.range!.first.localeCompare(y.range!.first));
  return upcoming[0]?.b ?? null;
}

export type VerifyInput<B extends BookingLike> = {
  traveler: { companyId: string; travelerId: string };
  bookings: B[]; // the caller loads this traveler's bookings; others are ignored here anyway
  officePhones: string[]; // the company's office numbers (company_contacts, kind "phone")
  now: number;
};

export type Verified<B> = { ok: true; method: "pnr" | "office_phone"; booking: B | null };

/**
 * Does this message verify the traveler? Only bookings of this traveler in this company count,
 * so a code from another company or another traveler never verifies (spec.md §6.5).
 * A PNR verifies even when that booking is cancelled (the bot then says so).
 * The office-phone code verifies the person; the booking is then the nearest active one.
 */
export function verifyTraveler<B extends BookingLike>(text: string, input: VerifyInput<B>): Verified<B> | { ok: false } {
  const own = input.bookings.filter(
    (b) => b.companyId === input.traveler.companyId && b.travelerId === input.traveler.travelerId,
  );
  for (const pnr of findPnrs(text)) {
    const booking = own.find((b) => b.pnr.toUpperCase() === pnr);
    if (booking) return { ok: true, method: "pnr", booking };
  }
  const codes = new Set(input.officePhones.map((p) => p.replace(/\D/g, "").slice(-4)).filter((c) => c.length === 4));
  if (fourDigitGroups(text).some((g) => codes.has(g))) {
    return { ok: true, method: "office_phone", booking: nearestActiveBooking(own, input.now) };
  }
  return { ok: false };
}

export type VerificationState = { askedForCode: boolean; failedAttempts: number };

export type EscalationReason = "emergency" | "failed_verification";

export type VerificationStep<B> =
  | { kind: "escalate"; reason: EscalationReason; failedAttempts: number }
  | { kind: "verified"; method: "pnr" | "office_phone"; booking: B | null }
  | { kind: "ask_code"; retry: boolean; failedAttempts: number };

/**
 * One traveler message before verification. The first message is the request itself: a wrong
 * code in it is not a failed attempt, because the bot has not asked for one yet. After the bot
 * asked, every message that does not verify is a failed attempt.
 */
export function verificationStep<B extends BookingLike>(
  state: VerificationState,
  text: string,
  input: VerifyInput<B>,
): VerificationStep<B> {
  if (isEmergency(text)) return { kind: "escalate", reason: "emergency", failedAttempts: state.failedAttempts };
  const result = verifyTraveler(text, input);
  if (result.ok) return { kind: "verified", method: result.method, booking: result.booking };
  if (!state.askedForCode) return { kind: "ask_code", retry: false, failedAttempts: state.failedAttempts };
  const failedAttempts = state.failedAttempts + 1;
  if (failedAttempts >= MAX_VERIFICATION_ATTEMPTS) {
    return { kind: "escalate", reason: "failed_verification", failedAttempts };
  }
  return { kind: "ask_code", retry: true, failedAttempts };
}

// ---------- quotes ----------

export const MIN_QUOTE_CHARS = 8;

const normalizeSpaces = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * Keep only quotes that appear in the fare rules text word for word (spaces and line breaks
 * aside). Anything else is dropped: the bot never shows a term that is not on the ticket.
 */
export function verifyQuotes(quotes: string[], fareRulesText: string): { kept: string[]; dropped: string[] } {
  const source = normalizeSpaces(fareRulesText);
  const kept: string[] = [];
  const dropped: string[] = [];
  for (const quote of quotes) {
    const q = normalizeSpaces(quote);
    if (q.length >= MIN_QUOTE_CHARS && source.includes(q)) {
      if (!kept.includes(q)) kept.push(q);
    } else {
      dropped.push(quote);
    }
  }
  return { kept, dropped };
}

/** Numbers in the model's answer (fees, dates, hours) that appear in none of the sources. */
export function numbersNotIn(text: string, sources: string[]): string[] {
  const all = sources.join("\n");
  const missing: string[] = [];
  for (const [n] of text.matchAll(/\d+(?:[.,:]\d+)*/g)) {
    if (!all.includes(n) && !missing.includes(n)) missing.push(n);
  }
  return missing;
}

/** The model's explanation, then the verified quotes, rendered in code. */
export function explanationReply(answer: string, quotes: string[], language: Language): string {
  const heading = language === "he" ? "מתוך תנאי הכרטיס:" : "From your ticket conditions:";
  const lines = quotes.map((q) => (language === "he" ? `«${q}»` : `"${q}"`));
  return [answer.trim(), "", heading, ...lines].join("\n");
}

// ---------- the bot's fixed replies ----------

/** On every bot reply (spec.md §3.3). */
export const DISCLAIMER: Record<Language, string> = {
  he: "המידע לפי תנאי הכרטיס. ביצוע שינוי מתבצע רק על ידי נציג.",
  en: "This information is based on your ticket conditions. Changes are made only by an agent.",
};

export const BOT_TEXTS = {
  ask_code: {
    he: "כדי לעזור עם ההזמנה צריך קודם לאמת את הזהות שלך. אפשר לשלוח את קוד ההזמנה (6 תווים), או את 4 הספרות האחרונות של הטלפון המשרדי בחברה.",
    en: "To help with your booking, we first need to verify your identity. Please send your booking code (6 characters), or the last 4 digits of your company's office phone number.",
  },
  ask_code_retry: {
    he: "הקוד לא תואם לפרטים שלנו. אפשר לנסות שוב פעם אחת.",
    en: "That code does not match our records. You can try once more.",
  },
  escalated_failed_verification: {
    he: "לא הצלחנו לאמת את הפרטים. הפנייה הועברה לתורן, והוא יחזור אליך עד 20 דקות.",
    en: "We could not verify your details. Your request was passed to the on-call agent, who will get back to you within 20 minutes.",
  },
  escalated_emergency: {
    he: "קיבלנו. הפנייה הועברה מיד לתורן, והוא יחזור אליך בהקדם. אם יש סכנה מיידית, יש לפנות גם לשירותי החירום המקומיים.",
    en: "Received. Your request was passed to the on-call agent right away, who will get back to you as soon as possible. If anyone is in immediate danger, please also contact local emergency services.",
  },
  ticket_received: {
    he: "הפנייה שלך התקבלה, התורן יחזור אליך עד 20 דקות.",
    en: "Your request was received. The on-call agent will get back to you within 20 minutes.",
  },
  terms_not_found: {
    he: "התנאי הזה לא מופיע בתנאי הכרטיס. התורן יבדוק אותו ויחזור אליך.",
    en: "This is not covered in your ticket conditions. The on-call agent will check it and get back to you.",
  },
  message_added: {
    he: "ההודעה נוספה לפנייה שלך. התורן יחזור אליך עד 20 דקות.",
    en: "Your message was added to your request. The on-call agent will get back to you within 20 minutes.",
  },
  new_trip_handed_off: {
    he: "הבקשה לנסיעה חדשה הועברה לסוכן הנסיעות, שיחזור אליך בשעות הפעילות.",
    en: "Your new trip request was passed to a travel agent, who will get back to you during business hours.",
  },
  no_active_booking: {
    he: "לא נמצאה הזמנה פעילה. הפנייה הועברה לתורן, והוא יחזור אליך עד 20 דקות.",
    en: "No active booking was found. Your request was passed to the on-call agent, who will get back to you within 20 minutes.",
  },
} as const satisfies Record<string, Record<Language, string>>;

export type BotTextKey = keyof typeof BOT_TEXTS;

/** Any bot text (fixed or written by the model) with the disclaimer at the end. */
export function withDisclaimer(text: string, language: Language): string {
  return `${text.trim()}\n\n${DISCLAIMER[language]}`;
}

/** A fixed bot reply, with the disclaimer. */
export function botReply(key: BotTextKey, language: Language): string {
  return withDisclaimer(BOT_TEXTS[key][language], language);
}
