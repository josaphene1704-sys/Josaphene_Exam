// Reconciliation matcher (spec.md §3.4 steps 2-4, §9.4; architecture.md §2.3, ADR-29).
// Pure code: no DB, no model. One company and one period per call. The model never decides
// whether a line matches or what an amount is: it only explains what this file computed.
//
// Unit of work = a "ticket": one Amadeus trip line and the Priority invoices for it, keyed by
// ticket number (fallback: PNR + traveler). Each ticket gets at most one discrepancy.
//   1. Trip ↔ invoice by identifier: charge_without_trip, trip_without_charge, duplicate_charge,
//      amount_diff (invoice vs trip).
//   2. Client expense line ↔ ticket: by PNR (+ traveler), then fuzzy on leftovers (same traveler,
//      ±2 days, ±3%) = a suggested match, never a discrepancy by itself. Then amount_diff
//      (invoice vs client line) and missing_in_client_report.
import type { Money } from "./money";

export type DiscrepancyType =
  | "charge_without_trip"
  | "trip_without_charge"
  | "amount_diff"
  | "duplicate_charge"
  | "missing_in_client_report";

export type TripLineIn = {
  id: string;
  companyId: string;
  pnr: string;
  ticketNumber?: string;
  travelerRef: string;
  serviceDate: string; // yyyy-mm-dd
  amount: Money;
};

export type InvoiceIn = {
  id: string;
  companyId: string;
  invoiceNumber: string;
  pnr?: string;
  ticketNumber?: string;
  travelerRef?: string;
  serviceDate: string;
  amount: Money;
};

export type ExpenseLineIn = {
  id: string;
  companyId: string;
  pnr?: string;
  travelerRef?: string;
  serviceDate: string;
  amount: Money;
};

export type Thresholds = {
  amountDiffPercent: number; // discrepancy when |diff| > max(amountDiffMin, percent of the invoice)
  amountDiffMin: number; // in the line's currency (ILS in the data)
  fuzzyDateDays: number;
  fuzzyAmountPercent: number;
};

/** spec.md §3.4 and architecture.md §2.3; the same values as data/expected/reconciliation.json. */
export const DEFAULT_THRESHOLDS: Thresholds = {
  amountDiffPercent: 1,
  amountDiffMin: 5,
  fuzzyDateDays: 2,
  fuzzyAmountPercent: 3,
};

export type Discrepancy = {
  type: DiscrepancyType;
  ticketNumber?: string;
  pnr?: string;
  travelerRef?: string;
  tripLineId?: string;
  invoiceIds: string[]; // all invoices of the ticket (2+ for duplicate_charge)
  expenseLineId?: string;
  /** amount_diff only: which side the invoice was compared with. */
  against?: "trip" | "expense";
  /** amount_diff only: invoice minus the other side (trip, or the client line). */
  amountDiff?: Money;
  /** amount_diff only: the two sides are in different currencies and were not compared. */
  currencyMismatch?: true;
  /** The source amounts, for the explanation and its check (part 2). Computed, never from a model. */
  amounts: { trip?: Money; invoice?: Money; expense?: Money };
};

export type SuggestedMatch = {
  ticketNumber?: string;
  pnr?: string;
  invoiceId: string;
  expenseLineId: string;
  dayDiff: number;
  amountDiff: Money; // invoice minus the client line
};

export type WithinTolerance = {
  ticketNumber?: string;
  pnr?: string;
  invoiceId: string;
  against: "trip" | "expense";
  amountDiff: Money; // not zero, at or under the threshold
};

export type MatchResult = {
  discrepancies: Discrepancy[];
  suggestedMatches: SuggestedMatch[];
  withinTolerance: WithinTolerance[];
  /** Client expense lines with no invoice and no trip: shown to the accountant, never dropped. */
  unmatchedExpenseLineIds: string[];
  stats: {
    totalLines: number; // tickets + unmatched client lines
    exactMatched: number; // tickets with trip, invoice and client line, no discrepancy
    fuzzyMatched: number; // the same, through a suggested match
    discrepancies: number;
  };
};

type Ticket = {
  key: string;
  trip?: TripLineIn;
  invoices: InvoiceIn[]; // in input order; the first is the one compared
  expense?: ExpenseLineIn;
  suggested?: SuggestedMatch;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

function diff(a: Money, b: Money): Money {
  return { amount: round2(a.amount - b.amount), currency: a.currency };
}

/** Whole days between two yyyy-mm-dd dates (absolute). */
export function dayDiff(a: string, b: string): number {
  return Math.abs(Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000));
}

/** "over" = a discrepancy; "within" = a small difference under the threshold; "equal" = none. */
export function compareAmounts(
  invoice: Money,
  other: Money,
  t: Thresholds,
): "equal" | "within" | "over" | "currency_mismatch" {
  if (invoice.currency !== other.currency) return "currency_mismatch";
  const d = Math.abs(round2(invoice.amount - other.amount));
  if (d === 0) return "equal";
  const limit = Math.max(t.amountDiffMin, (Math.abs(invoice.amount) * t.amountDiffPercent) / 100);
  return d > limit ? "over" : "within";
}

const pnrKey = (pnr: string, traveler?: string) => `P:${pnr}|${traveler ?? ""}`;

/** Every row must belong to one company: a mixed input is a bug in the caller (tenant isolation). */
function assertOneCompany(rows: { companyId: string }[]): void {
  const ids = new Set(rows.map((r) => r.companyId));
  if (ids.size > 1) throw new Error(`reconcile() got rows of ${ids.size} companies; call it once per company`);
}

export function reconcile(
  input: { trips: TripLineIn[]; invoices: InvoiceIn[]; expenses: ExpenseLineIn[] },
  t: Thresholds = DEFAULT_THRESHOLDS,
): MatchResult {
  const { trips, invoices, expenses } = input;
  assertOneCompany([...trips, ...invoices, ...expenses]);

  // ---------- 1. tickets: trip lines and the invoices for them ----------
  const tickets = new Map<string, Ticket>();
  const tripByTicket = new Map<string, string>(); // ticketNumber → key
  const tripByPnr = new Map<string, string[]>(); // pnr → keys (several travelers can share a PNR)
  const ticketOf = (key: string) => {
    let tk = tickets.get(key);
    if (!tk) tickets.set(key, (tk = { key, invoices: [] }));
    return tk;
  };

  for (const trip of trips) {
    let key = trip.ticketNumber ? `T:${trip.ticketNumber}` : pnrKey(trip.pnr, trip.travelerRef);
    if (tickets.get(key)?.trip) key = `${key}#${trip.id}`; // same ticket twice in Amadeus: keep both
    ticketOf(key).trip = trip;
    if (trip.ticketNumber && !tripByTicket.has(trip.ticketNumber)) tripByTicket.set(trip.ticketNumber, key);
    tripByPnr.set(trip.pnr, [...(tripByPnr.get(trip.pnr) ?? []), key]);
  }

  for (const inv of invoices) {
    let key: string;
    if (inv.ticketNumber) {
      key = tripByTicket.get(inv.ticketNumber) ?? `T:${inv.ticketNumber}`;
    } else if (inv.pnr) {
      // No ticket number: the trip with this PNR and traveler, or the only trip with this PNR.
      const keys = (tripByPnr.get(inv.pnr) ?? []).filter(
        (k) => !inv.travelerRef || tickets.get(k)?.trip?.travelerRef === inv.travelerRef,
      );
      key = keys.length === 1 ? keys[0] : pnrKey(inv.pnr, inv.travelerRef);
    } else {
      key = `I:${inv.id}`; // nothing to match on
    }
    ticketOf(key).invoices.push(inv);
  }

  const ticketPnr = (tk: Ticket) => tk.trip?.pnr ?? tk.invoices[0]?.pnr;
  const ticketTraveler = (tk: Ticket) => tk.trip?.travelerRef ?? tk.invoices[0]?.travelerRef;
  const billed = [...tickets.values()].filter((tk) => tk.invoices.length > 0);

  // ---------- 2a. client lines by PNR (+ traveler) ----------
  const leftovers: ExpenseLineIn[] = [];
  for (const exp of expenses) {
    const candidates = exp.pnr
      ? billed.filter(
          (tk) =>
            !tk.expense &&
            ticketPnr(tk) === exp.pnr &&
            (!exp.travelerRef || !ticketTraveler(tk) || ticketTraveler(tk) === exp.travelerRef),
        )
      : [];
    if (candidates.length === 0) {
      leftovers.push(exp);
      continue;
    }
    // Several tickets on one PNR (flight + hotel): the closest amount in the same currency.
    const distance = (tk: Ticket) => {
      const inv = tk.invoices[0].amount;
      return inv.currency === exp.amount.currency ? Math.abs(inv.amount - exp.amount.amount) : Infinity;
    };
    candidates.sort((a, b) => distance(a) - distance(b));
    candidates[0].expense = exp;
  }

  // ---------- 2b. fuzzy on leftovers: same traveler, ±days, ±% (a suggested match) ----------
  const unmatched: ExpenseLineIn[] = [];
  for (const exp of leftovers) {
    const scored = billed
      .filter((tk) => !tk.expense && exp.travelerRef && ticketTraveler(tk) === exp.travelerRef)
      .map((tk) => {
        const inv = tk.invoices[0];
        const days = dayDiff(inv.serviceDate, exp.serviceDate);
        const ok =
          inv.amount.currency === exp.amount.currency &&
          days <= t.fuzzyDateDays &&
          Math.abs(inv.amount.amount - exp.amount.amount) <= (Math.abs(inv.amount.amount) * t.fuzzyAmountPercent) / 100;
        return { tk, days, amountGap: Math.abs(inv.amount.amount - exp.amount.amount), ok };
      })
      .filter((s) => s.ok)
      .sort((a, b) => a.days - b.days || a.amountGap - b.amountGap);
    const [best, next] = scored;
    const tie = best && next && next.days === best.days && next.amountGap === best.amountGap;
    if (!best || tie) {
      unmatched.push(exp); // no candidate, or two equally good: a person decides
      continue;
    }
    const inv = best.tk.invoices[0];
    best.tk.expense = exp;
    best.tk.suggested = {
      ticketNumber: best.tk.trip?.ticketNumber ?? inv.ticketNumber,
      pnr: ticketPnr(best.tk),
      invoiceId: inv.id,
      expenseLineId: exp.id,
      dayDiff: best.days,
      amountDiff: diff(inv.amount, exp.amount),
    };
  }

  // A client line for a trip that was never invoiced belongs to that ticket's discrepancy.
  const unmatchedExpenseLineIds: string[] = [];
  for (const exp of unmatched) {
    const tk = exp.pnr
      ? [...tickets.values()].find(
          (x) =>
            x.invoices.length === 0 &&
            !x.expense &&
            x.trip?.pnr === exp.pnr &&
            (!exp.travelerRef || x.trip?.travelerRef === exp.travelerRef),
        )
      : undefined;
    if (tk) tk.expense = exp;
    else unmatchedExpenseLineIds.push(exp.id);
  }

  // ---------- 3. one discrepancy per ticket, by precedence (ADR-29) ----------
  const discrepancies: Discrepancy[] = [];
  const withinTolerance: WithinTolerance[] = [];
  const suggestedMatches: SuggestedMatch[] = [];
  let exactMatched = 0;
  let fuzzyMatched = 0;
  const ids = (tk: Ticket) => ({
    ticketNumber: tk.trip?.ticketNumber ?? tk.invoices[0].ticketNumber,
    pnr: ticketPnr(tk),
    invoiceId: tk.invoices[0].id,
  });

  for (const tk of tickets.values()) {
    const inv = tk.invoices[0];
    const base = {
      ticketNumber: tk.trip?.ticketNumber ?? inv?.ticketNumber,
      pnr: ticketPnr(tk),
      travelerRef: ticketTraveler(tk),
      tripLineId: tk.trip?.id,
      invoiceIds: tk.invoices.map((i) => i.id),
      expenseLineId: tk.expense?.id,
      amounts: { trip: tk.trip?.amount, invoice: inv?.amount, expense: tk.expense?.amount },
    };
    const add = (type: DiscrepancyType, extra: Partial<Discrepancy> = {}) =>
      discrepancies.push({ type, ...base, ...extra });

    if (!tk.trip) {
      add("charge_without_trip");
      continue;
    }
    if (!inv) {
      add("trip_without_charge");
      continue;
    }
    if (tk.invoices.length > 1) {
      add("duplicate_charge");
      continue;
    }

    const vsTrip = compareAmounts(inv.amount, tk.trip.amount, t);
    if (vsTrip === "over") {
      add("amount_diff", { against: "trip", amountDiff: diff(inv.amount, tk.trip.amount) });
      continue;
    }
    if (vsTrip === "currency_mismatch") {
      add("amount_diff", { against: "trip", currencyMismatch: true });
      continue;
    }
    if (vsTrip === "within") {
      withinTolerance.push({ ...ids(tk), against: "trip", amountDiff: diff(inv.amount, tk.trip.amount) });
    }

    if (!tk.expense) {
      add("missing_in_client_report");
      continue;
    }
    if (tk.suggested) {
      // The fuzzy rule already bounded the gap (±%); a person confirms the pairing.
      suggestedMatches.push(tk.suggested);
      fuzzyMatched++;
      continue;
    }
    const vsClient = compareAmounts(inv.amount, tk.expense.amount, t);
    if (vsClient === "over") {
      add("amount_diff", { against: "expense", amountDiff: diff(inv.amount, tk.expense.amount) });
      continue;
    }
    if (vsClient === "currency_mismatch") {
      add("amount_diff", { against: "expense", currencyMismatch: true });
      continue;
    }
    if (vsClient === "within") {
      withinTolerance.push({ ...ids(tk), against: "expense", amountDiff: diff(inv.amount, tk.expense.amount) });
    }
    exactMatched++;
  }

  return {
    discrepancies,
    suggestedMatches,
    withinTolerance,
    unmatchedExpenseLineIds,
    stats: {
      totalLines: tickets.size + unmatchedExpenseLineIds.length,
      exactMatched,
      fuzzyMatched,
      discrepancies: discrepancies.length,
    },
  };
}
