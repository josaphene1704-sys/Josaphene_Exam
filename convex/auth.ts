// Convex Auth 2.x (ADR-14): the core owns sessions and tokens; the sign-in method is
// username + password. Passwords are hashed and rate-limited inside the authPassword
// component, usernames live in authUsername: neither is stored in our tables.
// A new account has no staff record, so it can read no company data until an admin
// runs staff:grant (convex/staff.ts).
// Under Next.js the sign-in calls go through app/auth/signin (src/lib/serverAuth.ts).
import { components, internal } from "./_generated/api";
import { setupConvexAuth } from "@convex-dev/auth/server";
import { setupUsernamePassword } from "@convex-dev/auth/methods/username-password/server";

const auth = setupConvexAuth({ component: components.auth });
export const { signOut, refreshSession, isAuthenticated } = auth;

export const { signUpWithUsernamePassword, signInWithUsernamePassword, changePassword } = setupUsernamePassword(
  auth,
  {
    component: components.authPassword,
    usernameComponent: components.authUsername,
  },
).attachUserCallbacks({ createUser: internal.users.createUser });
