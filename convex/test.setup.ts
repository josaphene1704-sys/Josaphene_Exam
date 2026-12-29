/// <reference types="vite/client" />
// Shared setup for convex-test: the app's function modules, the auth component,
// and a helper that signs a test user in through a real Convex Auth session.
import { convexTest } from "convex-test";
import authTest from "@convex-dev/auth/test";
import passwordTest from "@convex-dev/auth/components/password/test";
import usernameTest from "@convex-dev/auth/components/username/test";
import workpoolTest from "@convex-dev/workpool/test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import schema from "./schema";
import { components } from "./_generated/api";
import type { Id } from "./_generated/dataModel";

// The function modules convex-test loads (same set Convex deploys: no multi-dot files)
export const modules = import.meta.glob([
  "./**/*.ts",
  "./_generated/*.js",
  "!./**/*.test.ts",
  "!./**/*.d.ts",
  "!./test.setup.ts",
]);

export function newTest() {
  const t = convexTest(schema, modules);
  authTest.registerCore(t);
  passwordTest.registerPassword(t);
  usernameTest.registerUsername(t);
  workpoolTest.register(t, "proposalsWorkpool");
  workpoolTest.register(t, "nightWorkpool");
  rateLimiterTest.register(t, "rateLimiter");
  return t;
}

export type TestConvex = ReturnType<typeof newTest>;

/**
 * Mint a real Convex Auth session for `userId` and return a client that calls
 * as that session. getAuthUserId() then resolves the user exactly as in production.
 */
export async function signInAs(t: TestConvex, userId: Id<"users">) {
  const tokens = await t.run((ctx) =>
    ctx.runMutation(components.auth.public._internal_dangerous_signIn, {
      claims: { method: "test", profile: {} },
      componentPath: "test",
      userId,
      accessTokenTtlSeconds: 3600,
      refreshInactivityTimeoutSeconds: 86400,
      sessionMaxLifetimeSeconds: 86400,
    }),
  );
  return t.withIdentity(authTest.sessionIdentity(tokens));
}
