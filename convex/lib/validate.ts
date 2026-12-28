// Validation of the model's selection (architecture.md §4.4). Runs after the Zod schema check.
//
// 1. References: every alias exists in this call's map and has the right kind.
// 2. Recompute: the option must be one of the candidates; its total, colour and violations are
//    taken from the rule engine. The model's answer has no price field, and any amount of money
//    it writes in its own words is an error (ADR-19).
// 3. Sanity: the expected number of different options, dates and route match the request,
//    return after outbound, one {{OPTION_n}} placeholder per option in the email draft.
// Any error → the caller retries once with the error list, then needs_manual.
// Pure: no database, no network.
import { localDate } from "./rules";
import { comboKey, type ProposalCandidate, type SelectionContext, type TripForSelection } from "./selection";

export type SelectedOption = {
  outbound: string;
  return: string | null;
  hotel: string | null;
  rationale: string;
};

export type Selection = { options: SelectedOption[]; emailDraft: string };

export type ValidatedOption = { candidate: ProposalCandidate; rationale: string };

export type ValidationResult =
  | { ok: true; options: ValidatedOption[]; emailDraft: string }
  | { ok: false; errors: string[] };

// A number next to a currency sign, code or word, in either order.
const CURRENCY = String.raw`(?:\$|€|£|₪|USD|EUR|GBP|ILS|NIS|dollars?|euros?|דולר|יורו|ש["״]ח|שקלים|שקל)`;
const MONEY = new RegExp(String.raw`(?:${CURRENCY}\s?\d)|(?:\d[\d,.]*\s?${CURRENCY})`, "i");

const PLACEHOLDER = /\{\{\s*([^}]*?)\s*\}\}/g;

export function validateSelection(
  selection: Selection,
  ctx: SelectionContext,
  trip: TripForSelection,
): ValidationResult {
  const errors: string[] = [];

  if (selection.options.length !== ctx.expectedCount) {
    errors.push(`Expected exactly ${ctx.expectedCount} option(s), got ${selection.options.length}.`);
  }

  const seen = new Set<string>();
  const valid: ValidatedOption[] = [];
  selection.options.forEach((opt, i) => {
    const n = i + 1;
    const refErrors: string[] = [];
    const checkAlias = (alias: string | null, kind: ReadonlySet<string>, label: string) => {
      if (alias === null) return;
      if (!ctx.items.has(alias)) refErrors.push(`Option ${n}: ${label} "${alias}" does not exist in this list.`);
      else if (!kind.has(alias)) refErrors.push(`Option ${n}: "${alias}" is not a ${label}.`);
    };
    checkAlias(opt.outbound, ctx.outbound, "outbound flight");
    checkAlias(opt.return, ctx.inbound, "return flight");
    checkAlias(opt.hotel, ctx.hotels, "hotel");
    if (refErrors.length) {
      errors.push(...refErrors);
      return;
    }

    const key = comboKey(opt.outbound, opt.return, opt.hotel);
    const candidate = ctx.candidates.get(key);
    if (!candidate) {
      errors.push(`Option ${n}: ${[opt.outbound, opt.return, opt.hotel].filter(Boolean).join(" + ")} is not one of the candidate options.`);
      return;
    }
    if (seen.has(key)) {
      errors.push(`Option ${n} repeats an earlier option.`);
      return;
    }
    seen.add(key);
    errors.push(...sanity(candidate, trip, n));
    if (MONEY.test(opt.rationale)) errors.push(`Option ${n}: the rationale must not state prices or amounts.`);
    valid.push({ candidate, rationale: opt.rationale.trim() });
  });

  if (MONEY.test(selection.emailDraft)) {
    errors.push("The email draft must not state prices or amounts: use the {{OPTION_n}} placeholders.");
  }
  const placeholders = [...selection.emailDraft.matchAll(PLACEHOLDER)].map((m) => m[1]);
  for (let n = 1; n <= ctx.expectedCount; n++) {
    const count = placeholders.filter((p) => p === `OPTION_${n}`).length;
    if (count !== 1) errors.push(`The email draft must contain {{OPTION_${n}}} exactly once (found ${count}).`);
  }
  const allowed = new Set(Array.from({ length: ctx.expectedCount }, (_, i) => `OPTION_${i + 1}`));
  for (const p of placeholders) {
    if (!allowed.has(p)) errors.push(`Unknown placeholder {{${p}}} in the email draft.`);
  }

  return errors.length ? { ok: false, errors } : { ok: true, options: valid, emailDraft: selection.emailDraft };
}

/** Business sanity of one option against the request (route, dates, order). */
function sanity(c: ProposalCandidate, trip: TripForSelection, n: number): string[] {
  const errors: string[] = [];
  const out = c.outbound;
  if (out.origin !== trip.origin || out.destination !== trip.destination) {
    errors.push(`Option ${n}: the outbound flight does not fly ${trip.origin}→${trip.destination}.`);
  }
  if (!out.departAt || localDate(out.departAt) !== trip.departDate) {
    errors.push(`Option ${n}: the outbound flight does not leave on ${trip.departDate}.`);
  }
  if (trip.returnDate) {
    const back = c.inbound;
    if (!back) {
      errors.push(`Option ${n}: a return flight is required.`);
    } else {
      if (back.origin !== trip.destination || back.destination !== trip.origin) {
        errors.push(`Option ${n}: the return flight does not fly ${trip.destination}→${trip.origin}.`);
      }
      if (!back.departAt || localDate(back.departAt) !== trip.returnDate) {
        errors.push(`Option ${n}: the return flight does not leave on ${trip.returnDate}.`);
      }
      if (back.departAt && out.arriveAt && Date.parse(back.departAt) <= Date.parse(out.arriveAt)) {
        errors.push(`Option ${n}: the return flight leaves before the outbound flight lands.`);
      }
    }
  }
  return errors;
}
