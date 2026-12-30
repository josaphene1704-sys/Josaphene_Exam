"use client";

// The users screen (/users, issue #65, ADR-35): admins and managers approve accounts that wait
// for a role, and change or revoke staff access. The server decides what each caller may do
// (convex/staff.ts accessError); this screen only offers what `accounts` says is allowed.
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import type { Account, AccountsView } from "@/convex/staff";
import { ROLE_LABELS, USERS_ERROR_MESSAGES, errorMessage } from "@/src/lib/labels";
import { Button, ErrorText } from "./WorkScreen";

type Role = Doc<"staff">["role"];

export const USERS_ROLES: readonly Role[] = ["admin", "manager"];

const created = new Intl.DateTimeFormat("he-IL", {
  timeZone: "Asia/Jerusalem",
  day: "numeric",
  month: "numeric",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

export function UsersScreen({ role }: { role: Role }) {
  const allowed = USERS_ROLES.includes(role);
  const view = useQuery(api.staff.accounts, allowed ? {} : "skip");

  if (!allowed) {
    return (
      <main className="p-6">
        <Panel>המסך הזה מיועד למנהל/ת מערכת ולמנהל/ת מרכז השירות בלבד.</Panel>
      </main>
    );
  }
  if (view === undefined) {
    return (
      <main className="p-6">
        <Panel>טוען…</Panel>
      </main>
    );
  }

  const waiting = view.accounts.filter((a) => a.access === null);
  const staff = view.accounts.filter((a) => a.access !== null);

  return (
    <main className="mx-auto w-full max-w-4xl space-y-6 p-4 sm:p-6">
      <section className="rounded-xl border border-amber-200 bg-white">
        <h2 className="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 font-semibold">
          ממתינים לאישור
          {waiting.length > 0 ? (
            <span className="rounded-full bg-amber-600 px-2 text-xs text-white">{waiting.length}</span>
          ) : null}
        </h2>
        {waiting.length === 0 ? (
          <p className="px-4 py-3 text-sm text-slate-600">אין חשבונות שממתינים לאישור.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {waiting.map((a) => (
              <AccountRow key={a.userId} account={a} view={view} />
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white">
        <h2 className="border-b border-slate-200 px-4 py-2 font-semibold">צוות ({staff.length})</h2>
        <ul className="divide-y divide-slate-100">
          {staff.map((a) => (
            <AccountRow key={a.userId} account={a} view={view} />
          ))}
        </ul>
      </section>

      <p className="text-xs text-slate-500">
        מי שנרשם באתר מופיע כאן עד שמאשרים לו תפקיד וחברות. כל שינוי נרשם ביומן הפעולות.
        {role === "manager" ? " כמנהל/ת מרכז השירות אפשר לתת תפקידי עבודה (סוכן, תורן, הנהלת חשבונות) בחברות שבאחריותך." : null}
        {view.truncated ? " מוצגים רק החשבונות האחרונים." : null}
      </p>
    </main>
  );
}

function AccountRow({ account, view }: { account: Account; view: AccountsView }) {
  const [editing, setEditing] = useState(false);
  const access = account.access;

  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium" dir="ltr">
          {account.username ?? "—"}
        </span>
        {account.self ? <span className="text-xs text-slate-500">(החשבון שלך)</span> : null}
        {access ? (
          <>
            <span className="rounded-full bg-sky-50 px-2 text-xs text-sky-900">{ROLE_LABELS[access.role]}</span>
            <span className="text-sm text-slate-600">
              {access.role === "admin"
                ? "כל החברות"
                : [
                    access.companies.map((c) => c.name).join(", "),
                    access.otherCompanies > 0 ? `ועוד ${access.otherCompanies}` : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
            </span>
          </>
        ) : (
          <span className="text-sm text-slate-500">נרשם/ה {created.format(account.createdAt)}</span>
        )}
        {account.editable && !editing ? (
          <span className="ms-auto">
            <Button variant={access ? "secondary" : "primary"} onClick={() => setEditing(true)}>
              {access ? "שינוי" : "אישור…"}
            </Button>
          </span>
        ) : null}
      </div>
      {editing ? <AccessEditor account={account} view={view} onDone={() => setEditing(false)} /> : null}
    </li>
  );
}

function AccessEditor({ account, view, onDone }: { account: Account; view: AccountsView; onDone: () => void }) {
  const setAccess = useMutation(api.staff.setAccess);
  const revokeAccess = useMutation(api.staff.revokeAccess);
  const current = account.access;
  const [role, setRole] = useState<Role>(current?.role ?? view.roles[0] ?? "agent");
  const [companyIds, setCompanyIds] = useState<Id<"companies">[]>(current?.companies.map((c) => c._id) ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState(false);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      onDone();
    } catch (e) {
      setError(errorMessage(e, USERS_ERROR_MESSAGES));
      setBusy(false);
    }
  };

  const toggle = (id: Id<"companies">) =>
    setCompanyIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  const needsCompanies = role !== "admin";
  const ready = !needsCompanies || companyIds.length > 0;

  return (
    <div className="mt-3 space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
      <label className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">תפקיד:</span>
        <select
          value={role}
          onChange={(e) => setRole(e.target.value as Role)}
          className="rounded-md border border-slate-300 bg-white px-2 py-1"
        >
          {view.roles.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABELS[r]}
            </option>
          ))}
        </select>
      </label>

      {needsCompanies ? (
        <fieldset className="text-sm">
          <legend className="mb-1 font-medium">חברות:</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {view.companies.map((c) => (
              <label key={c._id} className="flex items-center gap-1">
                <input type="checkbox" checked={companyIds.includes(c._id)} onChange={() => toggle(c._id)} />
                {c.name}
              </label>
            ))}
          </div>
        </fieldset>
      ) : (
        <p className="text-sm text-slate-600">מנהל/ת מערכת רואה את כל החברות.</p>
      )}

      <ErrorText error={error} />

      <div className="flex flex-wrap gap-2">
        <Button
          onClick={() => run(() => setAccess({ userId: account.userId, role, companyIds: needsCompanies ? companyIds : [] }))}
          disabled={busy || !ready}
        >
          {current ? "שמירה" : "אישור החשבון"}
        </Button>
        <Button variant="secondary" onClick={onDone} disabled={busy}>
          סגירה
        </Button>
        {current ? (
          confirmRevoke ? (
            <>
              <Button variant="danger" onClick={() => run(() => revokeAccess({ userId: account.userId }))} disabled={busy}>
                כן, לבטל את ההרשאה
              </Button>
              <Button variant="secondary" onClick={() => setConfirmRevoke(false)} disabled={busy}>
                לא
              </Button>
            </>
          ) : (
            <Button variant="danger" onClick={() => setConfirmRevoke(true)} disabled={busy}>
              ביטול הרשאה
            </Button>
          )
        ) : null}
      </div>
      {confirmRevoke ? (
        <p className="text-sm text-red-800">החשבון יחזור למצב &quot;ממתין לשיוך תפקיד&quot; ולא יראה שום נתון.</p>
      ) : null}
    </div>
  );
}

function Panel({ children }: { children: React.ReactNode }) {
  return <section className="mx-auto max-w-md rounded-xl border border-slate-200 bg-white p-6 text-center text-slate-700">{children}</section>;
}
