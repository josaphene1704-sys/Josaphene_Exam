// PII scrubber and traveler pseudonymization (spec.md §6.4, architecture.md §5).
//
// Runs on every incoming text before it is stored and before any model call.
// Pure functions: no database, no network. The raw text never leaves the caller.
//
// - scrubPii():     card numbers, passports, Israeli IDs, CVV / expiry next to a card
// - pseudonymize(): traveler names → TRV-xxxx (the only identity the model sees)
// - rehydrate():    TRV-xxxx → display name, for drafts and the agent's screen

export type PiiKind = "card" | "passport" | "national_id";

export const CARD_PLACEHOLDER = "[CARD_REMOVED]";
export const PASSPORT_PLACEHOLDER = "[PASSPORT_REMOVED]";
export const ID_PLACEHOLDER = "[ID_REMOVED]";

// ---------- cards ----------

// 13-19 digits, optionally split by single spaces or dashes.
const CARD_CANDIDATE = /(?<![\d])\d(?:[ -]?\d){12,18}(?![\d])/g;

// Ways card numbers are written: one block, or the issuers' groupings.
// Anything else (e.g. an airline ticket "220-2696447260") is not a card.
function hasCardGrouping(candidate: string): boolean {
  const groups = candidate.split(/[ -]/);
  if (groups.length === 1) return true;
  const lengths = groups.map((g) => g.length);
  const allFourButLast = lengths.slice(0, -1).every((n) => n === 4) && lengths[lengths.length - 1] <= 4;
  const amexOrDiners = lengths.length === 3 && lengths[0] === 4 && lengths[1] === 6 && (lengths[2] === 5 || lengths[2] === 4);
  return allFourButLast || amexOrDiners;
}

export function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i]);
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

// CVV / expiry: removed only when a card was found in the same text.
const CVV_LABELLED = /(?:cvv2?|cvc|csc|קוד\s*(?:ה)?אבטחה|3\s*ספרות(?:\s*בגב)?)\s*[:\-]?\s*\d{3,4}(?!\d)/gi;
const EXPIRY_LABELLED = /(?:תוקף|תוקפו|exp(?:iry|ires|\.)?|valid\s*(?:thru|through|until))\s*[:\-]?\s*(?:0?[1-9]|1[0-2])\s*\/\s*(?:\d{4}|\d{2})(?!\d)/gi;
// Up to 40 characters after a removed card, on the same line
const NEAR_CARD = /\[CARD_REMOVED\][^\n]{0,40}/g;
const EXPIRY_OR_CVV = /(?<![\d/])(?:(?:0?[1-9]|1[0-2])\s*\/\s*(?:\d{4}|\d{2})|\d{3,4})(?![\d/])/g;

function isCard(candidate: string): boolean {
  const digits = candidate.replace(/\D/g, "");
  return digits.length >= 13 && digits.length <= 19 && hasCardGrouping(candidate) && luhnValid(digits);
}

function scrubCards(text: string, removed: Set<PiiKind>): string {
  let out = text.replace(CARD_CANDIDATE, (m) => {
    // The match can run into the next number ("4111 1111 1111 1111 12/28"):
    // take the longest leading run of groups that is a card, keep the rest.
    const parts = m.split(/([ -])/); // groups at even indexes, separators at odd
    for (let end = parts.length; end >= 1; end -= 2) {
      const head = parts.slice(0, end).join("");
      if (isCard(head)) {
        removed.add("card");
        return CARD_PLACEHOLDER + parts.slice(end).join("");
      }
    }
    return m;
  });
  if (!removed.has("card")) return out;

  out = out.replace(CVV_LABELLED, CARD_PLACEHOLDER).replace(EXPIRY_LABELLED, CARD_PLACEHOLDER);

  // Unlabelled expiry / CVV right after a removed card ("4111... 12/28 123")
  return out.replace(
    NEAR_CARD,
    (m) => CARD_PLACEHOLDER + m.slice(CARD_PLACEHOLDER.length).replace(EXPIRY_OR_CVV, CARD_PLACEHOLDER),
  );
}

// ---------- passports ----------

// A passport number up to 25 characters after a keyword (same line, no other digits in between):
// "דרכון 12345678", "Passport No: X1234567", "my passport number is AB1234567".
const PASSPORT_NEAR_KEYWORD =
  /((?:דרכון|passport|pass\s*no\.?)[^\d\n]{0,25}?)(?<![A-Za-z\d])([A-Za-z]{0,2}\d{6,9})(?![\dA-Za-z])/gi;
// MRZ: the machine-readable lines at the bottom of a scanned passport.
const MRZ_LINE = /(?<![A-Z0-9<])[A-Z0-9<]{30,44}(?![A-Z0-9<])/g;

function scrubPassports(text: string, removed: Set<PiiKind>): string {
  return text
    .replace(PASSPORT_NEAR_KEYWORD, (_m, prefix: string) => {
      removed.add("passport");
      return prefix + PASSPORT_PLACEHOLDER;
    })
    .replace(MRZ_LINE, (m) => {
      if (!m.includes("<<")) return m;
      removed.add("passport");
      return PASSPORT_PLACEHOLDER;
    });
}

// ---------- Israeli ID ----------

const NINE_DIGITS = /(?<![\d+])\d{9}(?![\d])/g;
const PHONE_LABEL_BEFORE = /(?:טל|טלפון|נייד|פקס|phone|tel|mobile|fax|cell)[^\d\n]{0,6}$/i;

export function israeliIdValid(id: string): boolean {
  if (!/^\d{9}$/.test(id)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    let d = Number(id[i]) * (i % 2 === 0 ? 1 : 2);
    if (d > 9) d -= 9;
    sum += d;
  }
  return sum % 10 === 0;
}

function scrubIsraeliIds(text: string, removed: Set<PiiKind>): string {
  return text.replace(NINE_DIGITS, (m, offset: number) => {
    if (!israeliIdValid(m)) return m;
    // A 9-digit landline ("טל: 035550100") can pass the check digit; keep labelled phones.
    if (PHONE_LABEL_BEFORE.test(text.slice(Math.max(0, offset - 15), offset))) return m;
    removed.add("national_id");
    return ID_PLACEHOLDER;
  });
}

// ---------- public API ----------

export type ScrubResult = { text: string; removed: PiiKind[] };

/** Remove card numbers, passports and Israeli IDs. Returns the clean text and what was removed. */
export function scrubPii(text: string): ScrubResult {
  const removed = new Set<PiiKind>();
  let out = scrubCards(text, removed);
  out = scrubPassports(out, removed);
  out = scrubIsraeliIds(out, removed);
  const order: PiiKind[] = ["card", "passport", "national_id"];
  return { text: out, removed: order.filter((k) => removed.has(k)) };
}

// ---------- pseudonymization ----------

export type TravelerName = { travelerRef: string; displayName: string };

// Latin letters, Hebrew letters and points (not the geresh / gershayim marks)
const LETTER = "A-Za-z\\u05B0-\\u05C7\\u05D0-\\u05EA";
// One-letter Hebrew prefixes (and, the, in, as, to, from, that): "ליואב" → "ל-TRV-NO10"
const HEBREW_PREFIX = "[ובכלמשה]";

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function nameRegex(name: string): RegExp {
  const isHebrew = /[\u05D0-\u05EA]/.test(name);
  // Prefixes only for Hebrew names of 3+ letters, so "שי" never matches inside "משי"
  const prefix = isHebrew && name.length >= 3 ? `(${HEBREW_PREFIX})?` : "()";
  return new RegExp(`(?<![${LETTER}])${prefix}${escapeRegExp(name)}(?![${LETTER}])`, "gu");
}

/**
 * Replace traveler names with their TRV refs.
 * - Every traveler of the company: by full display name.
 * - The sender (the identified traveler): also by first name, the way people sign.
 * First names of other travelers are not replaced: many are common words ("עמית" = colleague).
 * Pass the travelers of the request's own company only.
 */
export function pseudonymize(
  text: string,
  companyTravelers: TravelerName[],
  senderRef?: string,
): { text: string; replacedRefs: string[] } {
  const replaced = new Set<string>();
  const forms: { name: string; ref: string }[] = [];
  for (const t of companyTravelers) {
    forms.push({ name: t.displayName.trim(), ref: t.travelerRef });
    const first = t.displayName.trim().split(/\s+/)[0];
    if (t.travelerRef === senderRef && first !== t.displayName.trim()) {
      forms.push({ name: first, ref: t.travelerRef });
    }
  }
  // Longest first, so a full name is replaced before its first name
  forms.sort((a, b) => b.name.length - a.name.length);

  let out = text;
  for (const { name, ref } of forms) {
    if (name.length < 2) continue;
    out = out.replace(nameRegex(name), (_m, prefix: string | undefined) => {
      replaced.add(ref);
      return prefix ? `${prefix}-${ref}` : ref;
    });
  }
  return { text: out, replacedRefs: [...replaced] };
}

/** Put display names back for drafts and the agent's screen. Unknown refs stay as they are. */
export function rehydrate(text: string, companyTravelers: TravelerName[]): string {
  const byRef = new Map(companyTravelers.map((t) => [t.travelerRef, t.displayName]));
  return text.replace(/TRV-[A-Z]{2}\d{2,4}/g, (ref) => byRef.get(ref) ?? ref);
}
