// Convex Auth server handlers (sign-in, refresh, sign-out), mounted under app/auth/.
// The refresh token lives in an httpOnly cookie and never reaches browser JavaScript.
// Only the functions in `signIn` can be called through /auth/signin (403 otherwise).
import { setupConvexAuthServer } from "@convex-dev/auth/ssr";
import { api } from "@/convex/_generated/api";
import { convexUrl } from "./convexUrl";

export const auth = setupConvexAuthServer({
  convexUrl: convexUrl(),
  refreshSession: api.auth.refreshSession,
  signOut: api.auth.signOut,
  signIn: [api.auth.signInWithUsernamePassword, api.auth.signUpWithUsernamePassword],
  cookieOptions: { secure: process.env.NODE_ENV === "production" },
});
