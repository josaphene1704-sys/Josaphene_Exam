// Candidate options for a proposal (spec.md §3.2 steps 6-7).
//
// Builds every outbound × return × hotel combination from the adapter's results,
// scores each one with the rule engine, and keeps the best ones for the model to pick from.
// Pure: no database. The model later picks 3 of these by alias; it never sees anything else.
import { evaluateTrip, type Compliance, type FlightInput, type HotelInput, type Policy, type TripEvaluation } from "./rules";

export const MAX_CANDIDATES = 30;

export type CandidateInput<F extends FlightInput, H extends HotelInput> = {
  outbound: readonly F[];
  inbound?: readonly F[]; // omitted for one-way; [] = return needed but no flight found
  hotels?: readonly H[]; // omitted when no hotel is needed; [] = needed but none found
  travelers: number;
  nights: number;
  rooms?: number;
  requestDate: string; // yyyy-mm-dd, Asia/Jerusalem
  policy: Policy;
  max?: number;
};

export type Candidate<F, H> = {
  outbound: F;
  inbound?: F;
  hotel?: H;
  evaluation: TripEvaluation;
};

const RANK: Record<Compliance, number> = { green: 0, yellow: 1, red: 2 };

type HotelIdentity = HotelInput & { companyId?: unknown; hotelName?: string };

/**
 * When a company has a negotiated rate for a hotel, drop the public rate of the same hotel:
 * the agent should only see the price the company actually pays.
 */
export function preferNegotiatedRates<H extends HotelIdentity>(hotels: readonly H[]): H[] {
  const negotiated = new Set(
    hotels.filter((h) => h.companyId !== undefined).map((h) => `${h.city}|${h.hotelName}`),
  );
  return hotels.filter((h) => h.companyId !== undefined || !negotiated.has(`${h.city}|${h.hotelName}`));
}

/** All combinations, scored by the rule engine; green first, then yellow, then red; cheaper first within a colour. */
export function buildCandidates<F extends FlightInput, H extends HotelIdentity>(
  input: CandidateInput<F, H>,
): Candidate<F, H>[] {
  // A return or a hotel was asked for but nothing is available: no complete option exists
  if (input.inbound !== undefined && input.inbound.length === 0) return [];
  if (input.hotels !== undefined && input.hotels.length === 0) return [];
  const inbound: (F | undefined)[] = input.inbound ? [...input.inbound] : [undefined];
  const hotels: (H | undefined)[] = input.hotels ? preferNegotiatedRates(input.hotels) : [undefined];

  const all: Candidate<F, H>[] = [];
  for (const out of input.outbound) {
    for (const back of inbound) {
      for (const hotel of hotels) {
        const evaluation = evaluateTrip(
          {
            outbound: out,
            outboundLeg: input.outbound,
            inbound: back,
            inboundLeg: input.inbound,
            hotel,
            travelers: input.travelers,
            nights: input.nights,
            rooms: input.rooms,
            requestDate: input.requestDate,
          },
          input.policy,
        );
        all.push({ outbound: out, ...(back ? { inbound: back } : {}), ...(hotel ? { hotel } : {}), evaluation });
      }
    }
  }

  all.sort(
    (a, b) =>
      RANK[a.evaluation.compliance] - RANK[b.evaluation.compliance] ||
      a.evaluation.total.amount - b.evaluation.total.amount,
  );
  return all.slice(0, input.max ?? MAX_CANDIDATES);
}
