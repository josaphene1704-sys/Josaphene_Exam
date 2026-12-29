// Runs before every page request: refreshes the session when the access token is about to
// expire, sends signed-out users to /signin, and signed-in users away from the auth pages.
import { convexAuthNextjsProxy, nextjsProxyRedirect } from "@/src/lib/convexAuth";

const AUTH_PAGES = ["/signin", "/signup"];

export default convexAuthNextjsProxy(async (request, { isAuthenticated }) => {
  const isAuthPage = AUTH_PAGES.includes(request.nextUrl.pathname);
  const authed = await isAuthenticated();
  if (!isAuthPage && !authed) return nextjsProxyRedirect(request, "/signin");
  if (isAuthPage && authed) return nextjsProxyRedirect(request, "/");
});

export const config = {
  // Everything except the /auth route handlers (they set their own cookies) and Next internals.
  matcher: ["/((?!auth(?:/|$)|_next/static|_next/image|favicon.ico).*)"],
};
