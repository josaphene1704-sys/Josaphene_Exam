// HTTP routes, served at https://<deployment>.convex.site.
// /whatsapp/webhook: Meta's WhatsApp Business Cloud API webhook (convex/whatsapp.ts, ADR-23).
// It answers 503 until WHATSAPP_VERIFY_TOKEN and WHATSAPP_APP_SECRET are set.
import { httpRouter } from "convex/server";
import { receiveWebhook, verifyWebhook } from "./whatsapp";

const http = httpRouter();

http.route({ path: "/whatsapp/webhook", method: "GET", handler: verifyWebhook });
http.route({ path: "/whatsapp/webhook", method: "POST", handler: receiveWebhook });

export default http;
