// WhatsApp adapter (architecture.md §1.4, ADR-23).
//
// Sending, chosen by WHATSAPP_MODE:
// - simulator (default, prototype): nothing leaves the system; the send is only recorded.
// - api: WhatsApp Business Cloud API (Meta Graph). Needs the account's token, number id and
//   API version, set with `npx convex env set`. Not connected in the prototype.
// Receiving does not depend on the mode: the webhook (convex/whatsapp.ts) works once Meta's
// app secret and our verify token are set, and answers 503 until then.
import { env } from "../_generated/server";

export type WhatsAppMode = "simulator" | "api";

export type WhatsAppApiConfig = { accessToken: string; phoneNumberId: string; apiVersion: string };

export function whatsappMode(): WhatsAppMode {
  return env.WHATSAPP_MODE ?? "simulator";
}

/** The sending credentials, or null while any of them is missing. */
export function whatsappApiConfig(): WhatsAppApiConfig | null {
  const accessToken = env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID;
  const apiVersion = env.WHATSAPP_API_VERSION;
  if (!accessToken || !phoneNumberId || !apiVersion) return null;
  return { accessToken, phoneNumberId, apiVersion };
}

/** The webhook secrets, or null while the webhook is not connected. */
export function whatsappWebhookConfig(): { verifyToken: string; appSecret: string; phoneNumberId?: string } | null {
  const verifyToken = env.WHATSAPP_VERIFY_TOKEN;
  const appSecret = env.WHATSAPP_APP_SECRET;
  if (!verifyToken || !appSecret) return null;
  return { verifyToken, appSecret, ...(env.WHATSAPP_PHONE_NUMBER_ID ? { phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID } : {}) };
}

export type SendResult = { ok: true; messageId: string } | { ok: false; error: string };

/**
 * One free-form text message through the Cloud API (only valid within the 24-hour reply window).
 * The error is kept short and holds no message text or phone number.
 */
export async function sendText(config: WhatsAppApiConfig, to: string, body: string): Promise<SendResult> {
  const url = `https://graph.facebook.com/${config.apiVersion}/${config.phoneNumberId}/messages`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: to.replace(/\D/g, ""),
        type: "text",
        text: { preview_url: false, body },
      }),
    });
  } catch {
    return { ok: false, error: "network error" };
  }
  const json: unknown = await response.json().catch(() => null);
  const data = typeof json === "object" && json !== null ? (json as Record<string, unknown>) : {};
  const messages = Array.isArray(data.messages) ? data.messages : [];
  const id = typeof messages[0] === "object" && messages[0] !== null ? (messages[0] as Record<string, unknown>).id : null;
  if (response.ok && typeof id === "string") return { ok: true, messageId: id };
  const error = typeof data.error === "object" && data.error !== null ? (data.error as Record<string, unknown>) : {};
  const code = typeof error.code === "number" ? ` code ${error.code}` : "";
  return { ok: false, error: `HTTP ${response.status}${code}` };
}
