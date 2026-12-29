// WhatsApp Business Cloud API: the parts that need no database (ADR-23).
// - verifySignature(): Meta signs every webhook body with the app secret (X-Hub-Signature-256)
// - parseWebhook():    Meta's payload → the incoming messages we handle (statuses are ignored)
// - maskPhone():       a number for the audit log, without identifying the person
// - window:            free-form replies only within 24 hours of the client's last message
// Web Crypto only, so this runs in the Convex runtime (no "use node").

/** Meta allows a free-form reply within 24 hours of the client's last message. */
export const REPLY_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Largest webhook body we read. Meta's message payloads are a few KB. */
export const MAX_WEBHOOK_BYTES = 256 * 1024;

const encoder = new TextEncoder();

function toHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Equal-time comparison, so the check does not leak how many characters matched. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function signBody(body: string, appSecret: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(appSecret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return `sha256=${toHex(await crypto.subtle.sign("HMAC", key, encoder.encode(body)))}`;
}

/** true only if `header` is Meta's signature of exactly this body. */
export async function verifySignature(body: string, header: string | null, appSecret: string): Promise<boolean> {
  if (header === null || !header.startsWith("sha256=")) return false;
  return sameText(header.toLowerCase(), await signBody(body, appSecret));
}

export type IncomingMessage = {
  messageId: string; // Meta's wamid: the same on a retry
  from: string; // +972… (E.164)
  receivedAt: number; // ms
  type: string; // "text", "image", "audio", "document", …
  text: string | null; // only for type "text"
};

type Json = Record<string, unknown>;
const isObject = (x: unknown): x is Json => typeof x === "object" && x !== null && !Array.isArray(x);
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);

/**
 * The messages in a webhook body. Anything else (delivery statuses, other fields, another
 * business number) is skipped. `phoneNumberId`, when set, is the only number we accept.
 */
export function parseWebhook(payload: unknown, phoneNumberId?: string): IncomingMessage[] {
  if (!isObject(payload) || payload.object !== "whatsapp_business_account") return [];
  const out: IncomingMessage[] = [];
  for (const entry of list(payload.entry)) {
    if (!isObject(entry)) continue;
    for (const change of list(entry.changes)) {
      if (!isObject(change) || change.field !== "messages" || !isObject(change.value)) continue;
      const value = change.value;
      const metadata = isObject(value.metadata) ? value.metadata : {};
      if (phoneNumberId && metadata.phone_number_id !== phoneNumberId) continue;
      for (const m of list(value.messages)) {
        if (!isObject(m) || typeof m.id !== "string" || typeof m.from !== "string" || typeof m.type !== "string") continue;
        const digits = m.from.replace(/\D/g, "");
        if (digits.length < 8) continue;
        const seconds = Number(m.timestamp);
        const text = m.type === "text" && isObject(m.text) && typeof m.text.body === "string" ? m.text.body : null;
        out.push({
          messageId: m.id,
          from: `+${digits}`,
          receivedAt: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : Date.now(),
          type: m.type,
          text,
        });
      }
    }
  }
  return out;
}

/** "+972505550111" → "+972*****111": enough to tell numbers apart in the log, not to call them. */
export function maskPhone(phone: string): string {
  const keep = 4; // "+972"
  if (phone.length <= keep + 3) return "*".repeat(phone.length);
  return phone.slice(0, keep) + "*".repeat(phone.length - keep - 3) + phone.slice(-3);
}

/** When the free-form reply window of a message received at `receivedAt` closes. */
export function windowEndsAt(receivedAt: number): number {
  return receivedAt + REPLY_WINDOW_MS;
}
