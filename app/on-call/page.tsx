import { preloadQuery } from "convex/nextjs";
import { api } from "@/convex/_generated/api";
import { AppShell } from "@/src/components/AppShell";
import { convexAuthNextjsAccessToken } from "@/src/lib/convexAuth";

// On-call screen: night tickets of every company the agent covers, mobile first (issue #41).
export default async function OnCallPage() {
  const token = await convexAuthNextjsAccessToken();
  const me = await preloadQuery(api.staff.me, {}, { token: token ?? undefined });
  return <AppShell preloadedMe={me} view="on_call" />;
}
