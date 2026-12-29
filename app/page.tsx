import { preloadQuery } from "convex/nextjs";
import { api } from "@/convex/_generated/api";
import { AppShell } from "@/src/components/AppShell";
import { convexAuthNextjsAccessToken } from "@/src/lib/convexAuth";

// Server Component: the signed-in staff member's role and companies are loaded on the
// server, so the first paint already shows them; the client keeps the query live.
export default async function HomePage() {
  const token = await convexAuthNextjsAccessToken();
  const me = await preloadQuery(api.staff.me, {}, { token: token ?? undefined });
  return <AppShell preloadedMe={me} view="work" />;
}
