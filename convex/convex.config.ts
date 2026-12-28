import { defineApp } from "convex/server";
import { v } from "convex/values";
import auth from "@convex-dev/auth/convex.config.js";

// Typed environment variables (architecture.md §7), validated at deploy time.
// Secrets are set with `npx convex env set`, never in the repo.
const app = defineApp({
  env: {
    // Catalog source for component 1. Unset = simulator (synthetic flights_hotels).
    AMADEUS_MODE: v.optional(v.union(v.literal("simulator"), v.literal("api"))),
  },
});

// Convex Auth core: sessions and tokens live in this component (ADR-14).
// A sign-in method is added with the login screen.
app.use(auth);

export default app;
