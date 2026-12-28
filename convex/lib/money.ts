// Money arithmetic for proposals (spec.md §3.2: prices come from the DB, totals are computed in code).
// Amounts are in major units (e.g. USD 435.5). Different currencies are never mixed silently.
import type { Infer } from "convex/values";
import type { money } from "../schema";

export type Money = Infer<typeof money>;

export class CurrencyMismatchError extends Error {
  constructor(a: string, b: string) {
    super(`Currency mismatch: ${a} vs ${b}. Convert explicitly before comparing or adding.`);
    this.name = "CurrencyMismatchError";
  }
}

export function assertSameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) throw new CurrencyMismatchError(a.currency, b.currency);
}

/** Round to cents, so 0.1 + 0.2 sums stay exact in totals. */
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function multiply(m: Money, factor: number): Money {
  return { amount: round2(m.amount * factor), currency: m.currency };
}

/** Sum of one or more amounts in the same currency. */
export function sum(items: readonly Money[]): Money {
  if (items.length === 0) throw new Error("sum() needs at least one amount (the currency is unknown)");
  const currency = items[0].currency;
  let total = 0;
  for (const m of items) {
    assertSameCurrency(items[0], m);
    total += m.amount;
  }
  return { amount: round2(total), currency };
}

/** How far `price` is above `cap`, in percent (0 when at or below the cap). */
export function percentOver(price: Money, cap: Money): number {
  assertSameCurrency(price, cap);
  if (price.amount <= cap.amount) return 0;
  return ((price.amount - cap.amount) / cap.amount) * 100;
}

export type TripPricing = {
  outbound: Money;
  inbound?: Money;
  hotelNightly?: Money;
  travelers: number;
  nights: number;
  rooms?: number; // defaults to one room per traveler
};

/** Trip total: (outbound + return) × travelers + nightly price × nights × rooms. */
export function tripTotal(t: TripPricing): Money {
  if (!Number.isInteger(t.travelers) || t.travelers < 1) throw new Error("travelers must be a positive integer");
  if (!Number.isInteger(t.nights) || t.nights < 0) throw new Error("nights must be a non-negative integer");
  const rooms = t.rooms ?? t.travelers;
  const parts: Money[] = [multiply(t.outbound, t.travelers)];
  if (t.inbound) parts.push(multiply(t.inbound, t.travelers));
  if (t.hotelNightly && t.nights > 0) parts.push(multiply(t.hotelNightly, t.nights * rooms));
  return sum(parts);
}

/** "1,234.5 USD". Plain string code: no Intl, so it behaves the same in every runtime. */
export function formatMoney(m: Money): string {
  const [int, frac] = String(round2(Math.abs(m.amount))).split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${m.amount < 0 ? "-" : ""}${grouped}${frac ? "." + frac : ""} ${m.currency}`;
}
