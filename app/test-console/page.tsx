import { preloadQuery } from "convex/nextjs";
import { api } from "@/convex/_generated/api";
import { AppShell } from "@/src/components/AppShell";
import { convexAuthNextjsAccessToken } from "@/src/lib/convexAuth";

// Test console: enter a request by hand, as if it came by email or WhatsApp (issue #23).
export default async function TestConsolePage() {
  const token = await convexAuthNextjsAccessToken();
  const me = await preloadQuery(api.staff.me, {}, { token: token ?? undefined });
  return <AppShell preloadedMe={me} view="console" />;
}
