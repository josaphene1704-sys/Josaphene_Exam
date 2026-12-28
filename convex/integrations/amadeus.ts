// Amadeus adapter (architecture.md §1.4, ADR-08).
//
// One interface, two implementations, chosen by AMADEUS_MODE:
// - simulator (prototype): reads the synthetic catalog in flights_hotels
// - api (implementation phase): Amadeus Enterprise APIs, read-only. Not built yet.
// The rest of the code only sees AmadeusAdapter, so switching needs no logic change.
//
// An adapter is created for ONE company (architecture.md §3.3, layer 6): it returns
// public items plus that company's negotiated rates, never another company's.
import type { Doc, Id } from "../_generated/dataModel";
import { env, type QueryCtx } from "../_generated/server";
import { localDate } from "../lib/rules";

export type FlightOffer = Doc<"flights_hotels"> & { kind: "flight" };
export type HotelOffer = Doc<"flights_hotels"> & { kind: "hotel" };

export type FlightQuery = { origin: string; destination: string; date: string }; // date: yyyy-mm-dd, local departure
export type HotelQuery = { city: string; checkIn: string; checkOut: string }; // yyyy-mm-dd

export interface AmadeusAdapter {
  searchFlights(q: FlightQuery): Promise<FlightOffer[]>;
  searchHotels(q: HotelQuery): Promise<HotelOffer[]>;
}

// Far above the synthetic catalog per route / city; a guard against unbounded reads.
const MAX_ITEMS_PER_ROUTE = 200;

/** Public items, plus negotiated rates of this company only. */
function visibleTo(companyId: Id<"companies">) {
  return (item: Doc<"flights_hotels">) => item.companyId === undefined || item.companyId === companyId;
}

/** The night before check-out: the last night the rate has to cover. */
function lastNight(checkOut: string): string {
  const d = new Date(`${checkOut}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

export class SimulatorAmadeus implements AmadeusAdapter {
  constructor(
    private readonly ctx: QueryCtx,
    private readonly companyId: Id<"companies">,
  ) {}

  async searchFlights(q: FlightQuery): Promise<FlightOffer[]> {
    const items = await this.ctx.db
      .query("flights_hotels")
      .withIndex("by_kind_route", (x) =>
        x.eq("kind", "flight").eq("origin", q.origin).eq("destination", q.destination),
      )
      .take(MAX_ITEMS_PER_ROUTE);
    return items
      .filter(visibleTo(this.companyId))
      .filter((f) => f.departAt !== undefined && localDate(f.departAt) === q.date) as FlightOffer[];
  }

  async searchHotels(q: HotelQuery): Promise<HotelOffer[]> {
    if (q.checkOut <= q.checkIn) return [];
    const items = await this.ctx.db
      .query("flights_hotels")
      .withIndex("by_kind_city", (x) => x.eq("kind", "hotel").eq("city", q.city))
      .take(MAX_ITEMS_PER_ROUTE);
    const last = lastNight(q.checkOut);
    // ISO dates compare correctly as strings
    return items
      .filter(visibleTo(this.companyId))
      .filter((h) => (h.validFrom ?? q.checkIn) <= q.checkIn && last <= (h.validTo ?? last)) as HotelOffer[];
  }
}

export class AmadeusApiNotConfigured extends Error {
  constructor() {
    super("AMADEUS_MODE=api is not available in the prototype (read-only API comes in the implementation phase)");
    this.name = "AmadeusApiNotConfigured";
  }
}

export type AmadeusMode = "simulator" | "api";

/** The adapter for one company, per AMADEUS_MODE (default: simulator). `mode` is overridable for tests. */
export function amadeusFor(
  ctx: QueryCtx,
  companyId: Id<"companies">,
  mode: AmadeusMode = env.AMADEUS_MODE ?? "simulator",
): AmadeusAdapter {
  if (mode === "api") throw new AmadeusApiNotConfigured();
  return new SimulatorAmadeus(ctx, companyId);
}
