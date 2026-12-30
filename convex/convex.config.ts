import { defineApp } from "convex/server";
import { v } from "convex/values";
import auth from "@convex-dev/auth/convex.config.js";
import authPassword from "@convex-dev/auth/components/password/convex.config.js";
import authUsername from "@convex-dev/auth/components/username/convex.config.js";
import workpool from "@convex-dev/workpool/convex.config.js";
import rateLimiter from "@convex-dev/rate-limiter/convex.config.js";

// Typed environment variables (architecture.md §7), validated at deploy time.
// Secrets are set with `npx convex env set`, never in the repo.
const app = defineApp({
  env: {
    // Catalog source for component 1. Unset = simulator (synthetic flights_hotels).
    AMADEUS_MODE: v.optional(v.union(v.literal("simulator"), v.literal("api"))),
    // Claude API (convex/ai/claude.ts). The key is a secret: Convex only, never in a file.
    ANTHROPIC_API_KEY: v.string(),
    // Model per call kind (architecture.md §4.1). Changing one requires evals (practice.md §5.2).
    MODEL_CLASSIFIER: v.string(),
    MODEL_PROPOSALS_EXTRACT: v.string(),
    MODEL_PROPOSALS_SELECT: v.string(),
    MODEL_NIGHT_ASSISTANT: v.string(), // component 2: terms explanation + on-call summary (Opus 5.5)
    MODEL_RECONCILIATION: v.string(), // component 3: discrepancy explanations, Batch API (Opus 5.5)
    // Night assistant hours (convex/lib/businessHours.ts). Unset = "SUN-THU 08:00-18:00", Israel time.
    BUSINESS_HOURS: v.optional(v.string()),
    // WhatsApp Business Cloud API (ADR-23). All optional: until they are set the webhook answers
    // 503 and "send" is simulated. Secrets: set only with `npx convex env set`.
    WHATSAPP_MODE: v.optional(v.union(v.literal("simulator"), v.literal("api"))), // sending; unset = simulator
    WHATSAPP_VERIFY_TOKEN: v.optional(v.string()), // our own random string, typed into Meta's webhook setup
    WHATSAPP_APP_SECRET: v.optional(v.string()), // Meta app secret: checks X-Hub-Signature-256
    WHATSAPP_ACCESS_TOKEN: v.optional(v.string()), // system-user token: sends messages
    WHATSAPP_PHONE_NUMBER_ID: v.optional(v.string()), // the business number's id in Meta
    WHATSAPP_API_VERSION: v.optional(v.string()), // Graph API version, as Meta's app dashboard shows it
  },
});

// Convex Auth core: sessions and tokens live in this component (ADR-14).
// Sign-in method: username + password (hashes in authPassword, usernames in authUsername).
app.use(auth);
app.use(authPassword);
app.use(authUsername);

// Background queue for the proposal pipeline (requests.submit → pipeline.processRequest),
// at most 10 requests processed at once (architecture.md §6.3).
app.use(workpool, { name: "proposalsWorkpool" });

// Night assistant (component 2): its Claude jobs, at most 5 at once (architecture.md §6.3),
// and the per-number message limit (20 an hour).
app.use(workpool, { name: "nightWorkpool" });
app.use(rateLimiter);

export default app;
