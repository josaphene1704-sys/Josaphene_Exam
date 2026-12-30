"use client";

// The frame of the agent app: who is signed in, their role, the company they work on, the
// pages (work screen, test console, on-call, reconciliation, users) and sign-out. The chosen company is in the URL
// (?company=NOVA), so a link or a reload keeps it. The on-call screen covers all the agent's
// companies at once, so it has no company picker.
import { useAuthActions } from "@convex-dev/auth/react";
import { usePreloadedQuery, type Preloaded } from "convex/react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { ReactNode } from "react";
import { api } from "@/convex/_generated/api";
import { OFFICE_LABELS, ROLE_LABELS } from "@/src/lib/labels";
import { OnCallScreen } from "./OnCallScreen";
import { RECON_ROLES, ReconScreen } from "./ReconScreen";
import { TestConsole } from "./TestConsole";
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

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex flex-wrap items-center gap-4 border-b border-slate-200 bg-white px-6 py-3 print:hidden">
        <span className="text-lg font-semibold text-sky-800">מצפן AI</span>

        {company && view !== "on_call" && view !== "users" ? (
          <label className="flex items-center gap-2 text-sm">
            <span className="text-slate-600">חברה:</span>
            <select
              value={company.code}
              // A new company starts with no request open
              onChange={(e) => router.push(`${pathname}?company=${e.target.value}`)}
              className="rounded-md border border-slate-300 bg-white px-2 py-1"
            >
              {companies.map((c) => (
                <option key={c._id} value={c.code}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}

        {me?.staff ? (
          <nav className="flex gap-1 text-sm">
            <NavLink href={withCompany("/")} active={view === "work"}>
              מסך עבודה
            </NavLink>
            <NavLink href={withCompany("/test-console")} active={view === "console"}>
              קונסולת בדיקה
            </NavLink>
            {ON_CALL_ROLES.includes(me.staff.role) ? (
              <NavLink href="/on-call" active={view === "on_call"}>
                תורנות
              </NavLink>
            ) : null}
            {RECON_ROLES.includes(me.staff.role) ? (
              <NavLink href={withCompany("/recon")} active={view === "recon"}>
                התאמות חודשיות
              </NavLink>
            ) : null}
            {USERS_ROLES.includes(me.staff.role) ? (
              <NavLink href="/users" active={view === "users"}>
                משתמשים
              </NavLink>
            ) : null}
          </nav>
        ) : null}

        <div className="ms-auto flex items-center gap-3 text-sm">
          {me ? (
            <span>
              <span className="font-medium" dir="ltr">
                {me.username}
              </span>
              {me.staff ? (
                <span className="text-slate-600">
                  {" · "}
                  {ROLE_LABELS[me.staff.role]} · {OFFICE_LABELS[me.staff.office]}
                </span>
              ) : null}
            </span>
          ) : null}
          <button
            type="button"
            onClick={async () => {
              await signOut();
              router.push("/signin");
            }}
            className="rounded-md border border-slate-300 px-3 py-1 hover:bg-slate-100"
          >
            יציאה
          </button>
        </div>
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

function NavLink({ href, active, children }: { href: string; active: boolean; children: ReactNode }) {
  return (
    <Link
      href={href}
      className={`rounded-md px-3 py-1 ${active ? "bg-sky-100 font-medium text-sky-900" : "text-slate-600 hover:bg-slate-100"}`}
    >
      {children}
    </Link>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <main className="flex flex-1 items-center justify-center p-6">{children}</main>;
}

export function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="max-w-md rounded-xl border border-slate-200 bg-white p-8 text-center shadow-sm">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="mt-2 text-slate-600">{children}</p>
    </section>
  );
}
