import { preloadQuery } from "convex/nextjs";
import { api } from "@/convex/_generated/api";
import { AppShell } from "@/src/components/AppShell";
import { convexAuthNextjsAccessToken } from "@/src/lib/convexAuth";

// Reconciliation screen: the accountant's review of a month, approval and export (issue #50).
export default async function ReconPage() {
  const token = await convexAuthNextjsAccessToken();
  const me = await preloadQuery(api.staff.me, {}, { token: token ?? undefined });
  return <AppShell preloadedMe={me} view="recon" />;
}
