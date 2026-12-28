// Option selection: what the model sees, and the email text built in code (spec.md §3.2 step 8).
//
// - Catalog items get short aliases (F1, F2... for flights, H1... for hotels, ADR-13). Each candidate
//   combination is shown with the colour, violations and total computed by the rule engine.
// - Only the request's company's policy and catalog items (public or this company's) may enter the
//   prompt (architecture.md §3.3, layer 4). Anything else is an error, not a silent filter.
// - The model never writes a price (ADR-19): its email draft holds {{OPTION_n}} placeholders, and
//   renderEmail() fills them here from the database values.
// Pure: no database, no network.
import type { Doc, Id } from "../_generated/dataModel";
import { clientMessage } from "../ai/clientMessage";
import type { Candidate } from "./candidates";
import { formatMoney } from "./money";
import type { Citation, PolicyRules } from "./rules";

export type Item = Doc<"flights_hotels">;
export type ProposalCandidate = Candidate<Item, Item>;

export type TripForSelection = {
  origin: string;
  destination: string;
  departDate: string;
  returnDate?: string;
  departTimePreference?: string;
  travelerCount: number;
  needsHotel: boolean;
  hotelPreference?: string;
  notes?: string;
};

export type PolicyForPrompt = {
  companyId: Id<"companies">;
  version: number;
  rules: PolicyRules;
  citations: readonly Citation[];
};

/** Everything the validator needs to check the model's answer for this one call. */
export type SelectionContext = {
  items: ReadonlyMap<string, Item>; // alias → catalog item
  outbound: ReadonlySet<string>; // aliases of outbound flights
  inbound: ReadonlySet<string>; // aliases of return flights
  hotels: ReadonlySet<string>; // aliases of hotels
  candidates: ReadonlyMap<string, ProposalCandidate>; // comboKey → candidate
  expectedCount: number; // 3, or every candidate when there are fewer
};

export const OPTIONS_PER_PROPOSAL = 3;

export class CrossTenantPromptError extends Error {
  constructor(what: string) {
    super(`Refusing to build a prompt with data of another company: ${what}`);
    this.name = "CrossTenantPromptError";
  }
}

export function comboKey(outbound: string, inbound: string | null, hotel: string | null): string {
  return `${outbound}|${inbound ?? "-"}|${hotel ?? "-"}`;
}

export function isHebrew(text: string): boolean {
  return /[\u0590-\u05FF]/.test(text);
}

// ---------- formatting ----------

/** "11.1 06:30" from "2027-01-11T06:30+02:00": the local time as written, no conversion. */
function dayTime(iso: string | undefined): string {
  const m = iso ? /^\d{4}-(\d{2})-(\d{2})T(\d{2}:\d{2})/.exec(iso) : null;
  return m ? `${Number(m[2])}.${Number(m[1])} ${m[3]}` : "";
}

function timeOnly(iso: string | undefined): string {
  return dayTime(iso).split(" ")[1] ?? "";
}

const CABIN = {
  he: { economy: "תיירים", premium_economy: "פרימיום", business: "עסקים" },
  en: { economy: "economy", premium_economy: "premium economy", business: "business" },
} as const;

type Lang = "he" | "en";

function flightLine(f: Item, lang: Lang): string {
  const cabin = f.cabin ? CABIN[lang][f.cabin] : "";
  const stops =
    (f.stops ?? 0) === 0
      ? lang === "he" ? "ישירה" : "direct"
      : lang === "he" ? `עצירה ב-${f.connectionAirport ?? "?"}` : `via ${f.connectionAirport ?? "?"}`;
  return `${f.flightNumber ?? f.externalRef}, ${f.origin}→${f.destination}, ${dayTime(f.departAt)} → ${timeOnly(f.arriveAt)} (${stops}, ${cabin})`;
}

function hotelLine(h: Item, nights: number, lang: Lang): string {
  const where = [h.stars ? `${h.stars}★` : "", h.area ?? ""].filter(Boolean).join(", ");
  const n = lang === "he" ? `${nights} לילות` : `${nights} nights`;
  return `${h.hotelName ?? h.externalRef}${where ? ` (${where})` : ""}, ${n}`;
}

const COMPLIANCE = {
  he: { green: "🟢 עומדת בנוהל", yellow: "🟡 חריגה קלה, מותרת באישור", red: "🔴 חורגת מהנוהל, נדרש אישור מנהל" },
  en: { green: "🟢 Within policy", yellow: "🟡 Minor exception, allowed with approval", red: "🔴 Outside policy, manager approval required" },
} as const;

/** One option as it appears in the email: every value from the database and the rule engine. */
export function renderOption(c: ProposalCandidate, index: number, nights: number, lang: Lang): string {
  const he = lang === "he";
  const lines = [`${he ? "אפשרות" : "Option"} ${index}: ${COMPLIANCE[lang][c.evaluation.compliance]}`];
  lines.push(`✈️ ${he ? "הלוך" : "Outbound"}: ${flightLine(c.outbound, lang)}`);
  if (c.inbound) lines.push(`✈️ ${he ? "חזור" : "Return"}: ${flightLine(c.inbound, lang)}`);
  if (c.hotel) lines.push(`🏨 ${he ? "מלון" : "Hotel"}: ${hotelLine(c.hotel, nights, lang)}`);
  lines.push(`${he ? "סה״כ" : "Total"}: ${formatMoney(c.evaluation.total)}`);
  // Rule-engine messages are written in Hebrew; the agent sees them in any case.
  for (const v of c.evaluation.violations) lines.push(`• ${v.message}`);
  return lines.join("\n");
}

/** The model's draft with each {{OPTION_n}} replaced by the code-rendered option. */
export function renderEmail(draft: string, options: readonly ProposalCandidate[], nights: number, lang: Lang): string {
  return options.reduce(
    (text, c, i) => text.replace(`{{OPTION_${i + 1}}}`, renderOption(c, i + 1, nights, lang)),
    draft,
  );
}

/** Draft for a request with no complete option in the catalog. Written in code: no model call. */
export function noAvailabilityDraft(trip: TripForSelection, lang: Lang): string {
  const dates = [trip.departDate, trip.returnDate].filter(Boolean).map((d) => {
    const [, m, day] = (d as string).split("-");
    return `${Number(day)}.${Number(m)}`;
  });
  return lang === "he"
    ? `היי,\nבדקנו אפשרויות ל-${trip.destination} בתאריכים ${dates.join("–")}, וכרגע אין זמינות מתאימה בטיסות ובמלונות. נבדוק חלופות ונחזור אליך בהקדם.`
    : `Hi,\nWe checked options to ${trip.destination} for ${dates.join("–")}, and there is no suitable availability right now. We will look into alternatives and get back to you shortly.`;
}

// ---------- the prompt ----------

function describeFlight(alias: string, f: Item): string {
  const stops = (f.stops ?? 0) === 0 ? "direct" : `${f.stops} stop via ${f.connectionAirport} (${f.layoverHours}h layover)`;
  return `${alias}: ${f.flightNumber} (${f.airline}) ${f.origin}→${f.destination}, departs ${f.departAt}, arrives ${f.arriveAt}, ${f.durationHours}h, ${stops}, ${f.cabin}, ${f.fareName}, ${formatMoney(f.price)}, ${f.refundable ? "refundable" : "non-refundable"}`;
}

function describeHotel(alias: string, h: Item): string {
  return `${alias}: ${h.hotelName} (${h.chain}, ${h.stars}★, ${h.area}), ${formatMoney(h.price)} per night, ${h.refundable ? "free cancellation" : "non-refundable"}`;
}

/**
 * The policy block and the user content for the selection call, plus the context to validate the answer.
 * Throws CrossTenantPromptError if the policy or any item belongs to another company.
 */
export function buildSelectionPrompt(args: {
  companyId: Id<"companies">;
  policy: PolicyForPrompt;
  trip: TripForSelection;
  receivedDate: string;
  scrubbedText: string;
  candidates: readonly ProposalCandidate[];
}): { policyBlock: string; userContent: string; context: SelectionContext } {
  const { companyId, policy, trip, candidates } = args;
  if (policy.companyId !== companyId) throw new CrossTenantPromptError("policy");

  const items = new Map<string, Item>();
  const aliasOf = new Map<Id<"flights_hotels">, string>();
  const outbound = new Set<string>();
  const inbound = new Set<string>();
  const hotels = new Set<string>();
  let flightNo = 0;
  let hotelNo = 0;

  const alias = (item: Item, kind: "outbound" | "inbound" | "hotel"): string => {
    if (item.companyId !== undefined && item.companyId !== companyId) {
      throw new CrossTenantPromptError(`catalog item ${item.externalRef}`);
    }
    let a = aliasOf.get(item._id);
    if (a === undefined) {
      a = kind === "hotel" ? `H${++hotelNo}` : `F${++flightNo}`;
      aliasOf.set(item._id, a);
      items.set(a, item);
    }
    (kind === "outbound" ? outbound : kind === "inbound" ? inbound : hotels).add(a);
    return a;
  };

  const comboLines: string[] = [];
  const byKey = new Map<string, ProposalCandidate>();
  candidates.forEach((c, i) => {
    const o = alias(c.outbound, "outbound");
    const r = c.inbound ? alias(c.inbound, "inbound") : null;
    const h = c.hotel ? alias(c.hotel, "hotel") : null;
    byKey.set(comboKey(o, r, h), c);
    const violations = c.evaluation.violations.map((v) => `${v.ruleKey} (${v.severity}): ${v.message}`);
    comboLines.push(
      `C${i + 1}: ${[o, r, h].filter(Boolean).join(" + ")} | ${c.evaluation.compliance} | total ${formatMoney(c.evaluation.total)} | ${violations.length ? violations.join("; ") : "no violations"}`,
    );
  });

  const expectedCount = Math.min(OPTIONS_PER_PROPOSAL, candidates.length);
  const flights = [...items].filter(([a]) => a.startsWith("F")).map(([a, f]) => describeFlight(a, f));
  const hotelList = [...items].filter(([a]) => a.startsWith("H")).map(([a, h]) => describeHotel(a, h));

  const policyBlock = [
    `Travel policy of the client company (version ${policy.version}). Compliance below is already computed from it in code.`,
    `Rules: ${JSON.stringify(policy.rules)}`,
    "Source quotes:",
    ...policy.citations.map((c) => `- ${c.ruleKey}: "${c.quote}"`),
  ].join("\n");

  const request = [
    `from ${trip.origin} to ${trip.destination}`,
    `depart ${trip.departDate}${trip.departTimePreference ? ` (${trip.departTimePreference})` : ""}`,
    trip.returnDate ? `return ${trip.returnDate}` : "one way",
    `${trip.travelerCount} traveler(s)`,
    trip.needsHotel ? `hotel needed${trip.hotelPreference ? ` (${trip.hotelPreference})` : ""}` : "no hotel",
  ].join(", ");

  const userContent = [
    `The message was received on ${args.receivedDate} (Israel time).`,
    `Request as extracted: ${request}.${trip.notes ? ` Notes: ${trip.notes}` : ""}`,
    "",
    "Flights:",
    ...flights,
    ...(hotelList.length ? ["", "Hotels:", ...hotelList] : []),
    "",
    "Candidate options (ranked: green first, then yellow, then red; cheaper first within a colour):",
    ...comboLines,
    "",
    `Pick exactly ${expectedCount} different option(s) from the candidates above.`,
    "",
    clientMessage(args.scrubbedText),
  ].join("\n");

  return { policyBlock, userContent, context: { items, outbound, inbound, hotels, candidates: byKey, expectedCount } };
}
