import { preloadQuery } from "convex/nextjs";
import { api } from "@/convex/_generated/api";
import { AppShell } from "@/src/components/AppShell";
import { convexAuthNextjsAccessToken } from "@/src/lib/convexAuth";

// Users screen: admins and managers approve new accounts and manage access (issue #65, ADR-35).
export default async function UsersPage() {
  const token = await convexAuthNextjsAccessToken();
  const me = await preloadQuery(api.staff.me, {}, { token: token ?? undefined });
  return <AppShell preloadedMe={me} view="users" />;
}
