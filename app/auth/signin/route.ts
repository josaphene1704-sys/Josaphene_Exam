import { auth } from "@/src/lib/serverAuth";

// Forwards the sign-in functions listed in src/lib/serverAuth.ts to Convex, and moves the
// refresh token into an httpOnly cookie on the way back.
export const POST = auth.convexProxyHandler;
