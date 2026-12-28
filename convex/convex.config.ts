import { defineApp } from "convex/server";
import auth from "@convex-dev/auth/convex.config.js";

const app = defineApp();

// Convex Auth core: sessions and tokens live in this component (ADR-14).
// A sign-in method is added with the login screen.
app.use(auth);

export default app;
