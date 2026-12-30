"use client";

// The frame of the agent app: who is signed in, their role, the company they work on, the
// pages (work screen, on-call, reconciliation, test console, users) and sign-out. The chosen company is in the URL
// (?company=NOVA), so a link or a reload keeps it. The on-call screen covers all the agent's
// companies at once, so it has no company picker. The header follows the design system (ADR-36):
// a text logo, the live connection to the server, an underline tab bar with line icons.
import { useAuthActions } from "@convex-dev/auth/react";
import { usePreloadedQuery, useConvex, type Preloaded } from "convex/react";
import { Building2, Clock, FileCheck, FlaskConical, Inbox, LogOut, Users, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useSyncExternalStore, type ReactNode } from "react";
import { api } from "@/convex/_generated/api";
import { OFFICE_LABELS, ROLE_LABELS } from "@/src/lib/labels";
import { OnCallScreen } from "./OnCallScreen";
import { RECON_ROLES, ReconScreen } from "./ReconScreen";
import { TestConsole } from "./TestConsole";
import { FIELD, ICON, tabClass } from "./ui";
import { USERS_ROLES, UsersScreen } from "./UsersScreen";
import { WorkScreen } from "./WorkScreen";

export type View = "work" | "console" | "on_call" | "recon" | "users";

const ON_CALL_ROLES = ["on_call", "manager", "admin"];

export function AppShell({ preloadedMe, view }: { preloadedMe: Preloaded<typeof api.staff.me>; view: View }) {
  const me = usePreloadedQuery(preloadedMe);
  const { signOut } = useAuthActions();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const companies = me?.staff?.companies ?? [];
  // The company in the URL, or the first one while none is chosen (or it is no longer assigned).
  const company = companies.find((c) => c.code === params.get("company")) ?? companies[0] ?? null;
  const withCompany = (path: string) => (company ? `${path}?company=${company.code}` : path);
  const role = me?.staff?.role ?? null;

  // The three work areas first, then the tools of the roles that have them
  const tabs: { view: View; href: string; label: string; icon: LucideIcon; secondary?: boolean }[] = role
    ? [
        { view: "work", href: withCompany("/"), label: "תיבת בקשות והצעות", icon: Inbox },
        ...(ON_CALL_ROLES.includes(role) ? [{ view: "on_call" as const, href: "/on-call", label: "מוקד לילה ותורנים", icon: Clock }] : []),
        ...(RECON_ROLES.includes(role)
          ? [{ view: "recon" as const, href: withCompany("/recon"), label: "בודק התאמות פיננסיות", icon: FileCheck }]
          : []),
        { view: "console", href: withCompany("/test-console"), label: "קונסולת בדיקה", icon: FlaskConical, secondary: true },
        ...(USERS_ROLES.includes(role) ? [{ view: "users" as const, href: "/users", label: "משתמשים", icon: Users, secondary: true }] : []),
      ]
    : [];
  const firstSecondary = tabs.findIndex((t) => t.secondary);

  return (
    <div className="flex min-h-screen flex-col">
      <header className="border-b border-slate-200 bg-white print:hidden">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3 sm:px-6">
          <Link href={withCompany("/")} className="flex items-baseline gap-2 whitespace-nowrap">
            <span className="text-base font-bold tracking-tight text-slate-900">מצפן עסקים</span>
            <span aria-hidden className="text-slate-300">
              |
            </span>
            <span className="text-sm text-slate-500">מערכת ניהול נסיעות AI</span>
          </Link>

          <ConnectionStatus />

          {company && view !== "on_call" && view !== "users" ? (
            <label className="flex items-center gap-2 text-sm">
              <Building2 {...ICON} aria-hidden className="text-slate-400" />
              <span className="sr-only">חברה</span>
              <select
                value={company.code}
                // A new company starts with no request open
                onChange={(e) => router.push(`${pathname}?company=${e.target.value}`)}
                className={`${FIELD} py-1`}
              >
                {companies.map((c) => (
                  <option key={c._id} value={c.code}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          <div className="ms-auto flex items-center gap-3">
            {me ? <Profile username={me.username} detail={me.staff ? `${ROLE_LABELS[me.staff.role]} · ${OFFICE_LABELS[me.staff.office]}` : null} /> : null}
            <button
              type="button"
              onClick={async () => {
                await signOut();
                router.push("/signin");
              }}
              className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            >
              <LogOut {...ICON} aria-hidden className="text-slate-400" />
              יציאה
            </button>
          </div>
        </div>

        {tabs.length > 0 ? (
          <nav aria-label="מסכים" className="flex items-center gap-6 overflow-x-auto px-4 sm:px-6">
            {tabs.map((t, i) => (
              <div key={t.view} className="flex items-center gap-6">
                {i === firstSecondary && i > 0 ? <span aria-hidden className="h-5 w-px bg-slate-200" /> : null}
                <Link href={t.href} aria-current={view === t.view ? "page" : undefined} className={tabClass(view === t.view)}>
                  <t.icon {...ICON} aria-hidden className={view === t.view ? "text-slate-700" : "text-slate-400"} />
                  {t.label}
                </Link>
              </div>
            ))}
          </nav>
        ) : null}
      </header>

      {me?.staff === null ? (
        <Centered>
          <Notice title="החשבון ממתין לשיוך תפקיד">
            החשבון נוצר, אבל עוד לא שויך לתפקיד ולחברות. מנהל/ת המערכת צריך/ה לשייך אותו, ואז המסך ייפתח.
          </Notice>
        </Centered>
      ) : me?.staff && view === "users" ? (
        <UsersScreen role={me.staff.role} />
      ) : me?.staff && company ? (
        view === "on_call" ? (
          <OnCallScreen companies={companies} role={me.staff.role} />
        ) : view === "recon" ? (
          // key: a new company starts with a clean screen
          <ReconScreen key={company._id} company={company} role={me.staff.role} />
        ) : view === "work" ? (
          // key: a new company starts with a clean screen (no half-written edit carried over)
          <WorkScreen key={company._id} company={company} role={me.staff.role} />
        ) : (
          <TestConsole key={company._id} company={company} role={me.staff.role} />
        )
      ) : me?.staff ? (
        <Centered>
          <Notice title="אין חברות משויכות">לחשבון הזה לא שויכה אף חברה.</Notice>
        </Centered>
      ) : null}
    </div>
  );
}

/**
 * Whether the live connection to Convex is open. The server render (and the first render in the
 * browser) knows nothing yet, so it shows "connecting" until the browser reports.
 */
function useConnected(): boolean | null {
  const convex = useConvex();
  const subscribe = useCallback((onChange: () => void) => convex.subscribeToConnectionState(() => onChange()), [convex]);
  return useSyncExternalStore(
    subscribe,
    () => convex.connectionState().isWebSocketConnected,
    () => null,
  );
}

function ConnectionStatus() {
  const connected = useConnected();
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 px-2 py-0.5 text-xs text-slate-500" role="status">
      <span
        aria-hidden
        className={`h-1.5 w-1.5 rounded-full ${connected ? "bg-emerald-500" : "animate-pulse bg-amber-400"}`}
      />
      {connected ? "מחובר" : "מתחבר…"}
    </span>
  );
}

function Profile({ username, detail }: { username: string | null; detail: string | null }) {
  return (
    <span className="flex items-center gap-2.5">
      <span
        aria-hidden
        className="flex h-8 w-8 items-center justify-center rounded-full bg-slate-900 text-xs font-semibold uppercase text-white"
      >
        {(username ?? "?").slice(0, 2)}
      </span>
      <span className="hidden flex-col leading-tight md:flex">
        <span className="text-sm font-medium text-slate-900" dir="ltr">
          {username}
        </span>
        {detail ? <span className="text-xs text-slate-500">{detail}</span> : null}
      </span>
    </span>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <main className="flex flex-1 items-center justify-center p-6">{children}</main>;
}

export function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="max-w-md rounded-lg border border-slate-200/80 bg-white p-8 text-center shadow-sm">
      <h1 className="text-lg font-semibold text-slate-900">{title}</h1>
      <p className="mt-2 text-sm leading-relaxed text-slate-600">{children}</p>
    </section>
  );
}
